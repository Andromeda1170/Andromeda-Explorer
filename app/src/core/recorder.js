/* ============================================================
 * Aufnahme: GPS-Punkte sammeln, auch bei ausgeschaltetem Bildschirm
 * (Vordergrunddienst über gpssession.js, gemeinsam mit der Navigation).
 *
 * Sicher gegen Abstürze: Punkte werden laufend an eine Datei angehängt
 * (recordings/active.jsonl), der Zustand steht in ae.rec.active. Nach
 * einem Neustart lässt sich die Aufnahme fortsetzen oder speichern.
 *
 * Zustand: idle → recording ⇄ paused → stopped (wartet aufs Speichern)
 * ============================================================ */
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { Nav } from "andromeda-native";
import { acquireGps, releaseGps, updateGpsNotice } from "./gpssession.js";
import { H } from "./recstats.js";

const META_KEY = "ae.rec.active";
const FILE = "recordings/active.jsonl";
const REC_INTERVAL_MS = 2000;     // eigenes GPS-Intervall (läuft die Navigation, gilt deren 1 s)
const MAX_ACC = 50;               // ungenauere Punkte nicht aufnehmen
const MIN_MOVE_M = 3;             // im Stand nichts aufnehmen

let R = null;                     // aktive Aufnahme
const listeners = new Set();
let buffer = [];
let flushTimer = null;
let fileReady = false;

/* R = { id, activity, auto, status, startedAt, segs: [[pt…]…], dist, moving, ascent, lastAlt,
 *       lastFix, segStart, speed } – Punkt: [t, lon, lat, alt, acc] */

