import numpy as np
import pandas as pd
import pytest

from invenalpha.config import Settings, SimConfig
from invenalpha.engine import Engine
from invenalpha.schema import validate
from invenalpha.risk import optimizer as opt


@pytest.fixture(scope="module")
def eng():
    s = Settings(sim=SimConfig(seed=3, hotels_per_dest=2, flights_per_route=1))
    s.desk.n_scenarios = 120
    s.desk.budget = 1.2e8
    return Engine(s).fit()


def test_schema_rejects_missing_column():
    with pytest.raises(ValueError):
        validate("signals", pd.DataFrame({"dest": ["GOA"]}))


def test_em_reduces_censored_error(eng):
    assert eng.unc["em_mape"] < eng.unc["raw_mape"]


def test_forecast_beats_naive_and_is_calibrated(eng):
    m = eng.fc_metrics
    assert m["pinball_p50_model"] < m["pinball_p50_naive"]
    assert 0.65 <= m["coverage_p10_p90"] <= 0.95


def test_plan_respects_budget_caps_and_allotment(eng):
    p, pb, s = eng.plan()
    c = eng.ctx
    assert c.cost @ p.x <= eng.s.desk.budget * (1 + 1e-6)
    for d in np.unique(c.skus.dest):
        m = c.skus.dest.values == d
        assert c.cost[m] @ p.x[m] <= c.dest_cap * eng.s.desk.budget * (1 + 1e-6)
    assert np.all(p.x <= c.cap + 1e-6)
    assert set(pb.action.str.split(",").str[0]) <= {"BUY NOW", "WAIT", "SKIP"}


def test_cvar_limit_binds(eng):
    free, _, _ = eng.plan(lam=0.0)
    safe, _, _ = eng.plan(lam=8.0)
    lim = (free.cvar + safe.cvar) / 2
    tight, _, _ = eng.plan(lam=0.0, cvar_limit=lim)
    assert tight.status == "optimal"
    assert tight.cvar <= lim + abs(lim) * 0.02 + 1e4


def test_evaluate_sales_capped():
    x = np.array([10.0, 0.0])
    D = np.array([[5.0, 20.0], [3.0, 3.0]])
    P = np.full((2, 2), 100.0)
    prof, _, _ = opt.evaluate(x, np.array([50.0, 50.0]), np.zeros(2), D, P)
    assert prof.tolist() == [5 * 100 - 500, 10 * 100 - 500]


def test_backtest_runs(eng):
    bt, plans, _ = eng.backtest(n=50)
    assert "InvenAlpha (Mean-CVaR)" in set(bt.policy)
    assert len(bt) == 5
