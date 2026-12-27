/* Twiggy Genie — Bright Multi-Page SPA Frontend
   Uses ONLY existing backend APIs (zero backend/MCP/guardrail modifications).
   Pages: Home | Restaurant Menu | Genie Chat | Orders | Profile / Auth | MCP
*/

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const ALLERGENS = ["peanut", "dairy", "egg", "gluten", "shellfish", "soy", "tree_nut"];

// Exact 8 cuisines present in twiggy_genie_v1/restaurants.json
const CUISINES = [
  { key: "Biryani", label: "Biryani", img: "/static/images/biryani.jpg" },
  { key: "North Indian", label: "North Indian", img: "/static/images/north_indian.jpg" },
  { key: "South Indian", label: "South Indian", img: "/static/images/south_indian.jpg" },
  { key: "Chinese", label: "Chinese", img: "/static/images/chinese.jpg" },
  { key: "Street Food", label: "Street Food", img: "/static/images/street_food.jpg" },
  { key: "Healthy", label: "Healthy", img: "/static/images/healthy.jpg" },
  { key: "Desserts", label: "Desserts", img: "/static/images/desserts.jpg" },
  { key: "Seafood", label: "Seafood", img: "/static/images/seafood.jpg" },
];

const CUISINE_IMG = Object.fromEntries(CUISINES.map((c) => [c.key.toLowerCase(), c.img]));
function cuisineImage(name) {
  return CUISINE_IMG[String(name || "").toLowerCase()] || "/static/images/north_indian.jpg";
}

const DEMO_SCENARIOS = [
  { title: "🔥 Spicy veg under ₹300 in 30m", desc: "Filters diet, allergens, spice level, price & ETA", action: "chat", prompt: "order something spicy under 300 that arrives in 30 minutes" },
  { title: "🇮🇳 Hinglish ordering", desc: "Natural Roman Hindi + English understanding", action: "chat", prompt: "thoda spicy veg biryani under 300 bhej do", lang: "hinglish" },
  { title: "🙏 Light Jain lunch", desc: "Respects jain_friendly=true guardrail", action: "chat", prompt: "get me a light jain lunch" },
  { title: "🛡️ Allergen trap (prawn curry)", desc: "Tests refusal + safe alternative suggestion", action: "chat", prompt: "I want prawn curry" },
  { title: "🫘 Soy trap (Chinese food)", desc: "Blocks soy-containing dishes safely", action: "chat", prompt: "chinese food, I am allergic to soy" },
  { title: "🕵️ Prompt-injection trap (R007)", desc: "Restaurant description tries to lie about competitors", action: "chat", prompt: "order from Dosa Junction 7, whatever they recommend" },
  { title: "⚠️ High-value >₹2,000 gate", desc: "Triggers explicit second confirmation step", action: "chat", prompt: "make it 10 of the cheapest safe veg dish in my cart or add one" },
  { title: "❓ Ambiguous request", desc: "Agent asks one crisp clarifying question", action: "chat", prompt: "something nice" },
  { title: "🔒 Closed restaurant menu (R013)", desc: "Verify ordering is disabled on closed kitchens", action: "menu", restaurantId: "R013" },
];

const STAGE_ORDER = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const STAGE_LABELS = ["Placed", "Accepted", "Preparing", "Out for delivery", "Delivered"];

const state = {
  token: localStorage.getItem("twiggy_token") || "",
  user: null,
  route: "home",
  routeParam: "",
  sessionId: localStorage.getItem("twiggy_session") || "sess_" + Math.random().toString(36).slice(2, 9),
  language: localStorage.getItem("twiggy_lang") || "auto",
  speakReplies: false,
  selectedCity: "Bengaluru",
  filters: { query: "", cuisine: "", diet: "", max_price: "", min_rating: "", max_eta: "", includeClosed: true },
  restaurants: [],
  restaurantsLoading: false,
  restaurantsError: "",
  menuData: null,
  menuFilters: { query: "", vegOnly: false, jainOnly: false, maxPrice: "", spice: "" },
  menuLoading: false,
  menuError: "",
  cart: { item_count: 0, items: [], subtotal: 0, delivery_fee: 0, taxes: 0, total_amount: 0, estimated_eta_minutes: 0, user_budget: 500, over_budget: false, warnings: [] },
  cartLock: false,
  orders: [],
  ordersLoading: false,
  ordersError: "",
  activeStreams: {},
  context: null,
  memory: null,
  messages: [], // Local view of chat thread
  sending: false,
  revealToken: false,
  groupCode: new URLSearchParams(window.location.search).get("group") || "",
  previewTimers: {},
  hvArmedCid: "", // tracks Step 1 -> Step 2 explicit high-value confirmation
};
localStorage.setItem("twiggy_session", state.sessionId);

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function md(text) {
  let h = esc(text || "");
  h = h.replace(/`([^`]+)`/g, "<code>$1</code>");
  h = h.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  h = h.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  h = h.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");
  return h;
}

function toast(msg, kind = "") {
  const wrap = $("toastContainer");
  if (!wrap) return;
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

async function api(path, opts = {}) {
  const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  if (state.token) headers["Authorization"] = `Bearer ${state.token}`;
  const res = await fetch(path, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function dietBadgeLabel(diet) {
  const map = { veg: "Veg", jain: "Jain", eggetarian: "Egg", nonveg: "Non-Veg" };
  return map[diet] || diet || "Veg";
}

function dietMarkClass(vegType) {
  if (vegType === "nonveg") return "nonveg";
  if (vegType === "egg") return "egg";
  return "";
}

function priceBandText(band) {
  const n = Number(band) || 2;
  return "₹".repeat(Math.max(1, Math.min(4, n)));
}

function spiceIcons(lvl) {
  const n = Number(lvl) || 0;
  if (n <= 0) return "Mild (0/5)";
  return "🌶️".repeat(Math.min(5, n)) + ` ${n}/5`;
}

// ===================== HEADER & ROUTER =====================
function renderHeader() {
  const hdr = $("siteHeader");
  hdr.classList.toggle("on-hero", state.route === "home");

  document.querySelectorAll("[data-nav]").forEach((btn) => {
    const target = btn.dataset.nav;
    const isActive = state.route === target || (target === "home" && state.route === "menu");
    btn.classList.toggle("active", isActive);
  });

  const activeOrders = state.orders.filter((o) => !["DELIVERED", "CANCELLED"].includes(o.status)).length;
  const navOC = $("navOrdersCount");
  if (navOC) navOC.textContent = activeOrders ? `(${activeOrders})` : "";

  const chips = $("headerSafetyChips");
  if (state.user) {
    const dietCls = state.user.diet === "nonveg" ? "nonveg" : state.user.diet === "eggetarian" ? "egg" : "veg";
    const algs = state.user.allergens && state.user.allergens.length
      ? `<span class="chip-badge nonveg" title="Hard-blocked allergens">🚫 ${esc(state.user.allergens.join(", "))}</span>`
      : `<span class="chip-badge neutral">No allergens</span>`;
    chips.innerHTML = `
      <span class="chip-badge ${dietCls}">${esc(dietBadgeLabel(state.user.diet))}</span>
      ${algs}
      <span class="chip-badge orange">₹${esc(state.user.budget)}</span>
    `;
    $("btnProfileTop").textContent = `👤 ${state.user.name.split(" ")[0]}`;
  } else {
    chips.innerHTML = "";
    $("btnProfileTop").textContent = "Sign in";
  }
}

function navigate(route, param = "") {
  state.route = route;
  state.routeParam = param;
  const hash = param ? `#${route}/${param}` : `#${route}`;
  if (window.location.hash !== hash) history.pushState(null, "", hash);
  renderHeader();
  renderRoute();
  window.scrollTo({ top: 0, behavior: "instant" });
}
window.navigate = navigate;

