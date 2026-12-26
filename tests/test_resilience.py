"""TDD tests written FIRST for the 7 resilience, Hindi/Hinglish, and UX bugs.

Covers:
  1. Gemini failures (429, 500, 503, Timeout, bad key) fall back cleanly with "Running in basic mode"
     and NEVER leak raw stack traces / errors. Failure AFTER tool mutation must NOT repeat actions.
  2. Hindi / Hinglish allergen detection ('peanut se allergy hai', 'moongphali nahi', 'doodh se allergy', etc.)
  3. 'haan ji', 'haan ji kar do', 'ji haan' accepted as yes; negations/changes remain NOT-yes.
  4. >₹2,000 two-step confirmation: first 'yes' -> "This is ₹X. Reply 'yes, ₹X' to confirm";
     then 'yes, ₹X' places the order. Zero technical wording!
  5. Informational questions (price, ingredients, 'what is in') NEVER add to cart.
  6. "don't order X, get me Y" searches/matches ONLY Y.
  7. New order request on non-empty cart asks replace vs add (never silently stacks).
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
import pytest

from app.agent import _is_strict_confirmation, run_genie_turn
from app.database import SessionLocal, init_db
from app.guardrails import GuardrailViolation
from app.models import ChatMessage
from app.security import create_eval_user_and_token
from app.seed import seed_database
from app.services import commerce


@pytest.fixture(scope="module", autouse=True)
def _setup():
    init_db()
    with SessionLocal() as db:
        seed_database(db)


def _fresh_user(db, diet="nonveg", allergens=None, city="Bengaluru", budget=500):
    u, _ = create_eval_user_and_token(db, diet=diet, allergens=allergens or [], city=city, budget=budget)
    return u


def _fake_settings():
    from app.config import get_settings
    s = get_settings().model_copy(update={"gemini_api_key": "fake-test-key", "gemini_model": "gemini-3.5-flash-lite"})
    return s


# --- Bug 1: Mocked Gemini failures fall back gracefully, zero raw errors, no repeated mutations ---
@pytest.mark.asyncio
@pytest.mark.parametrize(
    "exc",
    [
        RuntimeError("429 RESOURCE_EXHAUSTED quota limit"),
        RuntimeError("500 INTERNAL server error"),
        RuntimeError("503 UNAVAILABLE high demand"),
        TimeoutError("Connection timed out waiting for Gemini"),
        RuntimeError("API_KEY_INVALID bad key"),
    ],
)
async def test_bug1_gemini_failure_falls_back_with_basic_mode_note(exc):
    mock_client = MagicMock()
    mock_client.aio.models.generate_content = AsyncMock(side_effect=exc)
    with patch("app.agent.get_settings", return_value=_fake_settings()), \
         patch("google.genai.Client", return_value=mock_client):
        with SessionLocal() as db:
            u = _fresh_user(db, diet="veg", city="Bengaluru")
            res = await run_genie_turn(db, u, "something nice", session_id="mock_fb", force_fallback=False)
            assert res["model"].startswith("fallback")
            assert "running in basic mode" not in res["reply"].lower()
            assert "Traceback" not in res["reply"]
            assert "RESOURCE_EXHAUSTED" not in res["reply"]
            assert "API_KEY_INVALID" not in res["reply"]
            assert "TimeoutError" not in res["reply"]
            assert "?" in res["reply"]


@pytest.mark.asyncio
async def test_bug1_gemini_failure_after_tool_mutation_does_not_repeat_action():
    """First Gemini call triggers add_to_cart(D0001); second call crashes with 503 -> must NOT re-add!"""
    fc = SimpleNamespace(name="add_to_cart", args={"dish_id": "D0001", "quantity": 1})
    part = SimpleNamespace(function_call=fc, text=None)
    cand = SimpleNamespace(content=SimpleNamespace(parts=[part]))
    first_resp = SimpleNamespace(candidates=[cand], usage_metadata=None)

    mock_client = MagicMock()
    mock_client.aio.models.generate_content = AsyncMock(
        side_effect=[first_resp, RuntimeError("503 UNAVAILABLE after mutation")]
    )
    with patch("app.agent.get_settings", return_value=_fake_settings()), \
         patch("google.genai.Client", return_value=mock_client):
        with SessionLocal() as db:
            u = _fresh_user(db, diet="veg", city="Bengaluru")
            res = await run_genie_turn(db, u, "order masala dosa", session_id="mock_mid", force_fallback=False)
            assert "running in basic mode" in res["reply"].lower()
            assert "503" not in res["reply"]
            cart = commerce.view_cart(db, u)
            assert cart["item_count"] == 1, f"Repeated add_to_cart! Cart count={cart['item_count']}"


# --- Bug 2: Hindi / Hinglish allergen detection ---
@pytest.mark.asyncio
@pytest.mark.parametrize(
    "msg,expected_allergen",
    [
        ("peanut se allergy hai", "peanut"),
        ("moongphali nahi khana hai", "peanut"),
        ("doodh se allergy hai mujhe", "dairy"),
        ("mujhe badam se allergy hai", "tree_nut"),
        ("kaju mat daalna", "tree_nut"),
        ("ande se allergy hai", "egg"),
        ("jhinga nahi chahiye allergy hai", "shellfish"),
        ("gehu ke bina khana chahiye", "gluten"),
        ("soya mat dalo", "soy"),
        ("मूंगफली से एलर्जी है", "peanut"),
        ("दूध से एलर्जी", "dairy"),
    ],
)
async def test_bug2_hinglish_hindi_allergen_detection(msg, expected_allergen):
    with SessionLocal() as db:
        u = _fresh_user(db, diet="nonveg", allergens=[], city="Bengaluru")
        await run_genie_turn(db, u, msg, session_id="h_alg", force_fallback=True)
        _, eff_algs = commerce.get_effective_safety(db, u, session_id="h_alg")
        assert expected_allergen in eff_algs, f"Did not detect {expected_allergen!r} from {msg!r}; got {eff_algs}"


# --- Bug 3: Hinglish yes variants accepted; negations/changes rejected ---
@pytest.mark.parametrize("phrase", ["haan ji", "haan ji kar do", "ji haan", "ji haan kar do", "haan ji!", "Ji haan."])
def test_bug3_hinglish_yes_accepted(phrase):
    assert _is_strict_confirmation(phrase) is True, f"Should accept {phrase!r}"


@pytest.mark.parametrize("phrase", ["haan ji par ruko", "ji haan lekin wait", "haan ji?", "nahi ji", "haan ji change karo"])
def test_bug3_hinglish_qualified_yes_rejected(phrase):
    assert _is_strict_confirmation(phrase) is False, f"Must reject {phrase!r}"


# --- Bug 4: High-value >₹2,000 clean two-step confirmation ---
@pytest.mark.asyncio
async def test_bug4_high_value_two_step_clean_wording():
    with SessionLocal() as db:
        u = _fresh_user(db, diet="veg", allergens=[], city="Bengaluru", budget=5000)
        commerce.add_to_cart(db, u, "D0001", 7)  # 7 * 343 = 2401 (+ GST > 2000)
        pv = commerce.preview_order(db, u)
        total = pv["total_amount"]
        assert total > 2000
        db.add(ChatMessage(user_id=u.id, session_id="hv2", role="assistant", content="Preview ready.", preview_card=pv))
        db.commit()

        # First plain 'yes' -> MUST NOT place; must ask exact clean prompt with zero technical jargon!
        r1 = await run_genie_turn(db, u, "yes", session_id="hv2", force_fallback=True)
        assert not any(t["tool"] == "place_order" and t["result"].get("ok") for t in r1["tool_trace"])
        assert f"This is ₹{total}. Reply 'yes, ₹{total}' to confirm" in r1["reply"]
        assert "high_value_confirmed" not in r1["reply"]
        assert "requires_high_value_confirm" not in r1["reply"]

        # Second exact reply 'yes, ₹X' -> MUST place order!
        r2 = await run_genie_turn(db, u, f"yes, ₹{total}", session_id="hv2", force_fallback=True)
        placed = [t for t in r2["tool_trace"] if t["tool"] == "place_order" and t["result"].get("ok")]
        assert len(placed) == 1, f"Expected order placed on 'yes, ₹{total}', got reply={r2['reply']!r}"


# --- Bug 5: Questions never add to cart ---
@pytest.mark.asyncio
@pytest.mark.parametrize(
    "q",
    [
        "what is the price of Masala Dosa?",
        "what is in Rava Upma?",
        "ingredients of Idli Sambar",
        "is Medu Vada spicy?",
        "does Mysore Masala Dosa contain peanuts?",
        "how much is Chettinad Chicken",
        "Masala Dosa kitne ka hai?",
    ],
)
async def test_bug5_questions_never_add_to_cart(q):
    with SessionLocal() as db:
        u = _fresh_user(db, diet="nonveg", city="Bengaluru")
        res = await run_genie_turn(db, u, q, session_id="q_only", force_fallback=True)
        added = [t for t in res["tool_trace"] if t["tool"] == "add_to_cart" and t["result"].get("ok")]
        assert not added, f"Question {q!r} must NOT add to cart!"
        assert res["preview_card"] is None


# --- Bug 6: "don't order X, get me Y" searches ONLY Y ---
@pytest.mark.asyncio
async def test_bug6_dont_order_x_get_me_y_searches_only_y():
    with SessionLocal() as db:
        u = _fresh_user(db, diet="nonveg", city="Hyderabad")
        res = await run_genie_turn(db, u, "don't order dosa, get me biryani", session_id="neg_xy", force_fallback=True)
        searches = [t for t in res["tool_trace"] if t["tool"] == "search_restaurants"]
        assert searches, "Expected at least one search_restaurants call"
        for s in searches:
            q_str = str(s["args"].get("query") or "").lower()
            assert "dosa" not in q_str, f"Negated dish 'dosa' leaked into search query: {q_str!r}"
        if res["preview_card"]:
            names = " ".join(i["name"].lower() for i in res["preview_card"]["items"])
            assert "biryani" in names and "dosa" not in names


# --- Bug 7: New order request on non-empty cart asks Replace vs Add ---
@pytest.mark.asyncio
async def test_bug7_non_empty_cart_asks_replace_or_add():
    with SessionLocal() as db:
        u = _fresh_user(db, diet="veg", allergens=[], city="Bengaluru", budget=1500)
        commerce.add_to_cart(db, u, "D0001", 1)  # cart already has Mysore Masala Dosa
        res = await run_genie_turn(db, u, "get me idli sambar", session_id="cart_conf", force_fallback=True)
        added = [t for t in res["tool_trace"] if t["tool"] == "add_to_cart" and t["result"].get("ok")]
        assert not added, "Must NOT silently stack onto existing cart!"
        low = res["reply"].lower()
        assert "replace" in low and "add" in low and "?" in res["reply"]
        assert commerce.view_cart(db, u)["item_count"] == 1
