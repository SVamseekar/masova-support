"""Loopback-only adapters for one simulated store operator and guest."""

import json
import time
from collections import deque
import re
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from masova_agent.runtime.service_harness import ServiceHarness

View = Literal["fleet", "customer"]


def proposal_ready(proposal: dict | None) -> bool:
    if not proposal:
        return False
    payload = proposal.get("payload") or {}
    if payload.get("source") == "rule_fallback":
        return False
    return bool(
        payload.get("items")
        or payload.get("message")
        or payload.get("draftResponse")
        or payload.get("brief")
        or payload.get("topHours")
        or payload.get("forecasts")
    )


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Literal["turn", "approve", "reject", "reset", "refresh"]
    message: str = Field(default="", max_length=450)
    specialist: str = ""
    id: str = ""


class Ticket(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    basket: dict[str, int] = Field(default_factory=dict)
    number: str = ""
    expected: str = ""
    pace: int | None = None


def console(execute, snapshot, command, lock, live=None):
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

    decisions = deque(maxlen=50)

    async def run(name, message):
        if name == "order_history":
            metric = "orders" if re.search("order", message, re.I) else "sales"
            rows = snapshot()["chart"]
            return dict(
                metric=metric,
                reply=f"Here are the last {len(rows)} days of completed orders on record.",
            )
        if name == "list_decisions":
            count = len(snapshot()["queue"])
            return dict(reply=f"Pending proposals for Oberkampf: {count}.")
        result = await execute(name, message)
        result["status"] = result.pop("run_status", result.get("status", "ok"))
        if name == "support_chat":
            result["show_order"] = snapshot()["order"]["orderNumber"] in result["reply"]
        if name == "manager_chat":
            result["inventory"] = "Below the reorder point —" in result["reply"]
        return result

    sessions = {
        view: ServiceHarness(role, run, timeout=60, chat=live.sessions[role] if live else None)
        for view, role in [("fleet", "manager_chat"), ("customer", "support_chat")]
    }
    if live:

        @app.get("/service/{view}")
        async def service(view: View):
            return live.overview(view == "customer")

        @app.post("/service/{view}")
        async def update(view: View, body: Ticket, request: Request):
            if request.headers.get("X-Studio") != "local":
                raise HTTPException(403)
            if view == "customer" and body.basket and not body.number and body.pace is None:
                return live.place(body.basket)
            if view == "fleet" and not body.basket:
                if body.pace in (0, 1, 5, 15):
                    live.traffic.tick()
                    live.traffic.pace = body.pace
                    return {"pace": body.pace}
                if body.number and body.expected:
                    return live.advance(body.number, body.expected)
            raise HTTPException(403)

    @app.get("/harness/{view}")
    async def read(view: View):
        async with lock:
            if live:
                live.traffic.tick()
            data = snapshot()
            turns = list(sessions[view].turns)
            if view == "customer":
                if live:
                    return dict(
                        turns=turns, live=live.overview(True), menu=list(live.menu.values())
                    )
                order = data["order"]
                return dict(
                    turns=turns,
                    order={
                        k: order[k]
                        for k in ("customerName", "orderNumber", "preparationTime", "total")
                    }
                    | {
                        "items": [
                            {k: i[k] for k in ("quantity", "name", "price")} for i in order["items"]
                        ]
                    },
                )
            return dict(
                turns=turns,
                chart=data["chart"],
                live=live.overview(False) if live else None,
                decisions=list(decisions),
                queue=data["queue"],
                runs={k: v for k, v in data["runs"].items() if k != "support_chat"},
                history=[r for r in data["history"] if r["agent"] != "support_chat"],
            )

    @app.post("/harness/{view}")
    async def write(view: View, body: Command, request: Request):
        if request.headers.get("X-Studio") != "local":
            raise HTTPException(403)
        session = sessions[view]
        if body.name == "turn":
            try:
                session.plan(body.message, body.specialist)
            except PermissionError as exc:
                raise HTTPException(403) from exc
            except ValueError as exc:
                raise HTTPException(422) from exc

            async def events():
                async with lock:
                    if live:
                        live.traffic.tick()
                    async for event in session.stream(body.message, body.specialist):
                        yield json.dumps(event) + "\n"

            return StreamingResponse(events(), media_type="application/x-ndjson")
        async with lock:
            if body.name == "reset":
                await command({"name": "reset", "role": session.role})
                session.turns.clear()
                return {}
            if view != "fleet":
                raise HTTPException(403)
            if body.name == "refresh":
                if live:
                    raise HTTPException(400)
                return await execute("manager_chat")
            proposal = next((p for p in snapshot()["queue"] if p["proposal_id"] == body.id), None)
            if not proposal or (body.name == "approve" and not proposal_ready(proposal)):
                raise HTTPException(409, "Proposal unavailable or incomplete")
            outcome = await command({"name": body.name, "id": body.id})
            decisions.appendleft(
                dict(
                    agent=proposal["agent"],
                    action=body.name,
                    proposal_id=body.id,
                    run_id=proposal["payload"].get("run_id"),
                    timestamp=time.time(),
                    applied=bool(outcome.get("applied")),
                )
            )
            return outcome

    studio = Path(__file__).parent / "studio"

    @app.get("/icons.svg")
    def icons():
        return FileResponse(studio / "icons.svg")

    app.mount("/", StaticFiles(directory=studio / "ask", html=True))
    return app
