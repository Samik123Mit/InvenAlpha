# InvenAlpha: UI / UX design

## Design principles
1. **Decision first, data second.** Every screen opens on the call (BUY / WAIT / SKIP, recommended budget), then the evidence.
2. **Every number has a downside twin.** Expected profit always sits next to worst-5% profit and the stop-loss.
3. **Explain or it did not happen.** Reason chips (+/−), SHAP drivers and a per-SKU profit-vs-quantity curve on every line.
4. **Human keeps the pen.** Approve / override / reject per line, logged with user and time.
5. **Trading-desk visual language.** Dark canvas, tabular numerals, teal = gain, red = downside, amber = decision markers. Familiar to anyone who has seen a risk terminal; calm under dense data.

## Information architecture (sidebar = desk)
| # | Screen | Question it answers | Primary user |
|---|---|---|---|
| 1 | Overview | What are we buying tonight and what can go wrong? | Head of revenue |
| 2 | Playbook | Which lines do I sign, how many, when, at what price, when do I cut? | Buyer |
| 3 | Budget & risk | What happens if the budget changes? Where does extra capital stop paying? | Revenue, finance |
| 4 | Alpha signals | Which data moves first, and why is each source in the model? | Analyst, judges |
| 5 | SKU drill-down | Why this call on this SKU? | Buyer |
| 6 | Stress & stop-loss | What if Dubai crashes or INR falls? What does the release trigger save? | Risk |
| 7 | Contract desk | Which terms should I negotiate and what are they worth? | Buyer |
| 8 | Backtest | Does it beat today's rules on unseen seasons? | Everyone |
| 9 | Data & models | Is the model honest? | ML team |

Global controls (sidebar, persist across screens): **Budget**, **risk aversion λ**, **hard stop-loss** toggle + limit, **robust mode**. Changing any re-solves the LP (~8 s, spinner) without refitting models.

## Key journeys
**A. Weekly buy call (buyer, 3 minutes)**
Overview → Playbook (filter: BUY NOW, my destinations) → open a doubtful line in SKU drill-down → adjust qty → Submit decisions → export CSV for the supplier.

**B. Budget negotiation with finance (5 minutes)**
Budget & risk → move hurdle slider to the cost of capital → read "Recommended budget" and "Saturation" → drop sidebar budget to that value → Overview shows new P&L and P5.

**C. Risk review (risk team)**
Stress & stop-loss → compare worst-5% profit by shock → switch on Robust mode → check P5 under recession improves → set hard stop-loss → confirm plan still feasible.

**D. Supplier negotiation (buyer)**
Contract desk → sort by value → "Ask for 80% release; worth paying up to 2.3% more per unit" → use as the negotiation ceiling.

## Screen specs (MVP)
- **Overview**: 6 KPI tiles (capital deployed, expected profit, P5, CVaR stop-loss, loss chance, next-₹ shadow price) · P&L histogram with P5 and mean markers · capital treemap product → destination · top-12 buys · one-line desk call.
- **Playbook**: 4 filters · editable grid (qty, decision) · 22 columns incl. P10/P50/P90, sell band, release deadline, stop-loss text, reasons · submit + export · audit log expander.
- **Budget & risk**: hurdle slider → recommended budget, saturation, profit · frontier (expected vs P5) · marginal profit bars with hurdle line · λ dial chart · full frontier table.
- **Alpha signals**: lead-weeks bar per destination · overlay of demand, search and search shifted by the lead · source/signal/motive/used-as table.
- **SKU drill-down**: 6 tiles · history with observed vs unconstrained vs sold-out markers + forecast range · learned price path (weak/normal/hot) with today and buy markers · profit-vs-quantity curve (mean and P5) with the portfolio pick · reason chips, SHAP table, stop-loss note.
- **Stress & stop-loss**: grouped bars of P5 by shock and policy · table of mean and loss chance · replay bars base vs slump · rule note.
- **Contract desk**: "ask for flexibility" table · "when a hard block is worth it" table · scatter of current refundability vs break-even premium.
- **Backtest**: single held-out season table · multi-world bars and table · honest read note.
- **Data & models**: 4 metric tiles · model card table · feature importance · pipeline log · assumptions list.

## Accessibility
- Colour is never the only cue: +/− prefixes on reason chips, dashed vs solid lines for downside vs expected.
- Teal/red pair chosen for contrast on #0A101C (> 4.5:1 for text).
- Every chart has a text title stating the takeaway, not just the metric.

## Production UI roadmap
React + TanStack Table front end on the same `/v1` API; SSO roles (buyer / approver / viewer); spend-limit approval chain; Slack/email alert when a stop-loss trigger fires.
