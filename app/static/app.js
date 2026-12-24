/* Twiggy Genie Frontend — Streaming chat, visible MCP tool trace, live cart, SSE order tracker, Voice, Hinglish, Group Orders */

const ALLERGEN_OPTIONS = ["peanut", "dairy", "egg", "gluten", "shellfish", "soy", "tree_nut"];

const state = {
  token: localStorage.getItem("twiggy_token") || "",
  user: null,
  sessionId: localStorage.getItem("twiggy_session") || "sess_" + Math.random().toString(36).slice(2, 9),
  speakReplies: false,
  contextPrompt: "",
  activeStreams: {},
  groupCode: new URLSearchParams(window.location.search).get("group") || "",
  sending: false,
  cartLock: false,
};
localStorage.setItem("twiggy_session", state.sessionId);

// Helpers
const $ = (id) => document.getElementById(id);

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderMarkdown(text) {
  let html = escapeHtml(text || "");
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  return html;
}

async function apiFetch(path, opts = {}) {
  const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  if (state.token) headers["Authorization"] = `Bearer ${state.token}`;
  const res = await fetch(path, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function renderAllergenChecks(containerId, selected = []) {
  const el = $(containerId);
  const selSet = new Set(selected);
  el.innerHTML = ALLERGEN_OPTIONS.map(
    (a) =>
      `<label class="check-chip"><input type="checkbox" value="${a}" ${selSet.has(a) ? "checked" : ""} /> ${a.replace("_", " ")}</label>`
  ).join("");
}

function readAllergenChecks(containerId) {
  return [...$(containerId).querySelectorAll("input:checked")].map((i) => i.value);
}

// Auth & Init
function updateProfileBadges() {
  if (!state.user) return;
  $("badgeCity").textContent = `📍 ${state.user.city}`;
  const dietIcons = { veg: "🥬 Veg", jain: "🙏 Jain", eggetarian: "🥚 Egg", nonveg: "🍗 Non-Veg" };
  $("badgeDiet").textContent = dietIcons[state.user.diet] || state.user.diet;
  $("badgeBudget").textContent = `💰 ₹${state.user.budget}`;
  if (state.user.allergens && state.user.allergens.length) {
    $("badgeAllergens").textContent = `🚫 ${state.user.allergens.join(", ")}`;
    $("badgeAllergens").classList.remove("hidden");
  } else {
    $("badgeAllergens").classList.add("hidden");
  }
}

async function boot() {
  renderAllergenChecks("suAllergens", []);
  if (!state.token) {
    $("authModal").classList.remove("hidden");
    return;
  }
  const res = await apiFetch("/api/auth/me");
  if (!res.ok) {
    state.token = "";
    localStorage.removeItem("twiggy_token");
    $("authModal").classList.remove("hidden");
    return;
  }
  state.user = res.data.user;
  $("authModal").classList.add("hidden");
  updateProfileBadges();
  await Promise.all([refreshCart(), refreshOrders(), loadContextSuggestions()]);
  if (state.groupCode) {
    openGroupModal(state.groupCode);
  }
}

async function refreshCart() {
  const res = await apiFetch("/api/cart");
  if (!res.ok) return;
  const cart = res.data;
  $("cartBadge").textContent = `(${cart.item_count || 0})`;
  const el = $("cartContent");
  if (!cart.items || cart.items.length === 0) {
    el.innerHTML = `<div class="empty-state"><div class="big">🛒</div>Your cart is empty.<br />Ask Genie to find something delicious!</div>`;
    return;
  }
  const pct = cart.user_budget ? Math.min(100, Math.round((cart.total_amount / cart.user_budget) * 100)) : 0;
  const warningsHtml = (cart.warnings || [])
    .map((w) => `<div class="warning-box">⚠️ ${escapeHtml(w)}</div>`)
    .join("");

  el.innerHTML =
    cart.items
      .map(
        (i) => `
      <div class="cart-item">
        <div class="cart-item-top">
          <span>${i.veg_type === "veg" ? "🟢" : i.veg_type === "egg" ? "🟡" : "🔴"} ${escapeHtml(i.name)}</span>
          <span>₹${i.line_total}</span>
        </div>
        <div class="cart-item-sub">${escapeHtml(i.restaurant_name)} · 🌶️ ${i.spice_level}/5 · ~${i.estimated_eta_minutes}m ${i.jain_friendly ? "· Jain" : ""}</div>
        <div class="cart-item-bottom">
          <span style="font-size:11.5px;color:var(--muted);">₹${i.unit_price} each</span>
          <div class="qty-ctrl">
            <button onclick="changeQty('${i.dish_id}', ${i.quantity - 1})">−</button>
            <span>${i.quantity}</span>
            <button onclick="changeQty('${i.dish_id}', ${i.quantity + 1})">+</button>
          </div>
        </div>
      </div>`
      )
      .join("") +
    `
    <div class="bill-box">
      <div class="bill-row"><span>Subtotal</span><span>₹${cart.subtotal}</span></div>
      <div class="bill-row"><span>Delivery fee</span><span>${cart.delivery_fee === 0 ? "FREE" : "₹" + cart.delivery_fee}</span></div>
      <div class="bill-row"><span>GST (5%)</span><span>₹${cart.taxes}</span></div>
      <div class="bill-row total"><span>Total</span><span>₹${cart.total_amount}</span></div>
      <div class="bill-row" style="font-size:11.5px;margin-top:4px;">
        <span>Est. delivery</span><span>~${cart.estimated_eta_minutes} mins</span>
      </div>
      <div class="budget-bar"><div class="budget-fill ${cart.over_budget ? "over" : ""}" style="width:${pct}%"></div></div>
      <div style="font-size:11px;color:var(--muted);margin-top:4px;">Budget usage: ₹${cart.total_amount} / ₹${cart.user_budget}</div>
      ${warningsHtml}
      <div style="display:flex;gap:8px;margin-top:12px;">
        <button class="btn btn-sm" onclick="clearCart()" style="flex:0 0 auto;">Clear</button>
        <button class="btn btn-primary" style="flex:1;" onclick="sendChat('preview my order')">Preview &amp; Confirm</button>
      </div>
    </div>`;
}

window.changeQty = async (dishId, qty) => {
  // Prevent rapid-click race conditions on cart quantity
  if (state.cartLock) return;
  state.cartLock = true;
  document.querySelectorAll(".qty-ctrl button").forEach((b) => (b.disabled = true));
  try {
    await apiFetch(`/api/cart/items/${dishId}`, {
      method: "PATCH",
      body: JSON.stringify({ quantity: Math.max(0, qty) }),
    });
    invalidatePreviewCards("Cart updated");
    await refreshCart();
  } finally {
    state.cartLock = false;
  }
};

window.clearCart = async () => {
  await apiFetch("/api/cart", { method: "DELETE" });
  await refreshCart();
};

// Orders & Live SSE Tracking (G3)
const STAGE_ORDER = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

async function refreshOrders() {
  const res = await apiFetch("/api/orders");
  if (!res.ok) return;
  const orders = res.data.orders || [];
  $("ordersBadge").textContent = `(${orders.length})`;
  const el = $("ordersContent");
  if (!orders.length) {
    el.innerHTML = `<div class="empty-state"><div class="big">📦</div>No orders yet.<br />Live tracking appears here in real time.</div>`;
    return;
  }
  el.innerHTML = orders.map((o) => renderOrderCard(o)).join("");

  // Attach SSE streams to active orders
  for (const o of orders) {
    if (!["DELIVERED", "CANCELLED"].includes(o.status) && !state.activeStreams[o.order_id]) {
      attachOrderStream(o.order_id);
    }
  }
}

function renderOrderCard(o) {
  const idx = STAGE_ORDER.indexOf(o.status);
  const badgeCls = o.status === "DELIVERED" ? "green" : o.status === "CANCELLED" ? "red" : "brand";
  const stepsHtml =
    o.status === "CANCELLED"
      ? `<div class="warning-box" style="border-color:var(--red);background:var(--red-soft);color:#fca5a5;">Order cancelled</div>`
      : `<div class="stepper">
          ${STAGE_ORDER.map((_, i) => `<div class="step ${o.status === "DELIVERED" || i < idx ? "done" : i === idx ? "active" : ""}"></div>`).join("")}
        </div>
        <div class="step-labels"><span>Placed</span><span>Accepted</span><span>Cooking</span><span>On way</span><span>Done</span></div>`;

  const itemsSummary = (o.items || []).map((i) => `${i.quantity}× ${escapeHtml(i.name)}`).join(", ");
  return `
    <div class="order-card" id="order-card-${o.order_id}">
      <div class="order-head">
        <strong>${o.order_id}</strong>
        <span class="pill ${badgeCls}" style="font-size:10.5px;">${o.status.replace(/_/g, " ")}</span>
      </div>
      <div style="font-size:12px;color:var(--muted);">${escapeHtml(o.restaurant_name)} · ₹${o.total_amount} · ETA ~${o.eta_minutes}m</div>
      <div style="font-size:11.5px;margin-top:4px;">${itemsSummary}</div>
      ${stepsHtml}
      ${
        o.cancellable
          ? `<button class="btn btn-sm btn-danger" style="width:100%;margin-top:8px;" onclick="cancelOrder('${o.order_id}')">Cancel Order</button>`
          : ""
      }
    </div>`;
}

function attachOrderStream(orderId) {
  if (!state.token) return;
  const es = new EventSource(`/api/orders/${orderId}/stream?token=${encodeURIComponent(state.token)}`);
  state.activeStreams[orderId] = es;

  es.addEventListener("status", (ev) => {
    const data = JSON.parse(ev.data);
    const card = $(`order-card-${orderId}`);
    if (card) card.outerHTML = renderOrderCard(data);
    else refreshOrders();
    pushLiveStatusInChat(data);
  });
  es.addEventListener("done", (ev) => {
    const data = JSON.parse(ev.data);
    const card = $(`order-card-${orderId}`);
    if (card) card.outerHTML = renderOrderCard(data);
    es.close();
    delete state.activeStreams[orderId];
    loadContextSuggestions();
  });
  es.onerror = () => {
    es.close();
    delete state.activeStreams[orderId];
  };
}

function pushLiveStatusInChat(order) {
  // Subtle real-time status update inside chat stream
  const last = document.querySelector(`[data-live-order="${order.order_id}"]`);
  const html = `📡 <strong>Live Order ${order.order_id}:</strong> ${order.status.replace(/_/g, " ")} · ${escapeHtml(order.restaurant_name)} (₹${order.total_amount})`;
  if (last) {
    last.innerHTML = html;
  } else {
    const div = document.createElement("div");
    div.className = "msg-row assistant";
    div.innerHTML = `<div class="order-toast-card" data-live-order="${order.order_id}">${html}</div>`;
    $("messages").appendChild(div);
    scrollBottom();
  }
}

window.cancelOrder = async (orderId) => {
  await apiFetch(`/api/orders/${orderId}/cancel`, { method: "POST", body: JSON.stringify({ reason: "Cancelled by user in app" }) });
  await refreshOrders();
};

// Contextual Suggestions & Preference Memory (G2 + Bonus)
async function loadContextSuggestions() {
  const res = await apiFetch("/api/context/suggestions");
  if (!res.ok) return;
  const d = res.data;
  $("ctxHeadline").textContent = `${d.headline} · ${d.local_time_ist} IST`;
  $("ctxReason").textContent = d.reason;
  state.contextPrompt = d.suggested_prompt;
  if (d.preference_memory && d.preference_memory.has_history) {
    $("memoryHint").textContent = `⭐ ${d.preference_memory.summary}`;
  } else {
    $("memoryHint").textContent = "";
  }
}

// Chat Streaming & Tool Trace (G1)
function scrollBottom() {
  const m = $("messages");
  m.scrollTop = m.scrollHeight;
}

function appendUserBubble(text) {
  const w = $("welcomeCard");
  if (w) w.remove();
  const row = document.createElement("div");
  row.className = "msg-row user";
  row.innerHTML = `<div class="msg-bubble">${escapeHtml(text)}</div>`;
  $("messages").appendChild(row);
  scrollBottom();
}

function createAssistantContainer() {
  const row = document.createElement("div");
  row.className = "msg-row assistant";
  row.innerHTML = `
    <div class="trace-wrap hidden">
      <div class="trace-summary"></div>
      <div class="trace-detail hidden"></div>
    </div>
    <div class="msg-bubble"><span class="typing"><span></span><span></span><span></span></span></div>
    <div class="card-slot"></div>`;
  $("messages").appendChild(row);
  scrollBottom();
  return row;
}

function addTracePill(row, step) {
  const wrap = row.querySelector(".trace-wrap");
  const summary = row.querySelector(".trace-summary");
  const detail = row.querySelector(".trace-detail");
  wrap.classList.remove("hidden");

  const isBlocked = step.result && step.result.blocked;
  const icon = isBlocked ? "🛡️ BLOCKED" : "⚡";
  const pill = document.createElement("button");
  pill.className = `trace-pill ${isBlocked ? "blocked" : "ok"}`;
  pill.textContent = `${icon} ${step.tool} (${step.latency_ms}ms)`;
  pill.onclick = () => {
    const showing = !detail.classList.contains("hidden") && detail.dataset.idx === String(summary.children.length);
    if (showing) {
      detail.classList.add("hidden");
    } else {
      detail.dataset.idx = String(summary.children.length);
      detail.textContent = JSON.stringify({ tool: step.tool, args: step.args, result: step.result }, null, 2);
      detail.classList.remove("hidden");
    }
  };
  summary.appendChild(pill);
}

function invalidatePreviewCards(label = "Superseded") {
  document.querySelectorAll(".preview-card:not([data-stale='1'])").forEach((card) => {
    card.dataset.stale = "1";
    card.style.opacity = "0.62";
    const acts = card.querySelector(".preview-actions");
    if (acts) {
      acts.innerHTML = `<span class="pill" style="font-size:11px;">${escapeHtml(label)}</span>`;
    }
  });
}

function renderPreviewCard(row, preview) {
  // Mark any earlier preview cards as superseded so user can never click a stale ID
  invalidatePreviewCards("Superseded by newer preview");
  const slot = row.querySelector(".card-slot");
  const hv = preview.requires_high_value_confirm;
  const itemsHtml = (preview.items || [])
    .map((i) => `<div class="preview-item"><span>${i.quantity}× ${escapeHtml(i.name)}</span><span>₹${i.line_total}</span></div>`)
    .join("");
  slot.innerHTML = `
    <div class="preview-card ${hv ? "high-value" : ""}" data-cid="${preview.confirmation_id}">
      <div class="preview-head">
        <span>${hv ? "⚠️ High-Value Order Preview" : "🧾 Order Preview"}</span>
        <span class="pill ${hv ? "amber" : "brand"}" style="font-size:10.5px;">${preview.confirmation_id}</span>
      </div>
      ${itemsHtml}
      <div class="preview-total"><span>Total (incl. fees &amp; GST)</span><span>₹${preview.total_amount}</span></div>
      <div class="preview-meta">📍 ${escapeHtml(preview.delivery_address)} · ETA ~${preview.estimated_eta_minutes}m</div>
      ${
        hv
          ? `<div class="warning-box">🚨 This order is above ₹2,000 (₹${preview.total_amount}). Please explicitly confirm before placing!</div>`
          : ""
      }
      <div class="preview-actions">
        <button class="btn btn-green" style="flex:1;" onclick="confirmPreview('${preview.confirmation_id}', ${hv}, ${preview.total_amount})">
          ${hv ? "Yes, confirm ₹" + preview.total_amount : "✅ Yes, Place Order"}
        </button>
        <button class="btn btn-sm" onclick="sendChat('cancel and let me edit my cart')">Edit</button>
      </div>
    </div>`;
  scrollBottom();
}

window.confirmPreview = (cid, isHighValue, totalAmount) => {
  const msg = isHighValue
    ? `Yes, I explicitly confirm placing this high-value order of ₹${totalAmount} with confirmation id ${cid}.`
    : `Yes, please place the order with confirmation id ${cid}.`;
  sendChat(msg);
};

function speakText(text) {
  if (!state.speakReplies || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const clean = text.replace(/[*`#]/g, "").slice(0, 400);
  const utt = new SpeechSynthesisUtterance(clean);
  utt.lang = "en-IN";
  utt.rate = 1.04;
  window.speechSynthesis.speak(utt);
}

async function sendChat(textOverride = null) {
  if (state.sending || !state.token) return;
  const msg = (textOverride ?? $("chatInput").value).trim();
  if (!msg) return;
  if (!textOverride) $("chatInput").value = "";

  state.sending = true;
  $("btnSend").disabled = true;
  appendUserBubble(msg);
  const row = createAssistantContainer();
  const bubble = row.querySelector(".msg-bubble");

  let fullReply = "";
  try {
    const resp = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${state.token}`,
      },
      body: JSON.stringify({
        message: msg,
        session_id: state.sessionId,
        language: $("langSelect").value,
      }),
    });

    if (!resp.ok) {
      bubble.innerHTML = `<span style="color:#fca5a5;">Error ${resp.status}: Please check your login or server logs.</span>`;
      return;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() || "";

      for (const chunk of parts) {
        const lines = chunk.split("\n");
        let evType = "message";
        let dataStr = "";
        for (const l of lines) {
          if (l.startsWith("event:")) evType = l.slice(6).trim();
          if (l.startsWith("data:")) dataStr += l.slice(5).trim();
        }
        if (!dataStr) continue;
        const payload = JSON.parse(dataStr);

        if (evType === "tool") {
          addTracePill(row, payload);
          if (["add_to_cart", "update_cart_item", "clear_cart", "place_order"].includes(payload.tool)) {
            refreshCart();
          }
          if (["place_order", "cancel_order"].includes(payload.tool)) {
            refreshOrders();
            if (payload.tool === "place_order" && payload.result && payload.result.ok) {
              invalidatePreviewCards("✅ Order Placed");
              document.querySelector('[data-tab="orders"]').click();
            }
          }
        } else if (evType === "preview") {
          renderPreviewCard(row, payload);
        } else if (evType === "delta") {
          fullReply += payload.text;
          bubble.innerHTML = renderMarkdown(fullReply);
          scrollBottom();
        } else if (evType === "done") {
          if (payload.reply && !fullReply) {
            fullReply = payload.reply;
            bubble.innerHTML = renderMarkdown(fullReply);
          }
          if (fullReply) speakText(fullReply);
          refreshCart();
          refreshOrders();
        } else if (evType === "error") {
          bubble.innerHTML = `<span style="color:#fca5a5;">${escapeHtml(payload.error || "Something went wrong.")}</span>`;
        }
      }
    }
  } catch (err) {
    bubble.innerHTML = `<span style="color:#fca5a5;">Network error: ${escapeHtml(err.message)}</span>`;
  } finally {
    state.sending = false;
    $("btnSend").disabled = false;
    scrollBottom();
  }
}
window.sendChat = sendChat;

// Voice Input (Web Speech API)
let recognition = null;
function initVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    $("btnMic").title = "Speech recognition not supported in this browser";
    return;
  }
  recognition = new SR();
  recognition.lang = "en-IN";
  recognition.interimResults = false;
  recognition.onstart = () => $("btnMic").classList.add("recording");
  recognition.onend = () => $("btnMic").classList.remove("recording");
  recognition.onresult = (e) => {
    const transcript = e.results[0][0].transcript;
    $("chatInput").value = transcript;
    sendChat(transcript);
  };
  $("btnMic").onclick = () => {
    try { recognition.start(); } catch { recognition.stop(); }
  };
}

