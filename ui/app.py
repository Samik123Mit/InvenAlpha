"""InvenAlpha cockpit: the buy-side desk for TBO procurement."""
import os, sys, json
import numpy as np
import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import streamlit as st

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from invenalpha import service as svc

st.set_page_config(page_title="InvenAlpha | Inventory Desk", page_icon="📈", layout="wide")

INK, MUTED, TEAL, AMBER, RED, BLUE = "#E6EDF3", "#8B98A9", "#2DD4BF", "#F5B544", "#F26D6D", "#6AA8FF"
st.markdown(f"""<style>
.block-container{{padding-top:3.2rem;padding-bottom:2rem;max-width:1500px}}
[data-testid="stSidebar"]{{background:#0B1220;border-right:1px solid #1C2636}}
.kpi{{background:#101A2B;border:1px solid #1C2A40;border-radius:12px;padding:14px 16px;height:104px}}
.kpi .l{{color:{MUTED};font-size:12px;letter-spacing:.06em;text-transform:uppercase}}
.kpi .v{{color:{INK};font-size:28px;font-weight:700;font-variant-numeric:tabular-nums;margin-top:4px}}
.kpi .s{{color:{MUTED};font-size:12px;margin-top:2px}}
.tag{{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;margin-right:6px;background:#132238;color:{TEAL};border:1px solid #1E3A4F}}
.hdr{{font-size:30px;font-weight:800;color:{INK};margin:0}}
.sub{{color:{MUTED};margin-top:2px;margin-bottom:14px}}
.note{{background:#0F1B2D;border-left:3px solid {AMBER};padding:10px 14px;border-radius:6px;color:{INK};font-size:14px}}
</style>""", unsafe_allow_html=True)

LAYOUT = dict(template="plotly_dark", paper_bgcolor="rgba(0,0,0,0)", plot_bgcolor="rgba(0,0,0,0)",
              font=dict(color=INK, size=12), margin=dict(l=10, r=10, t=40, b=10))


def cr(x, d=2):
    return f"₹{x/1e7:,.{d}f} Cr"


def kpi(col, label, value, sub=""):
    col.markdown(f'<div class="kpi"><div class="l">{label}</div><div class="v">{value}</div><div class="s">{sub}</div></div>',
                 unsafe_allow_html=True)


@st.cache_resource(show_spinner="Running nightly pipeline: ingest, unconstrain, forecast, simulate, optimise...")
def boot():
    svc.nightly()
    svc.engine()
    return True


@st.cache_data(show_spinner="Solving Mean-CVaR portfolio...")
def run_plan(budget, lam, cvar_limit, robust):
    s, pb = svc.what_if(budget, lam, cvar_limit, robust)
    return s, pb


boot()
M = svc.meta()

# ---------------- sidebar: the desk controls ----------------
st.sidebar.markdown(f"<div class='hdr' style='font-size:24px'>Inven<span style='color:{TEAL}'>Alpha</span></div>"
                    f"<div class='sub'>Buy-side inventory desk · hotel + air</div>", unsafe_allow_html=True)
page = st.sidebar.radio("Desk", ["Overview", "Playbook", "Budget & risk", "Alpha signals", "SKU drill-down",
                                 "Stress & stop-loss", "Contract desk", "Backtest", "Data & models"],
                        label_visibility="collapsed")
st.sidebar.markdown("---")
budget_cr = st.sidebar.slider("Budget (₹ Cr)", 3.0, 45.0, 30.0, 1.0)
lam = st.sidebar.select_slider("Risk aversion λ (CVaR weight)", [0.0, 0.25, 0.5, 1.0, 2.0, 4.0], 0.5)
use_sl = st.sidebar.toggle("Hard portfolio stop-loss", False,
                           help="Constrain CVaR95 loss (average of the worst 5% seasons) to a limit")
sl_cr = st.sidebar.slider("Stop-loss: CVaR95 loss limit (₹ Cr, negative = guaranteed profit floor)", -3.0, 3.0, -1.5, 0.1,
                          disabled=not use_sl)
