/* ============================================================
 * Höhenlinien aus den Offline-Höhendaten (Terrarium-Kacheln)
 *
 * Für jede Vektorkachel z/x/y (Zoom 11–14) wird ein Raster aus
 * GRID×GRID Zellen bilinear aus den Höhendaten abgetastet (Zoom ≤ 12;
 * darüber wird die Kachel von Zoom 12 vergrößert). Daraus entstehen mit
 * „Marching Squares“ die Linien; Nachbarkacheln tasten an ihren Rändern
 * dieselben Punkte ab und passen deshalb nahtlos aneinander.
 *
 * Ergebnis: Vektorkachel mit Ebene "contours", Merkmale ele (m) und
 * major (1 = Zähllinie, wird beschriftet).
 * ============================================================ */
import { encodeLines } from "./mvt.js";

export const CONTOUR_MINZOOM = 11;
export const CONTOUR_MAXZOOM = 14;
const EXTENT = 4096;
const GRID = 256;               // Zellen je Kachelseite
const DEM_MAXZOOM = 12;

/* Abstand [Höhenlinie, Zähllinie] in Metern je Zoomstufe */
export const INTERVALS = { 11: [100, 500], 12: [50, 250], 13: [20, 100], 14: [10, 50] };

/**
 * getDem(z, x, y) → Promise<{ size, data: Float32Array } | null>
 * Rückgabe: ArrayBuffer der Vektorkachel (leer, wenn keine Höhendaten)
 */
export async function contourTile(getDem, z, x, y) {
  const [minor, major] = INTERVALS[Math.min(CONTOUR_MAXZOOM, Math.max(CONTOUR_MINZOOM, z))];
  const grid = await sampleGrid(getDem, z, x, y);
  if (!grid) return encodeLines("contours", []);
  const features = isolines(grid, GRID + 1, minor, major);
  return encodeLines("contours", features, EXTENT);
}

/* ---------- Abtasten ---------- */
async function sampleGrid(getDem, z, x, y) {
  const dz = Math.max(0, z - DEM_MAXZOOM);
  const demZ = z - dz;
  // Kachel-Ursprung in Pixeln der DEM-Zoomstufe (Kachelgröße wird aus den Daten gelesen)
  const first = await getDem(demZ, x >> dz, y >> dz);
  if (!first) return null;
  const size = first.size;
  const scale = size / (1 << dz);                     // DEM-Pixel je Vektorkachel
  const ox = (x - ((x >> dz) << dz)) * scale + (x >> dz) * size;
  const oy = (y - ((y >> dz) << dz)) * scale + (y >> dz) * size;
  const step = scale / GRID;

  // benötigte DEM-Kacheln (inkl. Nachbarn am Rand) laden
  const n = 1 << demZ;
  const cx = x >> dz, cy = y >> dz;
  const tx0 = Math.floor((ox - 1) / size), tx1 = Math.floor((ox + scale + 1) / size);
  const ty0 = Math.floor((oy - 1) / size), ty1 = Math.floor((oy + scale + 1) / size);
  const tw = tx1 - tx0 + 1;
  const tiles = new Array(tw * (ty1 - ty0 + 1)).fill(null);
  await Promise.all(tiles.map(async (_, k) => {
    const tx = tx0 + (k % tw), ty = ty0 + Math.floor(k / tw);
    if (ty < 0 || ty >= n) return;
    tiles[k] = (tx === cx && ty === cy) ? first : await getDem(demZ, (tx + n) % n, ty);
  }));

  // Höhe am Pixel (gx, gy) global; fehlt eine Nachbarkachel → Randwert der eigenen
  function px(gx, gy) {
    const tx = Math.floor(gx / size), ty = Math.floor(gy / size);
    const t = tiles[(ty - ty0) * tw + (tx - tx0)];
    if (t && t.size === size) return t.data[(gy - ty * size) * size + (gx - tx * size)];
    const lx = Math.min(size - 1, Math.max(0, gx - cx * size));
    const ly = Math.min(size - 1, Math.max(0, gy - cy * size));
    return first.data[ly * size + lx];
  }

  const W = GRID + 1;
  const out = new Float32Array(W * W);
  for (let j = 0; j < W; j++) {
    // Pixelmitten liegen bei +0.5
    const fy = oy + j * step - 0.5;
    const y0 = Math.floor(fy), wy = fy - y0;
    for (let i = 0; i < W; i++) {
      const fx = ox + i * step - 0.5;
      const x0 = Math.floor(fx), wx = fx - x0;
      const a = px(x0, y0), b = px(x0 + 1, y0), c = px(x0, y0 + 1), d = px(x0 + 1, y0 + 1);
      out[j * W + i] = (a * (1 - wx) + b * wx) * (1 - wy) + (c * (1 - wx) + d * wx) * wy;
    }
  }
  return out;
}