// Group Order Modal (Bonus)
async function openGroupModal(code = "") {
  $("groupModal").classList.remove("hidden");
  if (code) {
    state.groupCode = code;
    await refreshGroup(code);
  } else {
    $("groupCreateView").classList.remove("hidden");
    $("groupActiveView").classList.add("hidden");
  }
}

async function refreshGroup(code) {
  const res = await apiFetch(`/api/group/${code}`);
  if (!res.ok) return;
  const g = res.data;
  $("groupCreateView").classList.add("hidden");
  $("groupActiveView").classList.remove("hidden");
  $("grpLinkBox").textContent = `${window.location.origin}${g.share_path}`;
  const splits = Object.entries(g.split_by_person || {})
    .map(([k, v]) => `${escapeHtml(k)}: ₹${v}`)
    .join(" · ");
  $("grpItemsList").innerHTML =
    (g.items || [])
      .map(
        (i) =>
          `<div class="preview-item"><span><strong>${escapeHtml(i.participant_name)}</strong>: ${i.quantity}× ${escapeHtml(i.dish_name)} (${i.dish_id})</span><span>₹${i.line_total}</span></div>`
      )
      .join("") +
    `<div style="font-size:12px;color:var(--muted);margin-top:6px;">Subtotal: ₹${g.subtotal} ${splits ? "· Split → " + splits : ""}</div>`;
}

