# Data sources: signal and motive

TBO has no plan to share internal data at this stage (mentor Q&A), so the MVP runs on a simulator calibrated to public sources and exposes a **connector + schema contract** so TBO tables drop in later.

| Source (public, to curate) | Canonical table | Signal | Motive | Used in |
|---|---|---|---|---|
| Hotel Booking Demand (Antonio, de Almeida, Nunes 2019, *Data in Brief*; Kaggle `hotel_bookings.csv`) | demand_history | bookings, cancellations (city ~42%, resort ~28%), lead time, ADR | core demand and cancel behaviour | target, Beta cancel model; `KaggleHotelConnector` ready |
| Sold-out / capacity flags (derived) | demand_history | censoring | sold-out weeks hide true demand; ignoring them under-buys peaks | EM unconstraining |
| Google Trends (pytrends) / TBO search logs | signals.search_index | forward intent | leads demand 4-8 weeks (scanner) | `search_yoy`, `search_level` |
| `holidays` library + event calendars (Diwali, year-end, Sunburn Goa, Singapore F1, Wimbledon) | signals.event_uplift | known spikes | predictable demand shifts | `event_uplift` |
| RBI / ECB reference FX rates | signals.fx_inr | affordability, INR price | weaker INR cuts outbound demand, lifts INR prices | `fx_chg`, stress test |
| DGCA traffic data / OAG-style schedules | signals.air_capacity | seat supply | capacity cuts raise fares, dent hotel demand | `cap_chg`, stress test |
| Public OTA fare datasets (fare vs days-to-departure) | price_quotes | price path, availability | buy now vs wait | PricePathModel |
| Supplier contract templates (allotment, hard block, free sale) | sku_master | refundability, release deadline | downside protection has a price | salvage value, contract desk |

The simulator (`invenalpha/data/simulator.py`) reproduces these shapes: seasonality and event peaks per destination, persistent yearly destination shocks (so early-year signals carry information), search interest that leads demand by a destination-specific lag, capacity censoring, Beta-like cancellations, heat-dependent supplier price paths and FX/capacity shocks.

To plug TBO data: implement `Connector.load()` returning the four tables in `invenalpha/schema.py`. Nothing downstream changes.
