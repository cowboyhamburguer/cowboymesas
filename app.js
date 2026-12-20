"use strict";
/* Controle de Mesas e Caixa Cowboy Burger, versão da cliente.
   HTML, CSS e JavaScript puro, dados no Supabase via REST. */

// ---------- Lógica pura (testável) ----------
const CBLogic = {
  money(cents) {
    return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  },
  // Aceita "10,50", "10.50", "1.050,00", "R$ 25". Recusa texto inválido.
  parsePrice(text) {
    if (text === null || text === undefined) return null;
    let s = String(text).trim().replace(/R\$/gi, "").replace(/\s+/g, "");
    if (!s || !/^[0-9.,]+$/.test(s)) return null;
    if (s.includes(",")) {
      s = s.replace(/\./g, "").replace(",", ".");
    } else if (s.includes(".")) {
      const parts = s.split(".");
      const last = parts[parts.length - 1];
      if (parts.length > 2 || last.length === 3) s = parts.join("");
    }
    const value = Number(s);
    if (!Number.isFinite(value) || value < 0) return null;
    return Math.round(value * 100);
  },
  itemLineTotal(item) {
    const addons = (item.addons || []).reduce((sum, a) => sum + (a.price_cents || 0), 0);
    return (item.unit_price_cents + addons) * item.qty;
  },
  subtotal(items) {
    return (items || []).reduce((sum, item) => sum + CBLogic.itemLineTotal(item), 0);
  },
  checkoutTotals(subtotalCents, discountCents, servicePercent) {
    const discount = Math.max(0, Math.min(discountCents || 0, subtotalCents));
    const base = subtotalCents - discount;
    const service = Math.round(base * (servicePercent || 0) / 100);
    return { subtotal: subtotalCents, discount, service, total: base + service };
  },
  splitPerPerson(totalCents, people) {
    const n = Math.max(1, people || 1);
    return Math.ceil(totalCents / n);
  },
  change(receivedCents, dueCents) {
    return Math.max(0, (receivedCents || 0) - (dueCents || 0));
  },
  expectedCash({ floatCents = 0, cashSalesCents = 0, withdrawalsCents = 0, cashExpensesCents = 0 }) {
    return floatCents + cashSalesCents - withdrawalsCents - cashExpensesCents;
  },
  // Dia do expediente: antes das 4h da manhã ainda conta como a noite anterior.
  businessDate(date) {
    const d = new Date(date);
    if (d.getHours() < 4) d.setDate(d.getDate() - 1);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  },
  normalize(text) {
    return String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  }
};
if (typeof module !== "undefined" && module.exports) module.exports = CBLogic;
if (typeof window !== "undefined") window.CBLogic = CBLogic;

// ---------- Configuração e sessão ----------
const CFG = (typeof window !== "undefined" && window.COWBOY_CONFIG) || {};
const SUPABASE_URL = String(CFG.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = String(CFG.SUPABASE_ANON_KEY || "");
const CONFIGURED = SUPABASE_URL.startsWith("http") && SUPABASE_ANON_KEY.length > 20 &&
  !SUPABASE_URL.includes("COLE_AQUI") && !SUPABASE_ANON_KEY.includes("COLE_AQUI");
const SESSION_KEY = "cowboy-mesas-session";

const state = {
  session: null,
  tableCount: 12,
  menu: [],
  addons: [],
  open: [],
  sales: [],
  cashEntries: [],
  closings: [],
  topItems: [],
  period: "hoje",
  dateFrom: "",
  dateTo: "",
  menuCat: "burgers",
  loadingCaixa: false,
  caixaTruncated: false
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = CBLogic.money;
const todayBusiness = () => CBLogic.businessDate(new Date());

let toastTimer = null;
function toast(message, bad = false) {
  const el = $("#toast");
  el.textContent = message;
  el.className = "toast show" + (bad ? " bad" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = "toast"; }, 3400);
}

function saveSession(session) {
  state.session = session;
  if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  else localStorage.removeItem(SESSION_KEY);
}
function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch { return null; }
}

async function authRequest(path, body) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
    method: "POST",
    headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_description || data.msg || "Não foi possível entrar. Confira e-mail e senha.");
  return data;
}

async function ensureSession() {
  const saved = loadSession();
  if (!saved || !saved.refresh_token) return false;
  if (saved.expires_at && saved.expires_at * 1000 > Date.now() + 60000) {
    state.session = saved;
    return true;
  }
  try {
    const data = await authRequest("token?grant_type=refresh_token", { refresh_token: saved.refresh_token });
    saveSession(data);
    return true;
  } catch {
    saveSession(null);
    return false;
  }
}

