"""Correlated Monte Carlo: Gaussian-copula factor model.
z_i = sqrt(rg) G + sqrt(rd) F_dest(i) + sqrt(1-rg-rd) e_i ; hotel and air into the same destination
share F_dest, so a Goa slump hits Goa rooms and BOM-GOA seats together.
Marginal demand is log-normal fitted to the P10/P50/P90 forecast. Cancellations ~ Beta per unit.
Sell price moves with demand via an elasticity learned from history."""
from dataclasses import dataclass
import numpy as np
import pandas as pd

Z90 = 1.2815515655446004


@dataclass
class ScenarioSet:
    demand: np.ndarray      # (n_sku, S) net sellable demand
    price: np.ndarray       # (n_sku, S) unit sell price
    gross: np.ndarray
    cancel: np.ndarray
    z: np.ndarray
    meta: dict


def estimate_structure(hist, preds_hist):
    """Estimate within-destination correlation, cancellation and price elasticity from history."""
    r = preds_hist.assign(res=np.log((preds_hist.actual + 1) / (preds_hist.p50 + 1)))
    piv = r.pivot_table(index=["year", "week"], columns="unit_id", values="res")
    C = piv.corr().values
    dest_of = r.drop_duplicates("unit_id").set_index("unit_id").dest.reindex(piv.columns).to_numpy(dtype=object)
    same = (dest_of[:, None] == dest_of[None, :]) & ~np.eye(len(dest_of), dtype=bool)
    diff = dest_of[:, None] != dest_of[None, :]
    rd_total = float(np.nanmean(C[same])) if same.any() else 0.3
    rg = float(np.clip(np.nanmean(C[diff]), 0.0, 0.3))
    rd = float(np.clip(rd_total - rg, 0.05, 0.85 - rg))
    canc = hist.assign(cr=hist.cancels / hist.bookings.clip(lower=1)).groupby("unit_id").cr.agg(["mean", "std"])
    h = hist.assign(lp=np.log(hist.spot_price),
                    ld=np.log((hist.demand_hat + 1) / hist.groupby(["unit_id", "week"]).demand_hat.transform("mean").add(1)))
    h["lp"] = h.lp - h.groupby(["unit_id", "week"]).lp.transform("mean")
    elast = float(np.polyfit(h.ld, h.lp, 1)[0])
    return dict(rg=rg, rd=rd, cancel=canc, elasticity=float(np.clip(elast, 0, 1.0)))


def generate(skus, fc, struct, n=300, seed=0, shocks=None):
    """skus: plan SKU frame; fc: aligned P10/P50/P90; shocks: optional stress dict."""
    rng = np.random.default_rng(seed)
    n_sku = len(skus)
    rg, rd = struct["rg"], struct["rd"]
    dests = skus.dest.values
    G = rng.normal(size=n)
    F = {d: rng.normal(size=n) for d in np.unique(dests)}
    E = rng.normal(size=(n_sku, n))
    Fd = np.vstack([F[d] for d in dests])
    z = np.sqrt(rg) * G[None, :] + np.sqrt(rd) * Fd + np.sqrt(max(1 - rg - rd, 0.01)) * E
    mu = np.log(fc.p50.values)[:, None]
    sig = np.clip((np.log(fc.p90.values) - np.log(fc.p10.values)) / (2 * Z90), 0.05, 1.5)[:, None]
    gross = np.exp(mu + sig * z)
    cm = struct["cancel"].reindex(skus.unit_id)
    m = np.clip(cm["mean"].fillna(0.25).values, 0.01, 0.9)[:, None]
    v = np.clip(cm["std"].fillna(0.08).values ** 2, 1e-4, None)[:, None]
    k = np.clip(m * (1 - m) / v - 1, 2, 500)
    cancel = rng.beta(m * k, (1 - m) * k, size=(n_sku, n))
    price = skus.spot_price.values[:, None] * np.exp(struct["elasticity"] * sig * z)
    if shocks:
        gross, cancel, price = apply_shocks(skus, gross, cancel, price, shocks)
    demand = gross * (1 - cancel)
    return ScenarioSet(demand=demand, price=price, gross=gross, cancel=cancel, z=z,
                       meta=dict(n=n, seed=seed, rg=rg, rd=rd, elasticity=struct["elasticity"]))


STRESS = {
    "base": {},
    "dest_crash": {"label": "Dubai demand -35% (geopolitical shock)", "dest": {"DXB": 0.65}},
    "inr_fall": {"label": "INR falls 8%: outbound demand -16%, INR prices +8%", "intl_demand": 0.84, "intl_price": 1.08},
    "cancel_spike": {"label": "Cancellations +15 pts (pandemic-style scare)", "cancel_add": 0.15},
    "capacity_cut": {"label": "Airline capacity -20%: fares +12%, hotel demand -8%", "air_price": 1.12, "hotel_demand": 0.92},
    "recession": {"label": "Global slowdown: all demand -18%, prices -6%", "all_demand": 0.82, "all_price": 0.94},
}


def apply_shocks(skus, gross, cancel, price, sh):
    gross, cancel, price = gross.copy(), cancel.copy(), price.copy()
    intl = skus.fx_exposed.values.astype(bool)
    air = (skus["product"] == "air").values
    for d, f in sh.get("dest", {}).items():
        gross[(skus.dest == d).values] *= f
    if "intl_demand" in sh:
        gross[intl] *= sh["intl_demand"]
        price[intl] *= sh["intl_price"]
    if "cancel_add" in sh:
        cancel = np.clip(cancel + sh["cancel_add"], 0, 0.95)
    if "air_price" in sh:
        price[air] *= sh["air_price"]
        gross[~air] *= sh["hotel_demand"]
    if "all_demand" in sh:
        gross *= sh["all_demand"]
        price *= sh["all_price"]
    return gross, cancel, price


def generate_mixed(skus, fc, struct, n=300, seed=0, stress_weight=0.2):
    """Robust scenario set: (1 - w) base scenarios + w spread evenly over the stress library,
    so the CVaR tail 'sees' shocks that history has not shown yet."""
    keys = [k for k in STRESS if k != "base"]
    n_st = int(round(n * stress_weight / len(keys))) if stress_weight > 0 else 0
    n_base = n - n_st * len(keys)
    parts = [generate(skus, fc, struct, n=n_base, seed=seed)]
    for j, k in enumerate(keys):
        if n_st:
            parts.append(generate(skus, fc, struct, n=n_st, seed=seed + 100 + j, shocks=STRESS[k]))
    cat = lambda a: np.concatenate([getattr(p, a) for p in parts], axis=1)
    tags = np.concatenate([["base"] * n_base] + [[k] * n_st for k in keys if n_st])
    return ScenarioSet(demand=cat("demand"), price=cat("price"), gross=cat("gross"), cancel=cat("cancel"),
                       z=cat("z"), meta=dict(n=n, seed=seed, rg=struct["rg"], rd=struct["rd"],
                                             elasticity=struct["elasticity"], stress_weight=stress_weight,
                                             tags=tags.tolist()))
