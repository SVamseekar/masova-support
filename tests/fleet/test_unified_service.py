"""Compatibility coverage for Support and the integrated fleet."""

import hashlib
import json
from unittest.mock import AsyncMock, patch, MagicMock

import pytest
from fastapi.testclient import TestClient

from masova_agent.main import app
from masova_agent.runtime import proposal_store, run_store
from masova_agent.agents import manager_chat_agent as manager


def test_support_log_survives_upgrade_and_restart(tmp_path, monkeypatch):
    path = tmp_path / "support.jsonl"
    monkeypatch.setattr(run_store, "_RUNS_PATH", str(path))
    prev = "0" * 64
    old = {
        "agent": "support_chat",
        "run_id": "old",
        "timestamp": "2025-01-01",
        "chain_seq": 0,
        "prev_hash": prev,
        "summary": "ok",
    }
    payload = prev + json.dumps(old, sort_keys=True, separators=(",", ":"))
    old["record_hash"] = hashlib.sha256(payload.encode()).hexdigest()
    path.write_text(json.dumps(old) + "\n")
    run_store.upsert_run({"run_id": "new", "agent": "manager_chat", "status": "running"})
    row = run_store.record_run({"run_id": "new", "agent": "manager_chat", "status": "ok"})
    assert row["prev_hash"] == old["record_hash"]
    assert len(run_store.list_runs()) == 2
    run_store.clear_for_tests()
    assert run_store.verify_chain()
    assert run_store.get_run("old") == old
    assert run_store.get_run_by_id("new") == row


def test_existing_manager_client_and_permissions(monkeypatch):
    key = {"key": "limited", "scopes": ["chat:manager"]}
    monkeypatch.setenv("AGENT_API_KEYS", json.dumps([key]))
    client = TestClient(app)
    headers = {"X-Agent-Api-Key": "limited"}
    with patch(
        "masova_agent.runtime.wrap.run_ops_agent", new=AsyncMock(return_value={"reply": "ok"})
    ) as run:
        response = client.post(
            "/agent/manager/chat",
            headers=headers,
            json={"session_id": "session", "message": "check inventory"},
        )
        assert response.status_code == 200
        assert response.json()["session_id"] == response.json()["sessionId"] == "session"
        tools = run.call_args.kwargs["allowed_tools"]
        assert "list_low_stock" in tools
        assert not {
            "approve_proposal",
            "reject_proposal",
            "run_inventory_reorder",
            "notify_managers",
            "list_pending_proposals",
        }.intersection(tools)
    assert client.get("/agent/history", headers=headers).status_code == 403
    assert (
        client.post("/agent/manager/chat", headers=headers, json={"audioBase64": "!!"}).status_code
        == 400
    )


@pytest.mark.asyncio
async def test_manager_sessions_and_approvals_are_store_bound(monkeypatch):
    monkeypatch.delenv("REDIS_URL", raising=False)
    with patch(
        "masova_agent.runtime.wrap.run_ops_agent", new=AsyncMock(return_value={"reply": "ok"})
    ) as run:
        await manager.run_manager_chat("stock", "same", "store-a")
        await manager.run_manager_chat("stock", "same", "store-b")
        assert not run.call_args.kwargs["context"]["history"]
    rec = proposal_store.save_proposal({"type": "DRAFT_PURCHASE_ORDER", "store_id": "store-a"})
    pid = rec["proposal_id"]
    assert not (await manager.approve_proposal(pid, store_id="store-b"))["ok"]
    assert proposal_store.get_proposal(pid)["status"] == "PENDING"
    assert (await manager.reject_proposal(pid, store_id="store-a"))["ok"]
    with pytest.raises(ValueError):
        proposal_store.resolve_proposal(pid, "APPROVED")


@pytest.mark.asyncio
async def test_customer_order_identifier_reaches_adk_without_entering_audit():
    from masova_agent import agent

    order_id = "68a1f2c9e4b0a1234567890a"
    runner = MagicMock()
    event = MagicMock()
    event.is_final_response.return_value = True
    event.content.parts = [
        MagicMock(function_call=None, function_response=None, text="Checking " + order_id)
    ]
    runner.run.return_value = [event]
    with patch.object(agent, "Runner", return_value=runner):
        await agent.send_message_async("Order " + order_id, user_id="test-user")
    assert order_id in runner.run.call_args.kwargs["new_message"].parts[0].text
    assert order_id not in json.dumps(run_store.list_runs())


def test_live_console_uses_real_catalog_and_never_auto_triggers(monkeypatch):
    monkeypatch.setenv("AGENT_TRIGGER_API_KEY", "test-manager")
    monkeypatch.delenv("AGENT_API_KEYS", raising=False)
    client = TestClient(app)
    headers = {"X-Agent-Api-Key": "test-manager"}
    with patch(
        "masova_agent.tools.ops_tools.list_stores",
        new=AsyncMock(return_value={"ok": True, "stores": [{"id": "a", "name": "Store A"}]}),
    ):
        assert client.get("/agent/stores", headers=headers).json()["rows"][0]["id"] == "a"
    html = client.get("/console").text
    assert "test-manager" not in html
    assert "if (!IS_DEMO || wakeInFlight)" in html
    assert client.get("/agent/demo/tables/stores", headers=headers).status_code == 404
    assert isinstance(client.get("/agent/runs", headers=headers).json(), list)
    assert "chain_verified" in client.get("/agent/history", headers=headers).json()
