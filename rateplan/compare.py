"""Rate-plan extension, run beside the original engine (nothing in invenalpha/ is changed).
Splits each hotel's simulated demand into 6 rate plans, trains the same quantile model at that
level, optimises the same budget, and replays both plans on the same held-out season."""
import sys, json, time, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import numpy as np, pandas as pd
from invenalpha.config import Settings
from invenalpha.engine import Engine
from invenalpha.forecast import quantile as Q
from invenalpha.risk import scenarios as scn, optimizer as opt

PLANS = pd.DataFrame([
    ("P1", "Standard", "Room only", "Double", "Non-refundable", 0.90, .20),
    ("P2", "Standard", "Room only", "Double", "Refundable", 1.00, .20),
    ("P3", "Standard", "Breakfast", "Double", "Refundable", 1.12, .30),
    ("P4", "Standard", "Breakfast", "Triple", "Refundable", 1.35, .10),
    ("P5", "Deluxe", "Breakfast", "Double", "Refundable", 1.40, .12),
    ("P6", "Deluxe", "All meals", "Double", "Refundable", 1.75, .08),
], columns=["plan", "room_type", "meal_plan", "occupancy", "cancellation", "mult", "share"])
K = len(PLANS)
NR = (PLANS.cancellation == "Non-refundable").values
HOL = np.array([0, 0, 0, .25, 0, .25])      # families: triple and all-meal plans rise in weeks 51, 52
BASE_F = list(Q.FEATURES)
PLAN_F = ["plan_c", "deluxe", "meal_c", "triple", "refundable", "share_ly"]
RECENT = "share_recent_chg"


def shares(units, drift, seed, years=4):
    r = np.random.default_rng(seed + 5000)
    base = np.log(PLANS.share.values) + r.normal(0, .35, (len(units), K))
    out, cur = {}, base.copy()
    for y in range(years):
        if y:
            cur = cur + drift * (r.normal(0, 1, K)[None] + r.normal(0, 1, cur.shape)) / np.sqrt(2)
        out[y] = cur.copy()
    return out


def soft(l):
    e = np.exp(l - l.max(-1, keepdims=True)); return e / e.sum(-1, keepdims=True)


def split(df, col, sh, uidx, rng):
    """Multinomial split of an integer column into plans; plan totals equal the hotel total exactly."""
    l = np.stack([sh[y][uidx[u]] for u, y in zip(df.unit_id, df.year)])
    l = l + HOL * np.isin(df.week.values, (51, 52))[:, None]
    p = soft(l + rng.normal(0, .08, l.shape))
    return rng.multinomial(df[col].values.astype(int), p), p


def fit_predict(F, feats):
    Q.FEATURES[:] = feats
    try:
        tr, cal, te = F[F.year == 1], F[(F.year == 2) & (F.week <= 26)], F[(F.year == 2) & (F.week > 26)]
        m = Q.QuantileForecaster().fit(tr, tr.y); m.calibrate(cal, cal.y)
        return te, m.predict(te)
    finally:
        Q.FEATURES[:] = BASE_F


def final_model(F, Fp, feats):
    Q.FEATURES[:] = feats
    try:
        last = F[F.year == F.year.max()].week.max()
        cal = F[(F.year == F.year.max()) & (F.week > last - 13)]; tr = F.drop(cal.index)
        m = Q.QuantileForecaster().fit(tr, tr.y); m.calibrate(cal, cal.y)
        return m.predict(Fp).reset_index(drop=True), m.importance()
    finally:
        Q.FEATURES[:] = BASE_F


wape = lambda y, p: float(np.abs(np.asarray(y) - np.asarray(p)).sum() / np.asarray(y).sum())


