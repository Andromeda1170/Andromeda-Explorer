/* Mehr: Offline-Karten, Einstellungen, Erweitert, Hilfe & Über.
 * Dazu die Platzhalter für Touren und Aufnahmen. */
import { deviceLang } from "../core/lang-init.js";
import { planDefaultsSheet } from "./plandefaults.js";
import { $, toast, comingSoon, escapeHtml } from "../core/ui.js";
import { getSettings, setSetting, onSettingChange, DEFAULT_MANIFEST } from "../core/settings.js";
import { openPoiPicker } from "./layers.js";
import { openProfiles, openSegments } from "./custom.js";
import { initBackup } from "./backup.js";
import { refreshGpsSource } from "../core/gpssession.js";
import { refreshManifest, packagesChanged } from "../core/packages.js";
import { themeOptions } from "../core/theme.js";
import { onCompass, ACCURACY_TEXT } from "../core/compass.js";
import { openSheet, closeSheet } from "../core/ui.js";
import { onFoldersChange } from "../core/listtools.js";
import { listHosts, selectedHost, selectHost, addHost, removeHost, hostOf } from "../core/tourhosts.js";
import { DONATE_URL } from "./donate.js";
import { initUpdate } from "./update.js";

const APP_VERSION = "0.13.7";

export function initMore(c) {
  // Menü „Mehr“
  $("screen-more").addEventListener("click", ev => {
    const b = ev.target.closest("[data-open]");
    if (!b) return;
    const what = b.dataset.open;
    if (what === "tiles") c.openTiles();
    else if (what === "settings") c.openSub("settings");
    else if (what === "about") c.openSub("about");
    else if (what === "places") c.openSub("places");
    else if (what === "account") c.openSub("account");
    else if (what === "support") window.open(DONATE_URL, "_blank");
    else if (what === "help") c.openSub("help");
    else if (what === "legal") c.openSub("legal");
  });

  // Einstellungen
  const s = getSettings();
  const bindToggle = (id, key, after) => {
    const el = $(id);
    el.checked = !!s[key];
    el.addEventListener("change", () => { setSetting(key, el.checked); after && after(); });
    onSettingChange(k => { if (k === key) el.checked = !!getSettings()[key]; });   // z. B. aus dem Ebenen-Menü
  };
  bindToggle("setMapUpdateHint", "mapUpdateHint", packagesChanged);
  bindToggle("setHillshade", "hillshade", c.applyMapSettings);
  bindToggle("setAutoRec", "autoRecord");
  bindToggle("setTourAgeWarn", "tourAgeWarn");
  bindToggle("setUpdateRemind", "updateRemind");
  bindToggle("setFastPlan", "fastPlan", () => c.plan && c.plan.refresh && c.plan.refresh());
  bindToggle("setFolders", "folders", notifyFolders);
  bindToggle("setPlanShowAuto", "planShowAuto", () => c.plan && c.plan.refresh && c.plan.refresh());
  document.getElementById("setPlanDefaults").addEventListener("click", () => planDefaultsSheet(() => c.plan && c.plan.defaultsChanged && c.plan.defaultsChanged()));
  document.getElementById("setCompass").addEventListener("click", calibrateSheet);
  document.getElementById("setPois").addEventListener("click", () => openPoiPicker(c));
  const ls = document.getElementById("setLocSource");
  const lg = $("setLang");
  lg.value = getSettings().lang || "auto";
  lg.addEventListener("change", () => {
    setSetting("lang", lg.value);
    window.AndromedaI18n.setLang(lg.value === "auto" ? deviceLang() : lg.value);
  });
  ls.value = getSettings().locSource || "gps";
  ls.addEventListener("change", () => { setSetting("locSource", ls.value); refreshGpsSource(); });
  for (const [id, key] of [["setRouteColHike", "routeColorHike"], ["setRouteColBike", "routeColorBike"]]) {
    const el = document.getElementById(id);
    el.value = getSettings()[key] === "mark" ? "mark" : "net";
    el.addEventListener("change", () => { setSetting(key, el.value); c.applyMapSettings(); });
  }
  const th = document.getElementById("setTheme");
  th.innerHTML = themeOptions();
  th.addEventListener("change", () => setSetting("theme", th.value));
  onSettingChange(k => { if (k === "theme") th.value = getSettings().theme || "day"; });

  const url = $("setManifest");
  url.value = s.manifestUrl;
  $("setManifestSave").addEventListener("click", async () => {
    const v = url.value.trim();
    if (!/^https:\/\/.+/.test(v)) { toast("Bitte eine https-Adresse angeben.", "error"); return; }
    setSetting("manifestUrl", v);
    try { await refreshManifest(); toast("Kartenquelle übernommen.", "success"); }
    catch (e) { toast("Quelle gespeichert, aber nicht erreichbar: " + e.message, "error"); }
  });
  $("setManifestReset").addEventListener("click", () => {
    url.value = DEFAULT_MANIFEST;
    setSetting("manifestUrl", DEFAULT_MANIFEST);
    toast("Standardquelle wiederhergestellt.");
  });
  $("setProfiles").addEventListener("click", openProfiles);
  $("moreSegments").addEventListener("click", openSegments);
  $("setTourhosts").addEventListener("click", hostsSheet);
  initBackup({ version: APP_VERSION });
  $("moreTpEdit").addEventListener("click", () => c.tpeditor.openMenu());

  // Über
  $("aboutVersion").textContent = APP_VERSION;
  initUpdate(APP_VERSION);

  // Touren: drei Reiter, der zuletzt gewählte bleibt
  const segs = [...document.querySelectorAll("#toursSeg button")];
  const showSeg = id => {
    segs.forEach(x => x.classList.toggle("active", x.dataset.seg === id));
    for (const x of segs) $("toursPane-" + x.dataset.seg).hidden = x.dataset.seg !== id;
    try { localStorage.setItem("ae.toursSeg", id); } catch {}
  };
  segs.forEach(b => b.addEventListener("click", () => showSeg(b.dataset.seg)));
  let seg = "routes";
  try { seg = localStorage.getItem("ae.toursSeg") || seg; } catch {}
  showSeg(segs.some(x => x.dataset.seg === seg) ? seg : "routes");
  document.querySelectorAll("[data-soon]").forEach(b =>
    b.addEventListener("click", () => comingSoon(b.dataset.soon)));
}

