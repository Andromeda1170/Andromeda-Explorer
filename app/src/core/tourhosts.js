/* Tourhoster zum Hochladen von TourPacks.
 *
 * Standard ist andromeda-explorer.com; unter Einstellungen → Tourhoster
 * lassen sich weitere eintragen (gleiche Schnittstelle wie dort:
 * POST <adresse>/upload, Body = .tourpack, Header X-Tourpack-Name;
 * mit Konto: Authorization: Bearer …, optional X-Tour-Id / X-Tour-New).
 * Hochgeladen wird nativ aus einer Datei (Tiles.upload) – ohne CORS-Grenzen
 * und ohne die ganze Datei als Text durch die Brücke zu schicken. */
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { acquireAwake, awakeProgress, releaseAwake } from "./awake.js";
import { Tiles } from "andromeda-native";
import { getSettings, setSetting } from "./settings.js";

export const DEFAULT_HOST = { id: "default", name: "Andromeda-Explorer", url: "https://andromeda-explorer.com", builtin: true };
export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;

export function listHosts() {
  const own = Array.isArray(getSettings().tourHosts) ? getSettings().tourHosts : [];
  return [DEFAULT_HOST, ...own.filter(h => h && h.id && h.url)];
}
export function selectedHost() {
  const id = getSettings().tourHostSel;
  return listHosts().find(h => h.id === id) || DEFAULT_HOST;
}
export function selectHost(id) { setSetting("tourHostSel", id); }

/* Adresse prüfen und vereinheitlichen: nur https, ohne Pfad am Ende */
export function normalizeUrl(s) {
  let u;
  try { u = new URL(String(s || "").trim()); } catch { throw new Error("Das ist keine gültige Adresse."); }
  if (u.protocol !== "https:") throw new Error("Bitte eine https-Adresse angeben.");
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

export function addHost(name, url) {
  const clean = normalizeUrl(url);
  const own = listHosts().filter(h => !h.builtin);
  if (own.some(h => h.url === clean) || clean === DEFAULT_HOST.url) throw new Error("Dieser Tourhoster ist schon eingetragen.");
  const h = { id: "h" + Date.now().toString(36), name: String(name || "").trim().slice(0, 60) || new URL(clean).host, url: clean };
  setSetting("tourHosts", [...own, h]);
  return h;
}
export function removeHost(id) {
  setSetting("tourHosts", listHosts().filter(h => !h.builtin && h.id !== id));
  if (getSettings().tourHostSel === id) setSetting("tourHostSel", "default");
}
export const hostLabel = h => `${h.name} (${hostOf(h.url)})`;
export const hostOf = url => { try { return new URL(url).host; } catch { return url; } };

/* Dateiname für den Header: nur ASCII (Header sind kein UTF-8) */
export function asciiName(title) {
  const map = { ä: "ae", ö: "oe", ü: "ue", Ä: "Ae", Ö: "Oe", Ü: "Ue", ß: "ss" };
  const base = String(title || "tour").replace(/[äöüÄÖÜß]/g, c => map[c]).normalize("NFKD").replace(/[^\x20-\x7e]/g, "")
    .replace(/[^A-Za-z0-9 _.-]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "tour";
  return base + ".tourpack";
}

function toBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/* .tourpack hochladen → { ok, status, message, data }
 * opts: { token, tourId (eigene Tour ersetzen), forceNew (immer neue Tour) } */
export async function uploadTourpack(host, bytes, title, onProgress, opts = {}) {
  if (bytes.length > MAX_UPLOAD_BYTES) throw new Error("Das TourPack ist größer als 30 MB. Bitte weniger oder kleinere Fotos verwenden.");
  const name = asciiName(title);
  const url = host.url + "/upload";
  const headers = {};
  if (opts.token) headers.Authorization = "Bearer " + opts.token;
  if (opts.forceNew) headers["X-Tour-New"] = "1";
  else if (opts.tourId) headers["X-Tour-Id"] = opts.tourId;
  let status = 0, body = "";
  if (Capacitor.isNativePlatform()) {
    const path = `tpupload/${Date.now()}.tourpack`;
    await Filesystem.writeFile({ path, data: toBase64(bytes), directory: Directory.External, recursive: true });
    const id = "up" + Date.now();
    acquireAwake("up", "TourPack wird hochgeladen", title || "");
    let shown = 0;
    const l = await Tiles.addListener("uploadProgress", e => {
      if (e.id !== id) return;
      const f = e.sent / Math.max(1, e.total);
      if (onProgress) onProgress(f);
      const now = Date.now();
      if (now - shown > 1500) { shown = now; awakeProgress("up", title || "", Math.floor(f * 100)); }
    });
    try {
      const r = await Tiles.upload({ id, url, path, name, headers });
      status = r.status; body = r.body || "";
    } finally {
      l.remove();
      releaseAwake("up");
      Filesystem.deleteFile({ path, directory: Directory.External }).catch(() => {});
    }
  } else {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/zip", "X-Tourpack-Name": name, ...headers }, body: bytes });
    status = r.status; body = await r.text();
  }
  let data = null;
  try { data = JSON.parse(body); } catch {}
  if (status >= 200 && status < 300) return { ok: true, status, data: data || {} };
  const msg = data && data.error ? data.error
    : status === 401 ? "Zum Hochladen anmelden (Mehr → Konto)."
    : status === 429 ? "Zu viele Uploads. Bitte später nochmal versuchen."
    : status === 404 ? "Dieser Tourhoster nimmt keine Uploads an (keine Upload-Adresse gefunden)."
    : `Hochladen fehlgeschlagen (HTTP ${status}).`;
  return { ok: false, status, message: msg, data: data || {} };
}