def add_plan_feats(F, H):
    """share_ly: plan's share in the same 3 weeks last year. share_recent_chg: share over the latest 13
    weeks known 10 weeks before travel, against the same 13 weeks a year earlier (recency)."""
    F["plan"] = F.unit_id.str[-2:]; F["hotel"] = F.unit_id.str[:-3]
    p = PLANS.set_index("plan")
    F["plan_c"] = F.plan.str[1].astype(int); F["deluxe"] = (F.plan.map(p.room_type) == "Deluxe").astype(int)
    F["meal_c"] = F.plan.map(p.meal_plan).map({"Room only": 0, "Breakfast": 1, "All meals": 2})
    F["triple"] = (F.plan.map(p.occupancy) == "Triple").astype(int)
    F["refundable"] = (F.plan.map(p.cancellation) == "Refundable").astype(int)
    h = H.assign(t=H.year * 52 + H.week - 1)
    T = h.t.max() + 1
    piv = h.pivot_table(index="unit_id", columns="t", values="demand_hat").reindex(columns=range(T))
    tot = piv.groupby(piv.index.str[:-3]).transform("sum")
    cp = np.concatenate([np.zeros((len(piv), 1)), piv.fillna(0).values.cumsum(1)], 1)
    ct = np.concatenate([np.zeros((len(piv), 1)), tot.fillna(0).values.cumsum(1)], 1)
    ix = {u: i for i, u in enumerate(piv.index)}
    i = F.unit_id.map(ix).values; t = (F.year * 52 + F.week - 1).values
    def sh(a, b):
        a, b = np.clip(a, 0, T), np.clip(b, 0, T); n = cp[i, b] - cp[i, a]; d = ct[i, b] - ct[i, a]
        return np.where(d > 0, n / np.maximum(d, 1), np.nan)
    ly = sh(t - 53, t - 50); e = np.minimum(t - 9, T)
    rec, prv = sh(e - 13, e), sh(e - 65, e - 52)
    F["share_ly"] = ly; F["share_recent"] = rec
    F[RECENT] = np.log(np.clip(rec, .005, 1) / np.clip(prv, .005, 1))
    return F


def norm_share(F, col):
    return F[col] / F.groupby(["hotel", "year", "week"])[col].transform("sum")


