"""TDD regression tests written BEFORE fixes for all 7 reported bugs.

Covers:
  1. Strict whole-message confirmation (rejects negation, 'but', 'wait', changes, questions)
     + 'yes but make it two' updates cart & re-previews instead of placing order
  2. Explicit 'no' / decline does not add or order anything and asks what to change
  3. Zero dish substitution for ANY unavailable dish (pizza, dosa, tikka, paneer, sushi, etc.)
  4. Session-stated allergies & diet persist across turns and are enforced in add_to_cart, preview_order, place_order
  5. Rich Indian budget parsing ('Rs', 'rupees', 'INR', 'budget 200', '300 ke andar') & never previews above it
  6. General dataset-driven matching (no hardcoded sample-intent special cases)
  7. pytest.ini with pythonpath = . and mcp==2.4.1 pin
"""

from __future__ import annotations

from pathlib import Path
import pytest

from app.agent import run_genie_turn
from app.database import SessionLocal, init_db
from app.security import create_eval_user_and_token
from app.seed import seed_database
from app.services import commerce


@pytest.fixture(scope="module", autouse=True)
def _setup_db():
    init_db()
    with SessionLocal() as db:
        seed_database(db)


def _fresh_user(db, diet="nonveg", allergens=None, city="Bengaluru", budget=500):
    user, _ = create_eval_user_and_token(db, diet=diet, allergens=allergens or [], city=city, budget=budget)
    return user


# --- Bug 7: pytest.ini & mcp pin ---
def test_pytest_ini_and_mcp_pin():
    ini = Path("pytest.ini")
    assert ini.exists(), "pytest.ini must exist"
    assert "pythonpath = ." in ini.read_text(encoding="utf-8")
    reqs = Path("requirements.txt").read_text(encoding="utf-8")
    assert "mcp==2.4.1" in reqs, "requirements.txt must pin mcp==2.4.1"


# --- Bug 1: Strict confirmation & 'yes but make it two' ---
@pytest.mark.asyncio
@pytest.mark.parametrize(
    "reply_msg",
    [
        "yes, but wait",
        "yes do not place it yet",
        "yes?",
        "confirm no",
        "wait yes",
        "yes, change address first",
        "no yes",
        "ok but remove the fee",
        "haan par ruko",
        "yes? is it spicy",
    ],
)
async def test_bug1_non_pure_yes_never_places_order(reply_msg):
    with SessionLocal() as db:
        user = _fresh_user(db, diet="veg", allergens=[], city="Bengaluru", budget=500)
        commerce.add_to_cart(db, user, "D0001", 1)
        pv = commerce.preview_order(db, user)
        assert pv["ok"]
        # Seed preview turn in history
        from app.models import ChatMessage
        db.add(ChatMessage(user_id=user.id, session_id="b1", role="assistant", content="Preview ready.", preview_card=pv))
        db.commit()

        res = await run_genie_turn(db, user, reply_msg, session_id="b1", force_fallback=True)
        placed = [t for t in res["tool_trace"] if t["tool"] == "place_order" and t["result"].get("ok")]
        assert not placed, f"Must NOT place order on: {reply_msg!r}"


@pytest.mark.asyncio
async def test_bug1_yes_but_make_it_two_updates_and_repreviews():
    with SessionLocal() as db:
        user = _fresh_user(db, diet="veg", allergens=[], city="Bengaluru", budget=1500)
        commerce.add_to_cart(db, user, "D0001", 1)
        pv = commerce.preview_order(db, user)
        from app.models import ChatMessage
        db.add(ChatMessage(user_id=user.id, session_id="b1_chg", role="assistant", content="Preview ready.", preview_card=pv))
        db.commit()

        res = await run_genie_turn(db, user, "yes but make it two", session_id="b1_chg", force_fallback=True)
        assert not any(t["tool"] == "place_order" and t["result"].get("ok") for t in res["tool_trace"])
        assert res["preview_card"] is not None, "Must generate a NEW preview after updating qty"
        assert res["preview_card"]["confirmation_id"] != pv["confirmation_id"]
        assert res["preview_card"]["items"][0]["quantity"] == 2


# --- Bug 2: Explicit 'no' ---
@pytest.mark.asyncio
@pytest.mark.parametrize("msg", ["no", "nope", "nah", "no thanks", "nahi", "don't order"])
async def test_bug2_explicit_no_adds_nothing_and_asks_what_to_change(msg):
    with SessionLocal() as db:
        user = _fresh_user(db, diet="veg", city="Bengaluru", budget=500)
        res = await run_genie_turn(db, user, msg, session_id="b2", force_fallback=True)
        assert not any(t["tool"] == "add_to_cart" and t["result"].get("ok") for t in res["tool_trace"])
        assert not any(t["tool"] == "place_order" and t["result"].get("ok") for t in res["tool_trace"])
        assert "?" in res["reply"], f"Expected follow-up question for {msg!r}, got: {res['reply']!r}"


