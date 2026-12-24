"""Deterministic timestamp-based order status simulator.

Lifecycle: PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
Because progression is derived from elapsed time since creation, orders never freeze
even if the hosting container restarts or sleeps.
"""

from __future__ import annotations

import datetime as dt
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import Order, OrderEvent, utcnow

LIFECYCLE_STAGES: list[tuple[str, str]] = [
    ("PLACED", "Order received by Twiggy."),
    ("ACCEPTED", "Restaurant accepted your order."),
    ("PREPARING", "Chef is freshly preparing your dishes."),
    ("OUT_FOR_DELIVERY", "Delivery partner picked up your order and is on the way."),
    ("DELIVERED", "Order delivered! Enjoy your meal."),
]

CANCELLABLE_STATUSES = {"PLACED", "ACCEPTED", "PREPARING"}


def stage_index_for_elapsed(elapsed_seconds: float, stage_seconds: int | None = None) -> int:
    step = stage_seconds or get_settings().order_stage_seconds
    if step <= 0:
        return len(LIFECYCLE_STAGES) - 1
    idx = int(elapsed_seconds // step)
    return max(0, min(idx, len(LIFECYCLE_STAGES) - 1))


def sync_order_status(db: Session, order: Order) -> Order:
    """Advance an active order's status and persist missing OrderEvent rows."""
    if order.status in ("CANCELLED", "DELIVERED"):
        return order

    step = max(1, get_settings().order_stage_seconds)
    now = utcnow()
    elapsed = (now - order.created_at).total_seconds()
    target_idx = stage_index_for_elapsed(elapsed, step)
    target_status = LIFECYCLE_STAGES[target_idx][0]

    existing_statuses = {ev.status for ev in order.events}
    changed = False

    for i in range(target_idx + 1):
        stage_status, stage_msg = LIFECYCLE_STAGES[i]
        if stage_status not in existing_statuses:
            event_ts = min(now, order.created_at + dt.timedelta(seconds=i * step))
            db.add(
                OrderEvent(
                    order_id=order.id,
                    status=stage_status,
                    message=stage_msg,
                    timestamp=event_ts,
                )
            )
            changed = True

    if order.status != target_status:
        order.status = target_status
        order.updated_at = now
        changed = True

    if changed:
        db.commit()
        db.refresh(order)

    return order


def serialize_order(db: Session, order: Order) -> dict:
    order = sync_order_status(db, order)
    step = max(1, get_settings().order_stage_seconds)
    elapsed = max(0.0, (utcnow() - order.created_at).total_seconds())
    total_sim_seconds = (len(LIFECYCLE_STAGES) - 1) * step
    remaining_seconds = 0 if order.status in ("DELIVERED", "CANCELLED") else max(0, int(total_sim_seconds - elapsed))

    stage_names = [s[0] for s in LIFECYCLE_STAGES]
    current_step = stage_names.index(order.status) if order.status in stage_names else -1

    return {
        "order_id": order.id,
        "restaurant_id": order.restaurant_id,
        "restaurant_name": order.restaurant_name,
        "status": order.status,
        "status_step": current_step,
        "total_steps": len(LIFECYCLE_STAGES) - 1,
        "cancellable": order.status in CANCELLABLE_STATUSES,
        "items": order.items,
        "subtotal": order.subtotal,
        "delivery_fee": order.delivery_fee,
        "taxes": order.taxes,
        "total_amount": order.total_amount,
        "delivery_address": order.delivery_address,
        "eta_minutes": order.eta_minutes,
        "simulated_seconds_remaining": remaining_seconds,
        "payment_method": order.payment_method,
        "notes": order.notes,
        "confirmation_id": order.confirmation_id,
        "created_at": order.created_at.isoformat() + "Z",
        "updated_at": order.updated_at.isoformat() + "Z",
        "timeline": [
            {
                "status": ev.status,
                "message": ev.message,
                "timestamp": ev.timestamp.isoformat() + "Z",
            }
            for ev in order.events
        ],
    }
