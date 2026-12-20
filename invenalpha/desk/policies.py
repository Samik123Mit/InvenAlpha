"""Benchmark buying rules used today, for honest comparison."""
import numpy as np


def _fit_budget(x, cost, budget, cap):
    x = np.minimum(x, cap)
    spend = cost @ x
    if spend > budget and spend > 0:
        x = x * budget / spend
    return x


def markup_first(skus, cost, cap, sc, budget, **_):
    """Rank by markup, buy mean-forecast quantity until the budget runs out."""
    mean_d = sc.demand.mean(1)
    mk = sc.price.mean(1) / cost - 1
    x = np.zeros(len(cost))
    left = budget
    for i in np.argsort(-mk):
        q = min(mean_d[i], cap[i])
        take = min(q, left / cost[i])
        if take <= 0:
            break
        x[i] = take
        left -= take * cost[i]
    return x


def pro_rata(skus, cost, cap, sc, budget, **_):
    """Same share of mean forecast for every SKU."""
    base = np.minimum(sc.demand.mean(1), cap)
    k = budget / max(cost @ base, 1)
    return np.minimum(base * min(k, 1.0), cap)


def newsvendor(skus, cost, cap, sc, budget, v=None, **_):
    """Critical-fractile quantity per SKU in isolation, scaled down to the budget."""
    p = sc.price.mean(1)
    cu, co = np.maximum(p - cost, 0), np.maximum(cost - v, 1e-6)
    cr = cu / (cu + co)
    q = np.array([np.quantile(sc.demand[i], cr[i]) if cu[i] > 0 else 0 for i in range(len(cost))])
    return _fit_budget(q, cost, budget, cap)


POLICIES = {"Markup-first rule": markup_first, "Pro-rata rule": pro_rata, "Per-SKU newsvendor": newsvendor}
