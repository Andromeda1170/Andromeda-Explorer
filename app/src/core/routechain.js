/* ============================================================
 * Eine Wander-/Radroute als durchgehende Linie: alle Stücke der Route
 * (Wege-Ebene, „routes“, Merkmal info enthält "id":<Relation>) aus den
 * Offline-Kacheln lesen und zu einer Kette zusammensetzen – auch über
 * Kachelränder, kleine Lücken und Abzweige hinweg (längster Weg gewinnt).
 * → { coords: [[lon,lat]…], cum: [m…], length } oder null
 * ============================================================ */
import { readVectorTile } from "./offlinemap.js";

/* ---------- kleiner Vektorkachel-Leser (nur Linien) ---------- */
function reader(buf) {
  const b = new Uint8Array(buf);
  let pos = 0;
  const varint = () => {
    let v = 0, s = 0, c;
    do { c = b[pos++]; v += (c & 0x7f) * 2 ** s; s += 7; } while (c & 0x80);
    return v;
  };
  return {
    raw: b,
    get end() { return pos >= b.length; }, get pos() { return pos; }, set pos(p) { pos = p; },
    varint,
    tag() { const t = varint(); return [Math.floor(t / 8), t & 7]; },
    bytes() { const n = varint(); const out = b.subarray(pos, pos + n); pos += n; return out; },
    skip(w) { if (w === 0) varint(); else if (w === 1) pos += 8; else if (w === 2) pos += varint(); else if (w === 5) pos += 4; },
  };
}
const utf8 = new TextDecoder();
const zz = n => (n % 2 ? -(n + 1) / 2 : n / 2);
function packed(bytes) { const r = reader(bytes), out = []; while (!r.end) out.push(r.varint()); return out; }

function decodeRoutes(buf) {
  const out = [];
  const t = reader(buf);
  while (!t.end) {
    const [f, w] = t.tag();
    if (f !== 3 || w !== 2) { t.skip(w); continue; }
    const L = reader(t.bytes());
    let name = "", extent = 4096;
    const keys = [], vals = [], feats = [];
    while (!L.end) {
      const [lf, lw] = L.tag();
      if (lf === 1) name = utf8.decode(L.bytes());
      else if (lf === 2) feats.push(L.bytes());
      else if (lf === 3) keys.push(utf8.decode(L.bytes()));
      else if (lf === 4) {
        const V = reader(L.bytes()); let v = null;
        while (!V.end) { const [vf, vw] = V.tag(); if (vf === 1) v = utf8.decode(V.bytes()); else V.skip(vw); }
        vals.push(v);
      } else if (lf === 5) extent = L.varint();
      else L.skip(lw);
    }
    if (name !== "routes") continue;
    for (const fb of feats) {
      const F = reader(fb);
      let tags = [], geom = [], type = 0;
      while (!F.end) {
        const [ff, fw] = F.tag();
        if (ff === 2) tags = packed(F.bytes());
        else if (ff === 3) type = F.varint();
        else if (ff === 4) geom = packed(F.bytes());
        else F.skip(fw);
      }
      if (type !== 2) continue;
      let info = "", rt = "";
      for (let i = 0; i + 1 < tags.length; i += 2) {
        if (keys[tags[i]] === "info") info = vals[tags[i + 1]] || "";
        else if (keys[tags[i]] === "t") rt = vals[tags[i + 1]] || "";
      }
      const lines = [];
      let x = 0, y = 0, cur = null;
      for (let i = 0; i < geom.length;) {
        const cmd = geom[i] & 7, cnt = geom[i] >> 3; i++;
        if (cmd === 1 || cmd === 2) {
          for (let k = 0; k < cnt; k++) {
            x += zz(geom[i++]); y += zz(geom[i++]);
            if (cmd === 1) { cur = []; lines.push(cur); }
            cur.push([x, y]);
          }
        }
      }
      out.push({ info, t: rt, extent, lines });
    }
  }
  return out;
}

