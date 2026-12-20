"""Nightly batch entry point (what Airflow would call)."""
import json, sys, time
sys.path.insert(0, ".")
from invenalpha.engine import Engine

t = time.time()
m = Engine().fit().run_all("runs")
print(json.dumps({k: round(v, 4) if isinstance(v, float) else v for k, v in m["summary"].items()}, indent=1))
print(f"done in {time.time() - t:.1f}s")
