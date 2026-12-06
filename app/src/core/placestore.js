/* Gespeicherte Orte mit eigenen Kategorien (im Gerät, localStorage). */
import { isSafeId, safeId, safeText, safeEmoji } from "./safe.js";
import { toast } from "./ui.js";

const KEY = "ae.places";
const DEFAULT_CATS = [{ id: "fav", name: "Favoriten", emoji: "⭐" }];
const listeners = new Set();

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "null");
    if (v && Array.isArray(v.items) && Array.isArray(v.cats)) {
      // bereinigen (auch ältere oder aus Sicherungen übernommene Stände)
      const cats = v.cats.filter(c => c && isSafeId(c.id)).map(c => ({ ...c, name: safeText(c.name, 60) || "Kategorie", emoji: safeEmoji(c.emoji) }));
      const items = v.items.filter(p => p && isSafeId(p.id) && isFinite(p.lat) && isFinite(p.lon))
        .map(p => ({ ...p, name: safeText(p.name, 120), note: safeText(p.note, 1000), ctx: safeText(p.ctx, 120), kind: safeText(p.kind, 40) }));
      if (cats.length) return { ...v, cats, items };
    }
  } catch {}
  return { cats: DEFAULT_CATS.map(c => ({ ...c })), items: [] };
}
let data = load();
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch { toast("Speichern fehlgeschlagen: Der App-Speicher ist voll. Nicht mehr benötigte Routen, Orte oder Aufnahmen entfernen.", "error"); }
  listeners.forEach(fn => { try { fn(); } catch {} });
}
export function onPlacesChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

const newId = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export function listCats() { return data.cats.slice(); }
export function getCat(id) { return data.cats.find(c => c.id === id) || data.cats[0]; }
export function listPlaces(cat = null) {
  return data.items.filter(p => !cat || p.cat === cat).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}
export function getPlace(id) { return data.items.find(p => p.id === id) || null; }
/* schon gespeichert? (gleiche Stelle auf ~10 m) */
export function findPlaceAt(lat, lon) {
  return data.items.find(p => Math.abs(p.lat - lat) < 0.0001 && Math.abs(p.lon - lon) < 0.00015) || null;
}

export function addPlace({ name, lat, lon, kind = "", ctx = "", note = "", cat }) {
  const p = {
    id: newId("p"), name: String(name || "Ort").slice(0, 120), lat: +lat, lon: +lon,
    kind, ctx: String(ctx || "").slice(0, 120), note: String(note || "").slice(0, 1000),
    cat: data.cats.some(c => c.id === cat) ? cat : data.cats[0].id, savedAt: Date.now(),
  };
  data.items.push(p);
  save();
  return p;
}
export function updatePlace(id, patch) {
  const p = getPlace(id);
  if (!p) return;
  Object.assign(p, patch);
  save();
}
export function removePlace(id) {
  data.items = data.items.filter(p => p.id !== id);
  save();
}

export function addCat(name, emoji = "📍") {
  const c = { id: newId("c"), name: String(name || "Kategorie").slice(0, 60), emoji: emoji || "📍" };
  data.cats.push(c);
  save();
  return c;
}
export function updateCat(id, patch) {
  const c = data.cats.find(x => x.id === id);
  if (!c) return;
  Object.assign(c, patch);
  save();
}
/* Kategorie löschen: ihre Orte kommen in die erste Kategorie */
export function removeCat(id) {
  if (data.cats.length <= 1) return;
  data.cats = data.cats.filter(c => c.id !== id);
  for (const p of data.items) if (p.cat === id) p.cat = data.cats[0].id;
  save();
}

/* GPX mit Wegpunkten (zum Teilen einer Kategorie) */
export function placesGpx(items, title) {
  const esc = s => String(s || "").replace(/[<>&"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Andromeda-Explorer" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${esc(title)}</name></metadata>
${items.map(p => `  <wpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><name>${esc(p.name)}</name>${p.note ? `<desc>${esc(p.note)}</desc>` : ""}</wpt>`).join("\n")}
</gpx>
`;
}

/* Sicherung */
export function exportPlaces() { return JSON.parse(JSON.stringify(data)); }
/* Orte übernehmen; gleiche Stelle mit gleichem Namen gilt als vorhanden.
 * Kategorien: gleiche ID oder gleicher Name wird zusammengeführt. → { added, skipped } */
export function importPlaces(src) {
  const catMap = new Map();
  for (const c of (src && src.cats) || []) {
    if (!c || !c.id) continue;
    const name = safeText(c.name, 60) || "Kategorie";
    const same = data.cats.find(x => x.id === c.id) || data.cats.find(x => x.name === name);
    if (same) catMap.set(c.id, same.id);
    else { const n = { id: safeId(c.id, "c"), name, emoji: safeEmoji(c.emoji) }; data.cats.push(n); catMap.set(c.id, n.id); }
  }
  let added = 0, skipped = 0;
  for (const p of (src && src.items) || []) {
    if (!p || !isFinite(p.lat) || !isFinite(p.lon)) continue;
    const dup = data.items.find(x => x.id === p.id) ||
      data.items.find(x => Math.abs(x.lat - p.lat) < 0.0001 && Math.abs(x.lon - p.lon) < 0.00015 && x.name === p.name);
    if (dup) { skipped++; continue; }
    data.items.push({ ...p, id: safeId(p.id, "p"), name: safeText(p.name, 120), note: safeText(p.note, 1000), ctx: safeText(p.ctx, 120),
      kind: safeText(p.kind, 40), lat: +p.lat, lon: +p.lon, cat: catMap.get(p.cat) || data.cats[0].id });
    added++;
  }
  save();
  return { added, skipped };
}