robust = st.sidebar.toggle("Robust mode (stress-aware tail)", False,
                           help="20% of scenarios drawn from the stress library: slump, FX, cancellations, capacity")
st.sidebar.caption("Team The Musafirs · Samiksha Mitra, Rupangkan Mazumdar · IIT Guwahati")
st.sidebar.caption("Synthetic market calibrated to public data. Not TBO data. Figures are simulation outputs.")

summ, pb = run_plan(budget_cr * 1e7, lam, sl_cr * 1e7 if use_sl else None, robust)
B = budget_cr * 1e7


def header(title, sub):
    st.markdown(f"<p class='hdr'>{title}</p><p class='sub'>{sub}</p>", unsafe_allow_html=True)


# ================= OVERVIEW =================
if page == "Overview":
    header("Tonight's procurement book",
           f"Planning season: travel weeks {', '.join(str(int(w)) for w in sorted(pb.travel_week.unique()))} · {len(pb)} SKUs (hotel + air) across 10 destinations · "
           f"{len(summ['profit_dist'])} correlated scenarios")
    c = st.columns(6)
    kpi(c[0], "Capital deployed", cr(summ["spend"]), f"{summ['utilisation']*100:.0f}% of {cr(B,0)} budget")
    kpi(c[1], "Expected profit", cr(summ["exp_profit"]), f"ROI {summ['roi']*100:.1f}%")
    kpi(c[2], "Worst-5% profit (P5)", cr(summ["p5_profit"]), "1-in-20 bad season")
    kpi(c[3], "Stop-loss (CVaR95)", cr(-summ["cvar95_loss"]), "avg of worst 5% seasons")
    kpi(c[4], "Loss chance", f"{summ['loss_prob']*100:.1f}%", "share of scenarios < 0")
    kpi(c[5], "Next ₹1 earns", f"₹{summ['budget_shadow_price']:.2f}", "budget shadow price (LP dual)")
    st.write("")
    l, r = st.columns([1.1, 1])
    with l:
        d = np.array(summ["profit_dist"]) / 1e7
        fig = go.Figure(go.Histogram(x=d, nbinsx=40, marker_color=TEAL, opacity=.85))
        fig.add_vline(x=np.quantile(d, .05), line_color=RED, line_dash="dash", annotation_text="P5")
        fig.add_vline(x=d.mean(), line_color=AMBER, annotation_text="mean")
        fig.update_layout(title="Season profit distribution (₹ Cr)", height=330, **LAYOUT)
        st.plotly_chart(fig, use_container_width=True)
    with r:
        al = pb[pb.buy_qty > 0].groupby(["product", "dest"], as_index=False).capital.sum()
        fig = px.treemap(al, path=["product", "dest"], values="capital", color="product",
                         color_discrete_map={"hotel": BLUE, "air": TEAL})
        fig.update_layout(title="Where the capital goes", height=330, **LAYOUT)
        st.plotly_chart(fig, use_container_width=True)
    st.markdown("#### Top buys tonight")
    show = pb[pb.buy_qty > 0].head(12)[["rank", "sku_id", "action", "buy_qty", "unit_cost", "capital", "sell_band_lo",
                                         "sell_band_hi", "exp_profit", "p5_profit", "stop_loss", "reasons"]]
    st.dataframe(show, hide_index=True, use_container_width=True,
                 column_config={"capital": st.column_config.NumberColumn(format="₹%d"),
                                "exp_profit": st.column_config.NumberColumn(format="₹%d"),
                                "p5_profit": st.column_config.NumberColumn(format="₹%d")})
    acts = pb.action.str.split(",").str[0].value_counts()
    st.markdown(f"<div class='note'>Desk call: <b>{acts.get('BUY NOW',0)}</b> buy now · <b>{acts.get('WAIT',0)}</b> wait for a cheaper price · "
                f"<b>{acts.get('SKIP',0)}</b> skip. Solved in {summ['solve_s']:.1f}s ({summ['status']}).</div>", unsafe_allow_html=True)

