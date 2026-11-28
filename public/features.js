// History, friends, stats, achievements, confetti. Everything stays on the device (localStorage).
const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } } };

export const history = () => ls.get("ss-history", []);
export const friends = () => ls.get("ss-friends", []);
export const flags = () => ls.get("ss-flags", {});
export function setFlag(k) { const f = flags(); if (!f[k]) { f[k] = Date.now(); ls.set("ss-flags", f); return true; } return false; }

// Upsert one bill summary (+ snapshot for reopening the last 30 local bills).
export function recordBill(sum, snapshot) {
  const H = history(); const i = H.findIndex(b => b.bid === sum.bid);
  const prevNames = i >= 0 ? H[i].names : [];
  if (i >= 0) H[i] = { ...H[i], ...sum }; else H.unshift(sum);
  if (snapshot) { H[i >= 0 ? i : 0].snap = snapshot; }
  H.slice(30).forEach(b => delete b.snap);
  ls.set("ss-history", H.slice(0, 300));
  // friends: names you split with, counted once per bill
  const F = friends(); const now = Date.now();
  for (const n of sum.names) {
    if (!n || n === sum.self) continue;
    const f = F.find(x => x.name.toLowerCase() === n.toLowerCase());
    if (f) { if (!prevNames.includes(n)) f.n++; f.last = now; } else F.push({ name: n, n: 1, last: now });
  }
  F.sort((a, b) => b.last - a.last); ls.set("ss-friends", F.slice(0, 100));
}
export function removeFriend(name) { ls.set("ss-friends", friends().filter(f => f.name !== name)); }

// icon: short glyph drawn inside a medallion; hue gives each badge its own colour
export const ACH = [
  { id: "first", ic: "1", hue: "#e6007e", test: H => H.length >= 1 },
  { id: "scanner", ic: "◎", hue: "#1f6fff", test: (H, F) => !!F.scanned },
  { id: "live", ic: "⚡", hue: "#ff6a00", test: (H, F) => !!F.live },
  { id: "settled", ic: "✓", hue: "#0a8f5a", test: H => H.some(b => b.paidAll) },
  { id: "speedy", ic: "»", hue: "#7a3cff", test: (H, F) => !!F.fast },
  { id: "party", ic: "6+", hue: "#c99700", test: H => H.some(b => b.n >= 6) },
  { id: "bigtable", ic: "10+", hue: "#e5243b", test: H => H.some(b => b.n >= 10) },
  { id: "generous", ic: "♥", hue: "#e6007e", test: H => H.filter(b => b.payerSelf).length >= 5 },
  { id: "regular", ic: "10", hue: "#0aa4c4", test: H => H.length >= 10 },
  { id: "legend", ic: "50", hue: "#111111", test: H => H.length >= 50 },
  { id: "crew", ic: "★", hue: "#6b8e00", test: () => friends().length >= 10 },
  { id: "night", ic: "☾", hue: "#3b3b98", test: H => H.some(b => { const h = new Date(b.ts).getHours(); return h >= 23 || h < 4; }) },
  { id: "tipper", ic: "%", hue: "#b5179e", test: H => H.some(b => b.tip >= 15) },
  { id: "traveler", ic: "¤", hue: "#00a389", test: H => new Set(H.map(b => b.cur)).size >= 3 },
  { id: "lucky", ic: "?", hue: "#ff6a00", test: (H, F) => !!F.roulette },
  { id: "story", ic: "↗", hue: "#1f6fff", test: (H, F) => !!F.story },
];
// Returns newly unlocked achievements (and remembers them).
export function checkAch() {
  const H = history(), F = flags(), got = ls.get("ss-ach", {}), fresh = [];
  for (const a of ACH) if (!got[a.id] && a.test(H, F)) { got[a.id] = Date.now(); fresh.push(a); }
  if (fresh.length) ls.set("ss-ach", got);
  return fresh;
}
export const unlocked = () => ls.get("ss-ach", {});
export const medal = (a, on) => `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="29" fill="${on ? a.hue : "none"}" stroke="${on ? a.hue : "currentColor"}" stroke-width="3" stroke-dasharray="${on ? "0" : "5 5"}" opacity="${on ? 1 : .35}"/><circle cx="32" cy="32" r="22" fill="none" stroke="#fff" stroke-opacity="${on ? .5 : 0}" stroke-width="2"/><text x="32" y="33" text-anchor="middle" dominant-baseline="central" font-family="Archivo,Arial,sans-serif" font-weight="800" font-size="${a.ic.length > 2 ? 17 : a.ic.length > 1 ? 21 : 26}" fill="${on ? "#fff" : "currentColor"}" opacity="${on ? 1 : .4}">${a.ic}</text></svg>`;

export function stats(year) {
  const H = history().filter(b => !year || new Date(b.ts).getFullYear() === year);
  const byCur = {}; let biggest = null;
  for (const b of H) { byCur[b.cur] = (byCur[b.cur] || 0) + b.total; if (!biggest || b.n > biggest.n) biggest = b; }
  const cnt = {};
  for (const b of H) for (const n of b.names) if (n && n !== b.self) cnt[n] = (cnt[n] || 0) + 1;
  const top = Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 3);
  return { bills: H.length, byCur, people: Object.keys(cnt).length, top, biggest, items: H.reduce((a, b) => a + (b.items || 0), 0) };
}

// Small confetti burst; no-op with reduced motion.
export function confetti() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const c = document.createElement("canvas"); c.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:30";
  document.body.appendChild(c); const x = c.getContext("2d"), W = c.width = innerWidth * devicePixelRatio, H = c.height = innerHeight * devicePixelRatio;
  const cols = ["#e6007e", "#1f6fff", "#ff6a00", "#0a8f5a", "#111", "#7a3cff"];
  const P = Array.from({ length: 140 }, () => ({ x: W / 2, y: H * .35, vx: (Math.random() - .5) * W * .025, vy: -Math.random() * H * .025 - H * .005, s: (6 + Math.random() * 8) * devicePixelRatio, r: Math.random() * 6, vr: (Math.random() - .5) * .3, c: cols[Math.random() * cols.length | 0] }));
  let f = 0; (function tick() {
    x.clearRect(0, 0, W, H);
    for (const p of P) { p.vy += H * .0009; p.x += p.vx; p.y += p.vy; p.r += p.vr; x.save(); x.translate(p.x, p.y); x.rotate(p.r); x.fillStyle = p.c; x.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); x.restore(); }
    if (++f < 150) requestAnimationFrame(tick); else c.remove();
  })();
}
export const buzz = (ms = 12) => { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) { } };
