/* ============================================================
 * TourPack-Entwurf für den Editor (screens/tpeditor.js)
 *
 * Ein Entwurf hält alles, was ein TourPack ausmacht – wie der Editor der
 * Website (www/tourpack-editor.html) – und wird laufend im App-Speicher
 * gesichert (<Data>/tpdraft/draft.json, neue Fotos daneben), damit nichts
 * verloren geht, wenn man zwischendurch im Planer nachplant oder Android
 * die App beendet.
 *
 * Fotos: path → Quelle; „draft“ = im Entwurfsordner, „tour:<id>“ = in einer
 * gespeicherten Tour (beim Bearbeiten), Blobs von neuen Fotos zusätzlich im
 * Speicher.
 * ============================================================ */
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { writeZip } from "./zip.js";
import { TOURPACK_MIMETYPE, TOURPACK_FORMAT, recodeImage, IMAGE_PATH_RE } from "./tourpack.js";
import { imageUrl as tourImageUrl, base64ToBytes } from "./tourstore.js";

const DIR = Directory.Data;
const DRAFT_DIR = "tpdraft";
const FORMAT_VERSION = "1.0";
export const TP_ACT = {
  hiking: { label: "Wandern", icon: "🥾" },
  cycling: { label: "Radfahren", icon: "🚲" },
  running: { label: "Laufen", icon: "🏃" },
};
export const LOC_FIELDS = ["place", "municipality", "county", "region", "country", "country_code"];

const T = () => window.AndromedaTour;
const Turns = () => window.AndromedaTurns;
const uid = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join(""));
const emptyLoc = () => ({ start: {}, center: {}, end: {} });

export function newDraft() {
  return {
    v: 1, id: uid(), created: new Date().toISOString(), tourId: null, source: null,
    title: "", activity: "hiking", roadbike: false, months: [], duration_h: 0, duration_min: 0,
    ratings: { overall: 0, technique: 0, condition: 0 }, diff_text: "", tags: [],
    description: "", location: emptyLoc(),
    coords: [], hints: [], tagSegments: [], planned: false, origin: "",
    waypoints: [], images: [], thumbnail: null, imgSrc: {},
  };
}

/* ---------- Herkunft ---------- */
const durOf = s => ({ duration_h: Math.floor(s / 3600), duration_min: Math.round((s % 3600) / 60 / 5) * 5 % 60 });

/* aus dem Planer: { coords, hints, tagSegments, time } */
export function draftFromPlan(route, { activity = "hiking", roadbike = false, title = "" } = {}) {
  const d = newDraft();
  d.title = title;
  d.activity = activity;
  d.roadbike = roadbike;
  d.origin = "plan";
  setRoute(d, route, true);
  return d;
}

/* aus einer Aufnahme */
export function draftFromRec(entry, coords, activity) {
  const d = newDraft();
  d.title = entry.name || "";
  d.activity = activity;
  d.description = entry.note || "";
  d.origin = "rec";
  d.coords = coords.map(c => c.slice(0, 3));
  if (entry.stats && entry.stats.moving) Object.assign(d, durOf(entry.stats.moving));
  return d;
}

/* aus einer GPX-Datei (www/scripts/gpx.js: parse) */
export function draftFromGpx(parsed, fileName) {
  const d = newDraft();
  d.title = parsed.trackName || String(fileName || "").replace(/\.gpx$/i, "");
  d.origin = "gpx";
  d.coords = parsed.coords.map(c => c.slice(0, 3));
  d.tagSegments = parsed.tagSegments || [];
  d.hints = parsed.turnInstructions || [];
  d.planned = d.hints.length > 0;
  d.waypoints = (parsed.waypoints || []).filter(w => isFinite(w.lat) && isFinite(w.lon))
    .map(w => ({ id: uid(), name: w.name || "Wegpunkt", lat: +w.lat, lon: +w.lon, ele: w.ele ?? null, note: w.note || w.desc || "", images: [] }));
  return d;
}

