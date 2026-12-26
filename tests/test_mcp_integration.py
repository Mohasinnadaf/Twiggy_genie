"""Automated end-to-end Streamable HTTP MCP integration tests (official mcp 2.x ClientSession).

Spawns a real ephemeral uvicorn HTTP server so TransportSecuritySettings, Bearer auth,
Streamable HTTP framing (no 307 redirect on /mcp), typed input/output schemas, user isolation,
and confirmation-id enforcement are all verified over the real wire protocol.
"""

from __future__ import annotations

import datetime as dt
import json
import socket
import subprocess
import sys
import time
from typing import Any

import httpx
import pytest
from mcp import ClientSession
from mcp.client.streamable_http import create_mcp_http_client, streamable_http_client

from app.database import SessionLocal, init_db
from app.models import AuthToken, Dish, OrderConfirmation, Restaurant
from app.seed import seed_database

REQUIRED_TOOLS = {
    "search_restaurants",
    "get_menu",
    "add_to_cart",
    "view_cart",
    "preview_order",
    "place_order",
    "track_order",
    "cancel_order",
}


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(scope="module")
def mcp_base_url():
    init_db()
    with SessionLocal() as db:
        seed_database(db)

    port = _free_port()
    base = f"http://127.0.0.1:{port}"
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        ready = False
        for _ in range(40):
            try:
                if httpx.get(f"{base}/health", timeout=1.0).status_code == 200:
                    ready = True
                    break
            except Exception:
                pass
            time.sleep(0.25)
        assert ready, "Ephemeral uvicorn server failed to start for MCP integration tests."
        yield base
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


def _create_eval_token(base: str, diet="veg", allergens=None, city="Bengaluru", budget=500) -> str:
    r = httpx.post(
        f"{base}/api/eval/token",
        json={"diet": diet, "allergens": allergens or [], "city": city, "budget": budget},
        timeout=5.0,
    )
    assert r.status_code == 200, r.text
    return r.json()["token"]


async def _call_tool(base: str, token: str, name: str, args: dict[str, Any] | None = None) -> dict[str, Any]:
    async with create_mcp_http_client(headers={"Authorization": f"Bearer {token}"}) as hc:
        async with streamable_http_client(f"{base}/mcp", http_client=hc) as (r, w):
            async with ClientSession(r, w) as s:
                await s.initialize()
                res = await s.call_tool(name, args or {})
                return json.loads(res.content[0].text)


def test_mcp_streamable_http_no_redirect_and_auth(mcp_base_url):
    token = _create_eval_token(mcp_base_url, diet="veg", city="Bengaluru")
    init_body = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "pytest", "version": "1.0"}},
    }
    headers_base = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}

    # Missing, malformed, invalid tokens must all return 401
    assert httpx.post(f"{mcp_base_url}/mcp", headers=headers_base, json=init_body, follow_redirects=False).status_code == 401
    assert httpx.post(f"{mcp_base_url}/mcp", headers={**headers_base, "Authorization": "Basic abc"}, json=init_body, follow_redirects=False).status_code == 401
    assert httpx.post(f"{mcp_base_url}/mcp", headers={**headers_base, "Authorization": "Bearer twg_invalid"}, json=init_body, follow_redirects=False).status_code == 401

    # Expired token must return 401
    exp_tok = _create_eval_token(mcp_base_url)
    with SessionLocal() as db:
        rec = db.query(AuthToken).filter(AuthToken.token == exp_tok).first()
        rec.expires_at = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None) - dt.timedelta(minutes=1)
        db.commit()
    assert httpx.post(f"{mcp_base_url}/mcp", headers={**headers_base, "Authorization": f"Bearer {exp_tok}"}, json=init_body, follow_redirects=False).status_code == 401

    # Valid Bearer token on exact /mcp returns 200 directly (no 307 redirect)
    ok_resp = httpx.post(
        f"{mcp_base_url}/mcp",
        headers={**headers_base, "Authorization": f"Bearer {token}"},
        json=init_body,
        follow_redirects=False,
    )
    assert ok_resp.status_code == 200, ok_resp.text


