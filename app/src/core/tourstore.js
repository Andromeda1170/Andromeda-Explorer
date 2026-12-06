/* Meine Touren: geprüfte TourPacks im App-Speicher.
 *
 *   <Data>/tours/<id>/manifest.json, route.json, geometry.geojson,
 *                     description.md, media/images/…
 *
 * Dazu ein kleiner Index in localStorage („ae.tours“) für die Liste,
 * damit nicht jede Tour beim Öffnen der Liste gelesen werden muss. */
import { toast } from "./ui.js";
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { writeZip } from "./zip.js";
import { TOURPACK_MIMETYPE, thumbnailPath } from "./tourpack.js";

const KEY = "ae.tours";
const DIR = Directory.Data;
const listeners = new Set();
export function onToursChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const emit = () => listeners.forEach(fn => { try { fn(); } catch {} });

function readIndex() {
  try { const v = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
function writeIndex(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); }
  catch (e) { toast("Speichern fehlgeschlagen: Der App-Speicher ist voll. Nicht mehr benötigte Routen, Orte oder Aufnahmen entfernen.", "error"); throw e; }
  emit();
}

export function listTours() {
  return readIndex().sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}
/* eigene Tour = im TourPack-Editor erstellt oder bearbeitet */
export const isOwnTour = t => !!(t && t.source && (t.source.editor || t.source.edited));
export function getTourEntry(id) { return readIndex().find(t => t.id === id) || null; }
export function hasTour(id) { return !!getTourEntry(id); }
/* Gespeicherte Tour zu einer Tour des Tourhosters (gleiche Herkunft) */
export function findBySource(host, remoteId) {
  return readIndex().find(t => t.source && t.source.host === host && t.source.id === remoteId) || null;
}

/* ---------- Hilfen ---------- */
function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1] || "");
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}
export function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const dirOf = id => `tours/${id}`;

async function writeText(path, text) {
  await Filesystem.writeFile({ path, data: text, directory: DIR, encoding: Encoding.UTF8, recursive: true });
}
async function readText(path) {
  const r = await Filesystem.readFile({ path, directory: DIR, encoding: Encoding.UTF8 });
  return typeof r.data === "string" ? r.data : await r.data.text();
}
async function rmdir(path) {
  try { await Filesystem.rmdir({ path, directory: DIR, recursive: true }); } catch {}
}

/* Kennzahlen für Liste und Suche aus route.json/geometry.geojson */
function summarize(pack) {
  const { route, manifest, geometry } = pack;
  const T = window.AndromedaTour;
  const coords = T ? T.extractLineCoords(geometry) : [];
  let w = 180, s = 90, e = -180, n = -90;
  for (const c of coords) { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); }
  let stats = route.stats || {};
  if (stats.distance_m == null && T && coords.length) stats = { ...stats, ...T.computeStats(coords) };
  return {
    title: String(manifest.title || route.title || "Tour").slice(0, 200),
    activity: route.type || "hiking",
    stats: {
      distance_m: stats.distance_m ?? null, ascent_m: stats.ascent_m ?? null, descent_m: stats.descent_m ?? null,
      duration_h: stats.duration_h || 0, duration_min: stats.duration_min || 0,
    },
    difficulty: ((route.difficulty || {}).ratings || {}).overall || 0,
    place: T ? T.fmtPlaceSequence(route.location || {}, T.isRoundtripGeometry(geometry)) : "",
    region: T ? T.fmtRegionList(route.location || {}) : "",
    roundtrip: T ? T.isRoundtripGeometry(geometry) : false,
    start: coords.length ? [coords[0][0], coords[0][1]] : null,
    bbox: coords.length ? [w, s, e, n] : null,
    wpCount: (route.waypoints || []).length,
    imgCount: pack.images.size,
  };
}

/* Bereinigtes TourPack (tourpack.js) speichern; vorhandene Tour mit
 * derselben ID wird ersetzt. source: { host, id, version } bei Touren vom
 * Tourhoster, sonst { file: Dateiname }. */
export async function saveTour(pack, source = {}) {
  const id = pack.id;
  const dir = dirOf(id);
  const tmp = `tours/.tmp-${id}-${Date.now()}`;
  try {
    await writeText(`${tmp}/manifest.json`, JSON.stringify(pack.manifest, null, 2));
    await writeText(`${tmp}/route.json`, JSON.stringify(pack.route, null, 2));
    await writeText(`${tmp}/geometry.geojson`, JSON.stringify(pack.geometry));
    await writeText(`${tmp}/description.md`, pack.description || "");
    for (const [path, blob] of pack.images) {
      await Filesystem.writeFile({ path: `${tmp}/${path}`, data: await blobToBase64(blob), directory: DIR, recursive: true });
    }
    await rmdir(dir);
    await Filesystem.rename({ from: tmp, to: dir, directory: DIR, toDirectory: DIR });
  } catch (e) {
    await rmdir(tmp);
    throw e;
  }
  const entry = {
    id, ...summarize(pack),
    thumb: thumbnailPath(pack.route, p => pack.images.has(p)),
    images: [...pack.images.keys()],
    source, savedAt: Date.now(),
  };
  writeIndex(readIndex().filter(t => t.id !== id).concat(entry));
  return entry;
}

