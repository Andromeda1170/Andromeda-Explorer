/* ============================================================
 * Offline-Karte: MapLibre liest aus den installierten Kartenpaketen
 *
 * Statt einer Quelle pro Paket gibt es je ein Protokoll:
 *   aemap://{z}/{x}/{y}      Vektor-Grundkarte (Protomaps-Schema)
 *   aeterrain://{z}/{x}/{y}  Höhendaten (Terrarium) → Schummerung
 *   aetrails://{z}/{x}/{y}   Wege-Ebene: "trails" (SAC-Skala, aus den Segmenten),
 *                            "routes" (Wander-/Rad-/MTB-Routen mit Name und Zeichen),
 *                            "pois" (Hütten, Gipfel, Trinkwasser … wie die Umgebungssuche)
 *   aecontour://{z}/{x}/{y}  Höhenlinien, im Gerät aus den Höhendaten berechnet
 * Für jede angefragte Kachel wird das installierte Paket gesucht, das
 * sie abdeckt; die PMTiles-Datei wird über das native Plugin gelesen.
 * Fehlt ein Paket, bleibt die Kachel leer. Darunter liegt die grobe
 * Übersichtskarte (Länder, Grenzen, Namen), die fix in der App steckt.
 * ============================================================ */
import maplibregl from "maplibre-gl";
import { PMTiles } from "pmtiles";
import { layers, namedFlavor } from "@protomaps/basemaps";
import { Tiles } from "andromeda-native";
import { availableNames as installedNames, pathFor, onPackagesChange, hasKind } from "./packages.js";
import { tileBounds, xyzBounds, boundsIntersect } from "./tilemath.js";
import { uiLang } from "./i18n-start.js";
import { getSettings, setSetting } from "./settings.js";
import { toast } from "./ui.js";
import { contourTile, decodeTerrarium, CONTOUR_MINZOOM, CONTOUR_MAXZOOM } from "./contours.js";
import { drawOsmc, drawRefShield, imageData } from "./osmc.js";
import { drawPoiIcon, POI_DEFAULT_OFF, ICON_MAKERS, POI_ADDED, POI_CATS_VERSION, nightCompensate, nightCanvas, specExpression } from "./poicats.js";
import { mergeTiles } from "./mvtmerge.js";