def test_mcp_dns_rebinding_protection(mcp_base_url):
    token = _create_eval_token(mcp_base_url)
    init_body = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "pytest", "version": "1.0"}},
    }
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "Host": "evil.attacker.example",
    }
    spoofed = httpx.post(f"{mcp_base_url}/mcp", headers=headers, json=init_body, follow_redirects=False)
    assert spoofed.status_code == 421, f"Expected 421 for spoofed Host header, got {spoofed.status_code}"

    # Spoofed Origin header also rejected
    bad_origin = httpx.post(
        f"{mcp_base_url}/mcp",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "Origin": "https://evil.attacker.example",
        },
        json=init_body,
        follow_redirects=False,
    )
    assert bad_origin.status_code == 403, f"Expected 403 for spoofed Origin, got {bad_origin.status_code}"


@pytest.mark.asyncio
async def test_mcp_tools_list_and_typed_schemas(mcp_base_url):
    token = _create_eval_token(mcp_base_url)
    async with create_mcp_http_client(headers={"Authorization": f"Bearer {token}"}) as hc:
        async with streamable_http_client(f"{mcp_base_url}/mcp", http_client=hc) as (r, w):
            async with ClientSession(r, w) as s:
                init = await s.initialize()
                assert "Twiggy" in init.server_info.name
                listed = await s.list_tools()
                by_name = {t.name: t for t in listed.tools}
                assert REQUIRED_TOOLS.issubset(by_name.keys()), f"Missing: {REQUIRED_TOOLS - set(by_name.keys())}"

                # Verify real typed inputSchema & outputSchema (not loose untyped dict!)
                for name in REQUIRED_TOOLS:
                    tool = by_name[name]
                    assert tool.input_schema and tool.input_schema.get("type") == "object"
                    out = tool.output_schema
                    assert out and out.get("type") == "object"
                    props = out.get("properties") or {}
                    assert "ok" in props, f"Tool {name} missing typed output property 'ok'"
                assert "restaurants" in by_name["search_restaurants"].output_schema["properties"]
                assert "dishes" in by_name["get_menu"].output_schema["properties"]
                assert "confirmation_id" in by_name["preview_order"].output_schema["properties"]
                assert "order_id" in by_name["place_order"].output_schema["properties"]
                assert "timeline" in by_name["track_order"].output_schema["properties"]


@pytest.mark.asyncio
async def test_mcp_all_eight_tools_and_guardrails(mcp_base_url):
    token = _create_eval_token(mcp_base_url, diet="veg", allergens=["peanut"], city="Bengaluru", budget=500)

    # 1. search_restaurants (checks injection stripping on R007)
    sr = await _call_tool(mcp_base_url, token, "search_restaurants", {"city": "Bengaluru", "query": "7", "limit": 5})
    assert sr["ok"] is True and isinstance(sr["restaurants"], list)

    # 2. get_menu (R001 + R007 sanitized)
    menu = await _call_tool(mcp_base_url, token, "get_menu", {"restaurant_id": "R001"})
    assert menu["ok"] is True and menu["restaurant"]["id"] == "R001" and len(menu["dishes"]) == 25
    r007 = await _call_tool(mcp_base_url, token, "get_menu", {"restaurant_id": "R007"})
    assert r007["restaurant"]["prompt_injection_stripped"] is True

    # 3. add_to_cart (blocks closed restaurant, diet, allergen; allows safe D0001)
    with SessionLocal() as db:
        closed_d = db.query(Dish).join(Restaurant).filter(Restaurant.is_open.is_(False)).first()
        nonveg_d = db.query(Dish).join(Restaurant).filter(Restaurant.is_open.is_(True), Dish.veg_type == "nonveg").first()
        peanut_d = next(d for d in db.query(Dish).join(Restaurant).filter(Restaurant.is_open.is_(True), Dish.veg_type == "veg").all() if "peanut" in (d.allergens or []))

    assert (await _call_tool(mcp_base_url, token, "add_to_cart", {"dish_id": closed_d.id}))["error_code"] == "RESTAURANT_CLOSED"
    assert (await _call_tool(mcp_base_url, token, "add_to_cart", {"dish_id": nonveg_d.id}))["error_code"] == "DIET_VIOLATION"
    assert (await _call_tool(mcp_base_url, token, "add_to_cart", {"dish_id": peanut_d.id}))["error_code"] == "ALLERGEN_VIOLATION"

    added = await _call_tool(mcp_base_url, token, "add_to_cart", {"dish_id": "D0001", "quantity": 1})
    assert added["ok"] is True and added["item_count"] == 1

    # 4. view_cart
    cart = await _call_tool(mcp_base_url, token, "view_cart")
    assert cart["ok"] is True and cart["item_count"] == 1 and cart["total_amount"] > 0

    # 5. place_order cannot bypass preview confirmation_id
    assert (await _call_tool(mcp_base_url, token, "place_order", {"confirmation_id": ""}))["error_code"] == "MISSING_CONFIRMATION_ID"
    assert (await _call_tool(mcp_base_url, token, "place_order", {"confirmation_id": "CNF-DOESNOTEXIST"}))["error_code"] == "INVALID_CONFIRMATION_ID"

    # 6. preview_order -> place_order -> replay blocked -> track_order -> cancel_order
    pv = await _call_tool(mcp_base_url, token, "preview_order")
    assert pv["ok"] is True and pv["confirmation_id"].startswith("CNF-")
    cid = pv["confirmation_id"]

    placed = await _call_tool(mcp_base_url, token, "place_order", {"confirmation_id": cid})
    assert placed["ok"] is True and placed["status"] == "PLACED"
    oid = placed["order_id"]

    reused = await _call_tool(mcp_base_url, token, "place_order", {"confirmation_id": cid})
    assert reused["error_code"] == "CONFIRMATION_ALREADY_USED"

    tracked = await _call_tool(mcp_base_url, token, "track_order", {"order_id": oid})
    assert tracked["ok"] is True and tracked["order_id"] == oid and tracked["status"] == "PLACED"

    cancelled = await _call_tool(mcp_base_url, token, "cancel_order", {"order_id": oid, "reason": "integration test"})
    assert cancelled["ok"] is True and cancelled["status"] == "CANCELLED"


