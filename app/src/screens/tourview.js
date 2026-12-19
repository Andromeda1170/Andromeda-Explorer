/* Tour-Viewer: ein TourPack auf der Karte ansehen (gespeichert oder
 * als Vorschau vom Tourhoster). Wie tourpack-viewer.html der Website,
 * fürs Handy gestaltet: Route mit Pfeilen, Start/Ziel, nummerierte
 * Wegpunkte, unten ein Panel mit Kennzahlen und den Reitern Überblick
 * (Schwierigkeit, Höhenprofil, Wege & Untergrund, Verlauf, Beschreibung),
 * Wegpunkte und Bilder. */
import { uiLocale, uiLang } from "../core/i18n-start.js";
import maplibregl from "maplibre-gl";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { foldersOn, moveSheet } from "../core/listtools.js";
import { $, toast, openSheet, closeSheet, escapeHtml, fmtKm, comingSoon } from "../core/ui.js";
import { alpineInfo, alpineSheet } from "../core/alpine.js";
import { tilesAlongLine } from "../core/tilemath.js";
import { isInstalled, getManifest, onPackagesChange, installedVersion, status as pkgStatus } from "../core/packages.js";
import { tourDate, tourAgeDays, AGE_WARN_DAYS, planCheckRoute, compareRoutes, missingForCheck } from "../core/tourcheck.js";
import { ACTIVITIES } from "../core/routing.js";
import { getSettings } from "../core/settings.js";
import { loadTour, saveTour, deleteTour, renameTour, exportTour, findBySource, hasTour } from "../core/tourstore.js";
import { fetchTour, downloadTour, tourWebUrl } from "../core/tourhost.js";
import { shareGpx } from "../core/gpx.js";
import { onMapReady, fitCoords } from "../core/offlinemap.js";
import { openDirections } from "../core/directions.js";
import { tx } from "../core/tx.js";

const EMPTY = { type: "FeatureCollection", features: [] };
const ROUTE_COLOR = "#2a6fbf";
export const TOUR_ACT = {
  hiking: { label: "Wandern", icon: "🥾", group: "hiking", plan: "hiking" },
  cycling: { label: "Radfahren", icon: "🚲", group: "cycling", plan: "trekking" },
  running: { label: "Laufen", icon: "🏃", group: "running", plan: "running" },
};

let ctx = null;
let cur = null;          // { data, coords, markers[], tab, chart… }
let unBack = null;
let returnTab = "tours";

const T = () => window.AndromedaTour;

