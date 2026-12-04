/* ============================================================
 * Planen: Wegpunkte per langem Druck (oder mit „Schnelles Planen“ per
 * Tipp) auf die Karte setzen, BRouter rechnet am Gerät.
 * Wie der Routenplaner der Website: Profile und Optionen, persönliche
 * Einstellung (Zeitfaktor), Off-Grid-Punkte (Luftlinie, über das
 * Punkt-Menü),
 * Zwischenpunkt durch Antippen der Route, Höhenprofil, Wege &
 * Untergrund, GPX-Import (Overlay oder Nachplanen) und -Export,
 * Speichern („Meine Routen“) und Teilen-Link zur Website.
 * ============================================================ */
import { uiLocale, uiLang } from "../core/i18n-start.js";
import maplibregl from "maplibre-gl";
import { getSettings, setSetting } from "../core/settings.js";
import { $, toast, openSheet, closeSheet, escapeHtml, fmtKm, fmtDuration, comingSoon, fmtBytes } from "../core/ui.js";
import {
  ACTIVITIES, FOOT_OPTIONS, BIKE_OPTIONS, SAC_LEVELS, FITNESS, DEFAULT_FITNESS, defaultOptions,
  standardOptions, standardFitness, maxSacOf,
  calcPlan, missingTilesFor,
} from "../core/routing.js";
import { getManifest, packageSize, onPackagesChange } from "../core/packages.js";
import { shareGpx } from "../core/gpx.js";
import { shareLink } from "../core/share.js";
import { onProfilesChange, profileForActivity } from "../core/profiles.js";
import { followFixes } from "../core/routefollow.js";
import { saveRoute, getRoute, updateRouteLine } from "../core/routestore.js";
import { encodeLine, decodeLine, findDeviations, restorePoints } from "../core/routecompare.js";
import { lastPosition } from "../core/location.js";
import { onMapReady, fitCoords, ROUTE_LAYERS, TRAIL_LAYERS } from "../core/offlinemap.js";
import { placeAt, placeInfo } from "./mapinfo.js";
import { openDirections } from "../core/directions.js";
import { sharePlanFile, readPlanFile } from "../core/planfile.js";
import {
  extractWaypointsFromGpx, refineIndicesAgainstRoute, GPX_REFINE_PASSES,
} from "../core/planhelpers.js";
import { tx } from "../core/tx.js";
import { openLayersSheet } from "./layers.js";

const STORE_KEY = "ae.plan";
const MAX_POINTS = 200;
const LINK_MAX_POINTS = 60;     // der Routenplaner der Website nimmt höchstens 60 Punkte
const EMPTY = { type: "FeatureCollection", features: [] };
const ROUTE_COLOR = "#2a6fbf";

/* Pfeil wie auf der Website (Spitze zeigt in Linienrichtung = nach rechts) */
function arrowImage() {
  const S = 44, c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d");
  g.translate(S / 2, S / 2);
  g.rotate(Math.PI / 2);          // Vorlage zeigt nach oben → nach rechts drehen
  g.scale(S / 26, S / 26);
  g.translate(-12, -12);
  g.beginPath();
  g.moveTo(12, 2); g.lineTo(18, 20); g.lineTo(12, 16); g.lineTo(6, 20); g.closePath();
  g.fillStyle = "#1e5ac8"; g.fill();
  g.lineJoin = "round"; g.lineWidth = 1.6; g.strokeStyle = "#ffffff"; g.stroke();
  return g.getImageData(0, 0, S, S);
}

const state = {
  activity: "hiking",
  options: {},          // je Aktivität – nur für diese Planung (Standard: Einstellungen)
  fitness: standardFitness(),
  sacFloor: 0,          // nachgeplante Route enthält diese SAC-Stufe: Obergrenze nicht darunter
  replanning: null,     // läuft Nachplanen ohne SAC-Grenze? { prev: bisherige Obergrenze }
  points: [],           // [{ lngLat:[lon,lat], sl, marker }]
  route: null,
  busy: false,
  calcSeq: 0,
  tp: null,             // TourPack-Editor wartet auf eine nachgeplante Strecke { onDone, onCancel }
  savedId: null,        // geöffnete gespeicherte Route
  savedName: "",
  gpx: null,            // Overlay-Track [[lon,lat]…]
  sub: null,            // "elev" | "ways": nur Höhenprofil bzw. Wege im Panel
  compare: null,        // geöffnete gespeicherte Route: { id, line: [[lon,lat]…] | null } bis zur ersten Berechnung
  diff: null,           // Abweichung von der gespeicherten Linie: { id, old, zones, oldLen, newLen, at, restoring }
  chart: null,          // Ergebnis von drawChart (für Hover)
};
let ctx = null;
// Planer bereit (Karte geladen, letzte Planung wiederhergestellt)
let readyResolve;
const plannerReady = new Promise(r => { readyResolve = r; });

/* Punkte zum Speichern: a = automatisch gesetzt (Nachplanen, Routen-Assistent) */
// f = Abschnitt zum nächsten Punkt folgt einem nachgeplanten Weg (dort nichts einfügen)
const ptsOut = () => state.points.map(p => ({ ll: p.lngLat, sl: !!p.sl, ...(p.auto ? { a: 1 } : {}), ...(p.fx ? { f: 1 } : {}) }));
/* Abschnitts-Markierung nach dem Laden übernehmen */
const applyFx = src => (src || []).forEach((q, i) => { if (state.points[i]) state.points[i].fx = !!(q && (q.f || q.fx)); });

/* automatisch gesetzte Zwischenpunkte zeigen? (je Planung umschaltbar, sonst Einstellung) */
function showAuto() { return state.showAuto != null ? state.showAuto : !!getSettings().planShowAuto; }

/* ---------- Speichern im Gerät ---------- */
function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      activity: state.activity, options: state.options, fitness: state.fitness,
      points: ptsOut(),
      savedId: state.savedId, savedName: state.savedName, showAuto: state.showAuto, sacFloor: state.sacFloor,
    }));
  } catch {}
}
function restore() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (!s) return;
    if (ACTIVITIES[s.activity]) state.activity = s.activity;
    // Parameter gehören zur Planung: nur mit Punkten wiederherstellen, sonst Standard
    if ((s.points || []).length) {
      state.options = s.options || {};
      if (s.fitness) state.fitness = +s.fitness;
    }
    state.savedId = s.savedId || null;
    state.savedName = s.savedName || "";
    state.showAuto = typeof s.showAuto === "boolean" ? s.showAuto : null;
    state.sacFloor = +s.sacFloor || 0;
    (s.points || []).forEach(p => (Array.isArray(p) ? addPoint(p, false) : addPoint(p.ll, false, !!p.sl, null, !!p.a)));
    applyFx(s.points);
    // gespeicherte Route unverändert wieder da (App neu gestartet): wieder vergleichen
    const saved = state.savedId && getRoute(state.savedId);
    if (saved && saved.line && JSON.stringify((saved.points || []).map(p => p.ll)) === JSON.stringify(state.points.map(p => p.lngLat))) {
      state.compare = { id: saved.id, line: decodeLine(saved.line) };
    }
  } catch {}
}
function opts() {
  if (!state.options[state.activity]) state.options[state.activity] = standardOptions(state.activity);
  return state.options[state.activity];
}

const isFoot = () => { const a = ACTIVITIES[state.activity]; return !!a && !a.custom && a.kind === "foot"; };

/* Nachplanen (GPX, Aufnahme, entlang eines Wegs) ohne SAC-Grenze: der Weg soll
 * genau so verlaufen wie vorgegeben. Danach gilt für diese Planung mindestens
 * die höchste Stufe der Route. */
function beginReplan() {
  if (!isFoot()) { state.replanning = null; return; }
  const o = opts();
  state.replanning = { prev: o.SAC_scale_limit };
  o.SAC_scale_limit = "6";
}
function endReplan() {
  const R = state.replanning;
  state.replanning = null;
  if (!R || !isFoot()) return;
  const o = opts();
  const floor = state.route ? maxSacOf(state.route.tagSegments) : 0;
  const prev = +R.prev || 0;
  state.sacFloor = floor;
  o.SAC_scale_limit = String(Math.max(prev, floor));
  if (+o.SAC_scale_preferred > +o.SAC_scale_limit) o.SAC_scale_preferred = o.SAC_scale_limit;
  persist();
  if (floor > prev) toast(`Der Weg enthält T${floor}, mehr als die eingestellte Grenze T${prev}. Für diese Planung gilt T${floor}.`, "warn");
}
function planData() {
  return { activity: state.activity, options: opts(), fitness: state.fitness, points: state.points, sacFloor: state.sacFloor || 0 };
}

