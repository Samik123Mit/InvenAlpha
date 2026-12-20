"""Synthetic market simulator that stands in for TBO internal data.

Shapes are calibrated to public sources (see docs/DATA_SOURCES.md):
  * hotel cancellation 25-42%  (Antonio, de Almeida, Nunes 2019, Hotel Booking Demand, Data in Brief)
  * long hotel lead times, steep late air fare rise (public OTA fare datasets)
  * Indian festival / year-end peaks (`holidays` calendar)
All money values are simulation assumptions, not TBO figures.
"""
from dataclasses import dataclass
import numpy as np
import pandas as pd

from ..config import SimConfig

DESTS = pd.DataFrame([
    # code, name, intl, scale, vol, cancel_h, hotel_cost, fare, peaks(week), search_lead_wk, origin
    ("GOA", "Goa", 0, 1.20, 0.22, 0.30, 9000, 6500, (51, 52, 1), 4, "BOM"),
    ("JAI", "Jaipur", 0, 0.80, 0.20, 0.27, 7000, 5200, (45, 51, 2), 4, "DEL"),
    ("KER", "Kerala", 0, 0.75, 0.24, 0.28, 8000, 6800, (52, 1, 2), 5, "BLR"),
    ("DXB", "Dubai", 1, 1.10, 0.26, 0.34, 16000, 19000, (51, 52, 1, 2), 6, "BOM"),
    ("BKK", "Bangkok", 1, 1.00, 0.25, 0.33, 12000, 16000, (52, 1, 14), 6, "DEL"),
    ("SIN", "Singapore", 1, 0.85, 0.22, 0.31, 18000, 17500, (51, 52, 24), 6, "BLR"),
    ("DPS", "Bali", 1, 0.70, 0.30, 0.36, 14000, 24000, (27, 30, 52), 7, "DEL"),
    ("MLE", "Maldives", 1, 0.55, 0.32, 0.38, 32000, 21000, (52, 1, 7), 7, "BOM"),
    ("LHR", "London", 1, 0.65, 0.34, 0.41, 21000, 48000, (22, 27, 51), 8, "DEL"),
    ("CDG", "Paris", 1, 0.55, 0.36, 0.42, 19000, 45000, (22, 26, 51), 8, "BOM"),
], columns=["dest", "name", "intl", "scale", "vol", "cancel_h", "hotel_cost", "fare",
            "peaks", "lead_wk", "origin"])

PLAN_TODAY_WEEK = 40  # planning "now": early October, buying for December peak


def _season(peaks, w):
    s = 0.55
    for p in peaks:
        d = min(abs(w - p), 52 - abs(w - p))
        s += 0.9 * np.exp(-0.5 * (d / 1.6) ** 2)
    return s


def _event(dest, intl, year, w):
    up = 1.0
    if w in (51, 52):
        up *= 1.35
    diwali = {0: 45, 1: 44, 2: 42, 3: 44}[year % 4]
    if not intl and abs(w - diwali) <= 1:
        up *= 1.25
    special = {"GOA": (51, 1.30), "DXB": (52, 1.20), "SIN": (38, 1.40), "LHR": (27, 1.25)}
    if dest in special and special[dest][0] == w:
        up *= special[dest][1]
    return up


def spot_ref(u, year, w):
    return u.base * (1 + 0.5 * (_event(u.dest, u.intl, year, w) - 1))


def price_curve(product, dtt, heat=1.0):
    """Supplier price index vs days-to-travel (1.0 = spot at travel for a normal-demand week).
    Hot weeks get dearer as travel nears; weak weeks see last-minute discounting."""
    d = np.asarray(dtt, float)
    tau = 35.0 if product == "hotel" else 16.0
    floor = 0.90 if product == "hotel" else 0.88
    return (floor + (1.0 - floor) * np.exp(-d / tau)) * (1 + 0.6 * (heat - 1.0) * np.exp(-d / 21.0))


def avail_curve(product, dtt, heat):
    d50 = (12 if product == "hotel" else 8) + 30 * max(heat - 1.0, 0)
    return 1.0 / (1.0 + np.exp(-(np.asarray(dtt, float) - d50) / 6.0))