/* ---------- Punkte der Ebene „pois“ mit allen Merkmalen ---------- */
function decodePois(buf) {
  const out = [];
  const t = reader(buf);
  while (!t.end) {
    const [f, w] = t.tag();
    if (f !== 3 || w !== 2) { t.skip(w); continue; }
    const L = reader(t.bytes());
    let name = "", extent = 4096;
    const keys = [], vals = [], feats = [];
    while (!L.end) {
      const [lf, lw] = L.tag();
      if (lf === 1) name = utf8.decode(L.bytes());
      else if (lf === 2) feats.push(L.bytes());
      else if (lf === 3) keys.push(utf8.decode(L.bytes()));
      else if (lf === 4) {
        const V = reader(L.bytes()); let v = null;
        while (!V.end) {
          const [vf, vw] = V.tag();
          if (vf === 1) v = utf8.decode(V.bytes());
          else if (vf === 2) { const p = V.pos; v = new DataView(V.raw.buffer, V.raw.byteOffset + p, 4).getFloat32(0, true); V.pos = p + 4; }
          else if (vf === 3) { const p = V.pos; v = new DataView(V.raw.buffer, V.raw.byteOffset + p, 8).getFloat64(0, true); V.pos = p + 8; }
          else if (vf === 4 || vf === 5) v = V.varint();
          else if (vf === 6) v = zz(V.varint());
          else if (vf === 7) v = !!V.varint();
          else V.skip(vw);
        }
        vals.push(v);
      } else if (lf === 5) extent = L.varint();
      else L.skip(lw);
    }
    if (name !== "pois") continue;
    for (const fb of feats) {
      const F = reader(fb);
      let tags = [], geom = [], type = 0;
      while (!F.end) {
        const [ff, fw] = F.tag();
        if (ff === 2) tags = packed(F.bytes());
        else if (ff === 3) type = F.varint();
        else if (ff === 4) geom = packed(F.bytes());
        else F.skip(fw);
      }
      if (type !== 1 || geom.length < 3) continue;
      const props = {};
      for (let i = 0; i + 1 < tags.length; i += 2) props[keys[tags[i]]] = vals[tags[i + 1]];
      out.push({ props, extent, x: zz(geom[1]), y: zz(geom[2]) });
    }
  }
  return out;
}

/* ---------- Kacheln lesen ---------- */
const lon2x = (lon, z) => (lon + 180) / 360 * 2 ** z;
const lat2y = (lat, z) => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z; };
const x2lon = (x, z) => x / 2 ** z * 360 - 180;
const y2lat = (y, z) => { const n = Math.PI - 2 * Math.PI * y / 2 ** z; return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))); };

const H = (a, b) => {
  const R = 6371000, toR = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toR, dLon = (b[0] - a[0]) * toR;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toR) * Math.cos(b[1] * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
};

async function readPieces(id, bb, net) {
  const [w, s, e, n] = bb;
  const minZ = net >= 3 ? 7 : net === 2 ? 9 : 10;
  let z = 14;
  const count = zz_ => (Math.floor(lon2x(e, zz_)) - Math.floor(lon2x(w, zz_)) + 1) * (Math.floor(lat2y(s, zz_)) - Math.floor(lat2y(n, zz_)) + 1);
  while (z > minZ && count(z) > 36) z--;
  const x0 = Math.floor(lon2x(w, z)), x1 = Math.floor(lon2x(e, z)), y0 = Math.floor(lat2y(n, z)), y1 = Math.floor(lat2y(s, z));
  const needle = `"id":${id},`;
  const pieces = [];
  for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) {
    let data = null;
    try { data = await readVectorTile("trails", z, tx, ty); } catch {}
    if (!data) continue;
    for (const f of decodeRoutes(data)) {
      if (!f.info.includes(needle)) continue;
      for (const ln of f.lines) {
        pieces.push(ln.map(([px, py]) => [x2lon(tx + px / f.extent, z), y2lat(ty + py / f.extent, z)]));
      }
    }
  }
  return pieces;
}

