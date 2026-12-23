/* Navigation entlang einer Tour, einer geplanten Route oder zu einem Punkt.
 *
 * - GPS über den Vordergrunddienst (Nav-Plugin), läuft auch bei
 *   ausgeschaltetem Bildschirm; Ansagen über die Android-Sprachausgabe.
 * - Oben der Hinweis (Abbiegen, abseits, falsche Richtung), unten frei
 *   wählbare Datenfelder je Sportart.
 * - „Zurück zur Route“ und Abstecher zu einem Punkt liegen ÜBER der
 *   Navigation entlang der Route: die läuft im Hintergrund weiter und
 *   übernimmt wieder, sobald man zurück auf der Route ist.
 * - Info öffnet Tour (Viewer) bzw. Planung, die Navigation läuft weiter;
 *   oben zeigt ein Schild „Navigation“ den Weg zurück.
 *
 * Logik (Projektion, Abbiegepunkte, falsche Richtung) wie im Navigator
 * der Website, siehe core/navengine.js. */
import maplibregl from "maplibre-gl";
import { Capacitor } from "@capacitor/core";
import { Nav } from "andromeda-native";
import { $, toast, openSheet, closeSheet, escapeHtml, spinTo, comingSoon } from "../core/ui.js";
import * as E from "../core/navengine.js";
import { calcRoute, missingTiles, ACTIVITIES, standardOptions, standardFitness } from "../core/routing.js";
import { getSettings, setSetting } from "../core/settings.js";
import { lastPosition, feedPosition } from "../core/location.js";
import { acquireGps, releaseGps, updateGpsNotice } from "../core/gpssession.js";
import { onMapReady, ensureArrowImage } from "../core/offlinemap.js";
import { themeOptions } from "../core/theme.js";
import { onCompass } from "../core/compass.js";
import { openDirections } from "../core/directions.js";
import { drawEmojiIcon, registerIconMaker } from "../core/poicats.js";
import { imageData } from "../core/osmc.js";

const EMPTY = { type: "FeatureCollection", features: [] };
const MAIN_COLOR = "#2a6fbf";
const APP_COLOR = "#1098ad";          // Zustieg, Anfahrt, Abstecher (cyan)
const APP_ARROW = "#0b7285";
const H = (a, b, c, d) => window.AndromedaUtils.haversineM(a, b, c, d);

/* ---------- Einstellungen je Sportart ---------- */
export const NAV_GROUPS = { hiking: "Wandern", cycling: "Radfahren", running: "Laufen" };
const NAV_DEFAULTS = {
  hiking: { fields: ["remaining", "timeLeft", "ascentLeft", "altitude"], voice: true, offSound: true, keepAwake: false, reroute: true, rotate: true, saver: false },
  cycling: { fields: ["speed", "remaining", "eta", "ascentLeft"], voice: true, offSound: true, keepAwake: true, reroute: true, rotate: true, saver: false },
  running: { fields: ["remaining", "pace", "elapsed", "clock"], voice: true, offSound: true, keepAwake: false, reroute: true, rotate: true, saver: false },
};
const FIELDS = {
  remaining: "Restweg", timeLeft: "Restzeit", eta: "Ankunft", ascentLeft: "Aufstieg noch",
  speed: "Tempo", avgSpeed: "Ø Tempo", pace: "Pace", traveled: "Zurückgelegt", elapsed: "Unterwegs",
  altitude: "Höhe", clock: "Uhrzeit", nextWp: "Nächster Wegpunkt", none: "(leer)",
};
// Anzeigedauer bei Ansagen: ab wann „In … Metern“, ab wann „Jetzt“
const VOICE_PRE = { hiking: [100, 35], running: [120, 40], cycling: [300, 90] };
const VOICE_NOW = { hiking: 15, running: 20, cycling: 35 };
const FALLBACK_KMH = { hiking: 4, running: 9, cycling: 16 };
const FOLLOW_ZOOM = { hiking: 16, running: 16, cycling: 15 };

export function navConfig(group) {
  const all = getSettings().nav || {};
  return { ...NAV_DEFAULTS[group], ...(all[group] || {}) };
}
function setNavConfig(group, patch) {
  const all = { ...(getSettings().nav || {}) };
  all[group] = { ...navConfig(group), ...patch };
  setSetting("nav", all);
  if (N && N.src.group === group) pushGuidance();
}

/* ---------- Zustand ---------- */
let ctx = null;
let N = null;            // laufende Navigation
let userMarker = null;
let goalMarker = null, detourMarker = null;   // Zielfahnen
let unBack = null;
let clockTimer = null;

export function isActive() { return !!N; }
/* Für die Suche „… entlang der Route“: nur was noch vor einem liegt */
export function routeCoords() {
  if (!N || !N.main) return null;
  return { coords: N.main.latlngs.map(l => [l[1], l[0]]), doneKm: N.res ? N.res.cumDist / 1000 : 0, name: N.src.tourData ? "Tour" : "Route" };
}
export function navigatedTour() { return N && N.src.tourData ? N.src.tourData : null; }
export function navigatedPlan() { return !!N && N.src.kind === "plan"; }

