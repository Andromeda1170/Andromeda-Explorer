/* ============================================================
 * App-Updates: nur auf Knopfdruck (Mehr → Nach Updates suchen) oder nach
 * einer Rückfrage, die alle 30 Tage beim Start erscheint (Einstellung
 * „An Updates erinnern“, abschaltbar). Die App prüft nie von selbst.
 *
 * Geprüft wird mit einer Anfrage an <Website>/downloads/app.json (geschrieben
 * von deploy/apk-release.sh): Version, Datum, Größe, optional Neuerungen
 * (notes: { de, en }). Bei einer neueren Version führt ein Knopf zur
 * Download-Seite app.html im Browser; die App lädt selbst nichts herunter.
 * ============================================================ */
import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { $, openSheet, closeSheet, toast, escapeHtml } from "../core/ui.js";
import { getSettings, DEFAULT_MANIFEST } from "../core/settings.js";
import { uiLang, uiLocale } from "../core/i18n-start.js";
import { isActive as navActive } from "./nav.js";
import { isRecording } from "../core/recorder.js";

const SITE = new URL(DEFAULT_MANIFEST).origin;
const CHECK_KEY = "ae.updateCheck";             // Zeitpunkt der letzten Prüfung oder Rückfrage (ms)
const REMIND_DAYS = 30;
const DAY_MS = 86400000;

let version = "";

function lastCheck() {
  try { return +localStorage.getItem(CHECK_KEY) || 0; } catch { return 0; }
}
function markChecked() {
  try { localStorage.setItem(CHECK_KEY, String(Date.now())); } catch {}
}

/* "0.13.10" > "0.13.9" */
function newer(a, b) {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

async function fetchInfo() {
  const url = `${SITE}/downloads/app.json`;
  let d;
  if (Capacitor.isNativePlatform()) {
    const r = await CapacitorHttp.get({ url, headers: { "Cache-Control": "no-cache" }, connectTimeout: 15000, readTimeout: 15000 });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    d = typeof r.data === "string" ? JSON.parse(r.data) : r.data;
  } else {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    d = await r.json();
  }
  if (!d || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(String(d.version || ""))) throw new Error("Ungültige Antwort");
  return d;
}

function notesHtml(d) {
  const n = d.notes && typeof d.notes === "object" ? d.notes : null;
  const text = n ? (uiLang() === "en" ? n.en || n.de : n.de || n.en) : "";
  if (typeof text !== "string" || !text.trim()) return "";
  const lines = text.split("\n").map(s => s.replace(/^\s*[-•]\s*/, "").trim()).filter(Boolean).slice(0, 12);
  // eigene Sprachfassung: nicht durch die Phrasentabelle übersetzen
  return `<h4>Neuerungen</h4><ul class="update-notes" data-no-i18n>${lines.map(l => `<li>${escapeHtml(l.slice(0, 300))}</li>`).join("")}</ul>`;
}

function showNewVersion(d) {
  const dt = d.date ? new Date(d.date) : null;
  const date = dt && !isNaN(dt) ? dt.toLocaleDateString(uiLocale()) : "";
  const mb = (+d.size || 0) / 1048576;
  const size = mb ? (uiLang() === "en" ? mb.toFixed(1) : mb.toFixed(1).replace(".", ",")) + " MB" : "";
  openSheet({
    title: "Neue Version verfügbar",
    html: `<table class="kv">
        <tr><td>Neue Version</td><td data-no-i18n>${escapeHtml(d.version)}</td></tr>
        ${date ? `<tr><td>Veröffentlicht</td><td data-no-i18n>${escapeHtml(date)}</td></tr>` : ""}
        ${size ? `<tr><td>Größe</td><td data-no-i18n>${escapeHtml(size)}</td></tr>` : ""}
        <tr><td>Installiert</td><td data-no-i18n>${escapeHtml(version)}</td></tr>
      </table>
      ${notesHtml(d)}
      <p class="muted">Die neue Version wird über die installierte installiert. Gespeicherte Daten bleiben erhalten.</p>`,
    actions: [
      { label: "Schließen", onClick: closeSheet },
      { label: "Zur Download-Seite", primary: true, onClick: () => { closeSheet(); window.open(`${SITE}/app.html`, "_blank"); } },
    ],
  });
}

/* Mehr → Nach Updates suchen, oder „Jetzt prüfen“ in der Rückfrage */
export async function checkForUpdate() {
  markChecked();
  let d;
  try {
    d = await fetchInfo();
  } catch {
    toast("Prüfung nicht möglich. Der Server ist nicht erreichbar.", "error");
    return;
  }
  if (newer(String(d.version), version)) showNewVersion(d);
  else toast(`Die App ist aktuell (Version ${version}).`, "success");
}

function ask() {
  if (navActive() || isRecording()) return;           // beim nächsten Start wieder
  openSheet({
    title: "Nach Updates suchen?",
    html: `<p>Die letzte Suche nach einer neuen Version der App liegt mehr als 30 Tage zurück. Bei der Suche wird eine Anfrage an andromeda-explorer.com gesendet.</p>
      <p class="muted">Diese Erinnerung lässt sich unter Mehr → Einstellungen → App-Updates abschalten.</p>`,
    actions: [
      { label: "Später", onClick: () => { markChecked(); closeSheet(); } },
      { label: "Jetzt suchen", primary: true, onClick: () => { closeSheet(); checkForUpdate(); } },
    ],
  });
}

/* Beim Start: Rückfrage, wenn die letzte Prüfung mehr als 30 Tage zurückliegt.
 * Erster Start: nur den Zeitpunkt merken (gefragt wird frühestens nach 30 Tagen). */
function maybeAsk() {
  if (!getSettings().updateRemind) return;
  const at = lastCheck();
  if (!at) { markChecked(); return; }
  if (Date.now() - at < REMIND_DAYS * DAY_MS) return;
  setTimeout(() => {
    const sheet = $("sheet");
    if (!sheet.classList.contains("show")) { ask(); return; }
    // anderes Fenster offen (z. B. Wiederherstellung einer Aufnahme): danach fragen
    const obs = new MutationObserver(() => {
      if (sheet.classList.contains("show")) return;
      obs.disconnect();
      setTimeout(ask, 300);
    });
    obs.observe(sheet, { attributes: true, attributeFilter: ["class"] });
  }, 4000);
}

export function initUpdate(appVersion) {
  version = appVersion;
  const btn = $("moreUpdate");
  if (btn) btn.addEventListener("click", checkForUpdate);
  const v = $("moreUpdateVersion");
  if (v) v.textContent = version;
  maybeAsk();
}