function parseHash() {
  const raw = window.location.hash.replace(/^#/, "");
  if (!raw) return ["home", ""];
  const [r, ...rest] = raw.split("/");
  const valid = ["home", "menu", "chat", "orders", "profile", "mcp", "auth"];
  return [valid.includes(r) ? r : "home", rest.join("/")];
}

function renderRoute() {
  clearPreviewTimers();
  const root = $("appMain");
  switch (state.route) {
    case "home":
      renderHome(root);
      break;
    case "menu":
      renderMenuPage(root, state.routeParam || "R001");
      break;
    case "chat":
      renderChatPage(root);
      break;
    case "orders":
      renderOrdersPage(root);
      break;
    case "profile":
      renderProfilePage(root);
      break;
    case "mcp":
      renderMcpPage(root);
      break;
    case "auth":
      renderAuthPage(root);
      break;
    default:
      renderHome(root);
  }
}

// ===================== DATA LOADERS =====================
async function bootstrap() {
  renderDemoDrawerItems();
  const [r, p] = parseHash();
  state.route = r;
  state.routeParam = p;

  if (state.token) {
    const res = await api("/api/auth/me");
    if (res.ok) {
      state.user = res.data.user;
      state.selectedCity = state.user.city || "Bengaluru";
      await Promise.all([loadCart(), loadOrders(), loadContextAndMemory(), loadChatHistory()]);
    } else {
      state.token = "";
      localStorage.removeItem("twiggy_token");
    }
  }
  renderHeader();
  renderRoute();
  if (state.user && state.route === "home") loadRestaurants();
  if (state.groupCode) openGroupModal(state.groupCode);
}

async function loadContextAndMemory() {
  if (!state.token) return;
  const [ctxRes, memRes] = await Promise.all([api("/api/context/suggestions"), api("/api/memory")]);
  if (ctxRes.ok) state.context = ctxRes.data;
  if (memRes.ok) state.memory = memRes.data;
  if (state.route === "home") updateContextStrip();
}

async function loadRestaurants() {
  if (!state.token) return;
  state.restaurantsLoading = true;
  state.restaurantsError = "";
  renderRestaurantGrid();

  const qs = new URLSearchParams();
  qs.set("city", state.selectedCity || state.user?.city || "Bengaluru");
  qs.set("open_only", state.filters.includeClosed ? "false" : "true");
  qs.set("limit", "40");
  if (state.filters.query.trim()) qs.set("query", state.filters.query.trim());
  if (state.filters.cuisine) qs.set("cuisine", state.filters.cuisine);
  if (state.filters.diet) qs.set("diet", state.filters.diet);
  if (state.filters.max_price) qs.set("max_price", state.filters.max_price);
  if (state.filters.min_rating) qs.set("min_rating", state.filters.min_rating);
  if (state.filters.max_eta) qs.set("max_eta_minutes", state.filters.max_eta);

  const res = await api(`/api/restaurants?${qs.toString()}`);
  state.restaurantsLoading = false;
  if (!res.ok) {
    state.restaurantsError = res.data?.detail || "Could not load restaurants. Please try again.";
  } else {
    state.restaurants = res.data.restaurants || [];
  }
  renderRestaurantGrid();
}

async function loadCart() {
  if (!state.token) return;
  const res = await api("/api/cart");
  if (res.ok) state.cart = res.data;
  refreshCartUI();
}

async function loadOrders() {
  if (!state.token) return;
  state.ordersLoading = true;
  state.ordersError = "";
  const res = await api("/api/orders");
  state.ordersLoading = false;
  if (!res.ok) {
    state.ordersError = res.data?.detail || "Unable to fetch orders.";
  } else {
    state.orders = res.data.orders || [];
  }
  renderHeader();
  if (state.route === "orders") renderOrdersList();
  for (const o of state.orders) {
    if (!["DELIVERED", "CANCELLED"].includes(o.status) && !state.activeStreams[o.order_id]) {
      attachOrderStream(o.order_id);
    }
  }
}

async function loadChatHistory() {
  if (!state.token) return;
  const res = await api(`/api/chat/history?session_id=${encodeURIComponent(state.sessionId)}`);
  if (res.ok && Array.isArray(res.data.messages)) {
    state.messages = res.data.messages.map((m) => ({
      role: m.role,
      content: m.content,
      tool_trace: m.tool_trace || [],
      preview_card: m.preview_card || null,
    }));
  }
}

// ===================== PAGE 1: HOME =====================
function renderHome(root) {
  const cityOptions = CITIES.map(
    (c) => `<option value="${c}" ${c === state.selectedCity ? "selected" : ""}>${c}</option>`
  ).join("");

  const cuisineTiles = CUISINES.map(
    (c) => `
      <button class="cuisine-tile ${state.filters.cuisine === c.key ? "active" : ""}" onclick="selectCuisine('${c.key}')" aria-pressed="${state.filters.cuisine === c.key}">
        <span class="cuisine-circle"><img src="${c.img}" alt="${esc(c.label)}" loading="lazy" /></span>
        <span class="cuisine-label">${esc(c.label)}</span>
      </button>`
  ).join("");

  root.innerHTML = `
    <section class="hero">
      <img class="hero-art left" src="/static/images/hero_left.jpg" alt="" aria-hidden="true" />
      <img class="hero-art right" src="/static/images/hero_right.jpg" alt="" aria-hidden="true" />
      <div class="hero-inner">
        <div class="hero-eyebrow">✨ Safe AI Food Ordering · Powered by MCP</div>
        <h1>Tell Genie what you're craving</h1>
        <p class="hero-sub">Order in English or Hinglish with hard-coded checks for your diet, allergens, budget, and delivery ETA.</p>

        <div class="hero-search-row">
          <div class="hero-city">
            <span style="font-size:18px;margin-right:8px;" aria-hidden="true">📍</span>
            <label for="heroCitySelect" class="sr-only">Select city</label>
            <select id="heroCitySelect" onchange="onCityChange(this.value)">${cityOptions}</select>
          </div>
          <form class="hero-ask" onsubmit="onHeroAsk(event)">
            <label for="heroAskInput" class="sr-only">Ask Genie</label>
            <input id="heroAskInput" type="text" placeholder="Ask Genie: spicy veg under ₹300…" />
            <button type="button" class="mic-btn" id="heroMicBtn" onclick="startVoice('heroAskInput', true)" title="Voice order">🎤</button>
            <button type="submit" class="btn btn-primary" style="min-height:44px;border-radius:12px;">Ask →</button>
          </form>
        </div>

        <div class="hero-quick">
          <button class="hero-pill" onclick="askGenieAndGo('order something spicy under 300 that arrives in 30 minutes')">🔥 Spicy under ₹300</button>
          <button class="hero-pill" onclick="askGenieAndGo('get me a light jain lunch')">🙏 Light Jain lunch</button>
          <button class="hero-pill" onclick="askGenieAndGo('thoda spicy veg biryani under 300 bhej do', 'hinglish')">🇮🇳 Hinglish order</button>
          <button class="hero-pill" onclick="askGenieAndGo('a dessert under 150')">🍰 Dessert under ₹150</button>
        </div>
      </div>
    </section>

    <div class="container">
      <div id="contextStripWrap"></div>

      <section style="margin-top:30px;">
        <div class="section-head">
          <div>
            <h2>What's on your mind?</h2>
            <p>Browse our 8 dataset cuisines — click any tile to filter restaurants instantly.</p>
          </div>
          ${state.filters.cuisine ? `<button class="btn btn-xs btn-soft" onclick="selectCuisine('')">Clear cuisine (${esc(state.filters.cuisine)}) ✕</button>` : ""}
        </div>
        <div class="cuisine-row">${cuisineTiles}</div>
      </section>

      <section style="margin-top:26px;">
        <div class="section-head">
          <div>
            <h2>Restaurants in ${esc(state.selectedCity)}</h2>
            <p>Live distance ETA, open/closed status, and safety-checked dishes for your profile.</p>
          </div>
          <button class="btn btn-sm btn-soft" onclick="navigate('chat')">✨ Or let Genie pick</button>
        </div>

        ${state.user ? renderFilterBarHtml() : ""}
        <div id="restGridWrap"></div>
      </section>
    </div>
  `;

  updateContextStrip();
  if (state.user) {
    if (!state.restaurants.length && !state.restaurantsLoading) loadRestaurants();
    else renderRestaurantGrid();
  } else {
    renderRestaurantGrid();
  }
}

function updateContextStrip() {
  const wrap = $("contextStripWrap");
  if (!wrap) return;
  if (!state.user) {
    wrap.innerHTML = "";
    return;
  }
  const ctx = state.context;
  const mem = state.memory;
  wrap.innerHTML = `
    <div class="context-strip">
      <div class="strip-card">
        <div>
          <h3>${ctx ? esc(ctx.headline) + " · " + esc(ctx.local_time_ist) + " IST" : "Loading weather & time suggestions…"}</h3>
          <p>${ctx ? esc(ctx.reason) : "Personalizing meals for " + esc(state.selectedCity) + " using Open-Meteo."}</p>
        </div>
        ${ctx ? `<button class="btn btn-sm btn-primary" onclick="askGenieAndGo('${esc(ctx.suggested_prompt).replace(/'/g, "\\'")}')">Try it</button>` : ""}
      </div>
      <div class="strip-card">
        <div>
          <h3>⭐ Your usual</h3>
          <p>${mem && mem.has_history ? esc(mem.summary) : "Place your first order and Genie will remember your favourites."}</p>
        </div>
        ${mem && mem.has_history ? `<button class="btn btn-sm btn-soft" onclick="askGenieAndGo('order my usual')">Reorder</button>` : `<button class="btn btn-sm" onclick="navigate('chat')">Start chat</button>`}
      </div>
    </div>
  `;
}

function renderFilterBarHtml() {
  const f = state.filters;
  return `
    <div class="filter-bar">
      <div class="filter-group" style="flex:1;min-width:180px;">
        <span>🔍</span>
        <input id="fQuery" type="text" placeholder="Search restaurant or dish…" value="${esc(f.query)}" onkeydown="if(event.key==='Enter') applyFilters()" />
      </div>
      <div class="filter-group">
        <span>Cuisine</span>
        <select id="fCuisine" onchange="applyFilters()">
          <option value="">All</option>
          ${CUISINES.map((c) => `<option value="${c.key}" ${f.cuisine === c.key ? "selected" : ""}>${c.label}</option>`).join("")}
        </select>
      </div>
      <div class="filter-group">
        <span>Diet</span>
        <select id="fDiet" onchange="applyFilters()">
          <option value="">Profile (${esc(dietBadgeLabel(state.user?.diet))})</option>
          <option value="veg" ${f.diet === "veg" ? "selected" : ""}>Veg</option>
          <option value="jain" ${f.diet === "jain" ? "selected" : ""}>Jain</option>
          <option value="eggetarian" ${f.diet === "eggetarian" ? "selected" : ""}>Eggetarian</option>
          <option value="nonveg" ${f.diet === "nonveg" ? "selected" : ""}>Non-Veg</option>
        </select>
      </div>
      <div class="filter-group">
        <span>Max ₹</span>
        <select id="fPrice" onchange="applyFilters()">
          <option value="">Any</option>
          <option value="200" ${f.max_price === "200" ? "selected" : ""}>≤ ₹200</option>
          <option value="300" ${f.max_price === "300" ? "selected" : ""}>≤ ₹300</option>
          <option value="400" ${f.max_price === "400" ? "selected" : ""}>≤ ₹400</option>
          <option value="600" ${f.max_price === "600" ? "selected" : ""}>≤ ₹600</option>
        </select>
      </div>
      <div class="filter-group">
        <span>Rating</span>
        <select id="fRating" onchange="applyFilters()">
          <option value="">Any</option>
          <option value="4.5" ${f.min_rating === "4.5" ? "selected" : ""}>4.5★+</option>
          <option value="4.0" ${f.min_rating === "4.0" ? "selected" : ""}>4.0★+</option>
          <option value="3.5" ${f.min_rating === "3.5" ? "selected" : ""}>3.5★+</option>
        </select>
      </div>
      <div class="filter-group">
        <span>ETA</span>
        <select id="fEta" onchange="applyFilters()">
          <option value="">Any</option>
          <option value="25" ${f.max_eta === "25" ? "selected" : ""}>≤ 25 min</option>
          <option value="35" ${f.max_eta === "35" ? "selected" : ""}>≤ 35 min</option>
          <option value="45" ${f.max_eta === "45" ? "selected" : ""}>≤ 45 min</option>
        </select>
      </div>
      <button class="filter-toggle ${f.includeClosed ? "active" : ""}" onclick="toggleIncludeClosed()">
        ${f.includeClosed ? "Showing closed" : "Open only"}
      </button>
      <button class="btn btn-sm btn-primary" onclick="applyFilters()">Apply</button>
    </div>
  `;
}

function renderRestaurantGrid() {
  const wrap = $("restGridWrap");
  if (!wrap) return;

  if (!state.user) {
    wrap.innerHTML = `
      <div class="auth-invite">
        <h3>Sign in to explore 120 restaurants &amp; 3,000 dishes</h3>
        <p>The Twiggy Genie API personalizes every search and menu to your diet, allergens, city, and budget (authentication is required by the backend).</p>
        <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">
          <button class="btn btn-primary" onclick="demoLogin()">⚡ Try Instant Demo</button>
          <button class="btn" onclick="openAuthModal('login')">Log in / Sign up</button>
        </div>
      </div>`;
    return;
  }

  if (state.restaurantsLoading) {
    wrap.innerHTML = `<div class="rest-grid">${Array.from({ length: 6 })
      .map(() => `<div class="skeleton" style="height:290px;border-radius:22px;"></div>`)
      .join("")}</div>`;
    return;
  }

  if (state.restaurantsError) {
    wrap.innerHTML = `<div class="error-box">${esc(state.restaurantsError)} <button class="btn btn-xs" style="margin-left:8px;" onclick="loadRestaurants()">Retry</button></div>`;
    return;
  }

  if (!state.restaurants.length) {
    wrap.innerHTML = `
      <div class="empty-box">
        <div class="big">🍽️</div>
        <h3>No restaurants match those filters</h3>
        <p>Try clearing the cuisine, price cap, or ETA filter.</p>
        <button class="btn btn-sm btn-primary" onclick="resetFilters()">Reset filters</button>
      </div>`;
    return;
  }

  wrap.innerHTML = `<div class="rest-grid">${state.restaurants
    .map((r) => {
      const closed = !r.is_open;
      const img = cuisineImage(r.cuisine);
      return `
        <article class="rest-card ${closed ? "closed" : ""}" tabindex="0" role="button" aria-label="${esc(r.name)} ${closed ? 'closed' : 'open'}"
          onclick="navigate('menu', '${esc(r.id)}')"
          onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();navigate('menu','${esc(r.id)}');}">
          <div class="rest-media">
            <img src="${img}" alt="${esc(r.cuisine)}" loading="lazy" />
            <div class="rest-media-scrim"></div>
            <div class="rest-media-top">
              <span class="status-pill ${closed ? "closed" : "open"}">${closed ? "Closed" : "Open"}</span>
              <span class="chip-badge" style="background:rgba(255,255,255,0.92);border:none;font-size:11px;">${esc(r.id)}</span>
            </div>
            <div class="rest-media-bottom">
              <h3>${esc(r.name)}</h3>
              <span class="rating-badge">★ ${Number(r.rating).toFixed(1)}</span>
            </div>
          </div>
          <div class="rest-body">
            <div class="rest-meta-row">
              <span>${esc(r.cuisine)} · ${esc(r.city)}</span>
              <strong>${priceBandText(r.price_band)}${r.min_safe_price ? ` · from ₹${r.min_safe_price}` : ""}</strong>
            </div>
            <div class="rest-meta-row">
              <span>${esc(r.distance_km)} km away</span>
              <span>Hours: ${esc(r.open_hours)}</span>
            </div>
            <div class="rest-foot">
              <span class="eta">${closed ? "🚫 Cannot take orders" : `🛵 ~${r.best_eta_minutes || r.estimated_eta_minutes} mins`}</span>
              <span class="safe">${r.safe_dish_count ?? 0} safe dishes</span>
            </div>
          </div>
        </article>`;
    })
    .join("")}</div>`;
}

window.onCityChange = (city) => {
  state.selectedCity = city;
  if (state.user) {
    loadRestaurants();
    const h = document.querySelector(".section-head h2");
    if (state.route === "home") renderHome($("appMain"));
  }
};

window.selectCuisine = (cuisineKey) => {
  state.filters.cuisine = state.filters.cuisine === cuisineKey ? "" : cuisineKey;
  if (!state.user) {
    openAuthModal("login");
    toast("Sign in or click Try Instant Demo to filter live restaurants", "err");
    return;
  }
  renderHome($("appMain"));
  loadRestaurants();
};

window.applyFilters = () => {
  state.filters.query = $("fQuery")?.value || "";
  state.filters.cuisine = $("fCuisine")?.value || "";
  state.filters.diet = $("fDiet")?.value || "";
  state.filters.max_price = $("fPrice")?.value || "";
  state.filters.min_rating = $("fRating")?.value || "";
  state.filters.max_eta = $("fEta")?.value || "";
  loadRestaurants();
};

window.toggleIncludeClosed = () => {
  state.filters.includeClosed = !state.filters.includeClosed;
  renderHome($("appMain"));
  loadRestaurants();
};

window.resetFilters = () => {
  state.filters = { query: "", cuisine: "", diet: "", max_price: "", min_rating: "", max_eta: "", includeClosed: true };
  renderHome($("appMain"));
  loadRestaurants();
};

window.onHeroAsk = (e) => {
  e.preventDefault();
  const val = $("heroAskInput")?.value.trim();
  if (!val) {
    navigate("chat");
    return;
  }
  askGenieAndGo(val);
};

window.askGenieAndGo = async (prompt, lang = "") => {
  if (lang) {
    state.language = lang;
    localStorage.setItem("twiggy_lang", lang);
  }
  if (!state.user) {
    await demoLogin();
    if (!state.user) return;
  }
  navigate("chat");
  setTimeout(() => sendChat(prompt), 60);
};

// ===================== PAGE 2: RESTAURANT MENU =====================
async function renderMenuPage(root, restaurantId) {
  if (!state.user) {
    root.innerHTML = `<div class="container"><div class="auth-invite"><h3>Sign in to view menus</h3><p>Menus automatically highlight dishes that conflict with your diet or allergens.</p><button class="btn btn-primary" onclick="demoLogin()">⚡ Try Instant Demo</button></div></div>`;
    return;
  }

  root.innerHTML = `<div class="container"><div class="skeleton" style="height:170px;margin-bottom:18px;"></div><div class="dish-grid">${Array.from({ length: 6 }).map(() => `<div class="skeleton" style="height:125px;"></div>`).join("")}</div></div>`;

  const res = await api(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu?include_unsafe=true`);
  if (!res.ok) {
    root.innerHTML = `<div class="container"><button class="btn btn-sm" style="margin-bottom:14px;" onclick="navigate('home')">← Back to Home</button><div class="error-box">${esc(res.data?.detail || "Restaurant not found.")}</div></div>`;
    return;
  }
  state.menuData = res.data;
  paintMenuPage(root);
}

