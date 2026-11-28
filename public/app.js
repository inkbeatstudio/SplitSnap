import { T, LANGS } from "./i18n.js";
import { parseReceipt, ocr } from "./parser.js";
import * as P from "./pay.js";

const CUR = ["UAH", "EUR", "USD", "GBP", "PLN", "CZK", "CHF", "CAD", "AUD", "TRY", "JPY", "INR", "BRL", "MXN", "SEK", "NOK", "DKK", "RON", "HUF", "GEL", "MDL", "KZT"];
const COL = ["#e6007e", "#1f6fff", "#ff6a00", "#7a3cff", "#00a389", "#c99700", "#e5243b", "#0aa4c4", "#6b8e00", "#b5179e"];
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nid = () => Math.random().toString(36).slice(2, 9);
const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } } };

// ---------- state ----------
const navLang = (navigator.language || "en").slice(0, 2);
let LANG = ls.get("ss-lang", LANGS[navLang] ? navLang : "en");
const t = (k, ...a) => { const v = (T[LANG] || T.en)[k] ?? T.en[k]; return typeof v === "function" ? v(...a) : v; };
const emptyBill = cur => ({ v: 1, cur, tip: 0, tax: 0, disc: 0, people: [], items: [], payer: null, pay: {}, paid: {} });
function sample() {
  const p = ["Anna", "Max", "Olena", "Tom"].map((n, i) => ({ id: "p" + i, name: n, c: COL[i] }));
  return { ...emptyBill(navLang === "uk" ? "UAH" : "USD"), tip: 10, people: p, payer: "p0", isSample: true,
    items: [{ id: "i1", name: "Margherita", price: 12.5, qty: 1, who: ["p0", "p1"] }, { id: "i2", name: "Pepperoni", price: 14, qty: 1, who: ["p2", "p3"] }, { id: "i3", name: "Caesar salad", price: 9, qty: 1, who: ["p0"] }, { id: "i4", name: "Lemonade", price: 3.5, qty: 4, who: [] }, { id: "i5", name: "Tiramisu", price: 7, qty: 1, who: ["p1", "p2"] }] };
}
const fix = s => ({ ...emptyBill(s.cur || "USD"), ...s, pay: s.pay || {}, paid: s.paid || {} });

const params = new URLSearchParams(location.search);
const ROOM = /^[A-Za-z0-9]{6,16}$/.test(params.get("r") || "") ? params.get("r") : null;
let ME = ROOM ? ls.get("ss-me-" + ROOM, null) : null;
let S, fromLink = false, SERVER = false;
// Saved once in settings, applied to every new bill: { name, pay: {name, iban, ipn, card, paypal, revolut, mono} }
let PROFILE = ls.get("ss-profile", null) || { name: "", pay: ls.get("ss-pay", {}) };
const hasPay = o => !!o && Object.keys(o).some(k => k !== "name" && o[k]);
const profilePay = () => ({ ...PROFILE.pay, name: PROFILE.pay.name || PROFILE.name });
function applyProfile() {
  if (S.isSample || !PROFILE.name) return;
  if (!ROOM && !S.people.some(p => p.id === S.selfId)) {
    const me = { id: nid(), name: PROFILE.name.slice(0, 24), c: COL[0] };
    S.people.forEach((p, i) => p.c = COL[(i + 1) % COL.length]);
    S.people.unshift(me); S.selfId = me.id; if (!S.payer) S.payer = me.id;
  }
  const self = ROOM ? ME : S.selfId;
  if (self && S.payer === self && hasPay(PROFILE.pay) && !hasPay(S.pay)) S.pay = profilePay();
}

function loadLocal() {
  const h = location.hash;
  if (h.startsWith("#s") && h.length > 3) {
    try { S = fix(JSON.parse(decodeURIComponent(escape(atob(h.slice(2).replace(/-/g, "+").replace(/_/g, "/")))))); S.isSample = false; fromLink = true; return; } catch (e) { }
  }
  const d = ls.get("ss-bill", null); S = d ? fix(d) : sample();
}

