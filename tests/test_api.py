import os
os.environ.setdefault("INVENALPHA_RUN_DIR", "runs")
from fastapi.testclient import TestClient
from api.main import app

c = TestClient(app)


def test_health():
    assert c.get("/health").json()["status"] == "ok"


def test_unknown_artefact_404():
    assert c.get("/v1/nope").status_code == 404


def test_approval_validation():
    assert c.post("/v1/approvals", json={"sku_id": "x", "qty": 1, "decision": "maybe"}).status_code == 422