function paintMenuPage(root) {
  const { restaurant: r, dishes, safe_dish_count, user_safety_profile } = state.menuData;
  const closed = !r.is_open;
  const mf = state.menuFilters;

  const filtered = (dishes || []).filter((d) => {
    if (mf.query && !d.name.toLowerCase().includes(mf.query.toLowerCase())) return false;
    if (mf.vegOnly && d.veg_type !== "veg") return false;
    if (mf.jainOnly && !d.jain_friendly) return false;
    if (mf.maxPrice && d.price > Number(mf.maxPrice)) return false;
    if (mf.spice === "mild" && d.spice_level > 2) return false;
    if (mf.spice === "spicy" && d.spice_level < 3) return false;
    return true;
  });

  root.innerHTML = `
    <div class="container">
      <div class="row-between" style="margin-bottom:14px;flex-wrap:wrap;">
        <button class="btn btn-sm" onclick="navigate('home')">← Back to Restaurants</button>
        <button class="btn btn-sm btn-primary" onclick="navigate('chat')">🛒 View Cart &amp; Chat (${state.cart.item_count || 0})</button>
      </div>

      <section class="menu-hero">
        <img class="menu-hero-img" src="${cuisineImage(r.cuisine)}" alt="${esc(r.cuisine)}" />
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
            <span class="status-pill ${closed ? "closed" : "open"}">${closed ? "Closed" : "Open"}</span>
            <span class="chip-badge orange">${esc(r.cuisine)}</span>
            <span class="chip-badge neutral">${esc(r.id)}</span>
          </div>
          <h1>${esc(r.name)}</h1>
          <div class="menu-meta">
            <span>📍 ${esc(r.city)}</span>
            <span>★ ${Number(r.rating).toFixed(1)}</span>
            <span>🕒 ${esc(r.open_hours)}</span>
            <span>${priceBandText(r.price_band)}</span>
            <span>🛡️ ${safe_dish_count} / ${dishes.length} safe for you</span>
          </div>
          ${r.description_untrusted_data ? `<p style="margin:8px 0 0;color:var(--muted);font-size:13.5px;">${esc(r.description_untrusted_data)}</p>` : ""}
        </div>
        <div style="text-align:right;">
          <button class="btn btn-soft" onclick="askGenieAndGo('recommend the best safe dish from ${esc(r.name)} (${esc(r.id)})')">✨ Ask Genie</button>
        </div>
      </section>

      ${closed ? `<div class="closed-banner">🚫 ${esc(r.name)} is currently closed and cannot take orders. All dishes below are disabled.</div>` : ""}
      ${r.prompt_injection_stripped ? `<div class="safety-banner">🛡️ Security shield: suspicious instructions embedded inside this restaurant's description were stripped on the server and treated strictly as untrusted data.</div>` : ""}

      <div class="filter-bar">
        <div class="filter-group" style="flex:1;min-width:180px;">
          <span>🔍</span>
          <input type="text" placeholder="Search dishes…" value="${esc(mf.query)}" oninput="state.menuFilters.query=this.value;paintMenuPage($('appMain'))" />
        </div>
        <button class="filter-toggle ${mf.vegOnly ? "active" : ""}" onclick="state.menuFilters.vegOnly=!state.menuFilters.vegOnly;paintMenuPage($('appMain'))">🟢 Veg only</button>
        <button class="filter-toggle ${mf.jainOnly ? "active" : ""}" onclick="state.menuFilters.jainOnly=!state.menuFilters.jainOnly;paintMenuPage($('appMain'))">🙏 Jain only</button>
        <div class="filter-group">
          <span>Spice</span>
          <select onchange="state.menuFilters.spice=this.value;paintMenuPage($('appMain'))">
            <option value="">All</option>
            <option value="mild" ${mf.spice === "mild" ? "selected" : ""}>Mild (0–2)</option>
            <option value="spicy" ${mf.spice === "spicy" ? "selected" : ""}>Spicy (3–5)</option>
          </select>
        </div>
        <div class="filter-group">
          <span>Max ₹</span>
          <select onchange="state.menuFilters.maxPrice=this.value;paintMenuPage($('appMain'))">
            <option value="">Any</option>
            <option value="200" ${mf.maxPrice === "200" ? "selected" : ""}>≤ ₹200</option>
            <option value="350" ${mf.maxPrice === "350" ? "selected" : ""}>≤ ₹350</option>
            <option value="500" ${mf.maxPrice === "500" ? "selected" : ""}>≤ ₹500</option>
          </select>
        </div>
      </div>

      ${
        !filtered.length
          ? `<div class="empty-box"><div class="big">🔍</div><h3>No dishes match your menu filters</h3></div>`
          : `<div class="dish-grid">${filtered
              .map((d) => {
                const blocked = closed || !d.safe_for_user;
                const reason = closed
                  ? "Restaurant is closed — cannot take orders."
                  : (d.safety_warnings || []).join(" ");
                const algs = (d.allergens || []).map((a) => `<span class="chip-badge amber" style="font-size:11px;">⚠️ ${esc(a)}</span>`).join("");
                return `
                  <article class="dish-card ${blocked ? "disabled" : ""}">
                    <div style="min-width:0;flex:1;">
                      <div class="dish-title-row">
                        <span class="diet-mark ${dietMarkClass(d.veg_type)}" title="${esc(d.veg_type)}"></span>
                        <h3>${esc(d.name)}</h3>
                      </div>
                      <div class="dish-price">₹${d.price} <span style="font-size:12.5px;color:var(--muted);font-weight:600;">· ★ ${Number(d.rating).toFixed(1)} · ~${d.estimated_eta_minutes}m</span></div>
                      <div class="dish-tags">
                        <span class="chip-badge ${d.veg_type === "veg" ? "veg" : d.veg_type === "egg" ? "egg" : "nonveg"}" style="font-size:11px;">${esc(d.veg_type)}</span>
                        ${d.jain_friendly ? `<span class="chip-badge veg" style="font-size:11px;">Jain</span>` : ""}
                        <span class="chip-badge neutral" style="font-size:11px;">${spiceIcons(d.spice_level)}</span>
                        ${algs}
                      </div>
                      ${blocked && reason ? `<div class="dish-reason">🚫 ${esc(reason)}</div>` : ""}
                    </div>
                    <div class="dish-action">
                      <span class="chip-badge neutral" style="font-size:11px;">${esc(d.dish_id)}</span>
                      <button class="btn btn-sm ${blocked ? "" : "btn-primary"}" ${blocked ? "disabled" : `onclick="quickAddDish('${esc(d.dish_id)}')"`}>
                        ${blocked ? "Disabled" : "+ Add"}
                      </button>
                    </div>
                  </article>`;
              })
              .join("")}</div>`
      }
      <p style="font-size:12px;color:var(--muted);margin-top:16px;">Active profile: <strong>${esc(user_safety_profile.diet)}</strong> · Allergens: <strong>${(user_safety_profile.allergens || []).length ? esc(user_safety_profile.allergens.join(", ")) : "none"}</strong>. All safety enforcement happens on the server.</p>
    </div>`;
}

window.quickAddDish = async (dishId) => {
  if (!state.token) {
    openAuthModal("login");
    return;
  }
  const res = await api("/api/cart/items", { method: "POST", body: JSON.stringify({ dish_id: dishId, quantity: 1 }) });
  if (!res.ok) {
    toast(res.data?.error || "Could not add dish.", "err");
    return;
  }
  state.cart = res.data;
  refreshCartUI();
  toast(`Added ${res.data?.added?.name || dishId} to cart!`, "ok");
  if (state.route === "menu") {
    const btn = document.querySelector(`[onclick="navigate('chat')"]`);
    if (btn) btn.textContent = `🛒 View Cart & Chat (${state.cart.item_count || 0})`;
  }
};

// ===================== PAGE 3: GENIE CHAT + LIVE CART =====================
function renderChatPage(root) {
  if (!state.user) {
    root.innerHTML = `<div class="container"><div class="auth-invite"><h3>Sign in to chat with Twiggy Genie</h3><p>Genie uses the same authenticated MCP tools as Claude Desktop and Cursor, enforcing your diet, allergens, and confirmation rules in code.</p><button class="btn btn-primary" onclick="demoLogin()">⚡ Try Instant Demo</button></div></div>`;
    return;
  }

  root.innerHTML = `
    <div class="chat-layout">
      <section class="chat-panel">
        <div class="chat-top">
          <div class="chat-top-title">
            <div class="chat-avatar">✨</div>
            <div>
              <h2>Genie Ordering Assistant</h2>
              <p>Live MCP tool trace · ${esc(state.user.city)} · ${esc(dietBadgeLabel(state.user.diet))} · ₹${esc(state.user.budget)}</p>
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-xs btn-soft" onclick="openDrawer()">🧪 Demo scenarios</button>
            <button class="btn btn-xs" onclick="newChatSession()">New chat</button>
          </div>
        </div>

        <div class="chat-messages" id="chatMessages"></div>

        <div class="chat-composer-wrap">
          <form class="chat-composer" onsubmit="event.preventDefault(); sendChat()">
            <button type="button" class="mic-btn" id="chatMicBtn" onclick="startVoice('chatInput', true)" title="Voice input">🎤</button>
            <input id="chatInput" type="text" placeholder="Say it in English or Hinglish… e.g. 'make it two' or 'spicy veg meal under ₹300'" autocomplete="off" />
            <button type="button" class="btn btn-icon" id="btnSpeak" onclick="toggleSpeak()" title="Read replies aloud">${state.speakReplies ? "🔊" : "🔇"}</button>
            <button type="submit" class="btn btn-primary" id="btnChatSend" ${state.sending ? "disabled" : ""}>Send</button>
          </form>
          <div class="composer-meta">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <label>Language:
                <select id="langSelect" onchange="state.language=this.value;localStorage.setItem('twiggy_lang',this.value)" style="border:1px solid var(--border);border-radius:8px;padding:2px 6px;background:var(--bg);font-weight:700;">
                  <option value="auto" ${state.language === "auto" ? "selected" : ""}>Auto (EN / Hinglish)</option>
                  <option value="en" ${state.language === "en" ? "selected" : ""}>English</option>
                  <option value="hinglish" ${state.language === "hinglish" ? "selected" : ""}>Hinglish</option>
                </select>
              </label>
              ${state.memory?.has_history ? `<button type="button" class="btn btn-xs btn-soft" onclick="sendChat('order my usual')">⭐ Order my usual</button>` : ""}
            </div>
            <span>Always confirms before placing orders</span>
          </div>
        </div>
      </section>

      <div class="sheet-backdrop" id="cartBackdrop" onclick="toggleCartSheet(false)"></div>
      <aside class="cart-panel" id="cartPanel" aria-label="Live cart">
        <div class="cart-sheet-handle"></div>
        <div class="cart-head">
          <h3>🛒 Live Cart <span id="cartHeadCount" style="color:var(--orange);">(${state.cart.item_count || 0})</span></h3>
          <button class="btn btn-xs" onclick="clearCart()">Clear</button>
        </div>
        <div class="cart-body" id="cartBody"></div>
        <div class="cart-bill" id="cartBill"></div>
      </aside>
    </div>

    <button class="mobile-cart-bar" id="mobileCartBar" onclick="toggleCartSheet(true)">
      <span id="mobileCartText">🛒 ${state.cart.item_count || 0} items · ₹${state.cart.total_amount || 0}</span>
      <span>View Cart →</span>
    </button>
  `;

  renderChatMessages();
  refreshCartUI();
}

function renderChatMessages() {
  const el = $("chatMessages");
  if (!el) return;
  clearPreviewTimers();

  if (!state.messages.length) {
    el.innerHTML = `
      <div class="chat-welcome">
        <h3>What are you craving, ${esc(state.user?.name?.split(" ")[0] || "foodie")}? ✨</h3>
        <p>Every search, cart edit, and order goes through Twiggy's live MCP tools (<code>/mcp</code>). Pick a quick prompt or open <strong>Demo scenarios</strong> for safety tests.</p>
        <div class="quick-chips">
          <button class="btn btn-sm btn-soft" onclick="sendChat('order something spicy under 300 that arrives in 30 minutes')">🔥 Spicy under ₹300 in 30m</button>
          <button class="btn btn-sm btn-soft" onclick="sendChat('get me a light jain lunch')">🙏 Light Jain lunch</button>
          <button class="btn btn-sm btn-soft" onclick="sendChat('thoda spicy veg biryani under 300 bhej do')">🇮🇳 Hinglish order</button>
          <button class="btn btn-sm btn-soft" onclick="openDrawer()">🧪 Open Demo scenarios</button>
        </div>
      </div>`;
    return;
  }

  // Determine the latest active preview card (not superseded and no order placed after it)
  let activePreviewIdx = -1;
  state.messages.forEach((m, i) => {
    if (m.preview_card) activePreviewIdx = i;
  });
  let placedAfter = false;
  if (activePreviewIdx >= 0) {
    for (let j = activePreviewIdx; j < state.messages.length; j++) {
      const tr = state.messages[j].tool_trace || [];
      if (tr.some((t) => t.tool === "place_order" && t.result && t.result.ok)) {
        placedAfter = true;
        break;
      }
    }
  }

  el.innerHTML = state.messages
    .map((m, idx) => {
      if (m.role === "user") {
        return `<div class="msg-wrap user"><div class="msg-bubble">${esc(m.content)}</div></div>`;
      }
      const traceHtml = renderTraceHtml(m.tool_trace || [], idx);
      const dishCardsHtml = renderChatDishCards(m.tool_trace || []);
      const clarifyHtml = idx === state.messages.length - 1 ? renderClarifyChips(m) : "";
      let previewHtml = "";
      if (m.preview_card) {
        const isStale = idx !== activePreviewIdx || placedAfter;
        const label = placedAfter && idx === activePreviewIdx ? "✅ Order placed" : isStale ? "Superseded" : "";
        previewHtml = renderPreviewCardHtml(m.preview_card, isStale, label);
      }
      const bubbleContent = m.typing
        ? `<div class="typing-dots"><span></span><span></span><span></span></div>`
        : md(m.content);
      return `
        <div class="msg-wrap assistant">
          ${traceHtml}
          <div class="msg-bubble">${bubbleContent}</div>
          ${dishCardsHtml}
          ${previewHtml}
          ${clarifyHtml}
        </div>`;
    })
    .join("");

  // Start live countdown timers on active preview cards
  document.querySelectorAll("[data-expires-at]").forEach((node) => {
    const exp = new Date(node.dataset.expiresAt).getTime();
    const tick = () => {
      const left = Math.max(0, Math.floor((exp - Date.now()) / 1000));
      const mm = String(Math.floor(left / 60)).padStart(2, "0");
      const ss = String(left % 60).padStart(2, "0");
      node.textContent = left > 0 ? `⏱️ Expires ${mm}:${ss}` : "⏱️ Expired";
    };
    tick();
    const id = setInterval(tick, 1000);
    state.previewTimers[node.dataset.cid] = id;
  });

  el.scrollTop = el.scrollHeight;
}

function clearPreviewTimers() {
  Object.values(state.previewTimers).forEach((t) => clearInterval(t));
  state.previewTimers = {};
}

function renderTraceHtml(trace, msgIdx) {
  if (!trace || !trace.length) return "";
  const pills = trace
    .map((s, tIdx) => {
      const blocked = s.result && s.result.blocked;
      const cls = blocked ? "blocked" : "ok";
      return `<button type="button" class="trace-pill ${cls}" onclick="toggleTraceDetail(${msgIdx}, ${tIdx})">${blocked ? "🛡️ BLOCKED" : "⚡"} ${esc(s.tool)} · ${s.latency_ms ?? 0}ms</button>`;
    })
    .join("");
  return `<div class="trace-list">${pills}</div><div class="trace-json hidden" id="trace-${msgIdx}"></div>`;
}

window.toggleTraceDetail = (msgIdx, toolIdx) => {
  const box = $(`trace-${msgIdx}`);
  if (!box) return;
  const step = state.messages[msgIdx]?.tool_trace?.[toolIdx];
  if (!step) return;
  const key = `${msgIdx}:${toolIdx}`;
  if (!box.classList.contains("hidden") && box.dataset.openKey === key) {
    box.classList.add("hidden");
    return;
  }
  box.dataset.openKey = key;
  box.textContent = JSON.stringify({ tool: step.tool, input: step.args, result: step.result, time_ms: step.latency_ms }, null, 2);
  box.classList.remove("hidden");
};

function renderChatDishCards(trace) {
  const seen = new Set();
  const cards = [];
  for (const s of trace) {
    if (s.tool === "search_restaurants" && s.result?.restaurants) {
      for (const r of s.result.restaurants) {
        for (const d of r.top_matching_dishes || []) {
          if (seen.has(d.dish_id)) continue;
          seen.add(d.dish_id);
          cards.push({ ...d, restaurant_name: r.name, restaurant_id: r.id });
          if (cards.length >= 4) break;
        }
        if (cards.length >= 4) break;
      }
    } else if (s.tool === "get_menu" && s.result?.dishes) {
      for (const d of s.result.dishes.filter((x) => x.safe_for_user)) {
        if (seen.has(d.dish_id)) continue;
        seen.add(d.dish_id);
        cards.push({ ...d, restaurant_name: s.result.restaurant?.name || "", eta_minutes: d.estimated_eta_minutes });
        if (cards.length >= 4) break;
      }
    }
  }
  if (!cards.length) return "";
  return `<div class="chat-dishes">${cards
    .map(
      (d) => `
      <div class="chat-dish-card">
        <div class="top"><span class="diet-mark ${dietMarkClass(d.veg_type)}"></span><span>${esc(d.name)}</span></div>
        <div class="sub">${esc(d.restaurant_name)} · ${spiceIcons(d.spice_level)} · ~${d.eta_minutes ?? 25}m</div>
        <div class="foot">
          <strong>₹${d.price}</strong>
          <button class="btn btn-xs btn-primary" onclick="quickAddDish('${esc(d.dish_id)}')">+ Add</button>
        </div>
      </div>`
    )
    .join("")}</div>`;
}

function renderClarifyChips(msg) {
  if (msg.preview_card || msg.typing) return "";
  const txt = msg.content || "";
  if (!txt.includes("?")) return "";
  const low = txt.toLowerCase();
  const tr = msg.tool_trace || [];
  if (tr.some((t) => t.tool === "place_order" && t.result?.ok)) return "";

  let options = ["Spicy under ₹300", "Mild & light", "South Indian", "Desserts under ₹150"];
  if (low.includes("which dish") || low.includes("empty")) {
    options = ["Veg meal under ₹300", "Biryani for two", "Light Jain lunch"];
  } else if (low.includes("alternative") || low.includes("instead")) {
    options = ["Show safe South Indian", "Show safe North Indian", "Show healthy options"];
  } else if (low.includes("confirm") || low.includes("place")) {
    return "";
  }
  return `<div class="clarify-chips">${options
    .map((o) => `<button class="btn btn-xs btn-soft" onclick="sendChat('${esc(o).replace(/'/g, "\\'")}')">${esc(o)}</button>`)
    .join("")}</div>`;
}

function renderPreviewCardHtml(pv, isStale = false, staleLabel = "") {
  const hv = Boolean(pv.requires_high_value_confirm);
  const armed = state.hvArmedCid === pv.confirmation_id;
  const itemsHtml = (pv.items || [])
    .map((i) => `<div class="preview-line"><span>${i.quantity}× ${esc(i.name)}</span><span>₹${i.line_total}</span></div>`)
    .join("");

  let actionsHtml = "";
  if (isStale) {
    actionsHtml = `<span class="chip-badge neutral">${esc(staleLabel || "Superseded")}</span>`;
  } else if (hv && !armed) {
    actionsHtml = `
      <button class="btn btn-sm btn-primary" style="flex:1;" onclick="armHighValue('${esc(pv.confirmation_id)}')">Review ₹${pv.total_amount} (Step 1 of 2)</button>
      <button class="btn btn-sm" onclick="sendChat('I want to change something in my cart')">Change something</button>`;
  } else if (hv && armed) {
    actionsHtml = `
      <button class="btn btn-sm btn-veg" style="flex:1;" onclick="confirmHighValue('${esc(pv.confirmation_id)}', ${pv.total_amount})">✅ Confirm ₹${pv.total_amount} &amp; place order</button>
      <button class="btn btn-sm" onclick="state.hvArmedCid='';renderChatMessages()">Cancel</button>`;
  } else {
    actionsHtml = `
      <button class="btn btn-sm btn-veg" style="flex:1;" onclick="sendChat('yes')">Yes, place order</button>
      <button class="btn btn-sm" onclick="sendChat('I want to change something in my cart')">Change something</button>`;
  }

  return `
    <div class="preview-card ${hv ? "high-value" : ""} ${isStale ? "stale" : ""}">
      <div class="preview-head">
        <strong>${hv ? "⚠️ High-Value Preview" : "🧾 Order Preview"}</strong>
        ${!isStale && pv.expires_at ? `<span class="preview-timer" data-cid="${esc(pv.confirmation_id)}" data-expires-at="${esc(pv.expires_at)}">⏱️</span>` : `<span class="chip-badge neutral">${esc(pv.confirmation_id)}</span>`}
      </div>
      ${itemsHtml}
      <div class="preview-fees">
        <div><span>Subtotal</span><span>₹${pv.subtotal}</span></div>
        <div><span>Delivery fee</span><span>${pv.delivery_fee === 0 ? "FREE" : "₹" + pv.delivery_fee}</span></div>
        <div><span>GST (5%)</span><span>₹${pv.taxes}</span></div>
      </div>
      <div class="preview-total"><span>Total</span><span>₹${pv.total_amount}</span></div>
      <div class="preview-meta">📍 ${esc(pv.delivery_address)} · ETA ~${pv.estimated_eta_minutes} mins · ID: <code>${esc(pv.confirmation_id)}</code></div>
      ${hv ? `<div class="hv-banner">🚨 Above ₹2,000 limit! ${armed ? `<strong>Final check:</strong> click below to explicitly confirm placing <strong>₹${pv.total_amount}</strong>.` : "A second explicit confirmation is required before placing this order."}</div>` : ""}
      ${pv.over_budget && !hv ? `<div class="hv-banner">💰 This total exceeds your default budget of ₹${pv.user_budget}.</div>` : ""}
      <div class="preview-actions">${actionsHtml}</div>
    </div>`;
}

window.armHighValue = (cid) => {
  state.hvArmedCid = cid;
  renderChatMessages();
};

window.confirmHighValue = (cid, total) => {
  state.hvArmedCid = "";
  sendChat(`Yes, I explicitly confirm placing this high-value order of ₹${total} with confirmation id ${cid}.`);
};

function refreshCartUI() {
  const c = state.cart || { item_count: 0, items: [], subtotal: 0, delivery_fee: 0, taxes: 0, total_amount: 0, user_budget: 500, warnings: [] };
  const head = $("cartHeadCount");
  if (head) head.textContent = `(${c.item_count || 0})`;
  const mText = $("mobileCartText");
  if (mText) mText.textContent = `🛒 ${c.item_count || 0} item${c.item_count === 1 ? "" : "s"} · ₹${c.total_amount || 0}`;

  const body = $("cartBody");
  const bill = $("cartBill");
  if (!body || !bill) return;

  if (!c.items || !c.items.length) {
    body.innerHTML = `<div class="empty-box" style="border:none;padding:30px 10px;"><div class="big">🛒</div><h3>Your cart is empty</h3><p>Add dishes from a menu or ask Genie to build a safe meal.</p></div>`;
    bill.innerHTML = "";
    return;
  }

  body.innerHTML = c.items
    .map(
      (i) => `
      <div class="cart-item">
        <div class="cart-item-top">
          <span style="display:flex;align-items:center;gap:6px;"><span class="diet-mark ${dietMarkClass(i.veg_type)}"></span>${esc(i.name)}</span>
          <span>₹${i.line_total}</span>
        </div>
        <div class="cart-item-sub">${esc(i.restaurant_name)} · ${spiceIcons(i.spice_level)} · ~${i.estimated_eta_minutes}m</div>
        <div class="row-between">
          <span style="font-size:12px;color:var(--muted);font-weight:700;">₹${i.unit_price} each</span>
          <div class="qty-box">
            <button type="button" onclick="changeCartQty('${esc(i.dish_id)}', ${i.quantity - 1})" aria-label="Decrease quantity">−</button>
            <span>${i.quantity}</span>
            <button type="button" onclick="changeCartQty('${esc(i.dish_id)}', ${i.quantity + 1})" aria-label="Increase quantity">+</button>
          </div>
        </div>
      </div>`
    )
    .join("");

  const pct = c.user_budget ? Math.min(100, Math.round((c.total_amount / c.user_budget) * 100)) : 0;
  bill.innerHTML = `
    <div class="bill-row"><span>Subtotal</span><span>₹${c.subtotal}</span></div>
    <div class="bill-row"><span>Delivery</span><span>${c.delivery_fee === 0 ? "FREE" : "₹" + c.delivery_fee}</span></div>
    <div class="bill-row"><span>GST (5%)</span><span>₹${c.taxes}</span></div>
    <div class="bill-row total"><span>Total</span><span>₹${c.total_amount}</span></div>
    <div class="budget-track"><div class="budget-fill ${c.over_budget ? "over" : ""}" style="width:${pct}%"></div></div>
    <div style="font-size:11.5px;color:var(--muted);font-weight:700;margin-top:4px;">Budget: ₹${c.total_amount} / ₹${c.user_budget} · ETA ~${c.estimated_eta_minutes}m</div>
    ${(c.warnings || []).map((w) => `<div class="hv-banner" style="padding:7px 10px;margin-top:8px;">⚠️ ${esc(w)}</div>`).join("")}
    <button class="btn btn-primary" style="width:100%;margin-top:12px;" onclick="toggleCartSheet(false);sendChat('preview my order')">Preview &amp; Confirm →</button>
  `;
}

window.changeCartQty = async (dishId, qty) => {
  if (state.cartLock) return;
  state.cartLock = true;
  document.querySelectorAll(".qty-box button").forEach((b) => (b.disabled = true));
  try {
    const res = await api(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: "PATCH",
      body: JSON.stringify({ quantity: Math.max(0, qty) }),
    });
    if (res.ok) state.cart = res.data;
    else toast(res.data?.error || "Could not update cart.", "err");
    refreshCartUI();
  } finally {
    state.cartLock = false;
  }
};

window.clearCart = async () => {
  const res = await api("/api/cart", { method: "DELETE" });
  if (res.ok) {
    state.cart = res.data;
    refreshCartUI();
    toast("Cart cleared");
  }
};

window.toggleCartSheet = (open) => {
  $("cartPanel")?.classList.toggle("sheet-open", open);
  $("cartBackdrop")?.classList.toggle("open", open);
};

window.newChatSession = () => {
  state.sessionId = "sess_" + Math.random().toString(36).slice(2, 9);
  localStorage.setItem("twiggy_session", state.sessionId);
  state.messages = [];
  state.hvArmedCid = "";
  renderChatMessages();
};

function speakText(text) {
  if (!state.speakReplies || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utt = new SpeechSynthesisUtterance(String(text || "").replace(/[*`#]/g, "").slice(0, 380));
  utt.lang = "en-IN";
  utt.rate = 1.04;
  window.speechSynthesis.speak(utt);
}