export { escapeHtml };

/* Ordner ein/aus: Listen neu zeichnen (sie hören auf Änderungen an den Ordnern) */
function notifyFolders() {
  try { localStorage.setItem("ae.folders", localStorage.getItem("ae.folders") || "{}"); } catch {}
  window.dispatchEvent(new Event("ae-folders"));
}

/* Kompass prüfen und kalibrieren: Live-Anzeige, Genauigkeit des
 * Magnetfeld-Sensors, Anleitung (Achter-Bewegung) und eine Korrektur in
 * Grad, falls der Kompass dauerhaft daneben liegt. */
function calibrateSheet() {
  const off = +getSettings().compassOffset || 0;
  let un = null;
  openSheet({
    title: "Kompass kalibrieren",
    html: `<div class="calib-dial">
        <svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="46" fill="none" stroke="var(--line)" stroke-width="3"/>
          <text x="50" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="var(--muted)">N</text>
          <g id="calibNeedle"><path d="M50 14 L57 50 L43 50 Z" fill="#e03131"/><path d="M50 86 L57 50 L43 50 Z" fill="#adb5bd"/></g></svg>
        <b id="calibDeg">?</b><span id="calibAcc" class="calib-acc">Kompass wird gestartet …</span>
      </div>
      <ol class="calib-steps">
        <li>Weg von Metall, Autos und Lautsprechern gehen (Handyhüllen mit Magnet abnehmen).</li>
        <li>Das Handy einige Male in Form einer liegenden 8 durch die Luft bewegen und dabei drehen und kippen.</li>
        <li>Bis die Genauigkeit „gut“ zeigt.</li>
      </ol>
      <label class="field"><span>Korrektur (falls der Kompass trotzdem daneben liegt)</span>
        <span class="calib-offset"><input type="range" id="calibOff" min="-30" max="30" step="1" value="${off}"><b id="calibOffVal">${off > 0 ? "+" : ""}${off}°</b></span></label>
      <p class="muted">Prüfen: Das Handy auf etwas mit bekannter Richtung richten, z. B. eine gerade Straße auf der Karte.</p>`,
    actions: [{ label: "Fertig", primary: true, onClick: closeSheet }],
    onClose: () => { if (un) un(); un = null; },
  });
  const cls = a => (a >= 3 ? "good" : a === 2 ? "mid" : "bad");
  un = onCompass(h => {
    const n = document.getElementById("calibNeedle");
    if (!n) return;
    n.setAttribute("transform", `rotate(${-h.heading} 50 50)`);
    document.getElementById("calibDeg").textContent = `${Math.round(h.heading)}°`;
    const acc = document.getElementById("calibAcc");
    const a = h.accuracy == null ? 2 : h.accuracy;
    acc.textContent = `Genauigkeit: ${ACCURACY_TEXT[Math.max(0, Math.min(3, a))]}${h.accDeg ? ` (± ${Math.round(h.accDeg)}°)` : ""}`;
    acc.className = "calib-acc " + cls(a);
  });
  const r = document.getElementById("calibOff");
  r.addEventListener("input", () => {
    const v = +r.value;
    document.getElementById("calibOffVal").textContent = `${v > 0 ? "+" : ""}${v}°`;
    setSetting("compassOffset", v);
  });
  setTimeout(() => {
    const acc = document.getElementById("calibAcc");
    if (acc && /^(Kompass wird|Starting compass)/.test(acc.textContent)) acc.textContent = "Kein Kompass gefunden.";
  }, 4000);
}

