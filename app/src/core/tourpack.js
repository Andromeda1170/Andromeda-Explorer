/* TourPack prüfen und bereinigen — dieselben Regeln wie am Server
 * (services/andromeda_lib.py: inspect_tourpack, services/tours-sanitizer.py):
 *
 *  1. Nur erlaubte Einträge (mimetype, manifest.json, route.json,
 *     geometry.geojson, description.md, media/images/<name>.jpg|png|webp|gif),
 *     Größen- und Anzahlgrenzen, keine Duplikate.
 *  2. JSON als UTF-8 parsen, Pflichtfelder prüfen, neu serialisieren.
 *  3. Markdown nur als UTF-8 (angezeigt wird es mit renderMarkdown aus
 *     www/scripts/tourdata.js, das alles escaped).
 *  4. Bilder dekodieren und über ein Canvas neu kodieren: Metadaten
 *     (EXIF/GPS …) und alles, was kein Bild ist, fallen weg; längste
 *     Kante höchstens 1920 px. GIFs werden zu PNG (erstes Bild).
 *
 * Gilt für .tourpack-Dateien und für Touren, die vom Tourhoster geladen
 * werden (dann ohne mimetype). */
import { readZip, ZipError } from "./zip.js";

export const TOURPACK_MIMETYPE = "application/vnd.andromedaexplorer+zip";
export const TOURPACK_FORMAT = "andromedaexplorer";
export const ACTIVITIES = ["hiking", "cycling", "running", "skiing"];
export const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
export const IMAGE_PATH_RE = /^media\/images\/[A-Za-z0-9._-]+\.(?:jpe?g|png|webp|gif)$/i;
const ROOT_FILES = ["manifest.json", "route.json", "geometry.geojson", "description.md"];

const MAX_TOURPACK_BYTES = 100 * 1024 * 1024;
const MAX_METADATA_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_ENTRIES = 500;
const MAX_UNCOMPRESSED = 150 * 1024 * 1024;
const MAX_EDGE = 1920;
const MAX_PIXELS = 50_000_000;
const QUALITY = 0.82;

export class TourPackError extends Error {}
const reject = msg => { throw new TourPackError(msg); };

/* .tourpack-Datei (ArrayBuffer/Uint8Array) → bereinigtes TourPack */
export async function readTourPack(buf) {
  const size = buf.byteLength ?? buf.length;
  if (size > MAX_TOURPACK_BYTES) reject("Die Datei ist zu groß (höchstens 100 MB).");
  let zip;
  try { zip = readZip(buf); } catch (e) { reject(e instanceof ZipError ? "Diese Datei ist kein gültiges TourPack (kein ZIP)." : String(e.message || e)); }
  const files = new Map();
  if (zip.entries.length > MAX_ENTRIES) reject("Zu viele Dateien im TourPack.");
  let total = 0;
  for (const e of zip.entries) {
    if (e.name.endsWith("/")) continue;
    if (files.has(e.name)) reject(`Doppelter Eintrag: ${e.name.slice(0, 60)}`);
    checkName(e.name);
    checkSize(e.name, e.size);
    total += e.size;
    if (total > MAX_UNCOMPRESSED) reject("Das TourPack ist entpackt zu groß.");
    files.set(e.name, e);
  }
  const mime = files.get("mimetype");
  if (!mime) reject("Diese Datei ist kein gültiges TourPack (mimetype fehlt).");
  const data = new Map();
  for (const [name, e] of files) {
    try { data.set(name, await zip.read(e)); }
    catch (err) { reject(`${name.slice(0, 60)}: ${err.message || err}`); }
  }
  if (utf8(data.get("mimetype"), "mimetype").trim() !== TOURPACK_MIMETYPE) reject("Diese Datei ist kein gültiges TourPack (mimetype stimmt nicht).");
  data.delete("mimetype");
  return sanitizeFiles(data);
}

function checkName(name) {
  if (name !== "mimetype" && !ROOT_FILES.includes(name) && !IMAGE_PATH_RE.test(name)) {
    reject(`Unerlaubter Eintrag im TourPack: ${name.slice(0, 60)}`);
  }
}
function checkSize(name, size) {
  const limit = name.startsWith("media/") ? MAX_IMAGE_BYTES : MAX_METADATA_BYTES;
  if (size > limit) reject(`${name.slice(0, 60)} ist zu groß.`);
}

function utf8(bytes, name) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { reject(`${name} ist kein UTF-8.`); }
}
function parseJson(bytes, name) {
  let obj;
  try { obj = JSON.parse(utf8(bytes, name).replace(/^﻿/, "")); }
  catch (e) { if (e instanceof TourPackError) throw e; reject(`${name} ist unlesbar.`); }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) reject(`${name} ist kein Objekt.`);
  return obj;
}

/* Linienkoordinaten säubern: nur endliche Zahlen, [lon, lat, ele?] */
function cleanGeometry(g) {
  const feats = [];
  const pt = c => Array.isArray(c) && c.length >= 2 && isFinite(c[0]) && isFinite(c[1])
    && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90
    ? (c.length >= 3 && c[2] != null && isFinite(c[2]) ? [+c[0], +c[1], +c[2]] : [+c[0], +c[1]]) : null;
  const line = cs => (Array.isArray(cs) ? cs.map(pt).filter(Boolean) : []);
  for (const f of Array.isArray(g.features) ? g.features : g.type ? [{ type: "Feature", geometry: g, properties: {} }] : []) {
    const geo = f && f.geometry;
    if (!geo) continue;
    if (geo.type === "LineString") {
      const c = line(geo.coordinates);
      if (c.length >= 2) feats.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: c } });
    } else if (geo.type === "MultiLineString" && Array.isArray(geo.coordinates)) {
      const cs = geo.coordinates.map(line).filter(c => c.length >= 2);
      if (cs.length) feats.push({ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: cs } });
    }
  }
  return { type: "FeatureCollection", features: feats };
}

