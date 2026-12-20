"""Connectors map any source into the canonical schema (invenalpha.schema).
Swap SimulatorConnector for KaggleHotelConnector / a TBO warehouse connector without touching models."""
from abc import ABC, abstractmethod
import pandas as pd

from ..config import SimConfig
from ..schema import validate
from .simulator import Market


class Connector(ABC):
    name = "base"

    @abstractmethod
    def load(self) -> dict:
        """Return dict with sku_master, demand_history, price_quotes, signals DataFrames."""


class SimulatorConnector(Connector):
    name = "simulator"

    def __init__(self, cfg: SimConfig | None = None):
        self.market = Market.build(cfg or SimConfig())

    def load(self):
        m = self.market
        hist = m.demand_history()
        out = dict(demand_history=hist, signals=m.signals(hist), price_quotes=m.price_quotes(),
                   sku_master=m.sku_master())
        for k in ("demand_history", "signals", "price_quotes", "sku_master"):
            validate(k, out[k])
        return out


class KaggleHotelConnector(Connector):
    """Maps the public Hotel Booking Demand dataset (Antonio et al., 2019; hotel_bookings.csv)
    to demand_history. Capacity is not in the data, so sold-out weeks are flagged at the
    unit's 95th percentile of weekly bookings (documented assumption)."""
    name = "kaggle_hotel_bookings"

    def __init__(self, path):
        self.path = path

    def load(self):
        df = pd.read_csv(self.path)
        df["year"] = df.arrival_date_year - df.arrival_date_year.min()
        df["week"] = df.arrival_date_week_number.clip(1, 52)
        df["unit_id"] = "H-" + df.hotel.str.upper().str.replace(" ", "_")
        df["nights"] = df.stays_in_weekend_nights + df.stays_in_week_nights
        g = df.groupby(["unit_id", "year", "week"], as_index=False).agg(
            bookings=("is_canceled", "size"), cancels=("is_canceled", "sum"), spot_price=("adr", "mean"))
        cap = g.groupby("unit_id").bookings.transform(lambda s: s.quantile(0.95))
        g["capacity"] = cap.round().astype(int)
        g["sold_out"] = (g.bookings >= g.capacity).astype(int)
        g["searches"] = (g.bookings / 0.035).round().astype(int)  # look-to-book assumption
        g["dest"] = "PRT"
        g["product"] = "hotel"
        return dict(demand_history=validate("demand_history", g))


CONNECTORS = {c.name: c for c in (SimulatorConnector, KaggleHotelConnector)}
