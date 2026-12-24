import asyncio
import json

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy.orm import Session

from app.database import SessionLocal, get_db
from app.guardrails import GuardrailViolation
from app.models import Order, User
from app.schemas import (
    AddToCartRequest,
    CancelOrderRequest,
    PlaceOrderRequest,
    PreviewOrderRequest,
    UpdateCartItemRequest,
)
from app.security import get_current_user, get_user_by_token
from app.services import commerce
from app.services.context import build_contextual_suggestions

router = APIRouter(prefix="/api", tags=["commerce"])


@router.get("/restaurants")
def api_search_restaurants(
    query: str | None = None,
    city: str | None = None,
    cuisine: str | None = None,
    diet: str | None = None,
    max_price: int | None = None,
    min_rating: float | None = None,
    max_eta_minutes: int | None = None,
    min_spice: int | None = None,
    max_spice: int | None = None,
    open_only: bool = True,
    price_band: int | None = None,
    limit: int = Query(default=12, ge=1, le=50),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return commerce.search_restaurants(
        db=db,
        user=user,
        query=query,
        city=city,
        cuisine=cuisine,
        diet=diet,
        max_price=max_price,
        min_rating=min_rating,
        max_eta_minutes=max_eta_minutes,
        min_spice=min_spice,
        max_spice=max_spice,
        open_only=open_only,
        price_band=price_band,
        limit=limit,
    )


@router.get("/restaurants/{restaurant_id}/menu")
def api_get_menu(
    restaurant_id: str,
    include_unsafe: bool = True,
    query: str | None = None,
    max_price: int | None = None,
    min_spice: int | None = None,
    max_spice: int | None = None,
    veg_type: str | None = None,
    jain_only: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    result = commerce.get_menu(
        db=db,
        user=user,
        restaurant_id=restaurant_id,
        include_unsafe=include_unsafe,
        query=query,
        max_price=max_price,
        min_spice=min_spice,
        max_spice=max_spice,
        veg_type=veg_type,
        jain_only=jain_only,
    )
    if not result.get("ok"):
        raise HTTPException(status_code=404, detail=result["error"])
    return result


@router.get("/cart")
def api_view_cart(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return commerce.view_cart(db, user)


@router.post("/cart/items")
def api_add_to_cart(
    payload: AddToCartRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        return commerce.add_to_cart(db, user, payload.dish_id, payload.quantity)
    except GuardrailViolation as exc:
        status_code = 404 if exc.code == "DISH_NOT_FOUND" else 422
        return JSONResponse(status_code=status_code, content=exc.to_dict())


@router.patch("/cart/items/{dish_id}")
def api_update_cart_item(
    dish_id: str,
    payload: UpdateCartItemRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        res = commerce.update_cart_item(db, user, dish_id, payload.quantity)
        if not res.get("ok"):
            raise HTTPException(status_code=404, detail=res["error"])
        return res
    except GuardrailViolation as exc:
        return JSONResponse(status_code=422, content=exc.to_dict())


@router.delete("/cart")
def api_clear_cart(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return commerce.clear_cart(db, user)


@router.post("/orders/preview")
def api_preview_order(
    payload: PreviewOrderRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        res = commerce.preview_order(
            db,
            user,
            delivery_address=payload.delivery_address,
            high_value_confirmed=payload.high_value_confirmed,
        )
        if not res.get("ok"):
            raise HTTPException(status_code=400, detail=res["error"])
        return res
    except GuardrailViolation as exc:
        return JSONResponse(status_code=422, content=exc.to_dict())


@router.post("/orders")
def api_place_order(
    payload: PlaceOrderRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        return commerce.place_order(
            db,
            user,
            confirmation_id=payload.confirmation_id,
            high_value_confirmed=payload.high_value_confirmed,
            payment_method=payload.payment_method,
            notes=payload.notes,
        )
    except GuardrailViolation as exc:
        code = 403 if exc.code == "FORBIDDEN_CONFIRMATION_ID" else 422
        return JSONResponse(status_code=code, content=exc.to_dict())


@router.get("/orders")
def api_list_orders(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"ok": True, "orders": commerce.list_user_orders(db, user)}


@router.get("/orders/{order_id}")
def api_track_order(
    order_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    res = commerce.track_order(db, user, order_id)
    if not res.get("ok"):
        raise HTTPException(status_code=404, detail=res["error"])
    return res


@router.post("/orders/{order_id}/cancel")
def api_cancel_order(
    order_id: str,
    payload: CancelOrderRequest | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    reason = payload.reason if payload else "Cancelled by user"
    res = commerce.cancel_order(db, user, order_id, reason=reason)
    if not res.get("ok"):
        status_code = 404 if res.get("error_code") == "ORDER_NOT_FOUND" else 409
        raise HTTPException(status_code=status_code, detail=res["error"])
    return res


@router.get("/orders/{order_id}/stream")
async def api_stream_order_status(
    order_id: str,
    token: str | None = Query(default=None),
):
    """G3: SSE stream pushing live order-status transitions to the UI."""
    if not token:
        raise HTTPException(status_code=401, detail="Query param ?token= required for SSE stream.")
    with SessionLocal() as db:
        user = get_user_by_token(db, token)
        if not user:
            raise HTTPException(status_code=401, detail="Invalid token.")
        order = db.query(Order).filter(Order.id == order_id.upper(), Order.user_id == user.id).first()
        if not order:
            raise HTTPException(status_code=404, detail="Order not found.")
        user_id = user.id

    async def event_gen():
        last_status = None
        for _ in range(90):
            with SessionLocal() as db:
                u = db.query(User).filter(User.id == user_id).first()
                if not u:
                    break
                data = commerce.track_order(db, u, order_id)
                if not data.get("ok"):
                    yield f"event: error\ndata: {json.dumps(data)}\n\n"
                    break
                cur_status = data["status"]
                if cur_status != last_status:
                    last_status = cur_status
                    yield f"event: status\ndata: {json.dumps(data)}\n\n"
                if cur_status in ("DELIVERED", "CANCELLED"):
                    yield f"event: done\ndata: {json.dumps(data)}\n\n"
                    break
            await asyncio.sleep(2)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/memory")
def api_preference_memory(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"ok": True, **commerce.get_preference_memory(db, user)}


@router.get("/context/suggestions")
async def api_context_suggestions(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"ok": True, **(await build_contextual_suggestions(db, user))}
