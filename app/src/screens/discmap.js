/* Entdecken auf der Karte: Touren im Kartenausschnitt als Linien
 * (tours-api GET /lines), eingefärbt nach Fortbewegungsart. Ein Tipp auf
 * eine Linie öffnet die Tour; liegen mehrere übereinander, kommt eine
 * Auswahl. Beim Verschieben und Zoomen wird nachgeladen. */
import { $, escapeHtml, openSheet, closeSheet, fmtKm } from "../core/ui.js";
import { fetchLines, hostName } from "../core/tourhost.js";
import { onMapReady } from "../core/offlinemap.js";
import { openRemote, TOUR_ACT } from "./tourview.js";

const SRC = "disc-lines";
const LAYERS = ["disc-casing", "disc-line", "disc-label", "disc-hit"];
const COLORS = { hiking: "#2e8b57", cycling: "#2a6fbf", running: "#c0571b" };
const MIN_ZOOM = 8;
const EMPTY = { type: "FeatureCollection", features: [] };

let ctx = null;
let active = false;
let filters = {};            // { activity, roundtrip, min_km, max_km, months, label }
let tours = new Map();       // id → Tour aus /lines
let loaded = null;           // { bbox, level, key } des letzten Abrufs
let state = "";              // "", "loading", "zoom", "error", "many"
let seq = 0;
let timer = null;
let onBack = null;

export function initDiscMap(c, { back } = {}) {
  ctx = c;
  onBack = back;
  const chip = $("discChip");
  chip.addEventListener("click", e => {
    if (e.target.closest(".x")) return stopDiscMap();
    if (onBack) onBack();
  });
  onMapReady(ctx.map, () => {
    ctx.map.on("moveend", () => { if (active) { schedule(); if (state !== "loading") renderChip(); } });
    ctx.map.on("click", "disc-hit", onTap);
  });
}

export const isDiscMapActive = () => active;

/* Touren, die gerade im Kartenausschnitt liegen (für die Liste in Entdecken) */
export function visibleTours() {
  const b = ctx.map.getBounds();
  const w = b.getWest(), so = b.getSouth(), e = b.getEast(), n = b.getNorth();
  const out = [];
  for (const t of tours.values()) {
    let hit = false;
    for (const ln of t.l) {
      for (const c of ln) if (c[0] >= w && c[0] <= e && c[1] >= so && c[1] <= n) { hit = true; break; }
      if (hit) break;
    }
    if (hit) out.push(t);
  }
  return out;
}
export const discFilterLabel = () => filters.label || "";

/* Aus „Entdecken“: Karte zeigen und Touren im Ausschnitt laden */
export function startDiscMap(f = {}) {
  filters = f;
  active = true;
  loaded = null;
  tours.clear();
  ctx.showTab("map");
  onMapReady(ctx.map, () => {
    ensureLayers();
    setData();
    setVisible(true);
    refresh();
  });
  renderChip();
}

export function stopDiscMap() {
  active = false;
  clearTimeout(timer);
  seq++;
  tours.clear();
  loaded = null;
  state = "";
  if (ctx.map.getSource(SRC)) setData();
  setVisible(false);
  renderChip();
}

/* von main.js bei jedem Bereichswechsel: Linien nur auf der Karte */
export function onTab(tab) {
  setVisible(active && tab === "map");
  renderChip();
}