/* Genaue Linien fürs Planen entlang der Route: grob lesen, dann nur die
 * Kacheln in Zoom 12 nachladen, durch die die Route läuft (dort ist die
 * Geometrie auf wenige Meter genau, in kleinen Zoomstufen vereinfacht). */
const FINE_Z = 12, FINE_MAX_TILES = 400;
async function readPiecesFine(id, bb, net) {
  const coarse = await readPieces(id, bb, net);
  if (!coarse.length) return coarse;
  const z = FINE_Z, pad = 0.0025;                     // ~200 m: grobe Linie kann etwas daneben liegen
  const tiles = new Set();
  const add = (lon, lat) => {
    for (const dx of [-pad, pad]) for (const dy of [-pad, pad]) tiles.add(`${Math.floor(lon2x(lon + dx, z))}|${Math.floor(lat2y(lat + dy, z))}`);
  };
  for (const ln of coarse) {
    for (let i = 0; i < ln.length; i++) {
      add(ln[i][0], ln[i][1]);
      if (i > 0) {                                   // lange Stücke dazwischen auffüllen
        const d = H(ln[i - 1], ln[i]), k = Math.floor(d / 300);
        for (let j = 1; j <= k; j++) { const t = j / (k + 1); add(ln[i - 1][0] + (ln[i][0] - ln[i - 1][0]) * t, ln[i - 1][1] + (ln[i][1] - ln[i - 1][1]) * t); }
      }
    }
    if (tiles.size > FINE_MAX_TILES) return coarse;   // sehr lange Route: grob bleibt
  }
  const needle = `"id":${id},`;
  const pieces = [];
  for (const key of tiles) {
    const [tx, ty] = key.split("|").map(Number);
    let data = null;
    try { data = await readVectorTile("trails", z, tx, ty); } catch {}
    if (!data) continue;
    for (const f of decodeRoutes(data)) {
      if (!f.info.includes(needle)) continue;
      for (const ln of f.lines) pieces.push(ln.map(([px, py]) => [x2lon(tx + px / f.extent, z), y2lat(ty + py / f.extent, z)]));
    }
  }
  return pieces.length ? pieces : coarse;
}

/* Linien einer Route (für „Auf der Karte anzeigen“) */
export function routeLines(route) {
  if (!route || !route.id || !Array.isArray(route.bb)) return Promise.resolve([]);
  return readPieces(route.id, route.bb, route.n || 1);
}

/* ---------- Routen in der Nähe ----------
 * Alle Wander-/Rad-/MTB-Routen (auch lokale) im Umkreis aus der Wege-Ebene:
 * → [{ route: {id, bb, n, t, r, nm, o}, dist (km) }] nach Abstand sortiert */
export async function routesNear(lon, lat, radiusKm, types) {
  const want = new Set(types);
  const z = 12;
  const dLat = radiusKm / 111, dLon = radiusKm / (111 * Math.cos(lat * Math.PI / 180));
  const x0 = Math.floor(lon2x(lon - dLon, z)), x1 = Math.floor(lon2x(lon + dLon, z));
  const y0 = Math.floor(lat2y(lat + dLat, z)), y1 = Math.floor(lat2y(lat - dLat, z));
  const found = new Map();
  for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) {
    let data = null;
    try { data = await readVectorTile("trails", z, tx, ty); } catch {}
    if (!data) continue;
    for (const f of decodeRoutes(data)) {
      if (f.t && !want.has(f.t)) continue;
      let list;
      try { list = JSON.parse(f.info || "[]"); } catch { continue; }
      if (!Array.isArray(list) || !list.length) continue;
      // nächste Stelle dieses Stücks
      let best = Infinity, at = null;
      for (const ln of f.lines) for (let i = 0; i < ln.length; i += 2) {
        const p = [x2lon(tx + ln[i][0] / f.extent, z), y2lat(ty + ln[i][1] / f.extent, z)];
        const d = H([lon, lat], p);
        if (d < best) { best = d; at = p; }
      }
      for (const r of list) {
        if (!r || !r.id) continue;
        const t = r.t || f.t || "hike";
        if (!want.has(t)) continue;
        const prev = found.get(r.id);
        if (!prev || best < prev.dist * 1000) found.set(r.id, { route: { ...r, t }, dist: best / 1000, at });
      }
    }
  }
  return [...found.values()].filter(x => x.dist <= radiusKm).sort((a, b) => a.dist - b.dist);
}

