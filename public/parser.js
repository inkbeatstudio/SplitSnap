// Receipt text → items. Handles Ukrainian fiscal receipts (qty line above name,
// wrapped names, tax letters after prices, totals block) and simple Western receipts.
const LAT = "ABCEHKMOPTXYIaceopxyi", CYR = "АВСЕНКМОРТХУІасеорхуі";
const toCyr = s => s.replace(/[A-Za-z]/g, c => { const i = LAT.indexOf(c); return i < 0 ? c : CYR[i]; });
const norm = s => toCyr(s).toUpperCase();
const STOP = /СУМА|ДО СПЛАТИ|ГОТ[ІИТ1]ВКА|РЕШТА|БЕЗГОТ|КАРТКА|РАЗОМ|ВСЬОГО|ИТОГО|TOTAL|SUBTOTAL|CASH|CHANGE|BALANCE|AMOUNT DUE|VISA|MASTERCARD|SUMME|GESAMT|SUMA|RAZEM|TOTALE|IMPORTE/;
const SKIPL = /ПДВ|VAT|TAX|ЗАОКРУГЛ|ROUNDING|АКЦИЗ|MWST|PTU/;
const TOTK = [/SUB ?TOTAL/, /СУМА/, /TOTAL|ДО СПЛАТИ|РАЗОМ|ВСЬОГО|ИТОГО|AMOUNT DUE|SUMME|GESAMT|RAZEM|SUMA/];
const NUM = "(-?\\d{1,6}[.,]\\d{2})";
const QTY = new RegExp("^(\\d{1,4}(?:[.,]\\d{1,3})?)\\s*[XХ×*]\\s*" + NUM + "?\\s*$", "i");
const PRICE = new RegExp("^(.*?)[\\s.:=_]*" + NUM + "(?:\\s*(?:[A-ZА-ЯІЇЄҐ0-9*]{1,2}|ГРН|UAH|EUR|USD|PLN|€|\\$|₴|£|ZŁ))?\\s*$", "i");
const num = s => parseFloat(s.replace(",", "."));

export function parseReceipt(txt, nid) {
  const lines = txt.split(/\r?\n/).map(l => l.replace(/\s+/g, " ").trim());
  const items = []; let buf = [], qty = null, total = null, stopped = false, disc = 0;
  const fixW = s => s.split(" ").map(w => /[А-ЯІЇЄҐа-яіїєґ]/.test(w) ? toCyr(w) : w).join(" ");
  const join = (a, b) => !b ? a : !a ? b : a.length >= 26 ? a + b : a + " " + b;
  for (const raw of lines) {
    if (!raw) continue;
    const n = norm(raw) + " | " + raw.toUpperCase();
    for (let k = 0; k < TOTK.length; k++) {
      if (TOTK[k].test(n)) {
        const m = raw.match(new RegExp(NUM + "(?!.*\\d[.,]\\d{2})"));
        if (m && (total === null || k < total.rank)) total = { v: num(m[1]), rank: k };
      }
    }
    if (stopped) continue;
    if (STOP.test(n)) { if (items.length) { stopped = true; continue; } buf = []; continue; }
    if (/^[-=_*.\s]{3,}$/.test(raw)) { buf = []; qty = null; continue; }
    if (SKIPL.test(n)) { buf = []; continue; }
    const q = raw.match(QTY);
    if (q) { qty = { q: num(q[1]), u: q[2] ? num(q[2]) : null }; buf = []; continue; }
    const m = raw.match(PRICE);
    if (m && !/\d{1,2}[.:]\d{2}[.:]\d{2,4}/.test(raw)) {
      const amt = num(m[2]);
      if (amt < 0) { disc += -amt; buf = []; qty = null; continue; }
      let name = "";
      for (const b of buf.slice(-2)) name = join(name, b);
      name = join(name, m[1].trim());
      name = fixW(name.replace(/^[^\p{L}\d]+/u, "").trim());
      if (!name || amt === 0) { buf = []; qty = null; continue; }
      const it = { id: nid(), name: name.slice(0, 48), price: amt, qty: 1, who: [] };
      if (qty) {
        const iq = Math.round(qty.q);
        if (Math.abs(qty.q - iq) < 1e-6 && iq > 1) { it.qty = iq; it.price = +(amt / iq).toFixed(2); }
        else if (qty.q !== 1) it.name += ` (${qty.q})`;
      } else {
        const z = name.match(/^(\d{1,2})\s*[XХ×*]\s+(.+)$/i) || name.match(/^(.+?)\s+[XХ×*]\s*(\d{1,2})$/i);
        if (z) { const a = /^\d/.test(z[1]); it.qty = +(a ? z[1] : z[2]); it.name = a ? z[2] : z[1]; it.price = +(amt / it.qty).toFixed(2); }
      }
      items.push(it); buf = []; qty = null; continue;
    }
    if (/:|#|№/.test(raw) || !/\p{L}{2,}/u.test(raw)) { buf = []; continue; }
    buf.push(raw);
  }
  return { items, disc: +disc.toFixed(2), total: total ? total.v : null };
}

// Image → binarized canvas (Otsu), upscaled for small photos.
export function prepImage(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(4, Math.max(1, 1400 / img.width));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(img, 0, 0, c.width, c.height);
      const d = x.getImageData(0, 0, c.width, c.height), px = d.data, h = new Array(256).fill(0);
      for (let i = 0; i < px.length; i += 4) { const g = Math.round(.299 * px[i] + .587 * px[i + 1] + .114 * px[i + 2]); px[i] = g; h[g]++; }
      const tot = px.length / 4; let sum = 0; for (let i = 0; i < 256; i++) sum += i * h[i];
      let sB = 0, wB = 0, best = 0, th = 128;
      for (let i = 0; i < 256; i++) { wB += h[i]; if (!wB) continue; const wF = tot - wB; if (!wF) break; sB += i * h[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; th = i; } }
      for (let i = 0; i < px.length; i += 4) { const v = px[i] > th ? 255 : 0; px[i] = px[i + 1] = px[i + 2] = v; }
      x.putImageData(d, 0, 0); URL.revokeObjectURL(img.src); res(c);
    };
    img.onerror = rej; img.src = URL.createObjectURL(file);
  });
}

let worker = null;
function loadTess() {
  return new Promise((res, rej) => {
    if (window.Tesseract) return res();
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
    s.onload = res; s.onerror = rej; document.head.appendChild(s);
  });
}
export async function ocr(file, onStage) {
  onStage("load"); await loadTess();
  const canvas = await prepImage(file);
  if (!worker) { worker = await Tesseract.createWorker("ukr+eng"); await worker.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" }); }
  onStage("run");
  const r = await Promise.race([worker.recognize(canvas), new Promise((_, rj) => setTimeout(() => rj(new Error("timeout")), 90000))]);
  return r.data.text;
}
