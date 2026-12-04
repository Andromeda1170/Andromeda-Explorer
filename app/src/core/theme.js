/* Darstellung: Tag (Standard), Nacht oder nach Tageszeit.
 *
 * Nacht: dunkle Oberfläche (CSS-Variablen unter body.night) und eine
 * abgedunkelte Karte (Filter auf der Kartenfläche, dadurch bleiben die
 * eigenen Linien und Ebenen erhalten). „Nach Tageszeit“ schaltet um,
 * wenn die Sonne an der eigenen Position (sonst Kartenmitte) mehr als 4°
 * unter dem Horizont steht, und prüft das jede Minute. */
import { getSettings, onSettingChange } from "./settings.js";
import { lastPosition } from "./location.js";

export const THEMES = [
  { v: "day", label: "Tag" },
  { v: "night", label: "Nacht" },
  { v: "auto", label: "Nach Tageszeit (Sonnenstand)" },
];
export function themeOptions() {
  const cur = getSettings().theme || "day";
  return THEMES.map(t => `<option value="${t.v}"${t.v === cur ? " selected" : ""}>${t.label}</option>`).join("");
}

/* Sonnenhöhe in Grad (vereinfachte Formel, auf ±1° genau) */
export function sunElevation(lat, lon, date = new Date()) {
  const rad = Math.PI / 180;
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * rad;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 0.0000004 * n) * rad;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)) / rad;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
  const H = ((gmst * 15 + lon - ra) % 360) * rad;
  const el = Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(H));
  return el / rad;
}

let getCenter = () => null;
let current = null;
let mapRef = null;

/* Schummerung: Im Nachtmodus wird die ganze Kartenfläche per CSS-Filter
 * invertiert. Damit Berge danach nicht wie Täler aussehen, werden Schatten-
 * und Lichtfarbe vorher vertauscht (Schatten hell, Licht mittelgrau); nach
 * dem Invertieren ergibt das dunkle Schatten und hellere Lichtseiten. */
const HILLSHADE = {
  day:   { "hillshade-shadow-color": "#4a4a4a", "hillshade-highlight-color": "#ffffff", "hillshade-accent-color": "#000000" },
  night: { "hillshade-shadow-color": "#ffffff", "hillshade-highlight-color": "#a0a0a0", "hillshade-accent-color": "#ffffff" },
};

function applyHillshade() {
  const map = mapRef;
  if (!map || !map.getLayer || !map.getLayer("hillshade")) return;
  const colors = HILLSHADE[current ? "night" : "day"];
  for (const [prop, val] of Object.entries(colors)) {
    if (map.getPaintProperty("hillshade", prop) !== val) map.setPaintProperty("hillshade", prop, val);
  }
}

function isNight() {
  const mode = getSettings().theme || "day";
  if (mode === "night") return true;
  if (mode !== "auto") return false;
  const p = lastPosition() || getCenter();
  const lat = p ? p.lat : 47.5, lon = p ? (p.lon ?? p.lng) : 14.5;
  return sunElevation(lat, lon) < -4;
}

export function applyTheme() {
  const night = isNight();
  if (night === current) return;
  current = night;
  document.body.classList.toggle("night", night);
  window.dispatchEvent(new Event("darkmodechange"));     // Höhenprofile neu zeichnen
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", night ? "#15191e" : "#ffffff");
  applyHillshade();
}

export function initTheme(map) {
  if (map) {
    mapRef = map;
    getCenter = () => { const c = map.getCenter(); return { lat: c.lat, lon: c.lng }; };
    // Kartenstil wird bei Einstellungsänderungen neu gesetzt: Farben dann erneut anwenden
    map.on("styledata", applyHillshade);
  }
  applyTheme();
  onSettingChange(key => { if (key === "theme") applyTheme(); });
  setInterval(applyTheme, 60000);
}