/* Markierte Wege mit mindestens einer Stelle im Ausschnitt [w, s, e, n];
 * dist = Abstand der nächsten Stelle im Ausschnitt zu center (km).
 * Sehr große Ausschnitte: nur die Kacheln um center (höchstens MAX_TILES). */
const MAX_TILES = 120;
export async function routesInBounds(bounds, center, types) {
  const want = new Set(types);
  const z = 12;
  let [w, s, e, n] = bounds;
  let x0 = Math.floor(lon2x(w, z)), x1 = Math.floor(lon2x(e, z));
  let y0 = Math.floor(lat2y(n, z)), y1 = Math.floor(lat2y(s, z));
  while ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILES) {
    // um die Mitte verkleinern
    const cx = lon2x(center[0], z), cy = lat2y(center[1], z);
    const hx = Math.max(1, (x1 - x0) / 2 * 0.8), hy = Math.max(1, (y1 - y0) / 2 * 0.8);
    x0 = Math.floor(cx - hx); x1 = Math.floor(cx + hx); y0 = Math.floor(cy - hy); y1 = Math.floor(cy + hy);
    w = Math.max(w, x2lon(x0, z)); e = Math.min(e, x2lon(x1 + 1, z));
    n = Math.min(n, y2lat(y0, z)); s = Math.max(s, y2lat(y1 + 1, z));
  }
  const found = new Map();
  for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) {
    let data = null;
    try { data = await readVectorTile("trails", z, tx, ty); } catch {}
    if (!data) continue;
    for (const f of decodeRoutes(data)) {
      if (f.t && !want.has(f.t)) continue;
      let list;
      try { list = JSON.parse(f.info || "[]"); } catch { continue; }
      if (!Array.isArray(list) || !list.length) continue;
      let best = Infinity, at = null;
      for (const ln of f.lines) for (let i = 0; i < ln.length; i++) {
        const p = [x2lon(tx + ln[i][0] / f.extent, z), y2lat(ty + ln[i][1] / f.extent, z)];
        if (p[0] < w || p[0] > e || p[1] < s || p[1] > n) continue;
        const d = H(center, p);
        if (d < best) { best = d; at = p; }
      }
      if (!at) continue;
      for (const r of list) {
        if (!r || !r.id) continue;
        const t = r.t || f.t || "hike";
        if (!want.has(t)) continue;
        const prev = found.get(r.id);
        if (!prev || best < prev.dist * 1000) found.set(r.id, { route: { ...r, t }, dist: best / 1000, at });
      }
    }
  }
  return [...found.values()].sort((a, b) => a.dist - b.dist);
}