// ---------- REST Supabase ----------
async function api(path, options = {}) {
  const headers = {
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${state.session ? state.session.access_token : SUPABASE_ANON_KEY}`,
    "Content-Type": "application/json",
    ...(options.headers || {})
  };
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...options, headers });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = (data && (data.message || data.hint || data.details)) || `Erro ${res.status} ao falar com o banco.`;
    throw new Error(msg);
  }
  return data;
}
const insert = (table, row) => api(table, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) }).then((r) => r[0]);
const patch = (table, query, row) => api(`${table}?${query}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
const remove = (table, query) => api(`${table}?${query}`, { method: "DELETE", headers: { Prefer: "return=representation" } });

async function markClosingStale(businessDate) {
  try { await patch("day_closings", `business_date=eq.${businessDate}`, { stale: true, updated_at: new Date().toISOString() }); } catch { /* sem fechamento salvo */ }
}

// ---------- Carregamento ----------
async function loadBase() {
  const [settings, menu, addons, open] = await Promise.all([
    api("settings?id=eq.1&select=*"),
    api("menu_items?select=*&order=sort_order.asc,name.asc"),
    api("addons?select=*&order=sort_order.asc,name.asc"),
    api("comandas?status=eq.open&select=*,comanda_items(*)&order=table_number.asc")
  ]);
  if (settings && settings[0]) state.tableCount = settings[0].table_count;
  state.menu = menu || [];
  state.addons = addons || [];
  state.open = (open || []).map((c) => ({ ...c, items: c.comanda_items || [] }));
}

async function loadTopItems() {
  try {
    const rows = await api("comanda_items?select=name,qty,comandas!inner(status)&comandas.status=eq.closed&limit=5000");
    const map = new Map();
    for (const r of rows || []) map.set(r.name, (map.get(r.name) || 0) + r.qty);
    state.topItems = [...map.entries()].map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty).slice(0, 8);
  } catch { state.topItems = []; }
}

function periodRange() {
  const today = todayBusiness();
  const shift = (days) => {
    const d = new Date(today + "T12:00:00");
    d.setDate(d.getDate() + days);
    return CBLogic.businessDate(d);
  };
  if (state.period === "semana") return { from: shift(-6), to: today, label: "últimos 7 dias" };
  if (state.period === "mes") return { from: shift(-29), to: today, label: "últimos 30 dias" };
  if (state.period === "datas") return { from: state.dateFrom, to: state.dateTo, label: "período escolhido" };
  return { from: today, to: today, label: "hoje" };
}

async function loadCaixa() {
  const { from, to } = periodRange();
  state.loadingCaixa = true;
  renderCaixa();
  try {
    const [sales, entries, closings] = await Promise.all([
      api(`comandas?status=eq.closed&business_date=gte.${from}&business_date=lte.${to}&select=*,comanda_items(*),payments(*)&order=closed_at.desc&limit=1001`),
      api(`cash_entries?business_date=gte.${from}&business_date=lte.${to}&select=*&order=created_at.asc&limit=2000`),
      api(`day_closings?business_date=gte.${from}&business_date=lte.${to}&select=*`)
    ]);
    state.caixaTruncated = (sales || []).length > 1000;
    state.sales = (sales || []).slice(0, 1000).map((s) => ({ ...s, items: s.comanda_items || [], payments: s.payments || [] }));
    state.cashEntries = entries || [];
    state.closings = closings || [];
    $("#caixaError").classList.add("hidden");
  } catch (err) {
    const el = $("#caixaError");
    el.textContent = "Não foi possível carregar o caixa: " + err.message;
    el.classList.remove("hidden");
  } finally {
    state.loadingCaixa = false;
    renderCaixa();
  }
}

async function refreshAll() {
  await loadBase();
  renderMesas();
  renderMenuAdmin();
  await Promise.all([loadCaixa(), loadTopItems()]);
}

// ---------- Modal ----------
function openModal(html) {
  $("#modalRoot").innerHTML = `<div class="modal-back" id="modalBack"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
  $("#modalBack").addEventListener("click", (e) => { if (e.target.id === "modalBack") closeModal(); });
}
function closeModal() { $("#modalRoot").innerHTML = ""; }
function modalHead(title, western = false) {
  return `<div class="modal-head"><h2 class="${western ? "western" : ""}">${esc(title)}</h2><button class="x-btn" type="button" onclick="closeModal()" aria-label="Fechar">×</button></div>`;
}
function modalError(message) {
  const el = $("#modalError");
  if (el) { el.textContent = message; el.classList.remove("hidden"); el.scrollIntoView({ behavior: "smooth", block: "center" }); }
  else toast(message, true);
}
const errorSlot = `<p id="modalError" class="error hidden"></p>`;

function confirmModal(title, text, confirmLabel, onConfirm) {
  openModal(`${modalHead(title)}<p style="line-height:1.6">${esc(text)}</p>${errorSlot}
    <div class="btn-row"><button class="btn ghost" type="button" onclick="closeModal()">Voltar</button>
    <button class="btn primary" type="button" id="confirmYes">${esc(confirmLabel)}</button></div>`);
  $("#confirmYes").addEventListener("click", async () => {
    try { await onConfirm(); } catch (err) { modalError(err.message); }
  });
}

// ---------- Mesas ----------
function openByTable() {
  const map = new Map();
  for (const c of state.open) {
    map.set(c.table_number, c);
    for (const joined of c.joined_tables || []) map.set(joined, c);
  }
  return map;
}
function elapsedText(openedAt) {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(openedAt).getTime()) / 60000));
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, "0")}`;
}
function renderMesas() {
  const map = openByTable();
  const occupied = state.open.length;
  const openTotal = state.open.reduce((sum, c) => sum + CBLogic.subtotal(c.items), 0);
  $("#mesasSummary").innerHTML = occupied
    ? `<b>${occupied} ${occupied === 1 ? "mesa ocupada" : "mesas ocupadas"}</b> de ${state.tableCount} · em aberto ${money(openTotal)}`
    : `Salão com ${state.tableCount} mesas, nenhuma ocupada agora`;
  let html = "";
  for (let n = 1; n <= state.tableCount; n++) {
    const c = map.get(n);
    if (!c) {
      html += `<button class="table-card" type="button" onclick="tapTable(${n})"><div class="num">${n}</div><div class="state">Livre</div></button>`;
    } else {
      const mins = (Date.now() - new Date(c.opened_at).getTime()) / 60000;
      const late = mins >= 90;
      const joinedNote = c.table_number !== n ? `junto com a mesa ${c.table_number}` : ((c.joined_tables || []).length ? `junto com ${(c.joined_tables).join(", ")}` : "");
      html += `<button class="table-card occupied ${late ? "late" : ""}" type="button" onclick="tapTable(${n})">
        <div class="num">${n}</div><div class="state">${money(CBLogic.subtotal(c.items))}</div>
        <div class="meta">${c.items.reduce((s, i) => s + i.qty, 0)} itens · ${elapsedText(c.opened_at)}${late ? ' · <span class="late-tag">tempo longo</span>' : ""}${joinedNote ? `<br>${esc(joinedNote)}` : ""}</div></button>`;
    }
  }
  $("#tablesGrid").innerHTML = html;
}

async function tapTable(n) {
  const existing = openByTable().get(n);
  if (existing) { openComanda(existing.id); return; }
  try {
    const created = await insert("comandas", { table_number: n, business_date: todayBusiness(), status: "open" });
    await loadBase();
    renderMesas();
    openComanda(created.id);
  } catch (err) {
    // Outra pessoa pode ter aberto a mesma mesa: recarrega e abre a existente.
    await loadBase(); renderMesas();
    const now = openByTable().get(n);
    if (now) openComanda(now.id); else toast(err.message, true);
  }
}

function currentComanda(id) { return state.open.find((c) => c.id === id); }

function whatsappUrl(text) {
  const raw = window.COWBOY_CONFIG && window.COWBOY_CONFIG.WHATSAPP_NUMBER ? String(window.COWBOY_CONFIG.WHATSAPP_NUMBER) : "";
  const phone = raw.replace(/\D/g, "");
  return phone ? `https://wa.me/${phone}?text=${encodeURIComponent(text)}` : `https://wa.me/?text=${encodeURIComponent(text)}`;
}

function comandaOrderText(c) {
  const joined = (c.joined_tables || []).length ? ` (junto com mesa ${c.joined_tables.join(", ")})` : "";
  const lines = [
    `*PEDIDO - MESA ${c.table_number}${joined}*`,
    new Date().toLocaleString("pt-BR"),
    ""
  ];
  for (const item of c.items || []) {
    lines.push(`• *${item.qty}x ${item.name}* — ${money(CBLogic.itemLineTotal(item))}`);
    if (item.observation) lines.push(`  ${item.observation}`);
    if ((item.addons || []).length) {
      lines.push(`  + ${item.addons.map((a) => `${a.name} (${money(a.price_cents)})`).join(", ")}`);
    }
  }
  lines.push("", `*Total da mesa: ${money(CBLogic.subtotal(c.items))}*`);
  return lines.join("\n");
}

function openComanda(id) {
  const c = currentComanda(id);
  if (!c) { closeModal(); renderMesas(); return; }
  const subtotal = CBLogic.subtotal(c.items);
  const joined = (c.joined_tables || []).length ? ` junto com a mesa ${(c.joined_tables).join(", ")}` : "";
  const waOrderLink = c.items.length ? whatsappUrl(comandaOrderText(c)) : "#";
  const itemsHtml = c.items.length ? c.items.map((item) => `
    <div class="item-row">
      <div style="flex:1;min-width:0">
        <div class="name">${esc(item.name)}</div>
        <div class="sub">${money(item.unit_price_cents)}${(item.addons || []).length ? " + " + item.addons.map((a) => `${esc(a.name)} ${money(a.price_cents)}`).join(", ") : ""}${item.observation ? `<br>Obs.: ${esc(item.observation)}` : ""}</div>
      </div>
      <div class="qty-ctrl">
        <button type="button" onclick="changeQty(${c.id},${item.id},-1)" aria-label="Diminuir">−</button>
        <strong>${item.qty}</strong>
        <button type="button" onclick="changeQty(${c.id},${item.id},1)" aria-label="Aumentar">+</button>
      </div>
      <div class="price">${money(CBLogic.itemLineTotal(item))}</div>
    </div>`).join("") : `<div class="empty">Nenhum item lançado ainda.<br>Toque em lançar item para começar.</div>`;
  openModal(`
    ${modalHead(`MESA ${c.table_number}${joined}`, true)}
    <p class="hint" style="text-align:left;padding:0">Aberta há ${elapsedText(c.opened_at)} · ${new Date(c.opened_at).toLocaleString("pt-BR")}</p>
    ${itemsHtml}
    <div class="line total-line"><span>Total</span><span class="v">${money(subtotal)}</span></div>
    ${errorSlot}
    <button class="btn primary big" type="button" onclick="openAddItems(${c.id})">Lançar item</button>
    ${c.items.length ? `<a class="btn block btn-wa" href="${waOrderLink}" target="_blank" rel="noopener">Encaminhar pedido (WhatsApp)</a>` : `<button class="btn block btn-wa" type="button" disabled>Encaminhar pedido (WhatsApp)</button>`}
    <div class="btn-row">
      <button class="btn" type="button" onclick="openJoinTransfer(${c.id})">Juntar / transferir</button>
      <button class="btn danger" type="button" onclick="discardComanda(${c.id})">Descartar</button>
    </div>
    <button class="btn primary big" type="button" ${c.items.length ? "" : "disabled"} onclick="openCheckout(${c.id})">Finalizar mesa</button>
  `);
}

async function changeQty(comandaId, itemId, delta) {
  const c = currentComanda(comandaId);
  const item = c && c.items.find((i) => i.id === itemId);
  if (!item) return;
  const qty = item.qty + delta;
  try {
    if (qty <= 0) await remove("comanda_items", `id=eq.${itemId}`);
    else if (qty > 99) { modalError("Quantidade máxima de 99 por item."); return; }
    else await patch("comanda_items", `id=eq.${itemId}`, { qty });
    await loadBase(); renderMesas(); openComanda(comandaId);
  } catch (err) { modalError(err.message); }
}

function discardComanda(id) {
  const c = currentComanda(id);
  if (!c) { closeModal(); loadBase().then(renderMesas); return; }
  confirmModal("Descartar comanda?", `A comanda da mesa ${c.table_number} será apagada sem salvar venda no caixa.`, "Descartar", async () => {
    const deleted = await remove("comandas", `id=eq.${id}&status=eq.open`);
    if (!Array.isArray(deleted) || !deleted.length) {
      await loadBase(); renderMesas();
      const existing = await api(`comandas?id=eq.${id}&select=status`).catch(() => []);
      if (existing && existing[0] && existing[0].status === "closed") {
        throw new Error("Essa comanda já foi finalizada e não pode ser descartada.");
      }
      closeModal();
      toast("Essa comanda já tinha sido descartada.");
      return;
    }
    closeModal(); await loadBase(); renderMesas(); toast("Comanda descartada.");
  });
}

// ---------- Lançar itens ----------
const addState = { comandaId: null, cat: "burgers", search: "" };
function openAddItems(comandaId) {
  addState.comandaId = comandaId;
  addState.cat = "burgers";
  addState.search = "";
  renderAddItems();
}
function renderAddItems() {
  const c = currentComanda(addState.comandaId);
  if (!c) { closeModal(); return; }
  const term = CBLogic.normalize(addState.search);
  let list;
  if (term) {
    list = state.menu.filter((m) => m.active && CBLogic.normalize(m.name).includes(term));
  } else {
    list = state.menu.filter((m) => m.active && m.category === addState.cat);
  }
  const topNames = new Set(state.topItems.map((t) => t.name));
  const topList = !term && addState.cat === "burgers"
    ? state.menu.filter((m) => m.active && topNames.has(m.name)).slice(0, 6) : [];
  const row = (m) => `<button class="item-row" type="button" onclick="tapMenuItem(${m.id})">
      <div style="flex:1;min-width:0"><div class="name">${esc(m.name)}</div><div class="sub">${m.category === "burgers" ? "Toque para montar com adicionais" : "Toque para lançar"}</div></div>
      <div class="price">${money(m.price_cents)}</div></button>`;
  openModal(`
    ${modalHead(`Lançar na mesa ${c.table_number}`)}
    <input class="search-box" id="itemSearch" type="search" placeholder="Buscar item, ex.: agua tonica" value="${esc(addState.search)}" autocomplete="off">
    <div class="segmented">
      ${["burgers", "porcoes", "bebidas"].map((cat) => `<button type="button" class="${addState.cat === cat && !term ? "active" : ""}" onclick="setAddCat('${cat}')">${{ burgers: "Burgers", porcoes: "Porções", bebidas: "Bebidas" }[cat]}</button>`).join("")}
    </div>
    ${errorSlot}
    ${topList.length ? `<div class="section-title">Mais pedidos</div>${topList.map(row).join("")}` : ""}
    <div class="section-title">${term ? "Resultado da busca" : { burgers: "Burgers", porcoes: "Porções", bebidas: "Bebidas" }[addState.cat]}</div>
    ${list.length ? list.map(row).join("") : `<div class="empty">Nenhum item encontrado.</div>`}
    <div class="btn-row"><button class="btn primary" type="button" onclick="openComanda(${c.id})">Pronto, ver a comanda</button></div>
  `);
  const search = $("#itemSearch");
  search.addEventListener("input", () => {
    addState.search = search.value;
    const pos = search.selectionStart;
    renderAddItems();
    const again = $("#itemSearch");
    again.focus(); again.setSelectionRange(pos, pos);
  });
}
function setAddCat(cat) { addState.cat = cat; addState.search = ""; renderAddItems(); }

async function addItemToComanda(comandaId, menuItem, qty, addons, observation) {
  const c = currentComanda(comandaId);
  if (!c) throw new Error("Essa comanda não está mais aberta.");
  await insert("comanda_items", {
    comanda_id: comandaId,
    menu_item_id: menuItem.id,
    name: menuItem.name,
    category: menuItem.category,
    unit_price_cents: menuItem.price_cents,
    qty,
    addons,
    observation: observation || null
  });
  await loadBase(); renderMesas();
}

async function tapMenuItem(menuId) {
  const m = state.menu.find((x) => x.id === menuId);
  if (!m) return;
  if (m.category !== "burgers") {
    try {
      await addItemToComanda(addState.comandaId, m, 1, [], "");
      toast(`${m.name} lançado. Pode continuar.`);
      renderAddItems();
    } catch (err) { modalError(err.message); }
    return;
  }
  openBurgerBuilder(m);
}

const BURGER_OPTION_GROUPS = [
  {
    key: "bread",
    label: "Tipo de pão",
    options: ["Pão com gergelim", "Pão normal", "Pão crocante do cowboy"]
  },
  {
    key: "meat",
    label: "Carne de sua escolha",
    options: ["Bovino (170g)", "Suíno (170g)", "Frango (170g)"]
  },
  {
    key: "onion",
    label: "Cebola",
    options: ["Cebola roxa (crua)", "Caramelizada", "Duas cebolas", "Sem cebola"]
  },
  {
    key: "sauce",
    label: "Molho",
    options: ["Molho da casa (verde)", "Molho cheddar", "Sem molho", "Dois molhos"]
  }
];

function openBurgerBuilder(m) {
  const addons = state.addons.filter((a) => a.active);
  const groupsHtml = BURGER_OPTION_GROUPS.map((g) => `
    <div class="section-head" id="grp_${g.key}">
      <div class="section-title">${esc(g.label)}</div>
      <span class="req-badge" id="badge_${g.key}">Obrigatório</span>
    </div>
    ${g.options.map((opt) => `<label class="check-row"><span class="grow">${esc(opt)}</span><input type="radio" name="b_${g.key}" value="${esc(opt)}"></label>`).join("")}
  `).join("");
  openModal(`
    ${modalHead(m.name)}
    <p class="hint" style="text-align:left;padding:0">${money(m.price_cents)} · monte o burger e escolha adicionais se quiser</p>
    <label>Quantidade</label>
    <div class="stepper" style="margin:4px 0">
      <button type="button" id="bMinus">−</button><div class="qty" id="bQty">1</div><button type="button" id="bPlus">+</button>
    </div>
    ${groupsHtml}
    <div class="section-title">Turbine seu hambúrguer</div>
    ${addons.map((a) => `<label class="check-row"><input type="checkbox" class="addon-check" value="${a.id}"><span class="grow">${esc(a.name)}</span><strong style="color:var(--yellow)">+ ${money(a.price_cents)}</strong></label>`).join("")}
    <label>Observações<input id="bObs" type="text" placeholder="Alguma outra observação?"></label>
    ${errorSlot}
    <button class="btn primary big" type="button" id="bAdd">Falta opção · ${money(m.price_cents)}</button>
    <div class="btn-row"><button class="btn ghost" type="button" onclick="renderAddItems()">Voltar</button></div>
  `);
  let qty = 1;
  const selectedAddons = () => [...document.querySelectorAll(".addon-check:checked")]
    .map((el) => state.addons.find((a) => a.id === Number(el.value)))
    .filter(Boolean);
  const missingGroups = () => BURGER_OPTION_GROUPS.filter((g) => !document.querySelector(`input[name="b_${g.key}"]:checked`));
  const refreshState = () => {
    $("#bQty").textContent = qty;
    for (const g of BURGER_OPTION_GROUPS) {
      const checked = document.querySelector(`input[name="b_${g.key}"]:checked`);
      const badge = $(`#badge_${g.key}`);
      if (badge) badge.classList.toggle("ok", Boolean(checked));
    }
    const addonsSum = selectedAddons().reduce((sum, a) => sum + (a.price_cents || 0), 0);
    const total = (m.price_cents + addonsSum) * qty;
    const missing = missingGroups();
    $("#bAdd").textContent = missing.length
      ? `Falta opção · ${money(total)}`
      : `Adicionar e continuar · ${money(total)}`;
  };
  $("#bMinus").onclick = () => { qty = Math.max(1, qty - 1); refreshState(); };
  $("#bPlus").onclick = () => { qty = Math.min(99, qty + 1); refreshState(); };
  document.querySelectorAll('input[type="radio"][name^="b_"], .addon-check').forEach((el) => {
    el.addEventListener("change", refreshState);
  });
  $("#bAdd").onclick = async () => {
    const missing = missingGroups();
    if (missing.length) {
      modalError(`Escolha: ${missing.map((g) => g.label).join(", ")}.`);
      const first = $(`#grp_${missing[0].key}`);
      if (first) first.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const chosenOptions = BURGER_OPTION_GROUPS.map((g) => document.querySelector(`input[name="b_${g.key}"]:checked`).value);
    const extraObs = $("#bObs").value.trim();
    const fullObs = extraObs ? `${chosenOptions.join(" · ")} · ${extraObs}` : chosenOptions.join(" · ");
    const chosen = selectedAddons().map((a) => ({ name: a.name, price_cents: a.price_cents }));
    try {
      await addItemToComanda(addState.comandaId, m, qty, chosen, fullObs);
      toast(`${m.name} lançado. Pode continuar.`);
      renderAddItems();
    } catch (err) { modalError(err.message); }
  };
}

// ---------- Juntar e transferir ----------
function openJoinTransfer(id) {
  const c = currentComanda(id);
  if (!c) return;
  const map = openByTable();
  const free = [];
  const occupiedOthers = [];
  for (let n = 1; n <= state.tableCount; n++) {
    if (n === c.table_number || (c.joined_tables || []).includes(n)) continue;
    const other = map.get(n);
    if (!other) free.push(n);
    else if (other.id !== c.id && other.table_number === n) occupiedOthers.push(other);
  }
  openModal(`
    ${modalHead(`Mesa ${c.table_number}`)}
    <div class="section-title">Transferir comanda para mesa livre</div>
    ${free.length ? `<div class="chips" style="justify-content:flex-start">${free.map((n) => `<button class="chip" type="button" onclick="transferTable(${c.id},${n})">Mesa ${n}</button>`).join("")}</div>` : `<div class="empty">Nenhuma mesa livre agora.</div>`}
    <div class="section-title">Juntar com outra mesa ocupada</div>
    ${occupiedOthers.length ? occupiedOthers.map((o) => `<button class="item-row" type="button" onclick="confirmJoin(${c.id},${o.id})"><div style="flex:1"><div class="name">Mesa ${o.table_number}</div><div class="sub">${money(CBLogic.subtotal(o.items))} em itens</div></div><div class="price">Juntar</div></button>`).join("") : `<div class="empty">Nenhuma outra mesa ocupada.</div>`}
    ${errorSlot}
    <div class="btn-row"><button class="btn ghost" type="button" onclick="openComanda(${c.id})">Voltar</button></div>
  `);
}

async function transferTable(id, target) {
  try {
    if (openByTable().get(target)) throw new Error(`A mesa ${target} já está ocupada.`);
    const updated = await patch("comandas", `id=eq.${id}&status=eq.open`, { table_number: target });
    if (!updated.length) throw new Error("Essa comanda já foi finalizada.");
    await loadBase(); renderMesas(); openComanda(id);
    toast(`Comanda transferida para a mesa ${target}.`);
  } catch (err) { modalError(err.message); }
}

function confirmJoin(mainId, otherId) {
  const main = currentComanda(mainId);
  const other = currentComanda(otherId);
  confirmModal("Juntar mesas?",
    `Os itens da mesa ${other.table_number} entram na conta da mesa ${main.table_number} e a mesa ${other.table_number} fica livre. Não dá para separar depois.`,
    "Juntar mesas", async () => {
      await patch("comanda_items", `comanda_id=eq.${otherId}`, { comanda_id: mainId });
      const joined = [...new Set([...(main.joined_tables || []), other.table_number, ...(other.joined_tables || [])])];
      await patch("comandas", `id=eq.${mainId}&status=eq.open`, { joined_tables: joined });
      await remove("comandas", `id=eq.${otherId}&status=eq.open`);
      await loadBase(); renderMesas(); openComanda(mainId);
      toast(`Mesas ${main.table_number} e ${other.table_number} juntadas.`);
    });
}

// ---------- Finalizar ----------
const checkout = { id: null, people: 1, discountText: "", discountType: "reais", servicePercent: 0, payments: [] };
const METHOD_LABEL = { pix: "Pix", dinheiro: "Dinheiro", cartao: "Cartão", outro: "Outro", cortesia: "Cortesia" };

function checkoutNumbers() {
  const c = currentComanda(checkout.id);
  const subtotal = CBLogic.subtotal(c ? c.items : []);
  let discount = 0;
  if (checkout.discountType === "percent") {
    const pct = Number(String(checkout.discountText).replace(",", ".")) || 0;
    discount = Math.round(subtotal * Math.min(100, Math.max(0, pct)) / 100);
  } else {
    discount = CBLogic.parsePrice(checkout.discountText || "0") || 0;
  }
  const totals = CBLogic.checkoutTotals(subtotal, discount, checkout.servicePercent);
  const paid = checkout.payments.reduce((s, p) => s + p.amount_cents, 0);
  return { ...totals, paid, remaining: totals.total - paid };
}

function openCheckout(id) {
  checkout.id = id;
  checkout.people = 1;
  checkout.discountText = "";
  checkout.discountType = "reais";
  checkout.servicePercent = 0;
  checkout.payments = [];
  renderCheckout();
}

function renderCheckout() {
  const c = currentComanda(checkout.id);
  if (!c) { closeModal(); renderMesas(); return; }
  const n = checkoutNumbers();
  const perPerson = CBLogic.splitPerPerson(n.total, checkout.people);
  openModal(`
    ${modalHead(`Finalizar mesa ${c.table_number}`)}
    <div class="line"><span>Subtotal</span><strong>${money(n.subtotal)}</strong></div>
    <div class="grid2">
      <label>Desconto<input id="ckDiscount" inputmode="decimal" placeholder="0,00" value="${esc(checkout.discountText)}"></label>
      <label>Tipo<select id="ckDiscountType"><option value="reais" ${checkout.discountType === "reais" ? "selected" : ""}>em reais</option><option value="percent" ${checkout.discountType === "percent" ? "selected" : ""}>em %</option></select></label>
    </div>
    <label>Taxa de serviço em %<input id="ckService" inputmode="decimal" placeholder="0" value="${checkout.servicePercent || ""}"></label>
    ${n.discount ? `<div class="line"><span>Desconto</span><strong>− ${money(n.discount)}</strong></div>` : ""}
    ${n.service ? `<div class="line"><span>Taxa de serviço</span><strong>+ ${money(n.service)}</strong></div>` : ""}
    <div class="line total-line"><span>Total</span><span class="v">${money(n.total)}</span></div>

    <label>Dividir entre quantas pessoas?</label>
    <div class="stepper" style="margin:4px 0">
      <button type="button" id="ckPeopleMinus">−</button><div class="qty" id="ckPeople">${checkout.people}</div><button type="button" id="ckPeoplePlus">+</button>
    </div>
    <p class="hint" style="padding:0">Dá <strong style="color:var(--yellow)">${money(perPerson)}</strong> por pessoa</p>

    <div class="section-title">Pagamento rápido do total</div>
    <div class="pay-grid">
      <button class="btn primary" type="button" onclick="quickPay('pix')">Pix total</button>
      <button class="btn primary" type="button" onclick="quickPay('dinheiro')">Dinheiro total</button>
      <button class="btn primary" type="button" onclick="quickPay('cartao')">Cartão total</button>
      <button class="btn" type="button" onclick="quickPay('cortesia')">Cortesia</button>
    </div>

    <details ${checkout.payments.length ? "open" : ""}>
      <summary>Pagamento misto, parte em cada forma</summary>
      ${checkout.payments.map((p, i) => `<div class="line"><span>${METHOD_LABEL[p.method]}${p.received_cents ? ` · recebido ${money(p.received_cents)} · troco ${money(p.change_cents || 0)}` : ""}</span><span><strong>${money(p.amount_cents)}</strong> <button class="btn small danger" type="button" onclick="removePayment(${i})">Tirar</button></span></div>`).join("")}
      <div class="line"><span>Já pago</span><strong>${money(n.paid)}</strong></div>
      <div class="line"><span>${n.remaining > 0 ? "Falta" : n.remaining < 0 ? "Passou" : "Conta fechada"}</span><strong style="color:${n.remaining === 0 ? "var(--green)" : "var(--yellow)"}">${money(Math.abs(n.remaining))}</strong></div>
      <div class="grid2">
        <label>Forma<select id="ckMethod"><option value="pix">Pix</option><option value="dinheiro">Dinheiro</option><option value="cartao">Cartão</option><option value="outro">Outro</option></select></label>
        <label>Valor<input id="ckAmount" inputmode="decimal" placeholder="${(Math.max(0, n.remaining) / 100).toFixed(2).replace(".", ",")}"></label>
      </div>
      <label id="ckReceivedWrap" class="hidden">Valor recebido em dinheiro, para o troco<input id="ckReceived" inputmode="decimal" placeholder="Ex.: 100,00"></label>
      <button class="btn block" type="button" id="ckAddPayment">Lançar pagamento</button>
      <button class="btn primary big" type="button" id="ckConfirmMixed" ${n.remaining === 0 && checkout.payments.length ? "" : "disabled"}>Confirmar e liberar a mesa</button>
    </details>
    ${errorSlot}
    <div class="btn-row"><button class="btn ghost" type="button" onclick="openComanda(${c.id})">Voltar para a comanda</button></div>
  `);

  const rerender = () => renderCheckout();
  $("#ckDiscount").addEventListener("change", (e) => { checkout.discountText = e.target.value; rerender(); });
  $("#ckDiscountType").addEventListener("change", (e) => { checkout.discountType = e.target.value; rerender(); });
  $("#ckService").addEventListener("change", (e) => {
    checkout.servicePercent = Math.min(100, Math.max(0, Number(String(e.target.value).replace(",", ".")) || 0));
    rerender();
  });
  $("#ckPeopleMinus").onclick = () => { checkout.people = Math.max(1, checkout.people - 1); rerender(); };
  $("#ckPeoplePlus").onclick = () => { checkout.people = Math.min(99, checkout.people + 1); rerender(); };
  const methodSel = $("#ckMethod");
  if (methodSel) {
    methodSel.addEventListener("change", () => {
      $("#ckReceivedWrap").classList.toggle("hidden", methodSel.value !== "dinheiro");
    });
    $("#ckAddPayment").onclick = () => {
      const amount = CBLogic.parsePrice($("#ckAmount").value);
      if (amount === null || amount <= 0) { modalError("Digite um valor válido, ex.: 50,00."); return; }
      const method = methodSel.value;
      const payment = { method, amount_cents: amount };
      if (method === "dinheiro") {
        const received = CBLogic.parsePrice($("#ckReceived").value || "");
        if (received !== null) {
          payment.received_cents = received;
          payment.change_cents = CBLogic.change(received, amount);
        }
      }
      checkout.payments.push(payment);
      rerender();
    };
    const confirmBtn = $("#ckConfirmMixed");
    if (confirmBtn) confirmBtn.onclick = () => finishCheckout(checkout.payments);
  }
}
function removePayment(index) { checkout.payments.splice(index, 1); renderCheckout(); }

function quickPay(method) {
  const n = checkoutNumbers();
  if (method === "cortesia") {
    checkout.discountType = "reais";
    checkout.discountText = (n.subtotal / 100).toFixed(2).replace(".", ",");
    checkout.servicePercent = 0;
    finishCheckout([{ method: "cortesia", amount_cents: 0 }]);
    return;
  }
  if (n.total <= 0) { modalError("O total está zerado. Use cortesia ou confira o desconto."); return; }
  if (method === "dinheiro") {
    openModal(`${modalHead("Dinheiro total")}
      <p style="line-height:1.6">Total de <strong style="color:var(--yellow)">${money(n.total)}</strong>. Quanto a pessoa entregou?</p>
      <label>Valor recebido<input id="quickReceived" inputmode="decimal" placeholder="Ex.: 100,00"></label>
      <p id="quickChange" class="hint" style="text-align:left;padding:6px 0"></p>
      ${errorSlot}
      <button class="btn primary big" type="button" id="quickConfirm">Confirmar e liberar a mesa</button>
      <div class="btn-row"><button class="btn ghost" type="button" onclick="renderCheckout()">Voltar</button></div>`);
    const input = $("#quickReceived");
    input.addEventListener("input", () => {
      const received = CBLogic.parsePrice(input.value);
      $("#quickChange").innerHTML = received === null ? "" :
        (received >= n.total ? `Troco: <strong style="color:var(--yellow)">${money(CBLogic.change(received, n.total))}</strong>` : `Faltam ${money(n.total - received)} para fechar a conta.`);
    });
    $("#quickConfirm").onclick = () => {
      const received = CBLogic.parsePrice(input.value);
      if (received === null) { modalError("Digite o valor recebido, ex.: 100,00."); return; }
      if (received < n.total) { modalError("O valor recebido é menor que o total. Use o pagamento misto para completar em outra forma."); return; }
      finishCheckout([{ method: "dinheiro", amount_cents: n.total, received_cents: received, change_cents: CBLogic.change(received, n.total) }]);
    };
    return;
  }
  finishCheckout([{ method, amount_cents: n.total }]);
}

async function finishCheckout(payments) {
  const c = currentComanda(checkout.id);
  if (!c) { modalError("Essa comanda não está mais aberta."); return; }
  const n = checkoutNumbers();
  const paid = payments.reduce((s, p) => s + p.amount_cents, 0);
  const courtesy = payments.length === 1 && payments[0].method === "cortesia";
  if (!courtesy && paid !== n.total) { modalError("Os pagamentos precisam somar exatamente o total da conta."); return; }
  try {
    const closed = await patch("comandas", `id=eq.${c.id}&status=eq.open`, {
      status: "closed",
      closed_at: new Date().toISOString(),
      people: checkout.people,
      subtotal_cents: n.subtotal,
      discount_cents: courtesy ? n.subtotal : n.discount,
      service_cents: courtesy ? 0 : n.service,
      total_cents: courtesy ? 0 : n.total,
      is_courtesy: courtesy
    });
    if (!closed.length) throw new Error("Essa mesa já foi finalizada.");
    try {
      for (const p of payments) await insert("payments", { comanda_id: c.id, ...p });
    } catch (err) {
      await patch("comandas", `id=eq.${c.id}`, { status: "open", closed_at: null }).catch(() => {});
      throw err;
    }
    await markClosingStale(c.business_date);
    closeModal();
    await refreshAll();
    toast(`Mesa ${c.table_number} finalizada e liberada.`);
  } catch (err) { modalError(err.message); }
}

// ---------- Caixa ----------
function caixaNumbers() {
  const sales = state.sales;
  const total = sales.reduce((s, x) => s + x.total_cents, 0);
  const byMethod = { pix: 0, dinheiro: 0, cartao: 0, outro: 0 };
  for (const sale of sales) {
    for (const p of sale.payments) if (byMethod[p.method] !== undefined) byMethod[p.method] += p.amount_cents;
  }
  const entries = state.cashEntries;
  const sumKind = (kind, onlyCash = false) => entries
    .filter((e) => e.kind === kind && (!onlyCash || e.payment_method === "dinheiro"))
    .reduce((s, e) => s + e.amount_cents, 0);
  const floatCents = sumKind("fundo");
  const withdrawals = sumKind("sangria");
  const expensesCash = sumKind("despesa", true);
  const expensesAll = sumKind("despesa");
  const expected = CBLogic.expectedCash({
    floatCents, cashSalesCents: byMethod.dinheiro, withdrawalsCents: withdrawals, cashExpensesCents: expensesCash
  });
  return {
    total, count: sales.length,
    ticket: sales.length ? Math.round(total / sales.length) : 0,
    byMethod, floatCents, withdrawals, expensesCash, expensesAll, expected
  };
}

function rankingAndPeak() {
  const items = new Map();
  const hours = new Map();
  for (const sale of state.sales) {
    for (const item of sale.items) {
      const cur = items.get(item.name) || { name: item.name, qty: 0, value: 0 };
      cur.qty += item.qty;
      cur.value += CBLogic.itemLineTotal(item);
      items.set(item.name, cur);
    }
    if (sale.closed_at) {
      const h = new Date(sale.closed_at).getHours();
      hours.set(h, (hours.get(h) || 0) + 1);
    }
  }
  const ranking = [...items.values()].sort((a, b) => b.qty - a.qty || b.value - a.value).slice(0, 10);
  const peak = [...hours.entries()].map(([hour, count]) => ({ hour, count })).sort((a, b) => a.hour - b.hour);
  const peakMax = Math.max(1, ...peak.map((p) => p.count));
  return { ranking, peak, peakMax };
}

function summaryText() {
  const { from, to, label } = periodRange();
  const n = caixaNumbers();
  const fmtDate = (d) => d.split("-").reverse().join("/");
  const lines = [
    `Fechamento Cowboy Burger (${label}${from === to ? ", " + fmtDate(from) : ", " + fmtDate(from) + " a " + fmtDate(to)})`,
    `Total vendido: ${money(n.total)} em ${n.count} ${n.count === 1 ? "mesa" : "mesas"}`,
    `Ticket médio: ${money(n.ticket)}`,
    `Pix: ${money(n.byMethod.pix)}`,
    `Dinheiro: ${money(n.byMethod.dinheiro)}`,
    `Cartão: ${money(n.byMethod.cartao)}`,
    `Outro: ${money(n.byMethod.outro)}`,
    `Fundo de caixa: ${money(n.floatCents)}`,
    `Sangrias: ${money(n.withdrawals)}`,
    `Despesas: ${money(n.expensesAll)}`,
    `Esperado em dinheiro na gaveta: ${money(n.expected)}`
  ];
  const closing = state.closings.find((c) => c.business_date === from && from === to);
  if (closing) {
    lines.push(`Dinheiro contado: ${money(closing.counted_cents)}`);
    lines.push(`Diferença: ${money(closing.difference_cents)}${closing.stale ? " (conferência desatualizada, o dia mudou depois)" : ""}`);
  }
  const { ranking } = rankingAndPeak();
  if (ranking.length) {
    lines.push("", "Mais vendidos:");
    ranking.slice(0, 5).forEach((r, i) => lines.push(`${i + 1}. ${r.name}, ${r.qty} un, ${money(r.value)}`));
  }
  if (state.caixaTruncated) lines.push("", "Atenção: período com mais de 1000 vendas, lista parcial.");
  return lines.join("\n");
}

function renderCaixa() {
  const box = $("#caixaContent");
  if (!box) return;
  if (state.loadingCaixa) { box.innerHTML = `<div class="empty">Carregando o caixa...</div>`; return; }
  const { from, to, label } = periodRange();
  const n = caixaNumbers();
  const singleDay = from === to;
  const closing = singleDay ? state.closings.find((c) => c.business_date === from) : null;
  const closingStale = closing && (closing.stale || closing.expected_cents !== n.expected);
  const { ranking, peak, peakMax } = rankingAndPeak();
  const text = summaryText();
  const waLink = `https://wa.me/?text=${encodeURIComponent(text)}`;

  box.innerHTML = `
    ${state.caixaTruncated ? `<div class="card"><strong style="color:var(--red)">Período com mais de 1000 vendas.</strong><p class="hint" style="text-align:left;padding:4px 0 0">A lista abaixo é parcial. Escolha um período menor para conferir e fechar o dia.</p></div>` : ""}
    <div class="kpis">
      <div class="kpi"><div class="v">${money(n.total)}</div><div class="l">Total vendido</div></div>
      <div class="kpi"><div class="v">${n.count}</div><div class="l">Mesas atendidas</div></div>
      <div class="kpi"><div class="v">${money(n.ticket)}</div><div class="l">Ticket médio</div></div>
    </div>

    <div class="card">
      <h2>Por forma de pagamento</h2>
      <div class="line"><span>Pix</span><strong>${money(n.byMethod.pix)}</strong></div>
      <div class="line"><span>Dinheiro</span><strong>${money(n.byMethod.dinheiro)}</strong></div>
      <div class="line"><span>Cartão</span><strong>${money(n.byMethod.cartao)}</strong></div>
      <div class="line"><span>Outro</span><strong>${money(n.byMethod.outro)}</strong></div>
    </div>

    <div class="card">
      <h2>Caixa em dinheiro ${singleDay ? "do dia" : "do período"}</h2>
      <div class="line"><span>Fundo de caixa</span><strong>${money(n.floatCents)}</strong></div>
      <div class="line"><span>Vendas em dinheiro</span><strong>${money(n.byMethod.dinheiro)}</strong></div>
      <div class="line"><span>Sangrias</span><strong>− ${money(n.withdrawals)}</strong></div>
      <div class="line"><span>Despesas pagas em dinheiro</span><strong>− ${money(n.expensesCash)}</strong></div>
      <div class="line total-line"><span>Esperado na gaveta</span><span class="v">${money(n.expected)}</span></div>
      ${state.cashEntries.length ? state.cashEntries.map((e) => `
        <div class="line"><span>${{ fundo: "Fundo", sangria: "Sangria", despesa: "Despesa" }[e.kind]}${e.description ? " · " + esc(e.description) : ""} <span class="muted">(${e.business_date.split("-").reverse().join("/")} · ${METHOD_LABEL[e.payment_method] || e.payment_method})</span></span>
        <span><strong>${money(e.amount_cents)}</strong> <button class="btn small danger" type="button" onclick="deleteCashEntry(${e.id},'${e.business_date}')">Tirar</button></span></div>`).join("") : ""}
      <div class="btn-row">
        <button class="btn" type="button" onclick="openCashEntry('fundo')">Fundo</button>
        <button class="btn" type="button" onclick="openCashEntry('sangria')">Sangria</button>
        <button class="btn" type="button" onclick="openCashEntry('despesa')">Despesa</button>
      </div>
      <p class="hint">Fundo, sangria e despesa novos entram no expediente de hoje. Sangria é a retirada de dinheiro da gaveta durante o dia.</p>
    </div>

    ${singleDay ? `<div class="card">
      <h2>Conferência do dia</h2>
      ${closing ? `<p>${closingStale ? `<span class="badge stale">Desatualizada</span> O dia mudou depois da conferência. Confira de novo.` : `<span class="badge">Conferido</span> Fechamento salvo.`}</p>
      <div class="line"><span>Contado salvo</span><strong>${money(closing.counted_cents)}</strong></div>
      <div class="line"><span>Diferença salva</span><strong>${money(closing.difference_cents)}</strong></div>` : `<p class="hint" style="text-align:left;padding:0">Conte o dinheiro da gaveta e salve a conferência do dia.</p>`}
      <label>Dinheiro contado<input id="countedInput" inputmode="decimal" placeholder="Ex.: 240,40" value="${closing ? (closing.counted_cents / 100).toFixed(2).replace(".", ",") : ""}"></label>
      <p id="countedDiff" class="hint" style="text-align:left;padding:4px 0"></p>
      <p id="closingError" class="error hidden"></p>
      <button class="btn primary block" type="button" id="saveClosingBtn" ${state.caixaTruncated ? "disabled" : ""}>Salvar conferência do dia</button>
    </div>` : `<div class="card"><h2>Conferência do dia</h2><p class="hint" style="text-align:left;padding:0">Para conferir e salvar o fechamento, escolha Hoje ou um único dia em Datas.</p></div>`}

    <div class="card">
      <h2>Resumo para o WhatsApp</h2>
      <a class="btn primary block" style="display:block;text-align:center;text-decoration:none" href="${waLink}" target="_blank" rel="noopener">Enviar resumo para o WhatsApp</a>
      <p class="hint">Abre o WhatsApp para você escolher o grupo ou a conversa.</p>
      <button class="btn ghost block" type="button" id="copySummaryBtn">Copiar resumo</button>
      <details><summary>Ver o texto do resumo</summary><pre class="summary">${esc(text)}</pre></details>
    </div>

    <div class="card">
      <h2>Mais vendidos</h2>
      ${ranking.length ? ranking.map((r, i) => `<div class="line"><span>${i + 1}. ${esc(r.name)} <span class="muted">${r.qty} un</span></span><strong>${money(r.value)}</strong></div>`).join("") : `<div class="empty">Nenhuma venda no período.</div>`}
    </div>

    <div class="card">
      <h2>Horário de pico</h2>
      ${peak.length ? peak.map((p) => `<div class="bar-row"><span>${String(p.hour).padStart(2, "0")}h</span><div class="bar-track"><div class="bar-fill" style="width:${Math.round(p.count / peakMax * 100)}%"></div></div><span>${p.count} ${p.count === 1 ? "mesa" : "mesas"}</span></div>`).join("") : `<div class="empty">Nenhuma venda no período.</div>`}
    </div>

    <div class="card">
      <h2>Histórico de vendas, ${esc(label)}</h2>
      ${state.sales.length ? state.sales.map((s) => `
        <div class="line sale" onclick="openSale(${s.id})">
          <span><strong>Mesa ${s.table_number}${(s.joined_tables || []).length ? " junto com " + s.joined_tables.join(", ") : ""}</strong>${s.is_courtesy ? ' <span class="badge">Cortesia</span>' : ""}
          <br><span class="muted">${s.business_date.split("-").reverse().join("/")} · fechou ${s.closed_at ? new Date(s.closed_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : ""} · ${s.items.reduce((a, i) => a + i.qty, 0)} itens · ${s.payments.map((p) => METHOD_LABEL[p.method]).join(", ")}</span></span>
          <strong>${money(s.total_cents)}</strong>
        </div>`).join("") : `<div class="empty">Nenhuma venda finalizada no período.</div>`}
    </div>
  `;

  const copyBtn = $("#copySummaryBtn");
  if (copyBtn) copyBtn.onclick = async () => {
    try { await navigator.clipboard.writeText(summaryText()); toast("Resumo copiado. É só colar onde quiser."); }
    catch { toast("Não foi possível copiar. Abra o texto do resumo e copie na mão.", true); }
  };
  const counted = $("#countedInput");
  if (counted) {
    const showDiff = () => {
      const value = CBLogic.parsePrice(counted.value);
      $("#countedDiff").innerHTML = value === null ? "" :
        `Diferença para o esperado: <strong style="color:${value - n.expected === 0 ? "var(--green)" : "var(--yellow)"}">${money(value - n.expected)}</strong>`;
    };
    counted.addEventListener("input", showDiff);
    showDiff();
    $("#saveClosingBtn").onclick = () => saveClosing(from);
  }
}

async function saveClosing(businessDate) {
  const errEl = $("#closingError");
  const counted = CBLogic.parsePrice($("#countedInput").value);
  if (counted === null) {
    errEl.textContent = "Digite o dinheiro contado, ex.: 240,40.";
    errEl.classList.remove("hidden");
    return;
  }
  if (state.loadingCaixa || state.caixaTruncated) {
    errEl.textContent = "Aguarde o caixa carregar por completo antes de salvar a conferência.";
    errEl.classList.remove("hidden");
    return;
  }
  const n = caixaNumbers();
  const row = {
    business_date: businessDate,
    expected_cents: n.expected,
    counted_cents: counted,
    difference_cents: counted - n.expected,
    total_sales_cents: n.total,
    cash_sales_cents: n.byMethod.dinheiro,
    float_cents: n.floatCents,
    withdrawals_cents: n.withdrawals,
    expenses_cash_cents: n.expensesCash,
    stale: false,
    snapshot: { byMethod: n.byMethod, count: n.count, savedAt: new Date().toISOString() },
    closed_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
  try {
    await api("day_closings", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(row)
    });
    await loadCaixa();
    toast("Conferência do dia salva.");
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove("hidden");
  }
}

function openCashEntry(kind) {
  const titles = { fundo: "Registrar fundo de caixa", sangria: "Registrar sangria", despesa: "Registrar despesa" };
  openModal(`${modalHead(titles[kind])}
    <label>Valor em reais<input id="entryAmount" inputmode="decimal" placeholder="Ex.: 100,00"></label>
    <label>Descrição, opcional<input id="entryDesc" type="text" placeholder="${kind === "despesa" ? "Ex.: gelo, gás, motoboy" : "Ex.: abertura, retirada para o cofre"}"></label>
    ${kind === "despesa" ? `<label>Forma de pagamento<select id="entryMethod"><option value="dinheiro">Dinheiro</option><option value="pix">Pix</option><option value="cartao">Cartão</option><option value="outro">Outro</option></select></label>
    <p class="hint" style="text-align:left;padding:0">Só despesa paga em dinheiro sai da gaveta na conferência.</p>` : ""}
    ${errorSlot}
    <button class="btn primary big" type="button" id="entrySave">${titles[kind]}</button>
    <div class="btn-row"><button class="btn ghost" type="button" onclick="closeModal()">Voltar</button></div>`);
  $("#entrySave").onclick = async () => {
    const amount = CBLogic.parsePrice($("#entryAmount").value);
    if (amount === null || amount <= 0) { modalError("Digite o valor, ex.: 100,00."); return; }
    const businessDate = todayBusiness();
    try {
      await insert("cash_entries", {
        business_date: businessDate,
        kind,
        description: $("#entryDesc").value.trim() || null,
        amount_cents: amount,
        payment_method: kind === "despesa" ? $("#entryMethod").value : "dinheiro"
      });
      await markClosingStale(businessDate);
      closeModal();
      await loadCaixa();
      toast("Registro salvo no caixa de hoje.");
    } catch (err) { modalError(err.message); }
  };
}

function deleteCashEntry(id, businessDate) {
  confirmModal("Tirar este registro?", "Ele sai do caixa e a conferência do dia fica marcada como desatualizada.", "Tirar registro", async () => {
    await remove("cash_entries", `id=eq.${id}`);
    await markClosingStale(businessDate);
    closeModal();
    await loadCaixa();
    toast("Registro removido.");
  });
}

function openSale(id) {
  const s = state.sales.find((x) => x.id === id);
  if (!s) return;
  openModal(`${modalHead(`Mesa ${s.table_number}${(s.joined_tables || []).length ? " junto com " + s.joined_tables.join(", ") : ""}`)}
    <p class="hint" style="text-align:left;padding:0">Expediente de ${s.business_date.split("-").reverse().join("/")} · abriu ${new Date(s.opened_at).toLocaleString("pt-BR")} · fechou ${s.closed_at ? new Date(s.closed_at).toLocaleString("pt-BR") : ""}</p>
    ${s.items.map((item) => `<div class="line"><span>${item.qty} × ${esc(item.name)}${(item.addons || []).length ? `<br><span class="muted">+ ${item.addons.map((a) => esc(a.name)).join(", ")}</span>` : ""}${item.observation ? `<br><span class="muted">Obs.: ${esc(item.observation)}</span>` : ""}</span><strong>${money(CBLogic.itemLineTotal(item))}</strong></div>`).join("")}
    <div class="line"><span>Subtotal</span><strong>${money(s.subtotal_cents)}</strong></div>
    ${s.discount_cents ? `<div class="line"><span>Desconto</span><strong>− ${money(s.discount_cents)}</strong></div>` : ""}
    ${s.service_cents ? `<div class="line"><span>Taxa de serviço</span><strong>+ ${money(s.service_cents)}</strong></div>` : ""}
    <div class="line"><span>Pessoas</span><strong>${s.people}</strong></div>
    ${s.payments.map((p) => `<div class="line"><span>${METHOD_LABEL[p.method]}${p.received_cents ? ` · recebido ${money(p.received_cents)} · troco ${money(p.change_cents || 0)}` : ""}</span><strong>${money(p.amount_cents)}</strong></div>`).join("")}
    <div class="line total-line"><span>Total</span><span class="v">${money(s.total_cents)}</span></div>
    ${errorSlot}
    <div class="btn-row">
      <button class="btn" type="button" onclick="reopenSale(${s.id})">Reabrir para corrigir</button>
      <button class="btn danger" type="button" onclick="deleteSale(${s.id})">Excluir venda</button>
    </div>
    <div class="btn-row"><button class="btn ghost" type="button" onclick="closeModal()">Voltar</button></div>`);
}

async function reopenSale(id) {
  const s = state.sales.find((x) => x.id === id);
  if (!s) return;
  try {
    await loadBase();
    if (s.table_number > state.tableCount) {
      modalError(`A mesa ${s.table_number} não existe mais no salão de ${state.tableCount} mesas. Aumente a quantidade em + Mesas antes de reabrir.`);
      return;
    }
    const map = openByTable();
    if (map.get(s.table_number)) { modalError(`A mesa ${s.table_number} está ocupada agora. Finalize a comanda atual antes de reabrir esta venda.`); return; }
    const joinedBusy = (s.joined_tables || []).filter((n) => map.get(n));
    const joined = joinedBusy.length ? [] : (s.joined_tables || []);
    await remove("payments", `comanda_id=eq.${id}`);
    const updated = await patch("comandas", `id=eq.${id}&status=eq.closed`, {
      status: "open", closed_at: null, joined_tables: joined,
      discount_cents: 0, service_cents: 0, total_cents: 0, is_courtesy: false
    });
    if (!updated.length) throw new Error("Essa venda já foi reaberta ou excluída.");
    await markClosingStale(s.business_date);
    await refreshAll();
    openComanda(id);
    toast(joinedBusy.length ? "Venda reaberta. A mesa juntada estava ocupada e foi desvinculada." : "Venda reaberta para corrigir.");
  } catch (err) { modalError(err.message); }
}

function deleteSale(id) {
  const s = state.sales.find((x) => x.id === id);
  confirmModal("Excluir esta venda?", `A venda da mesa ${s.table_number} de ${money(s.total_cents)} sai do histórico e do caixa.`, "Excluir venda", async () => {
    const deleted = await remove("comandas", `id=eq.${id}&status=eq.closed`);
    if (!deleted.length) throw new Error("Essa venda já foi reaberta ou excluída.");
    await markClosingStale(s.business_date);
    closeModal();
    await refreshAll();
    toast("Venda excluída.");
  });
}

// ---------- Cardápio editável ----------
function renderMenuAdmin() {
  const box = $("#menuAdmin");
  if (!box) return;
  const cat = state.menuCat;
  const isAddon = cat === "adicionais";
  const list = isAddon ? state.addons : state.menu.filter((m) => m.category === cat);
  box.innerHTML = `
    ${list.length ? list.map((m) => `
      <div class="item-row">
        <div style="flex:1;min-width:0"><div class="name">${esc(m.name)}</div><div class="sub">${m.active ? "Ativo" : "Oculto"}</div></div>
        <div class="price">${isAddon ? "+ " : ""}${money(m.price_cents)}</div>
        <button class="btn small" type="button" onclick="openMenuEdit(${m.id})">Editar</button>
      </div>`).join("") : `<div class="empty">Nenhum item nesta categoria.</div>`}
    <button class="btn primary big" type="button" onclick="openMenuEdit(null)">+ Novo ${isAddon ? "adicional" : "item"}</button>
    <p class="hint">Preço novo vale para os próximos lançamentos. Vendas já salvas mantêm o preço da época.</p>`;
}

function openMenuEdit(id) {
  const cat = state.menuCat;
  const isAddon = cat === "adicionais";
  const item = id ? (isAddon ? state.addons : state.menu).find((m) => m.id === id) : null;
  openModal(`${modalHead(item ? "Editar" : "Novo item")}
    <label>Nome<input id="menuName" type="text" value="${esc(item ? item.name : "")}" placeholder="Nome do item"></label>
    ${isAddon ? "" : `<label>Categoria<select id="menuCategory">
      <option value="burgers" ${(item ? item.category : cat) === "burgers" ? "selected" : ""}>Burgers</option>
      <option value="porcoes" ${(item ? item.category : cat) === "porcoes" ? "selected" : ""}>Porções</option>
      <option value="bebidas" ${(item ? item.category : cat) === "bebidas" ? "selected" : ""}>Bebidas</option>
    </select></label>`}
    <label>Preço em reais<input id="menuPrice" inputmode="decimal" placeholder="Ex.: 25,00" value="${item ? (item.price_cents / 100).toFixed(2).replace(".", ",") : ""}"></label>
    <label class="check-row"><input type="checkbox" id="menuActive" ${!item || item.active ? "checked" : ""}><span class="grow">Aparece no lançamento</span></label>
    ${errorSlot}
    <button class="btn primary big" type="button" id="menuSave">Salvar</button>
    ${item ? `<div class="btn-row"><button class="btn danger" type="button" id="menuDelete">Excluir</button></div>` : ""}
    <div class="btn-row"><button class="btn ghost" type="button" onclick="closeModal()">Voltar</button></div>`);
  $("#menuSave").onclick = async () => {
    const name = $("#menuName").value.trim();
    const price = CBLogic.parsePrice($("#menuPrice").value);
    if (!name) { modalError("Digite o nome do item."); return; }
    if (price === null) { modalError("Digite um preço válido, ex.: 25,00."); return; }
    const row = { name, price_cents: price, active: $("#menuActive").checked };
    if (!isAddon) row.category = $("#menuCategory").value;
    try {
      const table = isAddon ? "addons" : "menu_items";
      if (item) await patch(table, `id=eq.${item.id}`, row);
      else await insert(table, { ...row, sort_order: 999 });
      closeModal();
      await loadBase(); renderMenuAdmin(); renderMesas();
      toast("Cardápio atualizado.");
    } catch (err) { modalError(err.message); }
  };
  const del = $("#menuDelete");
  if (del) del.onclick = () => {
    confirmModal("Excluir do cardápio?", `"${item.name}" sai do lançamento. Vendas antigas continuam com nome e preço da época.`, "Excluir", async () => {
      await remove(isAddon ? "addons" : "menu_items", `id=eq.${item.id}`);
      closeModal();
      await loadBase(); renderMenuAdmin();
      toast("Item excluído do cardápio.");
    });
  };
}

// ---------- Quantidade de mesas ----------
function openTableCount() {
  let value = state.tableCount;
  const presets = [10, 15, 20, 25, 30, 40, 50];
  const draw = () => {
    openModal(`${modalHead("QUANTAS MESAS VOCÊ TEM?", true)}
      <p class="hint" style="padding:0">Escolha a quantidade do seu salão: 20, 30, quantas forem. Fica salvo para os próximos acessos.</p>
      <div class="stepper">
        <button type="button" id="tcMinus">−</button>
        <input class="qty" id="tcInput" inputmode="numeric" style="width:130px;text-align:center;font-size:2.2rem;font-weight:800" value="${value}">
        <button type="button" id="tcPlus">+</button>
      </div>
      <p class="hint" style="padding:0">mesas no salão</p>
      <div class="chips">${presets.map((p) => `<button class="chip ${value === p ? "active" : ""}" type="button" data-preset="${p}">${p}</button>`).join("")}</div>
      ${errorSlot}
      <button class="btn primary big" type="button" id="tcSave">Salvar salão com ${value} mesas</button>
      <div class="btn-row"><button class="btn ghost" type="button" onclick="closeModal()">Voltar para as mesas</button></div>`);
    $("#tcMinus").onclick = () => { value = Math.max(1, value - 1); draw(); };
    $("#tcPlus").onclick = () => { value = Math.min(200, value + 1); draw(); };
    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.onclick = () => { value = Number(btn.dataset.preset); draw(); };
    });
    $("#tcInput").addEventListener("change", (e) => {
      const parsed = parseInt(e.target.value, 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 200) { modalError("Digite de 1 a 200 mesas."); return; }
      value = parsed; draw();
    });
    $("#tcSave").onclick = async () => {
      const map = openByTable();
      const blocked = [...map.keys()].filter((n) => n > value);
      if (blocked.length) {
        modalError(`A mesa ${Math.max(...blocked)} está ocupada. Finalize ela antes de reduzir para ${value} mesas.`);
        return;
      }
      try {
        await patch("settings", "id=eq.1", { table_count: value, updated_at: new Date().toISOString() });
        state.tableCount = value;
        closeModal(); renderMesas();
        toast(`Pronto: salão com ${value} mesas. A quantidade fica salva.`);
      } catch (err) { modalError(err.message); }
    };
  };
  draw();
}

// ---------- Navegação e entrada ----------
function showScreen(name) {
  for (const screen of ["mesas", "caixa", "cardapio"]) {
    $("#screen" + screen[0].toUpperCase() + screen.slice(1)).classList.toggle("hidden", screen !== name);
  }
  document.querySelectorAll(".bottom-nav button[data-screen]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.screen === name);
  });
  if (name === "caixa") loadCaixa();
  if (name === "cardapio") renderMenuAdmin();
  if (name === "mesas") renderMesas();
  window.scrollTo({ top: 0 });
}

