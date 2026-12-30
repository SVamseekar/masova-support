"""Compatibility API for Support and Fleet proposal rules."""

from ..core.ops_contract import (  # noqa: F401
    CHURN_INACTIVE_DAYS,
    CHURN_LOOKBACK_DAYS,
    CHURN_MIN_ORDERS,
    OVERLOAD_ACTIVE_ORDERS,
    UNDERLOAD_ORDERS_30MIN,
    merge_menu_prices,
    catalog_row,
    seal_proposal_payload,
    SIDE_EFFECT_TYPES,
    SNAPSHOT_AGENTS,
    LOW_STOCK_TOOLS,
    hydrate_propose_args,
    skip_incomplete_propose,
)
from ..core.ops_contract import SHIFT_WINDOWS, PRICE_INCREASE_PCT_MAX, PRICE_DISCOUNT_PCT_MAX
from ..core.ops_contract import PO_QTY_MAX_MULT


def clamp_po_quantity(requested, reorder_qty):
    return min(requested, reorder_qty * PO_QTY_MAX_MULT)


def clamp_price_delta(current_price: float, suggested_price: float, direction: str) -> float:
    if direction == "increase":
        cap = current_price * (1 + PRICE_INCREASE_PCT_MAX / 100)
        return min(suggested_price, round(cap, 2))
    cap = current_price * (1 - PRICE_DISCOUNT_PCT_MAX / 100)
    return max(suggested_price, round(cap, 2))


def is_valid_shift_window(start: str, end: str, window_name: str) -> bool:
    bounds = SHIFT_WINDOWS.get(window_name)
    if not bounds:
        return False
    return bounds[0] <= start and end <= bounds[1]
