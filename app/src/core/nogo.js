/* ============================================================
 * Sperrgebiete (No-go-Bereiche) für die Routenplanung
 *
 * Ein Sperrgebiet ist entweder ein Kreis { kind: "circle", c: [lon, lat], r }
 * (Radius in Metern) oder eine Fläche { kind: "poly", pts: [[lon, lat], …] }.
 * BRouter meidet sie vollständig. Liegt ein Wegpunkt darin, lässt BRouter
 * das betreffende Gebiet unberücksichtigt (siehe pointsInside).
 * ============================================================ */

export const NOGO_MAX = 30;
export const NOGO_R_MIN = 20, NOGO_R_MAX = 20000;
export const POLY_MAX_PTS = 100;

const R_EARTH = 6371008.8;
const rad = d => d * Math.PI / 180;

export function distM(a, b) {
  const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(s)));
}

const num = (v, lo, hi) => { const n = +v; return isFinite(n) && n >= lo && n <= hi ? n : null; };
function cleanLL(p) {
  if (!Array.isArray(p)) return null;
  const lon = num(p[0], -180, 180), lat = num(p[1], -85, 85);
  return lon == null || lat == null ? null : [+lon.toFixed(6), +lat.toFixed(6)];
}

/* Eingelesene Daten (Speicher, Plandatei, Sicherung) prüfen → gültige Liste */
export function sanitizeNogos(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const n of list) {
    if (out.length >= NOGO_MAX || !n || typeof n !== "object") continue;
    if (n.kind === "circle") {
      const c = cleanLL(n.c), r = num(n.r, NOGO_R_MIN, NOGO_R_MAX);
      if (c && r != null) out.push({ kind: "circle", c, r: Math.round(r) });
    } else if (n.kind === "poly" && Array.isArray(n.pts)) {
      const pts = n.pts.slice(0, POLY_MAX_PTS).map(cleanLL).filter(Boolean);
      if (pts.length >= 3) out.push({ kind: "poly", pts });
    }
  }
  return out;
}

/* Für das native BRouter-Plugin */
export function toBrouter(list) {
  const circles = [], polygons = [];
  for (const n of list || []) {
    if (n.kind === "circle") circles.push([n.c[0], n.c[1], n.r]);
    else if (n.kind === "poly") polygons.push(n.pts.map(p => [p[0], p[1]]));
  }
  return circles.length || polygons.length ? { circles, polygons } : null;
}

function inPoly(pts, ll) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > ll[1]) !== (yj > ll[1]) && ll[0] < (xj - xi) * (ll[1] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function contains(n, ll) {
  if (n.kind === "circle") return distM(n.c, ll) <= n.r;
  if (n.kind === "poly") return inPoly(n.pts, ll);
  return false;
}

/* Indizes der Punkte, die in einem Sperrgebiet liegen */
export function pointsInside(list, lonlats) {
  const out = [];
  lonlats.forEach((ll, i) => { if ((list || []).some(n => contains(n, ll))) out.push(i); });
  return out;
}

/* Kreis als Vieleck (für die Darstellung) */
export function circleRing(c, r, steps = 64) {
  const ring = [];
  const dLat = r / R_EARTH * 180 / Math.PI;
  const dLon = dLat / Math.max(0.01, Math.cos(rad(c[1])));
  for (let i = 0; i <= steps; i++) {
    const a = 2 * Math.PI * i / steps;
    ring.push([c[0] + dLon * Math.cos(a), c[1] + dLat * Math.sin(a)]);
  }
  return ring;
}

export function ringOf(n) {
  if (n.kind === "circle") return circleRing(n.c, n.r);
  const r = n.pts.map(p => [p[0], p[1]]);
  r.push([r[0][0], r[0][1]]);
  return r;
}

export function nogoGeojson(list) {
  return {
    type: "FeatureCollection",
    features: (list || []).map((n, i) => ({ type: "Feature", properties: { i }, geometry: { type: "Polygon", coordinates: [ringOf(n)] } })),
  };
}

export function bboxOf(n) {
  const r = ringOf(n);
  let w = 180, s = 90, e = -180, no = -90;
  for (const [x, y] of r) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); no = Math.max(no, y); }
  return [w, s, e, no];
}

/* Fläche in m² (für die Beschriftung) */
export function areaM2(n) {
  if (n.kind === "circle") return Math.PI * n.r * n.r;
  const p = n.pts, lat0 = rad(p.reduce((a, q) => a + q[1], 0) / p.length);
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length];
    a += rad(x1) * Math.cos(lat0) * rad(y2) - rad(x2) * Math.cos(lat0) * rad(y1);
  }
  return Math.abs(a) / 2 * R_EARTH * R_EARTH;
}

export function sameNogos(a, b) {
  return JSON.stringify(sanitizeNogos(a)) === JSON.stringify(sanitizeNogos(b));
}