/* ---------- PMTiles über das native Plugin ---------- */
function base64ToBuffer(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

class NativeSource {
  constructor(path) { this.path = path; }
  getKey() { return this.path; }
  async getBytes(offset, length) {
    const r = await Tiles.readRange({ path: this.path, offset, length });
    return { data: base64ToBuffer(r.data) };
  }
}

const archives = new Map();   // path → PMTiles
function archive(path) {
  let a = archives.get(path);
  if (!a) {
    a = new PMTiles(new NativeSource(path));
    archives.set(path, a);
  }
  return a;
}

const EMPTY = new Uint8Array(0).buffer;

class TileMissing extends Error {}

/* Lesefehler einmal sichtbar machen statt nur still ins Log */
const reported = new Set();
const KIND_LABEL = { map: "Karte", terrain: "Gelände", trails: "Wege" };
function reportReadError(name, kind, e) {
  console.warn("PMTiles", name, kind, e);
  const key = name + ":" + kind;
  if (reported.has(key)) return;
  reported.add(key);
  toast(`Offline-Karte ${name} (${KIND_LABEL[kind] || kind}) nicht lesbar: ${e && e.message || e}`, "warn");
}

/* Rohdaten einer Kachel aus dem passenden Paket, sonst null */
export async function readTileData(kind, z, x, y) {
  const b = xyzBounds(z, x, y);
  for (const name of installedNames()) {
    if (!hasKind(name, kind)) continue;
    const tb = tileBounds(name);
    if (!tb || !boundsIntersect(b, tb)) continue;
    try {
      const r = await archive(pathFor(name, kind)).getZxy(z, x, y);
      if (r && r.data && r.data.byteLength) return r.data;
    } catch (e) {
      reportReadError(name, kind, e);
    }
  }
  return null;
}

/* Vektorkachel aus ALLEN Paketen, die sie berühren, zusammengefügt.
 * Jedes Paket ist auf seine 5°-Kachel zugeschnitten; beim Herauszoomen
 * reicht eine Kachel über mehrere Pakete, aus nur einem gelesen fehlte der
 * Rest (scharfe Kante mitten in der Karte). */
export async function readVectorTile(kind, z, x, y) {
  const b = xyzBounds(z, x, y);
  const names = installedNames().filter(n => {
    if (!hasKind(n, kind)) return false;
    const tb = tileBounds(n);
    return tb && boundsIntersect(b, tb);
  });
  const parts = await Promise.all(names.map(async name => {
    try {
      const r = await archive(pathFor(name, kind)).getZxy(z, x, y);
      return r && r.data && r.data.byteLength ? r.data : null;
    } catch (e) {
      reportReadError(name, kind, e);
      return null;
    }
  }));
  const got = parts.filter(Boolean);
  if (got.length <= 1) return got[0] || null;
  try {
    return mergeTiles(got);
  } catch (e) {
    console.warn("Kacheln zusammenfügen", kind, z, x, y, e);
    return got[0];
  }
}

function parseUrl(url) {
  const m = /^\w+:\/\/(\d+)\/(\d+)\/(\d+)/.exec(url);
  if (!m) throw new TileMissing("ungültige Kachel-URL");
  return [+m[1], +m[2], +m[3]];
}

/* ---------- Höhendaten für Höhenlinien (dekodiert, zwischengespeichert) ---------- */
const DEM_CACHE_MAX = 24;
const demCache = new Map();   // "z/x/y" → Promise<{size, data} | null>
function getDem(z, x, y) {
  const key = `${z}/${x}/${y}`;
  let p = demCache.get(key);
  if (p) {                                   // zuletzt benutzt → ans Ende
    demCache.delete(key);
    demCache.set(key, p);
    return p;
  }
  p = readTileData("terrain", z, x, y)
    .then(data => (data ? decodeTerrarium(data) : null))
    .catch(e => { console.warn("Höhendaten", key, e); return null; });
  demCache.set(key, p);
  while (demCache.size > DEM_CACHE_MAX) demCache.delete(demCache.keys().next().value);
  return p;
}

/* Höhe an einem Punkt aus den Höhendaten der Offline-Karte (Zoom 12,
 * bilinear); null, wo keine Höhendaten installiert sind. Für Aufnahmen:
 * viel ruhiger als die GPS-Höhe, gibt brauchbare Höhenmeter. */
export async function elevationAt(lon, lat) {
  const z = 12, n = 1 << z;
  const fx = (lon + 180) / 360 * n;
  const r = lat * Math.PI / 180;
  const fy = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n;
  const tx = Math.floor(fx), ty = Math.floor(fy);
  const dem = await getDem(z, tx, ty);
  if (!dem) return null;
  const S = dem.size;
  const px = Math.min(S - 1.001, Math.max(0, (fx - tx) * S - 0.5));
  const py = Math.min(S - 1.001, Math.max(0, (fy - ty) * S - 0.5));
  const x0 = Math.floor(px), y0 = Math.floor(py), ax = px - x0, ay = py - y0;
  const at = (x, y) => dem.data[y * S + x];
  const v = at(x0, y0) * (1 - ax) * (1 - ay) + at(x0 + 1, y0) * ax * (1 - ay)
    + at(x0, y0 + 1) * (1 - ax) * ay + at(x0 + 1, y0 + 1) * ax * ay;
  return isFinite(v) && v > -500 ? v : null;
}

onPackagesChange(() => {          // nach Update/Löschen neu öffnen
  archives.clear();
  demCache.clear();
});

let protocolsAdded = false;
function addProtocols() {
  if (protocolsAdded) return;
  protocolsAdded = true;
  maplibregl.addProtocol("aemap", async params => {
    const [z, x, y] = parseUrl(params.url);
    return { data: (await readVectorTile("map", z, x, y)) || EMPTY };   // leere Vektorkachel ist erlaubt
  });
  maplibregl.addProtocol("aetrails", async params => {
    const [z, x, y] = parseUrl(params.url);
    return { data: (await readVectorTile("trails", z, x, y)) || EMPTY };
  });
  maplibregl.addProtocol("aeterrain", async params => {
    const [z, x, y] = parseUrl(params.url);
    const data = await readTileData("terrain", z, x, y);
    if (!data) throw new TileMissing("keine Höhendaten");     // Rasterkachel: Fehler = Lücke
    return { data };
  });
  // Höhenlinien kosten Rechenzeit: fertige Kacheln merken (Karte hin und her schieben)
  const contourCache = new Map();
  onPackagesChange(() => contourCache.clear());
  maplibregl.addProtocol("aecontour", async params => {
    const [z, x, y] = parseUrl(params.url);
    if (z < CONTOUR_MINZOOM) return { data: EMPTY };
    const key = `${z}/${x}/${y}`;
    let data = contourCache.get(key);
    if (data) { contourCache.delete(key); contourCache.set(key, data); return { data: data.slice(0) }; }
    data = await contourTile(getDem, z, x, y);
    if (data && data.byteLength != null) {
      contourCache.set(key, data.slice ? data.slice(0) : data);
      if (contourCache.size > 160) contourCache.delete(contourCache.keys().next().value);
    }
    return { data };
  });
}

/* ---------- Stil ---------- */
function assetBase() {
  // https://localhost/ in der App, http://localhost:5173/ beim Entwickeln
  return location.href.replace(/[#?].*$/, "").replace(/[^/]*$/, "");
}

export const ATTRIBUTION =
  '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · ' +
  '<a href="https://protomaps.com">Protomaps</a> · ' +
  '<a href="https://mapterhorn.com/attribution">Mapterhorn</a>';

/* Farben (auch für die Legende im Ebenen-Menü)
 * SAC wie die österreichischen Wegweiser: blau leicht, rot mittel, schwarz schwierig.
 * Routen als durchscheinende Bänder in eigenen Farben darüber. */
export const COLORS = {
  sac: { 1: "#1971c2", 2: "#e03131", 3: "#a51d2d", 4: "#212529", 5: "#000000", 6: "#000000" },
  // je Netz ein eigener Farbton (nicht nur heller/dunkler), dazu breiter je wichtiger
  hike: { 4: "#5f3dc4", 3: "#5f3dc4", 2: "#c2255c", 1: "#f06595" },
  bike: { 4: "#0b7285", 3: "#0b7285", 2: "#2b8a3e", 1: "#74b816" },
  mtb: "#e8590c",
  contour: "#a0784f",
};

/* SAC-Farben als Ausdruck. Nachts wird die Karte per Filter umgekehrt
 * (Schwarz würde weiß, Blau hellblau). Darum werden die Farben nachts vorab
 * umgerechnet, damit sie wie am Tag aussehen, und alle Wege bekommen nachts
 * einen hellen Rand (Ebene sac-casing), sonst gehen sie im Dunkel unter. */
const SAC_NIGHT_CASING = "#b4b9be";
function sacColorExpr(night) {
  const c = k => (night ? nightCompensate(COLORS.sac[k]) : COLORS.sac[k]);
  return ["match", num("sac"), 1, c(1), 2, c(2), 3, c(3), 4, c(4), 5, c(5), c(6)];
}
const isNight = () => typeof document !== "undefined" && document.body.classList.contains("night");

function refShield(id) {
  const fill = { hike: COLORS.hike[3], bike: COLORS.bike[3], mtb: COLORS.mtb }[id.slice(4)] || "#495057";
  return nightCanvas(drawRefShield(fill, 48, 36));
}

/* Ebenen-Gruppen: Einstellung → Layer-IDs */
export const LAYER_GROUPS = {
  hillshade: ["hillshade"],
  contours: ["contour-line", "contour-label"],
  trailsSac: ["sac-solid", "sac-dashed", "via-ferrata", "sac-solid-over", "sac-dashed-over"],
  routesHike: ["route-hike", "shield-hike-osmc", "shield-hike-ref"],
  routesBike: ["route-bike", "shield-bike"],
  routesMtb: ["route-mtb", "shield-mtb"],
  pois: ["poi"],
  houseNumbers: ["addr-num"],
};
export const ROUTE_LAYERS = ["route-hike", "route-bike", "route-mtb"];
export const TRAIL_LAYERS = ["sac-solid", "sac-dashed", "via-ferrata", "trail-blocked", "trail-bikeonly"];

/* Zu Fuß gesperrte Wege (acc 1). Ist das Rad ausdrücklich erlaubt (bk 1), ist es
 * eine MTB-Strecke. Ältere Wege-Ebenen haben kein bk: dort gilt eine MTB-Skala
 * als Hinweis auf eine Radstrecke. */
const BIKE_ONLY = ["all", ["==", ["coalesce", ["get", "acc"], 0], 1],
  ["case", ["has", "bk"], ["==", ["get", "bk"], 1], [">", ["coalesce", ["get", "mtbs"], 0], 0]]];
const BLOCKED = ["all", ["==", ["coalesce", ["get", "acc"], 0], 1], ["!", BIKE_ONLY]];
export function isBikeOnly(p) {
  if (!p || p.acc !== 1) return false;
  return p.bk != null ? p.bk === 1 : (p.mtbs || 0) > 0;
}
export const POI_LAYERS = ["poi"];

const num = k => ["coalesce", ["get", k], 0];
/* Wege mit access=no|private: Protomaps legt sie erst ab Zoom 15 in die Karte,
 * unsere Grundkarte endet bei 14 → kommen aus der Wege-Ebene (prv=1). Gezeichnet
 * wie die öffentlichen Gegenstücke, aber grau und schmäler, und unter den
 * öffentlichen Straßen (an Einmündungen sonst über Landes- und Bundesstraßen). */
const PRV = ["all", ["==", num("prv"), 1], ["!=", num("acc"), 1]];
const PRV_PATHS = ["path", "footway", "bridleway", "steps", "cycleway"];
const hwIn = list => ["in", ["get", "hw"], ["literal", list]];
const PRV_ROAD = ["all", PRV, ["!", hwIn([...PRV_PATHS, "track"])]];
const PRV_TRACK = ["all", PRV, hwIn(["track"])];
const PRV_PATH = ["all", PRV, hwIn(PRV_PATHS)];

/* Farbe der Wander-/Radwege: nach Bedeutung (Netz) oder nach Markierung
 * (Hauptfarbe des Wegzeichens osmc:symbol, z. B. red:white:red_bar → rot;
 * ohne Zeichen bleibt die Farbe nach Bedeutung) */
const netColorOf = c => ["match", num("net"), 4, c[4], 3, c[3], 2, c[2], c[1]];
/* Routenbänder deckend, aber aufgehellt (wie früher mit Durchsichtigkeit):
 * durchscheinende Linien wurden in Kurven und wo sich Routen überlagern dunkler.
 * Den Weg darunter zeigen die Ebenen sac-*-over halbdurchsichtig darüber. */
function bandTint(hex, a = 0.65, bg = [236, 236, 232]) {
  const v = parseInt(hex.slice(1), 16), c = [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  return "#" + c.map((x, i) => Math.round(x * a + bg[i] * (1 - a)).toString(16).padStart(2, "0")).join("");
}
const tintAll = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, bandTint(v)]));
const BAND = { hike: tintAll(COLORS.hike), bike: tintAll(COLORS.bike), mtb: bandTint(COLORS.mtb) };
const MARK_COLORS = tintAll({ black: "#343a40", blue: "#1c63c4", brown: "#8b4513", gray: "#6c757d", grey: "#6c757d", green: "#2b8a3e",
  orange: "#f76707", purple: "#7b2cbf", red: "#d0021b", yellow: "#e0a800" });
const markName = e => ["match", ["downcase", e], ...Object.entries(MARK_COLORS).flat(), ""];
function markColor(fallback) {
  const v = n => ["var", n];
  const after = (str, i) => ["case", [">=", v(i), 0], ["slice", v(str), ["+", v(i), 1]], ""];
  return ["let", "s", ["to-string", ["coalesce", ["get", "osmc"], ""]],
    ["let", "i1", ["index-of", ":", v("s")],
      ["let", "way", ["case", [">=", v("i1"), 0], ["slice", v("s"), 0, v("i1")], v("s")], "rest", after("s", "i1"),
        ["let", "i2", ["index-of", ":", v("rest")],
          ["let", "fgp", after("rest", "i2"),
            ["let", "i3", ["index-of", "_", v("fgp")],
              ["let", "c1", markName(["case", [">=", v("i3"), 0], ["slice", v("fgp"), 0, v("i3")], ""]), "c2", markName(v("way")),
                ["case", ["!=", v("c1"), ""], ["to-color", v("c1")], ["!=", v("c2"), ""], ["to-color", v("c2")], ["to-color", fallback]]]]]]]]];
}
export function routeLineColor(t, mode) {
  const base = netColorOf(t === "bike" ? BAND.bike : BAND.hike);
  return mode === "mark" ? markColor(base) : base;
}

/* Felswand: Linie mit Zacken zur tieferen Seite (OSM: rechts der Wegrichtung,
 * im Linienmuster unten) */
function cliffPattern() {
  const W = 20, Hh = 16;
  const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(W, Hh) : Object.assign(document.createElement("canvas"), { width: W, height: Hh });
  const g = c.getContext("2d");
  g.fillStyle = "#6b4f3a";
  g.fillRect(0, 5, W, 3);
  g.beginPath(); g.moveTo(5, 8); g.lineTo(10, 15); g.lineTo(15, 8); g.closePath(); g.fill();
  return g.getImageData(0, 0, W, Hh);
}

/* Punkte, deren Namen erst ganz nah stehen */
const MINOR_POIS = ["parking", "bicycle_parking", "bus_stop", "tram_stop", "bench", "toilets", "wayside", "playground", "atm", "charging",
  "drinking_water", "picnic", "bbq", "shelter", "defibrillator", "emergency_phone", "bicycle", "fuel"];

/* Eigene Auswahl von früher: neu dazugekommene Kategorien mit Standard „aus“
 * ebenfalls ausblenden (sonst wären sie bei diesen Nutzern alle an) */
export function migratePoiOff() {
  const s = getSettings();
  const v = +s.poiCatsV || 1;
  if (v >= POI_CATS_VERSION) return;
  if (Array.isArray(s.poiOff)) {
    const off = new Set(s.poiOff);
    for (let k = v + 1; k <= POI_CATS_VERSION; k++)
      for (const id of POI_ADDED[k] || []) if (POI_DEFAULT_OFF.includes(id)) off.add(id);
    setSetting("poiOff", [...off]);
  }
  setSetting("poiCatsV", POI_CATS_VERSION);
}

/* POI-Filter: ab ihrer Zoomstufe, ohne die abgewählten Kategorien */
export function hiddenPois(s = getSettings()) {
  return Array.isArray(s.poiOff) ? s.poiOff : POI_DEFAULT_OFF;
}
function poiFilter(s) {
  const off = hiddenPois(s);
  const z = [">=", ["zoom"], ["get", "mz"]];
  return off.length ? ["all", z, ["!", ["in", ["get", "cat"], ["literal", off]]]] : z;
}
const vis = on => (on ? "visible" : "none");

function overlayLayers(s) {
  const T = { source: "trails", "source-layer": "trails" };
  const R = { source: "trails", "source-layer": "routes" };
  const isT = t => ["==", ["get", "t"], t];
  // national/international am breitesten, lokal am schmälsten
  const byNet = w => ["match", num("net"), 4, w, 3, w, 2, w * 0.8, w * 0.62];
  const routeWidth = ["interpolate", ["linear"], ["zoom"], 7, byNet(1.2), 10, byNet(2.1), 13, byNet(3.9), 16, byNet(6.2)];
  const ROUTE_OPACITY = 1;             // deckend (siehe bandTint), Wege darunter über sac-*-over
  const netColor = c => ["match", num("net"), 4, c[4], 3, c[3], 2, c[2], c[1]];
  // Schilder: aufrecht, entlang der Linie verteilt
  const shield = (id, filter, group, extra) => ({
    id, type: "symbol", ...R, minzoom: 12, filter,
    layout: {
      visibility: vis(s[group]),
      "symbol-placement": "line",
      "symbol-spacing": 280,
      "icon-rotation-alignment": "viewport",
      "text-rotation-alignment": "viewport",
      "text-font": ["Noto Sans Medium"],
      "text-size": 10.5,
      "text-field": ["coalesce", ["get", "ref"], ""],
      "text-padding": 2,
      ...extra.layout,
    },
    paint: extra.paint,
  });
  const sacColor = sacColorExpr(false);
  const sacWidth = ["interpolate", ["linear"], ["zoom"], 11, 0.8, 13, 1.6, 16, 2.8];
  // über Routenbändern schmäler und fast deckend: SAC-Farbe in der Mitte, Routenfarbe als Rand
  const sacOverWidth = ["interpolate", ["linear"], ["zoom"], 11, 0.5, 13, 1, 16, 1.7];
  const round = { "line-cap": "round", "line-join": "round" };
  return {
    // Privatwege: auf Höhe der Protomaps-Pfade, unter allen öffentlichen Straßen
    prv: privateWayLayers(T),
    // unter allen Beschriftungen
    lines: [
      {
        // Forstweg in schlechtem Zustand (tracktype grade4/5, smoothness very_bad
        // und schlechter): ohne braunen Rand — deckt die Grundkarte genau ab
        id: "track-poor-cover", type: "line", ...T, minzoom: 12,
        filter: ["all", ["==", ["get", "hw"], "track"], ["any", [">=", num("tt"), 4], [">", num("sm"), 0]]],
        layout: { "line-cap": "butt", "line-join": "round" },
        paint: { "line-color": "#f4f1ea", "line-opacity": ["case", WILD_TRACK, 0.85, 1],
          "line-width": ["interpolate", ["exponential", 1.5], ["zoom"], ...TRACK_CASING_W] },
      },
      {
        // schlecht: dünn gestrichelt
        id: "track-poor", type: "line", ...T, minzoom: 12,
        filter: ["all", ["==", ["get", "hw"], "track"], ["any", [">=", num("tt"), 4], [">", num("sm"), 0]], ["!", WILD_TRACK]],
        layout: { "line-join": "round" },
        paint: { "line-color": "#b9a888", "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.6, 16, 1.4, 18, 2.2],
          "line-dasharray": [3, 2] },
      },
      {
        // kaum mehr begehbar (verwachsen, Gatsch): nur noch blasse Punkte
        id: "track-wild", type: "line", ...T, minzoom: 13,
        filter: ["all", ["==", ["get", "hw"], "track"], WILD_TRACK],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#a8987a", "line-opacity": 0.8,
          "line-width": ["interpolate", ["linear"], ["zoom"], 13, 1, 16, 1.8, 18, 2.6], "line-dasharray": [0.1, 2.2] },
      },
      {
        // Felswände (natural=cliff), unter den Wegen
        id: "cliffs", type: "line", source: "trails", "source-layer": "cliffs", minzoom: 13,
        layout: { "line-join": "round" },
        paint: { "line-pattern": "cliff-teeth", "line-width": ["interpolate", ["linear"], ["zoom"], 13, 5, 16, 8] },
      },
      {
        // nur nachts: heller Rand um alle Wege mit SAC-Skala und Klettersteige
        id: "sac-casing", type: "line", ...T, minzoom: 11,
        filter: ["all", ["any", [">", num("sac"), 0], ["==", num("fer"), 1]], ["!=", num("acc"), 1]],
        layout: { ...round, visibility: "none" },
        paint: { "line-color": nightCompensate(SAC_NIGHT_CASING), "line-width": ["interpolate", ["linear"], ["zoom"], 11, 2.2, 13, 3.4, 16, 5] },
      },
      {
        id: "sac-solid", type: "line", ...T, minzoom: 11,
        filter: ["all", [">", num("sac"), 0], ["<", num("vis"), 4], ["!=", num("acc"), 1]],
        layout: { ...round, visibility: vis(s.trailsSac) },
        paint: { "line-color": sacColor, "line-width": sacWidth },
      },
      {
        // schlecht sichtbare Pfade gestrichelt
        id: "sac-dashed", type: "line", ...T, minzoom: 11,
        filter: ["all", [">", num("sac"), 0], [">=", num("vis"), 4], ["!=", num("acc"), 1]],
        layout: { "line-join": "round", visibility: vis(s.trailsSac) },
        paint: { "line-color": sacColor, "line-width": sacWidth, "line-dasharray": [2, 1.5] },
      },
      {
        // MTB-Strecken (Rad erlaubt, zu Fuß nicht): blau wie Radwege
        id: "trail-bikeonly-base", type: "line", ...T, minzoom: 12, filter: BIKE_ONLY,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#ffffff", "line-opacity": 0.9,
          "line-width": ["interpolate", ["exponential", 1.5], ["zoom"], 12, 1.2, 15, 2.6, 18, 5] },
      },
      {
        id: "trail-bikeonly", type: "line", ...T, minzoom: 12, filter: BIKE_ONLY,
        layout: { "line-join": "round" },
        paint: { "line-color": "#6d9bd3",
          "line-width": ["interpolate", ["exponential", 1.5], ["zoom"], 12, 0.9, 15, 1.7, 18, 3.2],
          "line-dasharray": [2.5, 1.4] },
      },
      {
        // Fahrtrichtung bei Einbahn-Strecken (ow: 1 = in Linienrichtung, 2 = dagegen)
        id: "trail-bikeonly-arrows", type: "symbol", ...T, minzoom: 14,
        filter: ["all", BIKE_ONLY, ["!=", num("ow"), 0]],
        layout: {
          "symbol-placement": "line", "symbol-spacing": 120, "icon-image": "bike-oneway",
          "icon-rotate": ["case", ["==", num("ow"), 2], 180, 0], "icon-rotation-alignment": "map",
          "icon-allow-overlap": true, "icon-ignore-placement": true,
          "icon-size": ["interpolate", ["linear"], ["zoom"], 14, 0.7, 17, 1],
        },
      },
      {
        // gesperrt (foot=no, bei Pfaden access=no|private): zurückhaltend grau,
        // darüber vereinzelt kleine Kreuzerl
        id: "trail-blocked-cover", type: "line", ...T, minzoom: 13, filter: BLOCKED,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#eeede6", "line-opacity": 0.9,
          "line-width": ["interpolate", ["exponential", 1.5], ["zoom"], 12, 1.2, 15, 2.2, 18, 4] },
      },
      {
        id: "trail-blocked", type: "line", ...T, minzoom: 13, filter: BLOCKED,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#9d9b94",
          "line-width": ["interpolate", ["exponential", 1.5], ["zoom"], 12, 0.6, 15, 1.1, 18, 2] },
      },
      {
        id: "trail-blocked-x", type: "symbol", ...T, minzoom: 14, filter: BLOCKED,
        layout: {
          "symbol-placement": "line", "symbol-spacing": 90, "icon-image": "blocked-x",
          "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true,
          "icon-size": ["interpolate", ["linear"], ["zoom"], 14, 0.7, 17, 1],
        },
      },
      {
        id: "via-ferrata", type: "line", ...T, minzoom: 11, filter: ["==", num("fer"), 1],
        layout: { visibility: vis(s.trailsSac) },
        paint: { "line-color": COLORS.sac[6], "line-width": sacWidth, "line-dasharray": [1, 1] },
      },
      // Routen (offizielle Wander- und Radwege) über den SAC-Linien, durchscheinend:
      // der Weg darunter bleibt teilweise sichtbar
      {
        id: "route-bike", type: "line", ...R, filter: isT("bike"),
        layout: { ...round, visibility: vis(s.routesBike) },
        paint: { "line-color": routeLineColor("bike"), "line-width": routeWidth, "line-opacity": ROUTE_OPACITY },
      },
      {
        id: "route-mtb", type: "line", ...R, filter: isT("mtb"),
        layout: { ...round, visibility: vis(s.routesMtb) },
        paint: { "line-color": BAND.mtb, "line-width": routeWidth, "line-opacity": ROUTE_OPACITY },
      },
      {
        id: "route-hike", type: "line", ...R, filter: isT("hike"),
        layout: { ...round, visibility: vis(s.routesHike) },
        paint: { "line-color": routeLineColor("hike"), "line-width": routeWidth, "line-opacity": ROUTE_OPACITY },
      },
      // Wege mit SAC-Skala noch einmal über den Routenbändern, schmäler: in der
      // Mitte die SAC-Farbe, rundherum bleibt die Farbe der Route sichtbar
      {
        id: "sac-solid-over", type: "line", ...T, minzoom: 11,
        filter: ["all", [">", num("sac"), 0], ["<", num("vis"), 4], ["!=", num("acc"), 1]],
        layout: { ...round, visibility: vis(s.trailsSac) },
        paint: { "line-color": sacColor, "line-width": sacOverWidth, "line-opacity": 0.9 },
      },
      {
        id: "sac-dashed-over", type: "line", ...T, minzoom: 11,
        filter: ["all", [">", num("sac"), 0], [">=", num("vis"), 4], ["!=", num("acc"), 1]],
        layout: { "line-join": "round", visibility: vis(s.trailsSac) },
        paint: { "line-color": sacColor, "line-width": sacOverWidth, "line-dasharray": [3.3, 2.5], "line-opacity": 0.9 },
      },
      // „Ganze Route anzeigen“: eine Relation hervorheben (Filter wird gesetzt)
      {
        id: "route-focus-casing", type: "line", ...R, filter: ["boolean", false],
        layout: round,
        paint: { "line-color": "#ffffff", "line-opacity": 0.85, "line-width": ["interpolate", ["linear"], ["zoom"], 7, 6, 13, 11, 16, 15] },
      },
      {
        id: "route-focus", type: "line", ...R, filter: ["boolean", false],
        layout: round,
        paint: { "line-color": COLORS.hike[3], "line-opacity": 0.85, "line-width": ["interpolate", ["linear"], ["zoom"], 7, 3, 13, 6, 16, 9] },
      },
    ],
    shields: [
      // Wanderrouten mit Markierung: Zeichen + Nummer daneben
      shield("shield-hike-osmc", ["all", isT("hike"), ["has", "osmc"]], "routesHike", {
        layout: {
          "icon-image": ["concat", "osmc:", ["get", "osmc"]],
          "icon-size": 1, "icon-anchor": "right",
          "text-anchor": "left", "text-offset": [0.25, 0],
        },
        paint: { "text-color": "#212529", "text-halo-color": "#ffffff", "text-halo-width": 1.4 },
      }),
      // sonst Nummer im farbigen Schild
      ...[["shield-hike-ref", "hike", "routesHike", COLORS.hike[3]],
        ["shield-bike", "bike", "routesBike", COLORS.bike[3]],
        ["shield-mtb", "mtb", "routesMtb", COLORS.mtb]].map(([id, t, group]) =>
        shield(id, ["all", isT(t), ["has", "ref"], ...(t === "hike" ? [["!", ["has", "osmc"]]] : [])], group, {
          layout: {
            "icon-image": `ref:${t}`,
            "icon-text-fit": "both",
            "icon-text-fit-padding": [1, 4, 1, 4],
          },
          paint: { "text-color": "#ffffff" },
        })),
    ],
    // POIs (eigene Ebene, ersetzt die POIs der Grundkarte): wichtige zuerst
    poi: {
      id: "poi", type: "symbol", source: "trails", "source-layer": "pois",
      filter: poiFilter(s),
      layout: {
        visibility: vis(s.pois),
        // Parkplätze und Toiletten: Münze für Gebühr (ja/nein), Uhr für Höchstparkdauer
        "icon-image": ["concat", "poi:", ["get", "cat"],
          ["case", ["==", ["get", "fee"], 1], "~f1", ["==", ["get", "fee"], 0], "~f0", ""],
          ["case", ["all", ["has", "ms"], ["!=", ["get", "ms"], "no"]], "~t", ""],
          // Ärzte: Allgemeinmedizin mit rotem Kreuz; Gotteshäuser nach Religion
          specExpression()],
        "icon-size": ["interpolate", ["linear"], ["zoom"], 11, 0.8, 15, 1],
        // Gipfel vor Hütten (ältere Wege-Ebenen hatten Hütten wichtiger)
        "symbol-sort-key": ["match", ["get", "cat"],
          "alpine_hut", ["max", ["get", "pr"], 22], "wilderness_hut", ["max", ["get", "pr"], 25],
          // Allgemeinmedizin vor anderen Ärzten (auf Touren am häufigsten gesucht)
          "doctors", ["case", ["==", specExpression(), "~gp"], ["-", ["get", "pr"], 6], ["get", "pr"]],
          ["get", "pr"]],
        // Namen: Hütten und Gipfel ab Zoom 12, Bahnhöfe usw. ab 15, Kleinkram
        // (Parkplatz, Haltestelle, Bank …) erst ab 17 – sonst verdrängen die
        // Namen bei Zoom 15–16 die Symbole anderer Punkte
        "text-field": ["step", ["zoom"],
          ["case", ["in", ["get", "cat"], ["literal", ["alpine_hut", "wilderness_hut", "peak"]]],
            ["coalesce", ["get", "name"], ""], ""],
          15, ["case", ["in", ["get", "cat"], ["literal", MINOR_POIS]], "", ["coalesce", ["get", "name"], ""]],
          17, ["coalesce", ["get", "name"], ""]],
        "text-font": ["Noto Sans Regular"],
        "text-size": 11,
        "text-anchor": "top",
        "text-offset": [0, 1.1],
        "text-max-width": 8,
        "text-optional": true,
        "text-padding": 2,
      },
      paint: { "text-color": "#2b2b2b", "text-halo-color": "#ffffff", "text-halo-width": 1.3 },
    },
    // Hausnummern: klein und grau, erst ganz nah (die Daten stecken in Zoom 14)
    addr: {
      id: "addr-num", type: "symbol", source: "trails", "source-layer": "addr", minzoom: 17,
      layout: {
        visibility: vis(s.houseNumbers),
        "text-field": ["get", "hn"],
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 17, 9.5, 19, 12],
        "text-padding": 1,
      },
      paint: { "text-color": "#6b6259", "text-halo-color": "rgba(255,255,255,0.85)", "text-halo-width": 1.1 },
    },
    contourLine: {
      id: "contour-line", type: "line", source: "contours", "source-layer": "contours",
      minzoom: CONTOUR_MINZOOM,
      layout: { "line-join": "round", visibility: vis(s.contours) },
      paint: {
        "line-color": COLORS.contour,
        "line-opacity": ["case", ["==", ["get", "major"], 1], 0.75, 0.45],
        "line-width": ["case", ["==", ["get", "major"], 1], 1.1, 0.6],
      },
    },
    contourLabel: {
      id: "contour-label", type: "symbol", source: "contours", "source-layer": "contours",
      minzoom: 12, filter: ["==", ["get", "major"], 1],
      layout: {
        visibility: vis(s.contours),
        "symbol-placement": "line",
        "symbol-spacing": 350,
        "text-field": ["to-string", ["get", "ele"]],
        "text-font": ["Noto Sans Regular"],
        "text-size": 10,
        "text-max-angle": 35,
        "text-padding": 4,
      },
      paint: { "text-color": "#8b5e34", "text-halo-color": "#ffffff", "text-halo-width": 1.3 },
    },
  };
}

