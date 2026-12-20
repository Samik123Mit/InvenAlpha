"""Probabilistic demand forecaster: LightGBM quantile regression (P10/P50/P90)
on calendar, event, signal-momentum and lag features, with a seasonal-naive baseline."""
import numpy as np
import pandas as pd
import lightgbm as lgb

QUANTILES = (0.1, 0.5, 0.9)
HORIZON_WK = 10
FEATURES = ["product_c", "dest_c", "intl", "star_or_cabin", "week", "wsin", "wcos", "event_uplift",
            "lag_52", "lag_52_dest", "search_yoy", "search_level", "fx_chg", "cap_chg", "year"]


def _asof(year, week, h=HORIZON_WK):
    w = week - h
    return (year, w) if w >= 1 else (year - 1, w + 52)


def build_features(hist, signals, units, rows):
    """rows: DataFrame with unit_id, year, week (target). Features use only info known HORIZON_WK
    weeks before the target week (signal momentum as of that date) plus last-year lags."""
    f = rows.reset_index(drop=True).merge(units[["unit_id", "product", "dest", "intl", "star_or_cabin"]],
                                          on="unit_id", how="left")
    f["product_c"] = (f["product"] == "air").astype(int)
    f["dest_c"] = f.dest.map({d: i for i, d in enumerate(sorted(units.dest.unique()))})
    f["wsin"], f["wcos"] = np.sin(2 * np.pi * f.week / 52), np.cos(2 * np.pi * f.week / 52)
    ev = signals[["dest", "year", "week", "event_uplift"]]
    f = f.merge(ev, on=["dest", "year", "week"], how="left")
    evp = ev.assign(year=ev.year + 1).rename(columns={"event_uplift": "ev_prev"})
    f = f.merge(evp, on=["dest", "year", "week"], how="left")
    f["event_uplift"] = f.event_uplift.fillna(f.ev_prev).fillna(1.0)
    lag = hist[["unit_id", "year", "week", "demand_hat"]].assign(year=hist.year + 1).rename(columns={"demand_hat": "lag_52"})
    f = f.merge(lag, on=["unit_id", "year", "week"], how="left")
    sm = []
    for dw in (-1, 0, 1):
        t = hist[["unit_id", "year", "week", "demand_hat"]].copy()
        t["week"] = (t.week - 1 - dw) % 52 + 1
        sm.append(t)
    sm = pd.concat(sm).groupby(["unit_id", "year", "week"], as_index=False).demand_hat.mean()
    sm = sm.assign(year=sm.year + 1).rename(columns={"demand_hat": "base_52"})
    f = f.merge(sm, on=["unit_id", "year", "week"], how="left")
    dl = hist.groupby(["dest", "year", "week"], as_index=False).demand_hat.sum()
    dl = dl.assign(year=dl.year + 1).rename(columns={"demand_hat": "lag_52_dest"})
    f = f.merge(dl, on=["dest", "year", "week"], how="left")
    sg = signals.sort_values(["dest", "year", "week"]).copy()
    sg["t"] = sg.year * 52 + sg.week - 1
    for c in ("search_index", "fx_inr", "air_capacity"):
        sg[c + "_r"] = sg.groupby("dest")[c].transform(lambda x: x.rolling(4, min_periods=1).mean())
    ta = f.year * 52 + f.week - 1 - HORIZON_WK
    grid = []
    for d, g in sg.groupby("dest"):  # forward-fill so the plan season uses the latest observed signal
        full = pd.DataFrame({"t": np.arange(g.t.min(), max(g.t.max(), int(ta.max())) + 1)})
        grid.append(full.merge(g, on="t", how="left").assign(dest=d).ffill())
    sg = pd.concat(grid)
    look = sg.set_index(["dest", "t"])[["search_index_r", "fx_inr_r", "air_capacity_r"]]
    cur = look.reindex(pd.MultiIndex.from_arrays([f.dest, ta])).values
    prv = look.reindex(pd.MultiIndex.from_arrays([f.dest, ta - 52])).values
    with np.errstate(divide="ignore", invalid="ignore"):
        f["search_yoy"] = cur[:, 0] / prv[:, 0]
        f["search_level"] = cur[:, 0]
        f["fx_chg"] = cur[:, 1] / prv[:, 1] - 1
        f["cap_chg"] = cur[:, 2] / prv[:, 2] - 1
    return f.drop(columns=["ev_prev"])


class QuantileForecaster:
    def __init__(self, quantiles=QUANTILES, seed=0):
        self.q = quantiles
        self.seed = seed
        self.models = {}

    def _base(self, X):
        b = X["base_52"].copy()
        return b.fillna(X["lag_52"]).fillna(np.nanmedian(b)).clip(lower=1.0).values

    def fit(self, X, y):
        """Target is the log year-over-year ratio vs last year's smoothed same week, so the
        trees learn growth and shocks and can extrapolate beyond past levels."""
        yt = np.log((np.asarray(y, float) + 1) / (self._base(X) + 1))
        for q in self.q:
            m = lgb.LGBMRegressor(objective="quantile", alpha=q, n_estimators=400, learning_rate=0.04,
                                  num_leaves=31, min_child_samples=20, subsample=0.8, subsample_freq=1,
                                  colsample_bytree=0.8, random_state=self.seed, verbose=-1)
            m.fit(X[FEATURES], yt)
            self.models[q] = m
        return self

    def _raw(self, X):
        b = self._base(X)[:, None] + 1
        R = np.column_stack([self.models[q].predict(X[FEATURES]) for q in self.q])
        R.sort(axis=1)  # no quantile crossing
        P = np.clip(b * np.exp(R) - 1, 0.5, None)
        return P

    def calibrate(self, X, y, target=0.8):
        """Conformalized quantile regression (Romano et al. 2019) in log space: widen P10/P90 so
        the held-out interval hits its nominal 80% coverage."""
        P = np.log(self._raw(X))
        ly = np.log(np.clip(np.asarray(y, float), 0.5, None))
        score = np.maximum(P[:, 0] - ly, ly - P[:, 2])
        n = len(score)
        self.conformal = float(np.quantile(score, min(1.0, np.ceil((n + 1) * target) / n)))
        return self.conformal

    def predict(self, X):
        P = self._raw(X)
        e = getattr(self, "conformal", 0.0)
        P[:, 0] = P[:, 0] * np.exp(-e)
        P[:, 2] = P[:, 2] * np.exp(e)
        return pd.DataFrame(P, columns=[f"p{int(q*100)}" for q in self.q], index=X.index)

    def explain(self, X, top=3):
        """SHAP contributions of the P50 model (LightGBM TreeSHAP)."""
        c = self.models[0.5].predict(X[FEATURES], pred_contrib=True)[:, :-1]
        names = np.array(FEATURES)
        out = []
        for row in c:
            idx = np.argsort(-np.abs(row))[:top]
            out.append([(names[i], float(row[i])) for i in idx])
        return out

    def importance(self):
        m = self.models[0.5]
        return pd.Series(m.booster_.feature_importance("gain"), index=FEATURES).sort_values(ascending=False)


def pinball(y, p, q):
    d = y - p
    return float(np.mean(np.maximum(q * d, (q - 1) * d)))


def coverage(y, lo, hi):
    return float(np.mean((y >= lo) & (y <= hi)))