/* ---------- Kette bauen ---------- */
export async function loadRouteChain(route) {
  if (!route || !route.id || !Array.isArray(route.bb)) return null;
  const pieces = await readPiecesFine(route.id, route.bb, route.n || 1);
  if (!pieces.length) return null;
  let total = 0;
  for (const p of pieces) for (let i = 1; i < p.length; i++) total += H(p[i - 1], p[i]);
  const step = Math.max(25, total / 5000);           // Punktabstand
  const cell = step * 0.6;
  // dichte Punkte, Doppelte (Überlappung an Kachelrändern) zusammenlegen
  const lat0 = (route.bb[1] + route.bb[3]) / 2, mx = 111320 * Math.cos(lat0 * Math.PI / 180), my = 110540;
  const key = (p, c) => `${Math.floor(p[0] * mx / c)}|${Math.floor(p[1] * my / c)}`;
  const nodes = [], grid = new Map(), adj = [];
  const nodeFor = p => {
    const k = key(p, cell);
    let id = grid.get(k);
    if (id == null) { id = nodes.length; nodes.push(p); adj.push(new Map()); grid.set(k, id); }
    return id;
  };
  const link = (a, b) => { if (a === b) return; const d = H(nodes[a], nodes[b]); adj[a].set(b, d); adj[b].set(a, d); };
  for (const p of pieces) {
    let prev = null;
    for (let i = 0; i < p.length; i++) {
      const pts = [p[i]];
      if (i > 0) {
        const d = H(p[i - 1], p[i]), k = Math.floor(d / step);
        pts.length = 0;
        for (let j = 1; j <= k; j++) { const t = j / (k + 1); pts.push([p[i - 1][0] + (p[i][0] - p[i - 1][0]) * t, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t]); }
        pts.push(p[i]);
      }
      for (const q of pts) { const id = nodeFor(q); if (prev != null) link(prev, id); prev = id; }
    }
  }
  // Nachbarn in der Nähe verbinden (Kachelränder, Kreuzungen der Stücke)
  const near = step * 1.6, ncell = near;
  const g2 = new Map();
  nodes.forEach((p, i) => { const k = key(p, ncell); (g2.get(k) || g2.set(k, []).get(k)).push(i); });
  nodes.forEach((p, i) => {
    const cx = Math.floor(p[0] * mx / ncell), cy = Math.floor(p[1] * my / ncell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const j of g2.get(`${cx + dx}|${cy + dy}`) || []) if (j > i && H(p, nodes[j]) <= near) link(i, j);
    }
  });
  // Teile (Lücken in der Route) über kurze Sprünge verbinden
  const comp = new Int32Array(nodes.length).fill(-1);
  let nc = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (comp[i] >= 0) continue;
    const st = [i]; comp[i] = nc;
    while (st.length) { const u = st.pop(); for (const v of adj[u].keys()) if (comp[v] < 0) { comp[v] = nc; st.push(v); } }
    nc++;
  }
  if (nc > 1 && nodes.length < 20000) {
    // Kandidaten: jeder k-te Punkt (höchstens ~1500) – reicht, um Lücken zu überbrücken
    const k = Math.max(1, Math.ceil(nodes.length / 1500));
    const cand = [];
    for (let i = 0; i < nodes.length; i += k) cand.push(i);
    const pairs = [];
    for (let a = 0; a < cand.length; a++) for (let b = a + 1; b < cand.length; b++) {
      const i = cand[a], j = cand[b];
      if (comp[i] === comp[j]) continue;
      const d = H(nodes[i], nodes[j]);
      if (d < 1500) pairs.push([d, i, j]);
    }
    pairs.sort((p, q) => p[0] - q[0]);
    const parent = Array.from({ length: nc }, (_, i) => i);
    const find = c => (parent[c] === c ? c : (parent[c] = find(parent[c])));
    // kurze Lücken überall schließen (auch mehrere zwischen denselben Teilen – sonst
    // bliebe ein Rundweg mit zwei Lücken offen), lange nur, wenn nötig
    const gapDone = new Set();
    for (const [d, i, j] of pairs) {
      const a = find(comp[i]), b = find(comp[j]);
      if (d < 300) {
        const key = `${comp[i]}|${comp[j]}|${Math.round(nodes[i][0] * 200)}|${Math.round(nodes[i][1] * 200)}`;
        if (!gapDone.has(key)) { gapDone.add(key); link(i, j); }
        if (a !== b) parent[a] = b;
      } else if (a !== b) { parent[a] = b; link(i, j); }
    }
  }
  // längster Weg: zweimal „am weitesten entfernt“ (Dijkstra)
  const dijkstra = src => {
    const dist = new Float64Array(nodes.length).fill(Infinity), prev = new Int32Array(nodes.length).fill(-1);
    dist[src] = 0;
    const heap = [[0, src]];
    const push = e => { heap.push(e); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    while (heap.length) {
      const [d, u] = pop();
      if (d > dist[u]) continue;
      for (const [v, w] of adj[u]) if (d + w < dist[v]) { dist[v] = d + w; prev[v] = u; push([dist[v], v]); }
    }
    let far = src;
    for (let i = 0; i < nodes.length; i++) if (isFinite(dist[i]) && dist[i] > dist[far]) far = i;
    return { far, dist, prev };
  };
  // im größten Teil anfangen
  const size = new Map();
  for (let i = 0; i < nodes.length; i++) size.set(comp[i], (size.get(comp[i]) || 0) + 1);
  let start = 0, bestSize = -1;
  for (let i = 0; i < nodes.length; i++) if (adj[i].size && size.get(comp[i]) > bestSize) { bestSize = size.get(comp[i]); start = i; }
  const A = dijkstra(start).far;
  const r = dijkstra(A);
  const ids = [];
  for (let u = r.far; u >= 0; u = r.prev[u]) ids.push(u);
  if (ids.length < 2) return null;
  let path = ids.map(u => nodes[u]);
  // Rundweg? Dann gibt es von B zurück nach A einen zweiten, getrennten Weg:
  // ohne die Punkte des ersten Wegs (und ihre direkte Umgebung) suchen
  let loop = false;
  const B = ids[0];
  const blocked = new Uint8Array(nodes.length);
  for (const u of ids) {
    if (u === A || u === B) continue;
    blocked[u] = 1;
  }
  // Umgebung des ersten Wegs sperren, außer nahe A und B (dort treffen sich die Hälften)
  const nearAB = q => H(q, nodes[A]) < step * 4 || H(q, nodes[B]) < step * 4;
  for (const u of ids) for (const v of adj[u].keys()) if (!nearAB(nodes[v])) blocked[v] = 1;
  blocked[A] = 0; blocked[B] = 0;
  {
    const dist = new Float64Array(nodes.length).fill(Infinity), prev = new Int32Array(nodes.length).fill(-1);
    dist[B] = 0;
    const heap = [[0, B]];
    const push = e => { heap.push(e); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, rr = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (rr < heap.length && heap[rr][0] < heap[m][0]) m = rr; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    while (heap.length) {
      const [d, u] = pop();
      if (d > dist[u] || u === A) continue;
      for (const [v, w] of adj[u]) {
        if (blocked[v]) continue;
        // die direkte Kante B–A (bzw. über Nachbarn des ersten Wegs) zählt nicht
        if (u === B && ids.includes(v)) continue;
        if (d + w < dist[v]) { dist[v] = d + w; prev[v] = u; push([dist[v], v]); }
      }
    }
    const first = r.dist[B];
    if (isFinite(dist[A]) && dist[A] > first * 0.3 && dist[A] < first * 3) {
      const back = [];
      for (let u = prev[A]; u >= 0 && u !== B; u = prev[u]) back.push(nodes[u]);
      // Weg: A … B (umgedreht gespeichert) + zurück B … A
      path = ids.slice().reverse().map(u => nodes[u]);     // A → B
      path.push(...back.reverse(), nodes[A]);              // B → A über die andere Hälfte
      loop = true;
    }
  }
  // Richtung: Westen/Norden zuerst ist willkürlich – egal, der Assistent fragt
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + H(path[i - 1], path[i]));
  return { coords: path, cum, length: cum[cum.length - 1], loop };
}

