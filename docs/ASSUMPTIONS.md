# Assumptions to validate with TBO

The mentor transcript confirms none of these as TBO parameters. They are simulation assumptions.

| Assumption | Value in MVP | Where | Why it matters |
|---|---|---|---|
| Contract mix (hotel) | 55% allotment, 35% hard block, 10% free sale | simulator | sets downside protection |
| Contract mix (air) | 75% hard block, 25% allotment | simulator | air is mostly non-refundable |
| Refund share | allotment 45-85%, hard block 0-10%, free sale 95% | simulator | salvage value of unsold units |
| Release deadlines | D-7 / 14 / 21 / 30 | simulator | stop-loss checkpoint |
| Contract premium vs hard block | allotment +4%, free sale +12% | simulator | price of flexibility |
| Pre-buy discount curve | hotel floor 0.90, air 0.88 of spot; rises near travel, steeper for hot weeks | simulator | buy-now-vs-wait |
| Release efficiency | 85% | optimizer | not every surplus unit is released in time |
| Booking lead-time curve | exponential, mean 45 days hotel, 30 air | playbook, replay | stop-loss trigger pace |
| Exposure caps | 25% of budget per destination, 75% per product | DeskConfig | concentration risk |
| CVaR level | 95% | DeskConfig | definition of "bad season" |
| Planning date | ~9-12 weeks before travel (week 40 for December peak) | simulator | forecast horizon |

A modelled CVaR limit is a risk target computed on simulated futures, not a guaranteed financial stop-loss. The profit example in the webinar transcript (₹1 Cr / ₹1.5 Cr) was internally inconsistent and is not used as a target.
