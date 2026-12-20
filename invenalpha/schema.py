"""Canonical data contract. Every connector (simulator, Kaggle CSV, TBO warehouse) must emit these tables."""

SKU_MASTER = {
    "sku_id": "str  unique id, e.g. H-GOA-02-W51",
    "product": "str  hotel | air",
    "dest": "str  destination code",
    "unit_id": "str  property or flight id",
    "travel_week": "int  ISO week of stay / departure",
    "star_or_cabin": "int  hotel star band or cabin class code",
    "allotment": "int  max units the supplier will sell as a block",
    "contract": "str  hard_block | allotment | free_sale",
    "refund_frac": "float  share of cost refunded if released before release_days",
    "release_days": "int  days before travel the unsold block can be released",
    "base_cost": "float  pre-buy unit cost quoted today (INR)",
    "spot_price": "float  expected spot sell price at travel (INR)",
    "fx_exposed": "int  1 if cost is in foreign currency",
}

DEMAND_HISTORY = {
    "unit_id": "str",
    "dest": "str",
    "product": "str",
    "year": "int",
    "week": "int",
    "searches": "int  search sessions for this unit-week (look signal)",
    "bookings": "int  observed gross bookings (censored at capacity)",
    "capacity": "int  units on sale",
    "sold_out": "int  1 if bookings hit capacity",
    "cancels": "int  cancellations before travel",
    "spot_price": "float  realised average sell price",
}

PRICE_QUOTES = {
    "product": "str",
    "dest": "str",
    "days_to_travel": "int",
    "price_index": "float  quoted price / base price",
    "available": "int  1 if inventory still quotable",
}

SIGNALS = {
    "dest": "str",
    "year": "int",
    "week": "int",
    "search_index": "float  normalised search interest (Google Trends style)",
    "event_uplift": "float  multiplicative event/holiday effect",
    "fx_inr": "float  INR per unit of destination currency (indexed)",
    "air_capacity": "float  seat capacity index on routes into dest",
}

TABLES = {"sku_master": SKU_MASTER, "demand_history": DEMAND_HISTORY,
          "price_quotes": PRICE_QUOTES, "signals": SIGNALS}


def validate(name, df):
    missing = [c for c in TABLES[name] if c not in df.columns]
    if missing:
        raise ValueError(f"{name} missing columns: {missing}")
    return df