# ================= PLAYBOOK =================
elif page == "Playbook":
    header("Procurement playbook", "What to buy, how much, when, at what price, and when to cut. Approve or override each line.")
    f1, f2, f3, f4 = st.columns(4)
    prod = f1.multiselect("Product", ["hotel", "air"], ["hotel", "air"])
    dests = f2.multiselect("Destination", sorted(pb.dest.unique()), sorted(pb.dest.unique()))
    act = f3.multiselect("Action", ["BUY NOW", "WAIT", "SKIP"], ["BUY NOW", "WAIT"])
    q = f4.text_input("Search SKU")
    v = pb[pb["product"].isin(prod) & pb.dest.isin(dests) & pb.action.str.split(",").str[0].isin(act)]
    if q:
        v = v[v.sku_id.str.contains(q, case=False)]
    v = v.assign(decision="approve")
    ed = st.data_editor(v[["rank", "sku_id", "contract", "action", "buy_qty", "buy_at_dtt", "unit_cost", "capital",
                           "p10", "p50", "p90", "sell_floor", "sell_band_lo", "sell_band_hi", "refund_frac", "release_by",
                           "exp_profit", "p5_profit", "max_loss", "stop_loss", "reasons", "decision"]],
                        hide_index=True, use_container_width=True, height=520,
                        column_config={"decision": st.column_config.SelectboxColumn(options=["approve", "override", "reject"]),
                                       "buy_qty": st.column_config.NumberColumn("buy_qty (editable)")},
                        disabled=[c for c in v.columns if c not in ("decision", "buy_qty")])
    a, b, c = st.columns([1, 1, 3])
    if a.button("Submit decisions", type="primary"):
        for r in ed.itertuples():
            svc.approve(r.sku_id, r.buy_qty, r.decision, note="cockpit")
        st.success(f"{len(ed)} decisions written to the audit log")
    b.download_button("Export CSV", ed.to_csv(index=False), "invenalpha_playbook.csv")
    with st.expander("Approval audit log"):
        st.dataframe(svc.approvals().tail(50), use_container_width=True, hide_index=True)

# ================= BUDGET & RISK =================
elif page == "Budget & risk":
    header("What happens when the budget changes", "Profit elevation, downside and the point where extra capital stops paying.")
    fr = svc.table("frontier")
    fr["budget_cr"] = fr.budget / 1e7
    sat = fr[fr.marginal_profit_per_rupee.fillna(1) > 0.01].budget_cr.max()
    hurdle = st.slider("Hurdle rate on marginal capital", 0.0, 0.20, 0.08, 0.01)
    opt_b = fr[fr.marginal_profit_per_rupee.fillna(1) >= hurdle].budget_cr.max()
    c = st.columns(3)
    kpi(c[0], "Recommended budget", f"₹{opt_b:.0f} Cr", f"last ₹ still earns ≥ {hurdle:.0%}")
    kpi(c[1], "Saturation", f"₹{sat:.0f} Cr", "beyond this, extra capital idles")
    kpi(c[2], "Profit at recommended", cr(fr.loc[fr.budget_cr == opt_b, "exp_profit"].iloc[0]), "expected")
    l, r = st.columns(2)
    fig = go.Figure()
    fig.add_trace(go.Scatter(x=fr.budget_cr, y=fr.exp_profit / 1e7, name="Expected profit", line=dict(color=TEAL, width=3)))
    fig.add_trace(go.Scatter(x=fr.budget_cr, y=fr.p5_profit / 1e7, name="Worst-5% profit", line=dict(color=RED, dash="dash")))
    fig.add_vline(x=opt_b, line_color=AMBER, annotation_text="recommended")
    fig.update_layout(title="Budget frontier (₹ Cr)", xaxis_title="Budget, ₹ Cr", height=380, **LAYOUT)
    l.plotly_chart(fig, use_container_width=True)
    fig = go.Figure(go.Bar(x=fr.budget_cr, y=fr.marginal_profit_per_rupee, marker_color=BLUE, name="marginal"))
    fig.add_hline(y=hurdle, line_color=AMBER, line_dash="dot", annotation_text="hurdle")
    fig.update_layout(title="Marginal profit per extra ₹ (diminishing returns)", xaxis_title="Budget, ₹ Cr", height=380, **LAYOUT)
    r.plotly_chart(fig, use_container_width=True)
    rd = svc.table("risk_dial")
    fig = go.Figure()
    fig.add_trace(go.Scatter(x=rd.lam, y=rd.exp_profit / 1e7, name="Expected", mode="lines+markers", line=dict(color=TEAL)))
    fig.add_trace(go.Scatter(x=rd.lam, y=rd.p5_profit / 1e7, name="Worst 5%", mode="lines+markers", line=dict(color=RED)))
    fig.update_layout(title="Risk dial: λ trades a little mean for a safer tail (₹ Cr)", xaxis_title="λ", height=330, **LAYOUT)
    st.plotly_chart(fig, use_container_width=True)
    st.dataframe(fr.assign(**{k: (fr[k] / 1e7).round(2) for k in ["spend", "exp_profit", "p5_profit", "cvar95_loss"]})
                 [["budget_cr", "spend", "exp_profit", "p5_profit", "cvar95_loss", "loss_prob", "roi", "shadow_price",
                   "marginal_profit_per_rupee"]].round(3), hide_index=True, use_container_width=True)

