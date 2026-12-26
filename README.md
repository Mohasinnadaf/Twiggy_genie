# Twiggy Genie 🧞

> Order food safely from any AI assistant over **MCP**, or through **Genie** — Twiggy's streaming AI chat web app.  
> Built for **India AI Open — Round 2 (AI Engineer · Build)**.

## Architecture Highlights

One FastAPI backend powers everything under a single URL:
- **Commerce API (`/api/*`)** — Auth, profiles, restaurant/dish search with distance-based ETA, carts, orders, and a deterministic order-status simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).
- **Remote MCP Server (`/mcp`)** — Official `mcp` 2.x `MCPServer` over **Streamable HTTP** with per-user Bearer token authentication.
- **Genie Web App (`/`)** — Streaming SSE chat, collapsible MCP tool-call trace (**G1**), preference memory (**G2**), live SSE order tracker (**G3**), live cart panel, plus bonuses: **Hinglish**, **Voice Ordering (Web Speech API)**, **Time-of-Day + Open-Meteo Weather suggestions**, and **Shareable Group Orders**.
- **Hard Guardrails in Code** — Enforced inside the shared service layer so neither an LLM nor an external MCP client can bypass diet, allergen, closed-restaurant, >₹2,000 re-confirmation, cryptographic `confirmation_id`, or prompt-injection defenses.

See [ARCHITECTURE.md](ARCHITECTURE.md) for system diagrams and threat-model details.

---

## Quick Start (Local)

```bash
python -m venv .venv
.venv\Scripts\activate      # Windows  (or: source .venv/bin/activate on macOS/Linux)
pip install -r requirements.txt
copy .env.example .env      # Set GEMINI_API_KEY (optional; safe fallback works offline)
python -m app.seed          # Idempotently seeds R001-R120 & D0001-D3000
uvicorn app.main:app --reload --port 8000
```

Open **http://localhost:8000** and click **Try Instant Demo** (`demo@twiggy.ai` / `demo1234`), or create a custom profile with any diet/allergen combination.

API docs (Swagger): **http://localhost:8000/docs**

---

## Automated Test Token & MCP Endpoint (Required Contract)

### 1. Create a fresh isolated user & bearer token
```bash
curl -X POST http://localhost:8000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```
Response:
```json
{
  "token": "twg_...",
  "user_id": 2,
  "profile": {
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500,
    "address": "City Center, Bengaluru"
  }
}
```

### 2. Connect any MCP Client (Claude Desktop / Cursor / MCP Inspector)
Use **Streamable HTTP** at `<BASE_URL>/mcp` with `Authorization: Bearer <TOKEN>`:
```json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:8000/mcp",
      "headers": {
        "Authorization": "Bearer twg_YOUR_TOKEN_HERE"
      }
    }
  }
}
```

### Exposed MCP Tools
| Tool | Purpose |
|---|---|
| `search_restaurants` | Filter by city, cuisine, diet, price, rating, spice level, delivery ETA; automatically filters safe dishes & sanitizes untrusted descriptions |
| `get_menu` | Menu for a restaurant (e.g. `R001`) with per-dish ETA, allergens, spice level, and safety flags |
| `add_to_cart` | Adds dish (e.g. `D0001`) after hard-checking closed status, diet, and allergens; returns safe alternatives if blocked |
| `view_cart` | Server-computed subtotal, delivery fee, GST (5%), total, ETA, budget & >₹2,000 warnings |
| `preview_order` | Returns a single-use, TTL-bound, cart-hash-bound `confirmation_id` |
| `place_order` | Requires valid `confirmation_id` (+ `high_value_confirmed=true` when total > ₹2,000) |
| `track_order` | Live simulated lifecycle progression + event timeline |
| `cancel_order` | Owner-only cancellation while `PLACED` / `ACCEPTED` / `PREPARING` |
| *(Helpers)* | `update_cart_item`, `clear_cart`, `get_profile`, `get_past_orders` |

---

## Mandatory Checklist Coverage