/* ---------- Karte ---------- */
function ensureLayers() {
  const map = ctx.map;
  if (map.getSource(SRC)) return;
  map.addSource(SRC, { type: "geojson", data: EMPTY });
  const color = ["match", ["get", "a"], "hiking", COLORS.hiking, "cycling", COLORS.cycling, "running", COLORS.running, "#5b6470"];
  map.addLayer({ id: "disc-casing", type: "line", source: SRC, layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 4, 14, 8], "line-opacity": 0.85 } });
  map.addLayer({ id: "disc-line", type: "line", source: SRC, layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": color, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2.2, 14, 4.5] } });
  map.addLayer({ id: "disc-label", type: "symbol", source: SRC, minzoom: 11.5,
    layout: { "symbol-placement": "line", "text-field": ["get", "t"], "text-font": ["Noto Sans Medium"], "text-size": 12,
      "symbol-spacing": 400, "text-max-angle": 30, "text-optional": true },
    paint: { "text-color": color, "text-halo-color": "#ffffff", "text-halo-width": 1.8 } });
  // unsichtbare, breite Linie zum Antippen
  map.addLayer({ id: "disc-hit", type: "line", source: SRC, layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": "#000000", "line-width": 22, "line-opacity": 0.001 } });
}

function setVisible(on) {
  const map = ctx.map;
  for (const id of LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
}

function setData() {
  const features = [];
  for (const t of tours.values()) {
    const coords = t.l.filter(ln => Array.isArray(ln) && ln.length >= 2);
    if (!coords.length) continue;
    features.push({ type: "Feature", properties: { id: t.id, a: t.a, t: t.t },
      geometry: coords.length === 1 ? { type: "LineString", coordinates: coords[0] } : { type: "MultiLineString", coordinates: coords } });
  }
  const src = ctx.map.getSource(SRC);
  if (src) src.setData({ type: "FeatureCollection", features });
}

/* ---------- Laden ---------- */
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(refresh, 450);
}

function filterKey() {
  return JSON.stringify([filters.activity || "", !!filters.roundtrip, filters.min_km ?? "", filters.max_km ?? "", filters.months || ""]);
}

async function refresh() {
  if (!active) return;
  const map = ctx.map;
  const z = map.getZoom();
  if (z < MIN_ZOOM) {
    seq++;
    tours.clear();
    loaded = null;
    setData();
    state = "zoom";
    return renderChip();
  }
  const b = map.getBounds();
  const view = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
  const level = z >= 12 ? "hi" : "lo";
  // Ausschnitt liegt im schon geladenen (mit Rand) → nichts zu tun
  if (loaded && loaded.level === level && loaded.key === filterKey() && view[0] >= loaded.bbox[0] && view[1] >= loaded.bbox[1]
      && view[2] <= loaded.bbox[2] && view[3] <= loaded.bbox[3]) return;
  const padX = (view[2] - view[0]) * 0.4, padY = (view[3] - view[1]) * 0.4;
  const bbox = [Math.max(-180, view[0] - padX), Math.max(-90, view[1] - padY), Math.min(180, view[2] + padX), Math.min(90, view[3] + padY)];
  const my = ++seq;
  state = "loading";
  renderChip();
  try {
    const r = await fetchLines(bbox, z, { activity: filters.activity, roundtrip: filters.roundtrip,
      min_km: filters.min_km, max_km: filters.max_km, months: filters.months });
    if (my !== seq || !active) return;
    tours = new Map(r.tours.map(t => [t.id, t]));
    loaded = r.tooLarge ? null : { bbox, level, key: filterKey() };
    state = r.tooLarge ? "zoom" : r.truncated ? "many" : "";
    setData();
  } catch (e) {
    if (my !== seq) return;
    state = "error";
  }
  renderChip();
}

/* ---------- Hinweis oben ---------- */
function renderChip() {
  const chip = $("discChip");
  const show = active && ctx.activeTab() === "map";
  chip.hidden = !show;
  if (!show) return;
  const n = visibleTours().length;
  const what = filters.label ? ` · ${escapeHtml(filters.label)}` : "";
  const text = state === "loading" ? `<span class="spinner"></span> Touren werden geladen …`
    : state === "zoom" ? "Zum Anzeigen der Touren hineinzoomen"
    : state === "error" ? (navigator.onLine === false ? "Keine Internetverbindung" : "Touren konnten nicht geladen werden")
    : n === 0 ? `Keine Touren in diesem Ausschnitt${what}`
    : `${n}${state === "many" ? "+" : ""} Tour${n === 1 ? "" : "en"}${what}`;
  chip.innerHTML = `<span class="dc-ico">🧭</span><span class="dc-text">${text}</span><span class="x" aria-label="Touren ausblenden">✕</span>`;
}

/* ---------- Antippen ---------- */
function onTap(e) {
  if (!active || ctx.picking || ctx.activeTab() !== "map") return;
  const p = e.point, r = 10;
  const ids = [];
  for (const f of ctx.map.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers: ["disc-hit"] })) {
    const id = f.properties && f.properties.id;
    if (id && !ids.includes(id) && tours.has(id)) ids.push(id);
  }
  if (!ids.length) return;
  if (ids.length === 1) return open(ids[0]);
  openSheet({
    title: "Touren an dieser Stelle",
    html: `<ul class="disc-pick">${ids.map(id => {
      const t = tours.get(id);
      const a = TOUR_ACT[t.a] || TOUR_ACT.hiking;
      const sub = [a.label, t.km ? fmtKm(t.km * 1000) : "", t.up ? `↑ ${t.up} m` : "", t.rt ? "↻" : ""].filter(Boolean).join(" · ");
      return `<li data-id="${escapeHtml(id)}"><i style="background:${COLORS[t.a] || "#5b6470"}"></i><span><b>${escapeHtml(t.t || "Tour")}</b><small>${escapeHtml(sub)}</small></span></li>`;
    }).join("")}</ul>`,
    actions: [{ label: "Schließen", onClick: closeSheet }],
  });
  $("sheetBody").querySelector(".disc-pick").addEventListener("click", ev => {
    const li = ev.target.closest("li[data-id]");
    if (!li) return;
    closeSheet();
    open(li.dataset.id);
  });
}

function open(id) {
  const t = tours.get(id);
  if (t) openRemote({ id: t.id, version: t.v, host: hostName() });
}

/* Andere Karten-Tipps (mapinfo.js) sollen hier nicht zusätzlich reagieren */
export function hitsDiscLine(point) {
  if (!active || !ctx.map.getLayer("disc-hit")) return false;
  const r = 10;
  return ctx.map.queryRenderedFeatures([[point.x - r, point.y - r], [point.x + r, point.y + r]], { layers: ["disc-hit"] }).length > 0;
}
