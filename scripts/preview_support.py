"""Run with .venv/bin/python scripts/preview_support.py. Use --live for Groq and simulated traffic, --harness for offline mode. Single-user, local demo only."""

import asyncio
import os
import sys
import tempfile
from pathlib import Path

if __name__ != "__main__":
    raise SystemExit("Launch this isolated demo as a separate process")

live = "--live" in sys.argv
if live:
    from dotenv import dotenv_values
    config = dotenv_values(Path(__file__).resolve().parents[1] / ".env")
    key = os.getenv("GROQ_API_KEY") or (config.get("LLM_API_KEY") if (config.get("LLM_MODEL") or "").startswith("groq/") else None)
    del config
    if not key:
        raise SystemExit("Set GROQ_API_KEY to launch the live console.")
sandbox = tempfile.TemporaryDirectory(prefix="masova-studio-")
root = Path(sandbox.name)
os.environ.clear()
os.environ.update(
    HOME=str(root),
    PYTHON_DOTENV_DISABLED="1",
    DEMO_MODE="true",
    DEMO_DB_PATH=str(root / "store.sqlite"),
    PROPOSAL_DATA_DIR=str(root / "proposals"),
    RUN_DATA_DIR=str(root / "runs"),
    OPS_PREFER_LLM="false",
    AGENT_TOKEN="demo",
    REDIS_URL="",
    BACKEND_URL="http://127.0.0.1:9",
    DURABLE_STORE="jsonl",
    DEMO_SERVICE_CLOCK="1" if live else "0",
)
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from seed_demo_data import seed
from masova_agent.services import demo_backend as db
from masova_agent.agents import manager_chat_agent as manager
from masova_agent.runtime import proposal_store, run_store

store = db.demo_focus_store_id()
seed(os.environ["DEMO_DB_PATH"])
names = "demand_forecast inventory_reorder churn_prevention review_response shift_optimisation kitchen_coach dynamic_pricing".split()


async def run(name):
    return await getattr(manager, "run_" + name + "_tool")(store)


from fastapi import FastAPI, Request, HTTPException
from fastapi.staticfiles import StaticFiles

from starlette.middleware.trustedhost import TrustedHostMiddleware
from google.adk.models.base_llm import BaseLlm
from google.adk.models.llm_response import LlmResponse
from google.genai import types
from masova_agent import agent
from masova_agent.runtime.ops_llm import run_scripted_tool_loop
from masova_agent.tools.ops_tools import OPS_TOOL_FUNCTIONS
from masova_agent.tools.proposal_tools import approve_proposal, reject_proposal
import uvicorn
import time
import uuid
from contextlib import closing

with closing(db._connect()) as conn:
    # Keep the historical fortnight within the forecast window and beyond
    # the churn cutoff, preserving its daily shape and the active kitchen.
    conn.execute("""
        UPDATE orders SET created_at=strftime('%Y-%m-%dT%H:%M:%S+00:00',created_at,
          printf('%d days', CAST(julianday(date('now','-45 days'))-julianday('2026-08-22') AS INTEGER)))
        WHERE substr(created_at,1,10) BETWEEN '2026-08-09' AND '2026-08-22'
          AND status IN ('DELIVERED','COMPLETED','SERVED','CANCELLED')
    """)
    conn.commit()
    order_id = conn.execute(
        "SELECT id FROM orders WHERE store_id=? AND status='PREPARING' AND order_type='DELIVERY' LIMIT 1",
        (store,),
    ).fetchone()[0]
order = db.get("/orders/" + order_id)