/* Beschriftung: der Name vor Ort, wenn er in lateinischer Schrift ist (keine
 * deutschen Exonyme wie „Agram“), sonst eine lateinische Form. Protomaps
 * markiert Namen in anderer Schrift mit „script“ (fehlt = lateinisch) und
 * teilt zweisprachige Namen in name/name2. */
const NOT_LATIN = ["any", ["has", "script"], ["has", "pmap:script"]];
export const LATIN_NAME = ["case",
  ["!", NOT_LATIN], ["get", "name"],
  ["all", ["has", "name2"], ["!", ["has", "script2"]]], ["get", "name2"],
  ["coalesce", ["get", "name:sr-Latn"], ["get", "name:hr"], ["get", "name:bs"], ["get", "name:en"], ["get", "name:de"], ["get", "name"]],
];

/* Landes- und Bundeslandgrenzen: dezent, aber sichtbar (Protomaps-Ebene „boundaries“) */
function boundaryLayers() {
  const lvl = ["to-number", ["coalesce", ["get", "kind_detail"], ["get", "admin_level"], 4], 4];
  return [
    {
      id: "ae-boundary-state", type: "line", source: "protomaps", "source-layer": "boundaries", minzoom: 5,
      filter: ["all", [">", lvl, 2], ["<=", lvl, 4]],
      layout: { "line-join": "round" },
      paint: {
        "line-color": "#9c7fa8", "line-opacity": 0.55,
        "line-width": ["interpolate", ["linear"], ["zoom"], 5, 0.6, 10, 1.1, 14, 1.6],
        "line-dasharray": [3, 2],
      },
    },
    {
      id: "ae-boundary-country-halo", type: "line", source: "protomaps", "source-layer": "boundaries",
      filter: ["<=", lvl, 2],
      layout: { "line-join": "round" },
      paint: { "line-color": "#c9b3d3", "line-opacity": 0.35, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 2, 10, 5, 14, 7] },
    },
    {
      id: "ae-boundary-country", type: "line", source: "protomaps", "source-layer": "boundaries",
      filter: ["<=", lvl, 2],
      layout: { "line-join": "round" },
      paint: {
        "line-color": "#7d5a8c", "line-opacity": 0.7,
        "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.8, 10, 1.6, 14, 2.2],
        "line-dasharray": [4, 2, 1, 2],
      },
    },
  ];
}

