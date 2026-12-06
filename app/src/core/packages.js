/* ============================================================
 * Kartenpakete: Katalog (Manifest) laden, installieren, löschen
 *
 * Ein Paket = eine 5°-Kachel mit routing (.rd5), map (.pmtiles),
 * terrain (.pmtiles), trails (.pmtiles, Wege-Ebene). Dazu einmalig
 * common/lookups.dat für BRouter.
 * Dateien im App-Speicher (Tiles-Plugin):
 *   brouter/segments4/<name>.rd5
 *   brouter/profiles2/lookups.dat
 *   maps/<name>.map.pmtiles, maps/<name>.terrain.pmtiles, maps/<name>.trails.pmtiles
 * ============================================================ */
import { Tiles } from "andromeda-native";
import { getSettings } from "./settings.js";
import { acquireAwake, awakeProgress, releaseAwake } from "./awake.js";

import { isCustomSegment, isCustomKind, unmarkCustomSegment, customNames } from "./segments.js";
import { uiLang } from "./i18n-start.js";

const INSTALLED_KEY = "ae.installed";
const MANIFEST_KEY = "ae.manifest";
const LOOKUPS_PATH = "brouter/profiles2/lookups.dat";

// "trails" (Wege-Ebene), "search" und "addr" (Hausnummern) sind optional: ältere Kataloge haben sie nicht
export const KINDS = ["routing", "map", "terrain", "trails", "search", "addr"];

export function pathFor(name, kind) {
  if (kind === "routing") return `brouter/segments4/${name}.rd5`;
  if (kind === "search") return `maps/${name}.search.tsv.gz`;
  if (kind === "addr") return `maps/${name}.addr.bin`;
  return `maps/${name}.${kind}.pmtiles`;
}

let manifest = null;
let installed = loadJson(INSTALLED_KEY) || {};   // name → { version, files: {kind: sha256} }
const active = new Map();                        // name → { received, total, cancel }
const listeners = new Set();

function loadJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
}
function saveInstalled() {
  try { localStorage.setItem(INSTALLED_KEY, JSON.stringify(installed)); } catch {}
}
function emit() { listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } }); }

/* von außen (eigene Kartensegmente): Karte, Suche usw. neu laden */
export function packagesChanged() { emit(); }
export function onPackagesChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/* ---------- Katalog ---------- */
export function getManifest() {
  if (!manifest) manifest = loadJson(MANIFEST_KEY);   // offline: zuletzt geladener Katalog
  return manifest;
}

export async function refreshManifest() {
  const url = getSettings().manifestUrl;
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`Katalog nicht erreichbar (HTTP ${res.status})`);
  const m = await res.json();
  if (!m || m.format !== "andromeda-tiles/1" || typeof m.tiles !== "object") {
    throw new Error("Unbekanntes Katalogformat");
  }
  m._url = url;
  manifest = m;
  try { localStorage.setItem(MANIFEST_KEY, JSON.stringify(m)); } catch {}
  emit();
  return m;
}

function absUrl(rel) {
  return new URL(rel, getManifest()._url || getSettings().manifestUrl).href;
}

/* ---------- Zustand ---------- */
export function installedNames() {
  return Object.keys(installed).filter(n => !installed[n].partial).sort();
}
/* Felder mit Daten: geladene Pakete und eigene Kartensegmente */
export function availableNames() {
  return [...new Set([...installedNames(), ...customNames()])].sort();
}
/* Kartenstand eines installierten Pakets (Build-Datum laut Katalog) */
export function installedVersion(name) { return (installed[name] && installed[name].version) || ""; }
export function isInstalled(name) { return !!installed[name] && !installed[name].partial; }
/* Ist die Datei dieser Art für das Paket vorhanden (auch bei laufendem Update)? */
export function hasKind(name, kind) { return !!(installed[name] && installed[name].files && installed[name].files[kind]) || isCustomKind(name, kind); }
export function getProgress(name) { return active.get(name) || null; }

/* "installed" | "update" | "available" | "downloading" | "none" */
export function status(name) {
  if (active.has(name)) return "downloading";
  const m = getManifest();
  const t = m && m.tiles[name];
  if (isInstalled(name)) {
    if (!t) return "installed";
    const changed = KINDS.some(k => t.files[k] && installed[name].files[k] !== t.files[k].sha256);
    return changed ? "update" : "installed";
  }
  return t ? "available" : "none";
}

/* Hat sich die Grundkarte geändert? (Nur dann weist die Karte auf ein Update
 * hin; neue Segmente, Wege-Ebene oder Suche zeigt nur die Seite Offline-Karten.) */
export function mapUpdateSha(name) {
  if (!isInstalled(name)) return null;
  const f = getManifest()?.tiles[name]?.files?.map;
  if (!f || installed[name].files.map === f.sha256) return null;
  return f.sha256;
}

/* Hinweis auf der Karte weggeklickt: erst bei der nächsten neuen Grundkarte wieder */
const DISMISS_KEY = "ae.updateDismissed";
export function isUpdateDismissed(name, sha) {
  const d = loadJson(DISMISS_KEY) || {};
  return d[name] === sha;
}
export function dismissUpdate(name, sha) {
  const d = loadJson(DISMISS_KEY) || {};
  d[name] = sha;
  try { localStorage.setItem(DISMISS_KEY, JSON.stringify(d)); } catch {}
  emit();
}