/* Kette ab Index idx in Richtung dir (+1/−1); bei Rundwegen rundherum */
export function orientChain(chain, idx, dir) {
  const n = chain.coords.length;
  let coords;
  if (chain.loop) {
    const ring = chain.coords.slice(0, n - 1);             // letzter = erster Punkt
    const m = ring.length;
    const i0 = Math.min(idx, m - 1);
    coords = [];
    for (let k = 0; k <= m; k++) coords.push(ring[((i0 + dir * k) % m + m) % m]);
  } else {
    coords = dir > 0 ? chain.coords.slice(idx) : chain.coords.slice(0, idx + 1).reverse();
  }
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + H(coords[i - 1], coords[i]));
  return { coords, cum, length: cum[cum.length - 1], loop: chain.loop };
}

/* Umlaufsinn eines Rundwegs: true = gegen den Uhrzeigersinn */
export function isCounterClockwise(chain) {
  let a = 0;
  const c = chain.coords;
  for (let i = 0; i < c.length - 1; i++) a += c[i][0] * c[i + 1][1] - c[i + 1][0] * c[i][1];
  return a > 0;
}

/* Punkt der Kette, der einem Ort am nächsten ist → Index */
export function nearestIndex(chain, lon, lat) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < chain.coords.length; i++) {
    const d = H(chain.coords[i], [lon, lat]);
    if (d < bd) { bd = d; best = i; }
  }
  return { index: best, dist: bd };
}