/* ---------- Hinweise bei Annäherung (Suchtreffer, Orte) ---------- */
const ALERT_RADIUS = { hiking: 150, running: 200, cycling: 300 };
const ALERT_SAME_M = 8;
function alertAt(lon, lat) {
  return N ? N.alerts.find(a => H(a.lat, a.lon, lat, lon) < ALERT_SAME_M) : null;
}
export function hasAlert(lonlat) { return !!alertAt(lonlat[0], lonlat[1]); }
export function toggleAlert(lonlat, name, fallback = "") {
  if (!N) return false;
  const a = alertAt(lonlat[0], lonlat[1]);
  if (a) N.alerts = N.alerts.filter(x => x !== a);
  else N.alerts.push({ id: `${N.sid}:${N.alerts.length}:${lonlat[0].toFixed(5)},${lonlat[1].toFixed(5)}`,
    lon: lonlat[0], lat: lonlat[1], name: name || trv(fallback || "Markierter Ort"), done: false });
  drawAlerts();
  pushGuidance();
  return !a;
}
function alertRadius() { return ALERT_RADIUS[N.src.group] || 150; }
function alertSpoken(a, d) {
  return voiceEn() ? `Note: ${a.name} in ${voiceDist(d)}.` : `Hinweis: ${a.name} in ${voiceDist(d)}.`;
}
/* ohne Navigationsdienst (z. B. im Browser) prüft die App selbst */
function checkAlerts(pos) {
  if (!N.alerts.length) return;
  const r = alertRadius();
  for (const a of N.alerts) {
    if (a.done) continue;
    const d = H(pos.lat, pos.lon, a.lat, a.lon);
    if (d > r) continue;
    a.done = true;
    drawAlerts();
    if (N.guided) continue;                 // sagt der Navigationsdienst an
    beep();
    say(alertSpoken(a, d), false);
  }
}
const ALERT_SRC = "nav-alerts";
const ALERT_COLOR = "#e8590c";
const ALERT_ICON = "nav-alert:🔔";
/* Kreis mit dem echten Meldeabstand (Meter) als Fläche */
function circlePoly(lon, lat, r, n = 64) {
  const ring = [];
  const dLat = r / 110540, dLon = r / (111320 * Math.cos(lat * Math.PI / 180));
  for (let i = 0; i <= n; i++) {
    const a = i / n * Math.PI * 2;
    ring.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return ring;
}
function drawAlerts() {
  const map = ctx.map;
  const list = N ? N.alerts : [];
  const r = N ? alertRadius() : 150;
  const pts = { type: "FeatureCollection", features: list.map((a, i) => ({
    type: "Feature", properties: { i, done: a.done ? 1 : 0 }, geometry: { type: "Point", coordinates: [a.lon, a.lat] } })) };
  const areas = { type: "FeatureCollection", features: list.map((a, i) => ({
    type: "Feature", properties: { i, done: a.done ? 1 : 0 }, geometry: { type: "Polygon", coordinates: [circlePoly(a.lon, a.lat, r)] } })) };
  if (!map.getSource(ALERT_SRC)) {
    if (!list.length) return;
    // Glocke in Farbe (die Schrift der Karte kennt keine farbigen Zeichen)
    if (!map.hasImage(ALERT_ICON)) {
      map.addImage(ALERT_ICON, imageData(drawEmojiIcon("🔔", ALERT_COLOR, 44)), { pixelRatio: 2 });
      registerIconMaker("nav-alert:", id => drawEmojiIcon(id.slice(10), ALERT_COLOR, 44));
    }
    map.addSource(ALERT_SRC + "-area", { type: "geojson", data: areas });
    map.addSource(ALERT_SRC, { type: "geojson", data: pts });
    map.addLayer({ id: ALERT_SRC + "-fill", type: "fill", source: ALERT_SRC + "-area",
      paint: { "fill-color": ALERT_COLOR, "fill-opacity": ["case", ["==", ["get", "done"], 1], 0.04, 0.10] } });
    map.addLayer({ id: ALERT_SRC + "-ring", type: "line", source: ALERT_SRC + "-area",
      paint: { "line-color": ALERT_COLOR, "line-width": 1.5, "line-opacity": ["case", ["==", ["get", "done"], 1], 0.35, 0.8], "line-dasharray": [3, 2] } });
    map.addLayer({ id: ALERT_SRC + "-icon", type: "symbol", source: ALERT_SRC,
      layout: { "icon-image": ALERT_ICON, "icon-size": 1, "icon-allow-overlap": true, "icon-ignore-placement": true } });
    return;
  }
  map.getSource(ALERT_SRC).setData(pts);
  map.getSource(ALERT_SRC + "-area").setData(areas);
}
/* Antippen der Glocke auf der Karte (aus mapinfo.js): Hinweis ansehen und entfernen */
export function hitsAlert(point) {
  const map = ctx.map;
  if (!N || !N.alerts.length || !map.getLayer(ALERT_SRC + "-icon")) return false;
  const f = map.queryRenderedFeatures([[point.x - 16, point.y - 16], [point.x + 16, point.y + 16]], { layers: [ALERT_SRC + "-icon"] });
  const a = f.length ? N.alerts[f[0].properties.i] : null;
  if (!a) return false;
  openSheet({
    title: "Hinweis bei Annäherung",
    html: `<p><b>${escapeHtml(a.name)}</b></p>
      <p class="muted">${a.done ? "Schon gemeldet." : `Wird gemeldet, sobald der Standort weniger als ${alertRadius()} m entfernt ist (Kreis auf der Karte).`}</p>`,
    actions: [
      { label: "Schließen", onClick: closeSheet },
      { label: "🔕 Hinweis entfernen", danger: true, onClick: () => { closeSheet(); removeAlert(a); } },
    ],
  });
  return true;
}
function removeAlert(a) {
  if (!N) return;
  N.alerts = N.alerts.filter(x => x !== a);
  drawAlerts();
  pushGuidance();
  toast("Hinweis entfernt.");
}

/* ---------- Formatierung ---------- */
const nf1 = v => v.toFixed(1).replace(".", ",");
function fmtDist(m) {
  if (m == null || !isFinite(m)) return "?";
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  return `${m < 10000 ? nf1(m / 1000) : Math.round(m / 1000)} km`;
}
function fmtHM(sec) {
  if (sec == null || !isFinite(sec)) return "?";
  const m = Math.round(sec / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}
const fmtClock = d => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
/* Sprache der Ansagen: wie die Oberfläche (Deutsch oder Englisch) */
const I18N = () => window.AndromedaI18n;
const voiceEn = () => I18N() && I18N().lang() === "en";
const trv = s => (voiceEn() && I18N() ? I18N().tr(s, "en") : s);

function voiceDist(m) {
  if (voiceEn()) {
    if (m >= 1000) { const k = (Math.round(m / 100) / 10).toString(); return `${k} ${k === "1" ? "kilometre" : "kilometres"}`; }
    const r = m >= 200 ? 50 : 10;
    return `${Math.max(r, Math.round(m / r) * r)} metres`;
  }
  if (m >= 1000) return `${nf1(m / 1000).replace(",0", "")} Kilometern`;
  const r = m >= 200 ? 50 : 10;
  return `${Math.max(r, Math.round(m / r) * r)} Metern`;
}
/* Gesprochener Abbiegetext in der Sprache der Oberfläche */
function spokenTurn(t) {
  if (t.kind === "roundabout" && t.exit) return voiceEn() ? `take exit ${t.exit} at the roundabout` : `im Kreisverkehr die ${t.exit}. Ausfahrt nehmen`;
  return trv(E.turnText(t));
}

/* ---------- Karte ---------- */
function ensureLayers() {
  const map = ctx.map;
  if (map.getSource("nav-main")) return;
  ensureArrowImage(map);
  ensureArrowImage(map, "route-arrow-app", APP_ARROW);
  map.addSource("nav-main", { type: "geojson", data: EMPTY });
  map.addSource("nav-app", { type: "geojson", data: EMPTY });
  const line = (id, src, color, w, arrow = "route-arrow") => {
    map.addLayer({ id: id + "-casing", type: "line", source: src, layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": "#ffffff", "line-width": w + 4, "line-opacity": 0.9 } });
    map.addLayer({ id, type: "line", source: src, layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": color, "line-width": w } });
    map.addLayer({ id: id + "-arrows", type: "symbol", source: src,
      layout: { "symbol-placement": "line", "symbol-spacing": ["interpolate", ["linear"], ["zoom"], 10, 90, 16, 140],
        "icon-image": arrow, "icon-size": ["interpolate", ["linear"], ["zoom"], 10, 0.7, 15, 1],
        "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true } });
  };
  line("nav-main", "nav-main", MAIN_COLOR, 5);
  line("nav-app", "nav-app", APP_COLOR, 5, "route-arrow-app");
}
const NAV_LAYERS = ["nav-main-casing", "nav-main", "nav-main-arrows", "nav-app-casing", "nav-app", "nav-app-arrows"];

function lineFeature(track) {
  return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: track.latlngs.map(p => [p[1], p[0]]) } };
}
function drawLines() {
  ensureLayers();
  ctx.map.getSource("nav-main").setData(N ? lineFeature(N.main) : EMPTY);
  ctx.map.getSource("nav-app").setData(N && N.approach ? lineFeature(N.approach.track) : EMPTY);
  drawGoals();
}

/* Zielfahne am Ende der Route (bei einem Abstecher auch an dessen Ziel) */
function flagMarker(ll, cls) {
  const el = document.createElement("div");
  el.className = "nav-goal " + cls;
  el.innerHTML = `<svg viewBox="0 0 32 40"><defs><pattern id="chk${cls}" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#fff"/><rect width="4" height="4" fill="#111"/><rect x="4" y="4" width="4" height="4" fill="#111"/></pattern></defs>`
    + `<path d="M6 38 L6 4" stroke="#333" stroke-width="3" stroke-linecap="round"/><path d="M7 5 H29 V19 H7 Z" fill="url(#chk${cls})" stroke="#333" stroke-width="1.2"/></svg>`;
  return new maplibregl.Marker({ element: el, anchor: "bottom-left", offset: [-6, 0] }).setLngLat(ll).addTo(ctx.map);
}
function drawGoals() {
  const end = N && N.main.latlngs[N.main.latlngs.length - 1];
  if (end) {
    const ll = [end[1], end[0]];
    if (!goalMarker) goalMarker = flagMarker(ll, "main"); else goalMarker.setLngLat(ll);
  } else if (goalMarker) { goalMarker.remove(); goalMarker = null; }
  const A = N && N.approach;
  if (A && A.mode === "point" && !A.arrived) {
    const ll = [A.target.lon, A.target.lat];
    if (!detourMarker) detourMarker = flagMarker(ll, "detour"); else detourMarker.setLngLat(ll);
  } else if (detourMarker) { detourMarker.remove(); detourMarker = null; }
}

function setLayersVisible(on) {
  for (const id of NAV_LAYERS) if (ctx.map.getLayer(id)) ctx.map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  if (userMarker) userMarker.getElement().style.display = on ? "" : "none";
  for (const m of [goalMarker, detourMarker]) if (m) m.getElement().style.display = on ? "" : "none";
}

function placeUser(pos, heading) {
  if (!userMarker) {
    const el = document.createElement("div");
    el.className = "nav-me";
    el.innerHTML = `<svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="17" fill="#1a73e8" stroke="#fff" stroke-width="3"/><path d="M20 9 L28 29 L20 24.5 L12 29 Z" fill="#fff"/></svg>`;
    // ohne Rundung auf ganze Pixel: sonst springt der Zeiger beim Gleiten der Karte um ein Pixel hin und her
    userMarker = new maplibregl.Marker({ element: el, rotationAlignment: "map", subpixelPositioning: true }).setLngLat([pos.lon, pos.lat]).addTo(ctx.map);
    if (typeof userMarker.setSubpixelPositioning === "function") userMarker.setSubpixelPositioning(true);
  }
  userMarker.setLngLat([pos.lon, pos.lat]);
  if (heading != null && isFinite(heading)) { userMarker.setRotation(heading); userMarker.getElement().classList.remove("no-heading"); }
  else userMarker.getElement().classList.add("no-heading");
}

/* Blickrichtung: beim Fahren die Bewegungsrichtung (GPS), sonst der Kompass */
function heading() {
  const course = N.pos ? N.trail.bearing(N.pos) : null;
  if (N.speed != null && N.speed > 7 && course != null) return course;
  if (N.compass != null) return N.compass;
  return course != null ? course : (N.pos && N.pos.heading != null ? N.pos.heading : null);
}

/* Platz für Hinweis oben und Leiste unten; beim Drehen die eigene Position
 * weiter unten, damit man mehr vom Weg vor sich sieht */
function navPadding() {
  const h = ctx.map.getContainer ? ctx.map.getContainer().clientHeight : 700;
  const top = (document.querySelector(".nav-top")?.offsetHeight || 90) + 20;
  const bottom = (document.querySelector(".nav-bottom")?.offsetHeight || 120) + 20;
  return { top: top + (N.rotate ? Math.round(h * 0.22) : 0), bottom, left: 20, right: 20 };
}

function camera(duration) {
  if (!N || !N.pos || !N.follow || sm.gesture || ctx.activeTab() !== "nav") return;
  const map = ctx.map;
  const at = N.disp || N.pos;
  const o = { center: [at.lon, at.lat], padding: navPadding(), duration, easing: t => t };
  if (N.rotate) { const hd = N.disp && N.disp.hd != null ? N.disp.hd : heading(); if (hd != null) o.bearing = hd; }
  if (!N.zoomed) { N.zoomed = true; o.zoom = Math.max(map.getZoom(), FOLLOW_ZOOM[N.src.group] || 16); o.duration = 0; }
  map.easeTo(o);
}

/* Karte mitführen – sparsam: im Stand gar nicht, sonst eine kurze, gleichmäßige
 * Bewegung (eine lange Animation je GPS-Punkt hält die Grafik fast ständig beschäftigt) */
function follow() {
  if (!N || !N.pos) return;
  const at = N.disp || N.pos;
  const last = N.camAt;
  const hd = N.rotate ? heading() : null;
  if (last) {
    const moved = H(last.lat, last.lon, at.lat, at.lon);
    let turn = hd != null && last.hd != null ? Math.abs(hd - last.hd) % 360 : 0;
    if (turn > 180) turn = 360 - turn;
    if (moved < 2 && turn < 4) return;
  }
  N.camAt = { lat: at.lat, lon: at.lon, hd };
  camera(0);
}

/* ---------- Gleitende Darstellung ----------
 * Zwischen zwei GPS-Punkten gleiten Positionszeiger und Karte gleichmäßig
 * (Bildwiederholung, eine Fix-Dauer hinter dem letzten Punkt), statt bei jedem
 * Punkt zu springen und mit der Karte nachzuziehen. Richtung und Drehung der
 * Karte folgen geglättet.
 * Einrasten auf der Route nur beim Rad (nimmt das seitliche Zittern), und nicht
 * im Bereich von Abbiegungen. Zu Fuß zeigt der Zeiger immer die gemessene
 * Position: an Kreuzungen oder unscheinbaren Abzweigen muss erkennbar sein,
 * welchen Weg man tatsächlich nimmt.
 * Stromsparen: wie bisher sprunghaft, ohne laufende Bildwiederholung. */
const SNAP_M = 15;            // Rad: so nah an der Route Zeiger auf die Linie
const SNAP_TURN_M = 40;       // Rad: nicht so nah vor oder nach einer Abbiegung
const JUMP_M = 150;           // weiter: springen statt gleiten
const FRAME_MS = 33;          // höchstens etwa 30 Bilder pro Sekunde
const sm = { from: null, to: null, t0: 0, dur: 1000, lastFix: 0, hdTarget: null, raf: 0, lastFrame: 0, pad: null };

function angDiff(a, b) { let d = (a - b) % 360; if (d > 180) d -= 360; if (d < -180) d += 360; return d; }

/* Anzeigeposition: auf der Route eingerastet oder die gemessene */
function displayTarget() {
  const p = N.pos;
  const onTrack = (track, res) => res && !res.wrongWay && res.distance <= Math.max(SNAP_M, Math.min(p.acc || 0, 25));
  let track = null, res = null;
  if (!N.weak && N.src.group === "cycling") {
    if (N.approach && N.approach.track && onTrack(N.approach.track, N.ares)) { track = N.approach.track; res = N.ares; }
    else if (!N.approach && onTrack(N.main, N.res)) { track = N.main; res = N.res; }
  }
  if (track && (track.turns || []).some(t => Math.abs(t.cumDist - res.cumDist) < SNAP_TURN_M)) track = null;
  if (track) {
    const q = E.pointAtExact(track, res.cumDist);
    const moving = N.speed != null && N.speed > 3;
    const rb = moving ? E.bearingAtCum(track, res.cumDist) : null;
    if (q) return { lat: q[0], lon: q[1], hd: rb != null ? rb : heading(), snapped: true };
  }
  return { lat: p.lat, lon: p.lon, hd: heading() };
}

function showPosition() {
  if (!N || !N.pos) return;
  const tgt = displayTarget();
  const now = performance.now();
  if (N.saver || !N.disp || H(N.disp.lat, N.disp.lon, tgt.lat, tgt.lon) > JUMP_M) {
    stopSmooth();
    N.disp = { ...tgt, snapped: !!tgt.snapped };
    sm.hdTarget = tgt.hd;
    sm.lastFix = now;
    placeUser(N.disp, N.disp.hd);
    if (!N.zoomed) camera(0); else follow();
    return;
  }
  // von der gerade gezeigten Stelle zur neuen, in der Dauer des letzten Fix-Abstands
  sm.from = { lat: N.disp.lat, lon: N.disp.lon };
  sm.to = { lat: tgt.lat, lon: tgt.lon };
  sm.dur = Math.max(400, Math.min(2500, now - sm.lastFix || 1000));
  sm.t0 = now;
  sm.lastFix = now;
  sm.hdTarget = tgt.hd;
  sm.pad = navPadding();
  N.disp.snapped = !!tgt.snapped;
  kickSmooth();
}

function kickSmooth() {
  if (!sm.raf && N && !N.saver) sm.raf = requestAnimationFrame(frame);
}
function stopSmooth() {
  if (sm.raf) cancelAnimationFrame(sm.raf);
  sm.raf = 0;
}

function frame(t) {
  sm.raf = 0;
  if (!N || !N.disp) return;
  if (t - sm.lastFrame < FRAME_MS) { sm.raf = requestAnimationFrame(frame); return; }
  const dt = sm.lastFrame ? Math.min(200, t - sm.lastFrame) : FRAME_MS;
  sm.lastFrame = t;
  let busy = false;
  // Position: gleichmäßig von from nach to
  if (sm.from && sm.to) {
    const k = Math.min(1, (t - sm.t0) / sm.dur);
    N.disp.lat = sm.from.lat + (sm.to.lat - sm.from.lat) * k;
    N.disp.lon = sm.from.lon + (sm.to.lon - sm.from.lon) * k;
    if (k < 1) busy = true; else { sm.from = null; }
  }
  // Richtung des Zeigers: geglättet
  const a = 1 - Math.exp(-dt / 300);
  if (sm.hdTarget != null) {
    if (N.disp.hd == null) N.disp.hd = sm.hdTarget;
    else {
      const d = angDiff(sm.hdTarget, N.disp.hd);
      N.disp.hd = (N.disp.hd + d * a + 360) % 360;
      if (Math.abs(d) > 0.3) busy = true;
    }
  }
  placeUser(N.disp, N.disp.hd);
  // Karte mitführen: Mitte und (beim Drehen) Richtung, ohne eigene Animation
  // nicht während Zoomen oder Drehen mit den Fingern (jumpTo würde die Geste abbrechen)
  if (N.follow && N.zoomed && !sm.gesture && ctx.activeTab() === "nav") {
    const map = ctx.map;
    const want = N.rotate && N.disp.hd != null ? N.disp.hd : 0;
    const cur = map.getBearing();
    const db = angDiff(want, cur);
    const bearing = Math.abs(db) < 0.2 ? want : cur + db * a;
    if (Math.abs(db) >= 0.2) busy = true;
    map.jumpTo({ center: [N.disp.lon, N.disp.lat], bearing, padding: sm.pad || navPadding() });
  }
  if (busy) sm.raf = requestAnimationFrame(frame);
  else sm.lastFrame = 0;
}

function gpsInterval() { return N && N.saver ? 3000 : 1000; }

/* Kompass: Pfeil und (wenn eingeschaltet) Karte drehen */
let compLast = 0;
function onHeading(h) {
  if (!N) return;
  N.compass = h.heading;
  const now = Date.now();
  if (now - compLast < (N.saver ? 400 : 200)) return;
  compLast = now;
  if (!N.saver && N.disp) {
    // gleitend: nur die Zielrichtung setzen, gedreht wird im Bildtakt
    if (!(N.speed != null && N.speed > 3 && N.disp.snapped)) { sm.hdTarget = heading(); kickSmooth(); }
    return;
  }
  if (N.pos) placeUser(N.disp || N.pos, heading());
  if (!N.rotate || !N.follow || ctx.activeTab() !== "nav") return;
  let d = Math.abs(ctx.map.getBearing() - (heading() ?? 0)) % 360;
  if (d > 180) d = 360 - d;
  if (d > 4) camera(0);
}

function setRotate(on) {
  if (!N) return;
  N.rotate = on;
  setNavConfig(N.src.group, { rotate: on });
  $("navRotate").classList.toggle("on", on);
  if (!N.saver && N.disp) { sm.pad = navPadding(); kickSmooth(); return; }   // Drehung gleitet im Bildtakt
  if (!on) ctx.map.easeTo({ bearing: 0, duration: 400 });
  else camera(400);
}

/* ---------- Führung im Navigationsdienst (Android) ----------
 * Abbiegeansagen, Warnung abseits und die Anzeige in der Benachrichtigung
 * rechnet der Dienst selbst – so kommen sie auch bei gesperrtem Bildschirm
 * pünktlich. Die App schickt Linie, Abbiegungen und Einstellungen. */
const NATIVE_GUIDE = Capacitor.isNativePlatform();
const SIGN = { straight: "↑", left: { slight: "↖", normal: "←", sharp: "↙" }, right: { slight: "↗", normal: "→", sharp: "↘" } };
function turnSign(t) {
  if (!t) return "↑";
  if (t.kind === "roundabout") return "⟳";
  if (t.kind === "uturn" || t.severity === "uturn") return t.direction === "right" ? "↷" : "↶";
  const d = SIGN[t.direction];
  return d ? d[t.severity] || d.normal : "↑";
}
function turnSpoken(t) {
  return spokenTurn(t);
}
function pushGuidance() {
  if (!NATIVE_GUIDE || !N) return;
  const A0 = N.approach && !N.approach.arrived ? N.approach : null;
  const src = A0 ? { track: A0.track, turns: A0.track.turns, group: N.src.group } : { track: N.main, turns: N.main.turns, group: N.src.group };
  const track = src.track;
  if (!track || !track.latlngs || track.latlngs.length < 2) return;
  const cfg = navConfig(N.src.group);
  const geo = track.turnSource === "geometry";
  const turns = (src.turns || []).filter(t => !(geo && t.severity === "slight")).filter(t => turnSpoken(t));
  // Linie ausdünnen (alle ~15 m reicht), Abbiegestellen bleiben
  const lat = [], lon = [], cum = [];
  let last = -1e9;
  const keep = new Set(turns.map(t => t.index));
  track.latlngs.forEach((p, i) => {
    if (i === 0 || i === track.latlngs.length - 1 || keep.has(i) || track.cumDist[i] - last >= 15) {
      lat.push(+p[0].toFixed(6)); lon.push(+p[1].toFixed(6)); cum.push(Math.round(track.cumDist[i] * 10) / 10);
      last = track.cumDist[i];
    }
  });
  const [preMax, preMin] = VOICE_PRE[src.group] || VOICE_PRE.hiking;
  const A = A0;
  const waiting = !A0 && !N.reached;
  Nav.setGuidance({
    lat, lon, cum, total: track.total,
    waiting, reachText: waiting ? trv("Route erreicht. Navigation ab hier.") : "",
    announce: N.announce ? trv(N.announce) : "",
    waitText: waiting ? trv(src.group === "cycling" ? "Ohne Navigation zum Routenstart fahren" : "Ohne Navigation zum Routenstart gehen") : "",
    tCum: turns.map(t => Math.round(t.cumDist)), tText: turns.map(turnSpoken), tSign: turns.map(turnSign),
    voice: !!cfg.voice, offSound: !!cfg.offSound, preMax, preMin, now: VOICE_NOW[src.group] || 15,
    title: A ? (A.mode === "point" ? `${trv("Abstecher")} · ${A.target.name || trv("Ziel")}` : trv(A.mode === "start" ? "Zum Start der Route" : "Zurück zur Route"))
      : `Navigation · ${N.src.title || ""}`.replace(/ · $/, ""),
    finalText: A ? (A.mode === "point" ? trv(`Ziel erreicht: ${A.target.name || "Abstecher"}.`) : "") : trv("Ziel erreicht."),
    lang: voiceEn() ? "en" : "de",
    finalDone: !A && !!N.finished,
    // am Abstecherziel angekommen: keine Warnung „abseits der Route“, bis man zurück ist
    quiet: !!(N.approach && N.approach.arrived),
    joinCum: N.reached ? Math.round(N.joinCum || 0) : 0,
    aId: N.alerts.filter(a => !a.done).map(a => a.id),
    aLat: N.alerts.filter(a => !a.done).map(a => a.lat),
    aLon: N.alerts.filter(a => !a.done).map(a => a.lon),
    aName: N.alerts.filter(a => !a.done).map(a => a.name),
    aRad: alertRadius(),
  }).then(() => { if (N) { N.guided = true; N.announce = null; } }).catch(e => { console.warn("Führung", e); if (N) N.guided = false; });
}

/* ---------- Ansagen ---------- */
function say(text, flush = false) {
  if (!N || !navConfig(N.src.group).voice || !text) return;
  Nav.speak({ text: trv(text), flush, lang: voiceEn() ? "en" : "de" }).catch(() => {});
}
function beep() {
  if (!N || !navConfig(N.src.group).offSound) return;
  Nav.beep().catch(() => {});
}

function voiceForTurn(turn, d, group, fromGeometry, then = null) {
  if (N.guided) return;                 // sagt der Navigationsdienst an
  // aus der Geometrie erkannte leichte Knicke nicht ansagen (zu viele)
  if (fromGeometry && turn.severity === "slight") return;
  if (fromGeometry && then && then.severity === "slight") then = null;
  const key = turn;
  const st = N.voiced.get(key) || 0;
  const [preMax, preMin] = VOICE_PRE[group] || VOICE_PRE.hiking;
  const now = VOICE_NOW[group] || 15;
  const txt = spokenTurn(turn) + (then ? (voiceEn() ? `, then immediately ${spokenTurn(then)}` : `, danach gleich ${spokenTurn(then)}`) : "");
  if (d <= now && st < 2) {
    N.voiced.set(key, 2);
    // die gleich folgende Abbiegung ist mit angesagt
    if (then && then.cumDist - turn.cumDist <= now + 15) N.voiced.set(then, 2);
    say(voiceEn() ? `Now, ${txt}` : `Jetzt ${txt}`, true);
  } else if (d <= preMax && d > preMin && st < 1) {
    N.voiced.set(key, 1);
    if (then) N.voiced.set(then, Math.max(N.voiced.get(then) || 0, 1));
    say(voiceEn() ? `In ${voiceDist(d)}, ${txt}` : `In ${voiceDist(d)} ${txt}`);
  }
}

/* ---------- Position verarbeiten ---------- */
function onLocation(loc) {
  if (!N || loc == null || !isFinite(loc.lat) || !isFinite(loc.lon)) return;
  const acc = loc.acc != null ? loc.acc : 999;
  const pos = { lat: loc.lat, lon: loc.lon, t: loc.time || Date.now(), heading: loc.bearing, acc, alt: loc.alt };
  feedPosition({ lat: pos.lat, lon: pos.lon, acc });
  N.fixes++;
  if (acc > 60) {
    // zu ungenau zum Führen: Position trotzdem zeigen, aber keine Hinweise/Warnungen
    N.weak = acc;
    N.pos = pos;
    showPosition();
    render();
    return;
  }
  N.weak = false;
  const prev = N.pos;
  N.pos = pos;
  // Bewegungsrichtung nur aus genauen Positionen; nach einem Sprung neu anfangen
  if (acc <= 35) {
    const lt = N.trail.pts[N.trail.pts.length - 1];
    if (lt && H(lt.lat, lt.lon, pos.lat, pos.lon) > Math.max(80, (pos.t - lt.t) / 1000 * 40)) N.trail = new E.Trail();
    N.trail.push(pos);
  }
  // Geschwindigkeit: vom GPS, sonst aus dem Abstand; geglättet
  let kmh = null;
  if (loc.speed != null && isFinite(loc.speed) && loc.speed >= 0) kmh = loc.speed * 3.6;
  else if (prev) {
    const dt = (pos.t - prev.t) / 1000;
    if (dt >= 0.5 && dt <= 30) { const d = H(prev.lat, prev.lon, pos.lat, pos.lon); kmh = d < 1.5 ? 0 : d / dt * 3.6; }
  }
  if (kmh != null && kmh > 150) kmh = null;   // Sprung (GPS-Lücke), keine echte Geschwindigkeit
  if (kmh != null) { N.speed = N.speed == null ? kmh : 0.7 * N.speed + 0.3 * kmh; if (N.speed < 0.5) N.speed = 0; }
  if (prev && acc < 30) {
    const d = H(prev.lat, prev.lon, pos.lat, pos.lon);
    if (d >= 2 && d < 200) N.traveled += d;
  }
  const move = N.trail.bearing(pos);

  // Vor dem ersten Erreichen der Route: Start-Dialog bzw. Anreise ohne Navigation
  if (!N.reached && !N.approach) preStart(pos, acc, move, !!loc.cached);

  // Navigation entlang der Route. Während einer Anfahrt oder eines Abstechers
  // ist die Route nur Kulisse: keine Einordnung (sonst zählt ein Stück, das die
  // Anfahrt in Gegenrichtung über die Route führt, als zurückgelegt).
  const onTour = N.reached && !(N.approach && !N.approach.arrived);
  if (onTour) {
    N.res = E.project(N.main, pos.lat, pos.lon, N.proj, move, acc);
    if (N.res && N.res.distance < E.OFF_ROUTE_M) { N.lastOnRouteCum = N.res.cumDist; N.hold = null; }
  }
  // Abstand zur Route ohne Einordnung (für das Ende eines Wegs zur Route)
  const probe = () => E.project(N.main, pos.lat, pos.lon, E.newProj(), move, acc);

  // Weg zur Route / Abstecher
  const A = N.approach;
  if (A) {
    if (A.mode === "point") {
      if (!A.arrived && H(pos.lat, pos.lon, A.target.lat, A.target.lon) <= finishRadius(acc)) {
        A.arrived = true;
        if (!N.guided) say(`Ziel erreicht: ${A.target.name || "Abstecher"}.`, true);
        setTimeout(pushGuidance, 4000);    // danach wieder die Hauptroute
      }
      if (A.arrived && N.src.kind !== "point") {
        const pr = probe();
        if (pr && pr.distance < E.OFF_ROUTE_M) endApproach("back");
      }
    } else if (A.mode === "start") {
      const s = N.main.latlngs[0];
      if (H(pos.lat, pos.lon, s[0], s[1]) < 20 || (N.ares && A.track.total - N.ares.cumDist < 15)) endApproach("start");
    } else {
      // wirklich auf der Route (nicht schon 50 m davor); vor dem ersten Erreichen
      // nur am Ende des Wegs, sonst zählt jede Kreuzung mit der Route
      const pr = probe();
      const nearEnd = !N.ares || (N.ares.distance < E.OFF_ROUTE_M && A.track.total - N.ares.cumDist < 120);
      if (pr && pr.distance <= E.APPROACH_ON_ROUTE_M && (nearEnd || (N.reached && pr.distance <= 8))) endApproach("arrived");
    }
    if (N.approach) N.ares = E.project(N.approach.track, pos.lat, pos.lon, N.approach.proj, move, acc);
    if (N.approach && !shortcutToRoute(probe(), acc)) maybeRecalcApproach(acc);
  }

  // Zeiger und Karte (nach der Einordnung auf der Route, damit der Zeiger einrasten kann)
  showPosition();

  // Wegpunkte der Tour (nicht während Anreise, Anfahrt oder Abstecher)
  for (const w of (N.reached && !N.approach ? N.waypoints : [])) {
    if (w.done) continue;
    if (H(pos.lat, pos.lon, w.lat, w.lon) < 40) {
      w.done = true;
      showNotice(w);
      say(`Wegpunkt: ${w.name || "Wegpunkt"}.`);
    }
  }

  // markierte Orte (Hinweis bei Annäherung)
  checkAlerts(pos);

  // Ziel der Route
  // erst wirklich am Endpunkt, und erst nach einem Stück entlang der Route
  // (nicht, wenn Start und Ziel beisammen liegen und man gerade erst losgeht)
  if (N.reached && !N.approach && N.res && !N.finished && N.res.distance < E.OFF_ROUTE_M) {
    const end = N.main.latlngs[N.main.latlngs.length - 1];
    const join = N.joinCum || 0;
    const progressed = N.res.cumDist - join >= Math.min(100, (N.main.total - join) * 0.5);
    if (N.main.total - N.res.cumDist < 25 && progressed && N.traveled > 50 && H(pos.lat, pos.lon, end[0], end[1]) <= finishRadius(acc)) {
      N.finished = true;
      if (!N.guided) say("Ziel erreicht.", true);
      pushGuidance();                       // Dienst: Ziel erreicht, keine Warnungen mehr
    }
  }

  offRouteAudio();
  render();
  maybeReroute();
}

function pointOnTrack(track, res) {
  if (!track || !res) return null;
  const { latlngs, cumDist } = track;
  const i = res.index;
  if (i == null || i < 0 || i >= latlngs.length) return null;
  if (i === latlngs.length - 1) return latlngs[i];
  const len = cumDist[i + 1] - cumDist[i];
  const t = len > 0 ? Math.max(0, Math.min(1, (res.cumDist - cumDist[i]) / len)) : 0;
  const a = latlngs[i], b = latlngs[i + 1];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/* Warnung abseits der Route (Ton und Ansage, einstellbar) */
function offRouteAudio() {
  const src = activeSource();
  const res = src.res;
  if (!res) return;
  // nach dem Ziel (Route oder Abstecher) keine Warnungen mehr
  if ((N.finished && src.kind === "main") || (N.approach && N.approach.arrived)) return;
  const now = Date.now();
  const S = N.off;
  // Seit wann abseits – auch wenn der Navigationsdienst warnt (für „Neu berechnen“)
  const off = res.distance >= E.OFF_ROUTE_M && !(N.approach && N.approach.arrived);
  if (off && !S.since) S.since = now;
  if (N.guided) {                        // Warnung abseits: macht der Navigationsdienst
    if (!off && res.distance < 20) S.since = null;
    if (res.wrongWay) { if (!N.wrongSpoken) { N.wrongSpoken = true; say("Falsche Richtung. Bitte umdrehen.", true); } }
    else N.wrongSpoken = false;
    return;
  }
  if (off) {
    const grow = S.warnedDist != null && res.distance > S.warnedDist + 150;
    const again = S.warnedAt && now - S.warnedAt > 180000 && !holding();
    if (now - S.since > 6000 && (!S.warnedAt || grow || again)) {
      S.warnedAt = now; S.warnedDist = res.distance;
      beep();
      say(voiceEn() ? `Attention, ${voiceDist(res.distance)} off the route.` : `Achtung, ${voiceDist(res.distance).replace(/Metern$/, "Meter").replace(/Kilometern$/, "Kilometer")} abseits der Route.`);
    }
  } else if (res.distance < 20) {
    if (S.warnedAt) say("Wieder auf der Route.");
    S.since = null; S.warnedAt = null; S.warnedDist = null;
  }
  if (res.wrongWay) {
    if (!N.wrongSpoken) { N.wrongSpoken = true; say("Falsche Richtung. Bitte umdrehen.", true); }
  } else N.wrongSpoken = false;
}

/* Welche Navigation bestimmt gerade die Hinweise */
function activeSource() {
  const A = N.approach;
  if (A && !A.arrived && N.ares) return { kind: "approach", track: A.track, res: N.ares, proj: A.proj, turns: A.track.turns, group: N.src.group };
  return { kind: "main", track: N.main, res: N.res, proj: N.proj, turns: N.main.turns, group: N.src.group };
}

/* ---------- Anzeige ---------- */
function setBanner(icon, dist, act, variant) {
  $("navIcon").innerHTML = icon;
  $("navDist").textContent = dist || "";
  $("navDist").hidden = !dist;
  $("navAct").textContent = act || "";
  const b = $("navBanner");
  b.classList.remove("offroute", "wrongway", "approach", "done");
  if (variant) variant.split(" ").filter(Boolean).forEach(v => b.classList.add(v));
}

function render() {
  if (!N) return;
  const src = activeSource();
  const res = src.res;
  const apCls = src.kind === "approach" ? "approach" : "";
  let notif = "";
  if (!N.pos || N.weak) {
    setBanner(E.straightIcon(), "", N.weak ? `GPS ungenau (± ${Math.round(N.weak)} m), Warten auf besseren Empfang` : "Warten auf GPS …", apCls);
    notif = N.weak ? "GPS ungenau …" : "Warten auf GPS …";
  } else if (!N.reached && !N.approach) {
    setBanner(E.flagIcon(), N.preDist != null ? fmtDist(N.preDist) : "", "bis zur Route", "");
    notif = N.preDist != null ? `Route ${fmtDist(N.preDist)} entfernt` : "";
  } else if (N.approach && N.approach.arrived) {
    setBanner(E.flagIcon(), "Ziel erreicht", N.approach.target.name || "Abstecher", "approach done");
    notif = "Abstecher: Ziel erreicht";
  } else if (N.finished && src.kind === "main") {
    setBanner(E.flagIcon(), "Ziel erreicht", N.src.title || "", "done");
    notif = "Ziel erreicht";
  } else if (res && res.distance >= E.OFF_ROUTE_M) {
    N.turnState.shown = null;
    setBanner(E.offRouteIcon(), fmtDist(res.distance), "abseits der Route", "offroute " + apCls);
    notif = `${fmtDist(res.distance)} abseits der Route`;
  } else if (res && res.wrongWay) {
    setBanner(E.uturnIcon("right"), "Falsche Richtung", "umdrehen", "wrongway " + apCls);
    notif = "Falsche Richtung, bitte umdrehen";
  } else if (res) {
    const nt = E.nextTurn(src.turns, res.cumDist, src.group);
    if (nt.turn) {
      const d = E.stableDistance(N.turnState, nt.turn, nt.dist);
      const then = E.chainedTurn(src.turns, nt.turn, src.group);
      const txt = (nt.turn.kind === "roundabout" && nt.turn.exit ? `Kreisverkehr, ${nt.turn.exit}. Ausfahrt` : E.turnText(nt.turn))
        + (then ? `, danach gleich ${E.turnText(then)}` : "");
      setBanner(E.turnIcon(nt.turn), d > E.TURN_NOW_M ? `${Math.round(d)} m` : "Jetzt", txt, apCls);
      if (nt.dist > -E.TURN_HOLD_M) voiceForTurn(nt.turn, nt.dist, src.group, src.track.turnSource === "geometry", then);
      notif = `${d > E.TURN_NOW_M ? `In ${Math.round(d)} m ` : ""}${txt}`;
    } else if (nt.far) {
      N.turnState.shown = null;
      setBanner(E.straightIcon(), fmtDist(nt.far.dist), `geradeaus, dann ${E.turnText(nt.far.turn)}`, apCls);
      notif = `${fmtDist(nt.far.dist)} geradeaus`;
    } else {
      const left = src.track.total - res.cumDist;
      setBanner(E.flagIcon(), fmtDist(left), src.kind === "approach" ? approachLabel() : "bis zum Ziel", apCls);
      notif = `noch ${fmtDist(left)}`;
    }
  }
  renderOverlay();
  renderFields();
  renderPill();
  updateNotification(notif);
}

function approachLabel() {
  const A = N.approach;
  if (!A) return "";
  return A.mode === "point" ? `bis ${A.target.name || "zum Ziel"}` : A.mode === "start" ? "bis zum Start" : "bis zur Route";
}

function renderOverlay() {
  const el = $("navOverlay");
  const A = N.approach;
  let html = "";
  const arrival = !N.reached && N.asked && !N.busy;
  if (arrival) {
    // vor Erreichen der Route: nur der Weg zurück in den Anreise-Dialog
    html = `<button type="button" class="chip-btn" data-nav="arrival">Anreiseart ändern</button>`;
  } else if (A) {
    const left = N.ares ? Math.max(0, A.track.total - N.ares.cumDist) : A.track.total;
    const title = A.mode === "point" ? `📍 Abstecher: ${escapeHtml(A.target.name || "Punkt")}` : A.mode === "start" ? "↩ Zum Start der Route" : "↩ Zurück zur Route";
    html = `<div class="no-row"><span class="grow"><b>${title}</b><small>${A.arrived ? "angekommen" : `noch ${fmtDist(left)}`}</small></span>
      ${A.arrived && N.src.kind !== "point" ? `<button type="button" class="chip-btn" data-nav="back">Zurück zur Route</button>` : ""}
      <button type="button" class="no-x" data-nav="endApproach" aria-label="Beenden">✕</button></div>`;
  } else if (N.finished) {
    html = `<div class="no-row"><span class="grow"><b>Geschafft!</b><small>${fmtDist(N.traveled)} in ${fmtHM((Date.now() - N.startedAt) / 1000)}</small></span>
      <button type="button" class="chip-btn primary" data-nav="end">Beenden</button></div>`;
  } else if (N.reached && N.res && N.res.distance >= E.APPROACH_THRESHOLD_M && N.src.kind !== "point" && !navConfig(N.src.group).reroute) {
    html = `<div class="no-row"><span class="grow"><b>Abseits der Route</b><small>Weg zurück zur Route berechnen?</small></span>
      <button type="button" class="chip-btn primary" data-nav="toRoute">Zurück zur Route</button></div>`;
  }
  if (N.busy) html = `<div class="no-row"><span class="spinner"></span><span class="grow"><b>${escapeHtml(N.busy)}</b></span></div>`;
  el.hidden = !html;
  el.classList.toggle("bare", arrival && !N.busy);
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
}

/* Vor Erreichen der Route: Werte des Zustiegs (bzw. der Anfahrt) statt der Tour,
 * bei Anreise ohne Navigation die Werte der ganzen Tour, ausgegraut */
function preField(id) {
  const A = N.approach && !N.approach.arrived ? N.approach : null;
  const w = arrWords();
  if (A) {
    const t = A.track, cum = N.ares ? N.ares.cumDist : 0;
    const left = Math.max(0, t.total - cum);
    const secs = () => A.time && t.total > 0 ? A.time * (N.src.group === "running" ? 0.6 : 1) * standardFitness() * left / t.total
      : left / 1000 / (FALLBACK_KMH[N.src.group] || 4) * 3600;
    switch (id) {
      case "remaining": return { v: fmtDist(left), l: w.noun, cls: "ap" };
      case "timeLeft": return { v: fmtHM(secs()), l: w.time, cls: "ap" };
      case "eta": return { v: fmtClock(new Date(Date.now() + secs() * 1000)), l: A.mode === "start" ? "Ankunft Start" : "Ankunft Route", cls: "ap" };
      case "ascentLeft": { const a = N.ares ? E.ascentLeft(t, cum, N.ares.index) : t.cumAsc[t.cumAsc.length - 1]; return { v: a == null ? "?" : `${Math.round(a)} m`, l: w.asc, cls: "ap" }; }
      case "nextWp": return { v: "–", l: FIELDS.nextWp, cls: "dim" };
    }
    return null;
  }
  const m = N.main;
  switch (id) {
    case "remaining": return { v: fmtDist(m.total), l: "Tour gesamt", cls: "dim" };
    case "timeLeft": return { v: fmtHM(N.src.totalTime || m.total / 1000 / (FALLBACK_KMH[N.src.group] || 4) * 3600), l: "Zeit Tour", cls: "dim" };
    case "eta": return { v: "–", l: FIELDS.eta, cls: "dim" };
    case "ascentLeft": { const a = m.cumAsc[m.cumAsc.length - 1]; return { v: a == null ? "?" : `${Math.round(a)} m`, l: "Aufstieg Tour", cls: "dim" }; }
    case "nextWp": return { v: "–", l: FIELDS.nextWp, cls: "dim" };
  }
  return null;
}

/* Zu Fuß Zustieg, mit dem Rad Anfahrt */
function arrWords() {
  return N.src.group === "cycling"
    ? { noun: "Anfahrt", time: "Zeit Anfahrt", asc: "Aufstieg" }
    : { noun: "Zustieg", time: "Zeit Zustieg", asc: "Aufstieg" };
}

function fieldValue(id) {
  const res = N.res, m = N.main;
  const cum = res ? res.cumDist : 0;
  const remaining = res ? Math.max(0, m.total - cum) : m.total;
  const timeLeft = () => {
    if (N.src.totalTime && m.total > 0) return N.src.totalTime * remaining / m.total;
    return remaining / 1000 / (FALLBACK_KMH[N.src.group] || 4) * 3600;
  };
  switch (id) {
    case "remaining": return fmtDist(remaining);
    case "timeLeft": return fmtHM(timeLeft());
    case "eta": return fmtClock(new Date(Date.now() + timeLeft() * 1000));
    case "ascentLeft": { const a = res ? E.ascentLeft(m, cum, res.index) : m.cumAsc[m.cumAsc.length - 1]; return a == null ? "?" : `${Math.round(a)} m`; }
    case "speed": return N.speed == null ? "?" : `${N.speed < 10 ? nf1(N.speed) : Math.round(N.speed)} km/h`;
    case "avgSpeed": { const h = (Date.now() - N.startedAt) / 3600000; return h > 0.01 ? `${nf1(N.traveled / 1000 / h)} km/h` : "?"; }
    case "pace": { if (!N.speed || N.speed < 2) return "?"; const s = 3600 / N.speed; return `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")} /km`; }
    case "traveled": return fmtDist(N.traveled);
    case "elapsed": return fmtHM((Date.now() - N.startedAt) / 1000);
    case "altitude": {
      if (N.pos && N.pos.alt != null && isFinite(N.pos.alt)) return `${Math.round(N.pos.alt)} m`;
      const p = res && m.latlngs[res.index];
      return p && p[2] != null ? `${Math.round(p[2])} m` : "?";
    }
    case "clock": return fmtClock(new Date());
    case "nextWp": {
      const w = N.waypoints.find(x => !x.done && x.cum >= cum - 20);
      return w ? fmtDist(w.cum - cum) : "?";
    }
  }
  return "";
}

const ROUTE_FIELDS = new Set(["remaining", "timeLeft", "eta", "ascentLeft", "nextWp"]);
function renderFields() {
  const cfg = navConfig(N.src.group);
  const detour = !!(N.approach && N.approach.mode === "point" && N.src.kind !== "point");
  const ids = cfg.fields.filter(f => f && f !== "none");
  $("navFields").style.gridTemplateColumns = `repeat(${Math.max(1, ids.length)}, 1fr)`;
  $("navFields").innerHTML = ids.map(id => {
    const pre = !N.reached && N.asked ? preField(id) : null;
    if (pre) return `<div class="nf ${pre.cls}"><b>${escapeHtml(pre.v)}</b><span>${escapeHtml(pre.l)}</span></div>`;
    // Abstecher: Werte der Route gelten dafür nicht, ausgegraut
    const dim = detour && ROUTE_FIELDS.has(id) ? " dim" : "";
    let label = FIELDS[id] || "";
    if (id === "nextWp") { const w = N.waypoints.find(x => !x.done && x.cum >= (N.res ? N.res.cumDist : 0) - 20); if (w) label = w.name || label; }
    return `<div class="nf${dim}"><b>${escapeHtml(fieldValue(id))}</b><span>${escapeHtml(label)}</span></div>`;
  }).join("");
}

function renderPill() {
  const pill = $("navPill");
  const show = !!N && ctx.activeTab() !== "nav";
  pill.hidden = !show;
  if (show) {
    pill.innerHTML = `<span class="dot"></span>${escapeHtml(pillText())}<span class="go">›</span>`;
  }
}

function pillText() {
  const A = N.approach && !N.approach.arrived ? N.approach : null;
  if (!N.reached && A) return `${arrWords().noun} · noch ${fmtDist(Math.max(0, A.track.total - (N.ares ? N.ares.cumDist : 0)))}`;
  if (!N.reached) return N.preDist != null ? `Navigation · Route ${fmtDist(N.preDist)} entfernt` : "Navigation";
  const left = N.res ? Math.max(0, N.main.total - N.res.cumDist) : N.main.total;
  return `Navigation · noch ${fmtDist(left)}`;
}

let notifLast = { text: "", at: 0 };
function updateNotification(text) {
  if (!N || N.guided) return;            // Anzeige macht der Navigationsdienst
  const left = N.res ? Math.max(0, N.main.total - N.res.cumDist) : N.main.total;
  // vor Erreichen der Route steht die Entfernung schon im Text
  const full = !N.reached ? text : `${text}${text ? " · " : ""}noch ${fmtDist(left)}`;
  const now = Date.now();
  if (full === notifLast.text || (now - notifLast.at < 4000 && notifLast.text.split(" · ")[0] === full.split(" · ")[0])) return;
  notifLast = { text: full, at: now };
  updateGpsNotice("nav", N.src.title ? `Navigation · ${N.src.title}` : "Navigation", full);
}

let noticeTimer = null;
function showNotice(w) {
  const el = $("navNotice");
  el.innerHTML = `<button type="button" class="nn" data-wp="${w.i}"><span class="num">${w.i + 1}</span><span class="grow"><b>${escapeHtml(w.name || "Wegpunkt")}</b><small>${w.note ? escapeHtml(w.note.slice(0, 80)) : "Antippen für Details"}</small></span></button>`;
  el.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { el.hidden = true; }, 20000);
}

/* ---------- Weg zur Route / Abstecher ---------- */
/* ---------- Standort abseits befahrbarer Wege ----------
 * Liegt der Standort auf einem Grundstück oder an einem privaten Weg, setzt
 * BRouter den Anfang des Wegs an die nächste erlaubte Stelle. Ein Weg zur
 * Route ist dann oft ein großer Umweg oder gleich der bisherigen Route.
 * snapGap: Abstand vom Standort zum Anfang des berechneten Wegs
 * worthIt: lohnt ein Weg dieser Länge bei d Metern Luftlinie zur Route?
 * sameTrack: verläuft der neue Weg fast ganz auf dem bisherigen?
 * hold: Stelle, an der ein Neuberechnen nichts gebracht hat. Erst nach
 * HOLD_MOVE_M Bewegung wird wieder (still) gerechnet. */
const NEAR_PROBE_M = 200, HOLD_MOVE_M = 30;
const snapGap = (me, r) => (r && r.coords && r.coords.length ? H(me.lat, me.lon, r.coords[0][1], r.coords[0][0]) : Infinity);
const effLen = (me, r) => (r.distance || 0) + snapGap(me, r);
const worthIt = (len, d) => len <= Math.max(4 * d, d + 300);
function sameTrack(coords, track) {
  if (!coords || coords.length < 2 || !track) return false;
  const step = Math.max(1, Math.floor(coords.length / 60));
  let n = 0, on = 0;
  for (let i = 0; i < coords.length; i += step) {
    const r = E.project(track, coords[i][1], coords[i][0], E.newProj(), null);
    n++;
    if (r && r.distance < 15) on++;
  }
  return n > 0 && on / n >= 0.9;
}
function holding() {
  if (!N.hold || !N.pos) return false;
  if (H(N.pos.lat, N.pos.lon, N.hold.lat, N.hold.lon) < HOLD_MOVE_M) return true;
  N.hold = null;
  return false;
}
function setHold() { if (N && N.pos) N.hold = { lat: N.pos.lat, lon: N.pos.lon }; }

/* targets: ein oder mehrere mögliche Ziele; berechnet werden alle, genommen
 * wird der kürzeste Weg (so kommt man am schnellsten zurück auf die Route). */
/* auto: von selbst ausgelöst (Neu berechnen bei Abweichung). Lohnt der Weg
 * nicht (siehe worthIt) oder bringt er nichts Neues, bleibt alles still. */
async function calcApproach(targets, mode, again = false, auto = false) {
  const me = N.pos || lastPosition();
  if (!me) { toast("Noch keine Position."); return; }
  targets = Array.isArray(targets) ? targets : [targets];
  // neu berechnen nach Abweichung: Fehler nur einmal je Weg melden
  const fail = msg => { if (auto) { setHold(); return; } if (!again || !N.recalcWarned) toast(msg, "error"); if (again) N.recalcWarned = true; };
  const miss = missingTiles([[me.lon, me.lat], ...targets.map(t => [t.lon, t.lat])]);
  if (miss.length) { fail(`Dafür fehlt die Offline-Karte ${miss.join(", ")}.`); return; }
  N.busy = again ? "Weg wird neu berechnet …" : mode === "point" ? "Weg wird berechnet …" : "Weg zur Route wird berechnet …";
  N.offerOpen = false;
  render();
  try {
    const act = N.src.planAct;
    let best = null, err = null;
    for (const t of targets) {
      try {
        const r = await calcRoute([[me.lon, me.lat], [t.lon, t.lat]], act, N.src.planOptions || standardOptions(act), N.src.nogos);
        const len = effLen(me, r);
        if (!best || len < best.len) best = { r, t, len };
      } catch (e) { err = e; }
      if (!N) return;
    }
    if (!best) throw err || new Error("keine Route");
    // inzwischen anders gewählt oder angekommen: nichts ersetzen
    if (again && (!N.approach || N.approach.arrived || N.approach.mode !== mode)) return;
    // derselbe Weg wie bisher (Standort abseits befahrbarer Wege): behalten, nichts ansagen
    if (again && sameTrack(best.r.coords, N.approach.track)) { setHold(); return; }
    // von selbst: ein großer Umweg wird nur dann verworfen, wenn der Standort
    // selbst abseits befahrbarer Wege liegt (Anfang des Wegs weit weg). Sonst
    // lieber zurückführen als gar nichts tun.
    if (auto && N.res && !worthIt(best.len, N.res.distance) && snapGap(me, best.r) > 30) { setHold(); return; }
    N.hold = null;
    useApproach(best.r, best.t, mode, again);
  } catch (e) {
    fail("Weg nicht berechenbar: " + (e.message || e));
  } finally {
    if (N) { N.busy = null; render(); }
  }
}

/* ---------- Anreise zur Route ----------
 * Beim Start: liegt die erste Position bis 50 m neben der Route, geht es dort
 * los. Sonst fragt ein Dialog: zum Start navigieren, zum nähesten Punkt
 * navigieren oder ohne Navigation zum Routenstart gehen bzw. fahren (Navigation
 * ab Erreichen der Route). Ohne Navigation: keine Warnungen, die Navigation beginnt, wenn man zweimal
 * hintereinander nah an der Route ist und nicht mit dem Auto unterwegs. */
const START_NEAR_M = 50;
const REACH_M = 30, REACH_KMH = 25;
/* Anfang und Ende der Route: Der Einstieg ist nur am Anfang oder in der Mitte
 * selbstverständlich. Liegt nur das Ende in der Nähe (Ziel näher als der Start,
 * oder man geht beim Zustieg kurz übers Ende), wird dort nicht eingestiegen. */
const startSectionM = () => Math.min(300, N.main.total * 0.3);
const endGuardM = () => Math.min(500, N.main.total * 0.25);
const joinable = cum => cum <= startSectionM() || N.main.total - cum > endGuardM();
/* Ziel erreicht: wirklich am Endpunkt (nicht schon 30 m davor) */
const finishRadius = acc => Math.max(12, Math.min(acc || 15, N.src.group === "cycling" ? 25 : 20));
/* Nächster Punkt im Anfangsstück der Route → { d, cum } */
function nearStart(pos) {
  const { latlngs, cumDist } = N.main;
  const lim = startSectionM();
  let best = { d: Infinity, cum: 0 };
  for (let i = 0; i < latlngs.length && cumDist[i] <= lim; i++) {
    const d = H(pos.lat, pos.lon, latlngs[i][0], latlngs[i][1]);
    if (d < best.d) best = { d, cum: cumDist[i] };
  }
  return best;
}
const PRESELECT_START_M = { hiking: 3000, running: 3000, cycling: 10000 };
const NO_APPROACH_M = 30000;

function preStart(pos, acc, move, cached) {
  const pr = E.project(N.main, pos.lat, pos.lon, E.newProj(), move, acc);
  const d = pr ? pr.distance : Infinity;
  N.preDist = isFinite(d) ? d : null;
  const ns = nearStart(pos);
  if (!N.asked) {
    if (cached || acc > 50) return;            // Entscheidung erst mit frischer, genauer Position
    N.asked = true;
    if (N.src.kind === "point") { joinRoute(pr.cumDist, pr.cumDist < 30); pushGuidance(); return; }
    // am Anfang der Route: dort los (auch bei Rundtouren, wo das Ende gleich daneben liegt)
    if (ns.d <= START_NEAR_M) { joinRoute(ns.cum, ns.cum < 30); pushGuidance(); return; }
    // in der Mitte direkt an der Route: dort los. Liegt nur das Ende nah, fragt der Start-Dialog.
    if (d <= START_NEAR_M && joinable(pr.cumDist)) { joinRoute(pr.cumDist, false); pushGuidance(); return; }
    N.waiting = true;
    pushGuidance();
    if (ns.d <= NEAR_PROBE_M) probeNear(pos, ns.d, ns); else startSheet();
    return;
  }
  if (!N.waiting) return;
  const slow = N.speed == null || N.speed < REACH_KMH;
  // Anfang der Route vor allem anderen; das Ende zählt nicht (kurz übers Ziel gegangen)
  const at = ns.d <= REACH_M ? ns.cum : d <= REACH_M && joinable(pr.cumDist) ? pr.cumDist : null;
  N.nearCount = at != null && acc <= 30 && slow ? N.nearCount + 1 : 0;
  if (N.nearCount < 2) return;
  joinRoute(at, at < 150);
  const atStart = N.res && N.res.cumDist < 150;
  const text = atStart ? "Start erreicht. Navigation entlang der Route." : "Route erreicht. Navigation ab hier.";
  toast(atStart ? "Start erreicht" : "Route erreicht, Navigation ab hier");
  drawLines();
  // mit Navigationsdienst sagt der an (außer er hat es gerade selbst erkannt)
  if (N.guided) N.announce = text; else say(text, true);
  pushGuidance();
}

/* Route nahe, aber nicht ganz da: zuerst still einen Weg zur Route suchen.
 * Gibt es keinen, der sich lohnt (etwa weil der Standort an einem privaten
 * Weg liegt), beginnt die Navigation gleich hier, ohne Anreise-Dialog. */
async function probeNear(pos, d, pr) {
  const token = N;
  N.busy = "Weg zur Route wird geprüft …";
  render();
  const act = N.src.planAct, o = N.src.planOptions || standardOptions(act);
  const st = N.main.latlngs[0];
  // pr: nächster Punkt im Anfangsstück (nearStart); Ziele nur dort, wo man einsteigen würde
  const targets = [{ lat: st[0], lon: st[1] }, ...rejoinCandidates(0).filter(t => joinable(t.cum))];
  let best = Infinity;
  for (const t of targets) {
    if (missingTiles([[pos.lon, pos.lat], [t.lon, t.lat]]).length) continue;
    try {
      const r = await calcRoute([[pos.lon, pos.lat], [t.lon, t.lat]], act, o, N.src.nogos);
      best = Math.min(best, effLen(pos, r));
    } catch {}
    if (N !== token) return;
  }
  N.busy = null;
  if (N.reached || N.approach) { render(); return; }
  if (!worthIt(best, d)) {
    N.waiting = false;
    joinRoute(pr.cum, pr.cum < 30);
    setHold();
    // bekannt, dass die Route hier daneben liegt: keine Warnung „abseits der Route“ dafür
    N.off = { since: null, warnedAt: Date.now(), warnedDist: d };
    drawLines();
    pushGuidance();
    render();
    return;
  }
  render();
  startSheet();
}

function naviApp() {
  if (!N) return;
  const s = N.main.latlngs[0];
  if (!N.reached) selfTravel();
  render();
  openDirections(s[1], s[0], N.src.title || "", "der Route");
}

/* Länge der Anfahrt, die auf der Route selbst verläuft (m) */
function overlapM(coords) {
  let m = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i];
    const seg = H(a[1], a[0], b[1], b[0]);
    const mid = [(a[1] + b[1]) / 2, (a[0] + b[0]) / 2];
    const r = E.project(N.main, mid[0], mid[1], E.newProj(), null);
    if (r && r.distance < 15) m += seg;
  }
  return m;
}

/* Start-Dialog. Die Anfahrten werden im Hintergrund berechnet; die gewählte
 * erscheint gestrichelt auf der Karte. */
async function startSheet(reopen = false) {
  const me = N.pos;
  const st = N.main.latlngs[0];
  const air = H(me.lat, me.lon, st[0], st[1]);
  const far = air > NO_APPROACH_M;
  const token = N;
  const bike = N.src.group === "cycling";
  // erneut geöffnet: die aktuelle Wahl ist vorausgewählt und bleibt, wie sie ist
  const curA = N.approach && !N.approach.arrived ? N.approach : null;
  const current = reopen ? (curA ? (curA.mode === "start" ? "start" : "near") : "self") : null;
  const pre = current || (!far && air <= (PRESELECT_START_M[N.src.group] || 3000) ? "start" : "self");
  const curInfo = () => `${fmtDist(Math.max(0, curA.track.total - (N.ares ? N.ares.cumDist : 0)))} ${bike ? "Anfahrt" : "Zustieg"}`;
  const opt = { start: far && current !== "start" ? null : { info: current === "start" ? curInfo() : "wird berechnet …" }, near: null, choice: pre };
  const row = (c, title, info, hidden = false) => `<label class="arr-opt" data-c="${c}"${hidden ? " hidden" : ""}>
      <input type="radio" name="arr" value="${c}"${opt.choice === c ? " checked" : ""}>
      <span class="grow"><b>${title}</b><small>${escapeHtml(info)}</small></span></label>`;
  const view = saveView();
  openSheet({
    title: `Start ${fmtDist(air)} entfernt`,
    html: `<div class="arr-list">
        ${far && current !== "start" ? "" : row("start", "Zum Start navigieren", opt.start ? opt.start.info : "")}
        ${far && current !== "near" ? "" : row("near", "Zum nähesten Punkt navigieren", current === "near" ? curInfo() : "", current !== "near")}
        ${row("self", bike ? "Ohne Navigation zum Routenstart fahren" : "Ohne Navigation zum Routenstart gehen", "Navigation ab Erreichen der Route")}
      </div>
      <button type="button" class="link-btn" id="arrNavi">Anreise mit Navi-App</button>`,
    actions: [
      { label: "Abbrechen", onClick: () => { closeSheet(); if (!reopen) stopNav(); } },
      { label: "Starten", primary: true, onClick: () => go() },
    ],
    onClose: () => { if (N === token) { restoreView(view); drawLines(); render(); } },
  });
  const body = $("sheetBody");
  const setInfo = (c, text, disabled) => {
    const el = body.querySelector(`.arr-opt[data-c="${c}"]`);
    if (!el) return;
    el.hidden = false;
    el.querySelector("small").textContent = text;
    el.classList.toggle("off", !!disabled);
    el.querySelector("input").disabled = !!disabled;
    if (disabled && opt.choice === c) { opt.choice = "self"; body.querySelector('input[value="self"]').checked = true; preview(null); }
  };
  // gewählte Anreise auf der Karte zeigen, im sichtbaren Bereich über dem Dialog
  const preview = c => {
    const src = ctx.map.getSource("nav-app");
    let coords = null;
    if (c && c === current && curA) coords = curA.track.latlngs.map(p => [p[1], p[0]]);
    else if (c && opt[c] && opt[c].r) coords = opt[c].r.coords.map(p => [p[0], p[1]]);
    if (src) src.setData(coords ? { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } } : EMPTY);
    fitPreview([[me.lon, me.lat], [st[1], st[0]], ...(coords || [])]);
  };
  preview(opt.choice);
  body.querySelectorAll('input[name="arr"]').forEach(i => i.addEventListener("change", () => { opt.choice = i.value; preview(i.value); }));
  $("arrNavi").addEventListener("click", () => { closeSheet(); naviApp(); });
  const go = () => {
    const c = opt.choice;
    closeSheet();
    if (N !== token || c === current) return;
    if (c === "start" && opt.start && opt.start.r) useApproach(opt.start.r, { lat: st[0], lon: st[1], name: "Start", cum: 0 }, "start");
    else if (c === "start") backToRoute(true);
    else if (c === "near" && opt.near && opt.near.r) useApproach(opt.near.r, opt.near.t, "route");
    else selfTravel();
    render();
  };
  if (far) return;

  // Wege berechnen (die aktuelle Wahl nicht, die bleibt)
  const act = N.src.planAct, o = N.src.planOptions || standardOptions(act);
  const route = async t => {
    if (missingTiles([[me.lon, me.lat], [t.lon, t.lat]]).length) return { miss: true };
    try { const r = await calcRoute([[me.lon, me.lat], [t.lon, t.lat]], act, o, N.src.nogos); return { r, len: r.distance || 0 }; }
    catch { return { fail: true }; }
  };
  const describe = (x, skipped) => {
    if (x.miss) return [bike ? "Offline-Karte für die Anfahrt fehlt" : "Offline-Karte für den Zustieg fehlt", true];
    if (x.fail) return [bike ? "Anfahrt nicht berechenbar" : "Zustieg nicht berechenbar", true];
    const ov = overlapM(x.r.coords);
    let t = `${fmtDist(x.len)} ${bike ? "Anfahrt" : "Zustieg"}`;
    if (skipped) t += `, überspringt ${fmtDist(skipped)}`;
    if (ov >= 200) t += `, davon ${fmtDist(ov)} auf der Route`;
    return [t, false];
  };
  let s0 = null;
  if (current !== "start") {
    s0 = await route({ lat: st[0], lon: st[1] });
    if (N !== token) return;
    opt.start = { ...s0, info: "" };
    const [ts, ds] = describe(s0);
    setInfo("start", ts, ds);
    if (opt.choice === "start" && !ds) preview("start");
  }
  if (current === "near") return;
  // nähester Punkt: nur wenn er deutlich näher ist als der Start
  // nicht das Ende der Route (Ziel näher als der Start): dort einsteigen hieße, fast alles zu überspringen
  const cands = rejoinCandidates(0).filter(t => t.cum > 200 && joinable(t.cum));
  let best = null;
  for (const t of cands) {
    const x = await route(t);
    if (N !== token) return;
    if (x.r && (!best || x.len < best.len)) best = { ...x, t };
  }
  const startLen = s0 ? (s0.r ? s0.len : null) : curA ? curA.track.total : null;
  if (best && (startLen == null || best.len <= startLen * 0.7 || startLen - best.len >= 500)) {
    opt.near = best;
    const [tn] = describe(best, best.t.cum);
    setInfo("near", tn, false);
  }
}

/* Ohne Navigation zum Routenstart: kein Weg, Navigation ab Erreichen der Route */
function selfTravel() {
  if (N.approach && !N.reached) { N.approach = null; N.ares = null; }
  N.waiting = true;
  N.nearCount = 0;
  drawLines();
  pushGuidance();
}

/* Kartenausschnitt während des Dialogs: Mitführen ruht, danach wie vorher */
function saveView() {
  const v = { follow: N.follow, zoom: ctx.map.getZoom() };
  N.follow = false;
  return v;
}
function restoreView(v) {
  N.follow = v.follow;
  if (!N.follow || !N.pos || ctx.activeTab() !== "nav") return;
  const at = N.disp || N.pos;
  ctx.map.jumpTo({ center: [at.lon, at.lat], zoom: v.zoom, padding: navPadding() });
  sm.pad = navPadding();
  kickSmooth();
}
function fitPreview(lonlats) {
  if (!ctx.map.fitBounds || !lonlats.length) return;
  let w = 180, s = 90, e = -180, n = -90;
  for (const [x, y] of lonlats) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  const top = (document.querySelector(".nav-top")?.offsetHeight || 90) + 20;
  const sheet = $("sheet");
  const bottom = (sheet ? sheet.offsetHeight : 300) + 30;
  const h = ctx.map.getContainer ? ctx.map.getContainer().clientHeight : 700;
  if (h - top - bottom < 120) return;
  try { ctx.map.fitBounds([[w, s], [e, n]], { padding: { top, bottom, left: 40, right: 40 }, maxZoom: 16, bearing: 0, duration: 400 }); } catch {}
}

/* Berechneten Weg als Anfahrt bzw. Abstecher übernehmen */
function useApproach(r, target, mode, again = false) {
  const track = E.buildNavTrack(r.coords, r.hints);
  if (mode === "route") addJoinTurn(track);
  const leaveCum = N.approach ? N.approach.leaveCum : (N.lastOnRouteCum != null ? N.lastOnRouteCum : N.proj.lastCum);
  N.approach = { mode, target, track, proj: E.newProj(), arrived: false, time: r.time, leaveCum };
  N.ares = N.pos ? E.project(track, N.pos.lat, N.pos.lon, N.approach.proj, N.trail.bearing(N.pos)) : null;
  N.off = { since: null, warnedAt: null, warnedDist: null };
  N.waiting = false;
  drawLines();
  pushGuidance();
  if (again) { say("Weg neu berechnet.", true); return; }
  N.recalcWarned = false;
  const km = voiceDist(track.total).replace(/n$/, "");
  say(mode === "point" ? `Navigation zu ${target.name || "dem Ziel"}, ${km}.` : mode === "start" ? `Weg zum Start, ${km}.` : `Weg zur Route, ${km}.`, true);
}

/* ---------- Abweichung vom Zustieg, von der Anfahrt oder vom Abstecher ----------
 * Diese Wege hat die App selbst berechnet, also wird bei Abweichung immer neu
 * berechnet (unabhängig von der Einstellung „Neu berechnen“ für die Route):
 * ab 40 m daneben, nach 8 s, höchstens alle 30 s, nur bei genauer Position und
 * nicht im Fahrzeug. Ziel bleibt dasselbe; der Weg zurück zur Route nach dem
 * Verlassen sucht wie beim ersten Mal den kürzesten Weg ab der Verlassensstelle.
 * Wer abseits des Wegs auf die Route kommt, ist dort richtig (außer beim
 * gewählten Weg zum Start): Navigation ab dort, ein Abstecher gilt als beendet. */
const APP_RECALC_M = 40, APP_RECALC_AFTER_MS = 8000, APP_RECALC_GAP_MS = 30000;
const VEHICLE_KMH = { hiking: 25, running: 25, cycling: 45 };

function maybeRecalcApproach(acc) {
  const A = N.approach;
  if (!A || A.arrived || N.busy || !N.ares || !N.pos) return;
  const now = Date.now();
  if (N.ares.distance < APP_RECALC_M) { A.offSince = null; return; }
  if (acc > 30 || (N.speed != null && N.speed > (VEHICLE_KMH[N.src.group] || 25))) return;
  if (!A.offSince) A.offSince = now;
  if (now - A.offSince < APP_RECALC_AFTER_MS) return;
  if (N.appRecalcAt && now - N.appRecalcAt < APP_RECALC_GAP_MS) return;
  if (holding()) return;
  N.appRecalcAt = now;
  const targets = A.mode === "route" && N.reached ? rejoinCandidates(A.leaveCum != null ? A.leaveCum : 0) : [A.target];
  calcApproach(targets, A.mode, true);
}

function shortcutToRoute(pr, acc) {
  const A = N.approach;
  const ok = A && !A.arrived && !(A.mode === "start" && !N.reached) && N.ares && N.ares.distance >= E.OFF_ROUTE_M
    && pr && pr.distance <= (N.reached ? 20 : REACH_M) && acc <= 30 && (N.speed == null || N.speed < REACH_KMH);
  N.shortCount = ok ? (N.shortCount || 0) + 1 : 0;
  if (N.shortCount < 2) return false;
  N.shortCount = 0;
  const first = !N.reached, mode = A.mode;
  N.approach = null; N.ares = null;
  N.off = { since: null, warnedAt: null, warnedDist: null };
  joinRoute(pr.cumDist, first && pr.cumDist < 150);
  drawLines();
  pushGuidance();
  say(first ? "Route erreicht. Navigation ab hier." : mode === "point" ? "Abstecher beendet. Weiter entlang der Route." : "Zurück auf der Route.", true);
  return true;
}

/* Am Ende des Wegs zur Route: in welche Richtung auf die Route einbiegen?
 * (Richtung der Route an der Stelle gegen die letzte Richtung des Wegs) */
function addJoinTurn(track) {
  const L = track.latlngs, n = L.length;
  if (n < 2) return;
  const end = L[n - 1];
  const probe = E.newProj();
  const r = E.project(N.main, end[0], end[1], probe, null);
  if (!r) return;
  const M = N.main.latlngs;
  // ein Stück vorwärts auf der Route (dort, wo es weitergeht)
  let j = r.index + 1;
  while (j < M.length - 1 && N.main.cumDist[j] - r.cumDist < 25) j++;
  const k = r.index;
  if (j >= M.length) return;
  let i0 = n - 1;
  while (i0 > 0 && track.cumDist[n - 1] - track.cumDist[i0] < 25) i0--;
  const bear = (a, b) => { const y = Math.sin((b[1] - a[1]) * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180);
    const x = Math.cos(a[0] * Math.PI / 180) * Math.sin(b[0] * Math.PI / 180) - Math.sin(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.cos((b[1] - a[1]) * Math.PI / 180);
    return Math.atan2(y, x) * 180 / Math.PI; };
  const inB = bear(L[i0], end), outB = bear(M[k], M[j]);
  let delta = ((outB - inB + 540) % 360) - 180;          // + rechts, − links
  const ad = Math.abs(delta);
  const direction = delta > 0 ? "right" : "left";
  const severity = ad < 25 ? "straight" : ad < 60 ? "slight" : ad < 135 ? "normal" : ad < 165 ? "sharp" : "uturn";
  const side = direction === "right" ? "rechts" : "links";
  const text = severity === "straight" ? "geradeaus weiter auf der Route"
    : severity === "uturn" ? "umdrehen und der Route folgen"
    : `${severity === "slight" ? "leicht " : severity === "sharp" ? "scharf " : ""}${side} auf die Route einbiegen`;
  track.turns = (track.turns || []).filter(t => track.total - t.cumDist > 15);
  track.turns.push({ index: n - 1, cumDist: track.total, deltaDeg: delta, kind: severity === "uturn" ? "uturn" : "turn",
    direction: severity === "straight" ? null : direction, severity: severity === "straight" ? "slight" : severity, join: true, text });
}

/* Mögliche Punkte zum Zurückkehren: die nächstgelegenen Stellen der Route
 * ab fromCum (nicht zurück), mindestens 200 m entlang der Route auseinander.
 * Mehrere, weil der Luftlinien-nächste nicht immer der kürzeste Weg ist. */
function rejoinCandidates(fromCum, max = 3) {
  const { latlngs, cumDist } = N.main;
  const me = N.pos;
  const pts = [];
  for (let i = 0; i < latlngs.length; i += 2) {
    if (fromCum != null && cumDist[i] < fromCum - 50) continue;
    pts.push({ i, d: H(me.lat, me.lon, latlngs[i][0], latlngs[i][1]) });
  }
  pts.sort((a, b) => a.d - b.d);
  const out = [];
  for (const p of pts) {
    if (out.length >= max) break;
    if (p.d > pts[0].d * 2.5 + 200) break;          // viel weiter weg: lohnt nicht
    if (out.some(o => Math.abs(cumDist[o.i] - cumDist[p.i]) < 200)) continue;
    out.push(p);
  }
  if (!out.length) out.push({ i: 0 });
  return out.map(o => ({ lat: latlngs[o.i][0], lon: latlngs[o.i][1], name: "Route", cum: cumDist[o.i] }));
}

export function backToRoute(toStart = false) {
  if (!N || !N.pos) { toast("Noch keine Position."); return; }
  if (toStart) {
    const p = N.main.latlngs[0];
    calcApproach({ lat: p[0], lon: p[1], name: "Start" }, "start");
    return;
  }
  // nach einem Abstecher ab der Stelle, an der man die Route verlassen hat
  const base = N.approach && N.approach.leaveCum != null ? N.approach.leaveCum : (N.lastOnRouteCum != null ? N.lastOnRouteCum : N.proj.lastCum);
  calcApproach(rejoinCandidates(base), "route");
}

/* ---------- Neu berechnen bei Abweichung (Einstellung, Standard aus) ----------
 * Tour: automatisch „Zurück zur Route“ (die Tour selbst bleibt).
 * Planung/Ziel: neue Route von hier über die noch offenen Zwischenpunkte
 * zum Ziel. */
const REROUTE_M = 40, REROUTE_AFTER_MS = 8000, REROUTE_GAP_MS = 30000;
function maybeReroute() {
  if (!N || !N.reached || N.busy || N.approach || !N.res || !N.pos || N.finished) return;
  if (!navConfig(N.src.group).reroute) return;
  const now = Date.now();
  if (N.res.distance < REROUTE_M || !N.off.since || now - N.off.since < REROUTE_AFTER_MS) return;
  if (N.lastReroute && now - N.lastReroute < REROUTE_GAP_MS) return;
  if (holding()) return;
  N.lastReroute = now;
  // Tour und GPX-Track: die Linie bleibt, nur der Weg zurück wird berechnet
  if (N.src.kind === "tour" || N.src.kind === "gpx") {
    const base = N.lastOnRouteCum != null ? N.lastOnRouteCum : N.proj.lastCum;
    calcApproach(rejoinCandidates(base), "route", false, true);
    return;
  }
  reroute();
}

async function reroute() {
  const me = N.pos;
  const base = N.lastOnRouteCum != null ? N.lastOnRouteCum : 0;
  const end = N.main.latlngs[N.main.latlngs.length - 1];
  const vias = (N.vias || []).filter(v => v.cum > base + 20).map(v => [v.lon, v.lat]);
  const lonlats = [[me.lon, me.lat], ...vias, [end[1], end[0]]];
  const miss = missingTiles(lonlats);
  if (miss.length) { toast(`Neu berechnen: Offline-Karte ${miss.join(", ")} fehlt.`, "error"); return; }
  N.busy = "Route wird neu berechnet …";
  render();
  let back = false;
  try {
    const act = N.src.planAct;
    const r = await calcRoute(lonlats, act, N.src.planOptions || standardOptions(act), N.src.nogos);
    if (!N) return;
    // gleiche Route wie bisher, oder ein großer Umweg (etwa weil ein Zwischenpunkt
    // sonst übersprungen würde): stattdessen zurück zur Route führen, notfalls mit Umdrehen
    const d = N.res ? N.res.distance : 0;
    if (sameTrack(r.coords, N.main) || effLen(me, r) > N.main.total - base + Math.max(3 * d, 300)) { back = true; return; }
    N.hold = null;
    setMainTrack(E.buildNavTrack(r.coords, r.hints), vias.map(v => ({ lon: v[0], lat: v[1] })));
    N.src.totalTime = r.time * (N.src.group === "running" ? 0.6 : 1) * standardFitness();
    say("Route neu berechnet.", true);
  } catch (e) {
    back = true;
  } finally {
    if (N) { N.busy = null; render(); }
    if (back) fallbackBack(base);
  }
}

/* Neu berechnen bringt nichts: Weg zurück zur Route (wie „Zurück zur Route“).
 * Der Weg führt notfalls zurück, die Anzeige sagt dann „umdrehen“. */
function fallbackBack(base) {
  if (!N || !N.pos) return;
  calcApproach(rejoinCandidates(base), "route", false, true);
}

/* Hauptroute ersetzen (Wegpunkte und Zwischenpunkte neu einordnen) */
function setMainTrack(track, vias) {
  N.main = track;
  N.proj = E.newProj();
  N.res = null;
  N.voiced = new Map();
  N.turnState = {};
  N.off = { since: null, warnedAt: null, warnedDist: null };
  N.lastOnRouteCum = null;
  const probe = E.newProj();
  const cumOf = (lat, lon) => { const r = E.project(track, lat, lon, probe, null); probe.lastCum = null; return r ? r.cumDist : 0; };
  N.waypoints = N.waypoints.map(w => ({ ...w, cum: cumOf(w.lat, w.lon) }));
  N.vias = (vias || []).map(v => ({ ...v, cum: cumOf(v.lat, v.lon) }));
  drawLines();
  if (N.pos) N.res = E.project(N.main, N.pos.lat, N.pos.lon, N.proj, N.trail.bearing(N.pos));
  pushGuidance();
}

/* Abstecher zu einem Punkt, die Navigation entlang der Route bleibt */
export function detourTo(lonlat, name = "") {
  if (!N) return;
  ctx.showTab("nav");
  calcApproach({ lon: lonlat[0], lat: lonlat[1], name }, "point");
}

function endApproach(why) {
  if (!N || !N.approach) return;
  const A = N.approach;
  N.approach = null;
  N.ares = null;
  N.off = { since: null, warnedAt: null, warnedDist: null };
  // Abgebrochen, bevor die Route je erreicht war: wieder Anreise ohne Navigation
  if (why === "manual" && !N.reached) {
    N.waiting = true;
    drawLines(); pushGuidance(); render();
    return;
  }
  // Einordnung auf der Route neu, an der Stelle, an der es weitergeht
  // (während der Anfahrt lief sie nicht mit, die Route war nur Kulisse)
  const cum = A.mode === "start" ? 0 : A.mode === "route" && A.target && A.target.cum != null ? A.target.cum : A.leaveCum;
  joinRoute(cum, A.mode === "start");
  drawLines();
  pushGuidance();
  if (why === "start") say("Start erreicht. Weiter entlang der Route.", true);
  else if (why === "arrived") say("Route erreicht. Weiter entlang der Route.", true);
  else if (why === "back") say("Zurück auf der Route.", true);
  render();
}

/* Auf der Route einordnen (ab cum); beim ersten Erreichen gelten Wegpunkte
 * davor als übersprungen, am Start sind alle offen. */
function joinRoute(cum, atStart = false) {
  N.proj = E.newProj();
  if (cum != null) N.proj.lastCum = cum;
  N.res = N.pos ? E.project(N.main, N.pos.lat, N.pos.lon, N.proj, N.trail.bearing(N.pos)) : null;
  const at = N.res ? N.res.cumDist : (cum || 0);
  N.joinCum = at;
  if (!N.reached || atStart) for (const w of N.waypoints) w.done = !atStart && w.cum < at - 40;
  N.reached = true;
  N.waiting = false;
  N.nearCount = 0;
}

/* ---------- Start und Ende ---------- */
/* src: { kind: "tour"|"plan"|"point"|"gpx", title, group, planAct, coords, hints,
 *        waypoints: [{name, lat, lon, note}], totalTime (s), tourData, nogos } */
export async function startNav(src) {
  if (N) {
    openSheet({
      title: "Navigation läuft",
      html: `<p>Die laufende Navigation beenden und die neue starten?</p>`,
      actions: [
        { label: "Abbrechen", onClick: closeSheet },
        { label: "Neu starten", primary: true, onClick: () => { closeSheet(); stopNav(true); startNav(src); } },
      ],
    });
    return;
  }
  const coords = (src.coords || []).filter(c => c && isFinite(c[0]) && isFinite(c[1]));
  if (coords.length < 2) { toast("Keine Route zum Navigieren.", "error"); return; }
  const main = E.buildNavTrack(coords, src.hints || []);
  const probe = E.newProj();
  const waypoints = (src.waypoints || []).map((w, i) => ({ ...w, i, done: false }))
    .filter(w => isFinite(w.lat) && isFinite(w.lon))
    .map(w => { const r = E.project(main, +w.lat, +w.lon, probe, null); probe.lastCum = null; return { ...w, lat: +w.lat, lon: +w.lon, cum: r ? r.cumDist : 0 }; });
  N = {
    src: { ...src, group: NAV_GROUPS[src.group] ? src.group : "hiking", planAct: ACTIVITIES[src.planAct] ? src.planAct : "hiking" },
    main, proj: E.newProj(), approach: null, res: null, ares: null,
    trail: new E.Trail(), pos: null, speed: null, traveled: 0, startedAt: Date.now(), fixes: 0,
    follow: true, zoomed: false, waypoints, voiced: new Map(), turnState: {}, off: { since: null, warnedAt: null, warnedDist: null },
    offered: false, offerOpen: false, finished: false, busy: null, returnTab: ctx.activeTab(),
    vias: [], lastOnRouteCum: null, lastReroute: 0,
    alerts: [], sid: String(Date.now()),
    // Anreise: reached = Route schon einmal erreicht; waiting = Anreise ohne Navigation
    // (oder Start-Dialog offen); asked = Lage beim Start schon beurteilt
    reached: false, waiting: false, asked: false, nearCount: 0, preDist: null,
  };
  N.vias = (src.vias || []).filter(v => isFinite(v[0]) && isFinite(v[1])).map(v => {
    const r = E.project(main, v[1], v[0], probe, null); probe.lastCum = null;
    return { lon: v[0], lat: v[1], cum: r ? r.cumDist : 0 };
  });
  const token = N;
  notifLast = { text: "", at: 0 };
  onMapReady(ctx.map, drawLines);
  ctx.showTab("nav");
  $("navFollow").hidden = true;
  render();
  // GPS vorher: so steht die eigene Position sofort da
  const me = lastPosition();
  if (me) onLocation({ lat: me.lat, lon: me.lon, acc: me.acc, time: Date.now(), cached: true });
  try {
    N.saver = !!navConfig(N.src.group).saver;
    await acquireGps("nav", { title: `Navigation · ${src.title || ""}`.trim(), text: "Warten auf GPS …", interval: gpsInterval() });
  } catch (e) {
    toast(/PERMISSION/.test(String(e && (e.code || e.message))) ? "Ohne Zugriff auf den Standort geht die Navigation nicht." : "Navigation: " + (e.message || e), "error");
    if (N === token) stopNav();
    return;
  }
  if (N !== token) { releaseGps("nav"); return; }   // inzwischen beendet
  const cfg = navConfig(N.src.group);
  if (cfg.keepAwake) Nav.keepAwake({ on: true }).catch(() => {});
  N.rotate = cfg.rotate !== false;
  $("navRotate").classList.toggle("on", N.rotate);
  N.unComp = onCompass(onHeading);
  if (ctx.records) ctx.records.onNavStart(N.src.group);
  pushGuidance();
  say(voiceEn() ? `Navigation started. ${voiceDist(main.total)}.` : `Navigation gestartet. ${fmtDist(main.total).replace(" km", " Kilometer").replace(" m", " Meter")}.`, true);
  clearInterval(clockTimer);
  clockTimer = setInterval(() => { if (N && ctx.activeTab() === "nav") renderFields(); }, 15000);
}

/* Route einer laufenden Navigation durch eine neu geplante ersetzen.
 * Aufnahme, zurückgelegte Strecke und Einstellungen bleiben erhalten. */
export function replaceRoute(src) {
  if (!N) { startNav(src); return; }
  const coords = (src.coords || []).filter(c => c && isFinite(c[0]) && isFinite(c[1]));
  if (coords.length < 2) { toast("Keine Route zum Navigieren.", "error"); return; }
  N.src = { ...N.src, ...src,
    group: NAV_GROUPS[src.group] ? src.group : N.src.group,
    planAct: ACTIVITIES[src.planAct] ? src.planAct : N.src.planAct };
  // laufender Abstecher oder Zustieg gehört zur alten Route
  N.approach = null;
  N.ares = null;
  N.hold = null;
  N.waypoints = [];
  const vias = (src.vias || []).filter(v => isFinite(v[0]) && isFinite(v[1])).map(v => ({ lon: v[0], lat: v[1] }));
  setMainTrack(E.buildNavTrack(coords, src.hints || []), vias);
  if (N.reached) joinRoute(null);
  drawLines();
  ctx.showTab("nav");
  render();
  say(voiceEn() ? "New route applied." : "Neue Route übernommen.", true);
}

export function stopNav(silent = false) {
  // ohne laufende Navigation (etwa nach einem Fehler beim Start): nur die Ansicht verlassen
  if (!N) { if (!silent && ctx.activeTab() === "nav") ctx.showTab("map"); return; }
  const back = N.returnTab;
  const tour = N.src.tourData;
  const unComp = N.unComp;
  N = null;
  // jeder Schritt für sich: ein Fehler darf das Beenden nicht aufhalten
  const step = (what, fn) => { try { fn(); } catch (e) { console.warn("Navigation beenden:", what, e); } };
  step("Kompass", () => { if (unComp) unComp(); });
  step("Führung", () => { if (NATIVE_GUIDE) Nav.setGuidance({}).catch(() => {}); });
  step("Anzeige", stopSmooth);
  step("Warnpunkte", drawAlerts);
  step("Karte", () => ctx.map.easeTo({ bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 300 }));
  clearInterval(clockTimer);
  step("GPS", () => releaseGps("nav"));
  step("Bildschirm", () => Nav.keepAwake({ on: false }).catch(() => {}));
  step("Linien", () => { for (const id of ["nav-main", "nav-app"]) { const src = ctx.map.getSource(id); if (src) src.setData(EMPTY); } });
  step("Marker", () => {
    if (userMarker) { userMarker.remove(); userMarker = null; }
    if (goalMarker) { goalMarker.remove(); goalMarker = null; }
    if (detourMarker) { detourMarker.remove(); detourMarker = null; }
  });
  $("navPill").hidden = true;
  $("navNotice").hidden = true;
  step("Aufnahme", () => { if (ctx.records) Promise.resolve(ctx.records.onNavEnd()).catch(e => console.warn(e)); });
  if (silent) return;
  if (back === "tour" && tour && ctx.tourview) ctx.tourview.openData(tour);
  else ctx.showTab(back === "nav" || back === "tour" ? "map" : back);
}

function confirmEnd() {
  openSheet({
    title: "Navigation beenden?",
    html: N ? `<p class="muted">${fmtDist(N.traveled)} zurückgelegt · ${fmtHM((Date.now() - N.startedAt) / 1000)} unterwegs</p>` : "",
    actions: [
      { label: "Weiter navigieren", onClick: closeSheet },
      { label: "Beenden", danger: true, onClick: () => { closeSheet(); stopNav(); } },
    ],
  });
}

function openInfo() {
  if (!N) return;
  if (N.src.kind === "tour" && N.src.tourData && ctx.tourview) ctx.tourview.openData(N.src.tourData);
  else if (N.src.kind === "plan") ctx.showTab("plan");
  else if (N.src.kind === "gpx") gpxInfo();
  else toast("Zu diesem Ziel gibt es keine weiteren Infos.");
}

/* GPX-Track: Kennzahlen und Herkunft der Abbiegehinweise */
function gpxInfo() {
  const t = N.main, geo = t.turnSource === "geometry";
  openSheet({
    title: N.src.title || "GPX-Track",
    html: `<p>${fmtDist(t.total)}${N.src.gpxInfo ? ` · ${escapeHtml(N.src.gpxInfo)}` : ""}</p>
      <p class="muted">${geo ? "Die Datei enthält keine Abbiegeanweisungen. Die Hinweise werden aus der Form des Tracks abgeleitet und sind daher ungenauer: Knicke im Weg können als Abbiegung gemeldet werden, Kreuzungen ohne Knick fehlen."
        : "Die Abbiegehinweise stammen aus der Datei."}</p>`,
    actions: [{ label: "OK", primary: true, onClick: closeSheet }],
  });
}

/* ---------- Einstellungen ---------- */
function configSheet() {
  const g = N ? N.src.group : "hiking";
  const cfg = navConfig(g);
  const opts = sel => Object.entries(FIELDS).map(([id, l]) => `<option value="${id}"${id === sel ? " selected" : ""}>${escapeHtml(l)}</option>`).join("");
  openSheet({
    title: `Navigation: ${NAV_GROUPS[g]}`,
    html: `<p class="muted">Gilt für alle Navigationen beim ${NAV_GROUPS[g]}.</p>
      <div class="nav-cfg-fields">${[0, 1, 2, 3].map(i => `<label class="field"><span>Feld ${i + 1}</span><select data-f="${i}">${opts(cfg.fields[i] || "none")}</select></label>`).join("")}</div>
      <div class="set-group" style="margin-top:10px">
      <label class="set-row"><span class="set-text">Sprachansagen<small>Ansage von Abbiegungen, Wegpunkten und Ziel</small></span><input type="checkbox" class="switch" data-k="voice" ${cfg.voice ? "checked" : ""}></label>
      <label class="set-row"><span class="set-text">Warnton abseits der Route<small>Ton und Vibration beim Verlassen der Route</small></span><input type="checkbox" class="switch" data-k="offSound" ${cfg.offSound ? "checked" : ""}></label>
      <label class="set-row"><span class="set-text">Bildschirm anlassen<small>Erhöht den Akkuverbrauch</small></span><input type="checkbox" class="switch" data-k="keepAwake" ${cfg.keepAwake ? "checked" : ""}></label>
      <label class="set-row"><span class="set-text">Stromsparen<small>Standortbestimmung alle 3 Sekunden statt jede Sekunde, die Karte springt dabei, anstatt zu gleiten. Der Akkuverbrauch sinkt, die Genauigkeit genügt beim Wandern, Abbiegehinweise erfolgen jedoch etwas später.</small></span><input type="checkbox" class="switch" data-k="saver" ${cfg.saver ? "checked" : ""}></label>
      <label class="set-row"><span class="set-text">Karte nach Blickrichtung drehen<small>Ausrichtung nach dem Kompass, bei höherer Geschwindigkeit nach der Bewegungsrichtung. Auch über den Kompass-Knopf umschaltbar.</small></span><input type="checkbox" class="switch" data-k="rotate" ${cfg.rotate !== false ? "checked" : ""}></label>
      <label class="set-row"><span class="set-text">Neu berechnen bei Abweichung<small>Beim Verlassen der Route wird ab dem Standort neu geplant, bei Touren zurück zur Tour. Andernfalls erfolgen nur eine Warnung und das Angebot „Zurück zur Route“.</small></span><input type="checkbox" class="switch" data-k="reroute" ${cfg.reroute ? "checked" : ""}></label>
      <label class="set-row"><span class="set-text">Automatisch aufnehmen<small>Jede Navigation wird für alle Fortbewegungsarten aufgezeichnet und am Ende gespeichert oder verworfen.</small></span><input type="checkbox" class="switch" data-auto-rec ${getSettings().autoRecord ? "checked" : ""}></label>
      </div>
      <div class="set-group" style="margin-top:10px"><label class="set-row"><span class="set-text">Darstellung<small>Gilt für die gesamte App</small></span><select data-theme class="set-select">${themeOptions()}</select></label></div>`,
    actions: [{ label: "Fertig", primary: true, onClick: closeSheet }],
  });
  const body = $("sheetBody");
  body.querySelectorAll("[data-f]").forEach(s => s.addEventListener("change", () => {
    const fields = [...navConfig(g).fields];
    while (fields.length < 4) fields.push("none");
    fields[+s.dataset.f] = s.value;
    setNavConfig(g, { fields });
    if (N) renderFields();
  }));
  body.querySelector("[data-theme]").addEventListener("change", e => setSetting("theme", e.target.value));
  body.querySelector("[data-auto-rec]").addEventListener("change", e => setSetting("autoRecord", e.target.checked));
  body.querySelectorAll("[data-k]").forEach(c => c.addEventListener("change", () => {
    setNavConfig(g, { [c.dataset.k]: c.checked });
    if (c.dataset.k === "keepAwake" && N) Nav.keepAwake({ on: c.checked }).catch(() => {});
    if (c.dataset.k === "rotate" && N) setRotate(c.checked);
    if (c.dataset.k === "saver" && N && N.src.group === g) {
      N.saver = c.checked;
      acquireGps("nav", { title: `Navigation · ${N.src.title || ""}`.trim(), text: "", interval: gpsInterval() }).catch(() => {});
    }
  }));
}

/* Zurück-Taste in der Navigation: fragen statt einfach verlassen */
function navBack() {
  unBack = null;
  confirmEnd();
  if (N && ctx.activeTab() === "nav") unBack = ctx.pushBack(navBack);
}

/* ---------- Bereichswechsel ---------- */
export function onTab(tab) {
  if (!ctx) return;
  // Linien der Navigation auf Karte und in der Navigation zeigen, nicht im Planer/Viewer
  const show = tab === "nav" || tab === "map";
  onMapReady(ctx.map, () => setLayersVisible(show && !!N));
  document.body.classList.toggle("navigating", !!N);
  if (tab === "nav") {
    if (!unBack && N) unBack = ctx.pushBack(navBack);
    setTimeout(() => { ctx.map.resize(); if (N) camera(0); }, 0);
  } else {
    if (unBack) { const u = unBack; unBack = null; u(); }
    if (N) setTimeout(() => { ctx.map.resize(); ctx.map.easeTo({ padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 0 }); }, 0);
  }
  if (N) render();
}

export function initNav(c) {
  ctx = c;
  Nav.addListener("location", onLocation).catch(() => {});
  $("navEnd").addEventListener("click", confirmEnd);
  $("navInfo").addEventListener("click", openInfo);
  // Zur Karte (mit Tabs, Suche, Ebenen); oben bleibt der Knopf zurück zur Navigation
  $("navMap").addEventListener("click", () => ctx.showTab("map"));
  $("navRec").addEventListener("click", () => ctx.records && ctx.records.recordButton(N ? (N.src.group === "cycling" ? "cycling" : N.src.group === "running" ? "running" : "hiking") : null));
  $("navCfg").addEventListener("click", configSheet);
  $("navPill").addEventListener("click", () => ctx.showTab("nav"));
  $("navRotate").addEventListener("click", () => setRotate(!(N && N.rotate)));
  ctx.map.on("rotate", () => spinTo($("navRotate").querySelector("svg"), -ctx.map.getBearing()));
  $("navFollow").addEventListener("click", () => {
    if (!N) return;
    N.follow = true;
    $("navFollow").hidden = true;
    if (N.pos) {
      if (ctx.map.getZoom() < 14) ctx.map.setZoom(14);
      if (N.saver) camera(400); else { sm.pad = navPadding(); kickSmooth(); camera(0); }
    }
  });
  for (const ev of ["zoomstart", "rotatestart", "pitchstart"]) ctx.map.on(ev, e => { if (e.originalEvent) sm.gesture = true; });
  // Schon beim Berühren nicht mehr nachführen: jumpTo im Bildtakt bricht sonst
  // das Verschieben mit einem Finger ab, bevor es als Verschieben erkannt ist
  for (const ev of ["touchstart", "mousedown"]) ctx.map.on(ev, () => { if (N && ctx.activeTab() === "nav") sm.gesture = true; });
  for (const ev of ["touchend", "touchcancel", "mouseup"]) ctx.map.on(ev, () => {
    if (!sm.gesture || (ctx.map.isMoving && ctx.map.isMoving())) return;     // sonst beim moveend
    sm.gesture = false;
    if (N) { sm.pad = navPadding(); kickSmooth(); }
  });
  ctx.map.on("moveend", () => { if (sm.gesture) { sm.gesture = false; if (N) { sm.pad = navPadding(); kickSmooth(); } } });
  ctx.map.on("dragstart", e => {
    if (!N || ctx.activeTab() !== "nav" || !e.originalEvent) return;
    N.follow = false;
    $("navFollow").hidden = false;
  });
  $("navOverlay").addEventListener("click", e => {
    const b = e.target.closest("[data-nav]");
    if (!b || !N) return;
    const a = b.dataset.nav;
    if (a === "toRoute") backToRoute(false);
    else if (a === "toStart") backToRoute(true);
    else if (a === "back") backToRoute(false);
    else if (a === "dismiss") { N.offerOpen = false; render(); }
    else if (a === "endApproach") endApproach("manual");
    else if (a === "naviApp") naviApp();
    else if (a === "arrival") { if (!N.reached && N.pos) startSheet(true); }
    else if (a === "end") stopNav();
  });
  $("navNotice").addEventListener("click", e => {
    const b = e.target.closest("[data-wp]");
    $("navNotice").hidden = true;
    if (b && N && N.src.tourData && ctx.tourview) ctx.tourview.openData(N.src.tourData, { waypoint: +b.dataset.wp });
  });
}

/* ---------- Zu einem Punkt navigieren (ohne Route) ---------- */
export function navigateTo(lonlat, name = "") {
  const me = lastPosition();
  if (!me) { toast("Noch keine Position. Bitte kurz warten oder den Standort einschalten."); return; }
  if (N) { detourTo(lonlat, name); return; }
  const acts = Object.entries(ACTIVITIES).map(([id, a]) =>
    `<button type="button" class="menu-item" data-act="${escapeHtml(id)}"><span>${escapeHtml(a.icon)}</span>${escapeHtml(a.label)}</button>`).join("");
  openSheet({ title: name ? `Zu „${name}“ navigieren` : "Hierher navigieren", html: `<div class="menu-list">${acts}</div>` });
  $("sheetBody").querySelectorAll("[data-act]").forEach(b => b.addEventListener("click", async () => {
    closeSheet();
    const act = b.dataset.act;
    const lonlats = [[me.lon, me.lat], lonlat];
    const miss = missingTiles(lonlats);
    if (miss.length) { toast(`Dafür fehlt die Offline-Karte ${miss.join(", ")}.`, "error"); return; }
    toast("Weg wird berechnet …");
    try {
      const r = await calcRoute(lonlats, act, standardOptions(act));
      const group = ACTIVITIES[act].group;
      startNav({ kind: "point", title: name || "Ziel", group, planAct: act, coords: r.coords, hints: r.hints,
        totalTime: r.time * (group === "running" ? 0.6 : 1) * standardFitness() });
    } catch (e) {
      toast("Weg nicht berechenbar: " + (e.message || e), "error");
    }
  }));
}
