"""InvenAlpha REST API. Read-only integration: TBO systems pull the playbook; buyers post approvals."""
from typing import Optional
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from invenalpha import service as svc

app = FastAPI(title="InvenAlpha API", version="1.0",
              description="Buy-side inventory desk for hotel and air pre-buying (TBO VoyageHack 4.0).")


class PlanRequest(BaseModel):
    budget: float = Field(3.0e8, gt=0, description="Capital to deploy, INR")
    lam: float = Field(0.5, ge=0, le=10, description="Risk aversion on CVaR95")
    cvar_limit: Optional[float] = Field(None, description="Portfolio stop-loss: max CVaR95 loss, INR")
    robust: bool = Field(False, description="Blend stress scenarios into the risk tail")
    top: int = Field(50, ge=1, le=1000)


class Approval(BaseModel):
    sku_id: str
    qty: int = Field(ge=0)
    decision: str = Field(pattern="^(approve|override|reject)$")
    user: str = "buyer"
    note: str = ""


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/v1/meta")
def meta():
    return svc.nightly()


@app.post("/v1/plan")
def plan(req: PlanRequest):
    summ, pb = svc.what_if(req.budget, req.lam, req.cvar_limit, req.robust)
    summ.pop("profit_dist", None)
    return {"summary": summ, "playbook": pb.head(req.top).to_dict(orient="records")}


@app.get("/v1/{artefact}")
def artefact(artefact: str):
    allowed = {"frontier", "backtest", "backtest_stress", "stress", "contracts", "signals_scan", "replay",
               "risk_dial", "playbook", "multiworld"}
    if artefact not in allowed:
        raise HTTPException(404, f"unknown artefact; choose from {sorted(allowed)}")
    svc.nightly()
    return svc.table(artefact).to_dict(orient="records")


@app.get("/v1/sku/{sku_id}")
def sku(sku_id: str):
    pb = svc.table("playbook")
    r = pb[pb.sku_id == sku_id]
    if r.empty:
        raise HTTPException(404, "sku not found")
    return r.iloc[0].to_dict()


@app.post("/v1/approvals")
def post_approval(a: Approval):
    return svc.approve(a.sku_id, a.qty, a.decision, a.user, a.note)


@app.get("/v1/approvals/log")
def approval_log():
    return svc.approvals().to_dict(orient="records")
