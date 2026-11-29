/* Gespeicherte Routen gegen die neu berechnete vergleichen.
 *
 * Beim Speichern wird die berechnete Linie vereinfacht und kodiert
 * mitgespeichert (encodeLine). Beim Öffnen rechnet BRouter neu; weicht
 * die neue Linie an längeren Stücken deutlich von der gespeicherten ab
 * (findDeviations), meldet der Planer das und zeigt die alte Linie.
 *
 * Kleinigkeiten (Knoten verschoben, Kreisverkehr anders eingetragen)
 * bleiben unter TOL_M bzw. MIN_LEN_M und werden ignoriert. */

export const TOL_M = 30;        // weiter weg als das gilt als Abweichung
export const MIN_LEN_M = 150;   // so lang muss ein abweichendes Stück mindestens sein
const SIMPLIFY_M = 4;           // Genauigkeit der gespeicherten Linie
const STEP_M = 10;              // Abstand der Prüfpunkte

/* ---------- Kodieren (Google-Polyline-Verfahren, 1e5 ≈ 1 m) ---------- */
function encNum(v, out) {
  v = v < 0 ? ~(v << 1) : v << 1;
  while (v >= 0x20) { out.push(String.fromCharCode((0x20 | (v & 0x1f)) + 63)); v >>= 5; }
  out.push(String.fromCharCode(v + 63));
}
export function encodeLine(coords) {
  const pts = simplify(coords, SIMPLIFY_M);
  const out = [];
  let plat = 0, plon = 0;
  for (const c of pts) {
    const lat = Math.round(c[1] * 1e5), lon = Math.round(c[0] * 1e5);
    encNum(lat - plat, out); encNum(lon - plon, out);
    plat = lat; plon = lon;
  }
  return out.join("");
}
export function decodeLine(str) {
  const coords = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let r = 0, s = 0, b;
    do { b = str.charCodeAt(i++) - 63; r |= (b & 0x1f) << s; s += 5; } while (b >= 0x20 && i < str.length);
    return r & 1 ? ~(r >> 1) : r >> 1;
  };
  while (i < str.length) {
    lat += next(); lon += next();
    coords.push([lon / 1e5, lat / 1e5]);
  }
  return coords;
}

/* ---------- Ebene Näherung in Metern ---------- */
function projector(coords) {
  let s = 0;
  for (const c of coords) s += c[1];
  const lat0 = (coords.length ? s / coords.length : 0) * Math.PI / 180;
  const kx = 111320 * Math.cos(lat0), ky = 110540;
  return {
    fwd: c => [c[0] * kx, c[1] * ky],
    back: p => [p[0] / kx, p[1] / ky],
  };
}

function simplify(coords, tol) {
  if (coords.length < 3) return coords.map(c => [c[0], c[1]]);
  const P = projector(coords);
  const pts = coords.map(P.fwd);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = -1, bestD = tol;
    for (let i = a + 1; i < b; i++) {
      const d = segDist(pts[i], pts[a], pts[b]);
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best > 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return coords.filter((_, i) => keep[i]).map(c => [c[0], c[1]]);
}

function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = a[0] + t * dx - p[0], y = a[1] + t * dy - p[1];
  return Math.sqrt(x * x + y * y);
}

/* Punkte alle STEP_M entlang der Linie (in Metern), mit Länge ab Start */
function densify(pts) {
  const out = [];
  let along = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) { out.push({ p: pts[0], along: 0, i: 0 }); continue; }
    const a = pts[i - 1], b = pts[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / STEP_M));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push({ p: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], along: along + t * len, i });
    }
    along += len;
  }
  return out;
}

/* Raster über die Segmente einer Linie: schnelle Abstandssuche */
function segIndex(pts, cell) {
  const grid = new Map();
  const key = (x, y) => `${x},${y}`;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const x0 = Math.floor(Math.min(a[0], b[0]) / cell), x1 = Math.floor(Math.max(a[0], b[0]) / cell);
    const y0 = Math.floor(Math.min(a[1], b[1]) / cell), y1 = Math.floor(Math.max(a[1], b[1]) / cell);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = key(x, y);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(i);
    }
  }
  return p => {
    const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
    let best = Infinity;
    for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) {
      const list = grid.get(key(x, y));
      if (!list) continue;
      for (const i of list) {
        const d = segDist(p, pts[i - 1], pts[i]);
        if (d < best) best = d;
      }
    }
    return best;          // Infinity = weiter als eine Zelle weg
  };
}

/* Stücke von A, die weiter als tol von B entfernt sind und mindestens
 * minLen lang: [{ from, to (Meter entlang A), coords:[[lon,lat]…] }] */