/* Natur deutlicher als im Protomaps-Stil: dort sind Wald, Wiese und
 * Schutzgebiete dasselbe Grün (ganze Berge in Naturparks sehen bewaldet
 * aus). Hier: Wald kräftig grün, Wiese/Weide/Grasland (auch über der
 * Baumgrenze, natural=grassland/fell) hell gelbgrün, Gebüsch dazwischen,
 * Schutzgebiete nur als Umriss. Bäche und Flüsse breiter. */
const NAT_FOREST = ["forest", "wood"];
const NAT_GRASS = ["grass", "grassland", "meadow", "heath", "fell"];
const NAT_SCRUB = ["scrub"];
const NAT_PROTECTED = ["national_park", "nature_reserve", "protected_area"];
const NAT_ALL = [...NAT_FOREST, ...NAT_GRASS, ...NAT_SCRUB, ...NAT_PROTECTED];
const kindIn = list => ["in", ["get", "kind"], ["literal", list]];

function withoutNature(filter) {
  if (!filter) return ["!", kindIn(NAT_ALL)];
  // Filter im alten Format (["in", "kind", …]) nicht mit Ausdrücken mischen
  const expr = JSON.stringify(filter).includes('["get"');
  return expr ? ["all", filter, ["!", kindIn(NAT_ALL)]] : ["all", filter, ["!in", "kind", ...NAT_ALL]];
}

