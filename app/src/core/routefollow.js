/* ============================================================
 * Wegtreue beim Planen entlang einer markierten Route: Nach der
 * Berechnung prüfen, wo die berechnete Route mehr als ein paar Dutzend
 * Meter neben der markierten liegt, und genau dort einen Zwischenpunkt
 * auf der markierten Route ergänzen (statt pauschal viele Punkte).
 * ============================================================ */
const H = (a, b) => {
  const R = 6371000, toR = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toR, dLon = (b[0] - a[0]) * toR;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toR) * Math.cos(b[1] * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
};

/* Abstand Punkt–Linie in Metern (lokal eben gerechnet), mit Gitter für Tempo */
function lineIndex(coords) {
  const lat0 = coords[0][1], mx = 111320 * Math.cos(lat0 * Math.PI / 180), my = 110540;
  const P = coords.map(c => [c[0] * mx, c[1] * my]);
  const cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const cell = 200, grid = new Map();
  for (let i = 0; i < P.length - 1; i++) {
    const a = P[i], b = P[i + 1];
    const x0 = Math.floor(Math.min(a[0], b[0]) / cell), x1 = Math.floor(Math.max(a[0], b[0]) / cell);
    const y0 = Math.floor(Math.min(a[1], b[1]) / cell), y1 = Math.floor(Math.max(a[1], b[1]) / cell);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = `${x}|${y}`; (grid.get(k) || grid.set(k, []).get(k)).push(i);
    }
  }
  return {
    length: cum[cum.length - 1],
    /* lo/hi: nur Abschnitte der Route in diesem Bereich (m ab Start) – damit
     * bei Hin- und Rückweg auf demselben Weg nicht der andere „mitzählt“ */
    dist(lon, lat, lo = -Infinity, hi = Infinity) {
      const px = lon * mx, py = lat * my;
      const cx = Math.floor(px / cell), cy = Math.floor(py / cell);
      let best = Infinity;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const i of grid.get(`${cx + dx}|${cy + dy}`) || []) {
          if (cum[i + 1] < lo || cum[i] > hi) continue;
          const a = P[i], b = P[i + 1];
          const vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy;
          let t = l2 ? ((px - a[0]) * vx + (py - a[1]) * vy) / l2 : 0;
          t = Math.max(0, Math.min(1, t));
          const d = Math.hypot(a[0] + t * vx - px, a[1] + t * vy - py);
          if (d < best) best = d;
        }
      }
      return best;          // Infinity = weiter als ~200 m
    },
  };
}

/*
 * follow: [[lon,lat]…] markierte Route in Gehrichtung (darf hin und zurück laufen)
 * route:  [[lon,lat(,ele)]…] berechnete Route
 * points: [[lon,lat]…] aktuelle Planpunkte
 * → [{ ll, at }] neue Zwischenpunkte (at = Einfügeposition in points), höchstens max
 */
export function followFixes(follow, route, points, { tol = 20, minRun = 50, max = 40, sample = 25 } = {}) {
  if (!follow || follow.length < 2 || !route || route.length < 2 || max <= 0) return [];
  const idx = lineIndex(route);
  // Proben alle ~25 m entlang der markierten Route
  const samples = [];
  let acc = 0;
  for (let i = 0; i < follow.length; i++) {
    if (i > 0) acc += H(follow[i - 1], follow[i]);
    if (!samples.length || acc - samples[samples.length - 1].along >= sample || i === follow.length - 1) samples.push({ p: follow[i], along: acc });
  }
  const ratio = idx.length / Math.max(1, acc);
  const win = Math.max(1500, idx.length * 0.15);
  const bad = samples.map(s => idx.dist(s.p[0], s.p[1], s.along * ratio - win, s.along * ratio + win) > tol);
  // zusammenhängende Abschnitte daneben (kleine Lücken von einer Probe überbrücken)
  const runs = [];
  for (let i = 0; i < samples.length;) {
    if (!bad[i]) { i++; continue; }
    let j = i;
    while (j + 1 < samples.length && (bad[j + 1] || (j + 2 < samples.length && bad[j + 2]))) j++;
    while (!bad[j]) j--;
    const len = samples[j].along - samples[i].along;
    if (len >= minRun || (j === i && samples.length < 4)) runs.push({ i, j, len });
    i = j + 1;
  }
  if (!runs.length) return [];
  // Planpunkte der Reihe nach auf die markierte Route legen (Hin- und Rückweg auseinanderhalten)
  const along = [];
  let from = 0;
  for (const p of points) {
    let best = from, bd = Infinity;
    for (let k = from; k < samples.length; k++) {
      const d = H(samples[k].p, p);
      if (d < bd) { bd = d; best = k; }
      if (bd < 30 && d > bd + 500) break;            // vorbei – nicht auf die Rückrichtung springen
    }
    along.push(bd < 400 ? samples[best].along : (along.length ? along[along.length - 1] : 0));
    if (bd < 400) from = best;
  }
  // je Abschnitt: kurze → ein Punkt in der Mitte; lange → kurz nach dem Verlassen,
  // kurz vor dem Zurückkommen und dazwischen etwa alle 700 m
  const cand = [];
  for (const r of runs) {
    const n = r.len < 250 ? 1 : Math.min(8, 2 + Math.floor(r.len / 700));
    const picks = [];
    if (n === 1) picks.push(Math.floor((r.i + r.j) / 2));
    else for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;                        // nicht genau an den Rand (dort stimmt es noch)
      picks.push(Math.round(r.i + (r.j - r.i) * t));
    }
    for (const q of new Set(picks)) cand.push({ s: samples[q], len: r.len, first: q === picks[0] });
  }
  // zu wenig Platz: die längsten Abweichungen zuerst – über die ganze Route verteilt,
  // je Abschnitt zuerst ein Punkt, dann die weiteren
  cand.sort((a, b) => (b.first - a.first) || (b.len - a.len));
  const out = [];
  for (const c of cand) {
    if (out.length >= max) break;
    const mid = c.s;
    if (points.some(p => H(p, mid.p) < 40) || out.some(o => H(o.ll, mid.p) < 40)) continue;
    let at = points.length - 1;                       // vor dem Ziel einfügen, wenn nichts passt
    for (let k = 1; k < points.length; k++) if (along[k] > mid.along) { at = k; break; }
    out.push({ ll: mid.p, at, along: mid.along });
  }
  return out;
}
