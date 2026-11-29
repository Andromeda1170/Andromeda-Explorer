/* Bildschirmtastatur: Eingabefelder nicht verdecken.
 *
 * Ab Android 15 reicht die App bis unter die Systemleisten, und das Fenster
 * wird für die Tastatur nicht mehr kleiner – sie legt sich über Blätter und
 * Formulare. Das Nav-Plugin meldet, wie weit sie die Ansicht verdeckt
 * (Ereignis „keyboard“); daraus wird die CSS-Variable --kb. Blätter rutschen
 * um --kb nach oben, Seiten bekommen unten so viel Platz, und das Feld mit
 * dem Fokus wird in den sichtbaren Bereich geschoben.
 * Im Browser (Entwicklung) dasselbe über visualViewport. */
import { Capacitor } from "@capacitor/core";
import { Nav } from "andromeda-native";

let kb = 0;

function apply(h) {
  h = Math.max(0, Math.round(h || 0));
  if (h < 40) h = 0;                       // Vorschlagsleiste o. Ä., keine Tastatur
  if (h === kb) return;
  kb = h;
  document.documentElement.style.setProperty("--kb", `${h}px`);
  document.body.classList.toggle("kb-open", h > 0);
  if (h > 0) setTimeout(reveal, 60);
}

/* Fokussiertes Feld sichtbar machen (im Blatt bzw. auf der Seite) */
function reveal() {
  const el = document.activeElement;
  if (!el || !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
  const r = el.getBoundingClientRect();
  const visibleBottom = window.innerHeight - kb - 12;
  if (r.bottom > visibleBottom || r.top < 0) el.scrollIntoView({ block: "center", behavior: "smooth" });
}

export function keyboardHeight() { return kb; }

export function initKeyboard() {
  document.addEventListener("focusin", () => { if (kb) setTimeout(reveal, 60); });
  if (Capacitor.isNativePlatform()) {
    Nav.addListener("keyboard", e => apply(e && e.height)).catch(() => {});
    return;
  }
  const vv = window.visualViewport;
  if (!vv) return;
  const upd = () => apply(window.innerHeight - vv.height - vv.offsetTop);
  vv.addEventListener("resize", upd);
  vv.addEventListener("scroll", upd);
}
