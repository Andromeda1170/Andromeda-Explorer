/* ============================================================
 * Spendenhinweis nach jedem erfolgreichen Download eines Kartenpakets
 * (Ersteinrichtung, Herunterladen, Aktualisieren). Nicht während einer
 * Navigation oder Aufzeichnung. Ist gerade ein anderes Fenster offen,
 * erscheint der Hinweis, sobald es geschlossen ist.
 * ============================================================ */
import { $, openSheet, closeSheet } from "../core/ui.js";
import { isActive as navActive } from "./nav.js";
import { isRecording } from "../core/recorder.js";

export const DONATE_URL = "https://ko-fi.com/andromeda1170";

let pending = false;

function show() {
  pending = false;
  if (navActive() || isRecording()) return;
  openSheet({
    title: "Projekt unterstützen",
    html: `<p>Kartenpakete und Touren laufen auf einem privat finanzierten Server. Um die Entwicklungs- und Serverkosten zu decken, bin ich für jede Spende dankbar ♥️</p>
      <p><a href="${DONATE_URL}" id="donateLink">ko-fi.com/andromeda1170</a></p>`,
    actions: [
      { label: "Schließen", onClick: closeSheet },
      { label: "Spenden", primary: true, onClick: () => { closeSheet(); window.open(DONATE_URL, "_blank"); } },
    ],
  });
  const a = $("donateLink");
  if (a) a.addEventListener("click", e => { e.preventDefault(); closeSheet(); window.open(DONATE_URL, "_blank"); });
}

/* replace: das offene Fenster gehört zu diesem Download und darf ersetzt werden */
export function donateHint({ replace = false } = {}) {
  if (pending) return;                       // mehrere Downloads: nur ein Hinweis
  pending = true;
  const sheet = $("sheet");
  if (replace || !sheet.classList.contains("show")) { show(); return; }
  const obs = new MutationObserver(() => {
    if (sheet.classList.contains("show")) return;
    obs.disconnect();
    setTimeout(show, 300);                    // Schließen-Animation abwarten
  });
  obs.observe(sheet, { attributes: true, attributeFilter: ["class"] });
}