/* ---------- Karte ---------- */
function ensureLayers() {
  const map = ctx.map;
  if (map.getSource("tour-line")) return;
  map.addSource("tour-line", { type: "geojson", data: EMPTY });
  map.addSource("tour-hl", { type: "geojson", data: EMPTY });
  map.addSource("tour-hover", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "tour-casing", type: "line", source: "tour-line", layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": "#ffffff", "line-width": 8, "line-opacity": 0.9 } });
  map.addLayer({ id: "tour-line", type: "line", source: "tour-line", layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": ROUTE_COLOR, "line-width": 4.5 } });
  map.addLayer({ id: "tour-hl-casing", type: "line", source: "tour-hl", layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": ROUTE_COLOR, "line-width": 11 } });
  map.addLayer({ id: "tour-hl", type: "line", source: "tour-hl", layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": "#ffffff", "line-width": 4.5 } });
  // Pfeilbild legt der Planer an; falls der noch nicht geladen hat, hier
  if (map.hasImage && !map.hasImage("route-arrow")) {
    try { map.addImage("route-arrow", arrowImage(), { pixelRatio: 2 }); } catch {}
  }
  map.addLayer({ id: "tour-arrows", type: "symbol", source: "tour-line",
    layout: { "symbol-placement": "line", "symbol-spacing": ["interpolate", ["linear"], ["zoom"], 10, 90, 16, 160],
      "icon-image": "route-arrow", "icon-size": ["interpolate", ["linear"], ["zoom"], 10, 0.7, 15, 1],
      "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true } });
  // Aktualitätsprüfung: verlassener Verlauf, Prüfroute, gesperrt, SAC geändert
  map.addSource("tour-check", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "tour-check-casing", type: "line", source: "tour-check", filter: ["!=", ["get", "k"], "gone"],
    layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#ffffff", "line-width": 9, "line-opacity": 0.9 } });
  map.addLayer({ id: "tour-check", type: "line", source: "tour-check", layout: { "line-join": "round", "line-cap": "round" },
    paint: {
      "line-color": ["match", ["get", "k"], "gone", "#d0312d", "detour", "#e8871e", "closed", "#8b1a1a", "sac", "#7b3fa0", "#555555"],
      "line-width": ["match", ["get", "k"], "gone", 4, 5],
      "line-dasharray": ["match", ["get", "k"], "gone", ["literal", [1.2, 1.2]], ["literal", [1, 0]]],
    } });
  map.addLayer({ id: "tour-hover", type: "circle", source: "tour-hover",
    paint: { "circle-radius": 7, "circle-color": ROUTE_COLOR, "circle-stroke-color": "#fff", "circle-stroke-width": 2.5 } });
}

function arrowImage() {
  const S = 44, c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d");
  g.translate(S / 2, S / 2); g.rotate(Math.PI / 2); g.scale(S / 26, S / 26); g.translate(-12, -12);
  g.beginPath(); g.moveTo(12, 2); g.lineTo(18, 20); g.lineTo(12, 16); g.lineTo(6, 20); g.closePath();
  g.fillStyle = "#1e5ac8"; g.fill(); g.lineJoin = "round"; g.lineWidth = 1.6; g.strokeStyle = "#fff"; g.stroke();
  return g.getImageData(0, 0, S, S);
}

function marker(lngLat, cls, text, title, onClick) {
  const el = document.createElement("div");
  el.className = "tour-marker " + cls;
  el.textContent = text;
  if (title) el.title = title;
  if (onClick) el.addEventListener("click", e => { e.stopPropagation(); onClick(); });
  return new maplibregl.Marker({ element: el }).setLngLat(lngLat).addTo(ctx.map);
}

function clearMap() {
  const map = ctx.map;
  for (const id of ["tour-line", "tour-hl", "tour-hover", "tour-check"]) { const s = map.getSource(id); if (s) s.setData(EMPTY); }
  if (cur) { cur.markers.forEach(m => m.remove()); (cur.checkMarkers || []).forEach(m => m.remove()); }
}

function drawMap() {
  ensureLayers();
  const { data, coords } = cur;
  ctx.map.getSource("tour-line").setData(data.geometry);
  cur.markers = [];
  if (coords.length) {
    cur.markers.push(marker([coords[0][0], coords[0][1]], "start", "S", "Start"));
    const last = coords[coords.length - 1];
    if (!T().isRoundtripGeometry(data.geometry)) cur.markers.push(marker([last[0], last[1]], "end", "Z", "Ziel"));
  }
  (data.route.waypoints || []).forEach((wp, i) => {
    if (!isFinite(wp.lat) || !isFinite(wp.lon)) return;
    cur.markers.push(marker([wp.lon, wp.lat], "wp", String(i + 1), wp.name || "", () => waypointSheet(i)));
  });
  fitTour();
}

function fitTour() {
  if (!cur) return;
  const pts = cur.coords.concat((cur.data.route.waypoints || []).filter(wp => isFinite(wp.lat) && isFinite(wp.lon)).map(wp => [+wp.lon, +wp.lat]));
  const h = $("tourPanel").offsetHeight || 300;
  fitCoords(ctx.map, pts, { top: 70, left: 40, right: 60, bottom: h + 24 });
}

/* Kartenfüllend: Panel einklappen, dann ganze Tour zeigen */
/* Für die Suche „… entlang der Tour“ */
export function routeCoords() {
  return cur && cur.coords && cur.coords.length > 1 ? { coords: cur.coords, name: "Tour" } : null;
}

/* Ganze Tour zeigen: Panel eingeklappt → kartenfüllend (wie bisher);
 * Panel offen → in den freien Kartenbereich darüber */
export function fitFull() {
  if (!cur) return;
  const P = $("tourPanel");
  if (P.classList.contains("full")) P.classList.remove("full");
  requestAnimationFrame(fitTour);
}

/* ---------- Panel ---------- */
function stars(v) {
  v = Math.max(0, Math.min(5, parseInt(v, 10) || 0));
  return "★".repeat(v) + "☆".repeat(5 - v);
}

function renderHead() {
  const { data, coords } = cur;
  const r = data.route, a = TOUR_ACT[r.type] || TOUR_ACT.hiking;
  const title = data.entry ? data.entry.title : (data.manifest.title || r.title || "Tour");
  $("tourTitle").textContent = title;
  const round = T().isRoundtripGeometry(data.geometry);
  const place = T().fmtPlaceSequence(r.location || {}, round) || T().fmtRegionList(r.location || {});
  $("tourSub").textContent = [a.icon + " " + a.label, round ? "↻ Rundtour" : "", place].filter(Boolean).join(" · ");
  let st = r.stats || {};
  if (st.distance_m == null && coords.length) st = { ...st, ...T().computeStats(coords) };
  const dur = T().fmtDurationHM(st.duration_h, st.duration_min);
  $("tourStats").innerHTML = `<div class="stats">
    <div><b>${fmtKm(st.distance_m)}</b><span>Länge</span></div>
    <div><b>↑ ${st.ascent_m != null ? Math.round(st.ascent_m) : "?"} m</b><span>↓ ${st.descent_m != null ? Math.round(st.descent_m) : "?"} m</span></div>
    <div><b>${escapeHtml(dur || "?")}</b><span>Dauer</span></div>
  </div>`;
}

function renderNote() {
  // fehlende Offline-Karten entlang der Route
  const names = tilesAlongLine(cur.coords.filter((_, i) => i % 5 === 0 || i === cur.coords.length - 1));
  const man = getManifest();
  const missing = names.filter(n => !isInstalled(n) && (!man || (man.tiles && man.tiles[n])));
  const notes = [];
  if (cur.data.dropped) notes.push(`<div class="note">${cur.data.dropped} Bild(er) waren beschädigt und wurden weggelassen.</div>`);
  if (missing.length) {
    notes.push(`<div class="note warn-box">Für diese Tour fehlt die Offline-Karte ${missing.map(n =>
      `<button type="button" class="chip-btn" data-tile="${n}">${n} laden</button>`).join(" ")}</div>`);
  }
  const c = cur.check;
  if (c && !c.hidden) {
    const nWarn = c.findings.filter(f => f.level === "warn").length;
    const text = c.error ? "Aktualitätsprüfung nicht möglich."
      : nWarn === 1 ? "Aktualitätsprüfung: 1 Hinweis auf Änderungen."
      : nWarn ? `Aktualitätsprüfung: ${nWarn} Hinweise auf Änderungen.`
      : c.findings.length ? "Aktualitätsprüfung: keine groben Änderungen, mit Anmerkungen."
      : "Aktualitätsprüfung: keine groben Änderungen.";
    notes.push(`<div class="note ${nWarn || c.error ? "warn-box" : ""}"><span>${text}</span> <button type="button" class="chip-btn" data-check="show">Details</button> <button type="button" class="chip-btn" data-check="hide">Ausblenden</button></div>`);
  }
  $("tourNote").innerHTML = notes.join("");
}

function renderActions() {
  const d = cur.data;
  const btns = [];
  if (d.saved) btns.push(`<button class="btn" data-act="share" type="button">Teilen</button>`);
  else btns.push(`<button class="btn" data-act="save" type="button">Herunterladen</button>`);
  const navigating = ctx.nav && ctx.nav.navigatedTour() === d;
  btns.push(`<button class="btn primary" data-act="nav" type="button">${navigating ? "Zur Navigation" : "Navigieren"}</button>`);
  btns.push(`<button class="btn" data-act="more" type="button">Mehr …</button>`);
  $("tourActions").innerHTML = btns.join("");
}

function renderOverview() {
  const { data, coords } = cur;
  const r = data.route;
  const out = [];
  const diff = r.difficulty || {}, rt = diff.ratings || {};
  if (Object.values(rt).some(v => v > 0) || (diff.text || "").trim()) {
    const row = (l, v) => `<div class="rating-row"><span>${l}</span><span class="stars">${stars(v)}</span><span class="val">${v > 0 ? v + " / 5" : "?"}</span></div>`;
    out.push(`<section class="tv-sec"><h3>Schwierigkeit</h3>${row("Schwierigkeit", rt.overall)}${row("Technik", rt.technique)}${row("Kondition", rt.condition)}
      ${(diff.text || "").trim() ? `<p class="rating-note">${escapeHtml(diff.text)}</p>` : ""}</section>`);
  }
  const hasEle = coords.some(c => c.length >= 3 && isFinite(c[2]));
  const segs = r.tag_segments || [];
  const hasWays = segs.length && window.AndromedaWayStats;
  if (hasEle || hasWays) {
    out.push(`<div class="extra-btns">${hasEle ? `<button class="btn" data-sub="elev" type="button">Höhenprofil</button>` : ""}${
      hasWays ? `<button class="btn" data-sub="ways" type="button">Wege &amp; Untergrund</button>` : ""}</div>`);
  }
  const loc = r.location || {};
  const round = T().isRoundtripGeometry(data.geometry);
  const rows = [];
  if (round) rows.push(["Tourtyp", "↻ Rundtour"]);
  if (r.roadbike === true) rows.push(["Eignung", "🚴 Rennradtauglich"]);
  const seq = T().fmtPlaceSequence(loc, round), reg = T().fmtRegionList(loc), land = T().fmtCountryList(loc);
  if (seq) rows.push(["Ort", seq]);
  if (reg) rows.push(["Region", reg]);
  if (land) rows.push(["Land", land]);
  // Empfohlene Monate: nur eine Empfehlung, zurückhaltend dargestellt
  const months = T().fmtMonths ? T().fmtMonths(r.months, uiLang()) : "";
  if (months) rows.push(["Empfohlen", months]);
  if (data.manifest.created) {
    const dt = new Date(data.manifest.created);
    if (!isNaN(dt)) rows.push(["Erstellt", dt.toLocaleDateString(uiLocale(), { year: "numeric", month: "long", day: "numeric" })]);
  }
  if (rows.length) out.push(`<section class="tv-sec"><h3>Routenverlauf</h3>${rows.map(([l, v]) =>
    `<div class="loc-row"><span>${l}</span><span${l === "Empfohlen" ? " data-no-i18n" : ""}>${escapeHtml(v)}</span></div>`).join("")}${
    months ? `<p class="tv-note">Nur eine Empfehlung, Schnee und Verhältnisse unterscheiden sich von Jahr zu Jahr.</p>` : ""}</section>`);
  if ((data.description || "").trim()) {
    out.push(`<section class="tv-sec"><h3>Beschreibung</h3><div class="description">${T().renderMarkdown(data.description)}</div></section>`);
  }
  if (!out.length) out.push(`<p class="muted">Keine weiteren Details in diesem TourPack.</p>`);
  $("tourTab-overview").innerHTML = out.join("");
}

/* Höhenprofil bzw. Wege & Untergrund allein im Panel (Pfeil zurück) */
let unSubBack = null;
function openSub(which) {
  if (!cur) return;
  cur.sub = which;
  $("tourPanel").classList.add("sub-open");
  $("tourSubView").hidden = false;
  $("tourSubTitle").textContent = which === "elev" ? "Höhenprofil" : "Wege & Untergrund";
  $("tourSubBody").innerHTML = which === "elev"
    ? `<div class="plan-elev"><div class="elev-wrap"><canvas id="tourElevChart"></canvas><div id="tourElevTip" class="elev-tip"></div></div>
        <div id="tourElevLegend" class="slope-legend"></div></div>`
    : `<div class="plan-ways" id="tourWays">${window.AndromedaWayStats.renderHtml(cur.data.route.tag_segments || [])}</div>`;
  if (!unSubBack) unSubBack = ctx.pushBack(closeSub);
  $("tourPanel").classList.remove("collapsed");
  $("tourBody").scrollTop = 0;
  if (which === "elev") drawElev();
}
function closeSub() {
  if (unSubBack) { const u = unSubBack; unSubBack = null; u(); }
  $("tourPanel").classList.remove("sub-open");
  $("tourSubView").hidden = true;
  $("tourSubBody").innerHTML = "";
  if (cur) {
    cur.sub = null;
    if (cur.hlCat) { cur.hlCat = null; const s = ctx.map.getSource("tour-hl"); if (s) s.setData(EMPTY); }
  }
}

function drawElev() {
  const E = window.AndromedaElevation;
  if (!E) return;
  const data = E.computeData(cur.coords);
  if (!data) return;
  cur.chartData = data;
  const grp = (TOUR_ACT[cur.data.route.type] || TOUR_ACT.hiking).group;
  requestAnimationFrame(() => {
    const cv = $("tourElevChart");
    if (!cv) return;
    cur.chart = E.drawChart(cv, data, grp);
    E.updateLegend($("tourElevLegend"), grp);
    if (!cv._bound) {
      cv._bound = true;
      E.bindHover({
        canvas: cv, tooltip: $("tourElevTip"),
        getData: () => cur && cur.chart,
        onRedraw: () => { if (cur) cur.chart = E.drawChart(cv, cur.chartData, grp); },
        onIndex: i => { const p = cur && cur.coords[i]; if (p) ctx.map.getSource("tour-hover").setData({ type: "Feature", geometry: { type: "Point", coordinates: [p[0], p[1]] }, properties: {} }); },
        onLeave: () => { const s = ctx.map.getSource("tour-hover"); if (s) s.setData(EMPTY); },
      });
    }
  });
}

function highlightCategory(catId, catName) {
  const W = window.AndromedaWayStats;
  const src = ctx.map.getSource("tour-hl");
  if (!W || !src) return;
  if (cur.hlCat === catId) { cur.hlCat = null; src.setData(EMPTY); markWays(); return; }
  const fn = catId.startsWith("wayStatsBlock") ? W.categorizeWayType
    : catId.startsWith("surfStatsBlock") ? W.categorizeSurface : W.categorizeSacScale;
  const lines = [];
  let c = null;
  for (const seg of cur.data.route.tag_segments || []) {
    const coords = seg.coords || [];
    if (fn(W.parseWayTags(seg.properties)) === catName) {
      if (c && coords.length) c.push(...coords.slice(1)); else c = coords.slice();
    } else if (c) { lines.push(c); c = null; }
  }
  if (c) lines.push(c);
  if (!lines.length) { toast("Keine Abschnitte in dieser Kategorie."); return; }
  cur.hlCat = catId;
  src.setData({ type: "FeatureCollection", features: lines.filter(l => l.length > 1).map(l => ({ type: "Feature", geometry: { type: "LineString", coordinates: l }, properties: {} })) });
  markWays();
}
function markWays() {
  document.querySelectorAll("#tourWays .stats-row").forEach(row => row.classList.toggle("active", row.dataset.catId === cur.hlCat));
}

function renderWaypoints() {
  const wps = cur.data.route.waypoints || [];
  $("tourTab-waypoints").innerHTML = wps.length ? `<ul class="tv-wps">${wps.map((wp, i) => {
    const n = (wp.images || []).length;
    return `<li data-wp="${i}"><span class="num">${i + 1}</span><span class="grow">${escapeHtml(wp.name || "Wegpunkt")}${wp.note ? `<small>${escapeHtml(String(wp.note).slice(0, 90))}</small>` : ""}</span>${n ? `<span class="chip">${n} 📷</span>` : ""}</li>`;
  }).join("")}</ul>` : `<p class="muted tv-empty">Diese Tour hat keine Wegpunkte.</p>`;
}

async function renderImages() {
  const imgs = galleryItems();
  const el = $("tourTab-images");
  if (!imgs.length) { el.innerHTML = `<p class="muted tv-empty">Diese Tour hat keine Bilder.</p>`; return; }
  el.innerHTML = `<div class="tv-gallery">${imgs.map((it, i) => `<button type="button" class="tv-img" data-img="${i}"><span class="ph"></span>${it.caption ? `<small>${escapeHtml(it.caption)}</small>` : ""}</button>`).join("")}</div>`;
  const token = cur;
  for (let i = 0; i < imgs.length; i++) {
    const url = await cur.data.getImageURL(imgs[i].path);
    if (token !== cur) return;
    const b = el.querySelector(`[data-img="${i}"] .ph`);
    if (b && url) b.outerHTML = `<img src="${escapeHtml(url)}" alt="" loading="lazy">`;
    else if (b) b.textContent = "Bild fehlt";
  }
}
function galleryItems() {
  const seen = new Set(), out = [];
  for (const it of cur.data.route.images || []) {
    const p = it && typeof it === "object" ? it.path : it;
    if (p && !seen.has(p)) { seen.add(p); out.push({ path: p, caption: (it && it.caption) || "" }); }
  }
  return out;
}

function updateTabs() {
  const r = cur.data.route;
  const nWp = (r.waypoints || []).length, nImg = galleryItems().length;
  document.querySelectorAll("#tourTabs button").forEach(b => {
    const t = b.dataset.ttab;
    b.classList.toggle("active", t === cur.tab);
    b.textContent = t === "overview" ? "Überblick" : t === "waypoints" ? `Wegpunkte${nWp ? ` (${nWp})` : ""}` : `Bilder${nImg ? ` (${nImg})` : ""}`;
  });
  for (const t of ["overview", "waypoints", "images"]) $("tourTab-" + t).hidden = t !== cur.tab;
  if (cur.tab === "images" && !cur.imagesDone) { cur.imagesDone = true; renderImages(); }
}

/* ---------- Wegpunkt-Detail und Bildbetrachter ---------- */
async function waypointSheet(i) {
  const wp = (cur.data.route.waypoints || [])[i];
  if (!wp) return;
  // in die Mitte des sichtbaren Kartenteils über dem Panel
  if (isFinite(wp.lat) && isFinite(wp.lon)) {
    const P = $("tourPanel");
    const h = P.classList.contains("full") ? 0 : P.offsetHeight || 0;
    ctx.map.easeTo({ center: [wp.lon, wp.lat], offset: [0, -Math.round(h / 2)], duration: 400 });
  }
  const sub = [isFinite(wp.lat) ? `${(+wp.lat).toFixed(5)}, ${(+wp.lon).toFixed(5)}` : "", isFinite(wp.ele) && wp.ele != null ? `${Math.round(wp.ele)} m` : ""].filter(Boolean).join(" · ");
  const imgs = (wp.images || []).filter(Boolean);
  openSheet({
    title: `${i + 1}. ${wp.name || "Wegpunkt"}`,
    html: `<p class="muted">${escapeHtml(sub)}</p>
      ${wp.note ? `<p class="wp-note">${escapeHtml(wp.note)}</p>` : ""}
      ${imgs.length ? `<div class="tv-gallery" id="wpGallery">${imgs.map((_, k) => `<button type="button" class="tv-img" data-k="${k}"><span class="ph"></span></button>`).join("")}</div>` : ""}
      ${!wp.note && !imgs.length ? `<p class="muted">Keine Notiz und keine Bilder zu diesem Wegpunkt.</p>` : ""}`,
    actions: !isFinite(wp.lat) ? [] : ctx.nav && ctx.nav.isActive()
      ? [{ label: "Dorthin navigieren (Abstecher)", primary: true, onClick: () => { closeSheet(); ctx.nav.detourTo([+wp.lon, +wp.lat], wp.name || ""); } }]
      : [{ label: "Route dorthin planen", onClick: () => { closeSheet(); ctx.plan.routeTo([+wp.lon, +wp.lat], wp.name || ""); } }],
  });
  const items = [];
  for (let k = 0; k < imgs.length; k++) {
    const url = await cur.data.getImageURL(imgs[k]);
    items.push({ url, caption: wp.name || "" });
    const ph = document.querySelector(`#wpGallery [data-k="${k}"] .ph`);
    if (ph && url) ph.outerHTML = `<img src="${escapeHtml(url)}" alt="">`;
    else if (ph) ph.textContent = "Bild fehlt";
  }
  const g = $("wpGallery");
  if (g) g.addEventListener("click", e => {
    const b = e.target.closest("[data-k]");
    if (b) openLightbox(items.filter(x => x.url), Math.max(0, items.filter(x => x.url).indexOf(items[+b.dataset.k])));
  });
}

let lb = null;
function openLightbox(items, i) {
  if (!items.length) return;
  lb = { items, i };
  $("lightbox").hidden = false;
  showLb();
  lb.unBack = ctx.pushBack(closeLightbox);
}
function showLb() {
  const it = lb.items[lb.i];
  $("lightboxImg").src = it.url;
  $("lightboxCap").textContent = it.caption || "";
  $("lightboxPrev").hidden = lb.i === 0;
  $("lightboxNext").hidden = lb.i >= lb.items.length - 1;
}
function closeLightbox() {
  if (!lb) return;
  $("lightbox").hidden = true;
  $("lightboxImg").removeAttribute("src");
  const u = lb.unBack; lb = null;
  if (u) u();
}

/* ---------- Aktionen ---------- */
async function doSave() {
  const d = cur.data;
  if (!d.remote) return;
  const existing = findBySource(d.remote.host, d.remote.id) || (hasTour(d.id) ? { id: d.id } : null);
  const btn = document.querySelector('#tourActions [data-act="save"]');
  if (btn) btn.disabled = true;
  try {
    toast("Tour wird heruntergeladen …");
    const pack = await downloadTour(d.remote.id, (n, total) => { if (btn && total) btn.textContent = `${n}/${total} Bilder`; }, d.remote.host);
    if (existing && existing.id !== pack.id) await deleteTour(existing.id);
    const entry = await saveTour(pack, { host: d.remote.host, id: d.remote.id, version: d.remote.version });
    toast(pack.dropped ? `Heruntergeladen (${pack.dropped} Bild(er) weggelassen).` : "Heruntergeladen, zu finden unter Touren.", "success");
    try { localStorage.setItem("ae.toursSeg", "tours"); } catch {}
    await openSaved(entry.id, { replace: true });
  } catch (e) {
    toast("Herunterladen fehlgeschlagen: " + (e.message || e), "error");
    if (btn) { btn.disabled = false; btn.textContent = "Herunterladen"; }
  }
}

function fileName() {
  const t = ($("tourTitle").textContent || "tour").replace(/[^a-zA-Z0-9_\-äöüÄÖÜß ]+/g, "_").trim() || "tour";
  return t.slice(0, 80);
}

async function doShare() {
  try {
    const bytes = await exportTour(cur.data.id);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    const path = `${fileName()}.tourpack`;
    const w = await Filesystem.writeFile({ path, data: btoa(bin), directory: Directory.Cache });
    await Share.share({ title: $("tourTitle").textContent, files: [w.uri], dialogTitle: tx("TourPack teilen") });
  } catch (e) {
    if (!/cancel/i.test(String(e && e.message))) toast("Teilen nicht möglich: " + (e.message || e), "error");
  }
}

async function doGpx() {
  try {
    const name = $("tourTitle").textContent || "Tour";
    await shareGpx({ coords: cur.coords, waypoints: (cur.data.route.waypoints || []).filter(w => isFinite(w.lat) && isFinite(w.lon)).map(w => ({ lat: +w.lat, lon: +w.lon, name: w.name || "" })) }, name);
  } catch (e) {
    toast("GPX-Export nicht möglich: " + (e.message || e), "error");
  }
}

/* Navigation entlang der Tour (ohne Herunterladen). Tour älter als ein Jahr:
 * vorher die Aktualitätsprüfung anbieten (abschaltbar in den Einstellungen). */
function startNavigation({ skipAge = false, skipAlpine = false } = {}) {
  const d = cur.data;
  if (ctx.nav.navigatedTour() === d) { ctx.showTab("nav"); return; }
  // Alpine Tour (über T3, aus den Wegmerkmalen der Tour): vor dem Start hinweisen
  const alp = !skipAlpine && alpineInfo(d.route && Array.isArray(d.route.tag_segments) ? d.route.tag_segments : []);
  if (alp) { alpineSheet(alp, { onNavigate: () => startNavigation({ skipAge, skipAlpine: true }) }); return; }
  const age = tourAgeDays(d);
  if (!skipAge && !cur.check && getSettings().tourAgeWarn !== false && age != null && age > AGE_WARN_DAYS) {
    const dt = tourDate(d).toLocaleDateString(uiLocale(), { year: "numeric", month: "long", day: "numeric" });
    openSheet({
      title: "Ältere Tour",
      html: `<p>Diese Tour stammt vom ${escapeHtml(dt)} und ist älter als ein Jahr. Wege können sich seither geändert haben.</p>
        <p class="muted">Die Aktualitätsprüfung vergleicht die Tour mit dem Wegenetz der installierten Offline-Karte.</p>`,
      actions: [
        { label: "Ohne Prüfung navigieren", onClick: () => { closeSheet(); startNavigation({ skipAge: true, skipAlpine: true }); } },
        { label: "Auf Aktualität prüfen", primary: true, onClick: () => { closeSheet(); runCheck({ thenNav: true }); } },
      ],
    });
    return;
  }
  const r = d.route;
  const act = TOUR_ACT[r.type] || TOUR_ACT.hiking;
  const st = r.stats || {};
  const totalTime = (+st.duration_h || 0) * 3600 + (+st.duration_min || 0) * 60;
  const hints = window.AndromedaTurns ? window.AndromedaTurns.fromTourpack(r.turn_instructions) : [];
  ctx.nav.startNav({
    kind: "tour", title: $("tourTitle").textContent, group: act.group,
    planAct: r.type === "cycling" && r.roadbike ? "roadbike" : act.plan,
    coords: cur.coords, hints, totalTime: totalTime || null,
    waypoints: (r.waypoints || []).map(w => ({ name: w.name || "", lat: w.lat, lon: w.lon, note: w.note || "" })),
    tourData: d,
  });
}

/* Anfahrt zum Start mit Google Maps oder einer anderen Navi-App */
function directionsSheet() {
  const s = cur.coords[0];
  if (s) openDirections(s[0], s[1], $("tourTitle").textContent, "der Tour");
}

function toPlan() {
  const act = TOUR_ACT[cur.data.route.type] || TOUR_ACT.hiking;
  const plan = cur.data.route.type === "cycling" && cur.data.route.roadbike ? "roadbike" : act.plan;
  ctx.plan.importTrack(cur.coords, $("tourTitle").textContent, plan);
}

/* ---------- Aktualitätsprüfung ----------
 * Nachplanen mit Prüf-Einstellungen (core/tourcheck.js), Ergebnis nur im
 * Speicher: Hinweise im Panel und auf der Karte, bis die Tour geschlossen wird. */
function tourActivity() {
  const r = cur.data.route, act = TOUR_ACT[r.type] || TOUR_ACT.hiking;
  return r.type === "cycling" && r.roadbike ? "roadbike" : act.plan;
}

/* Kartenstand der Felder entlang der Tour */
function mapState() {
  const names = tilesAlongLine(cur.coords.filter((_, i) => i % 5 === 0 || i === cur.coords.length - 1));
  const inst = names.filter(isInstalled);
  const versions = inst.map(installedVersion).filter(Boolean).sort();
  return { versions, outdated: inst.filter(n => pkgStatus(n) === "update") };
}

function disclaimerHtml(ms) {
  const v = ms.versions.length ? ms.versions[0] : "";
  return `<p class="muted">Geprüft wird nur, ob die Tour zum Wegenetz der installierten Offline-Karte passt.${v ? ` Kartenstand: ${escapeHtml(v)}.` : ""}</p>
    <p class="muted">Die Offline-Karte gibt den OpenStreetMap-Stand zum Zeitpunkt ihres Downloads wieder. Ist dieser Stand veraltet, sagt die Prüfung über spätere Änderungen nichts aus. Sperren, Schäden oder der Zustand eines Weges vor Ort sind im Kartenmaterial oft nicht oder erst später erfasst.</p>`;
}

async function runCheck({ thenNav = false } = {}) {
  if (!cur || cur.coords.length < 2) return;
  const token = cur;
  const missing = missingForCheck(cur.coords);
  if (missing.length) {
    openSheet({
      title: "Auf Aktualität prüfen",
      html: `<p>Für die Prüfung ist die Offline-Karte entlang der ganzen Tour erforderlich.</p>
        <p>${missing.map(n => `<button type="button" class="chip-btn" data-tile="${n}">${n} laden</button>`).join(" ")}</p>`,
      actions: thenNav ? [{ label: "Ohne Prüfung navigieren", onClick: () => { closeSheet(); startNavigation({ skipAge: true, skipAlpine: true }); } }] : [],
    });
    $("sheetBody").querySelectorAll("[data-tile]").forEach(b => b.addEventListener("click", () => { closeSheet(); ctx.openTiles(b.dataset.tile); }));
    return;
  }
  let cancelled = false;
  const ms = mapState();
  openSheet({
    title: "Auf Aktualität prüfen",
    html: `<p id="checkProgress">Prüfroute wird berechnet …</p>${disclaimerHtml(ms)}`,
    actions: [{ label: "Abbrechen", onClick: () => { cancelled = true; closeSheet(); } }],
  });
  const progress = (part, parts, pass) => {
    const el = $("checkProgress");
    if (el) el.textContent = parts > 1 ? `Prüfroute wird berechnet, Abschnitt ${part} von ${parts}, Durchgang ${pass} …` : `Prüfroute wird berechnet, Durchgang ${pass} …`;
  };
  const activity = tourActivity();
  const kind = (ACTIVITIES[activity] || {}).kind || "foot";
  const origSegs = cur.data.route.tag_segments || [];
  let result;
  try {
    const r = await planCheckRoute(cur.coords, origSegs, activity, { onProgress: progress, cancelled: () => cancelled || cur !== token });
    result = compareRoutes({ orig: cur.coords, origSegs, neu: r.coords, newSegs: r.segs, kind, straightCount: r.straightCount });
    result.route = r.coords;
  } catch (e) {
    if (cancelled || cur !== token) return;
    result = { findings: [], lines: [], error: String((e && e.message) || e) };
  }
  if (cancelled || cur !== token) return;
  result.ms = ms;
  cur.check = result;
  drawCheck();
  renderNote();
  checkSheet({ thenNav });
}

function drawCheck() {
  const map = ctx.map;
  (cur.checkMarkers || []).forEach(m => m.remove());
  cur.checkMarkers = [];
  const c = cur.check;
  const src = map.getSource("tour-check");
  if (!c || c.hidden) { if (src) src.setData(EMPTY); return; }
  if (src) src.setData({ type: "FeatureCollection", features: c.lines });
  c.findings.forEach((f, i) => {
    if (!f.at) return;
    cur.checkMarkers.push(marker([f.at[0], f.at[1]], "chk" + (f.level === "warn" ? " warn" : ""), String(i + 1), f.text, () => findingSheet(i)));
  });
}

function showFinding(f) {
  if (f && f.coords && f.coords.length) {
    const h = $("tourPanel").offsetHeight || 300;
    fitCoords(ctx.map, f.coords, { top: 70, left: 40, right: 60, bottom: h + 24 });
  }
}

function findingSheet(i) {
  const f = cur && cur.check && cur.check.findings[i];
  if (!f) return;
  showFinding(f);
  openSheet({
    title: f.text,
    html: f.detail ? `<p>${escapeHtml(f.detail)}</p>` : "",
    actions: [{ label: "Alle Ergebnisse", onClick: () => checkSheet() }],
  });
}

function checkSheet({ thenNav = false } = {}) {
  const c = cur && cur.check;
  if (!c) return;
  const ms = c.ms || mapState();
  const rows = c.findings.map((f, i) => `<li class="check-row ${f.level}">
      <span class="num">${i + 1}</span>
      <span class="grow"><b>${escapeHtml(f.text)}</b>${f.detail ? `<small>${escapeHtml(f.detail)}</small>` : ""}</span>
      ${f.coords ? `<button type="button" class="chip-btn" data-show="${i}">Zeigen</button>` : ""}</li>`).join("");
  const head = c.error
    ? `<p>Die Prüfroute ließ sich nicht berechnen.</p><p class="muted">${escapeHtml(c.error)}</p>`
    : c.findings.length ? `<ul class="check-list">${rows}</ul>`
    : `<p>Keine groben Änderungen gefunden. Verlauf, gesperrte Wege und SAC-Einstufung stimmen mit dem Kartenstand überein.</p>`;
  const outdated = ms.outdated.length
    ? `<div class="note warn-box"><p>Für folgende Gebiete gibt es eine neuere Offline-Karte. Eine Aktualisierung vor der Prüfung ist empfehlenswert.</p>${ms.outdated.map(n => `<button type="button" class="chip-btn" data-tile="${n}">${n}</button>`).join(" ")}</div>` : "";
  openSheet({
    title: "Aktualitätsprüfung",
    html: `${head}${outdated}${disclaimerHtml(ms)}`,
    actions: thenNav
      ? [{ label: "Schließen", onClick: closeSheet }, { label: "Navigieren", primary: true, onClick: () => { closeSheet(); startNavigation({ skipAge: true, skipAlpine: true }); } }]
      : [{ label: "Schließen", primary: true, onClick: closeSheet }],
  });
  const body = $("sheetBody");
  body.querySelectorAll("[data-show]").forEach(b => b.addEventListener("click", () => { closeSheet(); showFinding(c.findings[+b.dataset.show]); }));
  body.querySelectorAll("[data-tile]").forEach(b => b.addEventListener("click", () => { closeSheet(); ctx.openTiles(b.dataset.tile); }));
}

function moreSheet() {
  const d = cur.data;
  const item = (act, icon, label, danger) => `<button type="button" class="menu-item${danger ? " danger" : ""}" data-m="${act}"><span>${icon}</span>${label}</button>`;
  openSheet({
    title: $("tourTitle").textContent,
    html: `<div class="menu-list">
      ${item("dir", "🚗", "Anfahrt zum Start")}
      ${item("plan", "✎", "Im Planer öffnen")}
      ${item("check", "🔍", "Auf Aktualität prüfen")}
      ${item("gpx", "⤓", "Als GPX exportieren")}
      ${d.saved ? item("rename", "Aa", "Umbenennen") : ""}
      ${d.saved && foldersOn() ? item("folder", "📁", "In Ordner verschieben") : ""}
      ${d.remote || (d.entry && d.entry.source && d.entry.source.id) ? item("web", "🌐", "Auf der Website ansehen") : ""}
      ${d.saved ? item("delete", "🗑", "Tour löschen", true) : ""}
    </div>`,
  });
  $("sheetBody").querySelectorAll("[data-m]").forEach(b => b.addEventListener("click", () => {
    const m = b.dataset.m;
    if (m === "gpx") { closeSheet(); doGpx(); }
    else if (m === "rename") rename();
    else if (m === "web") { closeSheet(); window.open(d.remote ? tourWebUrl(d.remote.id, d.remote.host) : tourWebUrl(d.entry.source.id, d.entry.source.host), "_blank"); }
    else if (m === "plan") { closeSheet(); toPlan(); }
    else if (m === "check") { closeSheet(); runCheck(); }
    else if (m === "folder") moveSheet("tours", d.id);
    else if (m === "dir") directionsSheet();
    else if (m === "delete") confirmDelete();
  }));
}

function rename() {
  openSheet({
    title: "Umbenennen",
    html: `<label class="field"><span>Name</span><input type="text" id="tourRename" maxlength="120" value="${escapeHtml($("tourTitle").textContent)}"></label>`,
    actions: [{ label: "Übernehmen", primary: true, onClick: () => {
      const v = ($("tourRename").value || "").trim();
      if (v) { renameTour(cur.data.id, v); cur.data.entry.title = v; renderHead(); }
      closeSheet();
    } }],
  });
  setTimeout(() => { const i = $("tourRename"); if (i) { i.focus(); i.select(); } }, 50);
}

function confirmDelete() {
  openSheet({
    title: "Tour löschen?",
    html: `<p>„${escapeHtml($("tourTitle").textContent)}“ wird mit allen Bildern gelöscht.</p>`,
    actions: [
      { label: "Abbrechen", onClick: moreSheet },
      { label: "Löschen", danger: true, onClick: async () => { closeSheet(); await deleteTour(cur.data.id); toast("Tour gelöscht."); close(); } },
    ],
  });
}

/* ---------- Öffnen/Schließen ---------- */
async function show(data) {
  if (cur) clearMap();
  const coords = T().extractLineCoords(data.geometry);
  closeSub();
  cur = { data, coords, markers: [], tab: "overview", sub: null, hlCat: null, imagesDone: false };
  if (ctx.activeTab() !== "tour") {
    returnTab = ctx.activeTab();
    ctx.showTab("tour");
  }
  $("tourPanel").classList.remove("collapsed", "full");
  $("tourBody").scrollTop = 0;
  renderHead();
  renderNote();
  renderActions();
  renderOverview();
  renderWaypoints();
  updateTabs();
  const token = cur;
  onMapReady(ctx.map, () => { if (cur === token) drawMap(); });
  if (!unBack) unBack = ctx.pushBack(() => { unBack = null; close(); });
}

export async function openSaved(id, { replace = false } = {}) {
  try {
    const data = await loadTour(id);
    if (replace && cur) cur.markers.forEach(m => m.remove());
    await show(data);
  } catch (e) {
    toast("Tour lässt sich nicht öffnen: " + (e.message || e), "error");
  }
}

/* Vorschau einer Tour vom Tourhoster; ist sie schon gespeichert, die lokale Kopie */
export async function openRemote(meta) {
  const saved = findBySource(meta.host, meta.id);
  if (saved && (!meta.version || !saved.source.version || saved.source.version >= meta.version)) return openSaved(saved.id);
  try {
    toast("Tour wird geladen …");
    const data = await fetchTour(meta.id, meta);
    data.remote.host = meta.host || data.remote.host;
    await show(data);
    if (saved) toast("Am Tourhoster gibt es eine neuere Version. „Herunterladen“ ersetzt die gespeicherte Kopie.");
  } catch (e) {
    toast("Tour lässt sich nicht laden: " + (e.message || e), "error");
  }
}

/* Bereinigtes TourPack aus einer Datei: gleich speichern und öffnen */
export async function openPack(pack, fileName) {
  const exists = hasTour(pack.id);
  const go = async () => {
    try {
      const entry = await saveTour(pack, { file: fileName || "" });
      toast(exists ? "Tour aktualisiert." : "Tour gespeichert, zu finden unter Touren.", "success");
      try { localStorage.setItem("ae.toursSeg", "tours"); } catch {}
      await openSaved(entry.id);
    } catch (e) { toast("Speichern fehlgeschlagen: " + (e.message || e), "error"); }
  };
  if (!exists) return go();
  openSheet({
    title: "Tour schon vorhanden",
    html: `<p>„${escapeHtml(pack.manifest.title || pack.route.title || pack.id)}“ ist schon gespeichert. Durch diese Datei ersetzen?</p>`,
    actions: [
      { label: "Vorhandene öffnen", onClick: () => { closeSheet(); openSaved(pack.id); } },
      { label: "Ersetzen", primary: true, onClick: () => { closeSheet(); go(); } },
    ],
  });
}

/* Schon geladene Tour wieder zeigen (z. B. „Info“ aus der Navigation) */
export async function openData(data, { waypoint = null } = {}) {
  if (cur && cur.data === data && ctx.activeTab() === "tour") { if (waypoint != null) waypointSheet(waypoint); return; }
  await show(data);
  if (waypoint != null) setTimeout(() => waypointSheet(waypoint), 300);
}

export function close() {
  let back = returnTab === "tour" ? "tours" : returnTab;
  if (back === "nav" && !(ctx.nav && ctx.nav.isActive())) back = "tours";
  if (ctx.activeTab() === "tour") ctx.showTab(back);
}

/* von main.js bei jedem Bereichswechsel */
export function onTab(tab) {
  if (tab === "tour" || !cur) return;
  clearMap();
  closeLightbox();
  cur = null;
  if (unBack) { const u = unBack; unBack = null; u(); }
}

export function initTourView(c) {
  ctx = c;
  $("tourBack").addEventListener("click", close);
  // Panel in drei Stufen: eingeklappt, normal, ganz offen (Karte verdeckt, zum Lesen)
  const P = $("tourPanel");
  const setStage = st => {
    P.classList.toggle("collapsed", st === "collapsed");
    P.classList.toggle("full", st === "full");
  };
  const stage = () => (P.classList.contains("full") ? "full" : P.classList.contains("collapsed") ? "collapsed" : "normal");
  $("tourToggle").addEventListener("click", () => setStage(stage() === "normal" ? "collapsed" : "normal"));
  // am Kopf wischen: hoch = eine Stufe größer, runter = eine Stufe kleiner
  let sy = null;
  $("tourHead").addEventListener("pointerdown", e => {
    if (e.target.closest("button:not(#tourToggle)")) return;
    sy = e.clientY;
    try { $("tourHead").setPointerCapture(e.pointerId); } catch {}
  });
  // schon beim Ziehen entscheiden (pointerup kommt bei Textauswahl u. Ä. nicht immer)
  $("tourHead").addEventListener("pointermove", e => {
    if (sy == null) return;
    const dy = e.clientY - sy;
    if (Math.abs(dy) < 40) return;
    sy = null;
    const st = stage();
    if (dy < 0) setStage(st === "collapsed" ? "normal" : "full");
    else setStage(st === "full" ? "normal" : "collapsed");
  });
  const endSwipe = () => { sy = null; };
  $("tourHead").addEventListener("pointerup", endSwipe);
  $("tourHead").addEventListener("pointercancel", endSwipe);
  $("tourTabs").addEventListener("click", e => {
    const b = e.target.closest("[data-ttab]");
    if (!b || !cur) return;
    cur.tab = b.dataset.ttab;
    updateTabs();
  });
  $("tourTab-overview").addEventListener("click", e => {
    const d = e.target.closest("[data-sub]");
    if (d) openSub(d.dataset.sub);
  });
  $("tourSubBack").addEventListener("click", closeSub);
  $("tourSubBody").addEventListener("click", e => {
    const row = e.target.closest(".stats-row");
    if (row) highlightCategory(row.dataset.catId, row.dataset.catName);
  });
  $("tourTab-waypoints").addEventListener("click", e => {
    const li = e.target.closest("[data-wp]");
    if (li) waypointSheet(+li.dataset.wp);
  });
  $("tourTab-images").addEventListener("click", async e => {
    const b = e.target.closest("[data-img]");
    if (!b) return;
    const all = galleryItems();
    const items = [];
    for (const it of all) items.push({ url: await cur.data.getImageURL(it.path), caption: it.caption });
    const ok = items.filter(x => x.url);
    openLightbox(ok, Math.max(0, ok.indexOf(items[+b.dataset.img])));
  });
  $("tourNote").addEventListener("click", e => {
    const b = e.target.closest("[data-tile]");
    if (b) ctx.openTiles(b.dataset.tile);
    const c = e.target.closest("[data-check]");
    if (c && cur && cur.check) {
      if (c.dataset.check === "show") checkSheet();
      else { cur.check.hidden = true; drawCheck(); renderNote(); }
    }
  });
  $("tourActions").addEventListener("click", e => {
    const b = e.target.closest("[data-act]");
    if (!b || !cur) return;
    const a = b.dataset.act;
    if (a === "save") doSave();
    else if (a === "share") doShare();
    else if (a === "more") moreSheet();
    else if (a === "nav") startNavigation();

  });
  // direkt unter <body>: sonst liegt das Foto unter einem offenen Fenster (Wegpunkt)
  document.body.appendChild($("lightbox"));
  $("lightboxClose").addEventListener("click", closeLightbox);
  $("lightboxPrev").addEventListener("click", () => { if (lb && lb.i > 0) { lb.i--; showLb(); } });
  $("lightboxNext").addEventListener("click", () => { if (lb && lb.i < lb.items.length - 1) { lb.i++; showLb(); } });
  // Wischen im Bildbetrachter
  let sx = null;
  $("lightbox").addEventListener("pointerdown", e => { sx = e.clientX; });
  $("lightbox").addEventListener("pointerup", e => {
    if (sx == null || !lb) return;
    const dx = e.clientX - sx; sx = null;
    if (dx < -50 && lb.i < lb.items.length - 1) { lb.i++; showLb(); }
    else if (dx > 50 && lb.i > 0) { lb.i--; showLb(); }
  });
  onPackagesChange(() => { if (cur) renderNote(); });
}
