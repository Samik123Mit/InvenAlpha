"""Service layer shared by the REST API and the cockpit. Holds one fitted engine, serves cached
nightly artefacts and runs on-demand what-ifs (re-solve only; no refit)."""
import json
import os
import threading
import time
import numpy as np
import pandas as pd

from .config import Settings
from .engine import Engine

RUN_DIR = os.environ.get("INVENALPHA_RUN_DIR", "runs")
_lock = threading.Lock()
_engine = None


def engine():
    global _engine
    with _lock:
        if _engine is None:
            _engine = Engine(Settings(run_dir=RUN_DIR)).fit()
        return _engine


def nightly(force=False):
    """Run the full batch if artefacts are missing (or forced)."""
    if force or not os.path.exists(f"{RUN_DIR}/meta.json"):
        engine().run_all(RUN_DIR)
    return meta()


def meta():
    return json.load(open(f"{RUN_DIR}/meta.json"))


def table(name):
    return pd.read_csv(f"{RUN_DIR}/{name}.csv")


def what_if(budget, lam, cvar_limit=None, robust=False):
    e = engine()
    want = 0.2 if robust else 0.0
    if abs(e.s.desk.stress_weight - want) > 1e-9:
        e.s.desk.stress_weight = want
        e.build_context()
    t = time.time()
    p, pb, summ = e.plan(budget=budget, lam=lam, cvar_limit=cvar_limit)
    summ["latency_s"] = time.time() - t
    summ["profit_dist"] = np.round(p.profit_s, 0).tolist()
    return summ, pb


def approve(sku_id, qty, decision, user="buyer", note=""):
    path = f"{RUN_DIR}/approvals.csv"
    row = pd.DataFrame([dict(ts=pd.Timestamp.utcnow().isoformat(), user=user, sku_id=sku_id, qty=int(qty),
                             decision=decision, note=note)])
    row.to_csv(path, mode="a", header=not os.path.exists(path), index=False)
    return row.iloc[0].to_dict()


def approvals():
    path = f"{RUN_DIR}/approvals.csv"
    return pd.read_csv(path) if os.path.exists(path) else pd.DataFrame(columns=["ts", "user", "sku_id", "qty", "decision", "note"])
