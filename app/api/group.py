"""Bonus: Shareable Group Orders — friends add dishes from a link, host syncs to cart & confirms."""

import secrets
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.guardrails import GuardrailViolation
from app.models import Dish, GroupOrder, GroupOrderItem, Restaurant, User
from app.schemas import GroupAddItemRequest, GroupCreateRequest
from app.security import get_current_user
from app.services import commerce

router = APIRouter(prefix="/api/group", tags=["group"])


def _serialize_group(db: Session, group: GroupOrder) -> dict:
    rows = (
        db.query(GroupOrderItem, Dish, Restaurant)
        .join(Dish, GroupOrderItem.dish_id == Dish.id)
        .join(Restaurant, GroupOrderItem.restaurant_id == Restaurant.id)
        .filter(GroupOrderItem.group_code == group.code)
        .order_by(GroupOrderItem.id.asc())
        .all()
    )
    items = []
    by_person: dict[str, int] = {}
    total = 0
    for gi, d, r in rows:
        line = d.price * gi.quantity
        total += line
        by_person[gi.participant_name] = by_person.get(gi.participant_name, 0) + line
        items.append(
            {
                "id": gi.id,
                "participant_name": gi.participant_name,
                "dish_id": d.id,
                "dish_name": d.name,
                "restaurant_id": r.id,
                "restaurant_name": r.name,
                "veg_type": d.veg_type,
                "allergens": d.allergens,
                "unit_price": d.price,
                "quantity": gi.quantity,
                "line_total": line,
            }
        )
    return {
        "code": group.code,
        "title": group.title,
        "city": group.city,
        "status": group.status,
        "items": items,
        "subtotal": total,
        "split_by_person": by_person,
        "share_path": f"/?group={group.code}",
    }


@router.post("")
def create_group(
    payload: GroupCreateRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    code = f"GRP{secrets.token_hex(3).upper()}"
    group = GroupOrder(code=code, host_user_id=user.id, title=payload.title.strip(), city=user.city)
    db.add(group)
    db.commit()
    db.refresh(group)
    return {"ok": True, **_serialize_group(db, group)}


@router.get("/{code}")
def get_group(code: str, db: Session = Depends(get_db)):
    group = db.query(GroupOrder).filter(GroupOrder.code == code.strip().upper()).first()
    if not group:
        raise HTTPException(status_code=404, detail="Group order not found.")
    return {"ok": True, **_serialize_group(db, group)}


@router.post("/{code}/items")
def add_group_item(code: str, payload: GroupAddItemRequest, db: Session = Depends(get_db)):
    group = db.query(GroupOrder).filter(GroupOrder.code == code.strip().upper()).first()
    if not group:
        raise HTTPException(status_code=404, detail="Group order not found.")
    if group.status != "OPEN":
        raise HTTPException(status_code=409, detail="This group order is already locked.")

    dish = db.query(Dish).filter(Dish.id == payload.dish_id.strip().upper()).first()
    if not dish:
        raise HTTPException(status_code=404, detail="Dish not found.")
    rest = db.query(Restaurant).filter(Restaurant.id == dish.restaurant_id).first()
    if not rest or not rest.is_open:
        raise HTTPException(status_code=422, detail="Restaurant is closed and cannot take orders.")

    db.add(
        GroupOrderItem(
            group_code=group.code,
            participant_name=payload.participant_name.strip(),
            dish_id=dish.id,
            restaurant_id=rest.id,
            quantity=payload.quantity,
        )
    )
    db.commit()
    return {"ok": True, **_serialize_group(db, group)}


@router.post("/{code}/sync-to-cart")
def sync_group_to_host_cart(
    code: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    group = db.query(GroupOrder).filter(GroupOrder.code == code.strip().upper()).first()
    if not group:
        raise HTTPException(status_code=404, detail="Group order not found.")
    if group.host_user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the group host can sync to checkout cart.")

    blocked: list[dict] = []
    added = 0
    for gi in group.items:
        try:
            commerce.add_to_cart(db, user, gi.dish_id, gi.quantity)
            added += 1
        except GuardrailViolation as exc:
            blocked.append({"participant": gi.participant_name, "dish_id": gi.dish_id, "reason": exc.message})

    cart = commerce.view_cart(db, user)
    return {"ok": True, "added_entries": added, "blocked_entries": blocked, "cart": cart}
