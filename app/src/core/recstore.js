/* Gespeicherte Aufnahmen: Index im WebView-Speicher (ae.recs), die Punkte
 * je Aufnahme als Datei im App-Ordner (recordings/<id>.json).
 *
 * Punkt: [Zeit ms, Länge, Breite, GPS-Höhe|null, Genauigkeit m, Höhe aus
 * den Höhendaten|null]; Abschnitte (segs) entstehen durch Pausen. */
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { isSafeId, safeText } from "./safe.js";
import { toast } from "./ui.js";

const KEY = "ae.recs";
const DIR = "recordings";
const listeners = new Set();

function read() {
  try { const v = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
function write(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { toast("Speichern fehlgeschlagen: Der App-Speicher ist voll. Nicht mehr benötigte Routen, Orte oder Aufnahmen entfernen.", "error"); }
  listeners.forEach(fn => { try { fn(); } catch {} });
}

export function onRecsChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function listRecs() { return read().sort((a, b) => (b.start || 0) - (a.start || 0)); }
export function getRec(id) { return read().find(r => r.id === id) || null; }

export async function saveRec(entry, segs) {
  await Filesystem.writeFile({
    path: `${DIR}/${entry.id}.json`, directory: Directory.Data, encoding: Encoding.UTF8, recursive: true,
    data: JSON.stringify({ v: 1, segs }),
  });
  write(read().filter(r => r.id !== entry.id).concat([entry]));
}

export async function loadSegs(id) {
  const r = await Filesystem.readFile({ path: `${DIR}/${id}.json`, directory: Directory.Data, encoding: Encoding.UTF8 });
  const d = JSON.parse(typeof r.data === "string" ? r.data : "{}");
  return Array.isArray(d.segs) ? d.segs : [];
}

export function updateRec(id, patch) {
  write(read().map(r => (r.id === id ? { ...r, ...patch } : r)));
}

export async function deleteRec(id) {
  try { await Filesystem.deleteFile({ path: `${DIR}/${id}.json`, directory: Directory.Data }); } catch {}
  write(read().filter(r => r.id !== id));
}

/* Sicherung: Einträge übernehmen, deren Punkte-Datei schon geschrieben ist */
export async function writeSegsRaw(id, text) {
  await Filesystem.writeFile({ path: `${DIR}/${id}.json`, directory: Directory.Data, encoding: Encoding.UTF8, recursive: true, data: text });
}
export async function readSegsRaw(id) {
  const r = await Filesystem.readFile({ path: `${DIR}/${id}.json`, directory: Directory.Data, encoding: Encoding.UTF8 });
  return typeof r.data === "string" ? r.data : await r.data.text();
}
export function addRecEntries(entries) {
  const list = read();
  const ids = new Set(list.map(r => r.id));
  for (const e of entries) if (e && isSafeId(e.id) && !ids.has(e.id)) { list.push({ ...e, name: safeText(e.name, 120) }); ids.add(e.id); }
  write(list);
}