# ================= SIGNALS =================
elif page == "Alpha signals":
    header("Alpha signals: what moves before demand does", "Lead-lag scan correlates each source with future destination demand. This is why each source is in the model.")
    sc = svc.table("signals_scan")
    s1 = sc[sc.signal == "Search interest"].sort_values("best_lead_weeks", ascending=False)
    l, r = st.columns([1, 1.3])
    fig = go.Figure(go.Bar(y=s1.dest, x=s1.best_lead_weeks, orientation="h", marker_color=TEAL,
                           text=[f"{k:.0f} wk · r={c:.2f}" for k, c in zip(s1.best_lead_weeks, s1["corr"])], textposition="outside"))
    fig.update_layout(title="Search interest leads demand by (weeks)", height=420, xaxis_range=[0, 11], **LAYOUT)
    l.plotly_chart(fig, use_container_width=True)
    hist, sig = svc.table("history"), svc.table("signals")
    dsel = r.selectbox("Destination", sorted(hist.dest.unique()), index=sorted(hist.dest.unique()).index("DXB"))
    lead = int(s1.set_index("dest").best_lead_weeks[dsel])
    d = hist[hist.dest == dsel].groupby(["year", "week"]).demand_hat.sum().reset_index()
    g = sig[sig.dest == dsel][["year", "week", "search_index"]]
    m = d.merge(g, on=["year", "week"]).sort_values(["year", "week"]).reset_index(drop=True)
    m["t"] = np.arange(len(m))
    fig = go.Figure()
    fig.add_trace(go.Scatter(x=m.t, y=m.demand_hat / m.demand_hat.mean(), name="Demand (indexed)", line=dict(color=BLUE)))
    fig.add_trace(go.Scatter(x=m.t, y=m.search_index / m.search_index.mean(), name="Search interest", line=dict(color=AMBER, dash="dot")))
    fig.add_trace(go.Scatter(x=m.t + lead, y=m.search_index / m.search_index.mean(), name=f"Search shifted +{lead} wk", line=dict(color=TEAL)))
    fig.update_layout(title=f"{dsel}: search intent is a {lead}-week early warning", xaxis_title="week index", height=420, **LAYOUT)
    r.plotly_chart(fig, use_container_width=True)
    st.markdown("#### Every source, its signal, its motive")
    src = pd.DataFrame([
        ["Bookings + cancellations (Hotel Booking Demand, Antonio et al. 2019)", "demand level, lead time, cancel rate", "core target; cancellation drives net sellable units", "LightGBM target, Beta cancel model"],
        ["Sold-out flags + capacity", "censoring", "sold-out weeks hide true demand; without fixing this we under-buy peaks", "EM unconstraining"],
        ["Search sessions / Google Trends", "forward intent", f"leads demand by 4-8 weeks (scan above)", "search_yoy, search_level features"],
        ["Holiday + event calendar (holidays lib)", "known spikes", "Diwali, year-end, Sunburn, F1 shift demand predictably", "event_uplift feature"],
        ["FX (RBI/ECB reference rates)", "affordability + INR price", "weaker INR cuts outbound demand, raises INR sell price", "fx_chg feature, stress test"],
        ["Air seat capacity (DGCA/OAG-style)", "fare pressure", "capacity cuts raise fares, dent hotel demand", "cap_chg feature, stress test"],
        ["Supplier quotes vs days-to-travel (OTA fare datasets)", "price path + availability", "decides buy now vs wait", "price-path curve + logistic availability"],
        ["Contract terms (allotment / hard block / free sale)", "downside protection", "refundability is an option with a price", "salvage value, contract desk"],
    ], columns=["Source", "Signal", "Motive", "Used as"])
    st.dataframe(src, hide_index=True, use_container_width=True)
    st.caption("FX/capacity lead estimates are low confidence with only 2 YoY seasons; search scan uses weekly levels.")