export function packageSize(name) {
  const t = getManifest()?.tiles[name];
  if (!t) return 0;
  return KINDS.reduce((s, k) => s + (t.files[k]?.size || 0), 0);
}

/* ---------- Installieren ---------- */
let progressHandle = null;
const progressById = new Map();   // download-id → {name, kind, received}

async function ensureProgressListener() {
  if (progressHandle) return;
  progressHandle = await Tiles.addListener("downloadProgress", ev => {
    const info = progressById.get(ev.id);
    if (!info) return;
    info.received = ev.received;
    const a = active.get(info.name);
    if (!a) return;
    a.received = a.doneBytes + ev.received;
    dlProgress(false);
    emit();
  });
}

export async function ensureLookups() {
  const lk = getManifest()?.common?.lookups;
  if (!lk) throw new Error("Der Katalog enthält keine lookups.dat für BRouter.");
  const have = loadJson("ae.lookups");
  const st = await Tiles.stat({ path: LOOKUPS_PATH });
  if (st.exists && have === lk.sha256) return;
  await Tiles.download({ id: "lookups", url: absUrl(lk.url), path: LOOKUPS_PATH, sha256: lk.sha256, size: lk.size });
  try { localStorage.setItem("ae.lookups", JSON.stringify(lk.sha256)); } catch {}
}

/* Während des Ladens läuft ein Vordergrunddienst (Benachrichtigung mit
 * Fortschritt): so lädt die App auch minimiert oder bei dunklem Bildschirm weiter. */
let awakeAt = 0;
function awakeText() {
  const m = getManifest();
  const parts = [];
  let rec = 0, tot = 0;
  for (const [n, a] of active) {
    parts.push(m?.tiles?.[n]?.label?.[uiLang()] || n);
    rec += a.received || 0; tot += a.total || 0;
  }
  return { text: parts.join(", "), percent: tot > 0 ? Math.min(100, Math.floor(rec / tot * 100)) : -1 };
}
function dlProgress(force) {
  if (!active.size) return;
  const now = Date.now();
  if (!force && now - awakeAt < 1500) return;
  awakeAt = now;
  const t = awakeText();
  awakeProgress("dl", t.text, t.percent);
}

export async function install(name) {
  const m = getManifest();
  const t = m && m.tiles[name];
  if (!t) throw new Error("Diese Karte ist im Katalog nicht vorhanden.");
  if (active.has(name)) return;
  await ensureProgressListener();
  const total = packageSize(name);
  const state = { received: 0, doneBytes: 0, total, cancelled: false, current: null };
  active.set(name, state);
  acquireAwake("dl", "Offline-Karte wird geladen", awakeText().text);
  emit();
  const prev = installed[name] && !installed[name].partial ? installed[name] : null;
  const done = { ...(installed[name]?.files || {}) };
  try {
    await ensureLookups();
    for (const kind of KINDS) {
      const f = t.files[kind];
      if (!f) continue;
      if (state.cancelled) throw new Error("Abgebrochen");
      if (done[kind] === f.sha256) {           // unverändert
        state.doneBytes += f.size;
        state.received = state.doneBytes;
        continue;
      }
      const id = `${name}:${kind}:${Date.now()}`;
      state.current = id;
      progressById.set(id, { name, kind, received: 0 });
      await Tiles.download({ id, url: absUrl(f.url), path: pathFor(name, kind), sha256: f.sha256, size: f.size });
      unmarkCustomSegment(name, kind);                     // offizielle Datei ersetzt die eigene
      progressById.delete(id);
      done[kind] = f.sha256;
      state.doneBytes += f.size;
      state.received = state.doneBytes;
      // nach jeder Datei speichern: ein Abbruch verliert nichts
      installed[name] = { version: t.version, files: { ...done }, partial: true };
      saveInstalled();
      emit();
    }
    installed[name] = { version: t.version, files: done };
    saveInstalled();
  } catch (e) {
    if (prev) {
      // Update abgebrochen: die vorhandenen Dateien funktionieren weiter
      installed[name] = { version: prev.version, files: { ...done } };
    } else {
      // Erstinstallation abgebrochen: noch nicht nutzbar; fertige Dateien
      // werden beim nächsten Versuch übersprungen, angefangene fortgesetzt
      installed[name] = { version: t.version, files: { ...done }, partial: true };
    }
    saveInstalled();
    throw e;
  } finally {
    active.delete(name);
    if (active.size) dlProgress(true); else releaseAwake("dl");
    emit();
  }
}

export async function cancel(name) {
  const a = active.get(name);
  if (!a) return;
  a.cancelled = true;
  if (a.current) await Tiles.cancel({ id: a.current });
}

export async function remove(name) {
  await cancel(name);
  for (const kind of KINDS) {
    if (isCustomKind(name, kind)) continue;                 // eigene Datei bleibt
    try { await Tiles.remove({ path: pathFor(name, kind) }); } catch (e) { console.warn(e); }
  }
  delete installed[name];
  saveInstalled();
  emit();
}

export async function storageInfo() {
  try { return await Tiles.getInfo(); } catch { return { freeBytes: -1 }; }
}