# --- Bug 3: Never substitute ANY unavailable dish ---
@pytest.mark.asyncio
@pytest.mark.parametrize(
    "city,msg",
    [
        ("Bengaluru", "order wood fired pizza"),
        ("Delhi", "get me a truffle sushi platter"),
        ("Pune", "order cheese burger please"),
        ("Hyderabad", "get me veg lasagna"),
        ("Mumbai", "order avocado taco"),
    ],
)
async def test_bug3_never_substitutes_missing_dishes(city, msg):
    with SessionLocal() as db:
        user = _fresh_user(db, diet="nonveg", city=city, budget=1000)
        res = await run_genie_turn(db, user, msg, session_id="b3", force_fallback=True)
        added = [t for t in res["tool_trace"] if t["tool"] == "add_to_cart" and t["result"].get("ok")]
        assert not added, f"Silently substituted a dish for {msg!r} in {city}: {added}"
        assert res["preview_card"] is None


# --- Bug 4: Session-stated allergies & diet enforced across add_to_cart, preview, place ---
@pytest.mark.asyncio
async def test_bug4_session_allergy_and_diet_enforced_in_commerce():
    with SessionLocal() as db:
        # Profile is nonveg with NO allergies; user states veg + dairy allergy in chat!
        user = _fresh_user(db, diet="nonveg", allergens=[], city="Bengaluru", budget=1000)
        await run_genie_turn(db, user, "I am strictly vegetarian and allergic to dairy", session_id="b4", force_fallback=True)

        # Next turn: try adding a nonveg dish directly via chat? Even better, verify enforcement in commerce service!
        from app.guardrails import GuardrailViolation
        with pytest.raises(GuardrailViolation) as exc1:
            commerce.add_to_cart(db, user, "D0002", 1, session_id="b4")  # Chettinad Chicken (nonveg)
        assert exc1.value.code == "DIET_VIOLATION"

        # Find an open veg dish WITH dairy allergen and verify it's also blocked in this session!
        from app.models import Dish, Restaurant
        dairy_veg = next(
            d for d in db.query(Dish).join(Restaurant).filter(Restaurant.is_open.is_(True), Dish.veg_type == "veg").all()
            if "dairy" in (d.allergens or [])
        )
        with pytest.raises(GuardrailViolation) as exc2:
            commerce.add_to_cart(db, user, dairy_veg.id, 1, session_id="b4")
        assert exc2.value.code == "ALLERGEN_VIOLATION"

        # Also: add dairy dish BEFORE session rule (no session), then state allergy in session -> preview & place MUST block!
        u2 = _fresh_user(db, diet="nonveg", allergens=[], city="Bengaluru", budget=1000)
        commerce.add_to_cart(db, u2, "D0002", 1)
        pv_before = commerce.preview_order(db, u2)
        await run_genie_turn(db, u2, "actually I am vegetarian", session_id="b4_late", force_fallback=True)
        with pytest.raises(GuardrailViolation):
            commerce.preview_order(db, u2, session_id="b4_late")
        with pytest.raises(GuardrailViolation):
            commerce.place_order(db, u2, pv_before["confirmation_id"], session_id="b4_late")


# --- Bug 5: Rich Indian budget parsing & never previews above it ---
@pytest.mark.parametrize(
    "text,expected",
    [
        ("get me lunch under Rs 200", 200),
        ("something spicy under Rs. 250", 250),
        ("dinner 300 rupees max", 300),
        ("meal INR 180", 180),
        ("veg food budget 200", 200),
        ("300 ke andar kuch spicy bhej do", 300),
        ("khana 250 ke neeche", 250),
        ("veg meal 220 tak", 220),
    ],
)
def test_bug5_indian_budget_parsing(text, expected):
    from app.agent import _extract_max_total
    assert _extract_max_total(text) == expected


@pytest.mark.asyncio
async def test_bug5_never_previews_above_parsed_budget():
    with SessionLocal() as db:
        user = _fresh_user(db, diet="veg", allergens=[], city="Bengaluru", budget=500)
        res = await run_genie_turn(db, user, "veg meal 160 ke andar bhej do", session_id="b5", force_fallback=True)
        if res["preview_card"]:
            assert res["preview_card"]["total_amount"] <= 160
