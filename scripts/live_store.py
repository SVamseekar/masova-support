"""Mutable test orders in the preview's temporary DB. No external store writes."""

from scripts.service_traffic import Traffic
from contextlib import closing
from datetime import timedelta

from fastapi import HTTPException

from masova_agent.services import demo_backend as db
from masova_agent.tools import ops_tools as ops
from masova_agent.runtime.live_chat import LiveChat

STAGES = ("RECEIVED", "PREPARING", "READY", "COMPLETED")
CUSTOMER = "local-console-guest"


class Store:
    def __init__(self, store, key, snapshot):
        self.id = store
        self.snapshot = snapshot
        if not db.demo_mode():
            raise ValueError("Temporary database required")
        with closing(db._connect()) as con, con:
            # Retire the fixed demo queue before simulating the service day.
            con.execute(
                "UPDATE orders SET status='CANCELLED' WHERE status IN "
                "('RECEIVED','PREPARING','OVEN','BAKED','READY')"
            )
            con.execute(
                "INSERT INTO customers(id,name,primary_store_id) VALUES (?,?,?)",
                (CUSTOMER, "Guest", store),
            )
        self.menu = {
            i["id"]: dict(
                id=i["id"],
                name=i["name"],
                category=i["category"],
                price=i["price"],
                description=i["description"],
            )
            for i in db.get("/menu", {"storeId": store})["content"]
            if i["category"] != "INGREDIENT"
        }
        self.store_meta = db.get("/stores/" + store)
        self.traffic = Traffic(store, self.menu)
        self.sessions = {
            "support_chat": LiveChat(
                key,
                {
                    "get_menu_items": (
                        "Oberkampf menu with prices in euros and ingredients",
                        self.catalogue,
                    ),
                    "get_order_status": (
                        "Current guest's own orders including latest status and totals",
                        self.own_orders,
                    ),
                    "get_store_hours": (
                        "Opening and closing times and local time in Paris",
                        self.hours,
                    ),
                },
                "support_chat",
                store,
            ),
            "manager_chat": LiveChat(
                key,
                {
                    "read_kitchen_metrics": (
                        "Current active tickets, their status and kitchen load",
                        self.kitchen,
                    ),
                    "list_low_stock": ("Stock below the reorder point with quantities", self.stock),
                    "read_order_metrics": (
                        "Sales and order totals for this test session and historical sample",
                        self.sales,
                    ),
                    "list_pending_proposals": (
                        "Manager decisions currently waiting for review",
                        self.proposals,
                    ),
                    "compare_store_performance": (
                        "Compare Oberkampf to other Paris stores on sample data",
                        self.compare,
                    ),
                },
                "manager_chat",
                store,
            ),
        }

    def orders(self, guest=True):
        clause = (
            "o.customer_id=?"
            if guest
            else "o.store_id=? AND o.status IN ('READY','RECEIVED','PREPARING')"
        )
        with closing(db._connect()) as con:
            rows = con.execute(
                f"""SELECT o.*,t.due FROM live_tickets t JOIN orders o ON t.id=o.id
                WHERE {clause} ORDER BY o.created_at DESC LIMIT 100""",
                (CUSTOMER if guest else self.id,),
            )
            return [
                dict(
                    number=o["order_number"],
                    status=o["status"],
                    channel=o["order_type"],
                    created=o["created_at"],
                    due=o["due"],
                    total=o["total"] / 100,
                    items=[
                        dict(i)
                        for i in con.execute(
                            "SELECT name,quantity FROM order_items WHERE order_id=?", (o["id"],)
                        )
                    ],
                )
                for o in rows
            ]

    def overview(self, guest):
        self.traffic.tick()
        store_info = dict(
            name=self.store_meta.get("name", "MaSoVa Paris Oberkampf"),
            district="Paris 11ᵉ",
            opens=self.store_meta.get("openingTime", "09:00"),
            closes=self.store_meta.get("closingTime", "22:00"),
            overloadThreshold=ops.OVERLOAD_ACTIVE_ORDERS,
        )
        common = dict(
            now=self.traffic.now.isoformat(),
            pace=self.traffic.pace,
            orders=self.orders(),
            store=store_info,
        )
        if guest:
            return common
        with closing(db._connect()) as con:
            stores = [
                dict(r)
                for r in con.execute(
                    """
                SELECT s.name, s.id=? AS focus,
                count(*) orders, sum(o.status IN ('READY','RECEIVED','PREPARING')) active,
                sum(CASE WHEN o.status IN ('DELIVERED','COMPLETED','SERVED')
                    THEN o.total ELSE 0 END)/100.0 sales
                FROM live_tickets t JOIN orders o ON t.id=o.id JOIN stores s ON o.store_id=s.id
                WHERE substr(o.created_at,1,10)=? GROUP BY s.id ORDER BY focus DESC,active DESC""",
                    (self.id, self.traffic.now.date().isoformat()),
                )
            ]
            end = self.traffic.now.replace(second=0, microsecond=0)
            start = end - timedelta(minutes=29)
            counts = dict(
                con.execute(
                    """SELECT substr(at,1,16), count(*) FROM live_log
                    WHERE at>=? AND status='RECEIVED' GROUP BY 1""",
                    (start.isoformat(),),
                )
            )
            flow = [
                counts.get((start + timedelta(minutes=n)).isoformat()[:16], 0) for n in range(30)
            ]
            events = [
                dict(r)
                for r in con.execute("""SELECT o.order_number AS number,o.order_type AS channel,
                l.at,l.status,s.name FROM live_log l JOIN orders o ON l.id=o.id
                JOIN stores s ON s.id=o.store_id
                ORDER BY l.seq DESC LIMIT 12""")
            ]
        return dict(**common, stores=stores, tickets=self.orders(False), events=events, flow=flow)

    def place(self, basket):
        if (
            not basket
            or len(basket) > 12
            or any(k not in self.menu or not 1 <= v <= 10 for k, v in basket.items())
        ):
            raise HTTPException(422, "Choose menu items and quantities first.")
        self.traffic.tick()
        with closing(db._connect()) as con, con:
            n = con.execute(
                "SELECT count(*) FROM orders WHERE customer_id=?", (CUSTOMER,)
            ).fetchone()[0]
            number = f"M{1001+n}"
            self.traffic.insert(
                con, self.traffic.now, self.id, basket, CUSTOMER, "Guest", number, "PICKUP"
            )
        return {"number": number}

    def advance(self, number, expected):
        self.traffic.tick()
        if expected not in STAGES[:-1]:
            raise HTTPException(409)
        stage = STAGES[STAGES.index(expected) + 1]
        with closing(db._connect()) as con, con:
            row = con.execute(
                "SELECT id FROM orders WHERE store_id=? AND customer_id=? AND order_number=?",
                (self.id, CUSTOMER, number),
            ).fetchone()
            if not row or not self.traffic.transition(
                con, row[0], expected, stage, self.traffic.now
            ):
                raise HTTPException(409)
        return {"status": stage}

    async def catalogue(self):
        return {
            "menu": [[i["name"], i["price"] / 100, i["description"]] for i in self.menu.values()]
        }

    async def hours(self):
        s = db.get("/stores/" + self.id)
        return dict(
            opens=s["openingTime"],
            closes=s["closingTime"],
            local=self.traffic.now.isoformat(),
        )

    async def own_orders(self):
        return dict(
            orders=self.orders()[:8],
            type="pickup",
            latest_first=True,
            now=self.traffic.now.isoformat(),
        )

    async def kitchen(self):
        orders = self.orders(False)
        return dict(
            active=len(orders),
            load="high" if len(orders) >= ops.OVERLOAD_ACTIVE_ORDERS else "below threshold",
            status_counts={s: sum(o["status"] == s for o in orders) for s in STAGES[:-1]},
            pickup=[o for o in orders if o["channel"] == "PICKUP"][:6],
            next_ready=[
                (o["number"], o["due"][11:16])
                for o in sorted(orders, key=lambda o: o["due"])
                if o["status"] == "PREPARING"
            ][:4],
            now=self.traffic.now.isoformat(),
            high_load_at=ops.OVERLOAD_ACTIVE_ORDERS,
        )

    async def sales(self):
        data = self.overview(False)
        return dict(
            now=data["now"],
            today=next((s for s in data["stores"] if s["focus"]), {}),
            historical_sample=[
                [r["day"], r["orders"], r["sales"]]
                for r in self.snapshot()["chart"]
                if r["day"] < data["now"][:10]
            ],
        )

    async def stock(self):
        data = await ops.list_low_stock(self.id)
        return dict(
            items=[{k: v for k, v in i.items() if "id" not in k.lower()} for i in data["items"]]
        )

    async def proposals(self):
        drafts = self.snapshot()["queue"]
        return dict(pending=[dict(agent=p["agent"], summary=p["summary"]) for p in drafts])

    async def compare(self):
        data = self.overview(False)
        return dict(
            columns=["name", "orders", "active", "sales EUR"],
            today=[
                [
                    s["name"].replace("MaSoVa Paris ", ""),
                    s["orders"],
                    s["active"],
                    round(s["sales"], 2),
                ]
                for s in data["stores"]
            ],
        )
