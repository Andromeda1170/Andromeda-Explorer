/* ============================================================
 * Eigene BRouter-Profile (.brf): Name, Symbol, Notiz, Art (zu Fuß / Rad)
 * und der Profiltext. Sie erscheinen im Planer neben Wandern, Trekkingrad …
 * (Schlüssel „c_<id>“ in ACTIVITIES). Routen damit lassen sich speichern und
 * als GPX weitergeben; ein Link zur Website geht nicht (die kennt das Profil nicht).
 * ============================================================ */
import { isSafeId, safeId, safeText, safeEmoji } from "./safe.js";

const KEY = "ae.profiles";
const listeners = new Set();

/* nur bereinigte Einträge weitergeben (auch ältere Speicherstände) */
const clean = p => ({ ...p, name: safeText(p.name, 60) || "Profil", note: safeText(p.note, 500), emoji: safeEmoji(p.emoji, "🧩"),
  kind: p.kind === "bike" ? "bike" : "foot", fileName: safeText(p.fileName, 120) });
function read() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v.filter(p => p && isSafeId(p.id) && typeof p.text === "string").map(clean) : [];
  } catch { return []; }
}
function write(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); }
  catch { throw new Error("Zu wenig Speicher für das Profil."); }
  listeners.forEach(fn => { try { fn(); } catch {} });
}

export function onProfilesChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function listProfiles() { return read(); }
export function getProfile(id) { return read().find(p => p.id === id) || null; }
export const activityId = p => `c_${p.id}`;
export function profileForActivity(act) {
  return typeof act === "string" && act.startsWith("c_") ? getProfile(act.slice(2)) : null;
}

/* einfache Prüfung, ob der Text ein BRouter-Profil ist */
export function checkBrf(text) {
  const t = String(text || "");
  if (t.length < 50) return "Die Datei ist leer oder zu kurz.";
  if (t.length > 400000) return "Die Datei ist zu groß für ein Profil.";
  if (!/---context:global/.test(t) || !/---context:way/.test(t)) return "Das sieht nicht nach einem BRouter-Profil aus (es fehlen die Abschnitte „---context:global“ und „---context:way“).";
  return null;
}

export function saveProfile(p) {
  const list = read();
  if (!isSafeId(p.id)) p.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const i = list.findIndex(x => x.id === p.id);
  const entry = clean({ id: p.id, name: p.name, note: p.note || "", emoji: p.emoji, kind: p.kind,
    text: p.text, fileName: p.fileName || "", updated: Date.now() });
  if (i >= 0) list[i] = entry; else list.push(entry);
  write(list);
  return entry;
}

export function deleteProfile(id) { write(read().filter(p => p.id !== id)); }

/* Sicherung: Profile übernehmen; gleiche ID oder gleicher Profiltext gilt als vorhanden */
export function importProfiles(entries) {
  const list = read();
  let added = 0, skipped = 0;
  for (const p of entries || []) {
    if (!p || typeof p.text !== "string" || checkBrf(p.text)) continue;
    if (list.some(x => x.id === p.id || x.text === p.text)) { skipped++; continue; }
    list.push(clean({ id: safeId(p.id, "p"), name: p.name, note: p.note, emoji: p.emoji, kind: p.kind,
      text: p.text, fileName: p.fileName, updated: +p.updated || Date.now() })); added++;
  }
  write(list);
  return { added, skipped };
}