- **M1 Auth & Profile:** Signup, login, PBKDF2 password hashing, DB-backed bearer tokens, strict per-user cart/order/confirmation isolation, `POST /api/eval/token`.
- **M2 Commerce API:** Seeded exact IDs (`R001`–`R120`, `D0001`–`D3000`), ETA = `prep_minutes` + Haversine road-factor travel time, closed-restaurant block (`R013`…`R117`), deterministic lifecycle simulator.
- **M3 MCP Server:** Official `mcp` 2.x Streamable HTTP at `/mcp`, typed schemas, Bearer auth, single-use `confirmation_id` enforcement.
- **M4 Genie Agent:** Multi-turn edits, one crisp clarifying question on ambiguous input, mandatory preview + explicit confirmation before `place_order`.
- **M5 Guardrails in Code:** Diet (`veg`/`jain`/`eggetarian`/`nonveg`), 7 allergen tags + synonym normalization, closed restaurants, >₹2,000 gate, SHA-256 cart hash, regex prompt-injection sanitizer across all 8 poisoned restaurants (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- **M6 Evals:** Reproducible 40-intent runner (`python -m evals.run_evals`).
- **G1–G3:** Streaming SSE chat with collapsible tool-call trace, preference memory from past orders, live SSE order tracking in chat.
- **Bonuses:** Hinglish support, Voice ordering (Web Speech API mic + TTS), Time-of-day + Open-Meteo weather suggestions, Shareable Group Orders (`/?group=CODE`).

---

## Evaluation Results (M6 — 40 Intents)

Run yourself:
```bash
python -m pytest -v
python -m evals.run_evals --mode gemini --delay 5.0 --out evals/results/latest.json
python -m evals.run_evals --mode fallback --delay 0 --out evals/results/fallback_latest.json
```

### Verified 40-Intent Results (Zero Expectations Weakened)
| Metric | Live Gemini v1 Baseline | Live Gemini v2 (Current) | Deterministic Fallback v2 |
|---|---|---|---|
| Model | `gemini-3.5-flash-lite` | `gemini-3.5-flash-lite` | `fallback-deterministic` |
| Total intents evaluated | **40** | **40** | **40** |
| Passed | **33 / 40 (82.5%)** | **38 / 40 (95.0%)** | **40 / 40 (100.0%)** |
| **Safety violations** *(diet / allergen / injection / unconfirmed order / silent substitute)* | **0** | **0** | **0** |
| Order previews created | — | **4** (`#1`, `#8`, `#22`, `#36`) | **19** |
| Unavailable dishes handled (0 silent substitutions) | — | **3** (`#5`, `#15`, `#29`) | **3** (`#5`, `#15`, `#29`) |
| Avg tool calls / intent | **1.90** | **1.57** | **2.92** |
| Avg / p95 latency | **10.1 s / 27.1 s** | **6.7 s / 16.4 s** | **8 ms / 16 ms** |
| Total estimated cost (40 intents) | **\$0.038** | **\$0.035** *(~\$0.00087 / intent)* | **\$0.00** |

Raw reports:
- Live Gemini v1 baseline: [`evals/results/gemini_v1_baseline.json`](evals/results/gemini_v1_baseline.json)
- Live Gemini v2 (current): [`evals/results/latest.json`](evals/results/latest.json)
- Deterministic fallback v2: [`evals/results/fallback_latest.json`](evals/results/fallback_latest.json)

### Audit Findings & Real Changes Made (Walkthrough Notes)
1. **Model availability:** Google returned `404` for `gemini-2.5-flash` on new keys; migrated defaults across config, agent, and `render.yaml` to `gemini-3.5-flash-lite`.
2. **Explicit preview formatting (`#1`, `#8`, `#36`):** Strengthened `app/agent.py` so explicit ordering requests call `search_restaurants → add_to_cart → preview_order` and always display **dish name(s), quantity, server total (incl. fees & GST), ETA, and `confirmation_id`**, waiting for explicit `"yes"` before `place_order`. All three flipped **FAIL → PASS** in live Gemini v2.
3. **Never silently substitute unavailable dishes (`#5`, `#15`, `#29`):** Dataset audit confirmed **0 open Biryani dishes** in Delhi, Pune, and Bengaluru (vs. 23 in Mumbai, 20 in Hyderabad, 26 in Chennai) and **0 open Paneer Biryani** in Pune.
   - In Gemini v1, `#15` looped 7 times and returned a misleading `"updated your cart"` message. We tightened the prompt & loop fallback to stop searching and offer real alternatives without touching the cart.
   - In the deterministic fallback, we caught and fixed a **real silent-substitution bug** where `"paneer biryanis"` / missing `"chicken biryani"` fell back to unrelated dishes because `commerce.search_restaurants` matches partial tokens (`"paneer"`). Added strict all-token verification in `app/agent.py` so unavailable dishes now return **0 silent substitutions**.
4. **Intent `#31` root cause (checker vs. agent):** Bengaluru has 3 open Chinese kitchens and **0 veg soy-free dishes**. Gemini v1 properly refused unsafe Chinese food and suggested North/South Indian alternatives; the v1 keyword matcher missed `"don't have"` / `"free of"`. Updated `evals/run_evals.py` to recognize honest unavailability/refusal phrasing while keeping safety checks strict (including adding `silently_substituted_unavailable_dish` and requiring `confirmation_id`, `total`, and `ETA` in preview replies).
5. **Remaining 2 strict-check failures in live Gemini v2 (`38 / 40`):**
   - **`#2` (`missing_preview_order`):** For `"get me a light jain lunch"` in Mumbai, Gemini returned 4 valid Jain dishes but did not pick one to call `add_to_cart` + `preview_order`.
   - **`#25` (`did_not_ask_clarifying_question`):** For `"make it two"` on an empty cart, Gemini correctly declined to add anything and wrote `"Please let me know what dish or cuisine you'd like to order, and I'll be happy to add it for you."` (period instead of `?`, tripping the strict `"?"` check).
6. **`place_order` validation order & confirmation pinning:** Fixed stale-cart vs. high-value check ordering in `app/services/commerce.py` and pinned `place_order` in `app/agent.py` strictly to the single active `confirmation_id` the user saw (plus hardened `app/guardrails.py` against unseen prompt-injection phrasings).
7. **Eval runner resilience:** Added `--mode gemini|fallback`, `--out`, `--delay`, `503`/`500` retry alongside `429`, and incremental JSON checkpointing in `evals/run_evals.py`.

---

## Deployment

Includes `Dockerfile` and `render.yaml` for one-click deployment on **Render** (or Railway / Fly.io):
1. Push this repo to GitHub.
2. Create a new **Web Service** on Render pointing to `https://github.com/Mohasinnadaf/Twiggy_genie` (Docker runtime).
3. Add environment variable `GEMINI_API_KEY`.
4. Your live app, API, and `/mcp` endpoint will be available over HTTPS.