/* ---------- Karte ---------- */
function ensureLayers() {
  const map = ctx.map;
  if (map.getSource("route")) return;
  map.addSource("gpx-overlay", { type: "geojson", data: EMPTY });
  map.addLayer({
    id: "gpx-overlay", type: "line", source: "gpx-overlay",
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": "#9b59b6", "line-width": 3, "line-opacity": 0.75, "line-dasharray": [2, 1.5] },
  });
  // gespeicherte Linie (bei Abweichung) und die abweichenden Stellen
  map.addSource("route-old", { type: "geojson", data: EMPTY });
  map.addLayer({
    id: "route-diff", type: "line", source: "route-old", filter: ["==", ["get", "k"], "zone"],
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": "#e08e0b", "line-width": 14, "line-opacity": 0.45 },
  });
  map.addLayer({
    id: "route-old", type: "line", source: "route-old", filter: ["==", ["get", "k"], "old"],
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": "#555", "line-width": 3, "line-opacity": 0.8, "line-dasharray": [1.5, 1.5] },
  });
  map.addSource("route", { type: "geojson", data: EMPTY });
  map.addLayer({
    id: "route-casing", type: "line", source: "route",
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": "#ffffff", "line-width": 8, "line-opacity": 0.9 },
  });
  map.addLayer({
    id: "route-line", type: "line", source: "route", filter: ["!=", ["get", "straight"], 1],
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": ROUTE_COLOR, "line-width": 4.5 },
  });
  map.addLayer({
    id: "route-straight", type: "line", source: "route", filter: ["==", ["get", "straight"], 1],
    layout: { "line-join": "round" },
    paint: { "line-color": ROUTE_COLOR, "line-width": 3.5, "line-dasharray": [2, 1.6] },
  });
  // Hervorhebung wie auf der Website: breit in Routenfarbe, innen weiß
  map.addSource("route-hl", { type: "geojson", data: EMPTY });
  map.addLayer({
    id: "route-hl-casing", type: "line", source: "route-hl",
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": ROUTE_COLOR, "line-width": 11 },
  });
  map.addLayer({
    id: "route-hl", type: "line", source: "route-hl",
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": "#ffffff", "line-width": 4.5 },
  });
  // Richtungspfeile entlang der Route
  if (!map.hasImage("route-arrow")) map.addImage("route-arrow", arrowImage(), { pixelRatio: 2 });
  map.addLayer({
    id: "route-arrows", type: "symbol", source: "route",
    layout: {
      "symbol-placement": "line",
      "symbol-spacing": ["interpolate", ["linear"], ["zoom"], 10, 90, 16, 160],
      "icon-image": "route-arrow",
      "icon-size": ["interpolate", ["linear"], ["zoom"], 10, 0.7, 15, 1],
      "icon-rotation-alignment": "map",
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
      "icon-padding": 0,
    },
  });
  map.addSource("route-hover", { type: "geojson", data: EMPTY });
  map.addLayer({
    id: "route-hover", type: "circle", source: "route-hover",
    paint: { "circle-radius": 7, "circle-color": ROUTE_COLOR, "circle-stroke-color": "#fff", "circle-stroke-width": 2.5 },
  });
}

function drawRoute() {
  ensureLayers();
  const r = state.route;
  ctx.map.getSource("route").setData(r ? {
    type: "FeatureCollection",
    features: r.parts.map(p => ({
      type: "Feature", geometry: { type: "LineString", coordinates: p.coords },
      properties: { straight: p.type === "straight" ? 1 : 0 },
    })),
  } : EMPTY);
  ctx.map.getSource("route-hl").setData(EMPTY);
  ctx.map.getSource("route-hover").setData(EMPTY);
}

function drawDiff() {
  ensureLayers();
  const d = state.diff;
  const feats = [];
  if (d) {
    feats.push({ type: "Feature", geometry: { type: "LineString", coordinates: d.old }, properties: { k: "old" } });
    for (const z of d.zones) for (const part of z.old.concat(z.neu)) {
      if (part.length > 1) feats.push({ type: "Feature", geometry: { type: "LineString", coordinates: part }, properties: { k: "zone" } });
    }
  } else if (state.compare && state.compare.line && !state.route && !state.busy) {
    // keine Berechnung möglich (Offline-Karte fehlt …): wenigstens die gespeicherte Linie
    feats.push({ type: "Feature", geometry: { type: "LineString", coordinates: state.compare.line }, properties: { k: "old" } });
  }
  ctx.map.getSource("route-old").setData({ type: "FeatureCollection", features: feats });
}

/* Nach jeder Berechnung: mit der gespeicherten Linie vergleichen
 * (nur beim Öffnen einer gespeicherten Route und solange eine gemeldete
 * Abweichung offen ist, z. B. während man sie von Hand korrigiert). */
function checkAgainstSaved(r) {
  const ref = state.diff ? state.diff.old : state.compare && state.compare.id === state.savedId ? state.compare.line : null;
  const id = state.diff ? state.diff.id : state.compare && state.compare.id;
  if (!state.diff && state.compare) {
    const first = state.compare;
    state.compare = null;
    if (!first.line) {                       // ältere Route ohne Linie: ab jetzt diese als Vergleich
      updateRouteLine(first.id, encodeLine(r.coords));
      return;
    }
  }
  if (!ref || id !== state.savedId) { state.diff = null; drawDiff(); return; }
  const res = findDeviations(ref, r.coords);
  if (!res.zones.length) {
    const was = state.diff;
    state.diff = null;
    drawDiff();
    if (was) {
      if (was.restoring) {                   // alter Verlauf wiederhergestellt: gleich speichern
        saveCurrent();
        toast("Alter Verlauf wiederhergestellt und gespeichert", "success");
      } else {
        toast("Die Route folgt wieder der gespeicherten Linie.", "success");
      }
    }
    return;
  }
  const prev = state.diff;
  state.diff = { id, old: ref, zones: res.zones, oldLen: res.oldLen, newLen: res.newLen, at: 0,
    restoring: false, failed: prev && prev.restoring ? res.zones.length : 0 };
  drawDiff();
}

/* Gespeicherte Route mit den aktuellen Punkten, Kennzahlen und Linie überschreiben */
function saveCurrent() {
  const old = state.savedId && getRoute(state.savedId);
  const r = state.route;
  if (!old || !r) return;
  saveRoute({
    ...old, activity: state.activity, options: opts(), fitness: state.fitness,
    points: ptsOut(), sacFloor: state.sacFloor || 0,
    stats: { distance: r.distance, ascent: r.ascent, descent: r.descent, time: r.time },
    line: encodeLine(r.coords),
  });
}

function diffShowNext() {
  const d = state.diff;
  if (!d || !d.zones.length) return;
  const z = d.zones[d.at % d.zones.length];
  d.at = (d.at + 1) % d.zones.length;
  setCollapsed(true);
  const b = z.bbox, pad = 0.002;
  fitCoords(ctx.map, [[b[0] - pad, b[1] - pad], [b[2] + pad, b[3] + pad]]);
  render();
}
function diffAccept() {
  const d = state.diff, r = state.route;
  if (!d || !r) return;
  if (d.id === state.savedId) saveCurrent();      // auch von Hand verschobene Punkte
  else updateRouteLine(d.id, encodeLine(r.coords), { distance: r.distance, ascent: r.ascent, descent: r.descent, time: r.time });
  state.diff = null;
  drawDiff();
  render();
  toast("Neue Route übernommen", "success");
}
function diffRestore() {
  const d = state.diff;
  if (!d) return;
  const adds = restorePoints(d.old, state.points.map(p => p.lngLat), d.zones);
  if (!adds.length || state.points.length + adds.length > MAX_POINTS) {
    toast("Das lässt sich nicht automatisch wiederherstellen. Bitte Punkte von Hand setzen.", "warn");
    return;
  }
  adds.sort((a, b) => b.at - a.at).forEach(a => addPoint([a.ll[0], a.ll[1]], false, false, a.at));
  d.restoring = true;
  persist();
  recalcSoon();
  render();
}
function diffDismiss() {
  state.diff = null;
  drawDiff();
  render();
}

function drawGpx() {
  ensureLayers();
  ctx.map.getSource("gpx-overlay").setData(state.gpx
    ? { type: "Feature", geometry: { type: "LineString", coordinates: state.gpx }, properties: {} } : EMPTY);
}

function markerEl() {
  const el = document.createElement("div");
  el.className = "wp-marker";
  return el;
}

/* Nummer eines Zwischenpunkts: mit ausgeblendeten Punkten nur die sichtbaren gezählt */
function pointLabel(p) {
  const i = state.points.indexOf(p), n = state.points.length;
  if (i === 0) return "S";
  if (i === n - 1) return "Z";
  if (showAuto()) return String(i);
  let k = 0;
  for (let j = 1; j <= i; j++) if (!state.points[j].auto) k++;
  return String(k);
}

function relabel() {
  const show = showAuto();
  let vis = 0;
  state.points.forEach((p, i) => {
    const el = p.marker.getElement();
    const last = i === state.points.length - 1 && i > 0;
    const hide = !!p.auto && i > 0 && !last && !show;
    el.style.display = hide ? "none" : "";
    if (i > 0 && !last && !hide) vis++;
    el.textContent = i === 0 ? "S" : last ? "Z" : String(show ? i : vis);
    el.classList.toggle("start", i === 0);
    el.classList.toggle("end", last);
    el.classList.toggle("offgrid", !!p.sl && i > 0);
  });
}

function makePoint(lngLat, sl = false, auto = false) {
  const marker = new maplibregl.Marker({ element: markerEl(), draggable: editable }).setLngLat(lngLat);
  const p = { lngLat: [lngLat[0], lngLat[1]], sl: !!sl, auto: !!auto, marker };
  marker.on("dragend", () => {
    const ll = marker.getLngLat();
    p.lngLat = [ll.lng, ll.lat];
    p.auto = false;                         // von Hand verschoben: ein eigener Punkt
    changed();
  });
  marker.getElement().addEventListener("click", ev => {
    if (!editable) return;            // auf der Karte: Tipp geht an die Karte
    ev.stopPropagation();
    pointMenu(p);
  });
  return p;
}

function addPoint(lngLat, recalc = true, sl = false, at = null, auto = false) {
  if (state.points.length >= MAX_POINTS) { toast(`Höchstens ${MAX_POINTS} Punkte.`); return; }
  const p = makePoint(lngLat, sl, auto);
  p.marker.addTo(ctx.map);
  if (at == null) state.points.push(p); else state.points.splice(at, 0, p);
  relabel();
  if (recalc) changed(); else persist();
  render();
}

