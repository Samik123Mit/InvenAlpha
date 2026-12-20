"""EM unconstraining for censored (sold-out) demand.

A sold-out week only shows capacity; true demand was >= capacity. We fit a censored log-normal
(Tobit) model log D_it = a_unit + b_(dest,product,year,week) + e, sigma pooled per product, by EM:
  E-step: censored rows get E[log D | log D >= log cap]
  M-step: re-estimate the two-way effects by alternating means.
The cross-unit week effect lets a sold-out hotel borrow the peak signal from unconstrained
neighbours in the same destination-week (classic EM unconstraining, Weatherford & Polt 2002,
extended with pooling). Final estimate uses the closed-form log-normal tail mean."""
import numpy as np
import pandas as pd
from scipy.stats import norm


def em_unconstrain(df, value="bookings", cap="capacity", censored="sold_out", n_iter=40):
    d = df.copy().reset_index(drop=True)
    cen = d[censored].values == 1
    lc = np.log(d[cap].values + 1.0)
    x = np.log(d[value].values + 1.0)
    obs = x.copy()
    gu = d.unit_id.values
    gw = (d.dest.astype(str) + "|" + d["product"].astype(str) + "|" + d.year.astype(str) + "|" + d.week.astype(str)).values
    gp = d["product"].values
    a = pd.Series(0.0, index=pd.unique(gu))
    for _ in range(n_iter):
        b = pd.Series(x - a.reindex(gu).values).groupby(gw).transform("mean").values
        a = pd.Series(x - b).groupby(gu).mean()
        mu = a.reindex(gu).values + b
        res = pd.Series((obs - mu)[~cen]).groupby(gp[~cen]).std()
        sig = np.clip(pd.Series(gp).map(res).fillna(0.3).values, 0.05, None)
        al = (lc - mu) / sig
        tail = norm.pdf(al) / np.clip(1 - norm.cdf(al), 1e-9, None)
        new = np.where(cen, np.maximum(mu + sig * tail, lc), obs)
        if np.max(np.abs(new - x)) < 1e-3:
            x = new
            break
        x = new
    al = (lc - mu) / sig
    tail_mean = np.exp(mu + sig ** 2 / 2) * norm.cdf(sig - al) / np.clip(1 - norm.cdf(al), 1e-9, None) - 1
    d["demand_hat"] = np.where(cen, np.maximum(tail_mean, d[cap].values), d[value].values).astype(float)
    return d


def unconstraining_report(d):
    """Only available on simulated data where true_demand is known."""
    if "true_demand" not in d:
        return {}
    c = d[d.sold_out == 1]
    if c.empty:
        return {}
    raw = np.mean(np.abs(c.bookings - c.true_demand) / c.true_demand)
    em = np.mean(np.abs(c.demand_hat - c.true_demand) / c.true_demand)
    return {"censored_weeks": int(len(c)), "raw_mape": float(raw), "em_mape": float(em)}
