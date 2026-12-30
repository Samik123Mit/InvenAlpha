# InvenAlpha: a buy-side trading desk for travel inventory
**TBO VoyageHack 4.0 · Automate Inventory Optimization · Team The Musafirs (Samiksha Mitra, Rupangkan Mazumdar · IIT Guwahati)**

InvenAlpha tells TBO which hotel rooms and flight seats to **pre-buy**, **how many**, **when**, at **what sell price**, and **when to cut losses**, inside one budget and a stated risk limit. It treats procurement like a trading desk: budget = fund, SKU = position, contract terms = options, data signals = alpha, stop-loss = live risk rule.

![architecture](docs/img/architecture.png)

## Live MVP: InvenAlpha buying desk
**Open it:** https://samik123mit.github.io/InvenAlpha/ (no install, runs in the browser)  
Demo video (narrated): `media/InvenAlpha_Demo_Voiceover.mp4` · Deck: `media/InvenAlpha_TheMusafirs_VoyageHack4.pptx` (both show the first version of the screens, now the analyst view)

`app/` is a static web app that follows a travel buyer's work in five pages:

1. **Desk:** demand by destination beside the budget and risk controls. Move the budget and the plan updates.
2. **Market:** type a request ("40 rooms, 3 nights, Goa, 14 to 20 Dec"), compare suppliers, check the demand candles and buy from the order ticket.
3. **Buy list:** orders grouped by supplier, with a ready email and a planned, requested or confirmed status.
4. **Positions:** enter units sold; see what to return before the refund date, or where to lower the price.
5. **Simulate:** play the season, run black-swan shocks and compare budgets.

**Added after submission (29 Dec 2026):** *Supplier replied* on the Buy list reads a supplier's email with fixed rules, suggests a new plan and waits for approval. *Ask InvenAlpha* answers prepared questions from the live plan and simulator. No AI model runs on the public site. The submitted version is kept on the `backup-live-submitted` branch.

**Added after the mentor discussion (30 Dec 2026):** the [pre-buy planner](https://samik123mit.github.io/InvenAlpha/procurement.html) covers hotel comparison, a 365-day calendar, rate-plan demand, booking pace, a what-if simulator, portfolio budget allocation, buy-or-wait, backtesting, CSV upload and PDF/CSV reports. It runs on illustrative data with transparent formulas; backtests use a simulated past. The rate-plan model comparison, SHAP and ablation figures come from `rateplan/`. Checks: `node tests/procure.test.js && node tests/plus.test.js`.

Light theme by default, with a dark switch. The Mean-CVaR LP is solved in the browser by HiGHS compiled to WebAssembly; plans for round budgets are computed ahead (`app/plans.js`). The original ten-page terminal is kept as the analyst view (`app/analyst.html`). Run locally: `cd app && python -m http.server 8000`, open http://localhost:8000.

## Run the Python engine (3 commands)
```bash
pip install -r requirements.txt
python scripts/nightly.py          # full pipeline, ~2.5 min on 2 CPUs, writes runs/
streamlit run ui/app.py            # cockpit at http://localhost:8501
uvicorn api.main:app --port 8000   # REST API, docs at /docs
```
or `docker compose up --build`. Tests: `pytest -q` (10 tests). Multi-market backtest: `python scripts/multiworld.py`.

## What it delivers (mentor checklist)
| Mentor ask | Where |
|---|---|
| Procurement playbook: budget, stop-loss, potential profit, how to pre-buy | Playbook screen, `runs/playbook.csv`, `/v1/plan` |
| Each data source, its signal, its motive | Alpha signals screen, `docs/DATA_SOURCES.md` |
| Reasoning for each model | Data & models screen, `docs/LLD.md` §3 |
| Budget change → profit elevation and downside | Budget & risk screen (frontier, marginal ROI, risk dial) |
| Hotel **and** air | 160 hotel + 80 air SKUs, one LP, shared destination risk |
| Workable, extensible MVP | connector + schema contract; swap simulator for TBO data |
| Code, docs, architecture, running solution | this repo, `docs/`, cockpit, API, Docker |

## Headline results (synthetic market, ₹30 Cr budget, unseen seasons)
Averaged over 6 independent simulated markets (`runs/multiworld.csv`):

| Policy | Expected profit | Worst-5% | Loss chance | Demand slump −25%: expected |
|---|---|---|---|---|
| Today's practice (last-year forecast, buy now, rank by markup) | −₹0.09 Cr | −₹0.72 Cr | 41% | −₹4.77 Cr |
| Markup-first rule on our forecasts | ₹2.69 Cr | ₹2.07 Cr | 17% | −₹2.58 Cr |
| Per-SKU newsvendor on our forecasts | ₹4.21 Cr | ₹3.90 Cr | 0% | ₹1.36 Cr |
| **InvenAlpha (Mean-CVaR)** | **₹4.17 Cr** | **₹3.86 Cr** | **0%** | **₹1.34 Cr** |

Honest read: the forecast + scenario stack drives most of the gain. A newsvendor fed the same forecasts is within ~1% on profit; InvenAlpha adds the portfolio controls it cannot express (one budget across hotel+air, exposure caps, buy timing, CVaR dial, hard stop-loss, budget shadow price, stress-aware mode).

Other measured results: EM unconstraining cuts error on sold-out weeks 28% → 23% and peak-week under-count 33% → 7%; LightGBM beats seasonal naive (MAPE 48% vs 66%); conformal calibration lifts P10-P90 coverage 42% → 84%; the signal scanner recovers search lead times of 4-8 weeks per destination (r ≥ 0.95); LP solves 72.5k variables in ~8 s.

## Repo map
`app/` live buying desk and analyst view · `invenalpha/` engine · `api/` FastAPI · `ui/` cockpit · `site/` showcase website · `scripts/` nightly, backtest, screenshots · `tests/` · `docs/` HLD, LLD, UI/UX, data sources, assumptions, demo script.

## Honesty
All numbers come from a simulator calibrated to public data, not TBO data. Refund shares, release deadlines, contract mix and pre-buy discounts are **assumptions** to validate with TBO (`docs/ASSUMPTIONS.md`). A modelled CVaR limit is a risk target, not a guaranteed financial stop-loss.
