/* Tourhoster (tours-api, z. B. andromeda-explorer.com):
 *   GET /search?…                   Tour-Suche
 *   GET /tourpack/<id>/<datei>       manifest.json, route.json, geometry.geojson,
 *                                    description.md, media/images/…
 *   GET /thumbnail/<id>?v=…          Vorschaubild
 *   GET /lines?bbox=W,S,O,N&z=…      vereinfachte Linien im Kartenausschnitt
 * Anfragen über CapacitorHttp (natives HTTP, keine CORS-Grenzen). */
import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { getSettings } from "./settings.js";
import { sanitizeFiles, imagePaths, SAFE_ID_RE } from "./tourpack.js";
import { base64ToBytes } from "./tourstore.js";
import { selectedHost } from "./tourhosts.js";

/* Adresse des gewählten Tourhosters (Einstellungen → Tourhoster): dort wird
 * gesucht und hochgeladen. Standard ist der Server der Kartenquelle. */
function hostOrigin() {
  const sel = selectedHost();
  if (!sel.builtin) { try { return new URL(sel.url).origin; } catch {} }
  try { return new URL(getSettings().manifestUrl).origin; } catch { return "https://andromeda-explorer.com"; }
}
export function hostBase(host = null) {
  if (!Capacitor.isNativePlatform()) return "/dev-geo";   // Vite-Proxy beim Entwickeln
  if (host && /^[A-Za-z0-9.-]+(:\d+)?$/.test(host)) return `https://${host}`;   // Tour von einem bestimmten Tourhoster
  return hostOrigin();
}
/* Name des Tourhosters für die Herkunft gespeicherter Touren */
export function hostName() {
  try { return new URL(hostOrigin()).host; } catch { return "andromeda-explorer.com"; }
}
/* Öffentliche Adresse einer Tour (für „Auf der Website ansehen“ und Teilen) */
export function tourWebUrl(id, host = null) {
  const origin = host && /^[A-Za-z0-9.-]+(:\d+)?$/.test(host) ? `https://${host}` : hostOrigin();
  return `${origin}/tourpack/${encodeURIComponent(id)}/`;
}

async function get(path, responseType = "json", timeout = 12000, base = hostBase()) {
  const url = base + path;
  const r = await CapacitorHttp.get({ url, responseType, connectTimeout: timeout, readTimeout: timeout,
    headers: responseType === "json" ? { Accept: "application/json" } : {} });
  if (r.status === 429) throw new Error("Zu viele Anfragen. Bitte kurz warten.");
  if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`);
  return r.data;
}

/* Touren im Kartenausschnitt als vereinfachte Linien.
 * bbox [W,S,O,N], z = Zoom, filters { activity, roundtrip, min_km, max_km }
 * → { tours: [{ id, v, t, a, km, up, rt, th, loc, l: [[[lon,lat],…],…] }], total, truncated, too_large } */
export async function fetchLines(bbox, z, filters = {}) {
  const qs = new URLSearchParams({ bbox: bbox.map(x => x.toFixed(4)).join(","), z: String(Math.round(z)) });
  for (const [k, v] of Object.entries(filters)) if (v != null && v !== "" && v !== false) qs.set(k, v === true ? "1" : String(v));
  let data = await get(`/lines?${qs}`, "json", 15000);
  if (typeof data === "string") data = JSON.parse(data);
  const tours = (Array.isArray(data && data.tours) ? data.tours.filter(t => t && typeof t.id === "string" && SAFE_ID_RE.test(t.id) && Array.isArray(t.l)) : [])
    .map(t => ({ ...t, thumbnail: typeof t.th === "string" && /^\/thumbnail\/[A-Za-z0-9_-]+(\?v=\d+)?$/.test(t.th) ? hostBase() + t.th : null }));
  return { tours, total: +data.total || 0, truncated: !!data.truncated, tooLarge: !!data.too_large };
}

/* params: { q, activity, near:[lat,lon], radius_km, min_km, max_km, roundtrip, limit, offset } */
export async function searchTours(params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === "" || v === false) continue;
    qs.set(k, k === "near" ? `${v[0].toFixed(5)},${v[1].toFixed(5)}` : v === true ? "1" : String(v));
  }
  let data = await get(`/search?${qs}`);
  if (typeof data === "string") data = JSON.parse(data);
  const results = Array.isArray(data && data.results) ? data.results : [];
  return {
    total: +data.total || 0,
    requiresFilter: !!data.requires_filter,
    results: results.filter(r => r && typeof r.id === "string" && SAFE_ID_RE.test(r.id)).map(r => ({
      ...r,
      thumbnail: r.thumbnail_url && /^\/thumbnail\/[A-Za-z0-9_-]+(\?v=\d+)?$/.test(r.thumbnail_url) ? hostBase() + r.thumbnail_url : null,
    })),
  };
}

const text = async (id, name, base) => {
  const d = await get(`/tourpack/${encodeURIComponent(id)}/${name}`, "text", 12000, base);
  return typeof d === "string" ? d : JSON.stringify(d);
};

/* Tour zum Ansehen laden (Bilder werden direkt vom Tourhoster angezeigt).
 * Die Textdateien laufen trotzdem durch die Prüfung. */
export async function fetchTour(id, meta = null) {
  if (!SAFE_ID_RE.test(id)) throw new Error("Ungültige Tour-ID");
  const origin = hostBase(meta && meta.host);
  const enc = new TextEncoder();
  const files = new Map();
  files.set("manifest.json", enc.encode(await text(id, "manifest.json", origin)));
  files.set("route.json", enc.encode(await text(id, "route.json", origin)));
  files.set("geometry.geojson", enc.encode(await text(id, "geometry.geojson", origin)));
  try { files.set("description.md", enc.encode(await text(id, "description.md", origin))); } catch {}
  const pack = await sanitizeFiles(files);
  const base = `${origin}/tourpack/${encodeURIComponent(id)}/`;
  const paths = new Set(imagePaths(pack.route));
  return {
    ...pack, remote: { host: (meta && meta.host) || hostName(), id, version: meta ? meta.version : null },
    saved: false,
    getImageURL: async p => (paths.has(p) ? base + p : null),
  };
}

/* Tour mit allen Bildern laden und prüfen → bereinigtes TourPack zum Speichern */
export async function downloadTour(id, onProgress, host = null) {
  const origin = hostBase(host);
  const enc = new TextEncoder();
  const files = new Map();
  for (const name of ["manifest.json", "route.json", "geometry.geojson"]) files.set(name, enc.encode(await text(id, name, origin)));
  try { files.set("description.md", enc.encode(await text(id, "description.md", origin))); } catch {}
  const route = JSON.parse(new TextDecoder().decode(files.get("route.json")));
  const paths = imagePaths(route);
  let done = 0;
  for (const p of paths) {
    onProgress && onProgress(done, paths.length);
    try {
      const d = await get(`/tourpack/${encodeURIComponent(id)}/${p}`, "blob", 30000, origin);
      files.set(p, typeof d === "string" ? base64ToBytes(d) : new Uint8Array(await d.arrayBuffer()));
    } catch { /* fehlendes Bild: Tour trotzdem speichern */ }
    done++;
  }
  onProgress && onProgress(done, paths.length);
  return sanitizeFiles(files);
}