function natureLayers() {
  const fill = (id, kinds, color, minzoom = 0) => ({
    id, type: "fill", source: "protomaps", "source-layer": "landuse", minzoom,
    filter: kindIn(kinds), paint: { "fill-color": color },
  });
  return [
    fill("ae-nature-grass", NAT_GRASS, "#dcebbf"),
    fill("ae-nature-scrub", NAT_SCRUB, "#c8dba6"),
    fill("ae-nature-forest", NAT_FOREST, ["interpolate", ["linear"], ["zoom"], 6, "#bcd9ab", 12, "#a6cd92"]),
    {
      id: "ae-nature-protected", type: "line", source: "protomaps", "source-layer": "landuse", minzoom: 8,
      filter: kindIn(NAT_PROTECTED),
      paint: {
        "line-color": "#4f8f4f", "line-opacity": 0.55, "line-dasharray": [3, 2],
        "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.8, 14, 2],
      },
    },
  ];
}

/* Forstwege und Pfade unterscheidbar (im Protomaps-Stil beides dünne weiße
 * Striche): Forstweg etwas breiter, hell mit braunem Rand; Pfad schmal,
 * weiß mit rosaroter Strichelung. */
const RD_TRACK = ["track"];
const RD_PATH = ["path", "footway", "bridleway", "steps"];
const RD_CYCLE = ["cycleway"];
// Forstweg nur mehr Spuren: smoothness very_horrible/impassable oder grade5 im Gatsch
const WILD_TRACK = ["any", [">=", ["coalesce", ["get", "sm"], 0], 3],
  ["all", [">=", ["coalesce", ["get", "tt"], 0], 5], ["==", ["get", "surf"], "mud"]]];
const TRACK_CASING_W = [12, 1, 14, 1.9, 16, 3.3, 18, 6.4];
function privateWayLayers(T) {
  const round = { "line-cap": "round", "line-join": "round" };
  const zw = stops => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops];
  return [
    { id: "prv-road-casing", type: "line", ...T, minzoom: 13, filter: PRV_ROAD, layout: round,
      paint: { "line-color": "#d4d1cc", "line-width": zw([13, 1.1, 15, 2.6, 18, 7]) } },
    { id: "prv-road", type: "line", ...T, minzoom: 13, filter: PRV_ROAD, layout: round,
      paint: { "line-color": "#e9e7e3", "line-width": zw([13, 0.5, 15, 1.7, 18, 5.6]) } },
    { id: "prv-track-casing", type: "line", ...T, minzoom: 13, filter: PRV_TRACK, layout: round,
      paint: { "line-color": "#d2cdc3", "line-width": zw(TRACK_CASING_W) } },
    { id: "prv-track", type: "line", ...T, minzoom: 13, filter: PRV_TRACK, layout: round,
      paint: { "line-color": "#eeece7", "line-width": zw([12, 0.4, 14, 1, 16, 2.2, 18, 4.6]) } },
    { id: "prv-path-base", type: "line", ...T, minzoom: 13, filter: PRV_PATH, layout: round,
      paint: { "line-color": "#f2f1ee", "line-opacity": 0.8, "line-width": zw([13, 1.1, 15, 1.8, 18, 3.4]) } },
    { id: "prv-path", type: "line", ...T, minzoom: 13, filter: PRV_PATH, layout: { "line-join": "round" },
      paint: { "line-color": ["match", ["get", "hw"], "cycleway", "#a9b8c9", "#c4adb3"],
        "line-width": zw([13, 0.7, 15, 1.1, 18, 2]), "line-dasharray": [2.5, 1.6] } },
  ];
}

const detailIn = list => ["in", ["get", "kind_detail"], ["literal", list]];
function trackPathLayers() {
  const R = { type: "line", source: "protomaps", "source-layer": "roads" };
  const round = { "line-cap": "round", "line-join": "round" };
  const zw = stops => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops];
  return [
    { id: "ae-track-casing", ...R, minzoom: 12, filter: detailIn(RD_TRACK), layout: round,
      paint: { "line-color": "#cdbf9f", "line-width": zw(TRACK_CASING_W) } },
    { id: "ae-track", ...R, minzoom: 12, filter: detailIn(RD_TRACK), layout: round,
      paint: { "line-color": "#fbf8ef", "line-width": zw([12, 0.4, 14, 1, 16, 2.2, 18, 4.6]) } },
    { id: "ae-path-base", ...R, minzoom: 13, filter: detailIn(RD_PATH), layout: round,
      paint: { "line-color": "#ffffff", "line-opacity": 0.9, "line-width": zw([13, 1.2, 15, 2, 18, 3.8]) } },
    { id: "ae-path", ...R, minzoom: 13, filter: detailIn(RD_PATH),
      layout: { "line-join": "round" },
      paint: { "line-color": "#dc8ea2", "line-width": zw([13, 0.8, 15, 1.3, 18, 2.4]), "line-dasharray": [2.5, 1.6] } },
    // Radwege: wie Pfade, blau gestrichelt, etwas breiter
    { id: "ae-cycle-base", ...R, minzoom: 12, filter: detailIn(RD_CYCLE), layout: round,
      paint: { "line-color": "#ffffff", "line-opacity": 0.9, "line-width": zw([12, 1.2, 15, 2.6, 18, 5]) } },
    { id: "ae-cycle", ...R, minzoom: 12, filter: detailIn(RD_CYCLE),
      layout: { "line-join": "round" },
      paint: { "line-color": "#6d9bd3", "line-width": zw([12, 0.9, 15, 1.7, 18, 3.2]), "line-dasharray": [2.5, 1.4] } },
  ];
}

/* Straßenklassen dezent eingefärbt (für Radfahrer wichtig): Autobahn und
 * Schnellstraße zart orange, Bundesstraße (primary) hellgelb, Landesstraße
 * (secondary/tertiary) blassgelb bis fast weiß. Gemeindestraßen bleiben weiß. */
