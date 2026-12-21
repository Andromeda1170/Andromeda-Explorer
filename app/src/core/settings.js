/* Einstellungen der App (im WebView-Speicher des Geräts). */
const KEY = "ae.settings";
export const DEFAULT_MANIFEST = "https://andromeda-explorer.com/maps/manifest.json";

const DEFAULTS = {
  manifestUrl: DEFAULT_MANIFEST,   // Kartenquelle (erweiterte Einstellungen)
  mapUpdateHint: true,             // Hinweis auf der Karte, wenn es eine neuere Grundkarte gibt
  hillshade: true,                 // Schummerung aus den Höhendaten
  contours: true,                  // Höhenlinien (im Gerät aus den Höhendaten berechnet)
  trailsSac: true,                 // Wege nach SAC-Skala (Wege-Ebene)
  routesHike: true,                // Wanderrouten
  routesBike: false,               // Radrouten
  routesMtb: false,                // MTB-Routen
  routeColorHike: "net",           // Wanderwege: "net" = nach Bedeutung, "mark" = Farbe der Markierung
  routeColorBike: "net",           // Radwege: ebenso
  pois: true,                      // Hütten, Gipfel, Trinkwasser … (wie die Umgebungssuche)
  poiOff: null,                    // Kategorien, die auf der Karte fehlen (null = POI_DEFAULT_OFF)
  poiCatsV: 1,                     // Stand der Kategorienliste, als poiOff gespeichert wurde (poicats.js, POI_ADDED)
  houseNumbers: true,              // Hausnummern ab Zoom 17
  savedPlaces: true,               // gespeicherte Orte auf der Karte
  fastPlan: !(typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches),
                                   // Schnelles Planen: einfacher Tipp setzt einen Punkt (am Handy aus:
                                   // dort lange drücken, damit nichts aus Versehen dazukommt)
  locSource: "gps",                // "gps" = nur Satelliten, "fused" = GPS + WLAN/Mobilfunk/Sensoren (Android 12+)
  autoRecord: false,
  tourAgeWarn: true,               // vor dem Navigieren einer Tour, die älter als ein Jahr ist, die Aktualitätsprüfung anbieten
  planShowAuto: false,
  followRotate: true,              // Standort folgen: Karte nach dem Kompass drehen
  planDefaults: null,              // Standard-Planungsparameter: { fitness, options: { <Art>: {…} } }
  lang: "auto",                    // Sprache der Oberfläche: auto (Gerätesprache) | de | en
  theme: "day",                    // Darstellung: day | night | auto (nach Sonnenstand)
  nav: {},                         // Navigation je Sportart (siehe screens/nav.js)
  alongKm: 0.4,
  updateRemind: true,              // alle 30 Tage beim Start fragen, ob nach einer neuen App-Version gesucht werden soll                    // Suche entlang der Route: höchster Abstand zur Linie (km, bis 1)
};

/* Einstellungen aus einer Sicherung: nur bekannte Schlüssel mit passendem Typ.
 * Die Kartenquelle (manifestUrl) und die Tourhoster-Auswahl bleiben, wie sie
 * auf diesem Gerät sind: eine fremde Sicherung soll die App nicht unbemerkt
 * auf einen anderen Server umstellen können. */
const IMPORT_EXTRA = { compassOffset: 0, folders: null };
const IMPORT_SKIP = new Set(["manifestUrl", "tourHosts", "tourHostSel", "locSourceReset1"]);
export function importableSetting(k, v) {
  if (IMPORT_SKIP.has(k)) return false;
  const all = { ...DEFAULTS, ...IMPORT_EXTRA };
  if (!Object.prototype.hasOwnProperty.call(all, k)) return false;
  const d = all[k];
  if (d === null) return v === null || typeof v === "object";
  if (typeof d === "string") return typeof v === "string" && /^[a-z]{1,12}$/i.test(v);
  if (typeof d === "number") return typeof v === "number" && isFinite(v);
  if (typeof d === "boolean") return typeof v === "boolean";
  if (typeof d === "object") return !!v && typeof v === "object" && !Array.isArray(v);
  return false;
}

let cache = null;

export function getSettings() {
  if (!cache) {
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch {}
    cache = { ...DEFAULTS, ...stored };
    // Einmalig: Standortquelle auf „Nur GPS“ (früher gespeichertes „GPS + WLAN“ zurücksetzen)
    if (!cache.locSourceReset1) {
      cache.locSource = "gps";
      cache.locSourceReset1 = true;
      try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch {}
    }
  }
  return cache;
}

export function setSetting(key, value) {
  const s = getSettings();
  s[key] = value;
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {}
  listeners.forEach(fn => fn(key, value));
}

const listeners = new Set();
export function onSettingChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
