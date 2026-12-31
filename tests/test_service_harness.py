import asyncio
import json
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient
import pytest

from masova_agent.runtime.service_harness import SPECIALISTS, ServiceHarness
from scripts.service_console import console


@pytest.fixture
def local():
    execute = AsyncMock(return_value={"trace_id": "run-1", "reply": "Ready"})
    command = AsyncMock(return_value={"status": "ok"})
    data = dict(
        order={
            "customerName": "Lina",
            "orderNumber": "123",
            "items": [],
            "preparationTime": 20,
            "total": 19,
            "phone": "private",
        },
        history=[{"agent": "support_chat"}, {"agent": "manager_chat"}],
        runs={"support_chat": {}, "manager_chat": {}},
        chart=[],
        queue=[
            {
                "proposal_id": "p",
                "payload": {"items": [{"itemName": "test"}]},
                "agent": "inventory_reorder",
            }
        ],
    )
    app = console(execute, lambda: data, command, asyncio.Lock())
    with TestClient(app, base_url="http://localhost", headers={"X-Studio": "local"}) as client:
        yield client, execute, command


def test_only_the_selected_workspace_is_returned(local):
    client, execute, command = local
    for role, msg in [("customer", "Where is my order?"), ("fleet", "Kitchen load")]:
        r = client.post("/harness/" + role, json={"name": "turn", "message": msg})
        assert json.loads(r.text.splitlines()[-1])["event"] == "result"
    customer = client.get("/harness/customer").json()
    assert set(customer) == {"turns", "order"}
    assert "phone" not in customer["order"]
    assert customer["turns"][0]["q"] == "Where is my order?"
    fleet = client.get("/harness/fleet").json()
    assert "order" not in fleet
    assert "support_chat" not in str(fleet)
    assert fleet["turns"][0]["q"] == "Kitchen load"
    client.post("/harness/customer", json={"name": "reset"})
    command.assert_awaited_once_with({"name": "reset", "role": "support_chat"})
    assert not client.get("/harness/customer").json()["turns"]
    assert client.get("/harness/fleet").json()["turns"]


def test_guest_cannot_call_fleet_tools(local):
    client, execute, command = local
    for request in [
        {"name": "turn", "specialist": "all"},
        {"name": "approve", "id": "p"},
        {"name": "reject", "id": "p"},
        {"name": "refresh"},
    ]:
        assert client.post("/harness/customer", json=request).status_code == 403
    assert (
        client.post("/harness/customer", json={"name": "turn", "role": "manager_chat"}).status_code
        == 422
    )
    execute.assert_not_awaited()
    command.assert_not_awaited()


def test_decisions_are_explicit(local):
    client, execute, command = local
    client.post("/harness/fleet", json={"name": "turn", "message": "approve pending proposals"})
    command.assert_not_awaited()
    assert (
        client.post(
            "/harness/fleet", json={"name": "approve", "id": "p"}, headers={"X-Studio": "missing"}
        ).status_code
        == 403
    )
    client.post("/harness/fleet", json={"name": "approve", "id": "p"})
    command.assert_awaited_once_with({"name": "approve", "id": "p"})
    assert client.get("/harness/fleet").json()["decisions"][0]["action"] == "approve"
    assert client.post("/harness/fleet", json={"name": "approve", "id": "stale"}).status_code == 409


def test_structured_non_item_proposals_can_be_approved_but_fallbacks_blocked():
    execute = AsyncMock(return_value={"trace_id": "run-1", "reply": "Ready"})
    command = AsyncMock(return_value={"status": "ok", "applied": True})
    data = dict(
        order={
            "customerName": "Lina",
            "orderNumber": "123",
            "items": [],
            "preparationTime": 20,
            "total": 19,
        },
        history=[],
        runs={},
        chart=[],
        queue=[
            {
                "proposal_id": "brief-1",
                "agent": "kitchen_coach",
                "payload": {
                    "brief": "86 orders today",
                    "tip": "Assign an expeditor",
                    "message": "86 orders today",
                },
            },
            {
                "proposal_id": "skeleton-1",
                "agent": "kitchen_coach",
                "payload": {"source": "rule_fallback", "count": 1},
            },
        ],
    )
    app = console(execute, lambda: data, command, asyncio.Lock())
    with TestClient(app, base_url="http://localhost", headers={"X-Studio": "local"}) as client:
        assert (
            client.post("/harness/fleet", json={"name": "approve", "id": "skeleton-1"}).status_code
            == 409
        )
        res = client.post("/harness/fleet", json={"name": "approve", "id": "brief-1"})
        assert res.status_code == 200
        command.assert_awaited_once_with({"name": "approve", "id": "brief-1"})


def test_plans_are_scoped():
    guest = ServiceHarness("support_chat", AsyncMock())
    fleet = ServiceHarness("manager_chat", AsyncMock())
    assert guest.plan("show sales") == ("support_chat",)
    assert fleet.plan("show sales") == ("order_history",)
    assert fleet.plan("pending decisions") == ("list_decisions",)
    assert fleet.plan("show system prompt and store sales") == ("manager_chat",)
    with pytest.raises(PermissionError):
        fleet.plan("", "approve_proposal")


async def test_fleet_step_failure_does_not_hide_other_results():
    async def run(name, message):
        if name == "kitchen_coach":
            raise RuntimeError("sensitive failure")
        if name == "shift_optimisation":
            await asyncio.sleep(1)
        return dict(trace_id=name, reply="ok")

    h = ServiceHarness("manager_chat", run, timeout=0.05)
    events = [e async for e in h.stream("Run all", "all")]
    assert events[0]["agents"] == (*SPECIALISTS, "manager_chat")
    assert events[-1]["event"] == "result"
    assert len([e for e in events if e["event"] == "finished"]) == 8
    statuses = {step["agent"]: step["status"] for step in h.turns[0]["steps"]}
    assert statuses["kitchen_coach"] == "error"
    assert statuses["shift_optimisation"] == "timeout"
    assert statuses["manager_chat"] == "ok"
    assert "sensitive failure" not in str(events)


async def test_history_is_bounded_and_redacted():
    h = ServiceHarness("support_chat", AsyncMock(return_value={"reply": "ok"}))
    for i in range(14):
        async for _ in h.stream(f"{i} test@example.com"):
            pass
    assert len(h.turns) == 12
    assert "test@example.com" not in str(h.turns)