const ACCESS_KEY = "cowboy-mesas-unlocked";
const ACCESS_PASS = "Cowboy321On";

function isUnlocked() {
  try { return localStorage.getItem(ACCESS_KEY) === "1"; } catch { return false; }
}
function setUnlocked(ok) {
  try {
    if (ok) localStorage.setItem(ACCESS_KEY, "1");
    else localStorage.removeItem(ACCESS_KEY);
  } catch { /* ignore */ }
}

function showOnly(view) {
  $("#setupView").classList.toggle("hidden", view !== "setup");
  $("#pinView").classList.toggle("hidden", view !== "pin");
  $("#appView").classList.toggle("hidden", view !== "app");
}

let deferredInstall = null;
if (typeof window !== "undefined") window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstall = event;
  $("#installBtn").classList.remove("hidden");
  $("#installBtnPin").classList.remove("hidden");
});
async function promptInstall() {
  if (!deferredInstall) {
    toast("No menu do navegador, toque em Instalar aplicativo ou Adicionar à tela inicial.");
    return;
  }
  deferredInstall.prompt();
  await deferredInstall.userChoice.catch(() => null);
  deferredInstall = null;
  $("#installBtn").classList.add("hidden");
  $("#installBtnPin").classList.add("hidden");
}

async function enterApp() {
  showOnly("app");
  $("#headerInfo").textContent = "Controle de mesas e caixa";
  try {
    await refreshAll();
  } catch (err) {
    toast("Não foi possível carregar os dados: " + err.message, true);
  }
}