// ---------- money ----------
function money(v) { try { return new Intl.NumberFormat(LANG === "uk" ? "uk-UA" : undefined, { style: "currency", currency: S.cur }).format(v); } catch (e) { return v.toFixed(2) + " " + S.cur; } }
function compute() {
  const ids = S.people.map(p => p.id), per = {}; let sub = 0;
  S.people.forEach(p => per[p.id] = { sub: 0, lines: [] });
  for (const it of S.items) {
    const amt = (+it.price || 0) * (+it.qty || 1); sub += amt;
    let who = it.who.filter(w => ids.includes(w)); if (!who.length) who = ids; if (!who.length) continue;
    const sh = amt / who.length;
    who.forEach(w => { per[w].sub += sh; per[w].lines.push([(it.name || t("itemPh")) + (who.length > 1 ? ` ÷${who.length}` : ""), sh]); });
  }
  const disc = Math.min(+S.disc || 0, sub), after = sub - disc, tip = after * (+S.tip || 0) / 100, tax = after * (+S.tax || 0) / 100, total = after + tip + tax;
  S.people.forEach(p => { const r = sub ? per[p.id].sub / sub : 0; per[p.id].total = Math.round(r * total * 100) / 100; per[p.id].ratio = r; });
  return { sub, disc, tip, tax, total, per };
}
const payer = () => S.people.find(p => p.id === S.payer) || null;
const debtors = r => S.people.filter(p => p.id !== S.payer && r.per[p.id].total > 0.004);