const ROAD_FILL = {
  motorway: "#f1c8a4", trunk: "#f4d4b5", primary: "#f6e2ae", secondary: "#f8edc8", tertiary: "#fbf6e2",
};
const ROAD_CASING = {
  motorway: "#d39f78", trunk: "#d8ac88", primary: "#d2bb80", secondary: "#d6c9a0", tertiary: "#d9d1b9",
};
function roadMatch(colors, fallback) {
  const m = ["match", ["get", "kind_detail"]];
  for (const [k, c] of Object.entries(colors)) m.push([k, k + "_link"], c);
  m.push(fallback);
  return m;
}
/* Farbe (Konstante oder Zoom-Verlauf) je Straßenklasse ersetzen; die
 * ursprüngliche Farbe bleibt für alle anderen Klassen */
function recolor(expr, colors) {
  if (typeof expr === "string") return roadMatch(colors, expr);
  if (Array.isArray(expr) && (expr[0] === "interpolate" || expr[0] === "interpolate-hcl" || expr[0] === "interpolate-lab")
      && JSON.stringify(expr[2]) === '["zoom"]') {
    const out = expr.slice(0, 3);
    for (let i = 3; i < expr.length; i += 2) {
      out.push(expr[i], typeof expr[i + 1] === "string" ? roadMatch(colors, expr[i + 1]) : expr[i + 1]);
    }
    return out;
  }
  if (Array.isArray(expr) && expr[0] === "step" && JSON.stringify(expr[1]) === '["zoom"]') {
    return expr.map((v, i) => (i >= 2 && i % 2 === 0 && typeof v === "string" ? roadMatch(colors, v) : v));
  }
  return expr;
}
const ROAD_CLASS_RE = /"(highway|major_road|medium_road|minor_road|motorway|trunk|primary|secondary|tertiary)"/;
function isClassRoad(l) {
  return l["source-layer"] === "roads" && l.type === "line"
    && !/rail|path|other|pier|runway|taxiway|aerial|ferry|ae-/.test(l.id)
    && ROAD_CLASS_RE.test(JSON.stringify(l.filter || ""))
    && l.paint && l.paint["line-color"] !== undefined;
}

const WATER_KIND = ["coalesce", ["get", "kind_detail"], ["get", "kind"], ""];
const waterW = (big, stream, small) => ["match", WATER_KIND, ["river", "canal"], big, "stream", stream, small];
const WATER_LINE_WIDTH = ["interpolate", ["exponential", 1.6], ["zoom"],
  8, waterW(0.7, 0, 0),
  11, waterW(1.7, 0.6, 0.4),
  13, waterW(2.8, 1.1, 0.7),
  15, waterW(4.8, 1.9, 1.1),
  18, waterW(10, 3.8, 2)];

function adjustNature(basemap) {
  const out = basemap.map(l => {
    if (l["source-layer"] === "landuse" && l.type === "fill") return { ...l, filter: withoutNature(l.filter) };
    if (l["source-layer"] === "water" && l.type === "line") {
      return { ...l, paint: { ...l.paint, "line-width": WATER_LINE_WIDTH } };
    }
    if (isClassRoad(l)) {
      const colors = /casing/.test(l.id) ? ROAD_CASING : ROAD_FILL;
      return { ...l, paint: { ...l.paint, "line-color": recolor(l.paint["line-color"], colors) } };
    }
    return l;
  });
  // unter alle Gewässer (und damit unter die Schummerung, die vor dem ersten
  // Gewässer eingefügt wird): Wald/Wiese dürfen weder Bäche noch Relief verdecken
  let at = out.findIndex(l => l["source-layer"] === "water" || /^water/.test(l.id));
  if (at < 0) at = out.findIndex(l => l.type !== "fill");
  out.splice(at < 0 ? out.length : at, 0, ...natureLayers());
  // Forstwege und Pfade dort, wo Protomaps die Pfade zeichnet (über allen
  // Flächen, unter den größeren Straßen). Nicht einfach vor die erste
  // Straßenebene: Pisten/Rollbahnen o. Ä. liegen im Stil schon vor den Flächen.
  const orig = basemap;
  const isPathLayer = l => l["source-layer"] === "roads" && l.type === "line" && !/tunnel|bridge|casing/.test(l.id)
    && /"(path|other|minor_road)"/.test(JSON.stringify(l.filter || ""));
  let rd = -1;
  const firstPath = orig.find(isPathLayer);
  // direkt ÜBER die Protomaps-Pfade (die bleiben darunter: fehlt kind_detail,
  // sieht man wenigstens die alten dünnen Striche)
  if (firstPath) rd = out.findIndex(l => l.id === firstPath.id) + 1;
  if (rd < 0) {                                   // sonst nach der letzten Fläche
    let lastFill = -1;
    out.forEach((l, i) => { if (l.type === "fill" || l.type === "hillshade") lastFill = i; });
    rd = lastFill + 1;
  }
  out.splice(rd < 0 ? out.length : rd, 0, ...trackPathLayers());
  return out;
}

/* ---------- Übersichtskarte ----------
 * public/overview.geojson (aus vendor/overview, Natural Earth 1:110 Mio.):
 * k = "l" Landflächen, "b" Staatsgrenzen, "n" Ländernamen (de, en, Rang r,
 * Lage x/y). Liegt unter der Grundkarte: wo ein Paket installiert ist,
 * deckt dessen Landfläche sie zu. Ländernamen dort ausblenden, damit sie
 * die Beschriftung der Offline-Karte nicht verdrängen. */
const FLAVOR = namedFlavor("light");
const OVERVIEW_COLORS = { earth: FLAVOR.earth || "#e2dfda", water: FLAVOR.water || "#80deea" };

function overviewName() {
  return uiLang() === "en" ? ["coalesce", ["get", "en"], ["get", "de"]] : ["coalesce", ["get", "de"], ["get", "en"]];
}

function overviewLabelFilter() {
  const boxes = installedNames().map(tileBounds).filter(Boolean).map(([w, s, e, n]) =>
    ["all", [">=", ["get", "x"], w], ["<", ["get", "x"], e], [">=", ["get", "y"], s], ["<", ["get", "y"], n]]);
  const isName = ["==", ["get", "k"], "n"];
  return boxes.length ? ["all", isName, ["!", ["any", ...boxes]]] : isName;
}

function overviewLayers() {
  return [
    { id: "overview-land", type: "fill", source: "overview", filter: ["==", ["get", "k"], "l"],
      paint: { "fill-color": OVERVIEW_COLORS.earth } },
    { id: "overview-border", type: "line", source: "overview", filter: ["==", ["get", "k"], "b"],
      layout: { "line-join": "round" },
      paint: { "line-color": "#7d5a8c", "line-opacity": 0.6,
        "line-width": ["interpolate", ["linear"], ["zoom"], 1, 0.5, 5, 1, 8, 1.4] } },
    { id: "overview-label", type: "symbol", source: "overview", filter: overviewLabelFilter(), maxzoom: 7,
      layout: {
        "text-field": overviewName(), "text-font": ["Noto Sans Medium"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 1, ["match", ["get", "r"], [1, 2], 11, 9], 5, ["match", ["get", "r"], [1, 2], 15, 12]],
        "text-max-width": 7, "symbol-sort-key": ["get", "r"], "text-padding": 4,
      },
      paint: { "text-color": "#5b5560", "text-halo-color": "rgba(255,255,255,0.85)", "text-halo-width": 1.2 } },
  ];
}

function updateOverview(map) {
  try {
    if (!map.getLayer("overview-label")) return;
    map.setFilter("overview-label", overviewLabelFilter());
    map.setLayoutProperty("overview-label", "text-field", overviewName());
  } catch (e) { console.warn("Übersichtskarte", e); }
}

/* Ids aller Ebenen, die aus buildStyle stammen (Grundkarte, Wege-Ebene …);
 * alles andere sind später hinzugefügte Ebenen (Routen, Markierungen) */
const BASE_IDS = new Set();

/* Erste Beschriftung über allen Linien und Flächen der Grundkarte: davor
 * kommen Routenlinien, damit Orts-, Straßen- und Wegnamen lesbar bleiben */
function labelAnchor(map) {
  const layers = (map.getStyle() || {}).layers || [];
  let last = -1;
  layers.forEach((l, i) => { if (BASE_IDS.has(l.id) && l.type !== "symbol") last = i; });
  for (let i = last + 1; i < layers.length; i++) {
    if (layers[i].type === "symbol" && BASE_IDS.has(layers[i].id)) return layers[i].id;
  }
  return undefined;
}