/* gespeicherte Tour bearbeiten (tourstore.loadTour) */
export function draftFromTour(t) {
  const { route, manifest, geometry, description } = t;
  const d = newDraft();
  d.id = t.id;
  d.tourId = t.id;
  d.source = t.entry ? t.entry.source || null : null;
  d.created = manifest.created || d.created;
  d.title = route.title || manifest.title || "";
  d.activity = TP_ACT[route.type] ? route.type : "hiking";
  d.roadbike = route.roadbike === true;
  d.months = T() && T().cleanMonths ? T().cleanMonths(route.months) : [];
  const st = route.stats || {};
  d.duration_h = parseInt(st.duration_h, 10) || 0;
  d.duration_min = parseInt(st.duration_min, 10) || 0;
  const r = (route.difficulty || {}).ratings || {};
  d.ratings = { overall: r.overall || 0, technique: r.technique || 0, condition: r.condition || 0 };
  d.diff_text = (route.difficulty || {}).text || "";
  d.tags = Array.isArray(route.tags) ? route.tags.map(String) : [];
  d.description = description || "";
  const L = route.location || {};
  d.location = L.start || L.center || L.end ? { start: { ...L.start }, center: { ...L.center }, end: { ...L.end } }
    : { start: { ...L }, center: { ...L }, end: { ...L } };
  d.coords = T().extractLineCoords(geometry);
  d.tagSegments = route.tag_segments || [];
  d.hints = Turns() ? Turns().alignToCoords(Turns().fromTourpack(route.turn_instructions), d.coords) : [];
  d.planned = d.hints.length > 0;
  d.origin = "tour";
  d.waypoints = (route.waypoints || []).filter(w => isFinite(w.lat) && isFinite(w.lon)).map(w => ({
    id: w.id || uid(), name: w.name || "Wegpunkt", lat: +w.lat, lon: +w.lon, ele: w.ele ?? null,
    note: w.note || "", images: (w.images || []).filter(p => IMAGE_PATH_RE.test(p)),
  }));
  d.images = (route.images || []).map(it => (typeof it === "string" ? { path: it, caption: "" } : { path: it.path, caption: it.caption || "" }))
    .filter(g => g.path && IMAGE_PATH_RE.test(g.path));
  d.thumbnail = route.thumbnail_file || null;
  const have = new Set(t.entry ? t.entry.images || [] : []);
  for (const p of [...d.images.map(g => g.path), ...d.waypoints.flatMap(w => w.images)]) if (have.has(p)) d.imgSrc[p] = "tour:" + t.id;
  // Verweise auf fehlende Bilder gleich entfernen
  d.images = d.images.filter(g => d.imgSrc[g.path]);
  d.waypoints.forEach(w => { w.images = w.images.filter(p => d.imgSrc[p]); });
  if (d.thumbnail && !d.imgSrc[d.thumbnail]) d.thumbnail = null;
  return d;
}

/* Route ersetzen (Planer, Aufnahme, GPX); planned = mit Abbiegehinweisen */
export function setRoute(d, route, planned) {
  d.coords = (route.coords || []).map(c => c.slice(0, 3));
  d.hints = planned ? route.hints || [] : [];
  d.tagSegments = planned ? route.tagSegments || [] : [];
  d.planned = !!planned && d.hints.length > 0;
  if (route.time) Object.assign(d, durOf(route.time));
}

/* ---------- Kennzahlen ---------- */
export function stats(d) {
  return d.coords.length > 1 ? T().computeStats(d.coords) : { distance_m: 0, ascent_m: 0, descent_m: 0 };
}

export function centerCoord(coords) {
  if (!coords.length) return null;
  let w = 180, s = 90, e = -180, n = -90;
  for (const c of coords) { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); }
  return [+((w + e) / 2).toFixed(6), +((s + n) / 2).toFixed(6)];
}

/* drei Punkte für Region/Ort: Start, Mitte (der Strecke nach), Ende */
export function locationPoints(d) {
  const c = d.coords;
  if (c.length >= 2) {
    let tot = 0;
    const cum = [0];
    for (let i = 1; i < c.length; i++) { tot += Math.hypot((c[i][0] - c[i - 1][0]) * Math.cos(c[i][1] * Math.PI / 180), c[i][1] - c[i - 1][1]); cum.push(tot); }
    let mid = 0;
    while (mid < c.length - 1 && cum[mid] < tot / 2) mid++;
    return { start: c[0], center: c[mid], end: c[c.length - 1] };
  }
  const w = d.waypoints;
  if (w.length) return { start: [w[0].lon, w[0].lat], center: [w[w.length >> 1].lon, w[w.length >> 1].lat], end: [w[w.length - 1].lon, w[w.length - 1].lat] };
  return null;
}

export function hasRegion(d) {
  const L = d.location || {};
  return ["start", "center", "end"].some(k => L[k] && (L[k].region || L[k].county));
}

