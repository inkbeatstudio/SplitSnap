// SplitSnap server: static files + live bills (one Durable Object per bill).
// Free Cloudflare Workers plan is enough to start.
const ID_CHARS = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const TTL_MS = 30 * 24 * 3600 * 1000; // bills live 30 days after last change
const MAX_BYTES = 64 * 1024;
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), b => ID_CHARS[b % ID_CHARS.length]).join("");

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    if (url.pathname === "/api/health") return json({ ok: true });
    if (url.pathname === "/api/rooms" && req.method === "POST") {
      const body = await req.text();
      if (body.length > MAX_BYTES) return json({ error: "too_big" }, 413);
      let state; try { state = JSON.parse(body).state; } catch (e) { return json({ error: "bad_json" }, 400); }
      const clean = sanitize(state); if (!clean) return json({ error: "bad_state" }, 400);
      const id = newId();
      const stub = env.ROOMS.get(env.ROOMS.idFromName(id));
      await stub.fetch("https://do/init", { method: "POST", body: JSON.stringify(clean) });
      return json({ id });
    }
    const m = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{6,16})(\/ws)?$/);
    if (m) {
      const stub = env.ROOMS.get(env.ROOMS.idFromName(m[1]));
      return stub.fetch(new Request("https://do/" + (m[2] ? "ws" : "state"), req));
    }
    return json({ error: "not_found" }, 404);
  },
};

// Keep only known fields with sane sizes.
const str = (v, n) => String(v ?? "").slice(0, n);
const numv = (v, max = 1e9) => { const x = +v; return Number.isFinite(x) && x >= 0 ? Math.min(x, max) : 0; };
const okId = v => /^[A-Za-z0-9_-]{1,20}$/.test(String(v));
const okCol = v => /^#[0-9a-fA-F]{6}$/.test(String(v)) ? v : "#888888";
function sanitizePerson(p) { return p && okId(p.id) ? { id: p.id, name: str(p.name, 24) || "?", c: okCol(p.c) } : null; }
function sanitize(s) {
  if (!s || typeof s !== "object") return null;
  const people = (Array.isArray(s.people) ? s.people : []).slice(0, 40).map(sanitizePerson).filter(Boolean);
  const ids = new Set(people.map(p => p.id));
  const items = (Array.isArray(s.items) ? s.items : []).slice(0, 200).filter(i => i && okId(i.id)).map(i => ({ id: i.id, name: str(i.name, 60), price: numv(i.price), qty: Math.max(1, Math.round(numv(i.qty, 999)) || 1), who: (Array.isArray(i.who) ? i.who : []).filter(w => ids.has(w)) }));
  const pay = {}; for (const k of ["name", "iban", "ipn", "card", "paypal", "revolut", "mono"]) if (s.pay && s.pay[k]) pay[k] = str(s.pay[k], 120);
  const paid = {}; for (const [k, v] of Object.entries(s.paid || {})) if (ids.has(k) && (v === "sent" || v === "ok")) paid[k] = v;
  return { v: 1, cur: /^[A-Z]{3}$/.test(s.cur) ? s.cur : "USD", tip: numv(s.tip, 100), tax: numv(s.tax, 100), disc: numv(s.disc), people, items, payer: ids.has(s.payer) ? s.payer : (people[0]?.id || null), pay, paid };
}

export class Room {
  constructor(ctx) { this.ctx = ctx; this.state = null; }
  async load() { if (!this.state) this.state = await this.ctx.storage.get("state"); return this.state; }
  async persist() { await this.ctx.storage.put("state", this.state); await this.ctx.storage.setAlarm(Date.now() + TTL_MS); }
  async alarm() { await this.ctx.storage.deleteAll(); this.state = null; for (const ws of this.ctx.getWebSockets()) try { ws.close(1000, "expired"); } catch (e) { } }
  broadcast(msg) { const s = JSON.stringify(msg); for (const ws of this.ctx.getWebSockets()) try { ws.send(s); } catch (e) { } }
  presence() { this.broadcast({ type: "presence", n: this.ctx.getWebSockets().length }); }

  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/init") { this.state = sanitize(await req.json()); await this.persist(); return json({ ok: true }); }
    const st = await this.load();
    if (path === "/state") return st ? json({ state: st }) : json({ error: "not_found" }, 404);
    if (path === "/ws") {
      if (req.headers.get("Upgrade") !== "websocket") return json({ error: "expected_websocket" }, 426);
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      if (st) pair[1].send(JSON.stringify({ type: "state", state: st })); else pair[1].send(JSON.stringify({ type: "error", error: "not_found" }));
      this.presence();
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    return json({ error: "not_found" }, 404);
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > MAX_BYTES) return;
    const st = await this.load(); if (!st) return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    const ids = () => new Set(st.people.map(p => p.id));
    switch (m.op) {
      case "toggle": {
        const it = st.items.find(i => i.id === m.item); if (!it || !ids().has(m.person)) return;
        it.who = it.who.includes(m.person) ? it.who.filter(w => w !== m.person) : [...it.who, m.person]; break;
      }
      case "join": {
        const p = sanitizePerson(m.person); if (!p || st.people.length >= 40) return;
        if (!ids().has(p.id)) st.people.push(p); if (!st.payer) st.payer = p.id; break;
      }
      case "remove": {
        st.people = st.people.filter(p => p.id !== m.id); st.items.forEach(i => i.who = i.who.filter(w => w !== m.id)); delete st.paid[m.id];
        if (st.payer === m.id) st.payer = st.people[0]?.id || null; break;
      }
      case "rename": {
        const p = st.people.find(x => x.id === m.id); if (!p) return; p.name = str(m.name, 24) || p.name; break;
      }
      case "splitEqual": { st.items.forEach(i => i.who = []); break; }
      case "paid": {
        if (!ids().has(m.person)) return;
        if (m.status === "sent" || m.status === "ok") st.paid[m.person] = m.status; else delete st.paid[m.person]; break;
      }
      case "set": {
        // Full edit from a client. People are only added (removal is its own op); tap assignments and
        // payment statuses stay server-side so concurrent taps aren't overwritten by a stale copy.
        const inc = sanitize({ ...m.state, people: [...(m.state?.people || []), ...st.people.filter(p => !(m.state?.people || []).some(q => q?.id === p.id))] });
        if (!inc) return;
        const prev = new Map(st.items.map(i => [i.id, i]));
        inc.items = inc.items.map(i => prev.has(i.id) ? { ...i, who: prev.get(i.id).who.filter(w => inc.people.some(p => p.id === w)) } : i);
        inc.paid = st.paid;
        this.state = inc; break;
      }
      default: return;
    }
    await this.persist();
    this.broadcast({ type: "state", state: this.state });
  }
  async webSocketClose() { this.presence(); }
  async webSocketError() { this.presence(); }
}
