# InvenAlpha: Low-Level Design

## 1. Code map
```
invenalpha/
  config.py            SimConfig, DeskConfig, Settings (all knobs, dataclasses)
  schema.py            canonical tables + validate()
  data/
    simulator.py       Market: synthetic hotel+air market, persistent yearly shocks, held-out truth
    connectors.py      Connector ABC, SimulatorConnector, KaggleHotelConnector
  forecast/
    unconstrain.py     em_unconstrain() pooled Tobit EM, unconstraining_report()
    quantile.py        build_features(), QuantileForecaster (fit/calibrate/predict/explain)
    price_path.py      PricePathModel (curve fit + logistic availability, timing())
  risk/
    scenarios.py       estimate_structure(), generate(), generate_mixed(), STRESS library
    optimizer.py       solve() Mean-CVaR LP, evaluate(), salvage()
  desk/
    policies.py        markup_first, pro_rata, newsvendor baselines
    playbook.py        build() playbook rows, reason codes, stop-loss triggers
    analytics.py       budget_frontier, risk_dial, stress_tests, contract_desk,
                       signal_scanner, season_replay
  engine.py            Engine: fit() nightly, build_context(), plan(), backtest(), run_all()
  service.py           shared by API + UI: cached engine, what_if(), approvals
api/main.py            FastAPI routes
ui/app.py              Streamlit cockpit (9 screens)
scripts/multiworld.py  walk-forward backtest over independent simulated markets
tests/                 pytest suite
```

## 2. Core sequence
```mermaid
sequenceDiagram
  participant Cron as Scheduler (nightly)
  participant E as Engine
  participant C as Connector
  participant F as Forecast stack
  participant R as Risk engine
  participant S as Store (runs/)
  Cron->>E: fit()
  E->>C: load()
  C-->>E: sku_master, demand_history, price_quotes, signals (validated)
  E->>F: em_unconstrain(history)
  E->>F: build_features → fit(year1) → calibrate(cal) → score(test) → refit(all)
  F-->>E: P10/P50/P90 + SHAP per SKU
  E->>F: PricePathModel.fit(quotes); timing(sku) per SKU
  E->>R: generate(skus, fc, structure, S)
  E->>R: solve(budget, λ, caps, cvar_limit)
  R-->>E: Plan(x, P&L by scenario, CVaR, budget dual)
  E->>S: playbook, frontier, stress, contracts, replay, backtest, meta.json
```
```mermaid
sequenceDiagram
  participant B as Buyer (cockpit)
  participant SV as service.what_if
  participant R as optimizer.solve
  B->>SV: budget=20 Cr, λ=1, stop-loss=-1 Cr, robust=on
  SV->>SV: rebuild scenarios only if robust flag changed
  SV->>R: re-solve LP (no refit)
  R-->>SV: plan in ~8 s
  SV-->>B: KPIs, P&L histogram, playbook
  B->>SV: approve / override lines
  SV->>SV: append approvals.csv (ts, user, sku, qty, decision)
```

## 3. Algorithms

### 3.1 EM unconstraining (forecast/unconstrain.py)
`log D_it = a_unit + b_(dest,product,year,week) + ε, ε ~ N(0, σ_product²)`
- E-step: for sold-out rows, `x = μ + σ·φ(α)/(1−Φ(α))`, α = (log cap − μ)/σ.
- M-step: alternating means for a (unit) and b (destination-product-week), σ from uncensored residuals.
- Output: log-normal tail mean `exp(μ+σ²/2)·Φ(σ−α)/(1−Φ(α))`, floored at capacity.
- Why pooled: a sold-out hotel borrows the peak from unconstrained neighbours in the same destination-week. Raw bookings show 67% of true peak-week demand; a per-unit band EM recovered 78%; pooled recovers 93%.

### 3.2 Probabilistic forecast (forecast/quantile.py)
- Target: `log((y+1)/(base_52+1))`, base_52 = last year's same week ±1, unit level. Trees cannot extrapolate levels; ratios they can.
- Features (all known 10 weeks before travel): product, destination, intl, star, week, sin/cos week, event uplift, lag_52, destination lag, **search_yoy**, search level, FX change, capacity change, year.
- Three LightGBM models (α = 0.1, 0.5, 0.9), sorted to stop quantile crossing.
- **Conformal calibration (CQR)**: score = max(lo − y, y − hi) in log space on a calibration split; widen both tails by its 80% quantile. Raw coverage ~42% becomes ~84%.
- Explain: TreeSHAP `pred_contrib=True` on the P50 model, top-3 drivers per SKU.

### 3.3 Price path and timing (forecast/price_path.py)
`index(d, h) = (f + (1−f)e^{−d/τ}) · (1 + k(h−1)e^{−d/τ₂})` fitted per product by least squares; availability = logistic(d, log h).
For candidate buy dates L (weekly, down to release+7):
`value(L) = P(avail at L | today) · (spot·margin − (cost(L) − cost_today))`.
Choose argmax; recommend WAIT only if gain ≥ 3% (hysteresis against noise). Heat h = P50 / last-year base.