/* Wegpunkte entlang der Route ordnen (Position der nächsten Stelle) */
export function sortWaypoints(d) {
  const c = d.coords;
  if (c.length < 2) return;
  const at = w => {
    let best = Infinity, bi = 0;
    const k = Math.cos(w.lat * Math.PI / 180);
    for (let i = 0; i < c.length; i++) {
      const dx = (c[i][0] - w.lon) * k, dy = c[i][1] - w.lat, dd = dx * dx + dy * dy;
      if (dd < best) { best = dd; bi = i; }
    }
    return bi;
  };
  d.waypoints = d.waypoints.map(w => [at(w), w]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
}

/* ---------- Fotos ---------- */
const blobs = new Map();         // path → Blob (neue Fotos dieses Entwurfs)
const urls = new Map();          // path → Objekt-URL

/* Foto (File) aufnehmen: neu kodieren (ohne EXIF, max. 1920 px) → path */
export async function addImage(d, file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const want = `media/images/${uid().slice(0, 16)}.jpg`;
  const { blob, path } = await recodeImage(bytes, want);
  blobs.set(path, blob);
  d.imgSrc[path] = "draft";
  await Filesystem.writeFile({ path: `${DRAFT_DIR}/${path}`, data: await blobToBase64(blob), directory: DIR, recursive: true });
  return path;
}

export async function imageUrl(d, path) {
  if (urls.has(path)) return urls.get(path);
  const src = d.imgSrc[path];
  let url = null;
  if (src && src.startsWith("tour:")) url = await tourImageUrl(src.slice(5), path);
  else if (src === "draft") {
    const b = await imageBlob(d, path).catch(() => null);
    url = b ? URL.createObjectURL(b) : null;
  }
  if (url) urls.set(path, url);
  return url;
}

async function imageBlob(d, path) {
  if (blobs.has(path)) return blobs.get(path);
  const src = d.imgSrc[path];
  const file = src === "draft" ? `${DRAFT_DIR}/${path}` : src && src.startsWith("tour:") ? `tours/${src.slice(5)}/${path}` : null;
  if (!file) throw new Error("Bild fehlt");
  const r = await Filesystem.readFile({ path: file, directory: DIR });
  const bytes = typeof r.data === "string" ? base64ToBytes(r.data) : new Uint8Array(await r.data.arrayBuffer());
  const ext = path.split(".").pop().toLowerCase();
  const b = new Blob([bytes], { type: ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg" });
  if (src === "draft") blobs.set(path, b);
  return b;
}

/* Foto wird nirgends mehr verwendet → vergessen */
export function dropUnusedImages(d) {
  const used = new Set([...d.images.map(g => g.path), ...d.waypoints.flatMap(w => w.images)]);
  for (const p of Object.keys(d.imgSrc)) {
    if (used.has(p)) continue;
    if (d.imgSrc[p] === "draft") Filesystem.deleteFile({ path: `${DRAFT_DIR}/${p}`, directory: DIR }).catch(() => {});
    delete d.imgSrc[p];
    blobs.delete(p);
    if (urls.has(p)) { try { URL.revokeObjectURL(urls.get(p)); } catch {} urls.delete(p); }
  }
  if (d.thumbnail && !used.has(d.thumbnail)) d.thumbnail = null;
}

function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1] || "");
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}

/* ---------- Entwurf sichern ---------- */
let saveTimer = null;
export function persistDraft(d) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    Filesystem.writeFile({ path: `${DRAFT_DIR}/draft.json`, data: JSON.stringify(d), directory: DIR, encoding: Encoding.UTF8, recursive: true })
      .catch(e => console.warn("Entwurf", e));
  }, 400);
}
export async function loadDraft() {
  try {
    const r = await Filesystem.readFile({ path: `${DRAFT_DIR}/draft.json`, directory: DIR, encoding: Encoding.UTF8 });
    const d = JSON.parse(typeof r.data === "string" ? r.data : await r.data.text());
    return d && d.v === 1 ? { ...newDraft(), ...d } : null;
  } catch { return null; }
}
export async function hasDraft() { return !!(await loadDraft()); }
export async function discardDraft() {
  clearTimeout(saveTimer);
  blobs.clear();
  for (const u of urls.values()) { try { URL.revokeObjectURL(u); } catch {} }
  urls.clear();
  try { await Filesystem.rmdir({ path: DRAFT_DIR, directory: DIR, recursive: true }); } catch {}
}
/* nach dem Öffnen eines anderen Entwurfs: zwischengespeicherte URLs verwerfen */
export function resetCaches() {
  blobs.clear();
  for (const u of urls.values()) { try { URL.revokeObjectURL(u); } catch {} }
  urls.clear();
}