class LocalSupport(BaseLlm):
    """Deterministic ADK model for the demo. Only the seeded guest order is accessible."""

    async def generate_content_async(self, llm_request, stream=False):
        part = llm_request.contents[-1].parts[0]
        if part.function_response:
            text = part.function_response.response.get("result", "No result available.")
            part = types.Part(text=str(text))
        else:
            q = (part.text or "").lower()
            if "again" in q:
                for turn in reversed(llm_request.contents[:-1]):
                    prior = turn.parts[0].function_call if turn.parts else None
                    if prior and prior.name in (
                        "get_store_hours",
                        "get_order_status",
                        "get_menu_items",
                    ):
                        part = types.Part.from_function_call(name=prior.name, args=dict(prior.args))
                        yield LlmResponse(content=types.Content(role="model", parts=[part]))
                        return
            if any(k in q for k in ("refund", "wrong", "missing", "cancel")):
                part = types.Part(
                    text="What went wrong with your order? In this demo you can check the order details, but refunds and cancellations are disabled."
                )
            elif any(k in q for k in ("hours", "open", "close")):
                part = types.Part.from_function_call(
                    name="get_store_hours", args={"store_id": store}
                )
            elif any(k in q for k in ("pizza", "menu", "food")):
                part = types.Part.from_function_call(
                    name="get_menu_items",
                    args={"store_id": store, "category": "PIZZA" if "pizza" in q else ""},
                )
            elif any(
                k in q
                for k in (
                    "order",
                    "where",
                    "track",
                    "eta",
                    "delivery",
                    "arrive",
                    "how long",
                    "status",
                )
            ):
                part = types.Part.from_function_call(
                    name="get_order_status", args={"order_id": order_id}
                )
            else:
                part = types.Part(
                    text="I can look up your order, check opening hours or show you the menu. Which would help?"
                )
        yield LlmResponse(content=types.Content(role="model", parts=[part]))


agent.root_agent.model = LocalSupport(model="local-support")
results = {}
recent = {}
metrics = {}
# Capture actual backend calls, including rule paths without structured tool traces.
calls = []


def observed(fn):
    def wrapped(path, *args, **kwargs):
        start = time.perf_counter()
        result = fn(path, *args, **kwargs)
        calls.append(
            dict(
                method=fn.__name__.upper(),
                path=path,
                ms=round((time.perf_counter() - start) * 1000, 1),
            )
        )
        return result

    return wrapped


db.get, db.post = observed(db.get), observed(db.post)


def queue():
    return proposal_store.list_proposals(
        store_id=store, status="PENDING", exclude_side_effects=True
    )


async def briefing(req):
    query = req.goal.lower()
    if "again" in query:
        for prior in reversed(req.context["history"]):
            if prior["role"] == "user" and "again" not in prior["text"].lower():
                query = prior["text"].lower()
                break
    plan = ["read_order_metrics", "list_low_stock"]
    if "stock" in query or "inventory" in query:
        plan = plan[1:]
    elif "order" in query or "kitchen" in query:
        plan = plan[:1]
    out = await run_scripted_tool_loop(
        req, [{"tool": n, "args": {"store_id": store}} for n in plan], OPS_TOOL_FUNCTIONS
    )
    lines = []
    for step in out["tool_results"]:
        data = step["result"]
        if data.get("error"):
            lines.append("A store lookup failed. Check the activity log.")
        elif step["tool"] == "read_order_metrics":
            metrics["load"] = data["active_orders"]
            metrics["threshold"] = data["overload_threshold"]
            lines.append(
                f'{data["active_orders"]} orders are in the kitchen. The high-load threshold is {data["overload_threshold"]}.'
            )
        else:
            items = [
                i.get("item_name") or i.get("itemName") or i.get("name") for i in data["items"]
            ]
            lines.append(
                "Below the reorder point — " + ", ".join(items) + "."
                if items
                else "No items below the reorder point."
            )
    out["reply"] = out["summary"] = " ".join(lines) + f" {len(queue())} drafts await review."
    return out


sessions = {}


def reset(role):
    sessions[role] = uuid.uuid4().hex


for role in ("support_chat", "manager_chat"):
    reset(role)