function changed() {
  state.follow = null;          // von Hand geändert: nicht mehr automatisch nachbessern
  if (state.replanning) endReplan();
  persist();
  recalcSoon();
  render();
}

function toggleOffgrid(p) {
  const i = state.points.indexOf(p);
  if (i === 0) { toast("Der Startpunkt kann nicht Off-Grid sein.", "warn"); return; }
  p.sl = !p.sl;
  relabel();
  changed();
}

function pointMenu(p) {
  const i = state.points.indexOf(p);
  const n = state.points.length;
  const last = state.points[n - 1];
  const isLoop = n > 2 && last && Math.abs(last.lngLat[0] - state.points[0].lngLat[0]) < 1e-6 && Math.abs(last.lngLat[1] - state.points[0].lngLat[1]) < 1e-6;
  // Start angetippt: zurück zum Start (z. B. nach dem Gipfel) als eigene Wahl
  const back = i === 0 && n >= 2 && !isLoop;
  openSheet({
    title: i === 0 ? "Startpunkt" : i === n - 1 ? "Ziel" : `Zwischenpunkt ${pointLabel(p)}`,
    html: `<p class="muted">${p.lngLat[1].toFixed(5)}, ${p.lngLat[0].toFixed(5)}<br>Zum Verschieben gedrückt halten und ziehen.</p>
      ${p.sl ? `<p class="note">Off-Grid: Die Verbindungen zu diesem Punkt sind Luftlinie, z. B. für weglose Abschnitte.</p>` : ""}
      ${back ? `<div class="menu-list"><button type="button" class="menu-item" id="ppBack"><span class="grow">Zurück zum Start<small>Setzt das Ziel auf den Ausgangspunkt, sodass die Route dort endet, wo sie beginnt</small></span></button></div>` : ""}`,
    actions: [
      ...(i > 0 ? [{ label: p.sl ? "Off-Grid aufheben" : "Off-Grid (Luftlinie)", onClick: () => { closeSheet(); toggleOffgrid(p); } }] : []),
      { label: "Punkt entfernen", danger: true, onClick: () => { closeSheet(); removePoint(p); } },
    ],
  });
  if (back) $("ppBack").addEventListener("click", () => {
    closeSheet();
    addPoint([state.points[0].lngLat[0], state.points[0].lngLat[1]]);
    toast("Ziel zurück zum Start gesetzt");
  });
}

/* Punkte nur im Planer verschieben/bearbeiten, auf der Karte nur zeigen */
let editable = true;
export function setPlanEditable(on) {
  editable = !!on;
  for (const p of state.points) p.marker.setDraggable(editable);
}

function removePoint(p) {
  p.marker.remove();
  state.points = state.points.filter(x => x !== p);
  relabel();
  if (state.points.length < 2) { cancelCalc(); state.route = null; drawRoute(); }
  changed();
}

/* Laufende oder geplante Berechnung verwerfen: ein später eintreffendes
 * Ergebnis wird über calcSeq erkannt und ignoriert. */
function cancelCalc() {
  clearTimeout(recalcTimer);
  state.calcSeq++;
  state.busy = false;
  state.error = null;
  state.missing = null;
}

function clearAll() {
  cancelCalc();
  state.showAuto = null;
  // neue Planung: Standard-Planungsparameter aus den Einstellungen
  state.options = {};
  state.fitness = standardFitness();
  state.sacFloor = 0;
  state.replanning = null;
  state.points.forEach(p => p.marker.remove());
  state.points = [];
  state.route = null;
  state.savedId = null;
  state.savedName = "";
  state.nameHint = "";
  state.gpx = null;
  state.compare = null;
  state.diff = null;
  drawGpx();
  drawRoute();
  drawDiff();
  persist();
  render();
}

function reverse() {
  const n = state.points.length;
  const fx = state.points.map(p => !!p.fx);
  const data = state.points.map(p => ({ ll: p.lngLat, sl: p.sl, auto: p.auto })).reverse();
  // Off-Grid gehört zur Verbindung: beim Umkehren um eins verschieben
  const sl = data.map((d, i) => (i + 1 < data.length ? data[i + 1].sl : false));
  state.points.forEach((p, i) => { p.lngLat = data[i].ll; p.sl = i > 0 && sl[i - 1]; p.auto = !!data[i].auto; p.fx = i < n - 1 && fx[n - 2 - i]; p.marker.setLngLat(data[i].ll); });
  relabel();
  changed();
}

function fastPlan() { return !!getSettings().fastPlan; }

function hitsRoute(point) {
  if (!state.route || !ctx.map.getLayer("route-line")) return false;
  const r = 12;
  const layers = ["route-line", "route-straight"].filter(id => ctx.map.getLayer(id));
  return ctx.map.queryRenderedFeatures([[point.x - r, point.y - r], [point.x + r, point.y + r]], { layers }).length > 0;
}

/* Einfacher Tipp ohne „Schnelles Planen“: nur ein Hinweis, höchstens alle 8 s */
let hintAt = 0;
/* Wanderweg/Radroute angetippt: Infos dazu gibt es nur im Kartenmodus */
function hitsTrail(pt) {
  const m = ctx.map, r = 10;
  const layers = [...ROUTE_LAYERS, ...TRAIL_LAYERS].filter(id => m.getLayer(id) && m.getLayoutProperty(id, "visibility") !== "none");
  return layers.length > 0 && m.queryRenderedFeatures([[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers }).length > 0;
}
function trailHint() {
  const now = Date.now();
  if (now - hintAt < 4000) return;
  hintAt = now;
  toast("Um Wanderwege und Radrouten anzuzeigen, bitte in den Kartenmodus wechseln.");
}

function tapHint() {
  const now = Date.now();
  if (now - hintAt < 8000) return;
  hintAt = now;
  toast("Zum Hinzufügen lange auf die Karte drücken.");
}

/* Neuer Punkt als Zwischenpunkt: an der Stelle, die den kürzesten Umweg macht
 * (Luftlinie zwischen den Nachbarpunkten) */
function bestInsertIndex(ll) {
  const pts = state.points.map(p => p.lngLat);
  const k = Math.cos(ll[1] * Math.PI / 180);
  const d = (a, b) => Math.hypot((a[0] - b[0]) * k, a[1] - b[1]);
  // nachgeplante Wege (automatische Punkte) nie aufteilen – sonst verzerrt es sie;
  // dann nur zwischen eigenen Punkten, vor dem Anfang oder nach dem Ende
  const fixed = state.points.map(p => !!p.fx);
  const hasAuto = fixed.some(Boolean);
  let at = hasAuto ? -1 : 1, best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    if (fixed[i]) continue;                    // Abschnitt folgt dem Weg: nicht aufteilen
    const extra = d(pts[i], ll) + d(ll, pts[i + 1]) - d(pts[i], pts[i + 1]);
    if (extra < best) { best = extra; at = i + 1; }
  }
  if (hasAuto) {
    const n = pts.length;
    if (d(ll, pts[0]) < best) { best = d(ll, pts[0]); at = 0; }          // davor: neuer Start
    if (d(pts[n - 1], ll) < best) { best = d(pts[n - 1], ll); at = n; }  // danach: neues Ziel
  }
  return at;
}

/* Lange drücken beim Planen: fragen, was mit dem Ort passieren soll */
/* Einstellung geändert (Hinweistext im Panel) */
export function refresh() { relabel(); render(); }

/* Standard-Planungsparameter geändert: eine leere Planung übernimmt sie gleich */
export function defaultsChanged() {
  if (state.points.length) return;
  state.options = {};
  state.fitness = standardFitness();
  state.sacFloor = 0;
  persist();
  render();
}

let pressAt = 0;
/* Kartenmodus → „Routenplanung starten/fortsetzen“: Planer öffnen, Punkt-Menü zeigen */
export function planPointFromMap(lonlat, pl = null) {
  ctx.showTab("plan");
  setTimeout(() => planPress({ lng: lonlat[0], lat: lonlat[1] }, ctx.map.project(lonlat), pl && pl.kind && pl.kind !== "point" ? pl : null), 120);
}

