/* Hintergrund-GPS (Vordergrunddienst des Nav-Plugins) für Navigation und
 * Aufnahme gemeinsam: läuft, solange einer der beiden es braucht; das
 * kürzere Intervall gewinnt. Die Benachrichtigung gehört der Navigation,
 * sonst der Aufnahme. */
import { Nav } from "andromeda-native";
import { pauseLocation } from "./location.js";
import { getSettings } from "./settings.js";

const fused = () => getSettings().locSource === "fused";
/* Benachrichtigungstexte in der Sprache der Oberfläche */
const tx = s => (window.AndromedaI18n ? window.AndromedaI18n.text(s) : s);

const owners = new Map();     // "nav" | "rec" → { interval, title, text }
const PRIO = ["nav", "rec"];

function top() {
  for (const k of PRIO) if (owners.has(k)) return owners.get(k);
  return null;
}
function interval() {
  let iv = 10000;
  for (const o of owners.values()) iv = Math.min(iv, o.interval || 1000);
  return iv;
}

/* GPS anfordern (oder Einstellungen ändern); wirft, wenn der Standort fehlt */
export async function acquireGps(owner, { interval: iv = 1000, title = "", text = "" } = {}) {
  owners.set(owner, { interval: iv, title, text });
  pauseLocation(true);                    // kein zweites GPS daneben
  const t = top();
  try {
    await Nav.start({ title: tx(t.title), text: tx(t.text), interval: interval(), fused: fused() });
  } catch (e) {
    owners.delete(owner);
    if (!owners.size) pauseLocation(false);
    throw e;
  }
}

export function releaseGps(owner) {
  if (!owners.delete(owner)) return;
  if (!owners.size) {
    Nav.stop().catch(() => {});
    pauseLocation(false);
    return;
  }
  const t = top();
  Nav.start({ title: tx(t.title), text: tx(t.text), interval: interval(), fused: fused() }).catch(() => {});
}

/* Benachrichtigung: nur der wichtigste Nutzer schreibt hinein */
export function updateGpsNotice(owner, title, text) {
  const o = owners.get(owner);
  if (!o) return;
  if (title != null) o.title = title;
  if (text != null) o.text = text;
  if (top() !== o) return;
  Nav.update({ title: tx(o.title), text: tx(o.text) }).catch(() => {});
}

export function gpsOwners() { return [...owners.keys()]; }

/* Standortquelle geändert: laufenden Dienst umstellen */
export function refreshGpsSource() {
  const t = top();
  if (t) Nav.start({ title: tx(t.title), text: tx(t.text), interval: interval(), fused: fused() }).catch(() => {});
}