export async function deleteTour(id) {
  await rmdir(dirOf(id));
  writeIndex(readIndex().filter(t => t.id !== id));
}

export function renameTour(id, title) {
  const list = readIndex();
  const t = list.find(x => x.id === id);
  if (!t) return;
  t.title = title;
  writeIndex(list);
  // auch in manifest.json, damit Teilen den neuen Namen mitnimmt
  readText(`${dirOf(id)}/manifest.json`).then(txt => {
    const m = JSON.parse(txt); m.title = title;
    return writeText(`${dirOf(id)}/manifest.json`, JSON.stringify(m, null, 2));
  }).catch(() => {});
}

/* Bild-URL für <img>: in der App direkt aus dem Speicher (kein base64),
 * im Browser (Entwicklung) über einen Blob */
const urlCache = new Map();
export async function imageUrl(id, path) {
  const key = id + "/" + path;
  if (urlCache.has(key)) return urlCache.get(key);
  let url = null;
  try {
    if (Capacitor.isNativePlatform()) {
      const { uri } = await Filesystem.getUri({ path: `${dirOf(id)}/${path}`, directory: DIR });
      url = Capacitor.convertFileSrc(uri);
    } else {
      const r = await Filesystem.readFile({ path: `${dirOf(id)}/${path}`, directory: DIR });
      const ext = path.split(".").pop().toLowerCase();
      const type = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
      url = URL.createObjectURL(new Blob([typeof r.data === "string" ? base64ToBytes(r.data) : r.data], { type }));
    }
  } catch { url = null; }
  urlCache.set(key, url);
  return url;
}

/* Gespeicherte Tour für den Viewer laden */
export async function loadTour(id) {
  const entry = getTourEntry(id);
  if (!entry) throw new Error("Tour nicht gefunden");
  const d = dirOf(id);
  const manifest = JSON.parse(await readText(`${d}/manifest.json`));
  const route = JSON.parse(await readText(`${d}/route.json`));
  const geometry = JSON.parse(await readText(`${d}/geometry.geojson`));
  let description = "";
  try { description = await readText(`${d}/description.md`); } catch {}
  const have = new Set(entry.images || []);
  return {
    id, manifest, route, geometry, description, entry, saved: true,
    getImageURL: p => (have.has(p) ? imageUrl(id, p) : Promise.resolve(null)),
  };
}

/* Gespeicherte Tour wieder als .tourpack-Datei (Bytes) */
export async function exportTour(id) {
  const entry = getTourEntry(id);
  if (!entry) throw new Error("Tour nicht gefunden");
  const d = dirOf(id);
  const files = [{ name: "mimetype", data: TOURPACK_MIMETYPE }];
  for (const name of ["manifest.json", "route.json", "geometry.geojson", "description.md"]) {
    try { files.push({ name, data: await readText(`${d}/${name}`) }); } catch {}
  }
  for (const p of entry.images || []) {
    try {
      const r = await Filesystem.readFile({ path: `${d}/${p}`, directory: DIR });
      files.push({ name: p, data: typeof r.data === "string" ? base64ToBytes(r.data) : new Uint8Array(await r.data.arrayBuffer()) });
    } catch {}
  }
  return writeZip(files);
}

/* ---------- Sicherung ---------- */
export const tourDir = dirOf;
/* alle Dateien einer gespeicherten Tour: [{ name (relativ), data: Uint8Array }] */
export async function tourFiles(id) {
  const entry = getTourEntry(id);
  if (!entry) return [];
  const d = dirOf(id), out = [];
  for (const name of ["manifest.json", "route.json", "geometry.geojson", "description.md", ...(entry.images || [])]) {
    try {
      const r = await Filesystem.readFile({ path: `${d}/${name}`, directory: DIR });
      out.push({ name, data: typeof r.data === "string" ? base64ToBytes(r.data) : new Uint8Array(await r.data.arrayBuffer()) });
    } catch {}
  }
  return out;
}
export async function writeTourFile(id, name, bytes) {
  await Filesystem.writeFile({ path: `${dirOf(id)}/${name}`, data: bytesToBase64(bytes), directory: DIR, recursive: true });
}
export async function removeTourDir(id) { await rmdir(dirOf(id)); }
export function addTourEntry(entry) {
  writeIndex(readIndex().filter(t => t.id !== entry.id).concat(entry));
}
export function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