function emit() { listeners.forEach(fn => { try { fn(R); } catch {} }); }
export function onRecording(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function recording() { return R; }
export function isRecording() { return !!R && (R.status === "recording" || R.status === "paused"); }

function saveMeta() {
  if (!R) { try { localStorage.removeItem(META_KEY); } catch {} return; }
  const { segs, ...m } = R;
  try { localStorage.setItem(META_KEY, JSON.stringify({ ...m, nseg: segs.length })); } catch {}
}

/* ---------- Datei ---------- */
async function flush() {
  clearTimeout(flushTimer); flushTimer = null;
  if (!buffer.length) return;
  const data = buffer.map(l => JSON.stringify(l)).join("\n") + "\n";
  buffer = [];
  try {
    if (!fileReady) {
      let exists = false;
      try { await Filesystem.stat({ path: FILE, directory: Directory.Data }); exists = true; } catch {}
      if (!exists) await Filesystem.writeFile({ path: FILE, directory: Directory.Data, encoding: Encoding.UTF8, data: "", recursive: true });
      fileReady = true;
    }
    await Filesystem.appendFile({ path: FILE, directory: Directory.Data, encoding: Encoding.UTF8, data });
  } catch (e) {
    console.warn("Aufnahme: Datei", e);
  }
}
function queue(line) {
  buffer.push(line);
  if (buffer.length >= 20) flush();
  else if (!flushTimer) flushTimer = setTimeout(flush, 15000);
}
async function clearFile() {
  buffer = []; fileReady = false;
  try { await Filesystem.deleteFile({ path: FILE, directory: Directory.Data }); } catch {}
}

/* ---------- Benachrichtigung ---------- */
function fmtKm(m) { return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1).replace(".", ",")} km`; }
export function recElapsed(r = R) {
  if (!r) return 0;
  let s = r.doneTime || 0;
  if (r.status === "recording" && r.segStart) s += (Date.now() - r.segStart) / 1000;
  return Math.max(0, s);
}
function fmtTime(s) { const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return `${h}:${String(m).padStart(2, "0")}`; }
let noticeAt = 0;
function notice(force = false) {
  if (!R || R.status !== "recording") return;
  const now = Date.now();
  if (!force && now - noticeAt < 10000) return;
  noticeAt = now;
  updateGpsNotice("rec", "Aufnahme läuft", fmtKm(R.dist));
  recNative(true);
}
/* Zeit (läuft als Stoppuhr) und Strecke zählt der Dienst selbst weiter,
 * auch wenn die App bei dunklem Bildschirm schläft */
function recNative(on) {
  const lang = window.AndromedaI18n && window.AndromedaI18n.lang() === "en" ? "en" : "de";
  Nav.recNotice(on && R ? { on: true, elapsed: recElapsed(), dist: R.dist || 0, lang } : { on: false, lang }).catch(() => {});
}

/* ---------- Positionen ---------- */
function onLocation(loc) {
  if (!R || R.status !== "recording" || !loc || !isFinite(loc.lat) || !isFinite(loc.lon)) return;
  const acc = loc.acc != null ? loc.acc : 999;
  if (acc > MAX_ACC) return;
  const t = loc.time || Date.now();
  const alt = loc.alt != null && isFinite(loc.alt) ? Math.round(loc.alt * 10) / 10 : null;
  const seg = R.segs[R.segs.length - 1];
  const prev = seg[seg.length - 1];
  if (prev) {
    if (t <= prev[0]) return;
    const d = H(prev[2], prev[1], loc.lat, loc.lon);
    const dt = (t - prev[0]) / 1000;
    if (d / dt * 3.6 > 250) return;                         // Sprung
    if (d < Math.max(MIN_MOVE_M, Math.min(15, acc * 0.5)) && dt < 60) { R.lastFix = t; return; }
    R.dist += d;
    if (dt <= 60 && d / dt * 3.6 >= 1) R.moving += dt;
    R.speed = loc.speed != null && loc.speed >= 0 ? loc.speed * 3.6 : d / dt * 3.6;
  }
  // Höhenmeter live grob aus der GPS-Höhe (gespeichert wird genauer, siehe finish)
  if (alt != null) {
    if (R.lastAlt == null) R.lastAlt = alt;
    else if (alt > R.lastAlt + 8) { R.ascent += alt - R.lastAlt; R.lastAlt = alt; }
    else if (alt < R.lastAlt - 8) R.lastAlt = alt;
  }
  const p = [t, Math.round(loc.lon * 1e6) / 1e6, Math.round(loc.lat * 1e6) / 1e6, alt, Math.round(acc)];
  seg.push(p);
  R.lastFix = t;
  queue([...p, R.segs.length - 1]);
  saveMetaSoon();
  notice();
  emit();
}
let metaTimer = null;
function saveMetaSoon() { if (!metaTimer) metaTimer = setTimeout(() => { metaTimer = null; saveMeta(); }, 5000); }

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  Nav.addListener("location", onLocation).catch(() => { listening = false; });
}

/* ---------- Steuerung ---------- */
export async function startRecording(activity = "hiking", { auto = false } = {}) {
  if (isRecording()) return R;
  listen();
  await clearFile();
  const now = Date.now();
  R = { id: `rec-${now.toString(36)}`, activity, auto, status: "recording", startedAt: now, segs: [[]],
    dist: 0, moving: 0, ascent: 0, lastAlt: null, lastFix: null, segStart: now, doneTime: 0, speed: null };
  saveMeta();
  try {
    await acquireGps("rec", { interval: REC_INTERVAL_MS, title: "Aufnahme läuft", text: "Warten auf GPS …" });
  } catch (e) {
    R = null; saveMeta(); emit();
    throw e;
  }
  recNative(true);
  emit();
  return R;
}

function closeSegment() {
  if (!R || R.status !== "recording") return;
  R.doneTime += (Date.now() - R.segStart) / 1000;
  R.segStart = null;
}

export async function pauseRecording() {
  if (!R || R.status !== "recording") return;
  closeSegment();
  R.status = "paused";
  saveMeta();
  await flush();
  recNative(false);
  releaseGps("rec");           // Pause spart Akku (läuft die Navigation, bleibt deren GPS)
  emit();
}

export async function resumeRecording() {
  if (!R || R.status !== "paused") return;
  listen();
  R.status = "recording";
  R.segStart = Date.now();
  if (R.segs[R.segs.length - 1].length) R.segs.push([]);   // neuer Abschnitt nach der Pause
  R.lastAlt = null;
  saveMeta();
  await acquireGps("rec", { interval: REC_INTERVAL_MS, title: "Aufnahme läuft", text: fmtKm(R.dist) });
  recNative(true);
  emit();
}

/* Beenden: GPS aus, Daten bleiben bis zum Speichern oder Verwerfen */
export async function stopRecording() {
  if (!R) return null;
  if (R.status === "recording") closeSegment();
  R.status = "stopped";
  saveMeta();
  await flush();
  recNative(false);
  releaseGps("rec");
  emit();
  return R;
}

/* Nach dem Speichern bzw. beim Verwerfen: aufräumen */
export async function clearRecording() {
  recNative(false);
  if (R && R.status !== "stopped") releaseGps("rec");
  R = null;
  saveMeta();
  await clearFile();
  emit();
}

export function setRecordingAuto(on) { if (R) { R.auto = on; saveMeta(); } }

/* ---------- Nach einem Neustart ---------- */
export async function restoreRecording() {
  let m = null;
  try { m = JSON.parse(localStorage.getItem(META_KEY) || "null"); } catch {}
  if (!m || !m.id) return null;
  const segs = [];
  try {
    const r = await Filesystem.readFile({ path: FILE, directory: Directory.Data, encoding: Encoding.UTF8 });
    for (const line of String(r.data || "").split("\n")) {
      if (!line) continue;
      let p; try { p = JSON.parse(line); } catch { continue; }
      if (!Array.isArray(p) || p.length < 6) continue;
      const si = p[5];
      while (segs.length <= si) segs.push([]);
      segs[si].push(p.slice(0, 5));
    }
  } catch {}
  if (!segs.length) segs.push([]);
  fileReady = true;
  // Strecke und Zeiten neu zählen
  let dist = 0, moving = 0;
  for (const seg of segs) for (let i = 1; i < seg.length; i++) {
    const a = seg[i - 1], b = seg[i];
    const d = H(a[2], a[1], b[2], b[1]), dt = (b[0] - a[0]) / 1000;
    dist += d; if (dt > 0 && dt <= 60 && d / dt * 3.6 >= 1) moving += dt;
  }
  const wasRunning = m.status === "recording";
  R = { ...m, segs, dist, moving, ascent: m.ascent || 0, lastAlt: null, speed: null };
  delete R.nseg;
  if (wasRunning) {
    // Zeit bis zum letzten Punkt zählt, die Lücke danach nicht
    const last = segs[segs.length - 1];
    const lastT = last.length ? last[last.length - 1][0] : m.segStart;
    R.doneTime = (m.doneTime || 0) + Math.max(0, (lastT - (m.segStart || lastT)) / 1000);
    R.segStart = null;
    R.status = "paused";
  }
  saveMeta();
  listen();
  emit();
  return { rec: R, interrupted: wasRunning };
}
