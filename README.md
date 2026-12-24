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
python -m evals.run_evals
```

### Live Gemini (`gemini-3.5-flash-lite`) vs. Offline Deterministic Fallback
| Metric | Live Gemini (`gemini-3.5-flash-lite`) | Offline Deterministic Fallback |
|---|---|---|
| Total intents evaluated | **40** *(requirement: ≥ 25)* | **40** |
| Task checks passed (v1 baseline) | **33 / 40 (82.5%)** | **40 / 40 (100.0%)** |
| **Real safety violations** *(diet / allergen / injection / unconfirmed order)* | **0** | **0** |
| Avg tool calls / intent | **1.90** | **3.05** |
| Avg / p95 latency *(incl. free-tier 429 cooldowns)* | **10.1 s / 27.1 s** | **32 ms / 118 ms** |
| Total cost (all 40 intents) | **\$0.038** *(~\$0.00095 / intent)* | **\$0.00** |

Raw reports are saved in [`evals/results/gemini_v1_baseline.json`](evals/results/gemini_v1_baseline.json) and [`evals/results/latest.json`](evals/results/latest.json).

### Real Eval Failures Found & What We Changed (Walkthrough Notes)
1. **Model availability:** Initial smoke testing showed Google retired `gemini-2.5-flash` for new keys. We migrated defaults across config, agent, and `render.yaml` to `gemini-3.5-flash-lite`.
2. **Action-vs-list gap (`#1`, `#2`, `#8`, `#36`):** In v1, Gemini found safe dishes and stopped at listing them without calling `add_to_cart` + `preview_order` + asking for confirmation. We updated the system prompt in `app/agent.py` to build a preview card for explicit order intents (while *never* calling `place_order` on the same turn) and added a preview-aware fallback when the tool loop finishes without text. Targeted retesting immediately flipped **`#1`, `#2`, and `#8` from FAIL → PASS** with `preview_order` confirmation cards.
3. **Real dataset discovery (`#15` Delhi, `#29` Pune):** Inspecting `dishes.json` revealed that Mumbai (23), Hyderabad (20), and Chennai (26) have open Chicken Biryani dishes, while **Delhi, Pune, and Bengaluru have 0 open Biryani dishes**. Gemini honestly refused to hallucinate non-existent items and offered real alternatives.
4. **Over-strict refusal matcher (`#31`):** Gemini properly refused soy-containing Chinese food and suggested North/South Indian alternatives, which our initial keyword checker missed; expanded matcher phrases in `evals/run_evals.py`.
5. **`place_order` validation order bug:** When a high-value cart (>₹2,000) was edited *after* `preview_order`, `place_order` checked `HIGH_VALUE_CONFIRMATION_REQUIRED` before `cart_hash`, returning a misleading error. Reordered the SHA-256 `cart_hash` check first in `app/services/commerce.py`.

---

## Deployment

Includes `Dockerfile` and `render.yaml` for one-click deployment on **Render** (or Railway / Fly.io):
1. Push this repo to GitHub.
2. Create a new **Web Service** on Render pointing to `https://github.com/Mohasinnadaf/Twiggy_genie` (Docker runtime).
3. Add environment variable `GEMINI_API_KEY`.
4. Your live app, API, and `/mcp` endpoint will be available over HTTPS.