export function buildStyle({ overlays = true } = {}) {
  const s = getSettings();
  const base = assetBase();
  const basemap = adjustNature(layers("protomaps", namedFlavor("light"), { lang: "de" })
    // eigener Hintergrund; POIs kommen aus der Wege-Ebene (Kategorien wie die Umgebungssuche),
    // die POI-Ebene der Grundkarte wird nie gezeigt (auch nicht in der Paketauswahl)
    .filter(l => l.type !== "background" && l.id !== "pois")
    .map(l => {
      const tf = l.layout && l.layout["text-field"];
      if (tf && JSON.stringify(tf).includes('"name')) return { ...l, layout: { ...l.layout, "text-field": LATIN_NAME } };
      return l;
    }));
  // eigene Grenzen statt der sehr blassen aus dem Protomaps-Stil
  const bIdx = basemap.findIndex(l => l["source-layer"] === "boundaries");
  for (let i = basemap.length - 1; i >= 0; i--) if (basemap[i]["source-layer"] === "boundaries") basemap.splice(i, 1);
  const symIdx0 = basemap.findIndex(l => l.type === "symbol");
  basemap.splice(bIdx >= 0 ? bIdx : (symIdx0 >= 0 ? symIdx0 : basemap.length), 0, ...boundaryLayers());
  // Schummerung und Höhenlinien unter Gewässer, Straßen und Beschriftungen
  const hillshade = {
    id: "hillshade", type: "hillshade", source: "terrain",
    layout: { visibility: vis(s.hillshade) },
    paint: {
      "hillshade-exaggeration": 0.35,
      "hillshade-shadow-color": "#4a4a4a",
      "hillshade-highlight-color": "#ffffff",
    },
  };
  const ov = overlayLayers(s);
  const under = overlays ? [hillshade, ov.contourLine] : [hillshade];
  let waterIdx = basemap.findIndex(l => /^water/.test(l.id));
  if (waterIdx < 0) waterIdx = basemap.length;
  basemap.splice(waterIdx, 0, ...under);
  if (overlays) {
    // Privatwege vor die eigenen Forstweg-/Pfadebenen (Höhe der Protomaps-Pfade)
    let prvIdx = basemap.findIndex(l => l.id === "ae-track-casing");
    if (prvIdx < 0) prvIdx = basemap.findIndex(l => l.type === "symbol");
    basemap.splice(prvIdx < 0 ? basemap.length : prvIdx, 0, ...ov.prv);
    // Wege und Routen über den Straßen, aber unter allen Beschriftungen
    let symIdx = basemap.findIndex(l => l.type === "symbol");
    if (symIdx < 0) symIdx = basemap.length;
    basemap.splice(symIdx, 0, ...ov.lines, ov.addr, ov.poi, ov.contourLabel, ...ov.shields);
  }

  const sources = {
    overview: { type: "geojson", data: base + "overview.geojson", attribution: "Natural Earth" },
    protomaps: {
      type: "vector", tiles: ["aemap://{z}/{x}/{y}"], maxzoom: 14,
      attribution: ATTRIBUTION,
    },
    terrain: {
      type: "raster-dem", tiles: ["aeterrain://{z}/{x}/{y}"], tileSize: 512,
      maxzoom: 12, encoding: "terrarium",
    },
  };
  if (overlays) {
    sources.trails = { type: "vector", tiles: ["aetrails://{z}/{x}/{y}"], minzoom: 7, maxzoom: 14 };
    sources.contours = {
      type: "vector", tiles: ["aecontour://{z}/{x}/{y}"],
      minzoom: CONTOUR_MINZOOM, maxzoom: CONTOUR_MAXZOOM,
    };
  }

  return {
    version: 8,
    glyphs: base + "fonts/{fontstack}/{range}.pbf",
    sprite: base + "sprites/v4/light",
    sources,
    layers: [
      { id: "background", type: "background", paint: { "background-color": OVERVIEW_COLORS.water } },
      ...overviewLayers(),
      ...basemap,
    ],
  };
}

/* ---------- Karte anlegen ---------- */
export function createMap(container, opts = {}) {
  addProtocols();
  const style = buildStyle({ overlays: opts.overlays !== false });
  for (const l of style.layers) BASE_IDS.add(l.id);
  const map = new maplibregl.Map({
    container,
    style,
    center: opts.center || [14.5, 47.5],
    zoom: opts.zoom ?? 6,
    attributionControl: false,
    maxPitch: 0,
    dragRotate: opts.rotate !== false,      // Karte drehen (zwei Finger / rechte Maustaste)
    pitchWithRotate: false,
    touchPitch: false,
  });
  if (opts.rotate === false) map.touchZoomRotate.disableRotation();
  // Linien, die später dazukommen (Planung, Navigation, Touren, Aufnahmen …),
  // unter die Beschriftungen legen, außer es ist ausdrücklich eine Ebene angegeben
  const addLayer = map.addLayer.bind(map);
  map.addLayer = (layer, before) => {
    if (before === undefined && layer && layer.type === "line" && !BASE_IDS.has(layer.id)) {
      const anchor = labelAnchor(map);
      if (anchor && map.getLayer(anchor)) return addLayer(layer, anchor);
    }
    return addLayer(layer, before);
  };
  map.once("load", () => { map.__aeReady = true; });
  // Ländernamen der Übersichtskarte: Sprache und installierte Pakete
  onPackagesChange(() => updateOverview(map));
  window.addEventListener("andromeda:langchange", () => updateOverview(map));
  // Markierungszeichen und Nummernschilder erst bei Bedarf zeichnen
  // Wegzeichen und Nummernschilder: beim Tag/Nacht-Wechsel neu zeichnen (darkmodechange)
  ICON_MAKERS.set("osmc:", id => nightCanvas(drawOsmc(id.slice(5), 36)));
  ICON_MAKERS.set("ref:", refShield);
  map.on("styleimagemissing", e => {
    const id = e.id || "";
    try {
      if (id.startsWith("poi:")) {
        map.addImage(id, imageData(drawPoiIcon(id.slice(4), 44)), { pixelRatio: 2 });
      } else if (id.startsWith("osmc:")) {
        map.addImage(id, imageData(nightCanvas(drawOsmc(id.slice(5), 36))), { pixelRatio: 2 });
      } else if (id === "blocked-x") {
        map.addImage(id, imageData(drawBlockedX(20)), { pixelRatio: 2 });
      } else if (id === "bike-oneway") {
        map.addImage(id, imageData(drawOnewayArrow(24)), { pixelRatio: 2 });
      } else if (id === "cliff-teeth") {
        map.addImage(id, cliffPattern(), { pixelRatio: 2 });
      } else if (id.startsWith("ref:")) {
        map.addImage(id, imageData(refShield(id)), {
          pixelRatio: 2, stretchX: [[10, 38]], stretchY: [[10, 26]], content: [6, 4, 42, 32],
        });
      }
    } catch (err) {
      console.warn("Zeichen", id, err);
    }
  });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left");
  // Tag/Nacht gewechselt: Emoji-Symbole neu zeichnen (nachts vorab umgerechnet), Wegfarben anpassen
  const redrawIcons = () => {
    for (const id of map.listImages ? map.listImages() : []) {
      const make = [...ICON_MAKERS].find(([p]) => id.startsWith(p));
      if (!make) continue;
      try { map.updateImage(id, imageData(make[1](id))); } catch (err) { console.warn("Zeichen", id, err); }
    }
  };
  window.addEventListener("darkmodechange", () => {
    applyMapSettings(map);
    redrawIcons();
  });
  // Symbolschrift (AE Emoji): Symbole, die vor dem Laden der Schrift gezeichnet
  // wurden, danach neu zeichnen
  if (document.fonts && document.fonts.load) {
    document.fonts.load('22px "AE Emoji"', "\uE001\u26EA").then(redrawIcons).catch(() => {});
  }
  // Fehlende Kacheln sind normal (keine Offline-Karte, kein Netz) — nicht ins Log
  map.on("error", e => {
    const msg = String(e?.error?.message || e?.error || "");
    if (/keine Höhendaten|ungültige Kachel|Failed to fetch|NetworkError/i.test(msg)) return;
    console.warn("Karte:", msg);
  });
  return map;
}

export function applyMapSettings(map) {
  const s = getSettings();
  if (!map.isStyleLoaded()) { map.once("idle", () => applyMapSettings(map)); return; }
  for (const [key, ids] of Object.entries(LAYER_GROUPS)) {
    for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", vis(s[key]));
  }
  if (map.getLayer("poi")) map.setFilter("poi", poiFilter(s));
  // Wegfarben je nach Tag/Nacht
  try {
    const night = isNight();
    for (const id of ["sac-solid", "sac-dashed", "sac-solid-over", "sac-dashed-over"]) if (map.getLayer(id)) map.setPaintProperty(id, "line-color", sacColorExpr(night));
    if (map.getLayer("via-ferrata")) map.setPaintProperty("via-ferrata", "line-color", night ? nightCompensate(COLORS.sac[6]) : COLORS.sac[6]);
    if (map.getLayer("sac-casing")) map.setLayoutProperty("sac-casing", "visibility", vis(night && s.trailsSac));
  } catch (e) { console.warn("SAC-Farben", e); }
  try {
    if (map.getLayer("route-hike")) map.setPaintProperty("route-hike", "line-color", routeLineColor("hike", s.routeColorHike));
    if (map.getLayer("route-bike")) map.setPaintProperty("route-bike", "line-color", routeLineColor("bike", s.routeColorBike));
  } catch (e) { console.warn("Wegfarben", e); }
}