# ================= SKU DRILL =================
elif page == "SKU drill-down":
    header("SKU drill-down", "Forecast fan, price path, scenario P&L and the reasons behind the call.")
    sid = st.selectbox("SKU", pb.sku_id.tolist())
    row = pb[pb.sku_id == sid].iloc[0]
    sk = svc.table("skus").set_index("sku_id").loc[sid]
    c = st.columns(6)
    kpi(c[0], "Action", row.action.split(",")[0], row.action.split(",")[1] if "," in row.action else "")
    kpi(c[1], "Buy qty", f"{row.buy_qty}", f"P50 demand {row.p50}")
    kpi(c[2], "Unit cost", f"₹{row.unit_cost:,}", f"markup {row.markup_pct}%")
    kpi(c[3], "Sell band", f"₹{row.sell_band_lo/1e3:.1f}k-{row.sell_band_hi/1e3:.1f}k", f"floor ₹{row.sell_floor:,}")
    kpi(c[4], "Exp. profit", f"₹{row.exp_profit/1e5:.1f} L", f"P5 ₹{row.p5_profit/1e5:.1f} L")
    kpi(c[5], "Max loss", f"₹{row.max_loss/1e5:.1f} L", f"{row.contract}, {row.refund_frac:.0%} refundable")
    st.write("")
    l, r = st.columns(2)
    hist = svc.table("history")
    h = hist[hist.unit_id == sk.unit_id].sort_values(["year", "week"])
    h["t"] = h.year * 52 + h.week
    tw = int(sk.travel_week)
    tt = 3 * 52 + tw
    fig = go.Figure()
    fig.add_trace(go.Scatter(x=h.t, y=h.bookings, name="Observed bookings", line=dict(color=MUTED)))
    fig.add_trace(go.Scatter(x=h.t, y=h.demand_hat, name="Unconstrained demand (EM)", line=dict(color=BLUE)))
    so = h[h.sold_out == 1]
    fig.add_trace(go.Scatter(x=so.t, y=so.bookings, mode="markers", name="Sold out", marker=dict(color=RED, size=6)))
    fig.add_trace(go.Scatter(x=[tt, tt, tt], y=[row.p10, row.p50, row.p90], mode="markers+lines", name="Forecast P10/P50/P90",
                             line=dict(color=TEAL, width=6)))
    fig.update_layout(title="Demand history and forecast range", height=360, xaxis_title="week index", **LAYOUT)
    l.plotly_chart(fig, use_container_width=True)
    prod = sk["product"]
    fig = go.Figure()
    for tag, col in (("weak", BLUE), ("normal", MUTED), ("hot", RED)):
        cv = svc.table(f"curve_{prod}_{tag}")
        fig.add_trace(go.Scatter(x=cv.days_to_travel, y=cv.price_index, name=f"{tag} demand", line=dict(color=col)))
    fig.add_vline(x=int(sk.days_to_travel), line_color=AMBER, annotation_text="today")
    fig.add_vline(x=int(row.buy_at_dtt), line_color=TEAL, line_dash="dot", annotation_text="buy")
    fig.update_layout(title="Learned supplier price path (index vs days to travel)", xaxis_autorange="reversed",
                      xaxis_title="days to travel", height=360, **LAYOUT)
    r.plotly_chart(fig, use_container_width=True)
    D = np.load(f"{svc.RUN_DIR}/scen_demand.npy"); P = np.load(f"{svc.RUN_DIR}/scen_price.npy")
    i = svc.table("skus").sku_id.tolist().index(sid)
    v = sk.refund_frac * row.unit_cost * 0.85
    qs = np.linspace(0, max(row.p90 * 1.3, 10), 60)
    ep = [((P[i] - v) * np.minimum(q, D[i])).mean() - (row.unit_cost - v) * q for q in qs]
    p5 = [np.quantile((P[i] - v) * np.minimum(q, D[i]) - (row.unit_cost - v) * q, .05) for q in qs]
    l, r = st.columns(2)
    fig = go.Figure()
    fig.add_trace(go.Scatter(x=qs, y=np.array(ep) / 1e5, name="Expected", line=dict(color=TEAL)))
    fig.add_trace(go.Scatter(x=qs, y=np.array(p5) / 1e5, name="Worst 5%", line=dict(color=RED, dash="dash")))
    fig.add_vline(x=row.buy_qty, line_color=AMBER, annotation_text="portfolio pick")
    fig.update_layout(title="Profit vs quantity for this SKU (₹ L)", xaxis_title="units", height=340, **LAYOUT)
    l.plotly_chart(fig, use_container_width=True)
    with r:
        st.markdown("##### Why")
        for t in row.reasons.split("; "):
            st.markdown(f"<span class='tag' style='color:{TEAL if t.startswith('+') else RED}'>{t}</span>", unsafe_allow_html=True)
        st.markdown("##### Forecast drivers (TreeSHAP, P50 model)")
        sh = M["shap"].get(sid, [])
        st.dataframe(pd.DataFrame(sh, columns=["feature", "contribution (log ratio)"]), hide_index=True, use_container_width=True)
        st.markdown(f"<div class='note'>Stop-loss: {row.stop_loss or 'n/a'}<br>Release deadline: {row.release_by}</div>", unsafe_allow_html=True)

