/* Gespeicherte Planungen („Meine Routen“), lokal im Gerät */
import { isSafeId, safeId, safeText } from "./safe.js";
import { sanitizeNogos } from "./nogo.js";
import { toast } from "./ui.js";

const KEY = "ae.routes";
const listeners = new Set();

function load() {
  try { const v = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(v) ? v.filter(r => r && isSafeId(r.id)) : []; } catch { return []; }
}
function save(list) {
  // Speicher voll: melden und abbrechen, damit nichts als gespeichert gilt
  try { localStorage.setItem(KEY, JSON.stringify(list)); }
  catch (e) { toast("Speichern fehlgeschlagen: Der App-Speicher ist voll. Nicht mehr benötigte Routen, Orte oder Aufnahmen entfernen.", "error"); throw e; }
  listeners.forEach(fn => { try { fn(); } catch {} });
}

export function listRoutes() {
  return load().sort((a, b) => (b.updated || 0) - (a.updated || 0));
}
export function getRoute(id) { return load().find(r => r.id === id) || null; }

/* r: { id?, name, activity, options, fitness, points: [{ll, sl}], stats, line, nogos }
 * line: berechnete Linie (vereinfacht, kodiert, core/routecompare.js) als
 * Vergleich beim nächsten Öffnen */
export function saveRoute(r) {
  const list = load();
  const now = Date.now();
  const id = r.id || `r${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const entry = { ...r, id, created: r.created || now, updated: now };
  const i = list.findIndex(x => x.id === id);
  if (i >= 0) list[i] = entry; else list.push(entry);
  save(list);
  return entry;
}
export function renameRoute(id, name) {
  const list = load();
  const r = list.find(x => x.id === id);
  if (r) { r.name = name; r.updated = Date.now(); save(list); }
}
/* Vergleichslinie (und Kennzahlen) einer gespeicherten Route erneuern,
 * ohne „zuletzt geändert“ zu verändern: nur die Referenz für den Vergleich */
export function updateRouteLine(id, line, stats = null) {
  const list = load();
  const r = list.find(x => x.id === id);
  if (!r) return;
  r.line = line;
  if (stats) r.stats = stats;
  save(list);
}
export function deleteRoute(id) { save(load().filter(r => r.id !== id)); }
export function onRoutesChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/* Sicherung: mehrere Routen auf einmal übernehmen (vorhandene IDs bleiben) */
export function addRoutes(entries) {
  const list = load();
  const ids = new Set(list.map(r => r.id));
  for (const e of entries) {
    if (!e || !Array.isArray(e.points) || ids.has(e.id)) continue;
    const id = safeId(e.id, "r");
    const entry = { ...e, id, name: safeText(e.name, 80), activity: /^[A-Za-z0-9_]{1,40}$/.test(e.activity || "") ? e.activity : "hiking" };
    delete entry.nogos;
    const ng = sanitizeNogos(e.nogos);
    if (ng.length) entry.nogos = ng;
    list.push(entry);
    ids.add(id);
  }
  save(list);
}