/* Routen (OSM-Relationen) überall hervorheben, wo sie in der Wege-Ebene
 * vorkommen. info enthält je Route …"id":123,… (siehe TrailTiler).
 *
 * Zwei Ebenen: „base“ für die Treffer der Suche (oft viele Wege, jeder in
 * eigener Farbe), „top“ für eine einzeln gewählte Route („Ganze Route
 * anzeigen“). Solange top gesetzt ist, gilt top; danach wieder base.
 * Mehrere Routen auf demselben Weg werden als parallele Linien in ihren
 * Farben gezeichnet (eigene GeoJSON-Ebene, aus den geladenen Kacheln). */
const focusState = { base: null, top: null };
const focusOne = x => ["in", `"id":${x},`, ["coalesce", ["get", "info"], ""]];
const MULTI_SLOTS = 6;

export function setRouteFocus(map, id, color, level = "base") {
  const ids = id == null ? [] : Array.isArray(id) ? id : [id];
  focusState[level] = ids.length ? { ids, colors: Array.isArray(color) ? color : [color] } : null;
  applyRouteFocus(map);
}

function applyRouteFocus(map) {
  if (!map.getLayer("route-focus")) return;
  const st = focusState.top || focusState.base;
  const ids = st ? st.ids : [];
  const f = ids.length ? ["any", ...ids.map(focusOne)] : ["boolean", false];
  const multi = ids.length > 1 && st.colors.length > 1;
  map.setFilter("route-focus", f);
  map.setFilter("route-focus-casing", multi ? ["boolean", false] : f);
  map.setPaintProperty("route-focus", "line-opacity", multi ? 0.01 : 0.85);   // bleibt antippbar
  if (st && st.colors[0]) map.setPaintProperty("route-focus", "line-color", st.colors[0]);
  setMulti(map, multi ? st : null);
}

/* Parallele Linien für mehrere Routen */
let multiState = null, multiTimer = null, multiBound = false;
function setMulti(map, st) {
  multiState = st;
  if (!st) { setMultiData(map, []); return; }
  if (!map.getSource("route-multi")) {
    map.addSource("route-multi", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    const ids = map.getStyle().layers.map(l => l.id);
    const i = ids.indexOf("route-focus");
    const before = i >= 0 && i + 1 < ids.length ? ids[i + 1] : undefined;
    const Z = (a, b, c) => ["interpolate", ["linear"], ["zoom"], 9, a, 13, b, 16, c];
    const off = k => ["*", ["get", "off"], k];
    map.addLayer({ id: "route-multi-casing", type: "line", source: "route-multi",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": "#ffffff", "line-opacity": 0.9, "line-width": Z(4, 6, 7.5),
        "line-offset": ["interpolate", ["linear"], ["zoom"], 9, off(2), 13, off(4), 16, off(5)] } }, before);
    map.addLayer({ id: "route-multi", type: "line", source: "route-multi",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": ["get", "col"], "line-width": Z(2, 4, 5),
        "line-offset": ["interpolate", ["linear"], ["zoom"], 9, off(2), 13, off(4), 16, off(5)] } }, before);
  }
  if (!multiBound) {
    multiBound = true;
    const later = () => { clearTimeout(multiTimer); multiTimer = setTimeout(() => multiState && buildMulti(map), 150); };
    map.on("moveend", later);
    map.on("sourcedata", e => { if (e.sourceId === "trails" && e.isSourceLoaded) later(); });
  }
  buildMulti(map);
}
function setMultiData(map, features) {
  const src = map.getSource("route-multi");
  if (src) src.setData({ type: "FeatureCollection", features });
}
function buildMulti(map) {
  const st = multiState;
  if (!st || !map.getSource("trails")) return;
  const col = new Map(st.ids.map((id, i) => [String(id), st.colors[i % st.colors.length]]));
  let feats = [];
  try { feats = map.querySourceFeatures("trails", { sourceLayer: "routes", filter: ["any", ...st.ids.map(focusOne)] }); } catch { feats = []; }
  const out = [];
  for (const f of feats) {
    let list;
    try { list = JSON.parse(f.properties.info || "[]"); } catch { continue; }
    if (!Array.isArray(list)) continue;
    const seen = new Set(), hit = [];
    for (const r of list) {
      const k = r && r.id != null ? String(r.id) : "";
      if (col.has(k) && !seen.has(k)) { seen.add(k); hit.push(k); }
      if (hit.length >= MULTI_SLOTS) break;
    }
    const n = hit.length;
    hit.forEach((k, i) => out.push({ type: "Feature", geometry: f.geometry, properties: { col: col.get(k), off: i - (n - 1) / 2 } }));
  }
  setMultiData(map, out);
}

/* „Auf der Karte anzeigen“ zusätzlich als eigene Linie: bleibt auch weit
 * herausgezoomt sichtbar (die Wege-Ebene hat dort keine Daten mehr).
 * lines: [[[lon, lat], …], …] oder null zum Entfernen */
export function setRouteFocusLines(map, lines, color) {
  const data = { type: "FeatureCollection", features: lines && lines.length
    ? [{ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: lines } }] : [] };
  const src = map.getSource("route-focus-geo");
  if (src) src.setData(data);
  else {
    if (!lines || !lines.length) return;
    map.addSource("route-focus-geo", { type: "geojson", data });
    // direkt über der hervorgehobenen Route der Wege-Ebene (unter den Beschriftungen)
    const ids = map.getStyle().layers.map(l => l.id);
    const i = ids.indexOf("route-focus");
    const before = i >= 0 && i + 1 < ids.length ? ids[i + 1] : undefined;
    const W = (a, b, c) => ["interpolate", ["linear"], ["zoom"], 4, a, 13, b, 16, c];
    map.addLayer({ id: "route-focus-geo-casing", type: "line", source: "route-focus-geo",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": "#ffffff", "line-width": W(4, 11, 15) } }, before);
    map.addLayer({ id: "route-focus-geo", type: "line", source: "route-focus-geo",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": color || COLORS.hike[3], "line-width": W(2, 6, 9) } }, before);
  }
  if (color && map.getLayer("route-focus-geo")) map.setPaintProperty("route-focus-geo", "line-color", color);
}

/* Kleines, zurückhaltendes Kreuzerl für gesperrte Wege */
function drawBlockedX(S) {
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d"), m = S * 0.3;
  g.lineCap = "round";
  g.beginPath(); g.moveTo(m, m); g.lineTo(S - m, S - m); g.moveTo(S - m, m); g.lineTo(m, S - m);
  g.strokeStyle = "rgba(255,255,255,0.8)"; g.lineWidth = 4.2; g.stroke();
  g.strokeStyle = "#a8645c"; g.lineWidth = 2.2; g.stroke();
  return c;
}

/* Pfeil (zeigt in Linienrichtung) für Einbahn-Radstrecken */
function drawOnewayArrow(S) {
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d");
  g.beginPath(); g.moveTo(S * 0.78, S / 2); g.lineTo(S * 0.3, S * 0.24); g.lineTo(S * 0.42, S / 2); g.lineTo(S * 0.3, S * 0.76); g.closePath();
  g.lineJoin = "round"; g.lineWidth = 2.4; g.strokeStyle = "rgba(255,255,255,0.9)"; g.stroke();
  g.fillStyle = "#4f7fbf"; g.fill();
  return c;
}

/* Richtungspfeil für Routenlinien (Spitze zeigt in Linienrichtung) */
export function ensureArrowImage(map, name = "route-arrow", color = "#1e5ac8") {
  if (map.hasImage && map.hasImage(name)) return;
  const S = 44, c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d");
  g.translate(S / 2, S / 2); g.rotate(Math.PI / 2); g.scale(S / 26, S / 26); g.translate(-12, -12);
  g.beginPath(); g.moveTo(12, 2); g.lineTo(18, 20); g.lineTo(12, 16); g.lineTo(6, 20); g.closePath();
  g.fillStyle = color; g.fill(); g.lineJoin = "round"; g.lineWidth = 1.6; g.strokeStyle = "#fff"; g.stroke();
  try { map.addImage(name, g.getImageData(0, 0, S, S), { pixelRatio: 2 }); } catch {}
}

/* fn ausführen, sobald der Kartenstil geladen ist (einmal nach dem Start).
 * Nicht map.isStyleLoaded() nehmen: das ist auch später immer wieder false,
 * solange Kacheln nachgeladen werden – und „load“ kommt dann nie mehr. */
export function onMapReady(map, fn) {
  if (map.__aeReady) fn(); else map.once("load", () => { map.__aeReady = true; fn(); });
}

/* Ausschnitt auf Koordinaten [lon, lat] setzen; padding wie bei fitBounds */
export function fitCoords(map, coords, padding, maxZoom = 15) {
  let w = 180, s = 90, e = -180, n = -90;
  for (const c of coords) { if (!c) continue; w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); }
  if (!(e >= w && n >= s)) return;
  map.fitBounds([[w, s], [e, n]], { padding, maxZoom, duration: 500 });
}

/* Nach Installation/Löschen: Kacheln neu laden */
export function reloadOfflineSources(map) {
  for (const id of ["protomaps", "terrain", "trails", "contours"]) {
    const src = map.getSource(id);
    if (src && src.setTiles) src.setTiles(src.tiles || (src._options && src._options.tiles) || []);
  }
  map.triggerRepaint();
}
