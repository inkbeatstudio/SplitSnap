// Payment helpers: NBU QR (Ukraine, format 002), EPC QR (SEPA), links, validation.
// The app never moves money — it only prepares transfers in the payer's own bank.

export const cleanIban = s => (s || "").replace(/\s+/g, "").toUpperCase();
export const cleanCard = s => (s || "").replace(/\D/g, "");

export function ibanValid(iban) {
  iban = cleanIban(iban);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const r = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, c => c.charCodeAt(0) - 55);
  let m = 0; for (const ch of r) m = (m * 10 + +ch) % 97;
  return m === 1;
}
export function cardValid(card) {
  card = cleanCard(card);
  if (card.length < 13 || card.length > 19) return false;
  let s = 0, alt = false;
  for (let i = card.length - 1; i >= 0; i--) { let d = +card[i]; if (alt) { d *= 2; if (d > 9) d -= 9; } s += d; alt = !alt; }
  return s % 10 === 0;
}
export const fmtCard = c => cleanCard(c).replace(/(\d{4})(?=\d)/g, "$1 ");
export const fmtIban = i => cleanIban(i).replace(/(.{4})(?=.)/g, "$1 ");

const amt = v => { const r = Math.round(v * 100) / 100; return Number.isInteger(r) ? String(r) : r.toFixed(2); };
const b64url = s => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// NBU format 002: https://bank.gov.ua/qr/<base64url>. Needs name, UA IBAN, recipient tax code.
export function nbuLink(p, amount, purpose) {
  const iban = cleanIban(p.iban);
  if (!p.name || !/^UA\d{27}$/.test(iban) || !/^\d{8,10}$/.test(p.ipn || "")) return null;
  const lines = ["BCD", "002", "1", "UCT", "", p.name.slice(0, 140), iban, "UAH" + amt(amount), p.ipn, "", "", (purpose || "SplitSnap").slice(0, 140), ""];
  return "https://bank.gov.ua/qr/" + b64url(lines.join("\n"));
}

// EPC QR (SEPA credit transfer), euro only.
export function epcPayload(p, amount, purpose) {
  const iban = cleanIban(p.iban);
  if (!p.name || !ibanValid(iban) || iban.startsWith("UA")) return null;
  return ["BCD", "002", "1", "SCT", "", p.name.slice(0, 70), iban, "EUR" + amt(amount), "", "", (purpose || "SplitSnap").slice(0, 140)].join("\n");
}

export const paypalLink = (u, amount, cur) => u ? `https://paypal.me/${encodeURIComponent(u.replace(/^@|.*paypal\.me\//g, ""))}/${amt(amount)}${cur}` : null;
export const revolutLink = u => u ? `https://revolut.me/${encodeURIComponent(u.replace(/^@|.*revolut\.me\//g, ""))}` : null;
export const safeUrl = u => { try { const x = new URL(u); return x.protocol === "https:" ? x.href : null; } catch (e) { return null; } };

// QR → SVG string. Center badge (e.g. "₴") as NBU requires for format 002.
export function qrSvg(text, badge) {
  qrcode.stringToBytes = qrcode.stringToBytesFuncs["UTF-8"];
  const q = qrcode(0, badge ? "Q" : "M");
  q.addData(text, "Byte"); q.make();
  const n = q.getModuleCount(), b = 4, size = n + b * 2;
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + b} ${r + b}h1v1h-1z`;
  let badgeSvg = "";
  if (badge) {
    const s = n * 0.22, x = size / 2 - s / 2;
    badgeSvg = `<rect x="${x}" y="${x}" width="${s}" height="${s}" rx="${s * .2}" fill="#fff"/><text x="${size / 2}" y="${size / 2}" font-size="${s * .8}" text-anchor="middle" dominant-baseline="central" font-family="Arial,sans-serif" font-weight="700" fill="#000">${badge}</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/>${badgeSvg}</svg>`;
}