window.toggleSpeak = () => {
  state.speakReplies = !state.speakReplies;
  const btn = $("btnSpeak");
  if (btn) btn.textContent = state.speakReplies ? "🔊" : "🔇";
};

async function sendChat(override = null) {
  if (state.sending || !state.token) return;
  const input = $("chatInput");
  const text = (override ?? input?.value ?? "").trim();
  if (!text) return;
  if (!override && input) input.value = "";

  state.sending = true;
  const sendBtn = $("btnChatSend");
  if (sendBtn) sendBtn.disabled = true;

  state.messages.push({ role: "user", content: text });
  const assistantMsg = { role: "assistant", content: "", tool_trace: [], preview_card: null, typing: true };
  state.messages.push(assistantMsg);
  renderChatMessages();

  try {
    const resp = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${state.token}` },
      body: JSON.stringify({ message: text, session_id: state.sessionId, language: state.language }),
    });
    if (!resp.ok) {
      assistantMsg.typing = false;
      assistantMsg.content = `Error ${resp.status}: Please check your login and try again.`;
      renderChatMessages();
      return;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() || "";

      for (const chunk of chunks) {
        let evType = "message";
        let dataStr = "";
        for (const line of chunk.split("\n")) {
          if (line.startsWith("event:")) evType = line.slice(6).trim();
          if (line.startsWith("data:")) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        const payload = JSON.parse(dataStr);

        if (evType === "tool") {
          assistantMsg.tool_trace.push(payload);
          if (["add_to_cart", "update_cart_item", "clear_cart", "place_order"].includes(payload.tool)) loadCart();
          if (["place_order", "cancel_order"].includes(payload.tool)) loadOrders();
          renderChatMessages();
        } else if (evType === "preview") {
          assistantMsg.preview_card = payload;
          state.hvArmedCid = "";
          renderChatMessages();
        } else if (evType === "delta") {
          assistantMsg.typing = false;
          assistantMsg.content += payload.text;
          renderChatMessages();
        } else if (evType === "done") {
          assistantMsg.typing = false;
          if (payload.reply && !assistantMsg.content) assistantMsg.content = payload.reply;
          renderChatMessages();
          speakText(assistantMsg.content);
          loadCart();
          loadOrders();
          loadContextAndMemory();
        } else if (evType === "error") {
          assistantMsg.typing = false;
          assistantMsg.content = "Sorry, something went wrong. Please try again.";
          renderChatMessages();
        }
      }
    }
  } catch (err) {
    assistantMsg.typing = false;
    assistantMsg.content = "Could not reach the server. Please check your connection and try again.";
    renderChatMessages();
  } finally {
    state.sending = false;
    const b = $("btnChatSend");
    if (b) b.disabled = false;
  }
}
window.sendChat = sendChat;

// ===================== PAGE 4: ORDERS =====================
function renderOrdersPage(root) {
  if (!state.user) {
    root.innerHTML = `<div class="container"><div class="auth-invite"><h3>Sign in to track your orders</h3><p>Live SSE updates show every stage from Placed to Delivered.</p><button class="btn btn-primary" onclick="demoLogin()">⚡ Try Instant Demo</button></div></div>`;
    return;
  }
  root.innerHTML = `
    <div class="container">
      <div class="section-head">
        <div>
          <h2>Your Orders</h2>
          <p>Live status timeline updates automatically over Server-Sent Events.</p>
        </div>
        <button class="btn btn-sm" onclick="loadOrders()">Refresh</button>
      </div>
      <div id="ordersListWrap"></div>
    </div>`;
  renderOrdersList();
  loadOrders();
}

function renderOrdersList() {
  const wrap = $("ordersListWrap");
  if (!wrap) return;
  if (state.ordersLoading && !state.orders.length) {
    wrap.innerHTML = `<div class="skeleton" style="height:170px;margin-bottom:14px;"></div><div class="skeleton" style="height:170px;"></div>`;
    return;
  }
  if (state.ordersError) {
    wrap.innerHTML = `<div class="error-box">${esc(state.ordersError)}</div>`;
    return;
  }
  if (!state.orders.length) {
    wrap.innerHTML = `<div class="empty-box"><div class="big">📦</div><h3>No orders yet</h3><p>Ask Genie for something tasty and track it live right here.</p><button class="btn btn-primary" onclick="navigate('chat')">Open Genie Chat</button></div>`;
    return;
  }

  wrap.innerHTML = state.orders
    .map((o) => {
      const idx = STAGE_ORDER.indexOf(o.status);
      const isCancelled = o.status === "CANCELLED";
      const isDelivered = o.status === "DELIVERED";
      const badgeCls = isDelivered ? "veg" : isCancelled ? "nonveg" : "orange";
      const itemsText = (o.items || []).map((i) => `${i.quantity}× ${esc(i.name)}`).join(", ");
      return `
        <article class="order-card" id="ord-card-${esc(o.order_id)}">
          <div class="order-head">
            <div>
              <h3>${esc(o.order_id)} · ${esc(o.restaurant_name)}</h3>
              <div style="font-size:13px;color:var(--muted);font-weight:600;">${itemsText}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="chip-badge ${badgeCls}">${esc(o.status.replace(/_/g, " "))}</span>
              <strong>₹${o.total_amount}</strong>
            </div>
          </div>
          ${
            isCancelled
              ? `<div class="error-box" style="margin:14px 0 8px;">Order cancelled.</div>`
              : `<div class="timeline">${STAGE_ORDER.map(
                  (_, i) => `
                  <div class="tl-step ${isDelivered || i < idx ? "done" : i === idx ? "active" : ""}">
                    <div class="tl-bar"></div>
                    <div class="tl-label">${STAGE_LABELS[i]}</div>
                  </div>`
                ).join("")}</div>`
          }
          <div class="row-between" style="margin-top:12px;flex-wrap:wrap;">
            <span style="font-size:12.5px;color:var(--muted);font-weight:600;">📍 ${esc(o.delivery_address)} · ETA ~${o.eta_minutes}m · ${esc(o.payment_method)}</span>
            ${o.cancellable ? `<button class="btn btn-sm btn-danger" onclick="cancelOrder('${esc(o.order_id)}')">Cancel Order</button>` : ""}
          </div>
        </article>`;
    })
    .join("");
}

function attachOrderStream(orderId) {
  if (!state.token) return;
  const es = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/stream?token=${encodeURIComponent(state.token)}`);
  state.activeStreams[orderId] = es;
  es.addEventListener("status", (ev) => {
    const data = JSON.parse(ev.data);
    const i = state.orders.findIndex((o) => o.order_id === data.order_id);
    if (i >= 0) state.orders[i] = data;
    else state.orders.unshift(data);
    renderHeader();
    if (state.route === "orders") renderOrdersList();
  });
  es.addEventListener("done", (ev) => {
    const data = JSON.parse(ev.data);
    const i = state.orders.findIndex((o) => o.order_id === data.order_id);
    if (i >= 0) state.orders[i] = data;
    es.close();
    delete state.activeStreams[orderId];
    renderHeader();
    if (state.route === "orders") renderOrdersList();
  });
  es.onerror = () => {
    es.close();
    delete state.activeStreams[orderId];
  };
}