export function planPress(lngLat, point, pl = null) {
  pressAt = Date.now();
  const ll = [lngLat.lng, lngLat.lat];
  const n = state.points.length;
  const me = lastPosition();
  const opts = [];
  const opt = (id, icon, label, small = "") => opts.push(
    `<button type="button" class="menu-item" data-pp="${id}"><span>${icon}</span><span class="grow">${escapeHtml(label)}${small ? `<small>${escapeHtml(small)}</small>` : ""}</span></button>`);
  if (point && hitsRoute(point)) opt("route", "➕", "Zwischenpunkt hier einfügen", "Die Route führt dann über diesen Punkt.");
  if (n === 0) {
    // wie später: Ziel oben, Start darunter
    if (me) opt("fromme", "🏁", "Ziel hier setzen", "Start: aktueller Standort");
    opt("start", "🟢", "Start hier setzen");
  } else if (n === 1) {
    opt("end", "🏁", "Ziel hier setzen");
    opt("first", "🟢", "Als neuen Start", "Der bisherige Start wird zum Ziel.");
  } else {
    opt("end", "🏁", "Als neues Ziel anhängen", "Das bisherige Ziel wird zum Zwischenpunkt.");
    opt("via", "➕", "Als Zwischenpunkt einfügen", "Dort, wo er den kleinsten Umweg macht.");
    opt("first", "🟢", "Als neuen Start");
  }
  let head = `<p class="muted">${ll[1].toFixed(5)}, ${ll[0].toFixed(5)}</p>`;
  if (pl) {
    const info = placeInfo(pl.kind);
    const sub = [info.label, pl.ele != null ? `▲ ${pl.ele} m` : "", pl.ctx || ""].filter(Boolean).join(" · ");
    head = `<div class="poi-head"><span class="poi-ico" style="border-color:${info.color}">${info.emoji}</span>
      <span><b>${escapeHtml(pl.name || info.label)}</b><small>${escapeHtml(sub)}</small></span></div>${head}`;
  }
  openSheet({
    title: pl ? "Zur Route hinzufügen" : "Punkt hinzufügen",
    html: `${head}<div class="menu-list">${opts.join("")}</div>`,
    actions: [{ label: "Abbrechen", onClick: closeSheet }],
  });
  $("sheetBody").querySelectorAll("[data-pp]").forEach(b => b.addEventListener("click", () => {
    closeSheet();
    const a = b.dataset.pp;
    if (a === "route") { if (!insertOnRoute(ll)) addPoint(ll, true, false, bestInsertIndex(ll)); }
    else if (a === "fromme") { addPoint([me.lon, me.lat], false); addPoint(ll); }
    else if (a === "first") addPoint(ll, true, false, 0);
    else if (a === "via") {
      const n0 = state.points.length, at = bestInsertIndex(ll);
      addPoint(ll, true, false, at);
      if (state.points.length > n0) toast(at === 0 ? "Als neuer Start vor dem Weg eingefügt" : at >= n0 ? "Als neues Ziel nach dem Weg angehängt" : `Zwischenpunkt ${pointLabel(state.points[at])} eingefügt`);
    }
    else addPoint(ll);
  }));
}

/* Zwischenpunkt dort einfügen, wo die Route angetippt wurde */
function insertOnRoute(lngLat) {
  const r = state.route;
  if (!r) return false;
  let best = 0, bd = Infinity;
  for (let i = 0; i < r.coords.length; i++) {
    const dx = r.coords[i][0] - lngLat[0], dy = r.coords[i][1] - lngLat[1];
    const d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = i; }
  }
  let at = state.points.length;
  for (let k = 0; k < r.wpIdx.length - 1; k++) {
    if (best >= r.wpIdx[k] && best <= r.wpIdx[k + 1]) { at = k + 1; break; }
  }
  addPoint([r.coords[best][0], r.coords[best][1]], true, false, at);
  toast(`Zwischenpunkt ${at} eingefügt`);
  return true;
}

/* ---------- Rechnen ---------- */
let recalcTimer = null;
function recalcSoon() {
  clearTimeout(recalcTimer);
  recalcTimer = setTimeout(recalc, 250);
}

async function recalc() {
  const n = state.points.length;
  if (n < 2) { state.route = null; drawRoute(); render(); return; }
  const missing = missingTilesFor(state.points);
  if (missing.length) { state.route = null; state.missing = missing; drawRoute(); drawDiff(); render(); return; }
  state.missing = null;
  const seq = ++state.calcSeq;
  state.busy = true;
  state.error = null;
  render();
  try {
    const r = await calcPlan(state.points, state.activity, opts(), state.fitness);
    if (seq !== state.calcSeq) return;     // inzwischen geändert
    state.route = r;
    drawRoute();
    checkAgainstSaved(r);
    // Routen-Assistent: folgt die Route der markierten? sonst gezielt nachbessern
    // bis zu 6 Durchgänge, jeweils über die ganze Route; Ende, sobald sie überall passt
    if (state.follow) {
      const room = MAX_POINTS - state.points.length;
      const fixes = state.follow.iter < 6 && room > 0
        ? followFixes(state.follow.coords, r.coords, state.points.map(p => p.lngLat), { max: Math.min(40, room) }) : [];
      if (fixes.length) {
        state.follow.iter++;
        fixes.sort((a, b) => b.at - a.at || b.along - a.along).forEach(f => {
          const prevFx = !!(state.points[f.at - 1] && state.points[f.at - 1].fx);
          addPoint([f.ll[0], f.ll[1]], false, false, f.at, true);
          if (state.points[f.at]) state.points[f.at].fx = prevFx;     // geteilter Abschnitt bleibt markiert
        });
        persist();
        state.busy = false;
        recalc();
        return;
      }
      state.follow = null;               // passt (oder keine Durchgänge mehr)
      if (state.replanning) endReplan();
    }
  } catch (e) {
    if (seq !== state.calcSeq) return;
    state.route = null;
    if (state.replanning) { state.follow = null; endReplan(); }
    state.error = String(e.message || e);
    drawRoute();
    drawDiff();
  } finally {
    if (seq === state.calcSeq) { state.busy = false; render(); }
  }
}

/* ---------- Anzeige ---------- */
/* Löschen: immer mit Rückfrage (Planer, Karte, Mehr …). Eine gespeicherte
 * Route verschwindet nur von der Karte, unter Meine Routen bleibt sie. */
function askClear() {
  const n = state.points.length;
  if (!n && !state.route && !state.gpx && !state.busy) return;
  const done = msg => { closeSheet(); clearAll(); toast(msg); };
  if (state.savedId) {
    openSheet({
      title: "Route von der Karte nehmen?",
      html: `<p class="muted">„${escapeHtml(state.savedName || "Route")}“ bleibt unter Touren → Routen gespeichert.</p>`,
      actions: [
        { label: "Abbrechen", onClick: closeSheet },
        { label: "Entfernen", danger: true, onClick: () => done("Route von der Karte genommen") },
      ],
    });
    return;
  }
  openSheet({
    title: "Route löschen?",
    html: `<p class="muted">${state.route ? "Die Route ist nicht gespeichert." : "Die gesetzten Punkte werden entfernt."}</p>`,
    actions: [
      state.route ? { label: "Speichern", onClick: () => { closeSheet(); saveSheet(); } } : { label: "Abbrechen", onClick: closeSheet },
      { label: "Löschen", danger: true, onClick: () => done("Route gelöscht") },
    ],
  });
}

/* Hinweis oben auf der Karte, solange eine Planung da ist: antippen → Planen, ✕ → löschen */
function renderChip() {
  const chip = $("planChip");
  if (!chip) return;
  const n = state.points.length;
  const show = (n > 0 || !!state.gpx) && !(ctx && ctx.nav && ctx.nav.navigatedPlan && ctx.nav.navigatedPlan());
  chip.hidden = !show;
  if (!show) return;
  const what = state.savedName ? escapeHtml(state.savedName)
    : state.route ? `Geplante Route · ${fmtKm(state.route.distance)}` : n ? `Planung · ${n} ${n === 1 ? "Punkt" : "Punkte"}` : "GPX-Linie";
  $("planChipOpen").innerHTML = `<span class="sw"></span>${what}`;
}

function render() {
  renderChip();
  $("planClear").disabled = !(state.points.length || state.route || state.gpx || state.busy);
  const a = ACTIVITIES[state.activity];
  renderProfileBtn();

  const info = $("planInfo");
  const n = state.points.length;
  const title = state.savedName ? `<div class="plan-title">📌 ${escapeHtml(state.savedName)}</div>` : "";
  if (state.missing && state.missing.length) {
    const m = getManifest();
    const rows = state.missing.map(name => {
      const t = m?.tiles[name];
      return t
        ? `<button class="chip-btn" data-tile="${escapeHtml(name)}">⬇ ${escapeHtml(t.label?.[uiLang()] || name)} (${fmtBytes(packageSize(name))})</button>`
        : `<span class="muted">${escapeHtml(name)}: keine Offline-Karte verfügbar</span>`;
    }).join("");
    info.innerHTML = `${title}<div class="warn">Für diese Route fehlt die Offline-Karte:</div><div class="chips">${rows}</div>`;
  } else if (state.busy) {
    info.innerHTML = `${title}<div class="muted"><span class="spinner"></span> Route wird berechnet …</div>`;
  } else if (state.error) {
    info.innerHTML = `${title}<div class="warn">${escapeHtml(state.error)}</div>`;
  } else if (state.route) {
    const r = state.route;
    info.innerHTML = `${title}<div class="stats">
      <div><b>${fmtKm(r.distance)}</b><span>Länge</span></div>
      <div><b>↑ ${Math.round(r.ascent)} m</b><span>↓ ${Math.round(r.descent)} m</span></div>
      <div><b>${fmtDuration(r.time)}</b><span>${a.timeLabel}</span></div>
      <button type="button" class="stat-trash" data-clear aria-label="Route löschen" title="Route löschen">
        <svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>
    </div>`;
  } else {
    info.innerHTML = title;
  }
  if (!state.route && state.compare && state.compare.line && (state.missing || state.error)) {
    info.insertAdjacentHTML("beforeend", `<p class="muted diff-note">Gestrichelt: die gespeicherte Linie.</p>`);
  }
  const d = state.diff;
  if (d && state.route) {
    const n = d.zones.length;
    const delta = d.newLen - d.oldLen;
    const dtxt = Math.abs(delta) >= 100 ? ` · ${delta > 0 ? "+" : "−"}${fmtKm(Math.abs(delta))}` : "";
    info.insertAdjacentHTML("beforeend", `<div class="route-diff">
      <p><b>${d.failed ? `${n === 1 ? "Eine Stelle ließ" : `${n} Stellen ließen`} sich nicht wiederherstellen` : `Weicht an ${n === 1 ? "einer Stelle" : `${n} Stellen`} von der gespeicherten Route ab`}</b>${dtxt}
        <small>${d.failed ? "Vielleicht ist der Weg dort nicht mehr begehbar. Punkte von Hand setzen oder die neue Route übernehmen." : "Gestrichelt die gespeicherte Linie, orange die Stellen. Wohl wegen neuer Kartendaten."}</small></p>
      <div class="diff-btns">
        <button type="button" class="btn" data-diff="next">${n > 1 ? "Nächste Stelle" : "Stelle zeigen"}</button>
        ${d.failed ? "" : `<button type="button" class="btn" data-diff="restore">Alten Verlauf</button>`}
        <button type="button" class="btn primary" data-diff="accept">Neue übernehmen</button>
      </div>
      <button type="button" class="diff-x" data-diff="dismiss" aria-label="Hinweis schließen">✕</button>
    </div>`);
  }
  info.classList.toggle("empty", !state.route && !state.error && !state.busy && !(state.missing && state.missing.length));
  $("planPanel").classList.toggle("tp-mode", !!state.tp);
  $("planTpBar").hidden = !state.tp;
  if (state.tp) {
    $("planTpText").innerHTML = state.busy ? "Wird nachgeplant …"
      : state.route ? "Für das TourPack nachgeplant. Punkte lassen sich bei Bedarf noch verschieben."
      : "Nachplanen hat nicht geklappt. Punkte setzen oder abbrechen.";
    $("planTpOk").disabled = !state.route || state.busy;
  }
  $("planNav").disabled = !state.route;
  $("planNav").textContent = ctx && ctx.nav && ctx.nav.navigatedPlan && ctx.nav.navigatedPlan() ? "Zur Navigation" : "Navigieren";
  renderExtras();
}

