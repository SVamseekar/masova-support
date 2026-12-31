"""Session-scoped coordinator above AgentRuntime.

The host binds a session to one store and one role, provides scoped adapters,
and serializes writes. This is not an identity provider or an approval tool.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from collections import deque
from typing import Any, AsyncIterator, Awaitable, Callable

from .content_screen import screen_input

log = logging.getLogger(__name__)
Record = dict[str, Any]
Runner = Callable[[str, str], Awaitable[Record]]
SPECIALISTS = (
    "inventory_reorder",
    "demand_forecast",
    "kitchen_coach",
    "shift_optimisation",
    "churn_prevention",
    "review_response",
    "dynamic_pricing",
)


class ServiceHarness:
    """One bounded conversation. Only explicit commands can launch specialists."""

    def __init__(self, role: str, run: Runner, *, timeout: float = 30, chat=None):
        if role not in ("support_chat", "manager_chat"):
            raise ValueError("Unknown service role")
        self.chat = chat
        self.role = role
        self.run = run
        self.timeout = timeout
        self.turns: deque[Record] = deque(maxlen=12)

    def plan(self, message: str, specialist: str = "") -> tuple[str, ...]:
        if specialist:
            if self.role != "manager_chat" or specialist not in (*SPECIALISTS, "all"):
                raise PermissionError("Specialist unavailable")
            return (*SPECIALISTS, "manager_chat") if specialist == "all" else (specialist,)
        if not message.strip() or len(message) > 450:
            raise ValueError("Expected 1–450 characters")
        if self.chat or self.role == "support_chat":
            return (self.role,)
        # Only match an entire read-only shortcut. All other text goes to
        # the manager's existing input and topic screens before tool use.
        shortcut = re.fullmatch(
            r"(?:(?:show|list|check|plot|chart)(?: me)? )?(?:(?:my|the|store|pending) )*"
            r"(sales|revenue|order history|decisions|proposals|approvals|drafts)[.?!]?",
            message.strip(),
            re.I,
        )
        if shortcut:
            if shortcut[1].lower() in ("sales", "revenue", "order history"):
                return ("order_history",)
            return ("list_decisions",)
        return (self.role,)

    async def stream(self, message: str, specialist: str = "") -> AsyncIterator[Record]:
        plan = self.plan(message, specialist)
        turn: Record = {
            "turn_id": uuid.uuid4().hex,
            "q": screen_input(message).redacted_text,
            "steps": [],
            "reply": "",
            "timestamp": time.time(),
        }
        yield {"event": "plan", "agents": plan, "turn_id": turn["turn_id"]}
        for name in plan:
            yield {"event": "started", "agent": name}
            start = time.monotonic()
            step: Record = {"agent": name}
            try:
                if self.chat and name == self.role:
                    events: asyncio.Queue[Record] = asyncio.Queue()

                    async def produce():
                        try:
                            return await asyncio.wait_for(
                                self.chat.answer(
                                    "Give me a store briefing" if specialist else message,
                                    list(self.turns),
                                    events.put_nowait,
                                ),
                                timeout=self.timeout,
                            )
                        finally:
                            events.put_nowait({})

                    task = asyncio.create_task(produce())
                    try:
                        while event := await events.get():
                            yield event
                        result = await task
                    finally:
                        if not task.done():
                            task.cancel()
                            await asyncio.gather(task, return_exceptions=True)
                    step["evidence"] = result.get("evidence", [])
                    tools = [e["tool_name"] for e in step["evidence"]]
                    if "read_order_metrics" in tools:
                        turn["metric"] = "sales"
                    if "list_low_stock" in tools:
                        turn["inventory"] = True
                    if "get_order_status" in tools:
                        turn["order"] = True
                    if "list_pending_proposals" in tools:
                        turn["queue"] = True
                else:
                    result = await asyncio.wait_for(
                        self.run(name, "" if specialist else message), timeout=self.timeout
                    )
                step.update(status=result.get("status", "ok"), id=result.get("trace_id"))
                if result.get("reply"):
                    turn["reply"] = result["reply"]
                if result.get("metric"):
                    turn["metric"] = result["metric"]
                if result.get("show_order"):
                    turn["order"] = True
                if name == "list_decisions" or specialist == "all":
                    turn["queue"] = True
                if name in SPECIALISTS and specialist != "all":
                    turn["agent"] = name
                if result.get("inventory"):
                    turn["inventory"] = True
            except asyncio.TimeoutError:
                step.update(status="timeout")
            except Exception:
                log.exception("Service step failed: %s", name)
                step.update(status="error")
            step["ms"] = round(1000 * (time.monotonic() - start))
            turn["steps"].append(step)
            yield {"event": "finished", "step": step}
        failed = [s for s in turn["steps"] if s["status"] in ("timeout", "error")]
        if failed:
            turn["failed"] = True
        if failed and not turn["reply"]:
            turn["reply"] += (
                " I couldn’t complete the lookup. Please try again."
                if self.role == "support_chat"
                else " Some checks could not finish. Inspect the run before retrying."
            )
        self.turns.append(turn)
        yield {"event": "result", "turn": turn}