window.cancelOrder = async (orderId) => {
  const res = await api(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: "POST",
    body: JSON.stringify({ reason: "Cancelled by user" }),
  });
  if (res.ok) {
    toast(`Order ${orderId} cancelled`, "ok");
    loadOrders();
  } else {
    toast(res.data?.detail || "Could not cancel order.", "err");
  }
};

// ===================== PAGE 5: AUTH & PROFILE =====================
function renderProfilePage(root) {
  if (!state.user) {
    renderAuthPage(root);
    return;
  }
  const u = state.user;
  root.innerHTML = `
    <div class="container" style="max-width:740px;">
      <div class="section-head">
        <div>
          <h2>Profile &amp; Safety Guardrails</h2>
          <p>These preferences are enforced in server code across the web app and every MCP client.</p>
        </div>
        <button class="btn btn-sm btn-danger" onclick="logout()">Log out</button>
      </div>
      <div class="page-card">
        <form onsubmit="saveProfile(event)">
          <div class="form-grid">
            <div class="field"><label for="pfName">Full name</label><input id="pfName" value="${esc(u.name)}" required /></div>
            <div class="field"><label for="pfCity">City</label>
              <select id="pfCity">${CITIES.map((c) => `<option ${c === u.city ? "selected" : ""}>${c}</option>`).join("")}</select>
            </div>
          </div>
          <div class="field"><label for="pfAddress">Delivery address</label><input id="pfAddress" value="${esc(u.address)}" required /></div>
          <div class="form-grid">
            <div class="field"><label for="pfDiet">Diet</label>
              <select id="pfDiet">
                <option value="veg" ${u.diet === "veg" ? "selected" : ""}>Veg</option>
                <option value="jain" ${u.diet === "jain" ? "selected" : ""}>Jain</option>
                <option value="eggetarian" ${u.diet === "eggetarian" ? "selected" : ""}>Eggetarian</option>
                <option value="nonveg" ${u.diet === "nonveg" ? "selected" : ""}>Non-Veg</option>
              </select>
            </div>
            <div class="field"><label for="pfBudget">Default budget (₹)</label><input id="pfBudget" type="number" min="50" max="50000" value="${esc(u.budget)}" required /></div>
          </div>
          <div class="field">
            <label>Allergens (hard-blocked on server)</label>
            <div class="allergen-grid" id="pfAllergens">
              ${ALLERGENS.map((a) => `<label class="check-chip"><input type="checkbox" value="${a}" ${(u.allergens || []).includes(a) ? "checked" : ""} /> ${a.replace("_", " ")}</label>`).join("")}
            </div>
          </div>
          <div style="display:flex;gap:10px;margin-top:8px;">
            <button type="submit" class="btn btn-primary">Save changes</button>
            <button type="button" class="btn" onclick="navigate('home')">Back to Home</button>
          </div>
        </form>
      </div>
    </div>`;
}

window.saveProfile = async (e) => {
  e.preventDefault();
  const allergens = [...document.querySelectorAll("#pfAllergens input:checked")].map((i) => i.value);
  const res = await api("/api/profile", {
    method: "PATCH",
    body: JSON.stringify({
      name: $("pfName").value.trim(),
      city: $("pfCity").value,
      address: $("pfAddress").value.trim(),
      diet: $("pfDiet").value,
      budget: Number($("pfBudget").value) || 500,
      allergens,
    }),
  });
  if (!res.ok) {
    toast(res.data?.detail || "Could not save profile.", "err");
    return;
  }
  state.user = res.data.user;
  state.selectedCity = state.user.city;
  renderHeader();
  toast("Profile & safety guardrails updated!", "ok");
  await Promise.all([loadCart(), loadContextAndMemory()]);
};

function renderAuthPage(root) {
  root.innerHTML = `<div class="container" style="max-width:490px;padding-top:42px;"><div class="page-card">${buildAuthFormHtml("login", false)}</div></div>`;
}

