/* ============================================================
 * Wegmarkierungen zeichnen (OSM-Schlüssel osmc:symbol)
 *
 * Aufbau: Wegfarbe:Hintergrund[:Vordergrund][[:Vordergrund2]:Text:Textfarbe]
 * Beispiele: red:white:red_bar (rot-weiß-rot), blue:white:blue_dot,
 *            red:white:red_bar:02:black
 * Unbekannte Formen werden als kleines Quadrat in ihrer Farbe gezeichnet.
 * ============================================================ */

const COLORS = {
  black: "#000000", blue: "#1c63c4", brown: "#8b4513", gray: "#808080", grey: "#808080",
  green: "#2b8a3e", orange: "#f76707", purple: "#7b2cbf", red: "#d0021b", white: "#ffffff",
  yellow: "#ffd400",
};
const color = c => COLORS[(c || "").toLowerCase()] || null;

export function parseOsmc(s) {
  const p = String(s || "").split(":");
  const r = { way: p[0] || "", bg: p[1] || "", fg: p[2] || "", fg2: "", text: "", textColor: "" };
  if (p.length >= 6) { r.fg2 = p[3]; r.text = p[4]; r.textColor = p[5]; }
  else if (p.length === 5) { r.text = p[3]; r.textColor = p[4]; }
  else if (p.length === 4) { r.fg2 = p[3]; }
  return r;
}

function split(part) {            // "red_bar" → ["red", "bar"], "white_circle" → ["white", "circle"]
  const i = part.indexOf("_");
  return i < 0 ? [part, ""] : [part.slice(0, i), part.slice(i + 1)];
}

function canvas(w, h) {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  return Object.assign(document.createElement("canvas"), { width: w, height: h });
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function drawShape(g, shape, col, S) {
  const m = S * 0.12, a = m, b = S - m, c = S / 2, w = S - 2 * m;
  g.fillStyle = col;
  g.strokeStyle = col;
  g.lineWidth = S * 0.12;
  switch (shape) {
    case "bar": g.fillRect(a, c - w / 6, w, w / 3); break;
    case "stripe": g.fillRect(c - w / 6, a, w / 3, w); break;
    case "lower": g.fillRect(a, c, w, w / 2); break;
    case "upper": g.fillRect(a, a, w, w / 2); break;
    case "left": g.fillRect(a, a, w / 2, w); break;
    case "right": g.fillRect(c, a, w / 2, w); break;
    case "dot": g.beginPath(); g.arc(c, c, w * 0.3, 0, 7); g.fill(); break;
    case "circle": g.beginPath(); g.arc(c, c, w * 0.32, 0, 7); g.stroke(); break;
    case "cross": g.fillRect(c - w / 10, a, w / 5, w); g.fillRect(a, c - w / 10, w, w / 5); break;
    case "x": g.beginPath(); g.moveTo(a, a); g.lineTo(b, b); g.moveTo(b, a); g.lineTo(a, b); g.stroke(); break;
    case "corner": g.beginPath(); g.moveTo(a, a); g.lineTo(c, a); g.lineTo(a, c); g.closePath(); g.fill(); break;
    case "rectangle": g.fillRect(a + w / 4, a + w / 4, w / 2, w / 2); break;
    case "rectangle_line": g.strokeRect(a + w / 5, a + w / 5, w * 0.6, w * 0.6); break;
    case "triangle": case "triangle_line":
      g.beginPath(); g.moveTo(c, a + w * 0.1); g.lineTo(b - w * 0.05, b - w * 0.12); g.lineTo(a + w * 0.05, b - w * 0.12); g.closePath();
      shape === "triangle" ? g.fill() : g.stroke(); break;
    case "triangle_turned":
      g.beginPath(); g.moveTo(c, b - w * 0.1); g.lineTo(b - w * 0.05, a + w * 0.12); g.lineTo(a + w * 0.05, a + w * 0.12); g.closePath(); g.fill(); break;
    case "diamond": case "diamond_line":
      g.beginPath(); g.moveTo(c, a); g.lineTo(b, c); g.lineTo(c, b); g.lineTo(a, c); g.closePath();
      shape === "diamond" ? g.fill() : g.stroke(); break;
    default: g.fillRect(c - w / 5, c - w / 5, w * 0.4, w * 0.4); break;   // unbekannte Form
  }
}

/** Zeichnet das Zeichen; Rückgabe: Canvas (S×S Pixel) */
export function drawOsmc(osmc, S = 36) {
  const o = parseOsmc(osmc);
  const cv = canvas(S, S);
  const g = cv.getContext("2d");
  const [bgCol, bgShape] = split(o.bg);
  const bg = color(bgCol) || "#ffffff";
  const r = S * 0.1;
  // Hintergrund
  g.save();
  if (bgShape === "circle") { g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 1, 0, 7); }
  else roundRect(g, 1, 1, S - 2, S - 2, bgShape === "round" ? S * 0.3 : r);
  g.fillStyle = bgShape === "frame" ? "#ffffff" : bg;
  g.fill();
  g.lineWidth = bgShape === "frame" ? S * 0.12 : 1.5;
  g.strokeStyle = bgShape === "frame" ? bg : "rgba(0,0,0,.45)";
  g.stroke();
  g.clip();
  // Vordergrund
  for (const part of [o.fg, o.fg2]) {
    if (!part) continue;
    const [c, shape] = split(part);
    const col = color(c);
    if (col) drawShape(g, shape, col, S);
  }
  // Text (z. B. Wegnummer im Zeichen)
  if (o.text && o.text.length <= 4) {
    const size = o.text.length <= 2 ? S * 0.45 : S * 0.32;
    g.font = `bold ${size}px sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    const tc = color(o.textColor) || "#000000";
    const light = ["#ffffff", "#ffd400"].includes(tc);
    g.lineWidth = S * 0.08;
    g.strokeStyle = light ? "rgba(0,0,0,.55)" : "rgba(255,255,255,.85)";   // Kontrast zum Hintergrund
    g.strokeText(o.text, S / 2, S / 2 + 1);
    g.fillStyle = tc;
    g.fillText(o.text, S / 2, S / 2 + 1);
  }
  g.restore();
  return cv;
}

/** Schild für Wegnummern ohne Markierung (dehnbar, für icon-text-fit) */
export function drawRefShield(fill, W = 48, H = 36) {
  const cv = canvas(W, H);
  const g = cv.getContext("2d");
  roundRect(g, 1, 1, W - 2, H - 2, 8);
  g.fillStyle = fill;
  g.fill();
  g.lineWidth = 2;
  g.strokeStyle = "#ffffff";
  g.stroke();
  return cv;
}

export function imageData(cv) {
  const g = cv.getContext("2d");
  return g.getImageData(0, 0, cv.width, cv.height);
}

/** Bild als data:-URL (für Listen im Info-Blatt) */
export function osmcDataUrl(osmc, S = 36) {
  const cv = drawOsmc(osmc, S);
  if (cv.toDataURL) return cv.toDataURL();
  const c2 = Object.assign(document.createElement("canvas"), { width: S, height: S });
  c2.getContext("2d").drawImage(cv, 0, 0);
  return c2.toDataURL();
}
