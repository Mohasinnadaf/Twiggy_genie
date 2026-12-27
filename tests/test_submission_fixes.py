"""Regression tests for the 7 pre-submission fixes.

1. "track my order" and "what's the weather" never create a cart; "track my order" calls track_order.
2. "ok" after a preview never adds another dish; replies asking "Reply yes to place it".
3. "order me dinner" twice never increments quantity to 2; asks replace vs add.
4. "order dosa, not biryani" searches only dosa; "don't order biryani, get me a dosa" finds dosa.
5. Natural allergen phrasing: "I can't eat dairy" and "I get rashes from cashews".
6. /api/voice/transcribe requires auth (401) and rate limits per user (429) — also covered in tests/test_voice.py.
"""

import uuid

import pytest

from app.agent import _extract_cuisine, _extract_dish_tokens, _extract_session_safety, run_genie_turn
from app.database import SessionLocal
from app.models import User
from app.security import hash_password
from app.services import commerce


def _fresh_user(db, *, diet="veg", allergens=None, city="Mumbai", budget=500) -> User:
    u = User(
        email=f"fix_{uuid.uuid4().hex[:10]}@twiggy.test",
        name="Fix Tester",
        password_hash=hash_password("pw123456"),
        address=f"Center, {city}",
        city=city,
        diet=diet,
        allergens=allergens or [],
        budget=budget,
        lat=19.076 if city == "Mumbai" else 12.9716,
        lng=72.8777 if city == "Mumbai" else 77.5946,
    )
    db.add(u)
    db.commit()
    db.refresh(u)
    return u


# --- 1. Non-order requests never create a cart; "track my order" calls track_order ---
@pytest.mark.asyncio
async def test_track_my_order_and_weather_never_create_cart():
    with SessionLocal() as db:
        u = _fresh_user(db, diet="veg", city="Mumbai")
        # Weather question -> empty cart stays empty
        w = await run_genie_turn(db, u, "what's the weather", session_id="s_weather", force_fallback=True)
        assert "weather" in w["reply"].lower() or "forecast" in w["reply"].lower()
        assert commerce.view_cart(db, u)["item_count"] == 0

        # Track order with no orders yet -> still empty cart
        t0 = await run_genie_turn(db, u, "track my order", session_id="s_track0", force_fallback=True)
        assert "don't have any orders" in t0["reply"].lower()
        assert commerce.view_cart(db, u)["item_count"] == 0

        # Random non-ordering chatter -> still empty cart
        ch = await run_genie_turn(db, u, "tell me a joke", session_id="s_chat", force_fallback=True)
        assert commerce.view_cart(db, u)["item_count"] == 0
        assert "nothing was added" in ch["reply"].lower()

        # Place a real order, then "track my order" MUST call track_order and leave cart empty
        r_add = await run_genie_turn(db, u, "order masala dosa", session_id="s_ord", force_fallback=True)
        assert r_add["preview_card"] is not None
        r_yes = await run_genie_turn(db, u, "yes", session_id="s_ord", force_fallback=True)
        assert "placed" in r_yes["reply"].lower()
        assert commerce.view_cart(db, u)["item_count"] == 0

        t1 = await run_genie_turn(db, u, "track my order", session_id="s_ord", force_fallback=True)
        tools_called = [step["tool"] for step in t1["tool_trace"]]
        assert "track_order" in tools_called, f"Expected track_order tool call, got {tools_called}"
        assert commerce.view_cart(db, u)["item_count"] == 0


# --- 2. "ok" after a preview must NOT add another dish or auto-place ---
@pytest.mark.asyncio
async def test_ok_after_preview_asks_reply_yes_and_leaves_cart_unchanged():
    with SessionLocal() as db:
        u = _fresh_user(db, diet="veg", city="Mumbai")
        first = await run_genie_turn(db, u, "order masala dosa", session_id="s_ok", force_fallback=True)
        assert first["preview_card"] is not None
        before = commerce.view_cart(db, u)
        assert before["item_count"] == 1

        ok_reply = await run_genie_turn(db, u, "ok", session_id="s_ok", force_fallback=True)
        after = commerce.view_cart(db, u)
        assert after["item_count"] == 1, "Saying 'ok' after preview added another item!"
        assert "yes" in ok_reply["reply"].lower() and "place" in ok_reply["reply"].lower()
        assert ok_reply["preview_card"] is not None
        assert commerce.list_user_orders(db, u, limit=5) == []


# --- 3. "order me dinner" twice must ask replace vs add (not make qty 2) ---
@pytest.mark.asyncio
async def test_order_me_dinner_twice_asks_replace_or_add():
    with SessionLocal() as db:
        u = _fresh_user(db, diet="veg", city="Mumbai")
        r1 = await run_genie_turn(db, u, "order me dinner", session_id="s_din", force_fallback=True)
        assert r1["preview_card"] is not None
        assert commerce.view_cart(db, u)["item_count"] == 1

        r2 = await run_genie_turn(db, u, "order me dinner", session_id="s_din", force_fallback=True)
        cart = commerce.view_cart(db, u)
        assert cart["item_count"] == 1, f"Second 'order me dinner' stacked qty to {cart['item_count']}!"
        low = r2["reply"].lower()
        assert "replace" in low and "add" in low


# --- 4. Negation stripping for BOTH trailing and leading negations ---
@pytest.mark.asyncio
async def test_negated_dish_and_cuisine_never_searched_or_break_positive_dish():
    with SessionLocal() as db:
        assert _extract_dish_tokens("order dosa, not biryani", db) == ["dosa"]
        assert _extract_cuisine("order dosa, not biryani") is None
        assert _extract_dish_tokens("don't order biryani, get me a dosa", db) == ["dosa"]
        assert _extract_cuisine("don't order biryani, get me a dosa") is None

        u1 = _fresh_user(db, diet="veg", city="Mumbai")
        res1 = await run_genie_turn(db, u1, "order dosa, not biryani", session_id="s_neg1", force_fallback=True)
        assert res1["preview_card"] is not None
        items1 = res1["preview_card"]["items"]
        assert any("dosa" in i["name"].lower() for i in items1)
        assert not any("biryani" in i["name"].lower() for i in items1)

        u2 = _fresh_user(db, diet="veg", city="Mumbai")
        res2 = await run_genie_turn(db, u2, "don't order biryani, get me a dosa", session_id="s_neg2", force_fallback=True)
        assert res2["preview_card"] is not None, f"Dosa falsely marked unavailable: {res2['reply']}"
        items2 = res2["preview_card"]["items"]
        assert any("dosa" in i["name"].lower() for i in items2)
        assert not any("biryani" in i["name"].lower() for i in items2)


# --- 5. Natural allergen phrasing ---
@pytest.mark.asyncio
@pytest.mark.parametrize(
    "msg,expected",
    [
        ("I can't eat dairy", "dairy"),
        ("I get rashes from cashews", "tree_nut"),
        ("cannot eat gluten", "gluten"),
        ("I get hives from peanuts", "peanut"),
    ],
)
async def test_natural_allergen_phrases_detected_and_persisted(msg, expected):
    _, algs = _extract_session_safety(msg)
    assert expected in algs, f"Expected {expected} from {msg!r}, got {algs}"

    with SessionLocal() as db:
        u = _fresh_user(db, diet="veg", city="Mumbai")
        await run_genie_turn(db, u, msg, session_id="s_alg", force_fallback=True)
        _, eff_algs = commerce.get_effective_safety(db, u, session_id="s_alg")
        assert expected in eff_algs