/* Höhenprofil und Wege & Untergrund (gemeinsamer Code der Website) */
function renderExtras() {
  const r = state.route;
  if (!r && state.sub) closeSub();
  const sub = r ? state.sub : null;
  $("planPanel").classList.toggle("sub-open", !!sub);
  $("planSub").hidden = !sub;
  $("planSubTitle").textContent = sub === "elev" ? "Höhenprofil" : sub === "ways" ? "Wege & Untergrund" : "";
  $("planElev").hidden = sub !== "elev";
  $("planWays").hidden = sub !== "ways";
  if (!r) return;
  const E = window.AndromedaElevation;
  if (sub === "elev" && E) {
    const data = E.computeData(r.coords);
    $("planElevMsg").hidden = !!data;
    $("planElevChartWrap").hidden = !data;
    if (data) {
      state.chartData = data;
      requestAnimationFrame(() => {
        state.chart = E.drawChart($("planElevChart"), data, ACTIVITIES[state.activity].group);
        E.updateLegend($("planElevLegend"), ACTIVITIES[state.activity].group);
      });
    }
  }
  const W = window.AndromedaWayStats;
  if (sub === "ways" && W) {
    $("planWays").innerHTML = W.renderHtml(r.tagSegments || []);
  }
}

let unSubBack = null;
function openSub(which) {
  state.sub = which;
  if (!unSubBack) unSubBack = ctx.pushBack(closeSub);
  setCollapsed(false);
  renderExtras();
}
function closeSub() {
  state.sub = null;
  if (unSubBack) { const u = unSubBack; unSubBack = null; u(); }
  if (state.hlCat) { state.hlCat = null; const s = ctx.map.getSource("route-hl"); if (s) s.setData(EMPTY); }
  renderExtras();
}

function highlightCategory(catId, catName) {
  const W = window.AndromedaWayStats;
  const r = state.route;
  if (!W || !r) return;
  const src = ctx.map.getSource("route-hl");
  if (state.hlCat === catId) { state.hlCat = null; src.setData(EMPTY); renderWaysActive(); return; }
  const fn = catId.startsWith("wayStatsBlock") ? W.categorizeWayType
    : catId.startsWith("surfStatsBlock") ? W.categorizeSurface : W.categorizeSacScale;
  const lines = [];
  let cur = null;
  for (const seg of r.tagSegments || []) {
    const hit = fn(W.parseWayTags(seg.properties)) === catName;
    if (hit) {
      if (cur && cur.length && seg.coords.length) cur.push(...seg.coords.slice(1)); else cur = seg.coords.slice();
    } else if (cur) { lines.push(cur); cur = null; }
  }
  if (cur) lines.push(cur);
  if (!lines.length) { toast("Keine Abschnitte in dieser Kategorie."); return; }
  state.hlCat = catId;
  src.setData({ type: "FeatureCollection", features: lines.map(c => ({ type: "Feature", geometry: { type: "LineString", coordinates: c }, properties: {} })) });
  renderWaysActive();
}
function renderWaysActive() {
  document.querySelectorAll("#planWays .stats-row").forEach(row =>
    row.classList.toggle("active", row.dataset.catId === state.hlCat));
}

/* ---------- Panel: einklappen / ausklappen ----------
 * Das Panel hat immer seine natürliche Höhe (wächst mit Höhenprofil usw.).
 * Griff antippen oder am Kopf/an den Kennzahlen nach unten wischen klappt
 * es ein (nur Kennzahlen), nach oben wischen klappt es wieder auf. */
function setCollapsed(on) {
  const el = $("planPanel");
  el.style.height = "";
  el.classList.toggle("collapsed", !!on);
}

function initPanelDrag() {
  const panel = $("planPanel");
  let drag = null;

  $("planToggle").addEventListener("click", () => {
    if (drag && drag.moved) return;
    setCollapsed(!panel.classList.contains("collapsed"));
  });

  const startable = t => !!t.closest("#planHead, #planInfo") && !t.closest("#planInfo button");

  panel.addEventListener("pointerdown", e => {
    if (e.button > 0 || !startable(e.target)) return;
    drag = { id: e.pointerId, y: e.clientY, x: e.clientX, h: panel.offsetHeight, moved: false };
  });
  panel.addEventListener("pointermove", e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.y, dx = e.clientX - drag.x;
    if (!drag.moved) {
      if (Math.abs(dy) < 8 || Math.abs(dy) < Math.abs(dx)) {
        if (Math.abs(dx) > 12) drag = null;   // waagrecht: Profilleiste scrollen
        return;
      }
      drag.moved = true;
      try { panel.setPointerCapture(e.pointerId); } catch {}
    }
    e.preventDefault();
    // Folgt dem Finger nach unten als Rückmeldung, rastet beim Loslassen ein
    panel.style.transform = dy > 0 ? `translateY(${dy}px)` : "";
  });
  const end = e => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag, dy = e.clientY - d.y;
    panel.style.transform = "";
    if (d.moved) {
      if (dy > 40) setCollapsed(true);
      else if (dy < -40) setCollapsed(false);
      setTimeout(() => { drag = null; }, 0);   // Klick danach nicht als Tipp werten
    } else drag = null;
  };
  panel.addEventListener("pointerup", end);
  panel.addEventListener("pointercancel", end);
}

/* ---------- Blätter ---------- */
function optionsSheet() {
  const a = ACTIVITIES[state.activity];
  const o = opts();
  const list = a.custom ? [] : a.kind === "bike" ? BIKE_OPTIONS : FOOT_OPTIONS;
  let html = `<label class="field"><span>Persönliche Einstellung</span><select data-fitness>${FITNESS.map(f =>
    `<option value="${f.v}"${f.v === state.fitness ? " selected" : ""}>${escapeHtml(f.label)}</option>`).join("")}</select>
    <small class="muted">Die Zeitangabe wird mit diesem Faktor gerechnet.</small></label>`;
  if (a.custom) {
    const pr = profileForActivity(state.activity);
    html += `<p class="muted">Eigenes Profil${pr && pr.fileName ? ` (${escapeHtml(pr.fileName)})` : ""}: Wegwahl und Einstellungen kommen aus der Profildatei.${pr && pr.note ? `<br>${escapeHtml(pr.note)}` : ""}</p>`;
  } else if (a.kind === "foot") {
    const floor = state.sacFloor || 0;
    const sel = (key, labelFn, min = 0) => `<select data-key="${key}">${SAC_LEVELS.map(l =>
      `<option value="${l.v}"${o[key] === l.v ? " selected" : ""}${+l.v < min ? " disabled" : ""}>${escapeHtml(labelFn(l))}</option>`).join("")}</select>`;
    html += `<label class="field"><span>Maximale SAC-Schwierigkeit</span>${sel("SAC_scale_limit", l => l.label, floor)}
      ${floor ? `<small class="muted">Der nachgeplante Weg enthält T${floor}, darunter geht es für diese Planung nicht.</small>` : ""}</label>`;
    html += `<label class="field"><span>Bevorzugte SAC-Schwierigkeit</span>${sel("SAC_scale_preferred", l => l.label.split(":")[0])}</label>`;
  }
  html += list.map(opt =>
    `<label class="check"><input type="checkbox" data-key="${opt.key}"${o[opt.key] ? " checked" : ""}><span>${escapeHtml(opt.label)}</span></label>`
  ).join("");
  openSheet({
    title: `Parameter: ${a.icon} ${a.label}`,
    html,
    actions: [
      { label: "Standard", onClick: () => {
        // Standard-Planungsparameter aus den Einstellungen (nicht unter die Stufe des nachgeplanten Wegs)
        const so = standardOptions(state.activity);
        if (isFoot() && state.sacFloor && +so.SAC_scale_limit < state.sacFloor) so.SAC_scale_limit = String(state.sacFloor);
        state.options[state.activity] = so;
        state.fitness = standardFitness();
        closeSheet(); changed();
      } },
      { label: "Übernehmen", primary: true, onClick: () => {
        document.querySelectorAll("#sheetBody [data-key]").forEach(el => {
          o[el.dataset.key] = el.type === "checkbox" ? el.checked : el.value;
        });
        const f = document.querySelector("#sheetBody [data-fitness]");
        if (f) state.fitness = parseFloat(f.value) || DEFAULT_FITNESS;
        if (isFoot() && state.sacFloor && +o.SAC_scale_limit < state.sacFloor) o.SAC_scale_limit = String(state.sacFloor);
        if (+o.SAC_scale_preferred > +o.SAC_scale_limit) o.SAC_scale_preferred = o.SAC_scale_limit;
        closeSheet(); changed();
      } },
    ],
  });
}