# ================= STRESS =================
elif page == "Stress & stop-loss":
    header("Stress tests and live stop-loss", "Same book, shocked futures. And what the D-x release trigger saves when a season goes bad.")
    stt = svc.table("stress")
    fig = px.bar(stt, x="label", y=stt.p5_profit / 1e7, color="policy", barmode="group",
                 color_discrete_map={"InvenAlpha (Mean-CVaR)": TEAL, "Markup-first rule": RED, "Per-SKU newsvendor": BLUE})
    fig.update_layout(title="Worst-5% profit under each shock (₹ Cr)", yaxis_title="₹ Cr", xaxis_title="", height=420, **LAYOUT)
    st.plotly_chart(fig, use_container_width=True)
    piv = stt.pivot_table(index="label", columns="policy", values=["exp_profit", "loss_prob"])
    st.dataframe((piv["exp_profit"] / 1e7).round(2).join((piv["loss_prob"] * 100).round(0), rsuffix=" loss %"), use_container_width=True)
    st.markdown("#### Season replay: dynamic stop-loss")
    rp = svc.table("replay")
    fig = px.bar(rp, x="world", y=rp.exp_profit / 1e7, color="policy", barmode="group",
                 color_discrete_map={"Hold to travel date": RED, "InvenAlpha stop-loss": TEAL, "Perfect hindsight": MUTED})
    fig.update_layout(title="Realised profit (₹ Cr): hold vs release trigger vs hindsight", height=360, yaxis_title="₹ Cr", **LAYOUT)
    st.plotly_chart(fig, use_container_width=True)
    st.dataframe(rp.assign(exp_profit=(rp.exp_profit / 1e7).round(3), p5_profit=(rp.p5_profit / 1e7).round(3),
                           worst=(rp.worst / 1e7).round(3)), hide_index=True, use_container_width=True)
    st.markdown("<div class='note'>Rule: at each SKU's release deadline, if pickup is below the pace that projects to 90% "
                "sell-through, release the surplus while the refund still applies. Non-refundable blocks get a discount-to-floor alert instead.</div>",
                unsafe_allow_html=True)

