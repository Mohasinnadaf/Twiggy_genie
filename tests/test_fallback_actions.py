"""Fallback-agent action tests for:
1. "cancel my order" / "order cancel kar do" (cancels single active order; asks which one if multiple)
2. "remove it" / "hata do" (removes last added cart item and displays updated cart)
3. "replace" / "add" after "replace or add?" (updates cart, shows new preview, waits for yes)
"""

import uuid

import pytest

from app.agent import run_genie_turn
from app.database import SessionLocal
from app.models import User
from app.security import hash_password
from app.services import commerce


def _fresh_user(db, *, diet="veg", city="Mumbai", budget=1000) -> User:
    u = User(
        email=f"fbact_{uuid.uuid4().hex[:10]}@twiggy.test",
        name="Fallback Action Tester",
        password_hash=hash_password("pw123456"),
        address=f"Center, {city}",
        city=city,
        diet=diet,
        allergens=[],
        budget=budget,
        lat=19.076,
        lng=72.8777,
    )
    db.add(u)
    db.commit()
    db.refresh(u)
    return u


def _place_order(db, u: User, dish_query: str) -> str:
    """Helper to place one real active order in fallback mode."""
    sid = f"place_{uuid.uuid4().hex[:6]}"
    pv_turn = commerce.search_restaurants(db, u, query=dish_query, limit=3)
    dish_id = pv_turn["restaurants"][0]["top_matching_dishes"][0]["dish_id"]
    commerce.add_to_cart(db, u, dish_id, 1)
    pv = commerce.preview_order(db, u)
    assert pv["ok"] is True
    placed = commerce.place_order(db, u, pv["confirmation_id"])
    assert placed["ok"] is True
    return placed["order_id"]


# --- 1. Cancel order (English + Hinglish + multiple active orders) ---
@pytest.mark.asyncio
async def test_fallback_cancel_single_active_order_english():
    with SessionLocal() as db:
        u = _fresh_user(db)
        oid = _place_order(db, u, "dosa")

        res = await run_genie_turn(db, u, "cancel my order", session_id="c1", force_fallback=True)
        tools = [t["tool"] for t in res["tool_trace"]]
        assert "cancel_order" in tools
        assert oid in res["reply"]
        assert "cancel" in res["reply"].lower()
        assert commerce.track_order(db, u, oid)["status"] == "CANCELLED"


@pytest.mark.asyncio
async def test_fallback_cancel_single_active_order_hinglish():
    with SessionLocal() as db:
        u = _fresh_user(db)
        oid = _place_order(db, u, "dosa")

        res = await run_genie_turn(db, u, "order cancel kar do", session_id="c2", force_fallback=True)
        tools = [t["tool"] for t in res["tool_trace"]]
        assert "cancel_order" in tools
        assert oid in res["reply"]
        assert commerce.track_order(db, u, oid)["status"] == "CANCELLED"


@pytest.mark.asyncio
async def test_fallback_cancel_multiple_active_orders_asks_which_one():
    with SessionLocal() as db:
        u = _fresh_user(db)
        oid1 = _place_order(db, u, "dosa")
        oid2 = _place_order(db, u, "idli")

        res = await run_genie_turn(db, u, "cancel my order", session_id="c3", force_fallback=True)
        tools = [t["tool"] for t in res["tool_trace"]]
        assert "cancel_order" not in tools
        assert oid1 in res["reply"] and oid2 in res["reply"]
        assert "?" in res["reply"]
        # Both orders stay active until user picks one
        assert commerce.track_order(db, u, oid1)["status"] != "CANCELLED"
        assert commerce.track_order(db, u, oid2)["status"] != "CANCELLED"

        # Now pick one explicitly -> cancels ONLY that order
        pick = await run_genie_turn(db, u, f"cancel {oid1}", session_id="c3", force_fallback=True)
        assert "cancel_order" in [t["tool"] for t in pick["tool_trace"]]
        assert commerce.track_order(db, u, oid1)["status"] == "CANCELLED"
        assert commerce.track_order(db, u, oid2)["status"] != "CANCELLED"


# --- 2. "remove it" / "hata do" removes last added item and shows new cart ---
@pytest.mark.asyncio
@pytest.mark.parametrize("phrase", ["remove it", "hata do"])
async def test_fallback_remove_last_added_item_shows_new_cart(phrase):
    with SessionLocal() as db:
        u = _fresh_user(db)
        r_dosa = commerce.search_restaurants(db, u, query="dosa", limit=2)
        d1 = r_dosa["restaurants"][0]["top_matching_dishes"][0]
        r_idli = commerce.search_restaurants(db, u, query="idli", limit=2)
        d2 = next(
            d for r in r_idli["restaurants"] for d in r["top_matching_dishes"] if d["dish_id"] != d1["dish_id"]
        )
        commerce.add_to_cart(db, u, d1["dish_id"], 1)
        commerce.add_to_cart(db, u, d2["dish_id"], 1)
        assert commerce.view_cart(db, u)["item_count"] == 2

        res = await run_genie_turn(db, u, phrase, session_id="rm1", force_fallback=True)
        cart = commerce.view_cart(db, u)
        assert cart["item_count"] == 1
        assert cart["items"][0]["dish_id"] == d1["dish_id"]
        assert d2["name"] in res["reply"]
        assert d1["name"] in res["reply"]
        assert str(cart["total_amount"]) in res["reply"]


# --- 3. "replace" and "add" after "replace or add?" ---
@pytest.mark.asyncio
async def test_fallback_replace_after_prompt_shows_preview_and_waits_for_yes():
    with SessionLocal() as db:
        u = _fresh_user(db)
        r1 = await run_genie_turn(db, u, "order masala dosa", session_id="rp1", force_fallback=True)
        assert r1["preview_card"] is not None
        first_name = r1["preview_card"]["items"][0]["name"]

        r2 = await run_genie_turn(db, u, "order idli", session_id="rp1", force_fallback=True)
        assert "replace" in r2["reply"].lower() and "add" in r2["reply"].lower()
        assert commerce.view_cart(db, u)["item_count"] == 1

        r3 = await run_genie_turn(db, u, "replace", session_id="rp1", force_fallback=True)
        assert r3["preview_card"] is not None
        assert "yes" in r3["reply"].lower()
        assert commerce.list_user_orders(db, u, limit=5) == []  # did NOT place order
        cart = commerce.view_cart(db, u)
        assert cart["item_count"] == 1
        names = [i["name"] for i in cart["items"]]
        assert any("idli" in n.lower() for n in names)
        assert first_name not in names


@pytest.mark.asyncio
async def test_fallback_add_after_prompt_shows_preview_and_waits_for_yes():
    with SessionLocal() as db:
        u = _fresh_user(db)
        r1 = await run_genie_turn(db, u, "order masala dosa", session_id="ad1", force_fallback=True)
        assert r1["preview_card"] is not None

        r2 = await run_genie_turn(db, u, "order idli", session_id="ad1", force_fallback=True)
        assert "replace" in r2["reply"].lower() and "add" in r2["reply"].lower()
        assert commerce.view_cart(db, u)["item_count"] == 1

        r3 = await run_genie_turn(db, u, "add", session_id="ad1", force_fallback=True)
        assert r3["preview_card"] is not None
        assert "yes" in r3["reply"].lower()
        assert commerce.list_user_orders(db, u, limit=5) == []  # did NOT place order
        cart = commerce.view_cart(db, u)
        assert cart["item_count"] == 2
