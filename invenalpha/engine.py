"""InvenAlpha engine: orchestrates the 6-stage nightly pipeline and serves what-if queries.
Ingest -> Unconstrain -> Forecast -> Time (price path) -> Simulate -> Optimise -> Playbook/Desk."""
from dataclasses import dataclass, field
import json
import os
import time
import numpy as np
import pandas as pd

from .config import Settings, DeskConfig
from .data.connectors import SimulatorConnector
from .forecast.unconstrain import em_unconstrain, unconstraining_report
from .forecast.quantile import QuantileForecaster, build_features, pinball, coverage
from .forecast.price_path import PricePathModel
from .risk import scenarios as scn
from .risk import optimizer as opt
from .desk import playbook as pbk
from .desk import analytics as an
from .desk.policies import POLICIES


@dataclass
class Context:
    skus: pd.DataFrame
    fc: pd.DataFrame
    cost: np.ndarray
    cap: np.ndarray
    v: np.ndarray
    sc: scn.ScenarioSet
    struct: dict
    alpha: float
    dest_cap: float
    type_cap: float
    seed: int
    trigger: np.ndarray = None
    timing: list = field(default_factory=list)


class Engine:
    def __init__(self, settings: Settings | None = None, connector=None):
        self.s = settings or Settings()
        self.connector = connector or SimulatorConnector(self.s.sim)
        self.log = []

    def _t(self, stage, t0, **kw):
        self.log.append(dict(stage=stage, seconds=round(time.time() - t0, 2), **kw))

    # ---------------- nightly batch ----------------
    def fit(self):
        t0 = time.time()
        tb = self.connector.load()
        self.tables = tb
        self._t("ingest", t0, rows=int(sum(len(v) for v in tb.values())))

        t0 = time.time()
        hist = em_unconstrain(tb["demand_history"])
        self.hist = hist
        self.unc = unconstraining_report(hist)
        self._t("unconstrain", t0, **self.unc)

        t0 = time.time()
        units = self.connector.market.units if hasattr(self.connector, "market") else \
            hist.drop_duplicates("unit_id")[["unit_id", "product", "dest"]].assign(intl=0, star_or_cabin=3)
        self.units = units
        rows = hist[hist.year >= 1][["unit_id", "year", "week", "demand_hat"]]
        F = build_features(hist, tb["signals"], units, rows[["unit_id", "year", "week"]])
        F["y"] = rows.demand_hat.values
        tr, cal, te = F[F.year == 1], F[(F.year == 2) & (F.week <= 26)], F[(F.year == 2) & (F.week > 26)]
        m = QuantileForecaster().fit(tr, tr.y)
        raw_cov = coverage(te.y, *m._raw(te)[:, [0, 2]].T)
        m.calibrate(cal, cal.y)
        P = m.predict(te)
        naive = te.lag_52 * (tr.y.sum() / max(tr.lag_52.sum(), 1))
        self.fc_metrics = dict(
            pinball_p50_model=pinball(te.y, P.p50, 0.5), pinball_p50_naive=pinball(te.y, naive.fillna(te.y.mean()), 0.5),
            mape_model=float(np.mean(np.abs(P.p50 - te.y) / te.y.clip(lower=1))),
            mape_naive=float(np.mean(np.abs(naive.fillna(te.y.mean()) - te.y) / te.y.clip(lower=1))),
            coverage_p10_p90_raw=raw_cov, coverage_p10_p90=coverage(te.y, P.p10, P.p90), n_test=int(len(te)))
        ph = te[["unit_id", "dest", "year", "week"]].assign(actual=te.y.values, p50=P.p50.values)
        self.struct = scn.estimate_structure(hist, ph)
        fin_tr = F[~((F.year == F.year.max()) & (F.week > F[F.year == F.year.max()].week.max() - 13))]
        fin_cal = F.drop(fin_tr.index)
        self.forecaster = QuantileForecaster().fit(fin_tr, fin_tr.y)
        self.forecaster.calibrate(fin_cal, fin_cal.y)
        self.importance = self.forecaster.importance()
        self._t("forecast", t0, **{k: round(v, 3) for k, v in self.fc_metrics.items()})

        t0 = time.time()
        sk = tb["sku_master"].reset_index(drop=True)
        pr = pd.DataFrame(dict(unit_id=sk.unit_id, year=self.s.sim.history_years, week=sk.travel_week))
        Fp = build_features(hist, tb["signals"], units, pr)
        self.fc = self.forecaster.predict(Fp).reset_index(drop=True)
        self.shap = self.forecaster.explain(Fp)
        self.Fp = Fp
        self.pp = PricePathModel().fit(tb["price_quotes"])
        heat = (self.fc.p50 / Fp.lag_52.fillna(self.fc.p50).clip(lower=1)).clip(0.5, 2.0).values
        timing = []
        for i, s in enumerate(sk.itertuples()):
            mr = max(1 - s.base_cost / s.spot_price, 0.0)
            timing.append(self.pp.timing(s, heat[i], mr))
        self.skus, self.timing = sk, timing
        self._t("price_path", t0, wait_signals=int(sum(1 for t in timing if t[3] > 0)))
        self.build_context()
        return self

    def build_context(self, desk: DeskConfig | None = None):
        d = desk or self.s.desk
        t0 = time.time()
        sk = self.skus
        cost = np.array([t[1] for t in self.timing])
        cap = sk.allotment.values * np.array([t[2] for t in self.timing])
        sc = scn.generate_mixed(sk, self.fc, self.struct, n=d.n_scenarios, seed=d.seed, stress_weight=d.stress_weight)
        v = opt.salvage(sk, cost)
        self.ctx = Context(skus=sk, fc=self.fc, cost=cost, cap=cap, v=v, sc=sc, struct=self.struct, alpha=d.alpha,
                           dest_cap=d.dest_cap_frac, type_cap=d.type_cap_frac, seed=d.seed, timing=self.timing)
        self._t("simulate", t0, scenarios=d.n_scenarios, rg=round(self.struct["rg"], 3), rd=round(self.struct["rd"], 3))
        return self.ctx

    # ---------------- decisions ----------------
    def plan(self, budget=None, lam=None, cvar_limit=None):
        d, c = self.s.desk, self.ctx
        B = budget if budget is not None else d.budget
        L = lam if lam is not None else d.lam
        p = opt.solve(c.skus, c.cost, c.cap, c.sc, B, lam=L, alpha=c.alpha, dest_cap=c.dest_cap,
                      type_cap=c.type_cap, cvar_limit=cvar_limit if cvar_limit is not None else d.cvar_limit)
        pb = pbk.build(c.skus, c.fc, c.cost, c.timing, c.sc, p, c.v, shap=self.shap, alpha=c.alpha)
        idx = {s: i for i, s in enumerate(c.skus.sku_id)}
        trig = np.zeros(len(c.skus))
        for r in pb.itertuples():
            trig[idx[r.sku_id]] = r.checkpoint_qty
        c.trigger = trig
        return p, pb, pbk.portfolio_summary(p, B, c.alpha)

    def baselines(self, budget):
        c = self.ctx
        return {k: f(c.skus, c.cost, c.cap, c.sc, budget, v=c.v) for k, f in POLICIES.items()}

    def todays_practice(self, budget):
        """End-to-end status quo: last-year-same-week forecast, buy everything now at today's quote,
        rank by markup. Returns (x, cost, salvage)."""
        sk, c = self.skus, self.ctx
        cost = sk.base_cost.values.astype(float)
        base = self.Fp.base_52.fillna(self.Fp.lag_52).fillna(self.fc.p50).values
        mean_net = base * (1 - c.sc.cancel.mean(1))
        mk = sk.spot_price.values / cost - 1
        x, left = np.zeros(len(sk)), budget
        for i in np.argsort(-mk):
            take = min(mean_net[i], sk.allotment.values[i], left / cost[i])
            if take <= 0:
                break
            x[i] = take
            left -= take * cost[i]
        return x, cost, opt.salvage(sk, cost)

    def truth_matrices(self, n=300, seed=123):
        """Held-out realised season (simulator only). Same year-level shocks as observed history."""
        t = self.connector.market.truth(n=n, seed=seed)
        t["net"] = t.demand * (1 - t.cancel_rate)
        key = self.skus[["unit_id", "travel_week"]].rename(columns={"travel_week": "week"})
        D = t.pivot_table(index=["unit_id", "week"], columns="sim", values="net").reindex(
            pd.MultiIndex.from_frame(key)).values
        P = t.pivot_table(index=["unit_id", "week"], columns="sim", values="spot_price").reindex(
            pd.MultiIndex.from_frame(key)).values
        return D, P

    def backtest(self, budget=None, lam=None, n=300):
        d = self.s.desk
        B = budget or d.budget
        p, _, _ = self.plan(B, lam)
        plans = dict(self.baselines(B))
        plans["InvenAlpha (Mean-CVaR)"] = p.x
        D, P = self.truth_matrices(n)
        rows = []
        c = self.ctx
        xt, ct, vt = self.todays_practice(B)
        prof, cvar, _ = opt.evaluate(xt, ct, vt, D, P, c.alpha)
        sold = np.minimum(xt[:, None], D).sum(0)
        sp = pd.Series(ct * xt).groupby(c.skus.dest.values).sum()
        rows.append(dict(policy="Today's practice (naive forecast, buy now, markup-first)",
                         max_dest_share=float(sp.max() / max(sp.sum(), 1)), exp_profit=prof.mean(),
                         p5_profit=np.quantile(prof, 0.05), cvar95_loss=cvar, loss_prob=(prof < 0).mean(),
                         spend=ct @ xt, unsold_pct=float(np.mean(1 - sold / max(xt.sum(), 1))),
                         demand_served_pct=float(np.mean(sold / D.sum(0)))))
        for k, x in plans.items():
            prof, cvar, _ = opt.evaluate(x, c.cost, c.v, D, P, c.alpha)
            sold = np.minimum(x[:, None], D).sum(0)
            sp = pd.Series(c.cost * x).groupby(c.skus.dest.values).sum()
            rows.append(dict(policy=k, max_dest_share=float(sp.max() / max(sp.sum(), 1)), exp_profit=prof.mean(), p5_profit=np.quantile(prof, 0.05),
                             cvar95_loss=cvar, loss_prob=(prof < 0).mean(), spend=c.cost @ x,
                             unsold_pct=float(np.mean(1 - sold / max(x.sum(), 1))),
                             demand_served_pct=float(np.mean(sold / D.sum(0)))))
        return pd.DataFrame(rows), plans, (D, P)

    # ---------------- persistence ----------------
    def run_all(self, out_dir=None):
        out = out_dir or self.s.run_dir
        os.makedirs(out, exist_ok=True)
        d = self.s.desk
        p, pb, summ = self.plan()
        pb.to_csv(f"{out}/playbook.csv", index=False)
        bt, plans, (D, P) = self.backtest()
        bt.to_csv(f"{out}/backtest.csv", index=False)
        c = self.ctx
        rows = []
        xt, ct, vt = self.todays_practice(d.budget)
        for k, x in [("Today's practice (naive forecast, buy now, markup-first)", xt)] + list(plans.items()):
            cc, vv = (ct, vt) if k.startswith("Today") else (c.cost, c.v)
            prof, cvar, _ = opt.evaluate(x, cc, vv, D * 0.82, P * 0.94, c.alpha)
            rows.append(dict(policy=k, exp_profit=prof.mean(), p5_profit=np.quantile(prof, 0.05),
                             cvar95_loss=cvar, loss_prob=(prof < 0).mean()))
        pd.DataFrame(rows).to_csv(f"{out}/backtest_stress.csv", index=False)
        budgets = np.linspace(0.1, 1.6, 11) * d.budget
        an.budget_frontier(self.ctx, budgets, d.lam).to_csv(f"{out}/frontier.csv", index=False)
        an.risk_dial(self.ctx, [0, 0.25, 0.5, 1, 2, 4], d.budget).to_csv(f"{out}/risk_dial.csv", index=False)
        an.stress_tests(self.ctx, {"InvenAlpha (Mean-CVaR)": p.x, "Markup-first rule": plans["Markup-first rule"],
                                   "Per-SKU newsvendor": plans["Per-SKU newsvendor"]}).to_csv(f"{out}/stress.csv", index=False)
        an.contract_desk(self.ctx, pb).to_csv(f"{out}/contracts.csv", index=False)
        an.signal_scanner(self.hist, self.tables["signals"]).to_csv(f"{out}/signals_scan.csv", index=False)
        rp, _, rel = an.season_replay(self.ctx, p.x, D, P)
        rp2, _, rel2 = an.season_replay(self.ctx, p.x, D * 0.75, P * 0.94)
        pd.concat([rp.assign(world="Base season"), rp2.assign(world="Demand slump (-25%)")]).to_csv(
            f"{out}/replay.csv", index=False)
        json.dump({k: list(map(float, v)) for k, v in
                   {"base": [t[1] for t in self.timing]}.items()}, open(f"{out}/_timing.json", "w"))
        for prod in ("hotel", "air"):
            for h, tag in ((0.8, "weak"), (1.0, "normal"), (1.3, "hot")):
                self.pp.curve_table(prod, h).assign(product=prod, demand=tag).to_csv(
                    f"{out}/curve_{prod}_{tag}.csv", index=False)
        self.fc.assign(sku_id=self.skus.sku_id.values, lag_52=self.Fp.lag_52.values,
                       search_yoy=self.Fp.search_yoy.values).to_csv(f"{out}/forecast.csv", index=False)
        self.skus.to_csv(f"{out}/skus.csv", index=False)
        self.hist.to_csv(f"{out}/history.csv", index=False)
        self.tables["signals"].to_csv(f"{out}/signals.csv", index=False)
        np.save(f"{out}/scen_demand.npy", self.ctx.sc.demand.astype(np.float32))
        np.save(f"{out}/scen_price.npy", self.ctx.sc.price.astype(np.float32))
        self.importance.to_csv(f"{out}/feature_importance.csv")
        meta = dict(summary=summ, forecast=self.fc_metrics, unconstrain=self.unc, struct={k: v for k, v in self.struct.items() if k != "cancel"},
                    price_path=self.pp.params, desk=d.to_dict(), log=self.log, released_capital=rel,
                    released_capital_slump=rel2, shap={sid: sh for sid, sh in zip(self.skus.sku_id, self.shap)})
        json.dump(meta, open(f"{out}/meta.json", "w"), indent=2, default=float)
        return meta