/* ---------- TourPack bauen (wie buildTourpackBlob der Website) ---------- */
export async function buildPack(d) {
  if (d.coords.length < 2) throw new Error("Die Tour hat noch keine Route.");
  const title = d.title.trim() || "Unbenannte Tour";
  const pick = l => { const o = {}; for (const k of LOC_FIELDS) if (l && l[k]) o[k] = String(l[k]); return o; };
  const loc = {};
  for (const k of ["start", "center", "end"]) { const o = pick(d.location[k]); if (Object.keys(o).length) loc[k] = o; }
  const st = stats(d);
  const used = new Set([...d.images.map(g => g.path), ...d.waypoints.flatMap(w => w.images)]);
  const images = new Map();
  for (const p of used) {
    try { images.set(p, await imageBlob(d, p)); } catch { /* fehlt: Verweis fällt unten weg */ }
  }
  const ok = p => images.has(p);
  const manifest = {
    format: TOURPACK_FORMAT, version: FORMAT_VERSION, kind: "route", id: d.id, title,
    created: d.created, modified: new Date().toISOString(),
    generator: { name: "Andromeda-Explorer App", version: "1" },
  };
  const ratings = {};
  for (const [k, v] of Object.entries(d.ratings)) if (v > 0) ratings[k] = v;
  const route = {
    id: d.id, type: d.activity, title,
    geometry_file: "geometry.geojson",
    description: { format: "markdown", file: "description.md" },
    stats: { ...st, duration_h: +d.duration_h || 0, duration_min: +d.duration_min || 0 },
    difficulty: { text: d.diff_text || "", ratings },
    center_coord: centerCoord(d.coords),
    thumbnail_file: d.thumbnail && ok(d.thumbnail) ? d.thumbnail : null,
    location: Object.keys(loc).length ? loc : undefined,
    roadbike: d.activity === "cycling" ? !!d.roadbike : false,
    months: d.months && d.months.length ? T().cleanMonths(d.months) : undefined,
    waypoints: d.waypoints.map(w => ({ id: w.id, name: w.name || "Wegpunkt", lat: +w.lat, lon: +w.lon, ele: w.ele ?? null, note: w.note || "", images: w.images.filter(ok) })),
    images: d.images.filter(g => ok(g.path)).map(g => ({ path: g.path, caption: g.caption || "" })),
    tags: d.tags || [],
    tag_segments: d.tagSegments && d.tagSegments.length ? d.tagSegments : undefined,
    turn_instructions: Turns() && d.hints.length ? Turns().toTourpack(d.hints, "brouter") : undefined,
  };
  const features = [{ type: "Feature", properties: { role: "main" }, geometry: { type: "LineString", coordinates: d.coords } }];
  for (const w of d.waypoints) {
    features.push({ type: "Feature", properties: { role: "waypoint", waypoint_id: w.id, name: w.name || "" },
      geometry: { type: "Point", coordinates: w.ele != null ? [+w.lon, +w.lat, +w.ele] : [+w.lon, +w.lat] } });
  }
  const geometry = { type: "FeatureCollection", features };
  return { id: d.id, manifest, route: JSON.parse(JSON.stringify(route)), geometry, description: d.description || "", images, dropped: 0 };
}

/* TourPack → .tourpack-Bytes */
export async function packBytes(pack) {
  const files = [
    { name: "mimetype", data: TOURPACK_MIMETYPE },
    { name: "manifest.json", data: JSON.stringify(pack.manifest, null, 2) },
    { name: "route.json", data: JSON.stringify(pack.route, null, 2) },
    { name: "geometry.geojson", data: JSON.stringify(pack.geometry) },
    { name: "description.md", data: pack.description || "" },
  ];
  for (const [p, b] of pack.images) files.push({ name: p, data: new Uint8Array(await b.arrayBuffer()) });
  return writeZip(files);
}

/* Fingerabdruck für „ungespeicherte Änderungen“ */
export function fingerprint(d) {
  const { imgSrc, _saved, replacing, ...rest } = d;
  return JSON.stringify(rest);
}
/* ungespeicherte Änderungen? (_saved = Fingerabdruck beim letzten Speichern) */
export function isDirty(d) { return !!d && d._saved !== fingerprint(d); }

export const isNative = () => Capacitor.isNativePlatform();