// ---------- persistence / sync ----------
let ws = null, wsTimer = null, setTimer = null, online = 0, backoff = 800;
function save() { if (!ROOM) ls.set("ss-bill", S); }
function sendOp(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
function commit(op) {
  if (S.isSample && op) { S.isSample = false; }
  if (!ROOM) return save();
  if (op && op.op !== "set") return sendOp(op);
  clearTimeout(setTimer); setTimer = setTimeout(() => { const { isSample, ...st } = S; sendOp({ op: "set", state: st }); }, 250);
}
function connect() {
  const url = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/rooms/" + ROOM + "/ws";
  try { ws = new WebSocket(url); } catch (e) { return retry(); }
  ws.onopen = () => { backoff = 800; roomBar(true); };
  ws.onmessage = e => {
    let m; try { m = JSON.parse(e.data); } catch (x) { return; }
    if (m.type === "state") { S = fix(m.state); S.isSample = false; if (ME && S.payer === ME && !hasPay(S.pay) && hasPay(PROFILE.pay)) roomSelf(); renderKeepFocus(); if (!ME || !S.people.some(p => p.id === ME)) openWho(); }
    else if (m.type === "presence") { online = m.n; roomBar(true); }
    else if (m.type === "error") { banner(t("roomErr")); }
  };
  ws.onclose = () => { roomBar(false); retry(); };
}
function retry() { clearTimeout(wsTimer); wsTimer = setTimeout(connect, backoff); backoff = Math.min(backoff * 1.7, 10000); }
function roomBar(ok) {
  $("roombar").classList.toggle("on", !!ROOM);
  $("dot").classList.toggle("off", !ok);
  $("roomTxt").textContent = ok ? t("online", Math.max(online, 1)) : t("offline");
}
const roomUrl = () => location.origin + location.pathname + "?r=" + ROOM;

// ---------- render ----------
function renderStatic() {
  document.documentElement.lang = LANG;
  $("lang").innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}"${k === LANG ? " selected" : ""}>${v}</option>`).join("");
  $("cur").innerHTML = CUR.map(c => `<option${c === S.cur ? " selected" : ""}>${c}</option>`).join("");
  document.querySelectorAll("[data-t]").forEach(e => { const v = t(e.dataset.t); if (typeof v === "string") e.textContent = v; });
  document.querySelectorAll("[data-tp]").forEach(e => e.placeholder = t(e.dataset.tp));
  for (const k of ["tip", "tax", "disc"]) if (document.activeElement !== $(k)) $(k).value = S[k] || "";
  $("sampleNote").hidden = !S.isSample;
  $("liveBtn").hidden = $("liveHint").hidden = !SERVER || !!ROOM;
  if (fromLink && !ROOM) banner(t("sharedLink"));
}
function banner(s) { $("banner").textContent = s; $("banner").hidden = !s; }
function renderPeople() {
  $("people").innerHTML = S.people.length ? S.people.map(p => `<span class="chip on" style="--c:${p.c}"><span>${esc(p.name)}</span><button class="x" data-del="${p.id}" aria-label="Remove ${esc(p.name)}">×</button></span>`).join("") : `<div class="empty">${t("noPeople")}</div>`;
  $("payers").innerHTML = S.people.map(p => `<button class="chip${p.id === S.payer ? " on" : ""}" style="--c:${p.c}" data-payer="${p.id}"><i></i>${esc(p.name)}</button>`).join("");
}
function renderItems() {
  const meC = (S.people.find(p => p.id === ME) || {}).c || "";
  $("items").innerHTML = S.items.length ? S.items.map(it => `<div class="item${ME && it.who.includes(ME) ? " mine" : ""}" data-id="${it.id}" style="--c:${meC}"><div class="ih"><input data-f="name" value="${esc(it.name)}" placeholder="${esc(t("itemPh"))}" aria-label="${esc(t("itemPh"))}"><input class="q" data-f="qty" type="number" min="1" step="1" inputmode="numeric" value="${esc(it.qty)}" aria-label="Qty"><input class="p" data-f="price" type="number" min="0" step="0.01" inputmode="decimal" value="${esc(it.price)}" aria-label="Price"><button data-rm aria-label="Remove">×</button></div><div class="chips">${S.people.map(p => `<button class="chip${it.who.includes(p.id) ? " on" : ""}${p.id === ME ? " me" : ""}" style="--c:${p.c}" data-tog="${p.id}"><i></i>${esc(p.name)}</button>`).join("")}</div></div>`).join("") : `<div class="empty">${t("noItems")}</div>`;
}
function payButtons(p, amount) {
  const pay = S.pay || {}, pr = payer(), out = [];
  if (!pr) return "";
  const nbu = S.cur === "UAH" ? P.nbuLink(pay, amount, t("purpose")) : null;
  const epc = S.cur === "EUR" ? P.epcPayload(pay, amount, t("purpose")) : null;
  if (nbu) out.push(`<a class="btn sm pri" href="${esc(nbu)}" target="_blank" rel="noopener">${t("payBank")}</a>`);
  if (nbu || epc) out.push(`<button class="sm" data-qr="${p.id}">${t("showQr")}</button>`);
  if (pay.card) out.push(`<button class="sm" data-copy="${esc(P.cleanCard(pay.card))}">${t("copyCard")}</button>`);
  if (pay.iban) out.push(`<button class="sm" data-copy="${esc(P.cleanIban(pay.iban))}">${t("copyIban")}</button>`);
  const pp = P.paypalLink(pay.paypal, amount, S.cur); if (pp) out.push(`<a class="btn sm" href="${esc(pp)}" target="_blank" rel="noopener">PayPal</a>`);
  const rv = P.revolutLink(pay.revolut); if (rv) out.push(`<a class="btn sm" href="${esc(rv)}" target="_blank" rel="noopener">Revolut</a>`);
  const mo = pay.mono && P.safeUrl(pay.mono); if (mo) out.push(`<a class="btn sm" href="${esc(mo)}" target="_blank" rel="noopener">${t("mono")}</a>`);
  if (!out.length) return `<p class="hint">${t("noDetails")}</p>`;
  out.push(`<button class="sm" data-copy="${(Math.round(amount * 100) / 100).toFixed(2)}">${t("copyAmt")}</button>`);
  return `<div class="paybox">${out.join("")}</div>`;
}
function statusPill(pid) { const s = S.paid[pid]; return s ? `<span class="st ${s}">${s === "ok" ? t("stOk") : t("stSent")}</span>` : ""; }
function renderResult() {
  const r = compute(), pr = payer();
  $("total").textContent = money(r.total);
  const bits = [`${t("subL")} ${money(r.sub)}`];
  if (r.disc) bits.push(`${t("discL")} −${money(r.disc)}`); if (r.tip) bits.push(`${t("tipL")} ${money(r.tip)}`); if (r.tax) bits.push(`${t("taxL")} ${money(r.tax)}`);
  $("totSub").textContent = bits.join(" · ") + (S.people.length ? ` · ${t("people", S.people.length)}` : "");
  const amPayer = ROOM && ME && ME === S.payer;
  $("result").innerHTML = S.people.map(p => {
    const x = r.per[p.id], isPayer = p.id === S.payer, st = S.paid[p.id];
    let act = "";
    if (!isPayer && pr && x.total > 0.004) {
      if (!ROOM || amPayer) act = `<div class="row" style="margin-top:8px"><button class="sm${st === "ok" ? "" : " pri"}" data-mark="${p.id}" data-to="${st === "ok" ? "" : "ok"}">${st === "ok" ? t("undo") : t("markOk")}</button></div>`;
      if (!ROOM) act = `<details style="margin-top:6px"><summary class="hint" style="font-size:14px">${t("payH")}</summary>${payButtons(p, x.total)}</details>` + act;
    }
    return `<details class="person" style="--c:${p.c}"${ROOM ? " open" : ""}><summary><span>${esc(p.name)}${isPayer ? `<small>${t("payerTag")}</small>` : ""} ${statusPill(p.id)}</span><span class="mono">${esc(money(x.total))}</span></summary><div class="bar"><b style="width:${(x.ratio * 100).toFixed(1)}%"></b></div><ul>${x.lines.map(([n, v]) => `<li><span>${esc(n)}</span><span class="mono">${esc(money(v))}</span></li>`).join("")}</ul>${act}</details>`;
  }).join("") || `<div class="person" style="--c:#999">${t("noPeople")}</div>`;
  // "your share" card in live rooms
  const me = ROOM && S.people.find(p => p.id === ME);
  if (me) {
    const x = r.per[me.id], isPayer = me.id === S.payer, st = S.paid[me.id];
    let body;
    if (isPayer) { const owed = debtors(r).reduce((a, p) => a + (S.paid[p.id] === "ok" ? 0 : r.per[p.id].total), 0); body = `<div class="lbl"><span>${t("owesNothing")}</span></div><div class="big">${esc(money(owed))}</div><p class="hint">${debtors(r).map(p => `${esc(p.name)}: ${esc(money(r.per[p.id].total))} ${statusPill(p.id)}`).join("<br>")}</p>`; }
    else body = `<div class="lbl"><span>${t("yourShare")}</span>${statusPill(me.id)}</div><div class="big">${esc(money(x.total))}</div><p class="hint">${t("tapYours")}</p>${pr && x.total > 0 ? `<div class="hint" style="margin-top:8px;font-weight:700;color:var(--ink)">${esc(t("payTo", pr.name))}</div>` + payButtons(me, x.total) + `<div class="row" style="margin-top:10px">${st ? `<button class="sm" data-mark="${me.id}" data-to="">${t("undo")}</button>` : `<button class="acc" data-mark="${me.id}" data-to="sent">${t("iPaid")}</button>`}</div>` : ""}`;
    $("meBox").innerHTML = `<div class="me" style="--c:${me.c}">${body}<button class="ghost sm" id="notMe">${esc(me.name)} · ${t("notMe")}</button></div>`;
  } else $("meBox").innerHTML = "";
  // PAID stamp
  const ds = debtors(r), done = pr && ds.length > 0 && ds.every(p => S.paid[p.id] === "ok");
  const stamp = $("stamp"), was = stamp.classList.contains("on");
  stamp.classList.toggle("on", !!done);
  if (done && !was) toast(t("allPaid"));
}
function renderPayForm() {
  const f = $("payForm"); $("nudge").hidden = !!PROFILE.name && hasPay(PROFILE.pay);
  if (f.contains(document.activeElement)) return;
  for (const k of ["name", "iban", "ipn", "card", "paypal", "revolut", "mono"]) f.elements[k].value = (S.pay || {})[k] || "";
}
function render() { renderStatic(); renderPeople(); renderItems(); renderResult(); renderPayForm(); }
function renderKeepFocus() {
  const a = document.activeElement, item = a && a.closest && a.closest(".item");
  const key = item ? { id: item.dataset.id, f: a.dataset.f } : null;
  let sel = null; try { sel = a.selectionStart; } catch (e) { }
  render();
  if (key) { const el = document.querySelector(`.item[data-id="${key.id}"] [data-f="${key.f}"]`); if (el) { el.focus(); try { if (sel != null) el.setSelectionRange(sel, sel); } catch (e) { } } }
}