// Wire Events
document.addEventListener("DOMContentLoaded", () => {
  initVoice();
  boot();

  $("btnSend").onclick = () => sendChat();
  $("chatInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendChat();
    }
  });
  $("btnSpeakToggle").onclick = () => {
    state.speakReplies = !state.speakReplies;
    $("btnSpeakToggle").textContent = state.speakReplies ? "🔊" : "🔇";
  };
  $("btnCtxSuggest").onclick = () => {
    if (state.contextPrompt) sendChat(state.contextPrompt);
  };
  $("btnNewChat").onclick = () => {
    state.sessionId = "sess_" + Math.random().toString(36).slice(2, 9);
    localStorage.setItem("twiggy_session", state.sessionId);
    $("messages").innerHTML = `<div class="welcome-card"><h2>Fresh chat started! ✨</h2><p>Ask Genie what you'd like to eat.</p></div>`;
  };

  document.querySelectorAll(".chip").forEach((c) => {
    c.onclick = () => sendChat(c.dataset.msg);
  });

  // Tabs
  document.querySelectorAll(".tab").forEach((t) => {
    t.onclick = () => {
      document.querySelectorAll(".tab").forEach((x) => x.classList.remove("active"));
      t.classList.add("active");
      $("tabCart").classList.toggle("hidden", t.dataset.tab !== "cart");
      $("tabOrders").classList.toggle("hidden", t.dataset.tab !== "orders");
    };
  });

  // Close modal buttons
  document.querySelectorAll("[data-close]").forEach((b) => {
    b.onclick = () => $(b.dataset.close).classList.add("hidden");
  });

  // Auth modal tabs
  $("authTabLogin").onclick = () => {
    $("loginForm").classList.remove("hidden");
    $("signupForm").classList.add("hidden");
    $("authTabLogin").classList.add("btn-primary");
    $("authTabSignup").classList.remove("btn-primary");
  };
  $("authTabSignup").onclick = () => {
    $("signupForm").classList.remove("hidden");
    $("loginForm").classList.add("hidden");
    $("authTabSignup").classList.add("btn-primary");
    $("authTabLogin").classList.remove("btn-primary");
  };

  $("loginForm").onsubmit = async (e) => {
    e.preventDefault();
    const res = await apiFetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: $("loginEmail").value, password: $("loginPass").value }),
    });
    if (!res.ok) {
      $("authError").textContent = res.data.detail || "Login failed.";
      $("authError").classList.remove("hidden");
      return;
    }
    state.token = res.data.token;
    localStorage.setItem("twiggy_token", state.token);
    await boot();
  };

  $("btnDemoLogin").onclick = async () => {
    $("loginEmail").value = "demo@twiggy.ai";
    $("loginPass").value = "demo1234";
    $("loginForm").dispatchEvent(new Event("submit"));
  };

  $("signupForm").onsubmit = async (e) => {
    e.preventDefault();
    const res = await apiFetch("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        name: $("suName").value,
        email: $("suEmail").value,
        password: $("suPass").value,
        city: $("suCity").value,
        diet: $("suDiet").value,
        budget: Number($("suBudget").value) || 500,
        allergens: readAllergenChecks("suAllergens"),
      }),
    });
    if (!res.ok) {
      $("authError").textContent = res.data.detail || "Signup failed.";
      $("authError").classList.remove("hidden");
      return;
    }
    state.token = res.data.token;
    localStorage.setItem("twiggy_token", state.token);
    await boot();
  };

  $("btnLogout").onclick = () => {
    state.token = "";
    state.user = null;
    localStorage.removeItem("twiggy_token");
    Object.values(state.activeStreams).forEach((s) => s.close());
    state.activeStreams = {};
    // Clear stale user info behind the auth modal backdrop
    $("badgeCity").textContent = "📍 —";
    $("badgeDiet").textContent = "—";
    $("badgeBudget").textContent = "₹—";
    $("badgeAllergens").classList.add("hidden");
    $("ctxHeadline").textContent = "Sign in to load personalized suggestions";
    $("ctxReason").textContent = "";
    $("memoryHint").textContent = "";
    $("cartBadge").textContent = "(0)";
    $("ordersBadge").textContent = "(0)";
    $("cartContent").innerHTML = `<div class="empty-state"><div class="big">🛒</div>Sign in to view your cart.</div>`;
    $("ordersContent").innerHTML = `<div class="empty-state"><div class="big">📦</div>Sign in to view your orders.</div>`;
    $("authModal").classList.remove("hidden");
  };

  // Profile Modal
  $("btnProfile").onclick = () => {
    if (!state.user) return;
    $("pfCity").value = state.user.city;
    $("pfAddress").value = state.user.address;
    $("pfDiet").value = state.user.diet;
    $("pfBudget").value = state.user.budget;
    renderAllergenChecks("pfAllergens", state.user.allergens || []);
    $("profileModal").classList.remove("hidden");
  };
  $("profileForm").onsubmit = async (e) => {
    e.preventDefault();
    const res = await apiFetch("/api/profile", {
      method: "PATCH",
      body: JSON.stringify({
        city: $("pfCity").value,
        address: $("pfAddress").value,
        diet: $("pfDiet").value,
        budget: Number($("pfBudget").value) || 500,
        allergens: readAllergenChecks("pfAllergens"),
      }),
    });
    if (res.ok) {
      state.user = res.data.user;
      updateProfileBadges();
      $("profileModal").classList.add("hidden");
      loadContextSuggestions();
      refreshCart();
    }
  };

  // MCP Modal
  $("btnMcp").onclick = () => {
    const mcpUrl = `${window.location.origin}/mcp`;
    $("mcpUrlBox").textContent = mcpUrl;
    $("mcpTokenBox").textContent = state.token;
    const cfg = {
      mcpServers: {
        twiggy: {
          url: mcpUrl,
          headers: { Authorization: `Bearer ${state.token}` },
        },
      },
    };
    $("mcpConfigBox").textContent = JSON.stringify(cfg, null, 2);
    $("evalCurlBox").textContent = `curl -X POST ${window.location.origin}/api/eval/token -H "Content-Type: application/json" -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`;
    $("mcpModal").classList.remove("hidden");
  };
  $("btnCopyMcp").onclick = () => {
    navigator.clipboard.writeText($("mcpConfigBox").textContent);
    $("btnCopyMcp").textContent = "✅ Copied!";
    setTimeout(() => ($("btnCopyMcp").textContent = "Copy Config JSON"), 1500);
  };

  // Group Modal
  $("btnGroup").onclick = () => openGroupModal(state.groupCode);
  $("btnCreateGroup").onclick = async () => {
    const res = await apiFetch("/api/group", {
      method: "POST",
      body: JSON.stringify({ title: $("grpTitle").value || "Group Feast" }),
    });
    if (res.ok) {
      state.groupCode = res.data.code;
      refreshGroup(res.data.code);
    }
  };
  $("btnGrpAdd").onclick = async () => {
    if (!state.groupCode) return;
    await apiFetch(`/api/group/${state.groupCode}/items`, {
      method: "POST",
      body: JSON.stringify({
        participant_name: $("grpPerson").value || state.user?.name || "Friend",
        dish_id: $("grpDishId").value.trim(),
        quantity: 1,
      }),
    });
    $("grpDishId").value = "";
    refreshGroup(state.groupCode);
  };
  $("btnGrpSync").onclick = async () => {
    if (!state.groupCode) return;
    await apiFetch(`/api/group/${state.groupCode}/sync-to-cart`, { method: "POST" });
    await refreshCart();
    $("groupModal").classList.add("hidden");
    sendChat("show my cart");
  };
});