/* ---------- Marching Squares ---------- */
/**
 * grid: W×W Höhenwerte, Ecke (i, j) liegt bei Kachelkoordinate i·EXTENT/(W-1).
 * Rückgabe: Features für encodeLines, je Höhe eines.
 */
export function isolines(grid, W, interval, majorEvery) {
  const cellSize = EXTENT / (W - 1);
  const byLevel = new Map();     // Höhe → { segs: [ea, eb, …], pts: Map(edge → [x, y]) }

  // Kanten-ID: waagrecht (i,j)–(i+1,j) = 2·(j·W+i), senkrecht (i,j)–(i,j+1) = 2·(j·W+i)+1
  function edgePoint(level, e, L) {
    if (L.pts.has(e)) return;
    const k = e >> 1, i = k % W, j = (k - i) / W;
    const v0 = grid[k];
    const v1 = (e & 1) ? grid[k + W] : grid[k + 1];
    const t = v1 === v0 ? 0.5 : (level - v0) / (v1 - v0);
    const xx = (e & 1) ? i : i + t, yy = (e & 1) ? j + t : j;
    L.pts.set(e, [Math.round(xx * cellSize), Math.round(yy * cellSize)]);
  }

  for (let j = 0; j < W - 1; j++) {
    for (let i = 0; i < W - 1; i++) {
      const k = j * W + i;
      // Ecken: a oben links, b oben rechts, c unten rechts, d unten links
      const a = grid[k], b = grid[k + 1], c = grid[k + W + 1], d = grid[k + W];
      const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
      if (!(hi > lo)) continue;
      const eTop = 2 * k, eLeft = 2 * k + 1, eBottom = 2 * (k + W), eRight = 2 * (k + 1) + 1;
      for (let level = Math.ceil(lo / interval) * interval; level <= hi; level += interval) {
        // Ecke "oben", wenn Wert ≥ Höhe (gleich zählt als oben → keine Doppelkanten)
        const idx = (a >= level ? 8 : 0) | (b >= level ? 4 : 0) | (c >= level ? 2 : 0) | (d >= level ? 1 : 0);
        if (idx === 0 || idx === 15) continue;
        let L = byLevel.get(level);
        if (!L) byLevel.set(level, L = { segs: [], pts: new Map() });
        const add = (e1, e2) => { edgePoint(level, e1, L); edgePoint(level, e2, L); L.segs.push(e1, e2); };
        switch (idx) {
          case 1: case 14: add(eLeft, eBottom); break;
          case 2: case 13: add(eBottom, eRight); break;
          case 3: case 12: add(eLeft, eRight); break;
          case 4: case 11: add(eTop, eRight); break;
          case 6: case 9: add(eTop, eBottom); break;
          case 7: case 8: add(eLeft, eTop); break;
          case 5: case 10: {
            // Sattel: nach dem Mittelwert entscheiden
            const mid = (a + b + c + d) / 4;
            const midUp = mid >= level;
            if ((idx === 5) === midUp) { add(eLeft, eTop); add(eBottom, eRight); }
            else { add(eLeft, eBottom); add(eTop, eRight); }
            break;
          }
          default: break;
        }
      }
    }
  }

  const features = [];
  for (const [level, L] of byLevel) {
    const lines = stitch(L);
    if (!lines.length) continue;
    const ele = Math.round(level);
    features.push({ props: { ele, major: ele % majorEvery === 0 ? 1 : 0 }, lines });
  }
  return features;
}