# ================= CONTRACTS =================
elif page == "Contract desk":
    header("Contract desk: price the fine print", "A release right is an option. We value it per unit so buyers know what to ask for and what to pay.")
    ct = svc.table("contracts")
    up = ct[ct.term.str.startswith("+")]
    dn = ct[ct.term.str.startswith("convert")]
    l, r = st.columns(2)
    l.markdown("##### Ask suppliers for flexibility")
    l.dataframe(up[["sku_id", "contract", "refund_now", "refund_target", "value_per_unit", "breakeven_premium_pct", "advice"]].round(2),
                hide_index=True, use_container_width=True)
    r.markdown("##### When a hard block is worth it")
    r.dataframe(dn[["sku_id", "contract", "refund_now", "value_per_unit", "advice"]].round(2), hide_index=True, use_container_width=True)
    fig = px.scatter(up, x="refund_now", y="breakeven_premium_pct", size=up.value_change.clip(lower=1), hover_name="sku_id",
                     color_discrete_sequence=[TEAL])
    fig.update_layout(title="Low current refundability = highest value of an extra release right", height=360,
                      xaxis_title="current refund share", yaxis_title="max premium worth paying, %", **LAYOUT)
    st.plotly_chart(fig, use_container_width=True)

# ================= BACKTEST =================
elif page == "Backtest":
    header("Does it beat today's rules?", "Plans scored on held-out realised seasons the models never saw.")
    bt = svc.table("backtest")
    show = bt.assign(**{k: (bt[k] / 1e7).round(2) for k in ["exp_profit", "p5_profit", "spend"]})
    st.dataframe(show[["policy", "spend", "exp_profit", "p5_profit", "loss_prob", "unsold_pct", "demand_served_pct", "max_dest_share"]].round(3),
                 hide_index=True, use_container_width=True)
    if os.path.exists(f"{svc.RUN_DIR}/multiworld.csv"):
        mw = svc.table("multiworld")
        g = mw.groupby(["world", "policy"], as_index=False)[["exp_profit", "p5_profit", "loss_prob", "max_dest_share"]].mean()
        fig = px.bar(g, x="world", y=g.exp_profit / 1e7, color="policy", barmode="group",
                     color_discrete_map={"InvenAlpha (Mean-CVaR)": TEAL, "Markup-first rule": RED, "Per-SKU newsvendor": BLUE, "Pro-rata rule": MUTED})
        fig.update_layout(title=f"Average over {mw.seed.nunique()} independent simulated markets (₹ Cr)", height=380, yaxis_title="₹ Cr", **LAYOUT)
        st.plotly_chart(fig, use_container_width=True)
        st.dataframe(g.assign(exp_profit=(g.exp_profit / 1e7).round(2), p5_profit=(g.p5_profit / 1e7).round(2)).round(3),
                     hide_index=True, use_container_width=True)
    st.markdown("<div class='note'>Honest read: the probabilistic forecast + scenario engine drives most of the gain over the markup-first rule. "
                "A per-SKU newsvendor fed the same forecasts lands close on profit, but it ignores the budget-wide exposure caps, "
                "buy timing and the risk dial; the LP enforces them and prices the budget.</div>", unsafe_allow_html=True)