function runsAway(A, B, P, tol, minLen) {
  const dense = densify(A);
  const dist = segIndex(B, Math.max(tol * 2, 50));
  const runs = [];
  let cur = null;
  for (const d of dense) {
    const far = dist(d.p) > tol;
    if (far) {
      if (!cur) cur = { from: d.along, pts: [] };
      cur.to = d.along;
      cur.pts.push(d.p);
    } else if (cur) { runs.push(cur); cur = null; }
  }
  if (cur) runs.push(cur);
  return runs.filter(r => r.to - r.from >= minLen)
    .map(r => ({ from: r.from, to: r.to, len: r.to - r.from, coords: r.pts.map(P.back) }));
}

function bboxOf(coords) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const c of coords) { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); }
  return [w, s, e, n];
}
function near(b1, b2, m) {
  const dx = m / 111320 / Math.cos(((b1[1] + b1[3]) / 2) * Math.PI / 180), dy = m / 110540;
  return !(b1[2] + dx < b2[0] || b2[2] + dx < b1[0] || b1[3] + dy < b2[1] || b2[3] + dy < b1[1]);
}

/* Abweichungen der neuen von der alten Linie.
 * → { zones: [{ old: [coords…], neu: [coords…], len, bbox, center }], oldLen, newLen }
 * Eine Stelle fasst das weggefallene alte Stück und das neue Stück daneben zusammen. */
export function findDeviations(oldCoords, newCoords, { tol = TOL_M, minLen = MIN_LEN_M } = {}) {
  if (!oldCoords || oldCoords.length < 2 || !newCoords || newCoords.length < 2) return { zones: [], oldLen: 0, newLen: 0 };
  const P = projector(oldCoords.concat(newCoords));
  const A = oldCoords.map(P.fwd), B = newCoords.map(P.fwd);
  const len = pts => pts.reduce((s, p, i) => i ? s + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0, 0);
  const oldRuns = runsAway(A, B, P, tol, minLen);
  const newRuns = runsAway(B, A, P, tol, minLen);
  const zones = [];
  for (const r of oldRuns) zones.push({ old: [r.coords], neu: [], len: r.len, oldFrom: r.from, bbox: bboxOf(r.coords) });
  for (const r of newRuns) {
    const bb = bboxOf(r.coords);
    const z = zones.find(z => near(z.bbox, bb, 200));
    if (z) {
      z.neu.push(r.coords);
      z.len = Math.max(z.len, r.len);
      z.bbox = [Math.min(z.bbox[0], bb[0]), Math.min(z.bbox[1], bb[1]), Math.max(z.bbox[2], bb[2]), Math.max(z.bbox[3], bb[3])];
    } else {
      zones.push({ old: [], neu: [r.coords], len: r.len, oldFrom: null, bbox: bb });
    }
  }
  for (const z of zones) z.center = [(z.bbox[0] + z.bbox[2]) / 2, (z.bbox[1] + z.bbox[3]) / 2];
  // in Reihenfolge der alten Route (neue Stücke ohne Gegenstück ans Ende)
  zones.sort((a, b) => (a.oldFrom ?? Infinity) - (b.oldFrom ?? Infinity));
  return { zones, oldLen: len(A), newLen: len(B) };
}

/* Hilfspunkte, um den alten Verlauf wiederherzustellen: je Stelle die Mitte
 * des weggefallenen alten Stücks, mit dem Index, an dem er zwischen die
 * vorhandenen Wegpunkte gehört (nach der Lage entlang der alten Linie). */
export function restorePoints(oldCoords, waypoints, zones) {
  const P = projector(oldCoords);
  const A = oldCoords.map(P.fwd);
  const cum = [0];
  for (let i = 1; i < A.length; i++) cum.push(cum[i - 1] + Math.hypot(A[i][0] - A[i - 1][0], A[i][1] - A[i - 1][1]));
  const alongOf = ll => {
    const p = P.fwd(ll);
    let best = Infinity, at = 0;
    for (let i = 1; i < A.length; i++) {
      const a = A[i - 1], b = A[i];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy;
      let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]);
      if (d < best) { best = d; at = cum[i - 1] + t * Math.sqrt(l2); }
    }
    return at;
  };
  // Wegpunkte entlang der alten Linie (monoton: Rundtouren enden am Start)
  const wpAlong = [];
  let last = -1;
  waypoints.forEach((w, i) => {
    let a = i === waypoints.length - 1 && waypoints.length > 1 ? cum[cum.length - 1] : alongOf(w);
    if (a < last) a = last;
    wpAlong.push(a); last = a;
  });
  const out = [];
  for (const z of zones) {
    if (!z.old.length) continue;
    const piece = z.old.reduce((a, b) => (b.length > a.length ? b : a));
    const mid = piece[Math.floor(piece.length / 2)];
    const a = alongOf(mid);
    let at = wpAlong.findIndex(x => x > a);
    if (at <= 0) at = Math.max(1, waypoints.length - 1);
    out.push({ ll: mid, at });
  }
  return out;
}