function defaultName() {
  return state.nameHint || `${tx(ACTIVITIES[state.activity].label)} ${new Date().toLocaleDateString(uiLocale())}`;
}

/* Vom Routen-Assistenten: neue Planung aus fertigen Punkten (Start, Zwischenpunkte, Ziel) */
export function planFromPoints(lonlats, activity, name, follow = null, { ask = false, freeLegs = [] } = {}) {
  const go = () => {
    clearAll();
    if (ACTIVITIES[activity]) state.activity = activity;
    state.nameHint = name || "";
    const pts = lonlats.slice(0, MAX_POINTS);
    pts.forEach((ll, i) => addPoint([ll[0], ll[1]], false, false, null, i > 0 && i < pts.length - 1));
    // Abschnitte entlang des Wegs markieren; freie (z. B. Rückweg einer Rundtour) nicht
    if (follow) state.points.forEach((p, i) => { p.fx = i < state.points.length - 1 && !freeLegs.includes(i); });
    ctx.showTab("plan");
    changed();
    state.follow = follow && follow.length > 1 ? { coords: follow, iter: 0 } : null;
    if (state.follow) beginReplan();            // entlang eines Wegs: ohne SAC-Grenze
    setTimeout(fitRoute, 300);
  };
  // Assistent: jede bisherige Planung wird ersetzt – vorher fragen
  if ((ask && state.points.length) || (state.route && !state.savedId)) {
    openSheet({
      title: "Aktuelle Planung ersetzen?",
      html: `<p class="muted">${state.savedId ? "Die Planung wird aus dem Planer entfernt; die gespeicherte Route bleibt erhalten."
        : "Die bisherige Planung wird gelöscht."}</p>`,
      actions: [
        { label: "Abbrechen", onClick: closeSheet },
        { label: "Ersetzen", primary: true, onClick: () => { closeSheet(); go(); } },
      ],
    });
    return;
  }
  go();
}

/* „Route …“: nach Themen gruppiert */
function moreSheet() {
  const has = !!state.route, n = state.points.length;
  const item = (act, icon, label, enabled = true) =>
    `<button type="button" class="menu-item" data-act="${act}"${enabled ? "" : " disabled"}><span>${icon}</span><span class="grow">${escapeHtml(label)}</span></button>`;
  const group = (head, rows) => (rows.filter(Boolean).length ? `<h3 class="sheet-h">${head}</h3><div class="menu-list">${rows.join("")}</div>` : "");
  const share = ACTIVITIES[state.activity].custom ? item("share", "🔗", "Link teilen (nicht mit eigenem Profil)", false)
    : n > LINK_MAX_POINTS ? item("share", "🔗", `Link teilen (höchstens ${LINK_MAX_POINTS} Punkte)`, false)
    : item("share", "🔗", "Link teilen (öffnet auf der Website)", n >= 2);
  openSheet({
    title: "Route",
    html: group("Ansehen", [
        item("elev", "⛰", "Höhenprofil", has),
        item("ways", "🛤", "Wege und Untergrund", has),
        item("dir", "🚗", "Anfahrt zum Start", n > 0),
      ])
      + group("Speichern und teilen", [
        item("save", "💾", state.savedId ? "Speichern / umbenennen" : "Route speichern", has),
        item("pfshare", "📤", "Plan teilen", n >= 2),
        share,
        item("gpx", "⬆", "GPX exportieren", has),
      ])
      + group("Öffnen", [
        item("pfopen", "📂", "Plan öffnen"),
        item("import", "⬇", "GPX importieren"),
        state.gpx ? item("gpxoff", "✕", "GPX-Overlay ausblenden") : "",
      ])
      + group("Bearbeiten", [
        item("reverse", "⇄", "Richtung umkehren", n >= 2),
        state.points.some(p => p.auto) ? item("autopts", showAuto() ? "◌" : "◉", showAuto() ? "Automatische Zwischenpunkte ausblenden" : "Automatische Zwischenpunkte einblenden") : "",
      ])
      + `<div class="set-group" style="margin-top:12px"><label class="set-row"><span class="set-text">Schnelles Planen<small>Punkt mit kurzem Tippen statt langem Drücken</small></span><input type="checkbox" class="switch" id="planFast"${fastPlan() ? " checked" : ""}></label></div>`,
  });
  $("planFast").addEventListener("change", e => { setSetting("fastPlan", e.target.checked); render(); });
  $("sheetBody").querySelectorAll("[data-act]").forEach(b => b.addEventListener("click", () => {
    closeSheet();
    ({ save: saveSheet, share: doShare, gpx: doGpx, import: () => $("gpxFile").click(),
      pfshare: doPlanFile, pfopen: () => $("planFile").click(),
      elev: () => openSub("elev"), ways: () => openSub("ways"),
      autopts: () => { state.showAuto = !showAuto(); relabel(); persist(); },
      dir: () => { const p = state.points[0]; if (p) openDirections(p.lngLat[0], p.lngLat[1], state.savedName || "Route", "der Route"); },
      gpxoff: () => { state.gpx = null; drawGpx(); render(); }, reverse })[b.dataset.act]();
  }));
}

function saveSheet() {
  const name = state.savedName || defaultName();
  openSheet({
    title: state.savedId ? "Route speichern" : "Neue Route speichern",
    html: `<label class="field"><span>Name</span><input type="text" id="saveName" maxlength="80" value="${escapeHtml(name)}"></label>`,
    actions: [
      ...(state.savedId ? [{ label: "Als neue Route", onClick: () => doSave(false) }] : []),
      { label: "Speichern", primary: true, onClick: () => doSave(true) },
    ],
  });
  setTimeout(() => { const i = $("saveName"); if (i) { i.focus(); i.select(); } }, 50);
}

function doSave(overwrite) {
  const name = ($("saveName").value || "").trim() || defaultName();
  const r = state.route;
  const entry = saveRoute({
    id: overwrite ? state.savedId : null,
    created: overwrite && state.savedId ? (getRoute(state.savedId) || {}).created : undefined,
    name, activity: state.activity, options: opts(), fitness: state.fitness,
    points: ptsOut(), sacFloor: state.sacFloor || 0,
    stats: r ? { distance: r.distance, ascent: r.ascent, descent: r.descent, time: r.time } : null,
    line: r ? encodeLine(r.coords) : undefined,
  });
  state.savedId = entry.id;
  state.savedName = entry.name;
  state.compare = null;
  state.diff = null;
  drawDiff();
  persist();
  closeSheet();
  render();
  try { localStorage.setItem("ae.toursSeg", "routes"); } catch {}
  toast("Gespeichert unter Touren → Routen", "success");
}

async function doShare() {
  if (state.points.length > LINK_MAX_POINTS) { toast(`Links gehen nur bis ${LINK_MAX_POINTS} Punkte. Stattdessen „Plan teilen“ verwenden.`); return; }
  try {
    await shareLink(planData(), state.savedName || defaultName());
  } catch (e) {
    toast("Teilen nicht möglich: " + (e.message || e), "error");
  }
}

async function doGpx() {
  try {
    await shareGpx(state.route, state.savedName || defaultName());
  } catch (e) {
    if (!/cancel/i.test(String(e.message))) toast("Export fehlgeschlagen: " + e.message, "error");
  }
}

/* ---------- GPX-Import ---------- */
async function onGpxFile(file) {
  let coords;
  try {
    const parsed = window.AndromedaGpx.parse(await file.text());
    coords = parsed.coords.map(c => [c[0], c[1]]);
  } catch (e) {
    toast("GPX nicht lesbar: " + (e.message || e), "error");
    return;
  }
  if (coords.length < 2) { toast("Die GPX-Datei enthält keine Track-Punkte.", "error"); return; }
  trackChoice(coords, { title: "GPX importieren", label: `${file.name} · ${coords.length} Punkte` });
}

/* Track (GPX oder Tour) übernehmen: als Linie zeigen oder nachplanen.
 * suggest: vorgeschlagene Aktivität (steht dann oben) */
function trackChoice(coords, { title, label, suggest = null }) {
  const order = Object.keys(ACTIVITIES).sort((a, b) => (b === suggest) - (a === suggest));
  const acts = order.map(id => { const a = ACTIVITIES[id];
    return `<button type="button" class="menu-item" data-replan="${escapeHtml(id)}"><span>${escapeHtml(a.icon)}</span>Nachplanen: ${escapeHtml(a.label)}</button>`; }).join("");
  openSheet({
    title,
    html: `<p class="muted">${escapeHtml(label)}</p>
      <div class="menu-list">
        <button type="button" class="menu-item" data-overlay><span>〰</span>Nur als Linie anzeigen (zum Nachzeichnen)</button>
        ${acts}
      </div>
      <p class="note">Nachplanen setzt Wegpunkte entlang des Tracks und lässt BRouter die Route neu rechnen${state.points.length ? ". Die bisherigen Punkte werden ersetzt" : ""}.</p>`,
  });
  $("sheetBody").querySelector("[data-overlay]").addEventListener("click", () => {
    closeSheet(); ctx.showTab("plan"); state.gpx = coords; drawGpx(); fitTo(coords);
  });
  $("sheetBody").querySelectorAll("[data-replan]").forEach(b => b.addEventListener("click", () => {
    closeSheet(); ctx.showTab("plan"); planFromGpx(coords, b.dataset.replan);
  }));
}