### 3.4 Scenario engine (risk/scenarios.py)
- `z_i = √ρg·G + √ρd·F_dest(i) + √(1−ρg−ρd)·ε_i`. ρg, ρd estimated from out-of-sample forecast residual correlations (across vs within destination).
- Gross demand `exp(log P50 + σ_i z_i)`, σ_i = (log P90 − log P10)/2.563.
- Cancellations ~ Beta(mean, var from unit history). Net demand = gross·(1 − cancel).
- Price `spot·exp(e·σ_i·z_i)`, elasticity e regressed from history (demand surprise → price surprise).
- Stress library: destination crash, INR fall, cancellation spike, capacity cut, recession. `generate_mixed` blends them into the tail (robust mode).

### 3.5 Mean-CVaR LP (risk/optimizer.py)
Variables: x_i (buy), y_is (sales), η (VaR), u_s (tail excess).
```
min  Σ(c_i−v_i)x_i − (1/S)ΣΣ(p_is−v_i)y_is + λ(η + Σu_s/((1−α)S))
s.t. y_is − x_i ≤ 0
     Σ_i (c_i−v_i)x_i − Σ_i (p_is−v_i)y_is − η − u_s ≤ 0     ∀s
     Σ c_i x_i ≤ B                       (dual = value of next rupee)
     Σ_{i∈d} c_i x_i ≤ κ_d B, Σ_{i∈k} c_i x_i ≤ κ_k B
     η + Σu_s/((1−α)S) ≤ L               (optional hard stop-loss)
     0 ≤ x_i ≤ allotment_i·P(avail), 0 ≤ y_is ≤ D_is, u_s ≥ 0
```
v_i = refund_frac·c_i·0.85 (release efficiency). Sparse CSR, HiGHS dual simplex/IPM. 240 SKUs x 300 scenarios = 72,541 variables, 72,313 rows, ~8 s.

### 3.6 Playbook rules (desk/playbook.py)
| Field | Rule |
|---|---|
| action | SKIP if x<1; WAIT if timing says later; else BUY NOW |
| sell band | 25th-75th percentile of scenario price, floored at cost x 1.05 |
| stop-loss trigger | at D-release: if bookings < 0.9·x·pickup(D-release) → release surplus (refundable) or discount to floor and push to B2B (non-refundable); pickup(d) = e^{−d/m}, m = 45 days hotel, 30 air |
| max loss | x·(c − v) |
| reasons | markup tercile, demand-CV tercile, refundability, timing gain, top SHAP driver |

### 3.7 Contract desk (desk/analytics.py)
For each bought SKU, re-optimise its single-SKU newsvendor under refund r and r' = r+0.30 (and r' = 0). Value of the release right per unit = ΔE[profit]/x; the break-even premium = value / cost. Advice: "ask for r' release; worth paying up to p% more".

### 3.8 Signal scanner
Per destination, correlate log(search) at t with log(demand) at t+k, k = 0..12; report argmax k and r. FX and capacity use YoY changes (level shifts) and carry a confidence label by number of seasons.

### 3.9 Season replay
Bookings by checkpoint ~ Binomial(D, pickup). Projection = pickup / pickup-share, shrunk 70/30 toward the forecast. Compare Hold (no release, no refund), InvenAlpha trigger, perfect hindsight.

## 4. API contract (api/main.py)
| Method | Path | Body / returns |
|---|---|---|
| GET | /health | `{status}` |
| GET | /v1/meta | run summary, metrics, pipeline log |
| POST | /v1/plan | `{budget, lam, cvar_limit?, robust, top}` → `{summary, playbook[]}` |
| GET | /v1/{frontier, backtest, backtest_stress, stress, contracts, signals_scan, replay, risk_dial, playbook, multiworld} | rows |
| GET | /v1/sku/{sku_id} | one playbook row |
| POST | /v1/approvals | `{sku_id, qty, decision: approve|override|reject, user, note}` |
| GET | /v1/approvals/log | audit rows |

## 5. Error handling
| Failure | Handling |
|---|---|
| Missing column from a source | `schema.validate` raises at ingest; batch stops, yesterday's plan stays live |
| LP infeasible (e.g. stop-loss too tight) | returns x = 0 with solver message; UI shows status; buyer loosens limit |
| Solver time limit | HiGHS `time_limit`; best feasible returned and flagged |
| No history for a new hotel | base_52 falls back to destination median; wider conformal band |
| Quantile crossing | sorted per row |

## 6. Complexity
| Step | Cost |
|---|---|
| EM | O(iter · rows) |
| Forecast | O(trees · rows · log rows) |
| Scenarios | O(n · S) |
| LP | interior point ~ O((nS)^1.5) practical; split by destination at scale |

## 7. Tests (tests/)
Schema validation, EM reduces censored error, conformal coverage near 80%, LP respects budget and caps, sales never exceed buy or demand, CVaR limit binds when set, API happy path.