@dataclass
class Market:
    cfg: SimConfig
    rng: np.random.Generator
    units: pd.DataFrame
    trend: float = 1.06

    @classmethod
    def build(cls, cfg: SimConfig):
        rng = np.random.default_rng(cfg.seed)
        rows = []
        for d in DESTS.itertuples():
            for k in range(cfg.hotels_per_dest):
                star = int(rng.choice([3, 4, 5], p=[0.35, 0.45, 0.20]))
                mult = {3: 0.7, 4: 1.0, 5: 1.6}[star] * rng.uniform(0.85, 1.15)
                rows.append(dict(unit_id=f"H-{d.dest}-{k+1:02d}", product="hotel", dest=d.dest,
                                 star_or_cabin=star, size=rng.uniform(60, 140) * d.scale,
                                 base=d.hotel_cost * mult, cancel=d.cancel_h * rng.uniform(0.85, 1.15)))
            for k in range(cfg.flights_per_route):
                rows.append(dict(unit_id=f"A-{d.origin}{d.dest}-{k+1}", product="air", dest=d.dest,
                                 star_or_cabin=1, size=rng.uniform(40, 90) * d.scale,
                                 base=d.fare * rng.uniform(0.9, 1.1), cancel=rng.uniform(0.06, 0.12)))
        units = pd.DataFrame(rows).merge(DESTS[["dest", "intl", "vol", "peaks", "lead_wk"]], on="dest")
        return cls(cfg, rng, units)

    def mean_demand(self, u, year, w):
        return u.size * _season(u.peaks, w) * _event(u.dest, u.intl, year, w) * self.trend ** year

    def draw_factors(self, n, rng):
        """Correlated shocks: global, destination, FX, air capacity."""
        g = rng.normal(0, 0.10, n)
        dest = {d: rng.normal(0, 1, (n, 1)) for d in DESTS.dest}
        fx = rng.normal(0, 0.04, n)
        cap = rng.normal(0, 0.06, n)
        return g, dest, fx, cap

    def realise(self, year, weeks, n=1, rng=None, factors=None):
        """Sample n realised seasons for given weeks. Destination/FX/capacity shocks are
        persistent within a year (signals observed early in the year carry information)."""
        rng = rng or self.rng
        g, dest, fx, cap = factors if factors is not None else self.draw_factors(n, rng)
        if len(g) != n:
            g, fx, cap = np.repeat(g, n), np.repeat(fx, n), np.repeat(cap, n)
            dest = {k: np.repeat(v, n, axis=0) for k, v in dest.items()}
        out = []
        for u in self.units.itertuples():
            zd = dest[u.dest][:, 0]
            for w in weeks:
                mu = self.mean_demand(u, year, w)
                shock = np.exp(g + u.vol * zd + rng.normal(0, 0.18, n)
                               - (2.0 * fx if u.intl else 0) - (0.6 * cap if u.product == "hotel" else 0))
                lam = mu * shock
                demand = rng.poisson(lam)
                cancel_rate = np.clip(u.cancel * (1 + 0.25 * rng.normal(0, 1, n)), 0.01, 0.8)
                heat = shock
                spot = spot_ref(u, year, w) * (1 + 0.30 * (heat - 1)) * (1 + (2.0 * fx if u.intl else 0)) \
                    * (1 - (1.5 * cap if u.product == "air" else 0))
                out.append(pd.DataFrame(dict(sim=np.arange(n), unit_id=u.unit_id, product=u.product,
                                             dest=u.dest, year=year, week=w, demand=demand,
                                             cancel_rate=cancel_rate, spot_price=spot, heat=heat,
                                             fx=fx, cap=cap)))
        return pd.concat(out, ignore_index=True)

    # ---------- tables in canonical schema ----------
    def plan_year_factors(self):
        if not hasattr(self, "_pyf"):
            self._pyf = self.draw_factors(1, np.random.default_rng(self.cfg.seed + 2024))
        return self._pyf

    def demand_history(self):
        """Full history years + current year up to the planning week (observed so far)."""
        cfg = self.cfg
        self._factors = {y: self.draw_factors(1, self.rng) for y in range(cfg.history_years)}
        self._factors[cfg.history_years] = self.plan_year_factors()
        frames = [self.realise(y, range(1, 53), n=1, factors=self._factors[y]) for y in range(cfg.history_years)]
        frames.append(self.realise(cfg.history_years, range(1, PLAN_TODAY_WEEK + 1), n=1,
                                   factors=self.plan_year_factors()))
        h = pd.concat(frames, ignore_index=True)
        cap_map = {u.unit_id: u.size * 1.9 for u in self.units.itertuples()}
        h["capacity"] = (h.unit_id.map(cap_map) * self.rng.uniform(0.9, 1.1, len(h))).round().astype(int)
        h["bookings"] = np.minimum(h.demand, h.capacity)
        h["sold_out"] = (h.demand >= h.capacity).astype(int)
        h["cancels"] = self.rng.binomial(h.bookings, h.cancel_rate)
        ltb = np.where(h["product"] == "hotel", 0.035, 0.05)
        h["searches"] = self.rng.poisson(h.demand / ltb)
        return h.rename(columns={"demand": "true_demand"})

    def signals(self, hist):
        """Destination-week signals. Search interest at week t reflects intent for travel at t+lead,
        including the (persistent) shocks of that year. FX and capacity indices are observable."""
        rows = []
        D = DESTS.set_index("dest")
        last = hist[["year", "week"]].drop_duplicates()
        for dest, units in self.units.groupby("dest"):
            lead, intl = int(D.lead_wk[dest]), int(D.intl[dest])
            for y, w in last.itertuples(index=False):
                g, dd, fx, cap = self._factors[y]
                tw, ty = w + lead, y
                if tw > 52:
                    tw, ty = tw - 52, y + 1
                fy = self._factors.get(ty, self._factors[y])
                gg, ddd, ffx = fy[0][0], fy[1][dest][0, 0], fy[2][0]
                m = sum(self.mean_demand(u, ty, tw) for u in units.itertuples())
                sh = np.exp(gg + D.vol[dest] * ddd - (2.0 * ffx if intl else 0))
                rows.append(dict(dest=dest, year=y, week=w, intent=m * sh,
                                 event_uplift=_event(dest, intl, y, w),
                                 fx_inr=100 * (1 + 2.0 * fx[0] * intl), air_capacity=100 * (1 + cap[0])))
        sg = pd.DataFrame(rows)
        norm = sg.groupby("dest").intent.transform("mean")
        sg["search_index"] = (50 * sg.intent / norm * np.exp(self.rng.normal(0, 0.10, len(sg)))).round(1)
        return sg.drop(columns="intent")

    def price_quotes(self, n=6000):
        prod = self.rng.choice(["hotel", "air"], n)
        dtt = self.rng.integers(0, 180, n)
        heat = np.exp(self.rng.normal(0, 0.25, n))
        idx = np.array([price_curve(p, t, h) for p, t, h in zip(prod, dtt, heat)]) * np.exp(self.rng.normal(0, 0.03, n))
        av = self.rng.uniform(size=n) < np.array([avail_curve(p, t, h) for p, t, h in zip(prod, dtt, heat)])
        dest = self.rng.choice(DESTS.dest.values, n)
        return pd.DataFrame(dict(product=prod, dest=dest, days_to_travel=dtt,
                                 price_index=idx, available=av.astype(int), heat=heat))

    def sku_master(self, year=None):
        cfg = self.cfg
        year = cfg.history_years if year is None else year
        weeks = [((cfg.plan_start_week - 1 + i) % 52) + 1 for i in range(cfg.plan_weeks)]
        rows = []
        rng = np.random.default_rng(cfg.seed + 99)
        for u in self.units.itertuples():
            for w in weeks:
                dtt = ((w - PLAN_TODAY_WEEK) % 52) * 7
                mu = self.mean_demand(u, year, w)
                if u.product == "hotel":
                    contract = rng.choice(["allotment", "hard_block", "free_sale"], p=[0.55, 0.35, 0.10])
                else:
                    contract = rng.choice(["hard_block", "allotment"], p=[0.75, 0.25])
                refund = {"allotment": rng.uniform(0.45, 0.85), "hard_block": rng.uniform(0.0, 0.10),
                          "free_sale": 0.95}[contract]
                prem = {"allotment": 1.04, "hard_block": 1.0, "free_sale": 1.12}[contract]
                spot = spot_ref(u, year, w)
                cost = spot * price_curve(u.product, dtt) * prem * rng.uniform(0.95, 1.05)
                rows.append(dict(sku_id=f"{u.unit_id}-W{w:02d}", unit_id=u.unit_id, product=u.product,
                                 dest=u.dest, travel_week=w, star_or_cabin=u.star_or_cabin,
                                 allotment=int(mu * 1.6), contract=contract, refund_frac=round(refund, 3),
                                 release_days=int(rng.choice([7, 14, 21, 30])), base_cost=round(cost),
                                 spot_price=round(spot), fx_exposed=int(u.intl), days_to_travel=dtt))
        return pd.DataFrame(rows)

    def truth(self, n=300, seed=0):
        """Held-out realised plan season: same year shocks as observed, fresh weekly noise."""
        return self.realise(self.cfg.history_years, self.plan_weeks(), n=n,
                            rng=np.random.default_rng(seed), factors=self.plan_year_factors())

    def plan_weeks(self):
        cfg = self.cfg
        return [((cfg.plan_start_week - 1 + i) % 52) + 1 for i in range(cfg.plan_weeks)]
