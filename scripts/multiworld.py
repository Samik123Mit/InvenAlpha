"""Walk-forward backtest across independent simulated markets (different seeds = different
histories, shocks and plan seasons). Each world: fit on its own history, plan, then score on
its held-out season. Reduces the chance that one lucky world drives the conclusion."""
import sys, time
import numpy as np
import pandas as pd
sys.path.insert(0, ".")
from invenalpha.config import Settings, SimConfig
from invenalpha.engine import Engine
from invenalpha.risk import optimizer as opt

seeds = [int(a) for a in sys.argv[1:]] or [1, 2, 3, 4, 5, 6]
rows = []
for sd in seeds:
    t = time.time()
    e = Engine(Settings(sim=SimConfig(seed=sd))).fit()
    p, _, _ = e.plan()
    plans = dict(e.baselines(e.s.desk.budget)); plans["InvenAlpha (Mean-CVaR)"] = p.x
    D, P = e.truth_matrices(300, seed=sd)
    c = e.ctx
    xt, ct, vt = e.todays_practice(e.s.desk.budget)
    for world, (dm, pm) in {"base": (1, 1), "slump": (0.75, 0.94)}.items():
        for k, x in [("Today's practice", xt)] + list(plans.items()):
            cc, vv = (ct, vt) if k.startswith("Today") else (c.cost, c.v)
            prof, cvar, _ = opt.evaluate(x, cc, vv, D * dm, P * pm, c.alpha)
            sp = pd.Series(cc * x).groupby(c.skus.dest.values).sum()
            rows.append(dict(seed=sd, world=world, policy=k, exp_profit=prof.mean(), max_dest_share=sp.max() / sp.sum(),
                             p5_profit=np.quantile(prof, 0.05), loss_prob=(prof < 0).mean()))
    print(sd, round(time.time() - t, 1), flush=True)
df = pd.DataFrame(rows)
df.to_csv("runs/multiworld.csv", index=False)
s = df.groupby(["world", "policy"])[["exp_profit", "p5_profit", "loss_prob", "max_dest_share"]].mean()
s["vs_todays_practice"] = s.exp_profit / s.xs("Today's practice", level=1).reindex(s.index.get_level_values(0)).exp_profit.values - 1
print(s.assign(exp_profit=s.exp_profit / 1e7, p5_profit=s.p5_profit / 1e7).round(3))