// ---------- events ----------
let tt; function toast(s) { const e = $("toast"); e.textContent = s; e.classList.add("show"); clearTimeout(tt); tt = setTimeout(() => e.classList.remove("show"), 2000); }
async function copy(s) { try { await navigator.clipboard.writeText(s); toast(t("copied")); } catch (e) { toast(t("copyFail")); } }
function clearSample() { if (S.isSample) { const cur = S.cur; S = emptyBill(cur); applyProfile(); } }

$("lang").onchange = e => { LANG = e.target.value; ls.set("ss-lang", LANG); render(); roomBar(ws && ws.readyState === 1); };
$("cur").onchange = e => { S.cur = e.target.value; commit(); renderResult(); };
for (const k of ["tip", "tax", "disc"]) $(k).oninput = e => { S[k] = parseFloat(e.target.value) || 0; commit(); renderResult(); };
$("pForm").onsubmit = e => {
  e.preventDefault(); const n = $("pName").value.trim(); if (!n) return;
  clearSample();
  const p = { id: nid(), name: n.slice(0, 24), c: COL[S.people.length % COL.length] };
  S.people.push(p); if (!S.payer) S.payer = p.id;
  $("pName").value = ""; ROOM ? (sendOp({ op: "join", person: p }), commit()) : commit(); render();
};
$("people").onclick = e => {
  const d = e.target.closest("[data-del]"); if (!d) return; const id = d.dataset.del;
  S.people = S.people.filter(p => p.id !== id); S.items.forEach(i => i.who = i.who.filter(w => w !== id));
  if (S.payer === id) S.payer = S.people[0]?.id || null; delete S.paid[id];
  ROOM ? sendOp({ op: "remove", id }) : commit(); render();
};
$("payers").onclick = e => {
  const b = e.target.closest("[data-payer]"); if (!b) return; const self = ROOM ? ME : S.selfId;
  const wasProfile = hasPay(S.pay) && S.pay.iban === PROFILE.pay.iban && S.pay.card === PROFILE.pay.card;
  S.payer = b.dataset.payer;
  if (S.payer === self && hasPay(PROFILE.pay)) S.pay = profilePay(); else if (wasProfile) S.pay = {};
  commit({ op: "set" }); render();
};
$("items").onclick = e => {
  const row = e.target.closest(".item"); if (!row) return; const it = S.items.find(i => i.id === row.dataset.id); if (!it) return;
  if (e.target.closest("[data-rm]")) { S.items = S.items.filter(i => i !== it); commit({ op: "set" }); renderItems(); renderResult(); return; }
  const tg = e.target.closest("[data-tog]");
  if (tg) { const id = tg.dataset.tog; it.who = it.who.includes(id) ? it.who.filter(w => w !== id) : [...it.who, id]; S.isSample = false; $("sampleNote").hidden = true; commit({ op: "toggle", item: it.id, person: id }); tg.classList.toggle("on"); row.classList.toggle("mine", !!ME && it.who.includes(ME)); renderResult(); }
};
$("items").oninput = e => { const f = e.target.dataset.f; if (!f) return; const it = S.items.find(i => i.id === e.target.closest(".item").dataset.id); it[f] = f === "name" ? e.target.value.slice(0, 60) : Math.max(0, parseFloat(e.target.value) || 0); commit({ op: "set" }); renderResult(); };
$("addItem").onclick = () => { clearSample(); S.items.push({ id: nid(), name: "", price: 0, qty: 1, who: [] }); commit({ op: "set" }); render(); const ins = $("items").querySelectorAll('[data-f="name"]'); ins[ins.length - 1]?.focus(); };
$("reset").onclick = () => {
  if (ROOM) { location.href = location.pathname; return; }
  S = emptyBill(S.cur); applyProfile(); fromLink = false; banner(""); try { history.replaceState(null, "", location.pathname); } catch (e) { } commit(); render();
};
// receipt
function addParsed(r) {
  const st = $("status");
  if (!r.items.length) { st.textContent = t("ocrNone"); return false; }
  clearSample(); S.items.push(...r.items); if (r.disc) S.disc = (+S.disc || 0) + r.disc;
  const sum = r.items.reduce((x, i) => x + i.price * i.qty, 0) - r.disc;
  let msg = t("ocrDone", r.items.length);
  if (r.total != null) msg += " " + (Math.abs(sum - r.total) < 0.06 ? t("chkOk", money(r.total)) : t("chkBad", money(sum), money(r.total)));
  st.textContent = msg; commit({ op: "set" }); render(); return true;
}
$("pasteBtn").onclick = () => { $("pasteBox").hidden = !$("pasteBox").hidden; if (!$("pasteBox").hidden) $("pasteTxt").focus(); };
$("parseBtn").onclick = () => { if (addParsed(parseReceipt($("pasteTxt").value, nid))) { $("pasteTxt").value = ""; $("pasteBox").hidden = true; } };
$("file").onchange = async e => {
  const f = e.target.files[0]; if (!f) return; const st = $("status");
  try {
    const txt = await ocr(f, s => st.textContent = s === "load" ? t("ocrLoad") : t("ocrRun"));
    if (!addParsed(parseReceipt(txt, nid))) { $("pasteBox").hidden = false; $("pasteTxt").value = txt; }
  } catch (err) { st.textContent = t("ocrFail"); $("pasteBox").hidden = false; }
  e.target.value = "";
};
// payment details
const FIELDS = ["name", "iban", "ipn", "card", "paypal", "revolut", "mono"];
function readPay(f) {
  const d = {}; for (const k of FIELDS) { const v = f.elements[k].value.trim(); if (v) d[k] = v; }
  if (d.iban) d.iban = P.fmtIban(d.iban); if (d.card) d.card = P.fmtCard(d.card); if (d.ipn) d.ipn = d.ipn.replace(/\D/g, "");
  const errs = []; if (d.iban && !P.ibanValid(d.iban)) errs.push(t("badIban")); if (d.card && !P.cardValid(d.card)) errs.push(t("badCard"));
  return { d, errs };
}
const fillPay = (f, d) => { for (const k of FIELDS) f.elements[k].value = (d || {})[k] || ""; };
$("detailsBtn").onclick = () => { $("payForm").hidden = !$("payForm").hidden; if (!$("payForm").hidden) { renderPayForm(); $("payForm").elements.name.focus(); } };
// settings: saved once, used in every new bill
$("setBtn").onclick = () => { $("setForm").elements.me.value = PROFILE.name || ""; fillPay($("setForm"), PROFILE.pay); $("setErr").textContent = ""; $("dlgSet").showModal(); };
$("setClose").onclick = () => $("dlgSet").close();
$("setForm").onsubmit = e => {
  e.preventDefault(); const f = e.target, { d, errs } = readPay(f);
  $("setErr").textContent = errs.join(" "); if (errs.length) return;
  const old = { ...PROFILE.pay };
  PROFILE = { name: f.elements.me.value.trim().slice(0, 24), pay: d }; ls.set("ss-profile", PROFILE);
  if (S.isSample && !ROOM) clearSample();
  const self = ROOM ? ME : S.selfId;
  if (self) { const me = S.people.find(p => p.id === self); if (me && PROFILE.name && !ROOM) me.name = PROFILE.name; if (S.payer === self && (!hasPay(S.pay) || (S.pay.iban === old.iban && S.pay.card === old.card))) S.pay = profilePay(); }
  else if (!ROOM) applyProfile();
  commit({ op: "set" }); render(); $("dlgSet").close(); toast(t("saved"));
};
$("payForm").onsubmit = e => {
  e.preventDefault(); const f = e.target, { d, errs } = readPay(f);
  $("payErr").textContent = errs.join(" ");
  S.pay = d; commit({ op: "set" }); render();
  if (!errs.length) { f.hidden = true; toast("✓"); }
};
// results actions (delegated)
document.addEventListener("click", e => {
  const c = e.target.closest("[data-copy]"); if (c) return copy(c.dataset.copy);
  const q = e.target.closest("[data-qr]"); if (q) return showPayQr(q.dataset.qr);
  const m = e.target.closest("[data-mark]");
  if (m) { const id = m.dataset.mark, to = m.dataset.to || null; if (to) S.paid[id] = to; else delete S.paid[id]; ROOM ? sendOp({ op: "paid", person: id, status: to }) : commit(); renderResult(); return; }
  if (e.target.id === "notMe") openWho(true);
});
function showPayQr(pid) {
  const r = compute(), p = S.people.find(x => x.id === pid), pr = payer(); if (!p || !pr) return;
  const amount = r.per[pid].total;
  const data = S.cur === "UAH" ? P.nbuLink(S.pay, amount, t("purpose")) : P.epcPayload(S.pay, amount, t("purpose"));
  if (!data) return;
  $("qrTitle").textContent = t("payTo", pr.name);
  $("qrSub").textContent = t("qrFor", p.name, money(amount));
  $("qrBox").innerHTML = P.qrSvg(data, S.cur === "UAH" ? "₴" : "");
  $("qrActions").innerHTML = "";
  $("dlgQr").showModal();
}
function showRoomQr() {
  $("qrTitle").textContent = t("shareRoomH"); $("qrSub").textContent = t("liveHint");
  $("qrBox").innerHTML = P.qrSvg(roomUrl());
  $("qrActions").innerHTML = `<button class="pri" data-copy="${esc(roomUrl())}" style="flex:1">${t("copyLink")}</button>` + (navigator.share ? `<button id="nativeShare">↗</button>` : "");
  $("dlgQr").showModal();
}
$("roomQrBtn").onclick = showRoomQr;
$("qrActions").addEventListener("click", e => { if (e.target.id === "nativeShare") navigator.share({ title: "SplitSnap", text: t("liveHint"), url: roomUrl() }).catch(() => { }); });
// who am I (rooms)
function openWho(force) {
  const d = $("dlgWho"); if (d.open) return;
  if (!force && ME && S.people.some(p => p.id === ME)) return;
  if (!$("whoName").value) $("whoName").value = PROFILE.name || "";
  $("whoList").innerHTML = S.people.map(p => `<button style="--c:${p.c}" data-me="${p.id}"><i></i>${esc(p.name)}</button>`).join("");
  d.showModal();
}
function roomSelf() { const before = JSON.stringify(S.pay); applyProfile(); if (JSON.stringify(S.pay) !== before) commit({ op: "set" }); }
$("whoList").onclick = e => { const b = e.target.closest("[data-me]"); if (!b) return; ME = b.dataset.me; ls.set("ss-me-" + ROOM, ME); $("dlgWho").close(); roomSelf(); render(); };
$("whoForm").onsubmit = e => {
  e.preventDefault(); const n = $("whoName").value.trim(); if (!n) return;
  const p = { id: nid(), name: n.slice(0, 24), c: COL[S.people.length % COL.length] };
  S.people.push(p); ME = p.id; ls.set("ss-me-" + ROOM, ME); sendOp({ op: "join", person: p }); $("whoName").value = ""; $("dlgWho").close(); render();
};
// share
function hashLink() { const { isSample, ...st } = S; return location.origin + location.pathname + "#s" + btoa(unescape(encodeURIComponent(JSON.stringify(st)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
function message() {
  const r = compute(), pr = payer(), pay = S.pay || {};
  const lines = [`🧾 ${t("msgHead")}: ${money(r.total)}`, ...S.people.map(p => `• ${p.name}: ${money(r.per[p.id].total)}${p.id === S.payer ? ` (${t("payerTag")})` : ""}`)];
  if (pr && (pay.card || pay.iban)) { lines.push("", t("payTo", pr.name)); if (pay.card) lines.push(`${t("copyCard")}: ${P.fmtCard(pay.card)}`); if (pay.iban) lines.push(`IBAN: ${P.fmtIban(pay.iban)}`); }
  lines.push("", t("msgFoot")); return lines.join("\n");
}
$("copyLink").onclick = () => copy(ROOM ? roomUrl() : hashLink());
$("copyText").onclick = () => copy(message() + "\n" + (ROOM ? roomUrl() : hashLink()));
$("liveBtn").onclick = async () => {
  const b = $("liveBtn"); b.disabled = true; b.textContent = t("creating");
  try {
    const { isSample, ...st } = S;
    const res = await fetch("/api/rooms", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ state: st }) });
    if (!res.ok) throw new Error(res.status);
    const { id } = await res.json();
    ls.set("ss-me-" + id, S.selfId || S.payer || S.people[0]?.id || null);
    location.href = location.pathname + "?r=" + id + "&new=1";
  } catch (e) { toast(t("liveFail")); b.disabled = false; b.textContent = t("live"); }
};
// story image
$("storyBtn").onclick = async () => {
  const r = compute(), W = 1080, H = 1920, c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d");
  await document.fonts.ready;
  x.fillStyle = "#ffd400"; x.fillRect(0, 0, W, H);
  const rows = S.people.length, ph = Math.min(1560, 580 + rows * 110), top = (H - ph) / 2, L = 110, R = W - 110;
  x.save(); x.shadowColor = "rgba(0,0,0,.2)"; x.shadowBlur = 40; x.shadowOffsetY = 20;
  const st = (R - L) / 22; x.beginPath(); x.moveTo(L, top); for (let k = 0; k < 22; k++) { x.lineTo(L + k * st + st / 2, top - 18); x.lineTo(L + (k + 1) * st, top); }
  x.lineTo(R, top + ph); for (let k = 0; k < 22; k++) { x.lineTo(R - k * st - st / 2, top + ph + 18); x.lineTo(R - (k + 1) * st, top + ph); } x.closePath();
  x.fillStyle = "#fff"; x.fill(); x.restore();
  x.fillStyle = "#111"; x.font = "800 76px Archivo, sans-serif"; x.fillText("SplitSnap", L + 60, top + 120);
  x.font = "500 40px Archivo, sans-serif"; x.fillStyle = "#555"; x.fillText(t("msgHead"), L + 60, top + 180);
  x.setLineDash([14, 12]); x.strokeStyle = "#ccc"; x.lineWidth = 4; x.beginPath(); x.moveTo(L + 50, top + 230); x.lineTo(R - 50, top + 230); x.stroke(); x.setLineDash([]);
  let y = top + 330;
  for (const p of S.people) {
    x.fillStyle = p.c; x.beginPath(); x.arc(L + 80, y - 16, 18, 0, 7); x.fill();
    x.fillStyle = "#111"; x.font = "700 52px Archivo, sans-serif"; x.textAlign = "left"; x.fillText(p.name.slice(0, 14), L + 120, y);
    x.font = "700 52px 'JetBrains Mono', monospace"; x.textAlign = "right"; x.fillText(money(r.per[p.id].total), R - 60, y); x.textAlign = "left";
    y += 110;
  }
  x.fillStyle = "#111"; x.fillRect(L + 50, y - 40, R - L - 100, 190);
  x.fillStyle = "#fff"; x.font = "600 38px Archivo, sans-serif"; x.fillText(t("totalL"), L + 90, y + 20);
  x.font = "700 72px 'JetBrains Mono', monospace"; x.fillText(money(r.total), L + 90, y + 110);
  x.fillStyle = "#3d3500"; x.font = "600 38px Archivo, sans-serif"; x.textAlign = "center"; x.fillText(location.host || "splitsnap", W / 2, H - 120);
  const blob = await new Promise(res => c.toBlob(res, "image/png"));
  const file = new File([blob], "splitsnap.png", { type: "image/png" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file] }).catch(() => { }); return; }
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "splitsnap.png"; document.body.appendChild(a); a.click(); a.remove();
};
// roulette
$("rouletteBtn").onclick = () => { $("wheel").textContent = "?"; $("dlgRoulette").showModal(); };
$("spinBtn").onclick = () => {
  if (!S.people.length) return; const b = $("spinBtn"); b.disabled = true;
  const win = crypto.getRandomValues(new Uint32Array(1))[0] % S.people.length;
  const n = S.people.length, steps = Math.max(3, Math.ceil(20 / n)) * n + win; let i = 0, d = 45;
  const tick = () => {
    const p = S.people[i % n]; $("wheel").textContent = p.name; $("wheel").style.color = p.c;
    if (i < steps) { i++; d *= 1.09; setTimeout(tick, d); }
    else { toast(t("rouletteWin", p.name)); b.disabled = false; }
  };
  tick();
};
// install (PWA)
let deferred = null;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); deferred = e; $("installBtn").hidden = false; });
$("installBtn").onclick = async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice.catch(() => { }); deferred = null; $("installBtn").hidden = true; };
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => { });

// ---------- boot ----------
async function boot() {
  document.body.classList.toggle("room", !!ROOM);
  if (ROOM) {
    S = emptyBill("USD"); render(); roomBar(false);
    try { const res = await fetch("/api/rooms/" + ROOM); if (!res.ok) throw 0; S = fix((await res.json()).state); } catch (e) { banner(t("roomErr")); }
    SERVER = true; render(); connect();
    if (params.get("new")) { history.replaceState(null, "", location.pathname + "?r=" + ROOM); showRoomQr(); }
    else if (!ME || !S.people.some(p => p.id === ME)) openWho();
    return;
  }
  loadLocal(); if (!fromLink) applyProfile(); render();
  try { const res = await fetch("/api/health", { cache: "no-store" }); SERVER = res.ok && (await res.json()).ok === true; } catch (e) { SERVER = false; }
  renderStatic();
}
boot();