/* Index in Abstand m vom Index i (dir +1/−1) */
export function indexAtDistance(chain, i, m, dir) {
  const target = chain.cum[i] + dir * m;
  if (dir > 0) { for (let k = i; k < chain.cum.length; k++) if (chain.cum[k] >= target) return k; return chain.cum.length - 1; }
  for (let k = i; k >= 0; k--) if (chain.cum[k] <= target) return k; return 0;
}

/* Zwischenpunkte entlang der Kette von i nach j (ohne i, mit j) */
export function viasBetween(chain, i, j) {
  const len = Math.abs(chain.cum[j] - chain.cum[i]);
  // dichter als früher: weniger Raum für eigene Wege des Routers (Straßenstücke!)
  const step = Math.max(500, Math.min(1500, len / 40), len / 110);
  const out = [];
  const dir = j >= i ? 1 : -1;
  let next = chain.cum[i] + dir * step;
  for (let k = i; dir > 0 ? k <= j : k >= j; k += dir) {
    if ((dir > 0 && chain.cum[k] >= next) || (dir < 0 && chain.cum[k] <= next)) {
      if (Math.abs(chain.cum[j] - chain.cum[k]) > step * 0.4) out.push(chain.coords[k]);
      next += dir * step;
    }
  }
  out.push(chain.coords[j]);
  return out;
}

/* Merkmale eines Punkts der Ebene „pois“ direkt aus der Kachel in Zoom 14,
 * unabhängig vom Zoom der Karte (dort fehlen die Punkte beim Herauszoomen).
 * Gleiche Art, gleicher Name, höchstens maxM Meter entfernt. → props oder null */
export async function readPoiAt(lon, lat, cat, name, maxM = 40) {
  const z = 14;
  const fx = lon2x(lon, z), fy = lat2y(lat, z);
  const pad = 0.15;                                    // Punkt nahe am Kachelrand: Nachbarkachel mitlesen
  const tiles = new Set();
  for (const dx of [-pad, 0, pad]) for (const dy of [-pad, 0, pad]) tiles.add(`${Math.floor(fx + dx)}|${Math.floor(fy + dy)}`);
  let best = null, bd = maxM;
  for (const k of tiles) {
    const [tx, ty] = k.split("|").map(Number);
    let data = null;
    try { data = await readVectorTile("trails", z, tx, ty); } catch {}
    if (!data) continue;
    for (const p of decodePois(data)) {
      if (p.props.cat !== cat) continue;
      if (name && p.props.name && p.props.name !== name) continue;
      const d = H([lon, lat], [x2lon(tx + p.x / p.extent, z), y2lat(ty + p.y / p.extent, z)]);
      if (d < bd) { bd = d; best = p.props; }
    }
  }
  return best;
}