async def execute(name, message=""):
    calls.clear()
    if name == "support_chat":
        reply, _ = await agent.send_message_async(
            message or "Track my order", "demo-guest", sessions[name]
        )
        result = {"reply": reply}
    elif name == "manager_chat":
        result = await manager.run_manager_chat(
            message or "Give me a store briefing",
            sessions[name] if message else "dashboard",
            store,
            offline_runner=briefing,
        )
        if result.get("blocked"):
            return {"reply": result["reply"], "status":"blocked"}
    else:
        result = await run(name)
    rows = run_store.list_runs(agent=name, limit=1)
    if not rows or result.get("error"):
        raise RuntimeError(f"Could not run {name}")
    row = rows[0]
    row = dict(
        row,
        calls=calls.copy(),
        output={
            k: v
            for k, v in result.items()
            if isinstance(v, (int, float, str))
            and k not in ("session_id", "sessionId", "storeId", "run_id", "summary", "status")
        },
    )
    if row["status"] not in ("ok", "skipped"):
        raise RuntimeError(f"{name} failed")
    recent[row["run_id"]] = row
    if len(recent) > 35:
        recent.pop(next(iter(recent)))
    results[name] = row
    if name == "manager_chat" and not message:
        row["output"].update(metrics)
        results["brief"] = row
    print(name, row["status"], row["tools_used"], flush=True)
    return dict(row["output"], trace_id=row["run_id"], run_status=row["status"])


async def initialize():
    for name in names + ["manager_chat", "support_chat"]:
        await execute(name)
    for role in sessions:
        reset(role)


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
lock = asyncio.Lock()


@app.get("/state")
async def state():
    async with lock:
        return snapshot()


def snapshot():
    with closing(db._connect()) as conn:
        chart = [
            dict(r)
            for r in conn.execute(
                """SELECT substr(created_at,1,10) day,count(*) orders,sum(total)/100.0 sales FROM orders WHERE store_id=? AND status IN ('COMPLETED','DELIVERED','SERVED') GROUP BY day ORDER BY day DESC LIMIT 14""",
                (store,),
            )
        ][::-1]
    return dict(
        runs=results,
        queue=queue(),
        chart=chart,
        order=order,
        history=list(reversed(recent.values())),
    )


@app.post("/action")
async def action(request: Request):
    if request.headers.get("X-Studio") != "local":
        raise HTTPException(403)
    body = await request.json()
    async with lock:
        return await command(body)


async def command(body):
    name = body.get("name")
    if name == "reset" and body.get("role") in sessions:
        role = body["role"]
        sid = sessions[role]
        if role == "manager_chat":
            manager._MANAGER_TURNS.pop(f"manager:{len(store)}:{store}:{sid}", None)
        else:
            actual = agent._created_sessions.pop("demo-guest:" + sid, None)
            if actual:
                await agent._adk_session_service.delete_session(
                    app_name="masova_support", user_id="demo-guest", session_id=actual
                )
        reset(role)
        return {}
    if name in ("approve", "reject"):
        pid = body.get("id")
        item = next((p for p in queue() if p["proposal_id"] == pid), None)
        payload = (item or {}).get("payload") or {}
        ready = payload.get("source") != "rule_fallback" and bool(
            payload.get("items")
            or payload.get("message")
            or payload.get("draftResponse")
            or payload.get("brief")
            or payload.get("topHours")
            or payload.get("forecasts")
        )
        if not item or (name == "approve" and not ready):
            raise HTTPException(409, "This draft is unavailable or incomplete.")
        resolve = approve_proposal if name == "approve" else reject_proposal
        result = await resolve(pid, store_id=store)
        if not result.get("ok"):
            raise HTTPException(409, "Could not record this decision.")
        return {"status": result["status"], "applied": result.get("applied")}
    if name not in names + list(sessions):
        raise HTTPException(400)
    return await execute(name, str(body.get("message", ""))[:450])


if live:
    from service_console import console
    from live_store import Store

    service = Store(store, key, snapshot)
    uvicorn.run(
        console(execute, snapshot, command, lock, service),
        host="127.0.0.1",
        port=4203,
        access_log=False,
    )
    raise SystemExit
asyncio.run(initialize())
from service_console import console

uvicorn.run(console(execute, snapshot, command, lock), host="127.0.0.1", port=4202)