/* Abschnitte zu Linien verbinden (jede Kante gehört zu höchstens zwei Abschnitten) */
function stitch(L) {
  const segs = L.segs;
  const nSeg = segs.length / 2;
  const at = new Map();          // Kante → [Abschnitt, Abschnitt?]
  for (let s = 0; s < nSeg; s++) {
    for (const e of [segs[2 * s], segs[2 * s + 1]]) {
      const l = at.get(e);
      if (l) l.push(s); else at.set(e, [s]);
    }
  }
  const used = new Uint8Array(nSeg);
  const lines = [];
  const other = (s, e) => segs[2 * s] === e ? segs[2 * s + 1] : segs[2 * s];
  const nextSeg = (e, s) => { const l = at.get(e); return l.length === 2 ? (l[0] === s ? l[1] : l[0]) : -1; };

  const follow = (startSeg, startEdge) => {
    const edges = [startEdge];
    let s = startSeg, e = startEdge;
    while (s >= 0 && !used[s]) {
      used[s] = 1;
      e = other(s, e);
      edges.push(e);
      s = nextSeg(e, s);
    }
    return edges;
  };

  // offene Linien von ihren Enden aus, danach geschlossene Ringe
  for (let pass = 0; pass < 2; pass++) {
    for (let s = 0; s < nSeg; s++) {
      if (used[s]) continue;
      const e0 = segs[2 * s], e1 = segs[2 * s + 1];
      let start;
      if (at.get(e0).length === 1) start = e0;
      else if (at.get(e1).length === 1) start = e1;
      else if (pass === 1) start = e0;
      else continue;
      const edges = follow(s, start);
      const coords = [];
      for (const e of edges) {
        const [px, py] = L.pts.get(e);
        const n = coords.length;
        if (n >= 2 && coords[n - 2] === px && coords[n - 1] === py) continue;
        coords.push(px, py);
      }
      if (coords.length >= 4) lines.push(simplify(coords, 3));
    }
  }
  return lines;
}

/* Douglas-Peucker in Kacheleinheiten (verringert Punkte deutlich) */
function simplify(c, tol) {
  const n = c.length / 2;
  if (n <= 2) return c;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const tol2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const ax = c[2 * a], ay = c[2 * a + 1], dx = c[2 * b] - ax, dy = c[2 * b + 1] - ay;
    const len2 = dx * dx + dy * dy;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const px = c[2 * i] - ax, py = c[2 * i + 1] - ay;
      let d2;
      if (len2 === 0) d2 = px * px + py * py;
      else {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
        const qx = t * dx - px, qy = t * dy - py;
        d2 = qx * qx + qy * qy;
      }
      if (d2 > best) { best = d2; bi = i; }
    }
    if (best > tol2) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(c[2 * i], c[2 * i + 1]);
  return out;
}

/* ---------- Terrarium dekodieren (nur im Browser/WebView) ---------- */
export async function decodeTerrarium(buffer) {
  const bmp = await createImageBitmap(new Blob([buffer]));
  const size = bmp.width, height = bmp.height;
  if (size !== height) throw new Error("Höhendaten: Kachel nicht quadratisch");
  const canvas = typeof OffscreenCanvas !== "undefined"
    ? new OffscreenCanvas(size, size)
    : Object.assign(document.createElement("canvas"), { width: size, height: size });
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  bmp.close && bmp.close();
  const px = ctx.getImageData(0, 0, size, size).data;
  const data = new Float32Array(size * size);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) {
    data[i] = px[p] * 256 + px[p + 1] + px[p + 2] / 256 - 32768;
  }
  return { size, data };
}
