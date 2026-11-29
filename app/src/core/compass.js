/* Kompass des Handys (Nav-Plugin: Rotationsvektor-Sensor, im Browser
 * deviceorientationabsolute). Läuft nur, solange jemand zuhört.
 * Mit der Korrektur aus der Kalibrierung (Einstellung compassOffset). */
import { Nav } from "andromeda-native";
import { getSettings } from "./settings.js";

const listeners = new Set();
let last = null;        // { heading, accuracy, accDeg }
let running = false;
let handle = null;

function onHeading(e) {
  if (!e || e.heading == null || !isFinite(e.heading)) return;
  const off = +getSettings().compassOffset || 0;
  last = { heading: ((e.heading + off) % 360 + 360) % 360, raw: e.heading, accuracy: e.accuracy, accDeg: e.accDeg ?? null };
  listeners.forEach(fn => { try { fn(last); } catch {} });
}

export function lastHeading() { return last; }

/* fn(heading) bei jeder Änderung; Rückgabe: abmelden */
export function onCompass(fn) {
  listeners.add(fn);
  if (!running) {
    running = true;
    if (!handle) handle = Nav.addListener("heading", onHeading).catch(() => null);
    Nav.startCompass().catch(() => { running = false; });
  }
  return () => {
    listeners.delete(fn);
    if (!listeners.size && running) {
      running = false;
      last = null;
      Nav.stopCompass().catch(() => {});
    }
  };
}

export const ACCURACY_TEXT = ["unzuverlässig, bitte kalibrieren", "schlecht, bitte kalibrieren", "mittel", "gut"];