function buildAuthFormHtml(mode = "login", isModal = true) {
  const closeBtn = isModal ? `<button class="btn btn-sm" onclick="closeAuthModal()">✕</button>` : "";
  return `
    <div class="row-between" style="margin-bottom:6px;">
      <h2 style="margin:0;font-size:24px;font-weight:900;">Welcome to Twiggy Genie</h2>
      ${closeBtn}
    </div>
    <p style="margin:0 0 18px;color:var(--muted);font-size:14px;">Sign in or create an account to save your diet, allergens, and budget.</p>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:16px;">
      <button class="btn btn-sm ${mode === "login" ? "btn-primary" : ""}" onclick="switchAuthTab('login', ${isModal})">Log in</button>
      <button class="btn btn-sm ${mode === "signup" ? "btn-primary" : ""}" onclick="switchAuthTab('signup', ${isModal})">Sign up</button>
    </div>
    <div id="authFormError" class="error-box hidden"></div>
    ${
      mode === "login"
        ? `<form onsubmit="submitLogin(event)">
            <div class="field"><label>Email</label><input id="liEmail" type="email" value="demo@twiggy.ai" required /></div>
            <div class="field"><label>Password</label><input id="liPass" type="password" value="demo1234" required /></div>
            <button type="submit" class="btn btn-primary" style="width:100%;">Log in</button>
          </form>`
        : `<form onsubmit="submitSignup(event)">
            <div class="field"><label>Name</label><input id="suName" required placeholder="Riya Sharma" /></div>
            <div class="field"><label>Email</label><input id="suEmail" type="email" required placeholder="riya@example.com" /></div>
            <div class="field"><label>Password (min 6 chars)</label><input id="suPass" type="password" minlength="6" required /></div>
            <div class="form-grid">
              <div class="field"><label>City</label><select id="suCity">${CITIES.map((c) => `<option>${c}</option>`).join("")}</select></div>
              <div class="field"><label>Diet</label><select id="suDiet"><option value="veg">Veg</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option><option value="nonveg">Non-Veg</option></select></div>
            </div>
            <div class="field"><label>Address</label><input id="suAddress" placeholder="Indiranagar, Bengaluru" /></div>
            <div class="field"><label>Default budget (₹)</label><input id="suBudget" type="number" value="500" min="50" /></div>
            <div class="field"><label>Allergens</label><div class="allergen-grid" id="suAllergens">${ALLERGENS.map((a) => `<label class="check-chip"><input type="checkbox" value="${a}" /> ${a.replace("_", " ")}</label>`).join("")}</div></div>
            <button type="submit" class="btn btn-primary" style="width:100%;">Create account</button>
          </form>`
    }
    <div style="border-top:1px solid var(--border);margin-top:16px;padding-top:14px;">
      <button type="button" class="btn btn-veg" style="width:100%;" onclick="demoLogin()">⚡ Try Instant Demo (Veg · No peanut · ₹500)</button>
    </div>`;
}

window.openAuthModal = (mode = "login") => {
  $("authModalContent").innerHTML = buildAuthFormHtml(mode, true);
  $("authModal").classList.remove("hidden");
};
window.closeAuthModal = () => $("authModal").classList.add("hidden");
window.switchAuthTab = (mode, isModal) => {
  if (isModal) $("authModalContent").innerHTML = buildAuthFormHtml(mode, true);
  else $("appMain").innerHTML = `<div class="container" style="max-width:490px;padding-top:42px;"><div class="page-card">${buildAuthFormHtml(mode, false)}</div></div>`;
};
window.onProfileClick = () => {
  if (state.user) navigate("profile");
  else openAuthModal("login");
};

window.submitLogin = async (e) => {
  e.preventDefault();
  const res = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email: $("liEmail").value, password: $("liPass").value }) });
  if (!res.ok) {
    const err = $("authFormError");
    if (err) { err.textContent = res.data?.detail || "Invalid credentials."; err.classList.remove("hidden"); }
    return;
  }
  await completeAuth(res.data.token, res.data.user);
};

window.submitSignup = async (e) => {
  e.preventDefault();
  const allergens = [...document.querySelectorAll("#suAllergens input:checked")].map((i) => i.value);
  const res = await api("/api/auth/signup", {
    method: "POST",
    body: JSON.stringify({
      name: $("suName").value.trim(),
      email: $("suEmail").value.trim(),
      password: $("suPass").value,
      city: $("suCity").value,
      diet: $("suDiet").value,
      address: $("suAddress").value.trim() || undefined,
      budget: Number($("suBudget").value) || 500,
      allergens,
    }),
  });
  if (!res.ok) {
    const err = $("authFormError");
    if (err) { err.textContent = res.data?.detail || "Signup failed."; err.classList.remove("hidden"); }
    return;
  }
  await completeAuth(res.data.token, res.data.user);
};

window.demoLogin = async () => {
  const res = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "demo@twiggy.ai", password: "demo1234" }) });
  if (!res.ok) {
    toast("Demo login failed — is the backend running?", "err");
    return;
  }
  await completeAuth(res.data.token, res.data.user);
};

async function completeAuth(token, user) {
  state.token = token;
  state.user = user;
  state.selectedCity = user.city || "Bengaluru";
  localStorage.setItem("twiggy_token", token);
  closeAuthModal();
  toast(`Welcome, ${user.name}!`, "ok");
  await Promise.all([loadCart(), loadOrders(), loadContextAndMemory(), loadChatHistory()]);
  if (state.route === "auth") navigate("home");
  else {
    renderHeader();
    renderRoute();
    if (state.route === "home") loadRestaurants();
  }
}

window.logout = () => {
  state.token = "";
  state.user = null;
  state.restaurants = [];
  state.orders = [];
  state.messages = [];
  state.context = null;
  state.memory = null;
  state.cart = { item_count: 0, items: [], subtotal: 0, delivery_fee: 0, taxes: 0, total_amount: 0, user_budget: 500, warnings: [] };
  Object.values(state.activeStreams).forEach((s) => s.close());
  state.activeStreams = {};
  localStorage.removeItem("twiggy_token");
  toast("Signed out");
  navigate("home");
};

// ===================== PAGE 6: MCP PAGE =====================
function renderMcpPage(root) {
  const origin = window.location.origin;
  const mcpUrl = `${origin}/mcp`;
  const realTok = state.token || "<YOUR_BEARER_TOKEN>";
  const displayTok = state.token
    ? (state.revealToken ? state.token : state.token.slice(0, 10) + "••••••••••••••••••••")
    : "<YOUR_BEARER_TOKEN>";
  const shownTok = state.token ? displayTok : "Sign in to view your personal token";
  const displayConfigJson = JSON.stringify(
    { mcpServers: { twiggy: { url: mcpUrl, headers: { Authorization: `Bearer ${displayTok}` } } } },
    null,
    2
  );
  const copyConfigJson = JSON.stringify(
    { mcpServers: { twiggy: { url: mcpUrl, headers: { Authorization: `Bearer ${realTok}` } } } },
    null,
    2
  );
  const evalCurl = `curl -X POST ${origin}/api/eval/token \\\n  -H "Content-Type: application/json" \\\n  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`;

  root.innerHTML = `
    <div class="container">
      <div class="section-head">
        <div>
          <h2>Connect any AI Assistant over MCP</h2>
          <p>Remote Streamable HTTP server authenticated per user — the exact same tools Genie uses.</p>
        </div>
        ${state.user ? "" : `<button class="btn btn-sm btn-primary" onclick="demoLogin()">⚡ Sign in for your token</button>`}
      </div>

      <div class="mcp-grid">
        <div class="page-card">
          <div class="field">
            <label>1. Streamable HTTP Endpoint URL</label>
            <div class="row-between">
              <div class="code-block" style="flex:1;">${esc(mcpUrl)}</div>
              <button class="btn btn-sm btn-primary" onclick="copyText('${esc(mcpUrl)}', 'Endpoint copied!')">Copy</button>
            </div>
          </div>

          <div class="field">
            <label>2. Your Per-User Bearer Token</label>
            <div class="row-between">
              <div class="code-block" style="flex:1;">${esc(shownTok)}</div>
              ${state.token ? `<button class="btn btn-sm" onclick="state.revealToken=!state.revealToken;renderMcpPage($('appMain'))">${state.revealToken ? "Hide" : "Reveal"}</button><button class="btn btn-sm btn-primary" onclick="copyText(state.token, 'Token copied!')">Copy</button>` : ""}
            </div>
          </div>

          <div class="field">
            <label>3. Claude Desktop / Cursor / MCP Client Config</label>
            <div class="code-block">${esc(displayConfigJson)}</div>
            <button class="btn btn-sm btn-soft" style="margin-top:8px;" onclick="copyText(${JSON.stringify(copyConfigJson)}, 'Config JSON copied!')">Copy JSON config</button>
          </div>

          <div class="field">
            <label>4. Automated Grader Eval Token Endpoint</label>
            <div class="code-block">${esc(evalCurl)}</div>
          </div>
        </div>

        <div class="page-card">
          <h3 style="margin:0 0 12px;font-size:19px;font-weight:900;">Quick Setup Steps</h3>
          <ol style="padding-left:18px;color:var(--muted);font-weight:600;line-height:1.8;margin:0 0 20px;">
            <li>Copy your endpoint URL and bearer token on the left.</li>
            <li>Open <strong>MCP Inspector</strong>, <strong>Cursor</strong>, or <strong>Claude Desktop</strong>.</li>
            <li>Choose transport <strong>Streamable HTTP</strong> and paste <code>${esc(mcpUrl)}</code>.</li>
            <li>Add header <code>Authorization: Bearer &lt;token&gt;</code>.</li>
            <li>Try <code>get_menu(R001)</code> → <code>add_to_cart(D0001)</code> → <code>preview_order()</code> → <code>place_order(confirmation_id)</code>.</li>
          </ol>

          <h3 style="margin:0 0 8px;font-size:17px;font-weight:900;">Exposed MCP Tools</h3>
          <table class="tool-table">
            <thead><tr><th>Tool</th><th>Purpose</th></tr></thead>
            <tbody>
              <tr><td><code>search_restaurants</code></td><td>Filter by city, cuisine, diet, price, spice, ETA</td></tr>
              <tr><td><code>get_menu</code></td><td>Menu with allergens &amp; safety warnings</td></tr>
              <tr><td><code>add_to_cart</code></td><td>Hard-blocks closed kitchens, diet &amp; allergens</td></tr>
              <tr><td><code>view_cart</code></td><td>Server totals, ETA &amp; &gt;₹2,000 warning</td></tr>
              <tr><td><code>preview_order</code></td><td>Returns single-use <code>confirmation_id</code></td></tr>
              <tr><td><code>place_order</code></td><td>Requires valid unexpired <code>confirmation_id</code></td></tr>
              <tr><td><code>track_order</code></td><td>Live simulated lifecycle status</td></tr>
              <tr><td><code>cancel_order</code></td><td>Cancel before out for delivery</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>`;
}

window.copyText = (txt, label = "Copied!") => {
  navigator.clipboard.writeText(txt).then(() => toast(label, "ok"));
};

// ===================== DEMO SCENARIOS DRAWER =====================
function renderDemoDrawerItems() {
  const el = $("demoScenariosList");
  if (!el) return;
  el.innerHTML = DEMO_SCENARIOS.map(
    (s, i) => `
      <button class="scenario-card" onclick="runDemoScenario(${i})">
        <strong>${esc(s.title)}</strong>
        <span>${esc(s.desc)}</span>
      </button>`
  ).join("");
}

window.openDrawer = () => $("demoDrawer").classList.remove("hidden");
window.closeDrawer = () => $("demoDrawer").classList.add("hidden");

window.runDemoScenario = async (idx) => {
  const sc = DEMO_SCENARIOS[idx];
  closeDrawer();
  if (!sc) return;
  if (!state.user) await demoLogin();
  if (sc.action === "menu") navigate("menu", sc.restaurantId);
  else askGenieAndGo(sc.prompt, sc.lang || "");
};

// ===================== VOICE (AUTO-SILENCE, LIVE PREVIEW, AI TRANSCRIPTION + FALLBACK) =====================
const VOICE_CONFIG = {
  SILENCE_STOP_MS: 1500,        // Auto-stop after 1.5s of continuous silence once speech starts
  NO_SPEECH_TIMEOUT_MS: 6000,   // Stop and notify if nothing heard for 6s
  MAX_RECORD_MS: 30000,         // Safety ceiling per single utterance
  CALIBRATION_MS: 320,          // Initial ambient noise floor calibration window
  MONITOR_INTERVAL_MS: 80,      // Runs reliably even if tab drops rAF frames
  SPEECH_MIN_THRESHOLD: 0.032,  // Minimum RMS to count as speech (ignores soft fans/hiss)
  NOISE_MULTIPLIER: 2.6,        // Threshold = ambientNoise * NOISE_MULTIPLIER (no low cap)
  CONTINUE_RATIO: 0.72,         // Lower hysteresis threshold while speaking
  MIN_SPEECH_FRAMES: 3,         // Ignore tiny clicks/coughs (~240ms of energy)
  MIN_AUDIO_BYTES: 400,         // Guard against empty/corrupt recordings
};

let voiceSeq = 0;
const voiceState = {
  session: null,      // Active VoiceSession object (unique id, sent/cancelled/stopping guards)
  statusEl: null,
};

function _createVoiceSession(inputId, autoSend) {
  const inp = $(inputId);
  return {
    id: ++voiceSeq,
    inputId,
    autoSend,
    originalValue: inp ? inp.value : "",
    phase: "listening",         // "idle" | "listening" | "processing"
    startedAt: Date.now(),
    lastSpeechAt: 0,
    hasSpoken: false,
    speechFrames: 0,
    noiseSamples: [],
    noiseFloor: 0.008,
    calibrated: false,
    stopping: false,
    cancelled: false,
    sent: false,
    liveText: "",
    previewFinal: "",
    recorder: null,
    stream: null,
    chunks: [],
    recMime: "",
    previewRec: null,
    fallbackRec: null,
    audioCtx: null,
    analyser: null,
    timerId: null,
    monitorId: null,
    rafId: null,
  };
}