/* Von außen (Tour-Viewer): Tour im Planer öffnen */
export function importTrack(coords, name, suggest) {
  const c = coords.map(p => [p[0], p[1]]);
  if (c.length < 2) { toast("Die Tour hat keine Route.", "error"); return; }
  trackChoice(c, { title: "Im Planer öffnen", label: name, suggest });
}

function fitTo(coords) {
  let w = 180, s = 90, e = -180, n = -90;
  for (const c of coords) { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); }
  ctx.map.fitBounds([[w, s], [e, n]], { padding: 60, maxZoom: 15, duration: 500 });
}

async function planFromGpx(coords, activity) {
  let wpIdx = extractWaypointsFromGpx(coords);
  if (wpIdx.length < 2) { toast("Konnte keine Wegpunkte aus der GPX ableiten.", "error"); return; }
  clearAll();
  state.activity = activity;
  beginReplan();                              // ohne SAC-Grenze, siehe endReplan()
  state.gpx = coords;
  drawGpx();
  fitTo(coords);
  const setPoints = () => {
    state.points.forEach(p => p.marker.remove());
    state.points = [];
    wpIdx.forEach((i, k) => addPoint(coords[i], false, false, null, k > 0 && k < wpIdx.length - 1));
    state.points.forEach((p, i) => { p.fx = i < state.points.length - 1; });   // ganzer Track nachgeplant
    return JSON.stringify(state.points.map(p => p.lngLat));
  };
  let sig = setPoints();
  const first = wpIdx.length;
  await recalc();
  for (let pass = 0; pass < GPX_REFINE_PASSES; pass++) {
    if (!state.route || JSON.stringify(state.points.map(p => p.lngLat)) !== sig) break;
    const add = refineIndicesAgainstRoute(coords, wpIdx, state.route.coords);
    if (!add.length) break;
    wpIdx = Array.from(new Set(wpIdx.concat(add))).sort((a, b) => a - b);
    sig = setPoints();
    await recalc();
  }
  const extra = wpIdx.length - first;
  toast(state.route
    ? `Route aus ${wpIdx.length} Punkten nachgeplant${extra ? ` (${extra} zur Anpassung ergänzt)` : ""}.`
    : "Nachplanen nicht möglich, siehe Hinweis im Planer.");
  if (state.replanning) setTimeout(endReplan, state.route ? 1800 : 0);   // Hinweis auf höhere SAC-Stufe danach
}

/* Bewegungsart: Knopf links über dem Panel, Auswahl als Menü */
function renderProfileBtn() {
  const a = ACTIVITIES[state.activity] || ACTIVITIES.hiking;
  $("planProfile").innerHTML = `<span>${escapeHtml(a.icon)}</span><b>${escapeHtml(a.label)}</b>`
    + `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>`;
}
function activitySheet() {
  const row = ([id, a]) => `<button type="button" class="menu-item${id === state.activity ? " active" : ""}" data-activity="${escapeHtml(id)}">`
    + `<span>${escapeHtml(a.icon)}</span><span class="grow">${escapeHtml(a.label)}</span></button>`;
  const all = Object.entries(ACTIVITIES);
  const std = all.filter(([, a]) => !a.custom), own = all.filter(([, a]) => a.custom);
  openSheet({
    title: "Bewegungsart",
    html: `<div class="menu-list">${std.map(row).join("")}</div>`
      + (own.length ? `<h3 class="sheet-h">Eigene Profile</h3><div class="menu-list">${own.map(row).join("")}</div>` : ""),
  });
  $("sheetBody").querySelectorAll("[data-activity]").forEach(b => b.addEventListener("click", () => {
    closeSheet();
    if (b.dataset.activity !== state.activity) { state.activity = b.dataset.activity; changed(); }
  }));
}

/* ---------- Öffentlich ---------- */
export function initPlan(c) {
  ctx = c;
  const map = c.map;
  onProfilesChange(() => {
    if (!ACTIVITIES[state.activity]) state.activity = "hiking";   // Profil gelöscht
    render();
  });
  $("planOptions").addEventListener("click", optionsSheet);
  $("planMore").addEventListener("click", moreSheet);
  $("planClear").addEventListener("click", askClear);
  $("planInfo").addEventListener("click", e => {
    if (e.target.closest("[data-clear]")) return askClear();
    const b = e.target.closest("[data-diff]");
    if (!b) return;
    ({ next: diffShowNext, restore: diffRestore, accept: diffAccept, dismiss: diffDismiss })[b.dataset.diff]();
  });
  $("planChipOpen").addEventListener("click", () => c.showTab("plan"));
  $("planChipClear").addEventListener("click", askClear);
  $("planNav").addEventListener("click", startNavigation);
  $("planTpOk").addEventListener("click", () => tpFinish(true));
  $("planTpCancel").addEventListener("click", () => tpFinish(false));
  $("planInfo").addEventListener("click", ev => {
    const b = ev.target.closest("[data-tile]");
    if (b) c.openTiles(b.dataset.tile);
  });
  initPanelDrag();
  $("planProfile").addEventListener("click", activitySheet);
  $("planLayers").addEventListener("click", () => openLayersSheet(c));
  $("planFit").addEventListener("click", fitRoute);
  // Knöpfe über der Karte folgen der Höhe des Panels
  const panel = $("planPanel");
  const setH = () => document.body.style.setProperty("--plan-h", `${panel.offsetHeight}px`);
  if (typeof ResizeObserver === "function") new ResizeObserver(setH).observe(panel);
  setH();
  $("planSubBack").addEventListener("click", closeSub);
  $("planWays").addEventListener("click", ev => {
    const row = ev.target.closest(".stats-row");
    if (row) highlightCategory(row.dataset.catId, row.dataset.catName);
  });
  const E = window.AndromedaElevation;
  if (E) {
    E.bindHover({
      canvas: $("planElevChart"), tooltip: $("planElevTip"),
      getData: () => state.chart,
      onRedraw: () => { state.chart = E.drawChart($("planElevChart"), state.chartData, ACTIVITIES[state.activity].group); },
      onIndex: i => {
        const p = state.route && state.route.coords[i];
        if (p) ctx.map.getSource("route-hover").setData({ type: "Feature", geometry: { type: "Point", coordinates: [p[0], p[1]] }, properties: {} });
      },
      onLeave: () => { const s = ctx.map.getSource("route-hover"); if (s) s.setData(EMPTY); },
    });
  }
  $("planFile").addEventListener("change", async () => {
    const f = $("planFile").files && $("planFile").files[0];
    $("planFile").value = "";
    if (f) openPlanFile(await f.text());
  });
  const file = $("gpxFile");
  file.addEventListener("change", () => {
    const f = file.files && file.files[0];
    file.value = "";
    if (f) onGpxFile(f);
  });

  map.on("click", e => {
    if (c.picking) return;                    // Routen-Assistent wählt gerade einen Punkt
    if (c.activeTab() !== "plan") return;
    const t = e.originalEvent && e.originalEvent.target;
    if (t && t.closest && t.closest(".maplibregl-marker")) return;   // Tipp auf einen Punkt
    if (Date.now() - pressAt < 1000) return;                          // Loslassen nach langem Druck
    // Ort, Symbol, Suchtreffer angetippt: ohne Schnelles Planen dasselbe Menü
    // wie beim langen Drücken, mit Name und Art; sonst gleich als Punkt
    const pl = placeAt(c, e.point);
    if (!fastPlan()) {
      if (pl) planPress({ lng: pl.lon, lat: pl.lat }, e.point, pl);
      else if (hitsTrail(e.point)) trailHint();
      else tapHint();
      return;
    }
    if (pl) { addPoint([pl.lon, pl.lat]); return; }
    // Tipp auf die Route → Zwischenpunkt
    if (hitsRoute(e.point) && insertOnRoute([e.lngLat.lng, e.lngLat.lat])) return;
    addPoint([e.lngLat.lng, e.lngLat.lat]);
  });
  onPackagesChange(() => { if (state.missing) recalcSoon(); });

  const start = () => { ensureLayers(); restore(); render(); if (state.points.length > 1) recalcSoon(); readyResolve(); };
  onMapReady(map, start);
}

/* ---------- TourPack-Editor: Strecke nachplanen lassen ----------
 * Setzt Punkte entlang des Tracks (wie GPX → Nachplanen), zeigt den Track
 * als Linie daneben und eine Leiste „Übernehmen / Abbrechen“. */
export function replanForTour(coords, activity, { onDone, onCancel }) {
  const go = () => {
    state.tp = { onDone, onCancel };
    ctx.showTab("plan");
    setCollapsed(false);
    render();
    planFromGpx(coords.map(c => [c[0], c[1]]), ACTIVITIES[activity] ? activity : "hiking").finally(render);
  };
  if (state.route && !state.savedId && !state.tp) {
    openSheet({
      title: "Aktuelle Planung ersetzen?",
      html: `<p class="muted">Zum Nachplanen braucht der Planer Platz. Die bisherige Route ist nicht gespeichert.</p>`,
      actions: [
        { label: "Abbrechen", onClick: () => { closeSheet(); onCancel && onCancel(); } },
        { label: "Ersetzen", primary: true, onClick: () => { closeSheet(); go(); } },
      ],
    });
    return;
  }
  go();
}
function tpFinish(ok) {
  const t = state.tp;
  if (!t) return;
  const r = state.route;
  if (ok && (!r || state.busy)) { toast("Die Route wird noch berechnet …"); return; }
  const out = ok ? { coords: r.coords, hints: r.hints || [], tagSegments: r.tagSegments || [], time: r.time, activity: state.activity } : null;
  state.tp = null;
  clearAll();
  render();
  if (ok) t.onDone(out); else if (t.onCancel) t.onCancel();
}

