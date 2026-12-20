# InvenAlpha: High-Level Design

> A buy-side **trading desk for travel inventory**. Budget is the fund, each hotel or flight block is a position, contract terms are options, data signals are alpha, and the stop-loss is a live risk rule.

![architecture](img/architecture.png)

## 1. Problem
TBO earns a thin markup reselling inventory it does not own. Pre-buying blocks of rooms and seats **before** prices or demand rise earns a wider spread, but every unsold unit is TBO's loss. Today that call is made by rule of thumb: rank by markup, buy last year's volume, buy now. That approach:
- under-buys peaks, because sold-out weeks hide true demand,
- over-buys volatile, non-refundable blocks,
- ignores that a Goa hotel slump and a BOM-GOA seat slump are the same risk,
- cannot answer "what if the budget is 20 Cr, not 30?" or "what is my stop-loss?".

## 2. Goals and non-goals
| Goals | Non-goals (MVP) |
|---|---|
| One budget across hotel **and** air, all destinations and travel weeks | Changing live sell-side pricing (RMS) |
| For every SKU: what, how much, when, sell band, stop-loss, reasons | Executing supplier orders automatically |
| Show profit and downside as budget and risk appetite change | Claiming production validation |
| Every data source and model justified against a baseline | Using TBO internal data (not shared at this stage) |
| Pluggable: swap simulator for TBO data without touching models | |

## 3. Users
| Persona | Job to be done | Main screens |
|---|---|---|
| Procurement buyer | "Which blocks do I sign this week, and on what terms?" | Playbook, SKU drill-down, Contract desk |
| Head of revenue / category | "How much capital, where, and what return?" | Overview, Budget & risk |
| Risk / finance | "What is the worst case and when do we cut?" | Stress & stop-loss, Backtest |
| Data / ML team | "Is the model right and why?" | Alpha signals, Data & models |

## 4. Solution overview: six-stage nightly pipeline
![pipeline](img/pipeline.png)

| Stage | Does | Method | Output |
|---|---|---|---|
| 1 Ingest | Pull bookings, cancels, sold-outs, searches, quotes, contracts, events, FX, capacity | Connector layer + schema contract | Validated canonical tables |
| 2 Unconstrain | Recover demand hidden by sold-out weeks | Pooled Tobit EM | `demand_hat` per unit-week |
| 3 Forecast | Demand **range**, not a point | LightGBM quantile on YoY log-ratio, conformal calibration | P10/P50/P90 per SKU + SHAP drivers |
| 4 Time | Buy now or wait for a cheaper quote | Learned price path x availability | Buy date, expected cost, P(available) |
| 5 Simulate | 300+ joint futures for demand, cancels, price | Gaussian-copula factor model (+ stress library) | Scenario matrices |
| 6 Optimise | Quantities inside budget, caps, stop-loss | Mean-CVaR LP on HiGHS | Plan, P&L distribution, budget shadow price |
| 7 Playbook + desk | Turn plan into actions; stress, contracts, replay | Rules on top of scenarios | Ranked playbook, desk analytics |

## 5. Architecture
Logical layers (see diagram above):
1. **Sources**: anything that can emit the four canonical tables (`invenalpha/schema.py`).
2. **Connector layer**: `SimulatorConnector` (today), `KaggleHotelConnector` (public data), `TboWarehouseConnector` (to build). Schema validation at the boundary.
3. **Intelligence**: unconstraining, forecasting, signal scanning, price path. Stateless functions over DataFrames, refit nightly.
4. **Risk and decision**: scenario engine and LP. Pure numpy/scipy, no state.
5. **Serve and act**: FastAPI for system integration, Streamlit cockpit for people, append-only approval log.

### Deployment
| Environment | Shape |
|---|---|
| MVP (now) | One container: `make run` → nightly batch + API (8000) + cockpit (8501). Docker Compose. |
| Pilot | Airflow DAG runs stages 1-7 nightly; Postgres feature store; API behind TBO SSO; cockpit read-only for non-buyers. |
| Scale | Decompose LP by destination cluster and solve in parallel (CVaR stays linear); forecasts on Spark/Dask; scenario matrices in object storage. |

## 6. Data flow and contracts
| Table | Grain | Key fields |
|---|---|---|
| `sku_master` | SKU = product x unit x travel week | allotment, contract, refund_frac, release_days, base_cost, spot_price |
| `demand_history` | unit x week | searches, bookings, capacity, sold_out, cancels, spot_price |
| `price_quotes` | quote | days_to_travel, price_index, available |
| `signals` | destination x week | search_index, event_uplift, fx_inr, air_capacity |

Adding TBO data = writing one connector that emits these. Nothing downstream changes.

## 7. Non-functional requirements
| NFR | Target | MVP measured |
|---|---|---|
| Nightly batch | < 15 min for 10k SKUs | ~30 s for 240 SKUs x 300 scenarios (2 CPUs) |
| What-if latency | < 15 s | ~8 s LP re-solve (73k variables) |
| Explainability | every line has reasons | reason codes + TreeSHAP + per-SKU P&L curve |
| Auditability | every decision logged | append-only approvals log with user, qty, decision |
| Integration risk | zero change to live booking flow | read-only data pull, REST out |

## 8. Scalability
- LP size = n·S + n + S + 1 variables. 10k SKUs x 300 scenarios = 3M variables: split by destination cluster (correlation is mostly within destination, measured ρ_dest ≫ ρ_global), solve clusters in parallel, then reconcile the global budget with the dual price (Lagrangian budget split).
- Forecasting is embarrassingly parallel by destination.
- Scenario generation is vectorised numpy; matrices stored as float32.

## 9. Security and governance
- Read-only service account on source systems; no PII needed (aggregated to unit-week).
- Human-in-the-loop: spend above a limit needs sign-off; overrides logged and tracked as a KPI.
- Model risk: backtest gate before any model version goes live; weekly drift checks on forecast error and coverage.

## 10. Observability and MLOps
| Signal | Alert when |
|---|---|
| P10-P90 coverage (rolling) | outside 70-90% |
| Forecast MAPE vs seasonal naive | model stops beating naive |
| Override rate | > 30% of lines for 2 weeks |
| Realised vs modelled CVaR | realised worst week beyond modelled CVaR |
| Release-deadline misses | any refundable block passes D-release unsold |

## 11. Rollout
| Phase | Weeks | Exit criterion |
|---|---|---|
| Backtest on TBO history | 0-4 | beats current plan on held-out seasons |
| Shadow mode (no spend) | 5-12 | buyers agree with most picks; overrides explained |
| Pilot, 5% of budget | 13+ | profit beats control group, no stop-loss breach |
| Scale by destination | after | weekly retrain, drift alarms green |

## 12. Key trade-offs
| Decision | Chosen | Alternative | Why |
|---|---|---|---|
| Optimiser | LP with CVaR | MILP with integer lots, RL | Exact, seconds, gives the budget dual; integers can be rounded, MILP when min-lot terms are confirmed |
| Forecaster | LightGBM quantile | TFT / DeepAR | 3 years x 120 units is too little for deep models to beat GBMs; TFT is on the roadmap for TBO-scale data |
| Risk measure | CVaR95 | Variance, VaR | CVaR is coherent, linear in an LP, and reads as "average of the worst 5% seasons" = a stop-loss budget |
| UI | Streamlit | React | Days to build; same service layer, so a React front end can replace it without backend change |
