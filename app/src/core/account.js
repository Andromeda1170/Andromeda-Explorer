/* Konto beim Tourhoster (nur zum Hochladen eigener Touren).
 *
 * Ein Konto = vom Server vergebener Name + geheimer Schlüssel. Die App
 * merkt sich je Tourhoster Name, Schlüssel und die Sitzung (Token) im
 * WebView-Speicher des Geräts, getrennt von den Einstellungen.
 * Schnittstelle: <tourhoster>/account/api/… (siehe services/tours-account.py),
 * angesprochen über CapacitorHttp (natives HTTP, keine CORS-Grenzen). */
import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { solvePow } from "./pow.js";

const KEY = "ae.accounts";
const UA = "AndromedaExplorer-App";
const listeners = new Set();

function readAll() {
  try { return JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch { return {}; }
}
function writeAll(all) {
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch {}
  for (const fn of listeners) { try { fn(); } catch {} }
}
export function onAccountChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/* Gespeichertes Konto für einen Tourhoster: { name, key, token } oder null */
export function storedAccount(host) {
  const a = readAll()[host.id];
  return a && a.name ? a : null;
}
function store(host, data) {
  const all = readAll();
  if (data) all[host.id] = { ...(all[host.id] || {}), ...data };
  else delete all[host.id];
  writeAll(all);
}
/* Konto nur auf diesem Gerät vergessen (ohne Server) */
export function forgetAccount(host) { store(host, null); }

function errText(r, fallback) {
  const d = r.data || {};
  if (d.error) return d.error;
  if (r.status === 429) return "Zu viele Versuche. Bitte später erneut versuchen.";
  if (r.status === 404) return "Dieser Tourhoster bietet keine Konten an.";
  if (!r.status) return "Keine Verbindung zum Tourhoster.";
  return fallback || `Fehler (HTTP ${r.status}).`;
}

async function call(host, method, path, body, { auth = true } = {}) {
  const acc = storedAccount(host);
  const headers = { "Content-Type": "application/json", "X-Account-Request": "1", "User-Agent": UA };
  if (auth && acc && acc.token) headers.Authorization = "Bearer " + acc.token;
  const url = host.url + "/account/api" + path;
  let r;
  try {
    if (Capacitor.isNativePlatform()) {
      r = await CapacitorHttp.request({ url, method, headers, data: body || undefined,
        connectTimeout: 15000, readTimeout: 30000 });
    } else {
      const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
      r = { status: res.status, data: await res.json().catch(() => ({})) };
    }
  } catch (e) {
    return { ok: false, status: 0, data: { error: "Keine Verbindung zum Tourhoster." } };
  }
  let data = r.data;
  if (typeof data === "string") { try { data = JSON.parse(data); } catch { data = {}; } }
  const res = { ok: r.status >= 200 && r.status < 300, status: r.status, data: data || {} };
  // Sitzung abgelaufen oder abgemeldet: Token verwerfen, Name und Schlüssel bleiben
  if (auth && acc && acc.token && r.status === 401) store(host, { token: null });
  if (!res.ok) res.error = errText(res);
  return res;
}

/* Mit gespeichertem Schlüssel neu anmelden, falls die Sitzung fehlt */
async function ensureSession(host) {
  const acc = storedAccount(host);
  if (!acc) return false;
  if (acc.token) return true;
  if (!acc.key) return false;
  const r = await login(host, acc.name, acc.key);
  return r.ok;
}

/* Stand vom Server: { logged_in, name, status, direct_publish, tours, devices, … }
 * oder { logged_in:false, offline:true } ohne Verbindung */
export async function fetchMe(host) {
  if (!storedAccount(host)) return { logged_in: false };
  await ensureSession(host);
  const r = await call(host, "GET", "/me");
  if (!r.status) return { logged_in: false, offline: true, error: r.error };
  if (!r.ok) return { logged_in: false, error: r.error };
  if (!r.data.logged_in && storedAccount(host) && storedAccount(host).token) store(host, { token: null });
  return r.data;
}

export async function register(host) {
  const ch = await call(host, "GET", "/challenge", null, { auth: false });
  if (!ch.ok) return ch;
  let nonce;
  try { nonce = await solvePow(ch.data); } catch { return { ok: false, error: "Die Prüfung ist fehlgeschlagen." }; }
  const r = await call(host, "POST", "/register",
    { challenge: ch.data.challenge, nonce, client: "app", remember: true }, { auth: false });
  if (r.ok) store(host, { name: r.data.name, key: r.data.key, token: r.data.token });
  return r;
}

export async function login(host, name, key) {
  const r = await call(host, "POST", "/login", { name, key, client: "app", remember: true });
  if (r.ok) store(host, { name: r.data.name, key: String(key).toUpperCase().trim(), token: r.data.token });
  return r;
}

export async function redeemLink(host, code) {
  const r = await call(host, "POST", "/link/redeem", { code, client: "app", remember: true });
  // Über ein anderes Gerät verbunden: der Schlüssel ist hier nicht bekannt
  if (r.ok) store(host, { name: r.data.name, token: r.data.token, key: (storedAccount(host) || {}).name === r.data.name ? storedAccount(host).key : null });
  return r;
}

export async function logout(host) {
  if (storedAccount(host) && storedAccount(host).token) await call(host, "POST", "/logout", {});
  forgetAccount(host);
}

export async function rename(host) {
  const r = await call(host, "POST", "/rename", {});
  if (r.ok) store(host, { name: r.data.name });
  return r;
}

export async function rotateKey(host) {
  const r = await call(host, "POST", "/key/rotate", {});
  if (r.ok) store(host, { key: r.data.key });
  return r;
}

export const createLink = host => call(host, "POST", "/link/create", {});
export const createConfirm = host => call(host, "POST", "/confirm/create", {});
export const revokeDevice = (host, id) => call(host, "POST", "/devices/revoke", { id });
export const deleteTour = (host, id) => call(host, "POST", "/tours/delete", { id });

export async function deleteAccount(host, confirmName) {
  const r = await call(host, "POST", "/delete", { confirm: confirmName });
  if (r.ok) forgetAccount(host);
  return r;
}

/* Token für den Upload (meldet bei Bedarf mit dem Schlüssel neu an) */
export async function uploadToken(host) {
  await ensureSession(host);
  const acc = storedAccount(host);
  return acc && acc.token ? acc.token : null;
}

/* Welche Server-Tour gehört zu einem in der App erstellten TourPack?
 * (Pack-ID → Tour-ID je Tourhoster, damit erneutes Hochladen eine Änderung wird) */
const UP_KEY = "ae.uploads";
export function uploadedTourId(host, packId) {
  try { return (JSON.parse(localStorage.getItem(UP_KEY) || "{}")[host.id] || {})[packId] || null; } catch { return null; }
}
export function rememberUpload(host, packId, tourId) {
  if (!packId || !tourId) return;
  let all = {};
  try { all = JSON.parse(localStorage.getItem(UP_KEY) || "{}") || {}; } catch {}
  all[host.id] = { ...(all[host.id] || {}), [packId]: tourId };
  try { localStorage.setItem(UP_KEY, JSON.stringify(all)); } catch {}
}

/* Sicherung: nur die Upload-Zuordnungen (Pack-ID → Tour-ID), nie Name,
 * Schlüssel oder Sitzung des Kontos */
export function exportUploads() {
  try { return JSON.parse(localStorage.getItem(UP_KEY) || "{}") || {}; } catch { return {}; }
}
export function importUploads(src) {
  let up = {};
  try { up = JSON.parse(localStorage.getItem(UP_KEY) || "{}") || {}; } catch {}
  for (const [hid, m] of Object.entries(src || {})) if (m && typeof m === "object") up[hid] = { ...m, ...(up[hid] || {}) };
  try { localStorage.setItem(UP_KEY, JSON.stringify(up)); } catch {}
}
