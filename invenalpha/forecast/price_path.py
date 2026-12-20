"""Execution timing: learn the supplier price path and availability vs days-to-travel,
then decide buy-now vs wait per SKU."""
import numpy as np
import pandas as pd
from scipy.optimize import curve_fit
from sklearn.linear_model import LogisticRegression


def _curve(X, floor, tau, k, tau2):
    dtt, heat = X
    return (floor + (1 - floor) * np.exp(-dtt / tau)) * (1 + k * (heat - 1) * np.exp(-dtt / tau2))


class PricePathModel:
    def fit(self, quotes):
        self.params, self.avail = {}, {}
        for p, g in quotes.groupby("product"):
            X = (g.days_to_travel.values.astype(float), g.heat.values)
            prm, _ = curve_fit(_curve, X, g.price_index.values, p0=(0.8, 30, 0.5, 20),
                               bounds=([0.3, 2, -2, 1], [1.0, 200, 3, 200]))
            self.params[p] = tuple(float(v) for v in prm)
            X = np.column_stack([g.days_to_travel, np.log(g.heat)])
            self.avail[p] = LogisticRegression().fit(X, g.available)
        return self

    def price_index(self, product, dtt, heat=1.0):
        d = np.atleast_1d(np.asarray(dtt, float))
        return _curve((d, np.full_like(d, heat)), *self.params[product])

    def p_available(self, product, dtt, heat):
        dtt = np.atleast_1d(np.asarray(dtt, float))
        X = np.column_stack([dtt, np.full_like(dtt, np.log(max(heat, 1e-3)))])
        return self.avail[product].predict_proba(X)[:, 1]

    def curve_table(self, product, heat=1.0, dmax=150):
        d = np.arange(0, dmax + 1, 3)
        return pd.DataFrame(dict(days_to_travel=d, price_index=self.price_index(product, d, heat),
                                 p_available=self.p_available(product, d, heat)))

    def timing(self, sku, heat, exp_margin_rate, step=7):
        """Value of buying at lead L = P(available at L) * (spot - cost(L)) per unit, relative to buy-now.
        Returns (best_dtt, cost_at_best, p_avail_best, value_gain_pct)."""
        now = int(sku.days_to_travel)
        floor_d = int(sku.release_days) + 7
        cands = np.arange(now, floor_d - 1, -step)
        if len(cands) == 0:
            cands = np.array([now])
        idx_now = self.price_index(sku.product, now, heat)[0]
        cost = sku.base_cost * self.price_index(sku.product, cands, heat) / idx_now
        pav = self.p_available(sku.product, cands, heat)
        pav = pav / pav[0]  # quote is firm today
        pav = np.minimum(pav, 1.0)
        value = pav * (sku.spot_price * exp_margin_rate - (cost - sku.base_cost))
        value0 = value[0]
        best = int(np.argmax(value))
        gain = (value[best] - value0) / max(abs(value0), 1e-9)
        if gain < 0.03:
            best = 0
        return int(cands[best]), float(cost[best]), float(pav[best]), float(max(gain, 0) if best else 0.0)