/* Map(name → Uint8Array) ohne mimetype → bereinigtes TourPack:
 * { id, manifest, route, geometry, description, images: Map(path → Blob), dropped } */
export async function sanitizeFiles(data) {
  let total = 0;
  for (const [name, bytes] of data) {
    checkName(name);
    checkSize(name, bytes.length);
    total += bytes.length;
  }
  if (total > MAX_UNCOMPRESSED) reject("Das TourPack ist zu groß.");
  if (!data.has("manifest.json")) reject("Diese Datei ist kein gültiges TourPack (manifest.json fehlt).");
  if (!data.has("route.json")) reject("Diese Datei ist kein gültiges TourPack (route.json fehlt).");
  const manifest = parseJson(data.get("manifest.json"), "manifest.json");
  const route = parseJson(data.get("route.json"), "route.json");
  if (manifest.format && manifest.format !== TOURPACK_FORMAT) reject(`Unbekanntes Format „${String(manifest.format).slice(0, 40)}“.`);
  const id = manifest.id || route.id;
  if (typeof id !== "string" || !SAFE_ID_RE.test(id)) reject("Das TourPack hat keine gültige ID.");

  const geomName = "geometry.geojson";
  const geometry = data.has(geomName) ? cleanGeometry(parseJson(data.get(geomName), geomName)) : { type: "FeatureCollection", features: [] };
  if (!geometry.features.length) reject("Das TourPack enthält keine Route.");

  let description = "";
  if (data.has("description.md")) {
    description = utf8(data.get("description.md"), "description.md").replace(/^﻿/, "").replace(/\0/g, "").replace(/\r\n/g, "\n");
  } else if (typeof route.description === "string") {
    description = route.description;
  }
  if (window.AndromedaTour) window.AndromedaTour.migrateRoute(route);
  if (route.type && !ACTIVITIES.includes(route.type)) route.type = "hiking";

  const images = new Map();
  const renamed = new Map();
  let dropped = 0;
  for (const [name, bytes] of data) {
    if (!IMAGE_PATH_RE.test(name)) continue;
    try {
      const { blob, path } = await recodeImage(bytes, name);
      images.set(path, blob);
      if (path !== name) renamed.set(name, path);
    } catch {
      dropped++;   // kaputtes Bild: weglassen, der Rest der Tour bleibt
    }
  }
  if (renamed.size) {
    rewriteStrings(route, renamed);
    rewriteStrings(manifest, renamed);
  }
  return { id, manifest, route, geometry, description, images, dropped };
}

/* Alle Zeichenketten im Objekt, die ein umbenanntes Bild meinen, ersetzen */
function rewriteStrings(obj, map) {
  if (Array.isArray(obj)) { obj.forEach((v, i) => { if (typeof v === "string" && map.has(v)) obj[i] = map.get(v); else if (v && typeof v === "object") rewriteStrings(v, map); }); return; }
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (typeof v === "string" && map.has(v)) obj[k] = map.get(v);
    else if (v && typeof v === "object") rewriteStrings(v, map);
  }
}

const TYPE_BY_EXT = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

export async function recodeImage(bytes, name) {
  const ext = name.split(".").pop().toLowerCase();
  const bmp = await createImageBitmap(new Blob([bytes]), { imageOrientation: "from-image" });
  try {
    if (bmp.width * bmp.height > MAX_PIXELS) throw new Error("zu viele Pixel");
    const r = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * r)), h = Math.max(1, Math.round(bmp.height * r));
    const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
    const g = canvas.getContext("2d");
    let type = TYPE_BY_EXT[ext] || "image/png";
    let path = name;
    if (ext === "gif") { type = "image/png"; path = name.replace(/\.gif$/i, ".png"); }
    if (type === "image/jpeg") { g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); }
    g.drawImage(bmp, 0, 0, w, h);
    const blob = canvas.convertToBlob
      ? await canvas.convertToBlob({ type, quality: QUALITY })
      : await new Promise((res, rej) => canvas.toBlob(b => (b ? res(b) : rej(new Error("toBlob"))), type, QUALITY));
    // WebView ohne WebP-Encoder liefert PNG: Endung anpassen
    if (blob.type && blob.type !== type) {
      const e2 = blob.type === "image/png" ? "png" : blob.type === "image/jpeg" ? "jpg" : null;
      if (!e2) throw new Error("Format");
      path = path.replace(/\.[a-z]+$/i, "." + e2);
    }
    return { blob, path };
  } finally {
    bmp.close && bmp.close();
  }
}

/* Alle Bildpfade, die route.json erwähnt (Galerie, Wegpunkte, Vorschau) */
export function imagePaths(route) {
  const set = new Set();
  const add = p => { if (typeof p === "string" && IMAGE_PATH_RE.test(p)) set.add(p); };
  add(route.thumbnail_file);
  for (const it of route.images || []) add(it && typeof it === "object" ? it.path : it);
  for (const wp of route.waypoints || []) for (const p of (wp && wp.images) || []) add(p);
  return [...set];
}

/* Vorschaubild wie am Server: thumbnail_file → erstes Galeriebild → erstes Wegpunktbild */
export function thumbnailPath(route, have) {
  const ok = p => typeof p === "string" && IMAGE_PATH_RE.test(p) && (!have || have(p));
  if (ok(route.thumbnail_file)) return route.thumbnail_file;
  for (const it of route.images || []) { const p = it && typeof it === "object" ? it.path : it; if (ok(p)) return p; }
  for (const wp of route.waypoints || []) for (const p of (wp && wp.images) || []) if (ok(p)) return p;
  return null;
}
