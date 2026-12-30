"""Real SHAP and ablation figures for the rate-plan demand model: train on earlier weeks, score on later weeks."""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import compare as K
import numpy as np
Q = K.Q; ALL = K.BASE_F + K.PLAN_F + [K.RECENT]
GROUPS = {"Last year's demand": ["lag_52", "lag_52_dest"], "Search": ["search_yoy", "search_level"], "Rate-plan mix and recency": ["share_ly", K.RECENT], "Rate-plan type": ["plan_c", "deluxe", "meal_c", "triple", "refundable"],
          "Season and events": ["week", "wsin", "wcos", "event_uplift", "year"], "Currency and airline seats": ["fx_chg", "cap_chg"], "Hotel and destination": ["product_c", "dest_c", "intl", "star_or_cabin"]}
box = {}; real = K.fit_predict
def grab(F, feats):
    box["F"] = F if K.RECENT in feats else box.get("F"); return real(F, feats)
K.fit_predict = grab
K.opt.solve_real = K.opt.solve
out = []
for s in range(1, 7):
    class Stop(Exception): pass
    n = [0]; plan = K.Engine.plan
    K.Engine.plan = lambda self, *a, **k: (None, None, None)       # optimiser not needed here
    fm = K.final_model
    def stop(*a, **k): raise Stop
    K.final_model = stop
    try: K.run(s, .15, eng_cache={})
    except Stop: pass
    K.Engine.plan, K.final_model = plan, fm
    F = box["F"]; te, P = real(F, ALL); y = te.true_demand.values; base = K.wape(y, P.p50.values)
    ab = {g: K.wape(y, real(F, [f for f in ALL if f not in c])[1].p50.values) - base for g, c in GROUPS.items()}
    Q.FEATURES[:] = ALL; tr = F[F.year == 1]; m = Q.QuantileForecaster().fit(tr, tr.y)
    c = np.abs(m.models[0.5].predict(te[ALL], pred_contrib=True)[:, :-1]).mean(0); Q.FEATURES[:] = K.BASE_F
    out.append(dict(seed=s, base=base, ablation=ab, shap=dict(zip(ALL, map(float, c))))); print(s, round(base, 4), {k: round(v, 4) for k, v in ab.items()}, flush=True)
    json.dump(out, open("rateplan/explain.json", "w"))