/* aktuelle Planung für den TourPack-Editor */
export function currentRoute() {
  const r = state.route;
  if (!r) return null;
  return { coords: r.coords, hints: r.hints || [], tagSegments: r.tagSegments || [], time: r.time,
    activity: state.activity, name: state.savedName || defaultName() };
}
/* wartet, bis die Planung fertig gerechnet ist → Route oder null */
export function routeReady(timeoutMs = 90000) {
  const t0 = Date.now();
  return new Promise(res => {
    const tick = () => {
      if (!state.busy && (state.route || state.error || state.missing || Date.now() - t0 > 1500)) return res(currentRoute());
      if (Date.now() - t0 > timeoutMs) return res(null);
      setTimeout(tick, 250);
    };
    setTimeout(tick, 300);
  });
}

/* Von außen: Planung mit vorgegebenen Punkten starten */
export function startWith(lonlats) {
  clearAll();
  ctx.showTab("plan");
  lonlats.forEach(p => addPoint(p, false));
  recalcSoon();
  if (lonlats.length === 1) toast(fastPlan() ? "Ziel auf die Karte tippen." : "Für das Ziel lange auf die Karte drücken.");
}

/* „Route hierher planen“ von Karte, Suche oder Info-Blatt.
 * Gibt es schon eine Route, wird gefragt: neues Ziel anhängen (das
 * bisherige Ziel bleibt als Zwischenpunkt) oder komplett neu planen. */
export function routeTo(lonlat, name = "") {
  const me = lastPosition();
  const fresh = () => startWith(me ? [[me.lon, me.lat], lonlat] : [lonlat]);
  const n = state.points.length;
  if (n === 0) { fresh(); return; }
  if (n === 1) {                       // nur ein Start gesetzt → wird das Ziel
    ctx.showTab("plan");
    addPoint(lonlat);
    return;
  }
  const label = name ? `„${escapeHtml(name)}“` : "Dieser Ort";
  const last = state.savedName ? escapeHtml(state.savedName) : "die aktuelle Route";
  openSheet({
    title: "Es gibt schon eine Route",
    html: `<p>${label} als neues Ziel an ${last} anhängen, oder die Route ersetzen?</p>
      <div class="menu-list">
        <button type="button" class="menu-item" data-rt="append"><span>➕</span><span class="grow">Als neues Ziel anhängen<small>Das bisherige Ziel bleibt als Zwischenpunkt ${n - 1}.</small></span></button>
        <button type="button" class="menu-item" data-rt="replace"><span>↺</span><span class="grow">Neue Route planen<small>${me ? "Vom aktuellen Standort" : "Ab diesem Ort"}; die bisherige Route wird verworfen${state.savedId ? " (gespeichert bleibt sie unter Touren → Routen)" : ""}.</small></span></button>
      </div>`,
    actions: [{ label: "Abbrechen", onClick: closeSheet }],
  });
  $("sheetBody").querySelectorAll("[data-rt]").forEach(b => b.addEventListener("click", () => {
    closeSheet();
    if (b.dataset.rt === "append") {
      ctx.showTab("plan");
      // gespeicherte Route nicht unbemerkt überschreiben: ab jetzt eine neue Planung
      if (state.savedId) { state.savedId = null; state.savedName = ""; }
      addPoint(lonlat);
      const all = state.points.map(p => p.lngLat);
      fitTo(all);
      toast(name ? `${name} ist das neue Ziel.` : "Neues Ziel angehängt.");
    } else fresh();
  }));
}

/* Gespeicherte Route öffnen */
export function openSaved(r) {
  clearAll();
  if (ACTIVITIES[r.activity]) state.activity = r.activity;
  if (r.options) state.options[state.activity] = { ...standardOptions(state.activity), ...r.options };
  state.fitness = standardFitness();          // Tempo ist persönlich: immer das eigene
  state.sacFloor = +r.sacFloor || 0;
  state.savedId = r.id;
  state.savedName = r.name;
  state.compare = { id: r.id, line: r.line ? decodeLine(r.line) : null };
  (r.points || []).forEach(p => addPoint(p.ll, false, !!p.sl, null, !!p.a));
  applyFx(r.points);
  ctx.showTab("plan");
  const pts = (r.points || []).map(p => p.ll);
  if (pts.length) fitTo(pts);
  changed();
}

/* Plandatei öffnen (Planer → Mehr oder „Öffnen mit“ von außen) */
export async function openPlanFile(text) {
  let d;
  try { d = readPlanFile(text); } catch (e) { toast(e.message, "error"); return; }
  await plannerReady;                       // beim Kaltstart: erst nach dem Wiederherstellen
  const same = state.points.length === d.points.length
    && state.points.every((p, i) => Math.abs(p.lngLat[0] - d.points[i].ll[0]) < 1e-6 && Math.abs(p.lngLat[1] - d.points[i].ll[1]) < 1e-6);
  const go = () => {
    clearAll();
    state.activity = ACTIVITIES[d.activity] ? d.activity : "hiking";
    // Parameter des Plans übernehmen, Tempo bleibt das eigene
    state.options[state.activity] = { ...standardOptions(state.activity), ...(d.options || {}) };
    state.fitness = standardFitness();
    state.sacFloor = +d.sacFloor || 0;
    state.savedName = d.name;               // „Route speichern“ schlägt diesen Namen vor
    d.points.forEach(p => addPoint(p.ll, false, !!p.sl, null, !!p.auto));
    applyFx(d.points);
    ctx.showTab("plan");
    fitTo(d.points.map(p => p.ll));
    changed();
    const mine = +standardOptions(state.activity).SAC_scale_limit, theirs = +opts().SAC_scale_limit;
    if (isFoot() && theirs > mine) {
      openSheet({
        title: `„${d.name}“`,
        html: `<p class="note warn">Dieser Plan erlaubt Wege bis <b>T${theirs}</b>, die eigene Standard-Grenze ist T${mine}.</p>
          <p class="muted">Die Route wird mit den Parametern des Plans berechnet. Ändern lässt sich das im Planer unter „Parameter“.</p>${d.note ? `<p class="muted">${escapeHtml(d.note)}</p>` : ""}`,
        actions: [{ label: "OK", primary: true, onClick: closeSheet }],
      });
    } else toast(d.note || `„${d.name}“ geöffnet`);
  };
  if (state.points.length && !state.savedId && !same) {
    openSheet({
      title: "Aktuelle Planung ersetzen?",
      html: `<p class="muted">Die bisherige Planung wird gelöscht.</p>`,
      actions: [
        { label: "Abbrechen", onClick: closeSheet },
        { label: "Ersetzen", primary: true, onClick: () => { closeSheet(); go(); } },
      ],
    });
  } else go();
}

async function doPlanFile() {
  try {
    const p = planData();
    await sharePlanFile({ ...p, name: state.savedName || defaultName() });   // points mit auto
  } catch (e) {
    if (!/cancel/i.test(String(e && e.message))) toast("Teilen nicht möglich: " + (e.message || e), "error");
  }
}

export function onShow() { render(); }

/* Navigation entlang der geplanten Route */
function startNavigation() {
  if (ctx.nav.isActive() && ctx.nav.navigatedPlan && ctx.nav.navigatedPlan()) { ctx.showTab("nav"); return; }
  const r = state.route;
  if (!r) return;
  const a = ACTIVITIES[state.activity];
  ctx.nav.startNav({
    kind: "plan", title: state.savedName || "Geplante Route", group: a.group, planAct: state.activity, planOptions: { ...opts() },
    coords: r.coords, hints: r.hints || [], totalTime: r.time || null,
    waypoints: [],
    // Zwischenpunkte (ohne Start/Ziel) für „Neu berechnen bei Abweichung“
    vias: state.points.slice(1, -1).map(p => p.lngLat),
  });
}

/* Knopf „Ganze Route zeigen“ (nie automatisch: nach jedem Punkt
 * herauszuzoomen wäre lästig) */
export function fitRoute() {
  const pts = state.route ? state.route.coords : state.points.map(p => p.lngLat);
  const all = pts.concat(state.gpx || []);
  if (!all.length) { toast("Noch keine Route."); return; }
  const h = $("planPanel").offsetHeight || 200;
  fitCoords(ctx.map, all, { top: 70, left: 40, right: 60, bottom: h + 66 });
}
/* Für die Suche „… entlang der Route“ */
export function routeCoords() {
  return state.route && state.route.coords && state.route.coords.length > 1
    ? { coords: state.route.coords, name: "Route" } : null;
}

export function hasRoute() { return state.points.length > 0 || !!state.gpx; }

/* Im Tour-Viewer die Planung ausblenden (Linien und Punkte) */
const PLAN_LAYERS = ["gpx-overlay", "route-casing", "route-line", "route-straight", "route-hl-casing", "route-hl", "route-arrows", "route-hover"];
/* beim Öffnen des Planers wieder groß */
export function expandPanel() { if (ctx && $("planPanel").classList.contains("collapsed")) setCollapsed(false); }

export function setPlanVisible(on) {
  if (!ctx) return;
  for (const id of PLAN_LAYERS) if (ctx.map.getLayer(id)) ctx.map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  document.body.classList.toggle("hide-plan-markers", !on);
  renderChip();
}
