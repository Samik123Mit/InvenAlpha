"""Turns an optimised plan into the procurement playbook: what / how much / when / price band /
stop-loss trigger / reasons."""
import numpy as np
import pandas as pd

LEAD_MEAN = {"hotel": 45.0, "air": 30.0}  # mean booking lead time, days (assumption, docs/ASSUMPTIONS.md)

FEAT_LABEL = {"search_yoy": "search momentum", "lag_52": "last-year demand", "lag_52_dest": "destination volume",
              "event_uplift": "event/holiday", "week": "seasonality", "wsin": "seasonality", "wcos": "seasonality",
              "search_level": "search interest", "fx_chg": "FX move", "cap_chg": "air capacity",
              "star_or_cabin": "star band", "dest_c": "destination", "product_c": "product", "intl": "intl route",
              "year": "trend"}


def pickup_frac(product, days_before):
    """Share of final bookings already on the books at D-days (exponential lead-time curve)."""
    return float(np.exp(-days_before / LEAD_MEAN[product]))


def build(skus, fc, cost, timing, sc, plan, v, shap=None, alpha=0.95):
    x = plan.x
    rows = []
    D, P = sc.demand, sc.price
    sales = np.minimum(x[:, None], D)
    prof_i = (P - v[:, None]) * sales - ((cost - v) * x)[:, None]
    mk = skus.spot_price.values / cost - 1
    cv = (fc.p90.values - fc.p10.values) / np.maximum(fc.p50.values, 1)
    mk_pct = pd.Series(mk).rank(pct=True).values
    cv_pct = pd.Series(cv).rank(pct=True).values
    for i, s in enumerate(skus.itertuples()):
        q = x[i]
        ckpt = int(s.release_days)
        pf = pickup_frac(s.product, ckpt)
        p10_net = np.quantile(D[i], 0.10)
        trig = max(int(np.floor(0.9 * q * pf)), 0)  # pickup pace that projects to < 90% sell-through
        dtt_buy, c_buy, pav, gain = timing[i]
        if q < 1:
            action = "SKIP"
        elif dtt_buy < s.days_to_travel:
            action = f"WAIT, buy at D-{dtt_buy}"
        else:
            action = "BUY NOW"
        reasons = []
        if mk_pct[i] > 0.66:
            reasons.append(f"+ high markup ({mk[i]*100:.0f}%)")
        elif mk_pct[i] < 0.33:
            reasons.append(f"- thin markup ({mk[i]*100:.0f}%)")
        if cv_pct[i] < 0.33:
            reasons.append("+ steady demand")
        elif cv_pct[i] > 0.66:
            reasons.append("- volatile demand")
        if s.refund_frac >= 0.5:
            reasons.append(f"+ {s.refund_frac*100:.0f}% refundable")
        elif s.refund_frac < 0.15:
            reasons.append("- non-refundable block")
        if gain > 0:
            reasons.append(f"+ waiting saves {gain*100:.0f}% value")
        if shap is not None:
            f, val = shap[i][0]
            reasons.append(f"{'+' if val > 0 else '-'} forecast driver: {FEAT_LABEL.get(f, f)}")
        pr = P[i]
        floor = c_buy * 1.05
        rows.append(dict(
            sku_id=s.sku_id, product=s.product, dest=s.dest, travel_week=s.travel_week, contract=s.contract,
            action=action, buy_qty=int(round(q)), buy_at_dtt=int(dtt_buy), unit_cost=round(c_buy),
            capital=round(q * c_buy), p10=round(fc.p10.values[i]), p50=round(fc.p50.values[i]),
            p90=round(fc.p90.values[i]), sell_floor=round(floor),
            sell_band_lo=round(max(np.quantile(pr, 0.25), floor)), sell_band_hi=round(max(np.quantile(pr, 0.75), floor)),
            markup_pct=round(mk[i] * 100, 1), refund_frac=s.refund_frac, release_by=f"D-{ckpt}",
            exp_profit=round(prof_i[i].mean()), p5_profit=round(np.quantile(prof_i[i], 0.05)),
            max_loss=round(q * (c_buy - v[i])), fill_vs_p50=round(q / max(fc.p50.values[i] * (1 - 0.0), 1) * 100),
            stop_loss=((f"If < {trig} sold by D-{ckpt}: release surplus ({s.refund_frac:.0%} refund)" if s.refund_frac > 0.05
                        else f"If < {trig} sold by D-{ckpt}: discount to floor, push to B2B channels") if q >= 1 else ""),
            checkpoint_qty=trig, p_available=round(pav, 2), reasons="; ".join(reasons)))
    pb = pd.DataFrame(rows)
    pb["rank"] = pb.exp_profit.rank(ascending=False, method="first").astype(int)
    return pb.sort_values("rank").reset_index(drop=True)


def portfolio_summary(plan, budget, alpha=0.95):
    return dict(budget=budget, spend=plan.spend, utilisation=plan.spend / budget if budget else 0,
                exp_profit=plan.exp_profit, cvar95_loss=plan.cvar, p5_profit=plan.p5, loss_prob=plan.loss_prob,
                roi=plan.exp_profit / plan.spend if plan.spend else 0, budget_shadow_price=plan.budget_dual,
                stop_loss_limit=max(plan.cvar, 0), solve_s=plan.solve_s, status=plan.status)
