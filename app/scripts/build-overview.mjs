#!/usr/bin/env node
/* ============================================================
 * build-overview: erzeugt die grobe Übersichtskarte der App
 *
 *   node scripts/build-overview.mjs ne_110m_admin_0_countries.geojson
 *
 * Eingabe: Natural Earth „Admin 0 Countries“ 1:110 Mio. als GeoJSON
 * (github.com/nvkelso/natural-earth-vector, geojson/). Ausgabe:
 * vendor/overview/overview.geojson, das prepare-assets nach public/ kopiert.
 *
 * Inhalt (Eigenschaft k):
 *   "l"  alle Landflächen als ein MultiPolygon
 *   "b"  Staatsgrenzen (Kanten, die zwei Ländern gemeinsam sind)
 *   "n"  Ländernamen: de, en, Rang r (LABELRANK), Lage x/y
 * Koordinaten werden gerundet (Standard 2 Nachkommastellen, rund 1 km).
 * ============================================================ */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "vendor", "overview", "overview.geojson");

const args = process.argv.slice(2);
const input = args.find(a => !a.startsWith("--"));
const precArg = args.find(a => a.startsWith("--precision="));
const PREC = precArg ? Math.max(0, Math.min(6, parseInt(precArg.split("=")[1], 10))) : 2;
if (!input) {
  console.error("Aufruf: node scripts/build-overview.mjs <ne_110m_admin_0_countries.geojson> [--precision=2]");
  process.exit(1);
}

const F = 10 ** PREC;
const round = v => Math.round(v * F) / F;
const key = p => p[0] + "," + p[1];

/* Ring runden, doppelte Punkte entfernen, geschlossen halten */
function cleanRing(ring) {
  const out = [];
  for (const c of ring) {
    const p = [round(c[0]), round(c[1])];
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  if (out.length && key(out[0]) !== key(out[out.length - 1])) out.push(out[0]);
  return out.length >= 4 ? out : null;
}

function polygonsOf(geom) {
  if (!geom) return [];
  if (geom.type === "Polygon") return [geom.coordinates];
  if (geom.type === "MultiPolygon") return geom.coordinates;
  return [];
}

const src = JSON.parse(await readFile(input, "utf8"));
const land = [];                       // Polygone (Ringlisten)
const segOwners = new Map();           // Kante → Set der Länder
const segPts = new Map();              // Kante → [p, q]
const labels = [];

src.features.forEach((f, idx) => {
  const P = f.properties || {};
  for (const poly of polygonsOf(f.geometry)) {
    const rings = poly.map(cleanRing).filter(Boolean);
    if (!rings.length) continue;
    land.push(rings);
    for (const r of rings) {
      for (let i = 0; i + 1 < r.length; i++) {
        const a = key(r[i]), b = key(r[i + 1]);
        const k = a < b ? a + "|" + b : b + "|" + a;
        if (!segOwners.has(k)) { segOwners.set(k, new Set()); segPts.set(k, [r[i], r[i + 1]]); }
        segOwners.get(k).add(idx);
      }
    }
  }
  const de = P.NAME_DE || P.name_de || null;
  const en = P.NAME_EN || P.name_en || P.NAME || P.name || null;
  const x = P.LABEL_X ?? P.label_x, y = P.LABEL_Y ?? P.label_y;
  if ((de || en) && Number.isFinite(x) && Number.isFinite(y)) {
    labels.push({
      type: "Feature",
      properties: { k: "n", de, en, r: P.LABELRANK ?? P.labelrank ?? 5, x: round(x), y: round(y) },
      geometry: { type: "Point", coordinates: [round(x), round(y)] },
    });
  }
});

/* Grenzkanten zu Linien verketten */
const adj = new Map();                 // Punkt → Kanten
const borderSegs = [];
for (const [k, owners] of segOwners) {
  if (owners.size < 2) continue;
  const [p, q] = segPts.get(k);
  const s = { p, q, used: false };
  borderSegs.push(s);
  for (const pt of [p, q]) {
    const pk = key(pt);
    if (!adj.has(pk)) adj.set(pk, []);
    adj.get(pk).push(s);
  }
}
const lines = [];
const walk = (start, seg) => {
  const line = [start];
  let cur = start, s = seg;
  while (s && !s.used) {
    s.used = true;
    const next = key(s.p) === key(cur) ? s.q : s.p;
    line.push(next);
    cur = next;
    const around = adj.get(key(cur)) || [];
    s = around.length === 2 ? around.find(o => !o.used) : null;   // an Knoten mit 3+ Kanten aufhören
  }
  return line;
};
// erst von Enden und Knoten aus, dann die übrigen Ringe
for (const [pk, segs] of adj) {
  if (segs.length === 2) continue;
  for (const s of segs) if (!s.used) lines.push(walk(key(s.p) === pk ? s.p : s.q, s));
}
for (const s of borderSegs) if (!s.used) lines.push(walk(s.p, s));

const out = {
  type: "FeatureCollection",
  features: [
    { type: "Feature", properties: { k: "l" }, geometry: { type: "MultiPolygon", coordinates: land } },
    { type: "Feature", properties: { k: "b" }, geometry: { type: "MultiLineString", coordinates: lines.filter(l => l.length > 1) } },
    ...labels.sort((a, b) => a.properties.r - b.properties.r),
  ],
};
const text = JSON.stringify(out);
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, text);
console.log(`${OUT}: ${land.length} Flächen, ${lines.length} Grenzlinien, ${labels.length} Namen, ${(text.length / 1024).toFixed(0)} KB`);