if (typeof document !== "undefined") document.addEventListener("DOMContentLoaded", async () => {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  $("#installBtn").addEventListener("click", promptInstall);
  $("#installBtnPin").addEventListener("click", promptInstall);

  if (!CONFIGURED) { showOnly("setup"); return; }

  document.querySelectorAll(".bottom-nav button[data-screen]").forEach((btn) => {
    btn.addEventListener("click", () => showScreen(btn.dataset.screen));
  });
  $("#plusMesasBtn").addEventListener("click", openTableCount);
  document.querySelectorAll("#periodTabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#periodTabs button").forEach((b) => b.classList.toggle("active", b === btn));
      state.period = btn.dataset.period;
      $("#customDates").classList.toggle("hidden", state.period !== "datas");
      if (state.period === "datas") {
        if (!state.dateFrom) { state.dateFrom = todayBusiness(); state.dateTo = todayBusiness(); }
        $("#dateFrom").value = state.dateFrom;
        $("#dateTo").value = state.dateTo;
      }
      loadCaixa();
    });
  });
  $("#applyDates").addEventListener("click", () => {
    const from = $("#dateFrom").value;
    const to = $("#dateTo").value;
    const errEl = $("#caixaError");
    const validDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(new Date(d + "T12:00:00").getTime());
    if (!validDate(from) || !validDate(to)) {
      errEl.textContent = "Escolha as duas datas do período.";
      errEl.classList.remove("hidden");
      return;
    }
    if (from > to) {
      errEl.textContent = "A data inicial está depois da final. Confira o período.";
      errEl.classList.remove("hidden");
      return;
    }
    if (to > todayBusiness()) {
      errEl.textContent = "A data final não pode ser no futuro.";
      errEl.classList.remove("hidden");
      return;
    }
    errEl.classList.add("hidden");
    state.dateFrom = from;
    state.dateTo = to;
    loadCaixa();
  });
  document.querySelectorAll("#menuTabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#menuTabs button").forEach((b) => b.classList.toggle("active", b === btn));
      state.menuCat = btn.dataset.cat;
      renderMenuAdmin();
    });
  });
  $("#logoutBtn").addEventListener("click", () => {
    setUnlocked(false);
    $("#accessPassword").value = "";
    $("#pinError").classList.add("hidden");
    showOnly("pin");
  });
  $("#pinForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const errEl = $("#pinError");
    const pass = $("#accessPassword").value;
    if (pass !== ACCESS_PASS) {
      errEl.textContent = "Senha incorreta. Tente novamente.";
      errEl.classList.remove("hidden");
      return;
    }
    errEl.classList.add("hidden");
    setUnlocked(true);
    await enterApp();
  });

  setInterval(() => {
    if (!$("#appView").classList.contains("hidden") && !$("#screenMesas").classList.contains("hidden") && !$("#modalRoot").innerHTML) {
      renderMesas();
    }
  }, 60000);

  if (isUnlocked()) await enterApp();
  else showOnly("pin");
});

// Funções chamadas pelos botões da tela.
if (typeof window !== "undefined") Object.assign(window, {
  closeModal, tapTable, openComanda, changeQty, discardComanda, openAddItems, setAddCat,
  tapMenuItem, renderAddItems, openJoinTransfer, transferTable, confirmJoin, openCheckout,
  renderCheckout, removePayment, quickPay, openCashEntry, deleteCashEntry, openSale,
  reopenSale, deleteSale, openMenuEdit
});
