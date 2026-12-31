"""Discrete event simulator for the local test store. Times are Paris service times."""

import heapq
import random
import time
import uuid
from collections import Counter, defaultdict
from contextlib import closing
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from masova_agent.services import demo_backend as db

PARIS = ZoneInfo("Europe/Paris")
# Same demand mix as seed_demo_data, with the final hour folded into 21–22.
WEIGHTS = [2, 3, 8, 14, 12, 4, 3, 4, 9, 16, 18, 12, 8]
DAILY = {"LARGE": 222, "MEDIUM": 142, "SMALL": 82}
CHANNELS = ["DELIVERY", "TAKEAWAY", "DINE_IN"]


def per_hour(at, band):
    if not 9 <= at.hour < 22:
        return 0
    factor = {1: 0.88, 2: 0.88, 4: 1.35, 5: 1.35}.get(at.weekday(), 1)
    return DAILY[band] * factor * WEIGHTS[at.hour - 9] / sum(WEIGHTS)


class Traffic:
    def __init__(self, focus, menu, *, rng=None, now=None):
        self.rng = rng or random.Random()
        self.focus = focus
        self.menu = menu
        self.by_category = defaultdict(list)
        for k, i in menu.items():
            self.by_category[i["category"]].append(k)
        self.pace = 1
        self.stores = db.get("/stores")["content"]
        self.events = []
        self.slots = {}
        self.sequence = 0
        self.now = now or datetime.now(PARIS)
        if not 9 <= self.now.hour < 22:
            self.now = self.now.replace(hour=12, minute=30, second=0)
        self.last = time.monotonic()
        self.minute = self.now.replace(hour=9, minute=0, second=0, microsecond=0)
        with closing(db._connect()) as con, con:
            con.executescript("""
              CREATE INDEX IF NOT EXISTS live_status ON orders(store_id,status);
              CREATE INDEX IF NOT EXISTS live_inventory ON inventory(store_id,item_code);
              CREATE INDEX IF NOT EXISTS live_guest ON orders(customer_id,created_at);
              CREATE TABLE live_tickets(id TEXT PRIMARY KEY, due TEXT, updated TEXT);
              CREATE TABLE live_log(seq INTEGER PRIMARY KEY, id TEXT, status TEXT, at TEXT);
            """)
            con.execute("CREATE INDEX IF NOT EXISTS live_time ON live_log(at)")
            self.customers = con.execute(
                "SELECT id,name FROM customers WHERE id!='local-console-guest'"
            ).fetchall()
            # Opening inventory for this service, before the first pizza is made.
            con.execute(
                "UPDATE inventory SET current_stock=CASE item_code WHEN "
                "'ING-MOZZ-18' THEN 24 ELSE 13 END WHERE item_code IN ('ING-MOZZ-18','ING-TOM-12L')"
            )
            for store in self.stores:
                capacity = {"SMALL": 4, "MEDIUM": 7, "LARGE": 11}[store["band"]]
                self.slots[store["id"]] = [self.minute] * capacity
            self.process(con)

    def tick(self):
        current = time.monotonic()
        self.now += timedelta(seconds=(current - self.last) * self.pace)
        self.last = current
        if self.minute <= self.now or (self.events and self.events[0][0] <= self.now):
            with closing(db._connect()) as con, con:
                self.process(con)

    def process(self, con):
        while self.minute <= self.now:
            at = self.minute
            for store in self.stores:
                rate = per_hour(at, store["band"])
                if not rate:
                    continue
                offset = self.rng.expovariate(rate / 3600)
                while offset < 60:
                    heapq.heappush(
                        self.events, (at + timedelta(seconds=offset), "arrival", store["id"], "")
                    )
                    offset += self.rng.expovariate(rate / 3600)
            self.minute += timedelta(minutes=1)
        while self.events and self.events[0][0] <= self.now:
            at, kind, oid, expected = heapq.heappop(self.events)
            if kind == "arrival":
                self.generate(con, at, oid)
            else:
                self.transition(con, oid, expected, kind, at)

    def generate(self, con, at, store):
        rng = self.rng
        basket = Counter()
        meal = rng.choices(["PIZZA", "COMBO"], [83, 17])[0]
        for _ in range(1 if meal == "COMBO" else rng.choices([1, 2, 3], [56, 33, 11])[0]):
            basket[rng.choice(self.by_category[meal])] += 1
        for cat, chance in (("SIDES", 0.36), ("BEVERAGE", 0.56)):
            if rng.random() < chance:
                basket[rng.choice(self.by_category[cat])] += 1
        self.sequence += 1
        channel = rng.choices(CHANNELS, [0.5, 0.28, 0.22])[0]
        self.insert(
            con, at, store, basket, *rng.choice(self.customers), f"T{self.sequence:05d}", channel
        )

    def insert(self, con, at, store, basket, customer, name, number, channel):
        oid = uuid.uuid4().hex
        rng = self.rng
        cancel = channel != "PICKUP" and rng.random() < 0.03
        start = at + timedelta(seconds=rng.randint(20, 105))
        if not cancel:
            start = max(start, heapq.heappop(self.slots[store]))
        minutes = round(rng.triangular(9, 23, 13) + 1.25 * (sum(basket.values()) - 1))
        due = start + timedelta(minutes=minutes)
        total = sum(self.menu[k]["price"] * q for k, q in basket.items())
        con.execute(
            "INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,?)",
            (
                oid,
                number,
                store,
                customer,
                name,
                "RECEIVED",
                total,
                channel,
                round((due - at).total_seconds() / 60),
                at.isoformat(),
            ),
        )
        for k, q in basket.items():
            item = self.menu[k]
            con.execute(
                "INSERT INTO order_items VALUES (?,?,?,?,?,?,?)",
                (uuid.uuid4().hex, oid, k, item["name"], q, q * item["price"], item["price"] / 100),
            )
        con.execute(
            "INSERT INTO live_tickets VALUES (?,?,?)", (oid, due.isoformat(), at.isoformat())
        )
        con.execute(
            "INSERT INTO live_log(id,status,at) VALUES (?,?,?)", (oid, "RECEIVED", at.isoformat())
        )
        if cancel:
            heapq.heappush(self.events, (start, "CANCELLED", oid, "RECEIVED"))
            return
        heapq.heappush(self.slots[store], due)
        end = {"DELIVERY": "DELIVERED", "DINE_IN": "SERVED"}.get(channel, "COMPLETED")
        handoff = rng.randint(12, 28) if channel == "DELIVERY" else rng.randint(1, 6)
        dispatch = "DISPATCHED" if channel == "DELIVERY" else "READY"
        if dispatch == "DISPATCHED":
            heapq.heappush(self.events, (due + timedelta(minutes=2), dispatch, oid, "READY"))
        for when, status, prior in [
            (start, "PREPARING", "RECEIVED"),
            (due, "READY", "PREPARING"),
            (due + timedelta(minutes=handoff), end, dispatch),
        ]:
            heapq.heappush(self.events, (when, status, oid, prior))

    def transition(self, con, oid, expected, status, at):
        updated = con.execute(
            "UPDATE orders SET status=? WHERE id=? AND status=?", (status, oid, expected)
        )
        if updated.rowcount != 1:
            return False
        con.execute("UPDATE live_tickets SET updated=? WHERE id=?", (at.isoformat(), oid))
        con.execute(
            "INSERT INTO live_log(id,status,at) VALUES (?,?,?)", (oid, status, at.isoformat())
        )
        if status == "PREPARING":
            store = con.execute("SELECT store_id FROM orders WHERE id=?", (oid,)).fetchone()[0]
            pizzas = sum(
                (2 if self.menu[k]["category"] == "COMBO" else 1) * qty
                for k, qty in con.execute(
                    "SELECT menu_item_id,quantity FROM order_items WHERE order_id=?", (oid,)
                )
                if self.menu[k]["category"] in ("PIZZA", "COMBO")
            )
            for code, amount in (("ING-MOZZ-18", 0.105), ("ING-TOM-12L", 0.065)):
                con.execute(
                    "UPDATE inventory SET current_stock="
                    "max(0,round(current_stock-?,3)) WHERE store_id=? AND item_code=?",
                    (pizzas * amount, store, code),
                )
        return True
