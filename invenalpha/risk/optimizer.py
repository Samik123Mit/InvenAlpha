"""Mean-CVaR portfolio LP (Rockafellar & Uryasev 2000), solved with HiGHS.

max  (1/S) sum_s P_s  -  lam * ( eta + 1/((1-a)S) sum_s u_s )
s.t. P_s = sum_i (p_is - v_i) y_is - (c_i - v_i) x_i          (profit in scenario s)
     y_is <= x_i,  0 <= y_is <= D_is                           (sales = min(buy, demand))
     u_s >= -P_s - eta,  u_s >= 0                              (CVaR auxiliaries)
     sum_i c_i x_i <= B                                        (budget)
     sum_{i in dest d} c_i x_i <= kd * B                       (destination exposure cap)
     sum_{i in product k} c_i x_i <= kp * B                    (product exposure cap)
     eta + 1/((1-a)S) sum_s u_s <= L                           (optional portfolio stop-loss)
     0 <= x_i <= allotment_i
v_i = salvage value of an unsold unit = refund_frac * cost * release_efficiency.
"""
from dataclasses import dataclass
import numpy as np
import scipy.sparse as sp
from scipy.optimize import linprog

RELEASE_EFF = 0.85


@dataclass
class Plan:
    x: np.ndarray
    profit_s: np.ndarray
    exp_profit: float
    cvar: float
    var: float
    p5: float
    loss_prob: float
    spend: float
    budget_dual: float
    status: str
    solve_s: float


def salvage(skus, cost):
    return skus.refund_frac.values * cost * RELEASE_EFF


def evaluate(x, cost, v, demand, price, alpha=0.95):
    sales = np.minimum(x[:, None], demand)
    prof = ((price - v[:, None]) * sales).sum(0) - ((cost - v) * x).sum()
    loss = -prof
    var = np.quantile(loss, alpha)
    cvar = loss[loss >= var].mean()
    return prof, float(cvar), float(var)


def solve(skus, cost, cap, sc, budget, lam=0.5, alpha=0.95, dest_cap=0.25, type_cap=0.75,
          cvar_limit=None, time_limit=120):
    import time
    t0 = time.time()
    D, Pr = sc.demand, sc.price
    n, S = D.shape
    v = salvage(skus, cost)
    nx, ny = n, n * S
    ie, iu = nx + ny, nx + ny + 1
    nv = iu + S
    w = 1.0 / S
    cc = lam / ((1 - alpha) * S)
    c = np.zeros(nv)
    c[:nx] = (cost - v)               # minimise -mean profit
    c[nx:nx + ny] = -(w * (Pr - v[:, None])).ravel()
    c[ie] = lam
    c[iu:] = cc
    rows, cols, vals, b = [], [], [], []
    r = 0
    # y_is - x_i <= 0
    ii = np.repeat(np.arange(n), S)
    yi = nx + np.arange(ny)
    rid = np.arange(ny)
    rows += [rid, rid]; cols += [yi, ii]; vals += [np.ones(ny), -np.ones(ny)]
    b.append(np.zeros(ny)); r += ny
    # -P_s - eta - u_s <= 0
    sidx = np.tile(np.arange(S), n)
    rows += [r + sidx]; cols += [yi]; vals += [-(Pr - v[:, None]).ravel()]
    rx = r + np.repeat(np.arange(S), n)
    rows += [rx]; cols += [np.tile(np.arange(n), S)]; vals += [np.tile(cost - v, S)]
    rows += [r + np.arange(S), r + np.arange(S)]; cols += [np.full(S, ie), iu + np.arange(S)]
    vals += [-np.ones(S), -np.ones(S)]
    b.append(np.zeros(S)); r += S
    # budget
    rows += [np.full(n, r)]; cols += [np.arange(n)]; vals += [cost]; b.append([budget]); rb = r; r += 1
    for d in np.unique(skus.dest):
        m = np.where(skus.dest.values == d)[0]
        rows += [np.full(len(m), r)]; cols += [m]; vals += [cost[m]]; b.append([dest_cap * budget]); r += 1
    for k in np.unique(skus["product"]):
        m = np.where(skus["product"].values == k)[0]
        rows += [np.full(len(m), r)]; cols += [m]; vals += [cost[m]]; b.append([type_cap * budget]); r += 1
    if cvar_limit is not None:
        rows += [np.array([r]), np.full(S, r)]; cols += [np.array([ie]), iu + np.arange(S)]
        vals += [np.ones(1), np.full(S, 1 / ((1 - alpha) * S))]; b.append([cvar_limit]); r += 1
    A = sp.csr_matrix((np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))), shape=(r, nv))
    bub = np.concatenate([np.atleast_1d(np.asarray(x, float)) for x in b])
    bounds = np.zeros((nv, 2))
    bounds[:nx, 1] = cap
    bounds[nx:nx + ny, 1] = D.ravel()
    bounds[ie] = (-np.inf, np.inf)
    bounds[iu:, 1] = np.inf
    res = linprog(c, A_ub=A, b_ub=bub, bounds=bounds, method="highs",
                  options=dict(time_limit=time_limit, presolve=True))
    if res.x is None:
        x = np.zeros(n)
        status, dual = res.message, 0.0
    else:
        x = res.x[:nx]
        status = "optimal" if res.status == 0 else res.message
        dual = float(-res.ineqlin.marginals[rb]) if hasattr(res, "ineqlin") else 0.0
    x = np.where(x < 0.5, 0, x)
    prof, cvar, var = evaluate(x, cost, v, D, Pr, alpha)
    return Plan(x=x, profit_s=prof, exp_profit=float(prof.mean()), cvar=cvar, var=var,
                p5=float(np.quantile(prof, 0.05)), loss_prob=float((prof < 0).mean()),
                spend=float(cost @ x), budget_dual=dual, status=status, solve_s=time.time() - t0)