def run(seed, drift, S=150, eng_cache={}, save=None):
    if seed not in eng_cache:
        s = Settings(); s.sim.seed = seed; e = Engine(s); e.fit(); p, _, _ = e.plan(); eng_cache[seed] = (e, p)
    e, p0 = eng_cache[seed]
    rng = np.random.default_rng(seed + 77)
    B = e.s.desk.budget
    H = e.hist; hh = H[H["product"] == "hotel"].reset_index(drop=True)
    hu = e.units[e.units["product"] == "hotel"].reset_index(drop=True)
    uidx = {u: i for i, u in enumerate(hu.unit_id)}
    sh = shares(hu, drift, seed)
    # ---- history at rate-plan level
    td, p = split(hh, "true_demand", sh, uidx, rng)
    bk = np.where(hh.sold_out.values[:, None] == 1, 0, td)
    so = hh.sold_out.values == 1
    if so.any(): bk[so] = [rng.multinomial(int(b), q) for b, q in zip(hh.bookings.values[so], p[so])]
    cn = np.zeros_like(bk)
    nr = np.where(NR)[0][0]
    cn[:, nr] = np.minimum(rng.binomial(bk[:, nr], .04), hh.cancels.values)
    rest = hh.cancels.values - cn[:, nr]
    w = bk * ~NR; w = w / np.maximum(w.sum(1, keepdims=True), 1)
    cn[:, ~NR] = np.minimum(np.round(rest[:, None] * w[:, ~NR]).astype(int), bk[:, ~NR])
    # price multipliers are normalised so each hotel's average price is unchanged
    m0 = soft(sh[0]) @ PLANS.mult.values
    mult = PLANS.mult.values[None] / m0[:, None]
    rows = []
    for j, pl in enumerate(PLANS.itertuples()):
        d = hh[["product", "dest", "year", "week", "sold_out"]].copy()
        d["hotel_id"] = hh.unit_id; d["unit_id"] = hh.unit_id + "-" + pl.plan; d["plan"] = pl.plan
        d["true_demand"] = td[:, j]; d["bookings"] = bk[:, j]; d["cancels"] = cn[:, j]
        d["demand_hat"] = hh.demand_hat.values * bk[:, j] / np.maximum(hh.bookings.values, 1)
        d["spot_price"] = hh.spot_price.values * mult[hh.unit_id.map(uidx).values, j]
        rows.append(d)
    HP = pd.concat(rows, ignore_index=True)
    chk = dict(bookings_match=bool((HP.bookings.sum() == hh.bookings.sum()) and
               np.array_equal(HP.groupby(["hotel_id", "year", "week"]).bookings.sum().values, hh.groupby(["unit_id", "year", "week"]).bookings.sum().values)),
               demand_match=bool(HP.true_demand.sum() == hh.true_demand.sum()), history_rows=len(HP))
    up = pd.concat([hu.assign(unit_id=hu.unit_id + "-" + q) for q in PLANS.plan], ignore_index=True)
    sg = e.tables["signals"]
    key = HP[HP.year >= 1][["unit_id", "year", "week"]].reset_index(drop=True)
    F = add_plan_feats(Q.build_features(HP, sg, up, key), HP)
    F = F.merge(HP[["unit_id", "year", "week", "demand_hat", "true_demand"]], on=["unit_id", "year", "week"]); F["y"] = F.demand_hat
    # ---- previous model on the same held-out weeks
    rk = H[H.year >= 1][["unit_id", "year", "week", "demand_hat"]]
    F0 = Q.build_features(H, sg, e.units, rk[["unit_id", "year", "week"]]); F0["y"] = rk.demand_hat.values
    te0, P0 = fit_predict(F0, BASE_F)
    hp50 = te0[["unit_id", "year", "week"]].assign(h50=P0.p50.values).rename(columns={"unit_id": "hotel"})
    te, P1 = fit_predict(F, BASE_F + PLAN_F)
    _, P2 = fit_predict(F, BASE_F + PLAN_F + [RECENT])
    te = te.merge(hp50, on=["hotel", "year", "week"], how="left")
    y = te.true_demand
    old = te.h50 * norm_share(te, "share_ly"); rec = te.h50 * norm_share(te, "share_recent")
    te["new"] = P2.p50.values; te["old"] = old
    g = te.groupby(["hotel", "year", "week"])
    fc = dict(previous_last_year_split=wape(y, old), simple_recent_split=wape(y, rec),
              hybrid=wape(y, te.h50 * norm_share(te, 'new')), new_no_recency=wape(y, P1.p50), new=wape(y, P2.p50),
              hotel_total_previous=wape(g.true_demand.sum(), g.h50.first()), hotel_total_new=wape(g.true_demand.sum(), g.new.sum()),
              coverage_new=Q.coverage(y.values, P2.p10.values, P2.p90.values), n=len(te))
    # ---- plan season
    c = e.ctx; sk = c.skus.reset_index(drop=True); ih = np.where(sk["product"] == "hotel")[0]; ia = np.where(sk["product"] == "air")[0]
    parts = []
    for j, pl in enumerate(PLANS.itertuples()):
        a = sk.iloc[ih].copy(); a["src"] = ih; a["hotel"] = a.unit_id; a["unit_id"] += "-" + pl.plan; a["sku_id"] += "-" + pl.plan; a["plan"] = pl.plan
        mm = mult[a.hotel.map(uidx).values, j]
        a["spot_price"] = a.spot_price * mm; a["cost"] = c.cost[ih] * mm; parts.append(a)
    X = pd.concat(parts, ignore_index=True)
    pr = pd.DataFrame(dict(unit_id=X.unit_id, year=e.s.sim.history_years, week=X.travel_week))
    Fp = add_plan_feats(Q.build_features(HP, sg, up, pr), HP)
    fcn, imp = final_model(F, Fp, BASE_F + PLAN_F + [RECENT])
    sly, srec = norm_share(Fp, "share_ly").values, norm_share(Fp, "share_recent").values
    capn = c.cap[X.src.values] * np.minimum(np.maximum(sly, srec) * 1.6, 1)
    A = sk.iloc[ia].copy(); A["cost"] = c.cost[ia]
    allsk = pd.concat([X, A], ignore_index=True)
    allfc = pd.concat([fcn, c.fc.iloc[ia].reset_index(drop=True)], ignore_index=True)
    cost = allsk.cost.values.astype(float); cap = np.r_[capn, c.cap[ia]]
    HA = pd.concat([HP, H[H["product"] == "air"]], ignore_index=True)
    st = dict(e.struct); st["cancel"] = HA.assign(cr=HA.cancels / HA.bookings.clip(lower=1)).groupby("unit_id").cr.agg(["mean", "std"])
    sc = scn.generate(allsk, allfc, st, n=S, seed=e.s.desk.seed)
    # expected fill of a wait decision is handled in the engine's cost/cap, reused unchanged
    pn = opt.solve(allsk, cost, cap, sc, B, lam=.5, alpha=.95, dest_cap=c.dest_cap, type_cap=c.type_cap, time_limit=400)
    v = opt.salvage(allsk, cost); nh = len(X)
    def spread(q): return np.r_[p0.x[X.src.values] * q, p0.x[ia]]
    # ---- same held-out season for both, split into plans
    D0, PR0 = e.truth_matrices(300, seed=seed)
    t = e.connector.market.truth(n=300, seed=seed); tb = t[t["product"] == "hotel"].reset_index(drop=True)
    d3, _ = split(tb, "demand", sh, uidx, np.random.default_rng(seed + 9))
    cr = tb.cancel_rate.values; snr = d3[:, nr] / np.maximum(d3.sum(1), 1)
    rr = np.clip((cr - .04 * snr) / np.maximum(1 - snr, .05), 0, .95)
    net = d3 * (1 - np.where(NR[None], .04, rr[:, None]))
    N = net.reshape(-1, K); D = np.zeros((nh, 300))
    pos = {(u, wk): i for i, (u, wk) in enumerate(zip(sk.unit_id, sk.travel_week))}
    ri = np.array([pos[k] for k in zip(tb.unit_id, tb.week)]); inv = {a: b for b, a in enumerate(ih)}; ri = np.array([inv[a] for a in ri])
    for j in range(K): D[j * len(ih) + ri, tb.sim.values] = N[:, j]
    DD = np.vstack([D, D0[ia]]); PP = np.vstack([PR0[X.src.values] * (X.spot_price.values / sk.spot_price.values[X.src.values])[:, None], PR0[ia]])
    def score(x):
        x = np.asarray(x); k = B / max(cost @ x, 1); x = x * min(k, 1)
        pf, cv, _ = opt.evaluate(x, cost, v, DD, PP); sold = np.minimum(x[:, None], DD).sum(0)
        hs = np.minimum(x[:nh, None], DD[:nh]).sum(0)
        return dict(spend=cost @ x, exp_profit=pf.mean(), p5=np.quantile(pf, .05), loss_prob=(pf < 0).mean(),
                    unsold=1 - sold.mean() / x.sum(), hotel_unsold=1 - hs.mean() / max(x[:nh].sum(), 1), hotel_nights=x[:nh].sum())
    pf0, _, _ = opt.evaluate(p0.x, c.cost, c.v, D0, PR0)
    buy = dict(previous_as_reported=dict(spend=c.cost @ p0.x, exp_profit=pf0.mean(), p5=np.quantile(pf0, .05), loss_prob=(pf0 < 0).mean()),
               previous_split_last_year=score(spread(sly)), previous_split_recent=score(spread(srec)), new=score(pn.x), hybrid=score(spread(norm_share(X.assign(year=3,week=X.travel_week,f=fcn.p50.values), 'f').values)))
    res = dict(seed=seed, drift=drift, check=chk, forecast=fc, buying=buy, lp=dict(status=pn.status, s=pn.solve_s),
               over_allot=int((np.bincount(X.src, pn.x[:nh], len(sk))[ih] > c.cap[ih] + 1).sum()), importance=imp.round(0).to_dict())
    if save:
        os.makedirs(save, exist_ok=True)
        lyr = HP[(HP.year == 2)].groupby(["unit_id", "week"]).true_demand.sum()
        out = X.assign(**{k: X.plan.map(PLANS.set_index("plan")[k]) for k in ["room_type", "meal_plan", "occupancy", "cancellation"]})
        out["demand_last_year"] = [lyr.get((u, w), np.nan) for u, w in zip(X.unit_id, X.travel_week)]
        out["p10"], out["p50"], out["p90"] = fcn.p10.values, fcn.p50.values, fcn.p90.values
        out["previous_qty"] = spread(sly)[:nh]; out["new_qty"] = pn.x[:nh]; out["held_out_net_demand"] = D.mean(1)
        out["hotel_id"] = out.hotel
        out[["sku_id", "hotel_id", "dest", "travel_week", "plan", "room_type", "meal_plan", "occupancy", "cancellation", "cost", "spot_price", "refund_frac", "contract", "demand_last_year", "p10", "p50", "p90", "held_out_net_demand", "previous_qty", "new_qty"]].to_csv(f"{save}/plan_season.csv", index=False)
        HP.to_csv(f"{save}/history_by_rate_plan.csv", index=False)
    return res


if __name__ == "__main__":
    seeds = [int(a) for a in sys.argv[1].split(",")]; drifts = [float(a) for a in sys.argv[2].split(",")]
    for s in seeds:
        for d in drifts:
            t0 = time.time(); r = run(s, d, save="rateplan/out" if (s == 1 and d == .15) else None)
            json.dump(r, open(f"rateplan/r_{s}_{d}.json", "w"), default=float, indent=1)
            print(json.dumps(r, default=float), round(time.time() - t0), "s", flush=True)