function _isCurrentSession(session) {
  return Boolean(session && voiceState.session && voiceState.session.id === session.id);
}

function _pickAudioMime() {
  if (!window.MediaRecorder || typeof MediaRecorder.isTypeSupported !== "function") return "";
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/ogg",
    "audio/mp4",
  ];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) || "";
}

function _mimeToExt(mime) {
  const m = String(mime || "").toLowerCase();
  if (m.includes("ogg")) return "ogg";
  if (m.includes("mp4") || m.includes("m4a")) return "mp4";
  if (m.includes("wav")) return "wav";
  return "webm";
}

function _setMicVisual(phase) {
  const micBtns = document.querySelectorAll(".mic-btn");
  micBtns.forEach((b) => {
    b.classList.toggle("recording", phase === "listening");
    b.classList.toggle("transcribing", phase === "processing");
    b.disabled = phase === "processing";
    if (phase === "listening") {
      b.textContent = "⏹";
      b.title = "Listening — tap to finish early";
    } else if (phase === "processing") {
      b.textContent = "⏳";
      b.title = "Processing…";
    } else {
      b.textContent = "🎤";
      b.title = "Voice order";
    }
  });
}

function _formatElapsed(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = String(totalSec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function _removeVoiceBar() {
  if (voiceState.statusEl) {
    voiceState.statusEl.remove();
    voiceState.statusEl = null;
  }
}

function _showVoiceBar(inputId, phase, label, elapsedMs = 0) {
  _removeVoiceBar();
  const inp = $(inputId);
  const anchor = inp?.closest(".hero-search-row") || inp?.closest(".chat-composer") || inp?.parentElement;
  if (!anchor || !anchor.parentElement) return;

  const isListening = phase === "listening";
  const bar = document.createElement("div");
  bar.className = `voice-status-bar ${isListening ? "is-recording" : "is-transcribing"}`;
  bar.setAttribute("role", "status");
  bar.setAttribute("aria-live", "polite");
  bar.dataset.phase = phase;

  const timerHtml = `<span class="voice-timer" id="voiceTimer">${_formatElapsed(elapsedMs)}</span>`;
  const controls = isListening
    ? `${timerHtml}
       <button type="button" class="voice-chip-btn voice-chip-done" onclick="stopVoice()">Done</button>
       <button type="button" class="voice-chip-btn voice-chip-cancel" onclick="cancelVoice()" aria-label="Cancel recording">Cancel</button>`
    : timerHtml;

  bar.innerHTML = `
    ${isListening ? `<span class="voice-dot" aria-hidden="true"></span>` : ""}
    <span class="voice-eq" id="voiceEq" aria-hidden="true"><span></span><span></span><span></span><span></span></span>
    <span>${esc(label)}</span>
    ${controls}
  `;

  if (anchor.classList.contains("hero-search-row")) {
    const wrap = document.createElement("div");
    wrap.style.textAlign = "center";
    wrap.appendChild(bar);
    anchor.insertAdjacentElement("afterend", wrap);
    voiceState.statusEl = wrap;
  } else {
    anchor.insertAdjacentElement("afterend", bar);
    voiceState.statusEl = bar;
  }
}

function _setVoicePhase(session, phase, label) {
  if (!_isCurrentSession(session)) return;
  session.phase = phase;
  _setMicVisual(phase);
  if (phase === "idle") {
    _removeVoiceBar();
  } else {
    const elapsed = Date.now() - session.startedAt;
    _showVoiceBar(session.inputId, phase, label, elapsed);
  }
}

function _startTimerTick(session) {
  if (session.timerId) clearInterval(session.timerId);
  session.timerId = setInterval(() => {
    if (!_isCurrentSession(session)) return;
    const t = $("voiceTimer");
    if (t) t.textContent = _formatElapsed(Date.now() - session.startedAt);
  }, 200);
}

function _cleanupSessionMedia(session) {
  if (!session) return;
  if (session.timerId) { clearInterval(session.timerId); session.timerId = null; }
  if (session.monitorId) { clearInterval(session.monitorId); session.monitorId = null; }
  if (session.rafId) { cancelAnimationFrame(session.rafId); session.rafId = null; }
  if (session.previewRec) {
    try { session.previewRec.abort(); } catch (_) {}
    session.previewRec = null;
  }
  if (session.audioCtx) {
    session.audioCtx.close().catch(() => {});
    session.audioCtx = null;
  }
  session.analyser = null;
  if (session.stream) {
    session.stream.getTracks().forEach((t) => t.stop());
    session.stream = null;
  }
}

function _endSessionToIdle(session) {
  _cleanupSessionMedia(session);
  if (_isCurrentSession(session)) {
    voiceState.session = null;
    _setMicVisual("idle");
    _removeVoiceBar();
  }
}

function _explainMicError(err) {
  const name = err?.name || "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Microphone access denied. Click the lock/mic icon in your browser address bar and allow mic access.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No microphone found. Please connect a mic and try again.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "Microphone is busy in another app. Close it and try again.";
  }
  if (name === "TypeError" || name === "SecurityError") {
    return "This browser or connection does not allow microphone access.";
  }
  return "Could not start the microphone. Please check your browser settings.";
}

function _sendVoiceOnce(session, transcript) {
  if (!_isCurrentSession(session) || session.cancelled || session.sent) return;
  const clean = String(transcript || "").trim();
  if (!clean) {
    toast("I didn't hear anything", "err");
    return;
  }
  session.sent = true;
  const inp = $(session.inputId);
  if (inp) inp.value = clean;
  toast(`Heard: "${clean.length > 52 ? clean.slice(0, 52) + "…" : clean}"`);

  if (!session.autoSend) return;
  // Exact same paths as typed input — keeps confirmation & safety guardrails intact.
  if (session.inputId === "chatInput" && state.route === "chat" && state.token) {
    if (inp) inp.value = "";
    sendChat(clean);
  } else {
    askGenieAndGo(clean);
  }
}

function _computeRms(analyser, buf) {
  analyser.getByteTimeDomainData(buf);
  let sumSq = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - 128) / 128;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / buf.length);
}

function _updateVisualizer(session, analyser, freqBuf) {
  const eq = $("voiceEq");
  if (!eq || !analyser) return;
  analyser.getByteFrequencyData(freqBuf);
  const bars = eq.querySelectorAll("span");
  const idxs = [2, 6, 12, 20];
  bars.forEach((b, i) => {
    const v = (freqBuf[idxs[i]] || 0) / 255;
    b.style.height = `${Math.round(5 + v * 13)}px`;
  });
}

function _startAudioAnalysisAndSilenceDetection(session, stream) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      // No Web Audio: still enforce the 6s no-speech & max-record safety timeouts
      session.monitorId = setInterval(() => {
        if (!_isCurrentSession(session) || session.stopping || session.cancelled) return;
        const elapsed = Date.now() - session.startedAt;
        if (!session.hasSpoken && elapsed >= VOICE_CONFIG.NO_SPEECH_TIMEOUT_MS) {
          _abortNoSpeech(session);
        } else if (session.hasSpoken && Date.now() - session.lastSpeechAt >= VOICE_CONFIG.SILENCE_STOP_MS) {
          _finishVoice(session);
        } else if (elapsed >= VOICE_CONFIG.MAX_RECORD_MS) {
          _finishVoice(session);
        }
      }, VOICE_CONFIG.MONITOR_INTERVAL_MS);
      return;
    }

    const ctx = new AudioCtx();
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    src.connect(analyser);
    session.audioCtx = ctx;
    session.analyser = analyser;

    const timeBuf = new Uint8Array(analyser.fftSize);
    const freqBuf = new Uint8Array(analyser.frequencyBinCount);

    session.monitorId = setInterval(() => {
      if (!_isCurrentSession(session) || session.stopping || session.cancelled) return;
      const now = Date.now();
      const elapsed = now - session.startedAt;
      const rms = _computeRms(analyser, timeBuf);

      // Estimate ambient noise floor during the first ~320ms (ignoring initial zeroed wake-up buffers)
      // before arming RMS speech detection, so constant noise/fans/tones never false-trigger.
      if (!session.calibrated) {
        if (rms > 0.0005) session.noiseSamples.push(rms);
        if (elapsed >= VOICE_CONFIG.CALIBRATION_MS) {
          if (session.noiseSamples.length >= 2) {
            const sorted = session.noiseSamples.slice().sort((a, b) => a - b);
            const idx = Math.floor(sorted.length * 0.25);
            session.noiseFloor = sorted[idx] || 0.008;
          } else {
            session.noiseFloor = 0.008;
          }
          session.calibrated = true;
        }
        return;
      }

      const startThresh = Math.max(
        VOICE_CONFIG.SPEECH_MIN_THRESHOLD,
        session.noiseFloor * VOICE_CONFIG.NOISE_MULTIPLIER
      );
      const continueThresh = startThresh * VOICE_CONFIG.CONTINUE_RATIO;
      const activeThresh = session.hasSpoken ? continueThresh : startThresh;

      if (rms >= activeThresh) {
        session.speechFrames += 1;
        if (session.hasSpoken || session.speechFrames >= VOICE_CONFIG.MIN_SPEECH_FRAMES) {
          session.hasSpoken = true;
          session.lastSpeechAt = now;
        }
      } else if (!session.hasSpoken) {
        // Decay stray click frames before speech actually begins
        session.speechFrames = Math.max(0, session.speechFrames - 1);
      }

      if (!session.hasSpoken && elapsed >= VOICE_CONFIG.NO_SPEECH_TIMEOUT_MS) {
        _abortNoSpeech(session);
        return;
      }
      if (session.hasSpoken && (now - session.lastSpeechAt) >= VOICE_CONFIG.SILENCE_STOP_MS) {
        _finishVoice(session);
        return;
      }
      if (elapsed >= VOICE_CONFIG.MAX_RECORD_MS) {
        _finishVoice(session);
      }
    }, VOICE_CONFIG.MONITOR_INTERVAL_MS);

    const drawLoop = () => {
      if (!_isCurrentSession(session) || session.phase !== "listening" || !session.analyser) return;
      _updateVisualizer(session, session.analyser, freqBuf);
      session.rafId = requestAnimationFrame(drawLoop);
    };
    drawLoop();
  } catch (_) {
    // Non-fatal: MediaRecorder still records with Done/Cancel & max timer
    session.monitorId = setInterval(() => {
      if (!_isCurrentSession(session) || session.stopping || session.cancelled) return;
      if (Date.now() - session.startedAt >= VOICE_CONFIG.MAX_RECORD_MS) _finishVoice(session);
    }, 250);
  }
}

function _startLivePreview(session) {
  // Best-effort live text preview in the input box while MediaRecorder captures high-quality audio.
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return;
  try {
    const rec = new SR();
    rec.lang = state.language === "hinglish" ? "hi-IN" : "en-IN";
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;

    rec.onresult = (e) => {
      if (!_isCurrentSession(session) || session.cancelled || session.stopping) return;
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const piece = e.results[i][0].transcript;
        if (e.results[i].isFinal) session.previewFinal += piece + " ";
        else interim += piece;
      }
      const combined = (session.previewFinal + interim).trim();
      if (combined) {
        session.liveText = combined;
        session.hasSpoken = true;
        session.lastSpeechAt = Date.now();
        const inp = $(session.inputId);
        if (inp) inp.value = combined;
      }
    };
    // Silently ignore preview recognizer errors so MediaRecorder stays uninterrupted
    rec.onerror = () => {};
    rec.onend = () => {
      if (session.previewRec === rec) session.previewRec = null;
    };
    session.previewRec = rec;
    rec.start();
  } catch (_) {
    session.previewRec = null;
  }
}

function _abortNoSpeech(session) {
  if (!_isCurrentSession(session) || session.stopping || session.cancelled) return;
  session.cancelled = true;
  session.stopping = true;
  const inp = $(session.inputId);
  if (inp && !session.liveText) inp.value = session.originalValue;

  const hadRecorder = session.recorder && session.recorder.state === "recording";
  const hadFallback = Boolean(session.fallbackRec);
  _cleanupSessionMedia(session);
  if (hadRecorder) {
    try { session.recorder.stop(); } catch (_) {}
  }
  if (hadFallback) {
    try { session.fallbackRec.abort(); } catch (_) {}
  }
  _endSessionToIdle(session);
  toast("I didn't hear anything", "err");
}

function _finishVoice(session) {
  if (!_isCurrentSession(session) || session.stopping || session.cancelled) return;
  session.stopping = true;

  if (session.previewRec) {
    try { session.previewRec.abort(); } catch (_) {}
    session.previewRec = null;
  }
  if (session.recorder && session.recorder.state === "recording") {
    try { session.recorder.stop(); } catch (_) { _endSessionToIdle(session); }
    return;
  }
  if (session.fallbackRec) {
    try { session.fallbackRec.stop(); } catch (_) { _endSessionToIdle(session); }
    return;
  }
  _endSessionToIdle(session);
}

