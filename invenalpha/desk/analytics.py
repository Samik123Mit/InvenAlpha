"""Desk analytics: budget frontier, risk dial, stress tests, contract-option pricing,
signal scanner and season replay with dynamic stop-loss."""
import numpy as np
import pandas as pd

from ..risk import optimizer as opt
from ..risk import scenarios as scn
from .playbook import pickup_frac, LEAD_MEAN


# ---------------- budget & risk ----------------
def budget_frontier(ctx, budgets, lam):
    out = []
    for B in budgets:
        p = opt.solve(ctx.skus, ctx.cost, ctx.cap, ctx.sc, B, lam=lam, alpha=ctx.alpha,
                      dest_cap=ctx.dest_cap, type_cap=ctx.type_cap)
        out.append(dict(budget=B, spend=p.spend, exp_profit=p.exp_profit, p5_profit=p.p5,
                        cvar95_loss=p.cvar, loss_prob=p.loss_prob, roi=p.exp_profit / max(p.spend, 1),
                        shadow_price=p.budget_dual))
    df = pd.DataFrame(out)
    df["marginal_profit_per_rupee"] = df.exp_profit.diff() / df.budget.diff()
    return df


def risk_dial(ctx, lams, budget):
    out = []
    for l in lams:
        p = opt.solve(ctx.skus, ctx.cost, ctx.cap, ctx.sc, budget, lam=l, alpha=ctx.alpha,
                      dest_cap=ctx.dest_cap, type_cap=ctx.type_cap)
        out.append(dict(lam=l, exp_profit=p.exp_profit, p5_profit=p.p5, cvar95_loss=p.cvar,
                        loss_prob=p.loss_prob, spend=p.spend))
    return pd.DataFrame(out)


# ---------------- stress ----------------
def stress_tests(ctx, plans):
    rows = []
    for key, sh in scn.STRESS.items():
        sc = scn.generate(ctx.skus, ctx.fc, ctx.struct, n=300, seed=ctx.seed + 1, shocks=sh or None)
        for name, x in plans.items():
            prof, cvar, _ = opt.evaluate(x, ctx.cost, ctx.v, sc.demand, sc.price, ctx.alpha)
            rows.append(dict(scenario=key, label=sh.get("label", "Base case"), policy=name,
                             exp_profit=prof.mean(), p5_profit=np.quantile(prof, 0.05), cvar95_loss=cvar,
                             loss_prob=(prof < 0).mean()))
    return pd.DataFrame(rows)


# ---------------- contract options ----------------
def _best_qty_value(D, P, c, v, cap, grid=40):
    qs = np.linspace(0, min(cap, np.quantile(D, 0.99)), grid)
    best = -np.inf
    for q in qs:
        val = ((P - v) * np.minimum(q, D)).mean() - (c - v) * q
        best = max(best, val)
    return best


def contract_desk(ctx, playbook, top=15):
    """Price the release right as an option: how much is +X pts refundability worth per unit,
    and what is the most we should pay the supplier for it."""
    rows = []
    idx = {s: i for i, s in enumerate(ctx.skus.sku_id)}
    cands = playbook[(playbook.buy_qty > 0)].head(60)
    for r in cands.itertuples():
        i = idx[r.sku_id]
        c = ctx.cost[i]
        D, P = ctx.sc.demand[i], ctx.sc.price[i]
        rf = ctx.skus.refund_frac.values[i]
        base = _best_qty_value(D, P, c, rf * c * opt.RELEASE_EFF, ctx.cap[i])
        for tgt, label in ((min(rf + 0.3, 0.9), "+30 pts release right"), (0.0, "convert to non-refundable")):
            if abs(tgt - rf) < 0.05:
                continue
            val = _best_qty_value(D, P, c, tgt * c * opt.RELEASE_EFF, ctx.cap[i])
            dv = val - base
            per_unit = dv / max(r.buy_qty, 1)
            rows.append(dict(sku_id=r.sku_id, contract=r.contract, refund_now=rf, refund_target=round(tgt, 2),
                             term=label, value_change=dv, value_per_unit=per_unit,
                             breakeven_premium_pct=per_unit / c * 100))
    df = pd.DataFrame(rows)
    if df.empty:
        return df
    up = df[df.term.str.startswith("+")].sort_values("value_change", ascending=False).head(top)
    dn = df[df.term.str.startswith("convert")]
    dn = dn.assign(discount_needed_pct=-dn.breakeven_premium_pct).sort_values("value_change", ascending=False).head(top)
    up["advice"] = [f"Ask for {t:.0%} release; worth paying up to {p:.1f}% more per unit" for t, p in
                    zip(up.refund_target, up.breakeven_premium_pct)]
    dn["advice"] = [f"Accept a hard block only at >= {d:.1f}% discount" for d in dn.discount_needed_pct]
    return pd.concat([up, dn], ignore_index=True)


