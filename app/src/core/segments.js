/* Eigene Kartensegmente: selbst gebaute Dateien eines 5°-Felds im selben
 * Format wie die Pakete von andromeda-explorer.com (Routing .rd5, Karte,
 * Höhendaten, Wege-Ebene, Suche, Hausnummern). Sie liegen am selben Ort wie
 * geladene Pakete; hier nur die Liste, welche Teile eigene sind.
 * Format: { "E15_N45": { kinds: { routing: bytes, map: bytes … }, added } } */
const KEY = "ae.customSegs";
const listeners = new Set();

export const SEG_KINDS = {
  routing: { label: "Routing", suffix: ".rd5" },
  map: { label: "Karte", suffix: ".map.pmtiles" },
  terrain: { label: "Höhendaten", suffix: ".terrain.pmtiles" },
  trails: { label: "Wege-Ebene", suffix: ".trails.pmtiles" },
  search: { label: "Suche", suffix: ".search.tsv.gz" },
  addr: { label: "Hausnummern", suffix: ".addr.bin" },
};

function read() {
  let o = {};
  try { o = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch {}
  for (const [n, v] of Object.entries(o)) if (v && !v.kinds) o[n] = { kinds: { routing: v.size || 0 }, added: v.added || Date.now() };   // alt: nur .rd5
  return o;
}
function write(o) { try { localStorage.setItem(KEY, JSON.stringify(o)); } catch {} listeners.forEach(fn => { try { fn(); } catch {} }); }

export function onSegmentsChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function customSegments() {
  return Object.entries(read()).map(([name, v]) => ({ name, ...v, size: Object.values(v.kinds || {}).reduce((a, b) => a + b, 0) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
export function customNames() { return Object.keys(read()); }
/* eigenes Routing-Segment (für die Prüfung „fehlt Routing?“) */
export function isCustomSegment(name) { const v = read()[name]; return !!(v && v.kinds && v.kinds.routing); }
export function isCustomKind(name, kind) { const v = read()[name]; return !!(v && v.kinds && v.kinds[kind]); }
export function markCustomSegment(name, size, kind = "routing") {
  const o = read();
  const v = o[name] || { kinds: {}, added: Date.now() };
  v.kinds[kind] = size;
  v.added = Date.now();
  o[name] = v;
  write(o);
}
export function unmarkCustomSegment(name, kind = null) {
  const o = read();
  if (!o[name]) return;
  if (kind) { delete o[name].kinds[kind]; if (!Object.keys(o[name].kinds).length) delete o[name]; }
  else delete o[name];
  write(o);
}