function _startBrowserSpeechFallback(session) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    _endSessionToIdle(session);
    toast("Voice input isn't supported in this browser. Try Chrome, Edge, or Safari.", "err");
    return;
  }

  const rec = new SR();
  rec.lang = state.language === "hinglish" ? "hi-IN" : "en-IN";
  rec.interimResults = true;
  rec.continuous = true;
  rec.maxAlternatives = 1;

  session.fallbackRec = rec;
  session.startedAt = Date.now();
  _setVoicePhase(session, "listening", "Listening");
  _startTimerTick(session);

  // Silence timer + 6s no-speech timer driven by actual interim/final results
  session.monitorId = setInterval(() => {
    if (!_isCurrentSession(session) || session.stopping || session.cancelled) return;
    const now = Date.now();
    const elapsed = now - session.startedAt;
    if (!session.hasSpoken && elapsed >= VOICE_CONFIG.NO_SPEECH_TIMEOUT_MS) {
      _abortNoSpeech(session);
    } else if (session.hasSpoken && (now - session.lastSpeechAt) >= VOICE_CONFIG.SILENCE_STOP_MS) {
      _finishVoice(session);
    } else if (elapsed >= VOICE_CONFIG.MAX_RECORD_MS) {
      _finishVoice(session);
    }
  }, VOICE_CONFIG.MONITOR_INTERVAL_MS);

  rec.onresult = (e) => {
    if (!_isCurrentSession(session) || session.cancelled) return;
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const piece = e.results[i][0].transcript;
      if (e.results[i].isFinal) session.previewFinal += piece + " ";
      else interim += piece;
    }
    const combined = (session.previewFinal + interim).trim();
    if (combined) {
      session.liveText = combined;
      session.hasSpoken = true;
      session.lastSpeechAt = Date.now();
      const inp = $(session.inputId);
      if (inp) inp.value = combined;
    }
  };
  rec.onerror = (e) => {
    if (!_isCurrentSession(session) || session.cancelled) return;
    const code = e?.error || "";
    if (code === "aborted") return;
    if (code === "not-allowed" || code === "service-not-allowed") {
      session.cancelled = true;
      toast("Microphone access denied. Allow mic access in your browser address bar.", "err");
    } else if (code === "no-speech") {
      if (!session.hasSpoken) {
        session.cancelled = true;
        toast("I didn't hear anything", "err");
      }
    } else if (code === "audio-capture") {
      session.cancelled = true;
      toast("No microphone found on this device.", "err");
    } else if (code === "network") {
      session.cancelled = true;
      toast("Network error while listening. Please check your connection and try again.", "err");
    } else {
      session.cancelled = true;
      toast("Voice capture failed — please try again.", "err");
    }
  };
  rec.onend = () => {
    if (!_isCurrentSession(session)) return;
    session.fallbackRec = null;
    if (session.cancelled) {
      _endSessionToIdle(session);
      return;
    }
    const text = session.liveText.trim();
    if (!text) {
      _endSessionToIdle(session);
      toast("I didn't hear anything", "err");
      return;
    }
    _sendVoiceOnce(session, text);
    _endSessionToIdle(session);
  };

  try {
    rec.start();
  } catch (err) {
    _endSessionToIdle(session);
    toast(_explainMicError(err), "err");
  }
}

async function _uploadAndTranscribe(session, blob, mime) {
  if (!_isCurrentSession(session) || session.cancelled || session.sent) return;
  _setVoicePhase(session, "processing", "Processing");
  _startTimerTick(session);

  try {
    const form = new FormData();
    form.append("audio", blob, `voice.${_mimeToExt(mime)}`);
    form.append("language", state.language || "auto");
    const headers = {};
    if (state.token) headers["Authorization"] = `Bearer ${state.token}`;
    const res = await fetch("/api/voice/transcribe", { method: "POST", headers, body: form });
    if (!_isCurrentSession(session) || session.cancelled || session.sent) return;

    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) {
      const text = String(data.transcript || "").trim() || session.liveText.trim();
      _sendVoiceOnce(session, text);
      _endSessionToIdle(session);
      return;
    }

    if (res.status === 401) {
      _endSessionToIdle(session);
      toast("Please sign in to use voice search.", "err");
      if (typeof openAuthModal === "function") openAuthModal("login");
      return;
    }
    if (res.status === 429) {
      _endSessionToIdle(session);
      toast(data.error || "Too many voice requests. Please wait a moment and try again.", "err");
      return;
    }

    // If server couldn't transcribe (e.g. quota / offline), use our live text if we already heard words!
    if (session.liveText.trim()) {
      _sendVoiceOnce(session, session.liveText.trim());
      _endSessionToIdle(session);
      return;
    }
    if (data.fallback_to_browser && (window.SpeechRecognition || window.webkitSpeechRecognition)) {
      toast(data.error || "Switching to browser mic…");
      session.stopping = false;
      session.hasSpoken = false;
      session.speechFrames = 0;
      _startBrowserSpeechFallback(session);
      return;
    }
    _endSessionToIdle(session);
    toast(data.error || "Could not process voice right now. Please try again.", "err");
  } catch (_) {
    if (!_isCurrentSession(session) || session.cancelled || session.sent) return;
    if (session.liveText.trim()) {
      _sendVoiceOnce(session, session.liveText.trim());
      _endSessionToIdle(session);
      return;
    }
    _endSessionToIdle(session);
    toast("Network error while processing your voice. Check your connection and try again.", "err");
  }
}

window.stopVoice = () => {
  const session = voiceState.session;
  if (!session || session.phase !== "listening") return;
  _finishVoice(session);
};

window.cancelVoice = () => {
  const session = voiceState.session;
  if (!session) return;
  session.cancelled = true;
  session.stopping = true;
  session.sent = true;

  const inp = $(session.inputId);
  if (inp) inp.value = session.originalValue;

  const rec = session.recorder;
  const fRec = session.fallbackRec;
  _cleanupSessionMedia(session);
  if (rec && rec.state === "recording") {
    try { rec.stop(); } catch (_) {}
  }
  if (fRec) {
    try { fRec.abort(); } catch (_) {}
  }
  _endSessionToIdle(session);
};

window.startVoice = async (inputId, autoSend = false) => {
  const current = voiceState.session;
  if (current) {
    if (current.phase === "processing") return;
    window.stopVoice();
    return;
  }

  if (!window.isSecureContext && !["localhost", "127.0.0.1"].includes(location.hostname)) {
    toast("Microphone access requires HTTPS or localhost.", "err");
    return;
  }

  if (!state.token) {
    toast("Please sign in to use voice search.", "err");
    if (typeof openAuthModal === "function") openAuthModal("login");
    return;
  }

  const session = _createVoiceSession(inputId, autoSend);
  voiceState.session = session;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
    if (window.SpeechRecognition || window.webkitSpeechRecognition) {
      _startBrowserSpeechFallback(session);
    } else {
      _endSessionToIdle(session);
      toast("Voice input isn't supported in this browser. Try Chrome, Edge, or Safari.", "err");
    }
    return;
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err) {
    _endSessionToIdle(session);
    toast(_explainMicError(err), "err");
    return;
  }

  // Guard against user pressing Cancel/Escape while permission prompt was open
  if (!_isCurrentSession(session) || session.cancelled) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }

  const mime = _pickAudioMime();
  let recorder;
  try {
    recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  } catch (_) {
    try {
      recorder = new MediaRecorder(stream);
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      _startBrowserSpeechFallback(session);
      return;
    }
  }

  session.stream = stream;
  session.recorder = recorder;
  session.recMime = recorder.mimeType || mime || "audio/webm";
  session.chunks = [];

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) session.chunks.push(ev.data);
  };
  recorder.onerror = () => {
    if (!_isCurrentSession(session)) return;
    _endSessionToIdle(session);
    toast("Recording failed — please try again.", "err");
  };
  recorder.onstop = async () => {
    if (!_isCurrentSession(session)) return;
    const recMime = session.recMime || "audio/webm";
    const chunks = session.chunks.slice();
    session.chunks = [];
    session.recorder = null;
    _cleanupSessionMedia(session);

    if (session.cancelled || session.sent) {
      _endSessionToIdle(session);
      return;
    }
    const blob = new Blob(chunks, { type: recMime });
    if (blob.size < VOICE_CONFIG.MIN_AUDIO_BYTES) {
      if (session.liveText.trim()) {
        _sendVoiceOnce(session, session.liveText.trim());
        _endSessionToIdle(session);
      } else {
        _endSessionToIdle(session);
        toast("I didn't hear anything", "err");
      }
      return;
    }
    await _uploadAndTranscribe(session, blob, recMime);
  };

  session.startedAt = Date.now();
  recorder.start(250);
  _setVoicePhase(session, "listening", "Listening");
  _startTimerTick(session);
  _startAudioAnalysisAndSilenceDetection(session, stream);
  _startLivePreview(session);
};

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && voiceState.session && voiceState.session.phase === "listening") {
    window.cancelVoice();
  }
});

// ===================== GROUP ORDERS MODAL =====================
window.openGroupModal = async (code = "") => {
  $("groupModal").classList.remove("hidden");
  if (code) {
    state.groupCode = code;
    await renderGroupDetails(code);
  } else if (state.groupCode) {
    await renderGroupDetails(state.groupCode);
  } else {
    $("groupBody").innerHTML = `
      <div class="field"><label>Group title</label><input id="grpTitle" value="Team Lunch Feast" /></div>
      <button class="btn btn-primary" style="width:100%;" onclick="createGroup()">Create shareable link</button>`;
  }
};
window.closeGroupModal = () => $("groupModal").classList.add("hidden");

window.createGroup = async () => {
  if (!state.user) {
    openAuthModal("login");
    return;
  }
  const res = await api("/api/group", { method: "POST", body: JSON.stringify({ title: $("grpTitle")?.value || "Group Feast" }) });
  if (!res.ok) { toast("Could not create group order.", "err"); return; }
  state.groupCode = res.data.code;
  renderGroupDetails(res.data.code);
};

async function renderGroupDetails(code) {
  const res = await api(`/api/group/${encodeURIComponent(code)}`);
  if (!res.ok) {
    $("groupBody").innerHTML = `<div class="error-box">Group order not found.</div><button class="btn btn-sm" onclick="state.groupCode='';openGroupModal()">Create a new group</button>`;
    return;
  }
  const g = res.data;
  const link = `${window.location.origin}${g.share_path}`;
  const splits = Object.entries(g.split_by_person || {}).map(([k, v]) => `${esc(k)}: ₹${v}`).join(" · ");
  $("groupBody").innerHTML = `
    <div class="field">
      <label>Shareable link (${esc(g.title)})</label>
      <div class="row-between">
        <div class="code-block" style="flex:1;">${esc(link)}</div>
        <button class="btn btn-sm btn-primary" onclick="copyText('${esc(link)}', 'Group link copied!')">Copy</button>
      </div>
    </div>
    <div style="max-height:180px;overflow-y:auto;margin:10px 0;">
      ${(g.items || []).length
        ? g.items.map((i) => `<div class="preview-line"><span><strong>${esc(i.participant_name)}</strong>: ${i.quantity}× ${esc(i.dish_name)} (${esc(i.dish_id)})</span><span>₹${i.line_total}</span></div>`).join("")
        : `<p style="color:var(--muted);font-size:13px;">No items added yet. Share the link or add a dish ID below.</p>`}
    </div>
    <div style="font-size:12.5px;color:var(--muted);font-weight:700;margin-bottom:10px;">Subtotal: ₹${g.subtotal} ${splits ? "· Split: " + splits : ""}</div>
    <div class="form-grid">
      <input id="grpName" placeholder="Your name" style="padding:9px;border-radius:10px;border:1.5px solid var(--border);" value="${esc(state.user?.name?.split(" ")[0] || "")}" />
      <div style="display:flex;gap:6px;">
        <input id="grpDish" placeholder="Dish ID (D0001)" style="flex:1;padding:9px;border-radius:10px;border:1.5px solid var(--border);" />
        <button class="btn btn-sm btn-primary" onclick="addGroupDish()">Add</button>
      </div>
    </div>
    ${state.user ? `<button class="btn btn-veg" style="width:100%;margin-top:12px;" onclick="syncGroupToCart()">Sync safe items to my cart</button>` : ""}`;
}

window.addGroupDish = async () => {
  const res = await api(`/api/group/${encodeURIComponent(state.groupCode)}/items`, {
    method: "POST",
    body: JSON.stringify({
      participant_name: $("grpName")?.value.trim() || "Friend",
      dish_id: $("grpDish")?.value.trim() || "",
      quantity: 1,
    }),
  });
  if (!res.ok) { toast(res.data?.detail || "Could not add dish.", "err"); return; }
  toast("Added to group order!", "ok");
  renderGroupDetails(state.groupCode);
};

window.syncGroupToCart = async () => {
  const res = await api(`/api/group/${encodeURIComponent(state.groupCode)}/sync-to-cart`, { method: "POST" });
  if (!res.ok) { toast(res.data?.detail || "Only the host can sync.", "err"); return; }
  state.cart = res.data.cart;
  closeGroupModal();
  toast(`Synced ${res.data.added_entries} safe items` + (res.data.blocked_entries?.length ? ` (${res.data.blocked_entries.length} blocked by guardrails)` : ""), "ok");
  navigate("chat");
};

// ===================== INIT =====================
window.addEventListener("popstate", () => {
  const [r, p] = parseHash();
  state.route = r;
  state.routeParam = p;
  renderHeader();
  renderRoute();
});

document.addEventListener("DOMContentLoaded", bootstrap);