/* Einstellungen → Tourhoster: wohin TourPacks hochgeladen werden */
function hostsSheet() {
  const sel = selectedHost();
  openSheet({
    title: "Tourhoster",
    html: `<p class="muted">Beim markierten Tourhoster wird nach Touren gesucht, beim Hochladen ist er vorausgewählt.</p>
      <div class="set-group">${listHosts().map(h => `<label class="set-row"><input type="radio" name="tphost" value="${escapeHtml(h.id)}"${h.id === sel.id ? " checked" : ""}>
        <span class="set-text">${escapeHtml(h.name)}<small>${escapeHtml(hostOf(h.url))}${h.builtin ? " · Standard" : ""}</small></span>
        ${h.builtin ? "" : `<button type="button" class="btn ico" data-del="${escapeHtml(h.id)}" aria-label="Entfernen">✕</button>`}</label>`).join("")}</div>
      <h3 class="sheet-h">Weiteren Tourhoster eintragen</h3>
      <label class="field"><span>Name</span><input type="text" id="hostName" maxlength="60"></label>
      <label class="field"><span>Adresse</span><input type="url" id="hostUrl" placeholder="https://…" autocomplete="off" spellcheck="false"></label>
      <p class="muted" style="font-size:12.5px">Der Tourhoster muss die TourPack-Schnittstelle von Andromeda-Explorer anbieten (Upload unter /upload).</p>`,
    actions: [
      { label: "Schließen", onClick: closeSheet },
      { label: "Eintragen", primary: true, onClick: () => {
        const url = document.getElementById("hostUrl").value.trim();
        if (!url) { toast("Bitte eine Adresse eingeben.", "error"); return; }
        try { const h = addHost(document.getElementById("hostName").value, url); selectHost(h.id); toast(`${h.name} eingetragen`, "success"); hostsSheet(); }
        catch (e) { toast(e.message, "error"); }
      } },
    ],
  });
  const body = document.getElementById("sheetBody");
  body.querySelectorAll('input[name="tphost"]').forEach(r => r.addEventListener("change", () => selectHost(r.value)));
  body.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", e => {
    e.preventDefault();
    removeHost(b.dataset.del);
    hostsSheet();
  }));
}
