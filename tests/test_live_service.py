import asyncio
from contextlib import closing
from datetime import datetime, timedelta
import json
import random
import sqlite3
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient
import httpx
import pytest

from masova_agent.services import demo_backend as db
from masova_agent.runtime.live_chat import LiveChat
from scripts.service_console import console
from scripts.live_store import Store
from scripts.seed_demo_data import SCHEMA, STORE_DEFINITIONS, SKUS_CATALOGUE
from scripts.service_traffic import Traffic, PARIS, per_hour


@pytest.fixture
def menu(tmp_path, monkeypatch):
    monkeypatch.setenv("DEMO_MODE", "true")
    monkeypatch.setenv("DEMO_SERVICE_CLOCK", "1")
    path = str(tmp_path / "service.sqlite")
    monkeypatch.setenv("DEMO_DB_PATH", path)
    with closing(sqlite3.connect(path)) as con, con:
        con.executescript(SCHEMA)
        for s in STORE_DEFINITIONS:
            con.execute(
                "INSERT INTO stores VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    s["id"],
                    s["code"],
                    s["name"],
                    s["city"],
                    "EUR",
                    "FR",
                    "fr-FR",
                    "ACTIVE",
                    "09:00",
                    "22:00",
                    1,
                    s["band"],
                ),
            )
        con.execute("INSERT INTO customers(id,name) VALUES('x','Test')")
        for k, name, cat, cuisine, price, desc, spice in SKUS_CATALOGUE:
            con.execute(
                "INSERT INTO menu_items VALUES(?,?,?,?,?,?,?,?,?,?)",
                (k, name, cat, cuisine, price, price, price, desc, spice, 1),
            )
    return {i["id"]: i for i in db.get("/menu")["content"]}


def test_day_of_service(menu):
    start = datetime(2026, 12, 31, 9, tzinfo=PARIS)
    assert per_hour(start + timedelta(hours=10), "LARGE") > per_hour(start, "LARGE")
    traffic = Traffic(db.demo_focus_store_id(), menu, rng=random.Random(222), now=start)
    traffic.now = start + timedelta(hours=16)
    with closing(db._connect()) as con, con:
        traffic.process(con)
        counts = con.execute(
            "SELECT count(*),count(distinct store_id),sum(status='CANCELLED') FROM orders"
        ).fetchone()
        print("Orders, stores, cancellations", tuple(counts))
        assert 2600 < counts[0] < 4500 and counts[1] == 24
        assert 0.01 < counts[2] / counts[0] < 0.05
        assert not con.execute(
            "SELECT 1 FROM orders WHERE status NOT IN "
            "('SERVED','DELIVERED','COMPLETED','CANCELLED')"
        ).fetchone()
        assert not con.execute(
            "SELECT 1 FROM orders o WHERE total!=(SELECT sum(price) FROM "
            "order_items WHERE order_id=o.id)"
        ).fetchone()
        hourly = dict(con.execute("SELECT substr(created_at,12,2),count(*) FROM orders GROUP BY 1"))
        print("Hourly orders", hourly)
        assert hourly["19"] > hourly["15"] * 3
        assert hourly["12"] > hourly["10"] * 2
        assert not traffic.events


def test_roles_see_same_ticket_but_not_same_feed(menu):
    store = Store(db.demo_focus_store_id(), "", lambda: {})
    store.traffic.pace = 0
    app = console(AsyncMock(), lambda: {}, AsyncMock(), asyncio.Lock(), store)
    with TestClient(app, base_url="http://localhost", headers={"X-Studio": "local"}) as c:
        guest, fleet = "/service/customer", "/service/fleet"
        assert c.get(guest).json()["orders"] == []
        assert "tickets" not in c.get(guest).json()
        assert c.post(guest, json={"pace": 5}).status_code == 403
        assert c.post(fleet, json={"basket": {"mi_margherita": 2}}).status_code == 403
        assert c.post(guest, json={"basket": {"ing_mozzarella": 2}}).status_code == 422
        assert c.post(guest, json={"basket": {"mi_margherita": 2}}).json()["number"] == "M1001"
        assert c.get(guest).json()["orders"][0]["total"] == 21.8
        assert any(t["number"] == "M1001" for t in c.get(fleet).json()["tickets"])
        for prior, status in zip(
            ["RECEIVED", "PREPARING", "READY"], ["PREPARING", "READY", "COMPLETED"]
        ):
            body = {"number": "M1001", "expected": prior}
            assert c.post(guest, json=body).status_code == 403
            assert c.post(fleet, json=body).json()["status"] == status
            assert c.post(fleet, json=body).status_code == 409
            assert c.get(guest).json()["orders"][0]["status"] == status


async def test_stream_only_exposes_visible_text():
    def transport(request):
        chunks = [{"reasoning": "internal"}, {"content": "At "}, {"content": "noon."}]
        body = "".join(
            "data: " + json.dumps({"choices": [{"delta": delta}]}) + "\n\n" for delta in chunks
        )
        return httpx.Response(200, text=body + "data: [DONE]\n\n")

    model = LiveChat("fake", {}, "support_chat", "store")
    events = []
    async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
        result = await model.complete(client, [], [], events.append)
    assert result == ("At noon.", [])
    assert events == [{"event": "text", "value": "At "}, {"event": "text", "value": "At noon."}]


async def test_model_cannot_use_a_write_tool(monkeypatch):
    forbidden = AsyncMock()
    model = LiveChat("fake", {"approve_proposal": ("Approve", forbidden)}, "manager_chat", "store")
    monkeypatch.setattr(
        model,
        "complete",
        AsyncMock(return_value=("", [{"function": {"name": "approve_proposal"}}])),
    )
    result = await model.answer("Check stock", [], lambda event: None)
    assert result["status"] == "error"
    forbidden.assert_not_awaited()


def test_clean_text_normalizes_spaces_and_duplicate_sentences():
    from masova_agent.runtime.live_chat import _clean_text

    raw = (
        "Your order\u202fM1001 is ready at\u202f13:35.Your order\u202fM1001 is ready at\u202f13:35."
    )
    assert _clean_text(raw) == "Your order M1001 is ready at 13:35."


def test_overview_exposes_store_metadata(menu):
    store = Store(db.demo_focus_store_id(), "", lambda: {})
    store.traffic.pace = 0
    for is_guest in (True, False):
        info = store.overview(is_guest)["store"]
        assert info["opens"] == "09:00"
        assert info["closes"] == "22:00"
        assert info["district"] == "Paris 11ᵉ"
