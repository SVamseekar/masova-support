"""Tests for apply_rejected_proposal across PO, campaign, shift, and prod no-op."""

import pytest


@pytest.fixture
def seeded_db(tmp_path, monkeypatch):
    db_file = tmp_path / "masova_demo.sqlite"
    from scripts.seed_demo_data import seed

    seed(str(db_file))
    monkeypatch.setenv("DEMO_DB_PATH", str(db_file))
    monkeypatch.setenv("DEMO_MODE", "true")
    return str(db_file)


def test_apply_rejected_proposal_cancels_draft_po(seeded_db):
    from masova_agent.runtime.proposal_apply import apply_rejected_proposal
    from masova_agent.services.demo_backend import _connect

    conn = _connect()
    store_id = conn.execute("SELECT id FROM stores LIMIT 1").fetchone()["id"]
    conn.execute(
        "INSERT INTO purchase_orders (id, store_id, supplier_id, status, auto_generated, "
        "created_at) VALUES ('PO-REJ-1', ?, 'sup', 'DRAFT', 1, '2026-09-01T00:00:00')",
        (store_id,),
    )
    conn.commit()
    conn.close()

    ok = apply_rejected_proposal(
        {
            "type": "DRAFT_PURCHASE_ORDER",
            "store_id": store_id,
            "payload": {"po_id": "PO-REJ-1"},
        },
        note="Overstocked",
    )
    assert ok is True

    conn = _connect()
    row = conn.execute(
        "SELECT status, rejection_reason FROM purchase_orders WHERE id = 'PO-REJ-1'"
    ).fetchone()
    conn.close()
    assert row["status"] == "CANCELLED"
    assert row["rejection_reason"] == "Overstocked"


def test_apply_rejected_proposal_cancels_campaign_and_shifts(seeded_db):
    from masova_agent.runtime.proposal_apply import apply_rejected_proposal
    from masova_agent.services.demo_backend import _connect

    conn = _connect()
    store_id = conn.execute("SELECT id FROM stores LIMIT 1").fetchone()["id"]
    staff = conn.execute(
        "SELECT id, name, role FROM staff WHERE store_id = ? LIMIT 1", (store_id,)
    ).fetchone()
    conn.execute(
        "INSERT INTO campaigns (id, store_id, name, type, status, created_at) "
        "VALUES ('CAMP-REJ-1', ?, 'Winback', 'WIN_BACK', 'DRAFT', '2026-09-01T00:00:00')",
        (store_id,),
    )
    conn.execute(
        "INSERT INTO staff_shifts (id, store_id, staff_id, staff_name, role, date, "
        "start_time, end_time, status) "
        "VALUES ('SH-REJ-1', ?, ?, ?, ?, '2026-09-01', '09:00', '16:00', 'DRAFT')",
        (store_id, staff["id"], staff["name"], staff["role"]),
    )
    conn.commit()
    conn.close()

    assert (
        apply_rejected_proposal(
            {
                "type": "DRAFT_CHURN_CAMPAIGN",
                "store_id": store_id,
                "payload": {"campaign_id": "CAMP-REJ-1"},
            }
        )
        is True
    )
    assert (
        apply_rejected_proposal({"type": "DRAFT_SHIFT_ROSTER", "store_id": store_id, "payload": {}})
        is True
    )

    conn = _connect()
    camp_status = conn.execute("SELECT status FROM campaigns WHERE id = 'CAMP-REJ-1'").fetchone()[
        "status"
    ]
    shift_status = conn.execute("SELECT status FROM staff_shifts WHERE id = 'SH-REJ-1'").fetchone()[
        "status"
    ]
    conn.close()
    assert camp_status == "CANCELLED"
    assert shift_status == "CANCELLED"


def test_apply_rejected_proposal_noop_outside_demo_mode(monkeypatch):
    monkeypatch.setenv("DEMO_MODE", "false")
    from masova_agent.runtime.proposal_apply import apply_rejected_proposal

    assert (
        apply_rejected_proposal(
            {"type": "DRAFT_PURCHASE_ORDER", "store_id": "s1", "payload": {"po_id": "x"}}
        )
        is False
    )