# ---------------- signal scanner ----------------
def _best_lag(sig, dem, max_lag, min_n=15):
    best = (0, 0.0)
    for k in range(0, max_lag + 1):
        a, b = (sig[:len(sig) - k], dem[k:]) if k else (sig, dem)
        ok = ~np.isnan(a) & ~np.isnan(b)
        if ok.sum() < min_n or np.std(a[ok]) < 1e-9 or np.std(b[ok]) < 1e-9:
            continue
        r = np.corrcoef(a[ok], b[ok])[0, 1]
        if abs(r) > abs(best[1]) + 1e-3:
            best = (k, r)
    return best


def signal_scanner(hist, signals, max_lag=12):
    """Lead-lag scan per destination: which signal at week t best predicts demand at t+k?
    Search interest: weekly log levels (it carries the seasonal intent curve).
    FX and air capacity: year-over-year changes (level shifts), international only."""
    d = hist.groupby(["dest", "year", "week"], as_index=False).demand_hat.sum()
    m = d.merge(signals, on=["dest", "year", "week"], how="inner").sort_values(["dest", "year", "week"])
    rows = []
    for dest, g in m.groupby("dest"):
        dem = np.log(g.demand_hat.values + 1)
        k, r = _best_lag(np.log(g.search_index.values + 1), dem, max_lag)
        rows.append(dict(dest=dest, signal="Search interest", best_lead_weeks=k, corr=r, confidence="high"))
        gi = g.set_index(["year", "week"])
        def yoy(col):
            s = gi[col]
            prev = pd.Series(s.values, index=pd.MultiIndex.from_tuples([(y + 1, w) for y, w in s.index]))
            return np.log(s / prev.reindex(s.index).values).values
        dy = yoy("demand_hat")
        for col, label in (("fx_inr", "FX (INR)"), ("air_capacity", "Air seat capacity")):
            sig = yoy(col)
            if np.nanstd(sig) < 1e-9:
                rows.append(dict(dest=dest, signal=label, best_lead_weeks=np.nan, corr=np.nan, confidence="n/a (domestic)"))
                continue
            k, r = _best_lag(sig, dy, 4)
            nyrs = len(gi.index.get_level_values(0).unique()) - 1
            rows.append(dict(dest=dest, signal=label, best_lead_weeks=k, corr=r,
                             confidence="high" if nyrs >= 5 else f"low ({nyrs} YoY seasons)"))
    return pd.DataFrame(rows)


# ---------------- season replay ----------------
def season_replay(ctx, x, truth_demand, truth_price):
    """Replay realised seasons. Bookings arrive on an exponential lead-time curve; at the release
    checkpoint the desk compares pickup with plan and releases surplus (dynamic stop-loss).
    Compares: Hold (no rule), InvenAlpha trigger, Perfect hindsight."""
    sk = ctx.skus
    c, rf = ctx.cost, sk.refund_frac.values
    S = truth_demand.shape[1]
    rng = np.random.default_rng(5)
    res = {"Hold to travel date": np.zeros(S), "InvenAlpha stop-loss": np.zeros(S), "Perfect hindsight": np.zeros(S)}
    released = np.zeros(S)
    for i in range(len(sk)):
        if x[i] < 1:
            continue
        D, P = truth_demand[i], truth_price[i]
        pf = pickup_frac(sk["product"].values[i], sk.release_days.values[i])
        pick = rng.binomial(np.maximum(D, 0).astype(int), pf)
        proj = pick / pf
        p50 = ctx.fc.p50.values[i] * (1 - ctx.sc.cancel[i].mean())
        est = 0.7 * proj + 0.3 * p50  # shrink noisy early pickup toward the forecast
        fire = (pick < ctx.trigger[i]) & (rf[i] > 0.05)
        keep_rule = np.where(fire, np.minimum(x[i], np.maximum(est * 1.1, pick)), x[i])
        rel_rule = x[i] - keep_rule
        hold = P * np.minimum(D, x[i]) - c[i] * x[i]
        rule = P * np.minimum(D, keep_rule) - c[i] * x[i] + rf[i] * c[i] * rel_rule
        keep_pf = np.minimum(D, x[i])
        perf = P * keep_pf - c[i] * x[i] + rf[i] * c[i] * (x[i] - keep_pf)
        res["Hold to travel date"] += hold
        res["InvenAlpha stop-loss"] += rule
        res["Perfect hindsight"] += perf
        released += rel_rule * c[i]
    out = pd.DataFrame([dict(policy=k, exp_profit=v.mean(), p5_profit=np.quantile(v, 0.05),
                             worst=v.min(), loss_prob=(v < 0).mean()) for k, v in res.items()])
    return out, {k: v for k, v in res.items()}, released.mean()
