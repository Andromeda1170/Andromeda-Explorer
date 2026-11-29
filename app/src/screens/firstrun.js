/* ============================================================
 * Erster Start: Online-Karten sind aus. Frage, ob sie eingeschaltet
 * werden sollen; sonst die Offline-Karte für den aktuellen Standort
 * anbieten (Gebiet über die Position ermitteln).
 * ============================================================ */
import { openSheet, closeSheet, escapeHtml, fmtBytes, toast } from "../core/ui.js";
import { getSettings, setSetting } from "../core/settings.js";
import { lastPosition, onPosition } from "../core/location.js";
import { getManifest, refreshManifest, installedNames, packageSize, status, install } from "../core/packages.js";
import { tileNameFor } from "../core/tilemath.js";
import { uiLang } from "../core/i18n-start.js";

const KEY = "ae.firstRunDone";

export function firstRun(ctx) {
  try { if (localStorage.getItem(KEY)) return; } catch { return; }
  const done = () => { try { localStorage.setItem(KEY, "1"); } catch {} };
  if (installedNames().length) { done(); return; }          // bestehende Installation
  setTimeout(() => {
    openSheet({
      title: "Online-Karten einschalten?",
      html: `<p>Online-Karten werden bei Bedarf aus dem Internet geladen. Praktisch zum Umschauen, brauchen aber Datenvolumen und Empfang.</p>
        <p class="muted">Für Navigation, Planung und Suche ohne Netz ist eine Offline-Karte nötig. Online-Karten lassen sich jederzeit unter Einstellungen → Karte umschalten.</p>`,
      actions: [
        { label: "Nein", onClick: () => { done(); closeSheet(); offerOffline(ctx); } },
        { label: "Einschalten", primary: true, onClick: () => {
          done(); setSetting("onlineFallback", true); ctx.applyMapSettings(); closeSheet(); offerOffline(ctx);
        } },
      ],
    });
  }, 600);
}

/* Offline-Karte für den Standort anbieten */
async function offerOffline(ctx) {
  openSheet({ title: "Offline-Karte", html: `<p class="muted"><span class="spinner"></span> Standort und Kartenkatalog werden ermittelt …</p>`,
    actions: [{ label: "Später", onClick: closeSheet }] });
  const pos = lastPosition() || await new Promise(res => {
    const off = onPosition(p => { off(); res(p); });
    setTimeout(() => { off(); res(null); }, 12000);
  });
  let m = getManifest();
  if (!m) { try { m = await refreshManifest(); } catch {} }
  if (!document.getElementById("sheet").classList.contains("show")) return;   // inzwischen geschlossen
  const toTiles = { label: "Kartenübersicht", onClick: () => { closeSheet(); ctx.openSub("tiles"); } };
  if (!m) {
    openSheet({ title: "Offline-Karte", html: `<p>Der Kartenkatalog ist ohne Internet nicht erreichbar. Offline-Karten gibt es unter Mehr → Offline-Karten.</p>`,
      actions: [{ label: "OK", primary: true, onClick: closeSheet }] });
    return;
  }
  const name = pos ? tileNameFor(pos.lon, pos.lat) : null;
  if (!name || !m.tiles[name]) {
    openSheet({ title: "Offline-Karte", html: `<p>${pos ? "Für den aktuellen Standort gibt es keine Offline-Karte." : "Der Standort ist nicht bekannt."} Alle verfügbaren Gebiete zeigt die Kartenübersicht.</p>`,
      actions: [{ label: "Später", onClick: closeSheet }, { ...toTiles, primary: true }] });
    return;
  }
  const label = m.tiles[name].label?.[uiLang()] || name;
  if (status(name) === "installed") { closeSheet(); return; }
  openSheet({
    title: "Offline-Karte laden?",
    html: `<p>Gebiet am aktuellen Standort: <b>${escapeHtml(label)}</b> (${escapeHtml(name)}), ${fmtBytes(packageSize(name))}.</p>
      <p class="muted">Enthält Karte, Höhendaten, Wanderwege, Suche und Routing für dieses 5°-Feld. WLAN-Verbindung oder unlimitierte mobile Daten sind empfehlenswert.</p>`,
    actions: [
      { label: "Später", onClick: closeSheet },
      { label: "Herunterladen", primary: true, onClick: () => {
        closeSheet();
        install(name)
          .then(() => toast(`Karte ${label} ist installiert.`, "success"))
          .catch(e => toast(`Download: ${e.message}`, /Abgebrochen/.test(e.message) ? "" : "error"));
        toast(`${label} wird geladen. Fortschritt unter Mehr → Offline-Karten.`);
      } },
    ],
  });
}