# ================= DATA & MODELS =================
elif page == "Data & models":
    header("Data, models and why each one", "Every model earns its place against a simpler baseline.")
    fc, un = M["forecast"], M["unconstrain"]
    c = st.columns(4)
    kpi(c[0], "Sold-out weeks fixed", f"{un.get('censored_weeks', 0)}", f"error {un.get('raw_mape',0)*100:.0f}% → {un.get('em_mape',0)*100:.0f}%")
    kpi(c[1], "Forecast error (MAPE)", f"{fc['mape_model']*100:.0f}%", f"seasonal naive {fc['mape_naive']*100:.0f}%")
    kpi(c[2], "P10-P90 coverage", f"{fc['coverage_p10_p90']*100:.0f}%", f"raw {fc['coverage_p10_p90_raw']*100:.0f}% → conformal")
    kpi(c[3], "Correlation learned", f"ρ_dest {M['struct']['rd']:.2f}", f"ρ_global {M['struct']['rg']:.2f}, price elasticity {M['struct']['elasticity']:.2f}")
    st.write("")
    mc = pd.DataFrame([
        ["EM unconstraining (pooled Tobit)", "Sold-out weeks", "Classic airline RM fix; pooling borrows the peak from unconstrained neighbours", "Raw bookings (biased low at peaks)"],
        ["LightGBM quantile (P10/P50/P90) on YoY log-ratio", "Demand range", "Handles mixed tabular features, fast, M5-proven; YoY target lets trees extrapolate growth", "Seasonal naive"],
        ["Conformal calibration (CQR)", "Interval width", "Guarantees honest 80% bands so the risk engine is not overconfident", "Uncalibrated quantiles"],
        ["Price-path curve + logistic availability", "Buy now vs wait", "Interpretable 4-parameter curve with demand-heat interaction", "Always buy now"],
        ["Gaussian-copula factor Monte Carlo", "Joint futures", "Hotel and air into one destination crash together; captures fat joint tails", "Independent SKUs"],
        ["Mean-CVaR LP (HiGHS)", "Quantity + allocation", "Exact, convex, seconds; budget dual = value of next rupee; CVaR = coherent stop-loss", "Markup-first / pro-rata / newsvendor"],
        ["TreeSHAP reason codes", "Explainability", "Buyers see why; required for sign-off", "Black box"],
        ["TFT / DeepAR (roadmap)", "Long multi-horizon", "Worth it once TBO's real history (>3 yrs, many SKUs) is available; not justified on 3 synthetic years", "LightGBM"],
    ], columns=["Model", "Decides", "Why this one", "Baseline it beats"])
    st.dataframe(mc, hide_index=True, use_container_width=True)
    imp = svc.table("feature_importance").rename(columns={"Unnamed: 0": "feature", "0": "gain"})
    imp.columns = ["feature", "gain"]
    fig = px.bar(imp.head(10)[::-1], x="gain", y="feature", orientation="h", color_discrete_sequence=[TEAL])
    fig.update_layout(title="Forecast feature importance (gain)", height=360, **LAYOUT)
    st.plotly_chart(fig, use_container_width=True)
    st.markdown("#### Pipeline run log")
    st.dataframe(pd.DataFrame(M["log"]).fillna(""), hide_index=True, use_container_width=True)
    st.markdown("#### Simulation assumptions (to validate with TBO)")
    st.markdown("- Refund shares, release deadlines, contract mix and pre-buy discounts are **assumptions**, not TBO terms.\n"
                "- Release efficiency 85% (not every surplus unit is released in time).\n"
                "- Booking lead-time curve: exponential, mean 45 days hotel, 30 days air.\n"
                "- A modelled CVaR limit is a risk target, not a guaranteed financial stop-loss.")
