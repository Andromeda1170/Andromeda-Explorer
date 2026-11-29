/* Einstellungen → Daten exportieren / Daten importieren (core/backup.js) */
import { Share } from "@capacitor/share";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { $, openSheet, closeSheet, escapeHtml, toast, fmtBytes } from "../core/ui.js";
import { PARTS, localCounts, writeBackup, openBackup, importBackup } from "../core/backup.js";
import { getSettings } from "../core/settings.js";
import { deviceLang } from "../core/lang-init.js";
import { uiLocale, uiLang } from "../core/i18n-start.js";
import { tx } from "../core/tx.js";

let version = "";
let busy = false;

function rowsHtml(counts, withCount = true) {
  return PARTS.filter(p => counts[p.id]).map(p => {
    const n = p.id === "settings" ? "" : withCount ? ` (${counts[p.id]})` : "";
    return `<label class="set-row"><span class="set-text">${escapeHtml(p.label)}${n}${p.sub ? `<small>${escapeHtml(p.sub)}</small>` : ""}</span>
      <input type="checkbox" class="switch" data-part="${p.id}" checked></label>`;
  }).join("");
}
const chosen = () => new Set([...document.querySelectorAll("#sheetBody [data-part]")].filter(i => i.checked).map(i => i.dataset.part));
const setProgress = t => { const el = $("bkProgress"); if (el) el.textContent = t; };
const lockSheet = on => document.querySelectorAll("#sheetActions button, #sheetBody input").forEach(b => { b.disabled = on; });

/* ---------- Export ---------- */
function openExport() {
  const counts = localCounts();
  openSheet({
    title: "Daten exportieren",
    html: `<p class="muted">Die Datei lässt sich auf einem anderen Gerät unter Einstellungen → Daten importieren übernehmen. Offline-Karten und eigene Kartensegmente sind nicht enthalten.</p>
      <div class="set-group">${rowsHtml(counts)}</div>
      <p class="muted" id="bkProgress"></p>`,
    actions: [
      { label: "Abbrechen", onClick: () => { if (!busy) closeSheet(); } },
      { label: "Exportieren", primary: true, onClick: () => runExport() },
    ],
  });
}

async function runExport() {
  const sel = chosen();
  if (!sel.size) { toast("Nichts ausgewählt."); return; }
  busy = true; lockSheet(true);
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const fileName = `${uiLang() === "en" ? "andromeda-explorer-backup" : "andromeda-explorer-sicherung"}-${stamp}.zip`;
  try {
    await Filesystem.deleteFile({ path: fileName, directory: Directory.Cache }).catch(() => {});
    const out = await writeBackup(sel, { version, progress: setProgress, fileName });
    setProgress("");
    busy = false;
    closeSheet();
    toast(tx(`Sicherung erstellt (${fmtBytes(out.size)}).`));
    await Share.share({ title: fileName, files: [out.uri], dialogTitle: tx("Sicherung speichern oder teilen") });
  } catch (e) {
    busy = false; lockSheet(false); setProgress("");
    if (!/cancel/i.test(String(e && e.message))) toast("Export fehlgeschlagen: " + (e.message || e), "error");
  }
}

/* ---------- Import ---------- */
function pickFile() {
  const inp = $("backupFile");
  inp.value = "";
  inp.click();
}

async function onFile() {
  const file = $("backupFile").files && $("backupFile").files[0];
  if (!file) return;
  let bk;
  try { bk = await openBackup(file); }
  catch (e) { toast(e.message || String(e), "error"); return; }
  const counts = bk.meta.parts || {};
  const date = bk.meta.created ? new Date(bk.meta.created).toLocaleString(uiLocale(), { dateStyle: "medium", timeStyle: "short" }) : "";
  openSheet({
    title: "Daten importieren",
    html: `<p class="muted">Sicherung vom ${escapeHtml(date)}. Schon vorhandene Einträge werden übersprungen. Einstellungen aus der Datei ersetzen die aktuellen.</p>
      <div class="set-group">${rowsHtml(counts)}</div>
      <p class="muted" id="bkProgress"></p>`,
    actions: [
      { label: "Abbrechen", onClick: () => { if (!busy) closeSheet(); } },
      { label: "Importieren", primary: true, onClick: () => runImport(bk) },
    ],
  });
}

async function runImport(bk) {
  const sel = chosen();
  if (!sel.size) { toast("Nichts ausgewählt."); return; }
  busy = true; lockSheet(true);
  const langBefore = getSettings().lang;
  try {
    const res = await importBackup(bk, sel, { progress: setProgress });
    busy = false;
    // Sprache aus der Sicherung gleich anwenden
    const lang = getSettings().lang;
    if (lang !== langBefore && window.AndromedaI18n) window.AndromedaI18n.setLang(lang === "auto" || !lang ? deviceLang() : lang);
    showResult(res);
  } catch (e) {
    busy = false; lockSheet(false); setProgress("");
    toast("Import fehlgeschlagen: " + (e.message || e), "error");
  }
}

function showResult(res) {
  const rows = PARTS.filter(p => res[p.id]).map(p => {
    const x = res[p.id];
    let info;
    if (p.id === "settings") info = "übernommen";
    else {
      const bits = [`${x.added} übernommen`];
      if (x.skipped) bits.push(`${x.skipped} schon vorhanden`);
      if (x.failed) bits.push(`${x.failed} nicht lesbar`);
      info = bits.join(" · ");
    }
    return `<div class="set-row"><span class="set-text">${escapeHtml(p.label)}<small>${escapeHtml(info)}</small></span></div>`;
  }).join("");
  openSheet({
    title: "Import abgeschlossen",
    html: `<div class="set-group">${rows || `<div class="set-row"><span class="set-text">Nichts übernommen</span></div>`}</div>`,
    actions: [{ label: "Fertig", primary: true, onClick: closeSheet }],
  });
}

export function initBackup(opts = {}) {
  version = opts.version || "";
  $("setExport").addEventListener("click", openExport);
  $("setImport").addEventListener("click", pickFile);
  $("backupFile").addEventListener("change", onFile);
}