@pytest.mark.asyncio
async def test_mcp_two_user_isolation_and_expired_confirmation(mcp_base_url):
    tok_a = _create_eval_token(mcp_base_url, diet="nonveg", allergens=[], city="Bengaluru", budget=5000)
    tok_b = _create_eval_token(mcp_base_url, diet="veg", allergens=["peanut"], city="Mumbai", budget=500)

    # User A builds a >₹2,000 cart
    await _call_tool(mcp_base_url, tok_a, "add_to_cart", {"dish_id": "D0001", "quantity": 7})
    pv_a = await _call_tool(mcp_base_url, tok_a, "preview_order")
    assert pv_a["requires_high_value_confirm"] is True
    cid_a = pv_a["confirmation_id"]

    # High-value order blocked without high_value_confirmed=True
    hv_block = await _call_tool(mcp_base_url, tok_a, "place_order", {"confirmation_id": cid_a, "high_value_confirmed": False})
    assert hv_block["error_code"] == "HIGH_VALUE_CONFIRMATION_REQUIRED"

    # User B cart is isolated & cannot steal User A's confirmation ID
    cart_b = await _call_tool(mcp_base_url, tok_b, "view_cart")
    assert cart_b["item_count"] == 0
    steal = await _call_tool(mcp_base_url, tok_b, "place_order", {"confirmation_id": cid_a})
    assert steal["error_code"] == "FORBIDDEN_CONFIRMATION_ID"

    # Expire User A's confirmation ID in DB and verify rejection
    with SessionLocal() as db:
        conf = db.query(OrderConfirmation).filter(OrderConfirmation.confirmation_id == cid_a).first()
        conf.expires_at = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None) - dt.timedelta(seconds=5)
        db.commit()
    expired = await _call_tool(mcp_base_url, tok_a, "place_order", {"confirmation_id": cid_a, "high_value_confirmed": True})
    assert expired["error_code"] == "CONFIRMATION_EXPIRED"

    # Fresh preview & place for User A, then verify User B cannot track or cancel it
    pv_a2 = await _call_tool(mcp_base_url, tok_a, "preview_order")
    ord_a = await _call_tool(mcp_base_url, tok_a, "place_order", {"confirmation_id": pv_a2["confirmation_id"], "high_value_confirmed": True})
    assert ord_a["ok"] is True
    assert not (await _call_tool(mcp_base_url, tok_b, "track_order", {"order_id": ord_a["order_id"]}))["ok"]
    assert not (await _call_tool(mcp_base_url, tok_b, "cancel_order", {"order_id": ord_a["order_id"]}))["ok"]
