/* TourPack-Viewer (vorher eingebettet in tourpack-viewer.html; ausgelagert,
 * damit die Seite eine strenge Content-Security-Policy haben kann) */
"use strict";

/* ============================================================
 * Aliase auf Shared-Module
 * ============================================================ */
const { $, $$, escapeHtml, escapeXml, fmtDistance } = AndromedaUtils;
const {
  extractLineCoords, isRoundtripGeometry, computeStats, fmtDurationHM,
  migrateRoute, fmtPlaceSequence, fmtRegionList, fmtCountryList, renderMarkdown,
} = AndromedaTour;
const ACTIVITY_LABELS = {
  hiking: "Wanderung", cycling: "Radtour", running: "Lauf",
};

const ARROW_SIZE = 24;
const HANDLER_URL = (window.Andromeda && Andromeda.TOURPACK_HANDLER_URL)
  || "http://localhost:8081";
const TOURPACK_MIMETYPE = "application/vnd.andromedaexplorer+zip";

/* ============================================================
 * State
 * ============================================================ */
const app = {
  map: null,
  openedViaUrl: false,
  baseLayers: {},
  overlayLayers: {},
  activeBaseLayer: null,
  activeBaseKey: "osm",
  activeOverlays: { hiking: false, cycling: false },

  routeLayer: null,
  arrowLayer: null,
  markerLayer: null,
  highlightLayer: null,
  activeHighlightCat: null,
  elevationHoverMarker: null,

  userMarker: null,
  userAccuracyCircle: null,
  userWatchId: null,
  geoActive: false,
  firstFix: true,

  currentData: null,
  imageURLs: [],          // nur Blob-URLs (ZIP-Modus); im Server-Modus leer
  sourceMode: null,       // "zip" | "server" | "gpx"
  serverRouteId: null,    // nur im Server-Modus gesetzt

  routeColor: "#2a6fbf",
  routeOpacity: 0.9,
  showArrows: true,

  elevationData: null,
  elevationOpen: false,

  activeWaypoint: null,

  isMobile: false,
};

/* Höhenprofil-Panel und Wege-Hervorhebung (gemeinsame Module) */
const elevPanel = AndromedaElevation.createPanel({
  state: app,
  getMap: () => app.map,
});
const wayHighlight = AndromedaWayStats.createHighlighter({
  getMap: () => app.map,
  getLayer: () => app.highlightLayer,
  getSegments: () => app.currentData && app.currentData.tagSegments,
  getColor: () => app.routeColor,
});

/* Anfahrt-Dialog zum ersten Punkt der Tour */
function openDirections() {
  if (!app.currentData) { toast("Keine Tour geladen.", "error"); return; }
  const coords = extractLineCoords(app.currentData.geometry);
  let start = coords.length && coords[0].length >= 2 ? coords[0] : null;
  const cc = app.currentData.route.center_coord;
  if (!start && Array.isArray(cc) && cc.length >= 2) start = cc;
  if (!start) { toast(t("dir.noStart"), "error"); return; }
  AndromedaDirections.open(start[1], start[0]);
}

/* ============================================================
 * Ladebildschirm
 * ============================================================ */
function showLoading(text) {
  const el = $("loadingOverlay");
  if (!el) return;
  if (text) {
    const t = el.querySelector(".loading-text");
    if (t) t.textContent = text;
  }
  el.classList.remove("hidden");
}
function hideLoading() {
  const el = $("loadingOverlay");
  if (el) el.classList.add("hidden");
}

/* ============================================================
 * Mobile-Detection
 * ============================================================ */
function detectMobile() {
  const was = app.isMobile;
  app.isMobile = window.matchMedia("(max-width: 900px)").matches;
  if (was !== app.isMobile) {
    $("sidebar").classList.remove("show");
  }
}

/* ============================================================
 * Karte initialisieren (via AndromedaMap)
 * ============================================================ */
function initMap() {
  if (app.map) return;

  app.map = AndromedaMap.createMap("map", [47.5, 11.0], 8);

  const { baseLayers, overlayLayers } = AndromedaMap.createLayers();
  app.baseLayers = baseLayers;
  app.overlayLayers = overlayLayers;

  // Basislayer OSM aktiv schalten
  app.activeBaseLayer = app.baseLayers.osm;
  app.activeBaseLayer.addTo(app.map);
  app.activeBaseKey = "osm";

  // Layer-Picker binden
  AndromedaMap.bindLayerPicker(
    app.map, app.baseLayers, app.overlayLayers, app
  );

  // Fokus- und Fullscreen-Control
  AndromedaMap.addFocusControl(app.map, () => {
    if (!app.currentData) return [];
    const coords = extractLineCoords(app.currentData.geometry);
    return coords.map(c => [c[1], c[0]]);
  });
  AndromedaMap.addFullscreenControl(app.map, $("mapWrap"));

  AndromedaMap.bindSaveView(app.map);

  // Ebenen für Route/Arrows/Wegpunkte/Highlight
  app.arrowLayer = L.layerGroup().addTo(app.map);
  app.markerLayer = L.layerGroup().addTo(app.map);
  app.highlightLayer = L.layerGroup().addTo(app.map);
  AndromedaMap.onZoomDebounced(app.map, renderMapArrowsOnly);

  // Fullscreen-Resize
  document.addEventListener("fullscreenchange", () => {
    if (app.map) setTimeout(() => app.map.invalidateSize(), 250);
  });

  requestAnimationFrame(() => { if (app.map) app.map.invalidateSize(); });
  setTimeout(() => { if (app.map) app.map.invalidateSize(); }, 250);
}

/* ============================================================
 * Geometrie-Helfer
 * ============================================================ */
/* Prüft, ob die Geometrie eine Rundtour beschreibt. Verwendet dieselben
   Randbedingungen wie der TourPack-Handler (_detect_roundtrip). */
/* ============================================================
 * Status / Controls ein-/ausschalten
 * ============================================================ */
function setStatus(msg, loading) {
  $("status").innerHTML = loading
    ? `<span class="spinner"></span>${escapeHtml(msg)}`
    : escapeHtml(msg);
}

function setControlsEnabled(enabled) {
  $("elevBtn").disabled = !enabled;
  $("elevBtnM").disabled = !enabled;
  $("printBtn").disabled = !enabled;
  $("printBtnM").disabled = !enabled;
  $("navBtn").disabled = !enabled;
  const navBtnM = $("navBtnM");
  if (navBtnM) navBtnM.disabled = !enabled;
  const gpx = $("gpxBtn");
  if (gpx) gpx.disabled = !enabled;
  const gpxM = $("gpxBtnM");
  if (gpxM) gpxM.disabled = !enabled;

  const dl = $("downloadBtn");
  if (dl) {
    dl.disabled = !enabled || app.sourceMode === "gpx";
    const span = dl.querySelector(".lbl-full");
    if (span) span.textContent = app.sourceMode === "gpx" ? "GPX herunterladen" : "TourPack herunterladen";
  }
  const dlM = $("downloadBtnM");
  if (dlM) {
    dlM.disabled = !enabled || app.sourceMode === "gpx";
    dlM.textContent = app.sourceMode === "gpx" ? "GPX herunterladen" : "TourPack herunterladen";
  }

  $("directionsBtn").disabled = !enabled;
  $("directionsBtnM").disabled = !enabled;

  const actionsBlock = $("overviewActions");
  if (actionsBlock) actionsBlock.classList.toggle("hidden", !enabled);
  $$(".route-color-input").forEach(el => el.disabled = !enabled);
  $$(".route-opacity-input").forEach(el => el.disabled = !enabled);
  $$(".show-arrows-input").forEach(el => el.disabled = !enabled);
  $("displaySettings").classList.toggle("disabled", !enabled);
}

/* ============================================================
 * Route-Darstellung
 * ============================================================ */
function setRouteColor(v) {
  app.routeColor = v;
  $$(".route-color-input").forEach(el => el.value = v);
  updateRouteStyle();
}
function setRouteOpacity(v) {
  app.routeOpacity = v;
  $$(".route-opacity-input").forEach(el => el.value = v);
  $$(".route-opacity-value").forEach(el => {
    el.textContent = Math.round(v * 100) + " %";
  });
  updateRouteStyle();
}
function setShowArrows(v) {
  app.showArrows = v;
  $$(".show-arrows-input").forEach(el => el.checked = v);
  renderMapArrowsOnly();
}
function updateRouteStyle() {
  if (app.routeLayer) {
    app.routeLayer.setStyle({ color: app.routeColor, opacity: app.routeOpacity });
  }
}

/* ============================================================
 * TourPack laden (ZIP)
 * ============================================================ */
async function loadFromZipFile(file) {
  cleanup();
  setStatus(`Lese ${file.name} …`, true);
  showLoadingPlaceholder();

  let zip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch (e) {
    alert("Keine gültige ZIP/TourPack-Datei:\n" + e.message);
    setStatus("Fehler beim Lesen der Datei.");
    return;
  }

  let manifest = {}, route = {}, geometry = { type: "FeatureCollection", features: [] };
  try {
    const mf = zip.file("manifest.json");
    if (mf) manifest = JSON.parse(await mf.async("string"));

    if (manifest.format && manifest.format !== "andromedaexplorer") {
      if (!confirm(`Format „${manifest.format}" statt „andromedaexplorer". Trotzdem versuchen?`)) {
        setStatus("Abgebrochen.");
        return;
      }
    }

    const rf = zip.file("route.json");
    if (rf) route = JSON.parse(await rf.async("string"));

    const geomName = route.geometry_file || "geometry.geojson";
    const gf = zip.file(geomName);
    if (gf) geometry = JSON.parse(await gf.async("string"));
  } catch (e) {
    alert("Fehler beim Parsen der JSON-Dateien:\n" + e.message);
    setStatus("Fehler beim Parsen.");
    return;
  }

  let description = "";
  if (route.description) {
    if (typeof route.description === "string") {
      description = route.description;
    } else if (route.description.file) {
      const df = zip.file(route.description.file);
      if (df) description = await df.async("string");
    }
  }

  const imageCache = new Map();
  async function getImageURL(path) {
    if (imageCache.has(path)) return imageCache.get(path);
    const f = zip.file(path);
    if (!f) { imageCache.set(path, null); return null; }
    const blob = await f.async("blob");
    const url = URL.createObjectURL(blob);
    imageCache.set(path, url);
    app.imageURLs.push(url);
    return url;
  }

  migrateRoute(route);

  app.sourceMode = "zip";
  app.serverRouteId = null;
  app.currentData = {
    manifest, route, geometry, description, getImageURL,
    sourceFile: file,
    sourceMode: "zip",
    serverRouteId: null,
    tagSegments: route.tag_segments || null
  };

  try {
    await renderAll();
    setStatus(`Geladen: ${file.name}`);
    setControlsEnabled(true);
    toast(`Geladen: ${file.name}`, "success");
  } catch (e) {
    console.error(e);
    alert("Fehler beim Anzeigen:\n" + e.message);
    setStatus("Fehler beim Anzeigen.");
  }
}

/* ============================================================
 * TourPack vom Server laden (Einzeldateien)
 * ============================================================ */
async function loadFromServer(routeId) {
  if (!routeId || !/^[a-zA-Z0-9_-]{1,64}$/.test(routeId)) {
    toast("Ungültige Tour-ID.", "error");
    return;
  }
  cleanup();
  setStatus(`Lade Tour ${routeId} …`, true);
  showLoadingPlaceholder();

  const base = `${HANDLER_URL}/tourpack/${encodeURIComponent(routeId)}`;

  async function fetchJson(name) {
    const res = await fetch(`${base}/${name}`, { credentials: "omit" });
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
    return await res.json();
  }
  async function fetchText(name) {
    const res = await fetch(`${base}/${name}`, { credentials: "omit" });
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
    return await res.text();
  }

  try {
    const manifest = await fetchJson("manifest.json");
    const route = await fetchJson("route.json");
    const geometry = await fetchJson("geometry.geojson");

    let description = "";
    try { description = await fetchText("description.md"); } catch (e) {}

    migrateRoute(route);

    function getImageURL(path) {
      if (!path) return null;
      return `${base}/${path}`;
    }

    app.sourceMode = "server";
    app.serverRouteId = routeId;
    app.currentData = {
      manifest, route, geometry, description,
      getImageURL,
      sourceFile: null,
      sourceMode: "server",
      serverRouteId: routeId,
      tagSegments: route.tag_segments || null
    };

    await renderAll();
    setStatus("");
    setControlsEnabled(true);
  } catch (e) {
    console.error(e);
    toast("Fehler beim Laden: " + e.message, "error");
    setStatus("Fehler beim Laden der Tour.");
  }
}

/* ============================================================
 * GPX-Datei laden
 * ============================================================ */
async function loadGpxFile(file) {
  cleanup();
  setStatus(`Lese ${file.name} …`, true);
  showLoadingPlaceholder();
  try {
    const gpx = AndromedaGpx.parse(await file.text());
    const { coords, tagSegments } = gpx;
    const trackName = gpx.trackName || file.name.replace(/\.gpx$/i, "");

    const features = [];
    if (coords.length) {
      features.push({ type: "Feature", properties: { role: "main" }, geometry: { type: "LineString", coordinates: coords } });
    }
    const geometry = { type: "FeatureCollection", features };

    const stats = computeStats(coords);
    const route = {
      id: "gpx_" + file.name,
      type: gpx.activity,
      title: trackName,
      stats,
      waypoints: [],
      images: [],
      tags: [],
      turn_instructions: AndromedaTurns.toTourpack(gpx.turnInstructions)
    };

    app.sourceMode = "gpx";
    app.serverRouteId = null;
    app.currentData = {
      manifest: {},
      route,
      geometry,
      description: "",
      getImageURL: async () => null,
      sourceFile: file,
      sourceMode: "gpx",
      serverRouteId: null,
      tagSegments: tagSegments.length > 0 ? tagSegments : null
    };

    await renderAll();
    setStatus(`Geladen: ${file.name}`);
    setControlsEnabled(true);
    toast(`GPX geladen: ${file.name}`, "success");
  } catch (e) {
    console.error(e);
    toast("Fehler beim GPX-Laden: " + e.message, "error");
    setStatus("Fehler beim Laden.");
  }
}

function showLoadingPlaceholder() {
  $("overviewContent").innerHTML = `
    <div class="placeholder">
      <div class="icon"><span class="spinner" style="width:36px;height:36px;border-width:3px;"></span></div>
      <p>Lade Tour …</p>
    </div>`;
  $("waypointList").innerHTML = "";
  $("gallery").innerHTML = "";
  $("galleryEmpty").classList.add("hidden");
}

/* ============================================================
 * Rendern
 * ============================================================ */
async function renderAll() {
  const { route, geometry, description, getImageURL } = app.currentData;
  const isRoundtrip = isRoundtripGeometry(geometry);
  renderHeader(route);
  renderOverview(route, description, isRoundtrip);
  renderBottomBar(route, isRoundtrip);
  initMap();
  renderMap(route, geometry);
  elevPanel.setCoords(extractLineCoords(geometry), route.type || "hiking");
  renderWaypointList(route);
  await renderGallery(route, getImageURL);
  updateTabCounts(route);
}

function renderHeader(route) {
  const displayTitle = route.title || "Unbenannte Tour";
  const titleEl = $("routeTitle");
  titleEl.textContent = displayTitle;
  titleEl.title = displayTitle;
  titleEl.dataset.fullTitle = displayTitle;
  document.title = displayTitle;
  const actKey = route.type || "hiking";
  const badge = $("activityBadge");
  badge.textContent = ACTIVITY_LABELS[actKey] || actKey;
  badge.classList.remove("hidden");
}

function renderOverview(route, description, isRoundtrip) {
  const container = $("overviewContent");
  container.innerHTML = '<div id="mobileStats"></div>';
  renderMobileStats(route);

  // Erstellungsdatum aus der manifest.json (nur bei TourPacks)
  const manifest = (app.currentData && app.currentData.manifest) || {};
  if (manifest.created) {
    const d = new Date(manifest.created);
    if (!isNaN(d)) {
      const dateStr = d.toLocaleDateString(AndromedaI18n.locale(), {
        year: 'numeric', month: 'long', day: 'numeric'
      });
      const dateEl = document.createElement("div");
      dateEl.style.cssText = "font-size: 13px; color: var(--text-muted); margin-bottom: 20px;";
      dateEl.innerHTML = `Erstellt am <span style="color: var(--text); font-weight: 500;">${escapeHtml(dateStr)}</span>`;
      container.appendChild(dateEl);
    }
  }

  const diff = route.difficulty || {};
  const ratings = diff.ratings || {};
  const hasAnyRating = Object.values(ratings).some(v => v > 0);
  const hasDiffText = (diff.text || "").trim().length > 0;
  const durText = fmtDurationHM(
    (route.stats || {}).duration_h,
    (route.stats || {}).duration_min
  );
  const hasDescription = (description || "").trim().length > 0;

  if (hasAnyRating || hasDiffText) {
    const s = document.createElement("div");
    s.className = "section";
    s.style.marginBottom = "20px";
    s.innerHTML = `
      <h3 class="settings-heading">Schwierigkeit</h3>
      ${starRow("Schwierigkeit", ratings.overall)}
      ${starRow("Technik", ratings.technique)}
      ${starRow("Kondition", ratings.condition)}
      ${hasDiffText ? `<div class="rating-note">${escapeHtml(diff.text)}</div>` : ""}
    `;
    container.appendChild(s);
  }

  // Wegearten- und Oberflächen-Statistik (einklappbar)
  if (app.currentData && app.currentData.tagSegments && app.currentData.tagSegments.length > 0) {
    const statsSection = document.createElement("div");
    statsSection.className = "section";
    statsSection.style.marginBottom = "20px";
    AndromedaWayStats.mount(statsSection, app.currentData.tagSegments, wayHighlight, { collapsible: true });
    container.appendChild(statsSection);
  }

  const loc = route.location || {};
  const seqPlace = fmtPlaceSequence(loc, isRoundtrip);
  const regionList = fmtRegionList(loc);
  const locCountry = fmtCountryList(loc);
  const isRoadbike = route.roadbike === true;
  const monthsTxt = AndromedaTour.fmtMonths(route.months);
  if (seqPlace || regionList || locCountry || isRoundtrip || isRoadbike || monthsTxt) {
    const s = document.createElement("div");
    s.className = "section";
    s.style.marginBottom = "20px";
    let rows = "";
    if (isRoundtrip) rows += `<div class="loc-row"><span class="loc-lbl">Tourtyp</span><span class="loc-val">↻ Rundtour</span></div>`;
    if (isRoadbike)  rows += `<div class="loc-row"><span class="loc-lbl">Eignung</span><span class="loc-val">🚴 Rennradtauglich</span></div>`;
    if (seqPlace)   rows += `<div class="loc-row"><span class="loc-lbl">Ort</span><span class="loc-val">${escapeHtml(seqPlace)}</span></div>`;
    if (regionList) rows += `<div class="loc-row"><span class="loc-lbl">Region</span><span class="loc-val">${escapeHtml(regionList)}</span></div>`;
    if (locCountry) rows += `<div class="loc-row"><span class="loc-lbl">Land</span><span class="loc-val">${escapeHtml(locCountry)}</span></div>`;
    // Empfohlene Monate: zurückhaltend, ausdrücklich nur als Empfehlung
    if (monthsTxt) rows += `<div class="loc-row"><span class="loc-lbl">Jahreszeit</span><span class="loc-val"><span data-no-i18n>${escapeHtml(monthsTxt)}</span><br><small class="muted">Nur eine Empfehlung, Verhältnisse können von Jahr zu Jahr verschieden sein.</small></span></div>`;
    s.innerHTML = `<h3 class="settings-heading">Routenverlauf</h3>${rows}`;
    container.appendChild(s);
  }

  if (hasDescription) {
    const s = document.createElement("div");
    s.className = "section";
    s.innerHTML = `<h3 class="settings-heading">Beschreibung</h3>
      <div class="description">${renderMarkdown(description)}</div>`;
    container.appendChild(s);
  }

  const hasWayStats = !!(app.currentData && app.currentData.tagSegments &&
    app.currentData.tagSegments.length);
  if (!hasAnyRating && !hasDiffText && !durText && !hasDescription && !hasWayStats &&
      !loc.country && !loc.region && !loc.place) {
    container.innerHTML = `<div class="placeholder">
        <div class="icon">🥾</div>
        <p><b>${escapeHtml(route.title || "Tour")}</b></p>
        <p>Keine weiteren Details in diesem TourPack.</p>
      </div>`;
  }
}

function renderMobileStats(route) {
  const el = $("mobileStats");
  if (!el) return;
  const stats = route.stats || {};
  const cells = [];
  cells.push(`<div class="mobile-stat-card"><div class="lbl">Strecke</div><div class="val">${fmtDistance(stats.distance_m)}</div></div>`);
  const durStr = fmtDurationHM(stats.duration_h, stats.duration_min);
  if (durStr) cells.push(`<div class="mobile-stat-card"><div class="lbl">Dauer</div><div class="val">${escapeHtml(durStr)}</div></div>`);
  if (stats.ascent_m) cells.push(`<div class="mobile-stat-card"><div class="lbl">Anstieg</div><div class="val">${Math.round(stats.ascent_m)} m</div></div>`);
  if (stats.descent_m) cells.push(`<div class="mobile-stat-card"><div class="lbl">Abstieg</div><div class="val">${Math.round(stats.descent_m)} m</div></div>`);

  el.innerHTML = `<div class="mobile-stats-grid">${cells.join("")}</div>`;
}

function renderBottomBar(route, isRoundtrip) {
  const stats = route.stats || {};
  const primaryParts = [];
  if (stats.distance_m != null) primaryParts.push(fmtDistance(stats.distance_m));
  if (stats.ascent_m) primaryParts.push(`↑ ${Math.round(stats.ascent_m)} m`);
  if (stats.descent_m) primaryParts.push(`↓ ${Math.round(stats.descent_m)} m`);
  $("primaryLine").textContent = primaryParts.join("  ·  ") || "Tour geladen";
  const durStr = fmtDurationHM(stats.duration_h, stats.duration_min);
  $("secondaryLine").textContent = durStr || "";
  // Kennzahlen-Leiste (wie im Navigator)
  const html = AndromedaUtils.barStatsHtml(stats, durStr);
  $("barStats").innerHTML = html;
  $("bottomBar").classList.toggle("has-stats", !!html);
}

function starRow(label, value) {
  const v = Math.max(0, Math.min(5, parseInt(value) || 0));
  let stars = "";
  for (let i = 1; i <= 5; i++) stars += (i <= v) ? "★" : "☆";
  const valText = v > 0 ? `${v} / 5` : "—";
  return `<div class="rating-row">
    <span>${escapeHtml(label)}</span>
    <span class="stars">${stars}</span>
    <span class="value">${valText}</span>
  </div>`;
}

function renderMap(route, geometry) {
  if (!app.map) return;
  app.arrowLayer.clearLayers();
  app.markerLayer.clearLayers();
  app.highlightLayer.clearLayers();
  if (app.routeLayer) { app.map.removeLayer(app.routeLayer); app.routeLayer = null; }

  const coords = extractLineCoords(geometry);
  if (!coords.length) return;

  const latlngs = coords.map(c => [c[1], c[0]]);

  app.routeLayer = L.polyline(latlngs, {
    color: app.routeColor, weight: 6, opacity: app.routeOpacity,
    lineJoin: "round", lineCap: "round",
  }).addTo(app.map);

  if (latlngs.length) {
    app.markerLayer.addLayer(makeCircleMarker(latlngs[0], "#2e8b57", "S", "Start"));
    app.markerLayer.addLayer(makeCircleMarker(latlngs[latlngs.length - 1], "#c0392b", "Z", "Ziel"));
  }

  renderMapArrowsOnly();

  // Wegpunkte nummeriert wie im Navigator (Nummer = Position in der Liste)
  (route.waypoints || []).forEach((wp, i) => {
    if (wp.lat == null || wp.lon == null) return;
    const m = AndromedaMap.waypointMarker([wp.lat, wp.lon], i + 1, wp.name);
    m.on("click", () => openWaypointDetail(wp));
    app.markerLayer.addLayer(m);
  });

  const bounds = L.latLngBounds(latlngs);
  for (const wp of route.waypoints || []) {
    if (wp.lat != null && wp.lon != null) bounds.extend([wp.lat, wp.lon]);
  }
  app.map.fitBounds(bounds, { padding: [30, 30] });
  setTimeout(() => { if (app.map) app.map.invalidateSize(); }, 100);
}

function renderMapArrowsOnly() {
  if (!app.arrowLayer) return;
  if (!app.showArrows || !app.currentData) { app.arrowLayer.clearLayers(); return; }
  const latlngs = extractLineCoords(app.currentData.geometry).map(c => [c[1], c[0]]);
  AndromedaMap.drawArrows(app.arrowLayer, latlngs, { map: app.map, size: ARROW_SIZE });
}

function makeCircleMarker(latlng, color, letter, title) {
  const html = `<svg width="28" height="28" viewBox="0 0 28 28">
    <circle cx="14" cy="14" r="11" fill="${color}" stroke="white" stroke-width="3"/>
    <text x="14" y="19" text-anchor="middle" fill="white"
          font-family="sans-serif" font-size="14" font-weight="bold">${letter}</text>
  </svg>`;
  const icon = L.divIcon({ html, className: "",
    iconSize: [28, 28], iconAnchor: [14, 14] });
  return L.marker(latlng, { icon, title, interactive: false });
}

/* ============================================================
 * Wegpunkt-Detail-Sheet
 * ============================================================ */
async function openWaypointDetail(wp) {
  if (!wp) return;
  app.activeWaypoint = wp;
  if (app.isMobile) { showWaypointDetailInline(wp); return; }
  const panel = $("wpDetail");
  if (!panel) return;

  $("wpdTitle").textContent = wp.name || "Wegpunkt";

  const subParts = [];
  if (wp.lat != null && wp.lon != null) {
    subParts.push(`${wp.lat.toFixed(5)}, ${wp.lon.toFixed(5)}`);
  }
  if (wp.ele != null) subParts.push(`${Math.round(wp.ele)} m`);
  $("wpdSub").textContent = subParts.join("  ·  ");

  const body = $("wpdBody");
  body.innerHTML = "";

  const hasNote = wp.note && wp.note.trim();
  const rels = (wp.images || []).filter(Boolean);

  if (hasNote) {
    const noteEl = document.createElement("div");
    noteEl.className = "wpd-note";
    noteEl.textContent = wp.note;
    body.appendChild(noteEl);
  }

  if (rels.length) {
    const gallery = document.createElement("div");
    gallery.className = "wpd-gallery";
    body.appendChild(gallery);

    const items = [];
    for (const rel of rels) {
      let url = null;
      try {
        url = await app.currentData.getImageURL(rel);
      } catch (e) {}
      items.push({ url: url || null, caption: wp.name || "Wegpunkt" });
    }
    const validItems = items.filter(x => x.url);

    items.forEach((item) => {
      const card = document.createElement("div");
      card.className = "wpd-img-card";
      if (item.url) {
        const img = document.createElement("img");
        img.src = item.url;
        img.alt = item.caption || "";
        const li = validItems.indexOf(item);
        img.onclick = () => AndromedaLightbox.open(validItems, li >= 0 ? li : 0);
        card.appendChild(img);
      } else {
        const miss = document.createElement("div");
        miss.className = "missing";
        miss.textContent = "Bild fehlt";
        card.appendChild(miss);
      }
      gallery.appendChild(card);
    });
  }

  if (!hasNote && !rels.length) {
    const empty = document.createElement("div");
    empty.style.cssText =
      "text-align:center;padding:24px 10px;color:var(--text-muted);font-size:13px;";
    empty.textContent = "Keine Notiz und keine Bilder zu diesem Wegpunkt.";
    body.appendChild(empty);
  }

  panel.classList.add("show");
}

/* Mobil: Wegpunkt-Detail im Menü (Tab „Wegpunkte“), wie im Navigator */
async function showWaypointDetailInline(wp) {
  openPanel();
  switchTab("waypoints");
  const el = $("waypointList");
  const sub = [];
  if (wp.lat != null && wp.lon != null) sub.push(`${wp.lat.toFixed(5)}, ${wp.lon.toFixed(5)}`);
  if (wp.ele != null) sub.push(`${Math.round(wp.ele)} m`);
  const rels = (wp.images || []).filter(Boolean);
  el.innerHTML = `
    <div class="wp-inline">
      <h2>${escapeHtml(wp.name || "Wegpunkt")}</h2>
      <div class="wp-inline-sub">${escapeHtml(sub.join("  ·  "))}</div>
      ${wp.note && wp.note.trim() ? `<div class="wp-inline-note">${escapeHtml(wp.note)}</div>` : ""}
      ${rels.length ? `<div class="gallery">${rels.map(() => `<div class="img-card"><div class="thumb-missing">lädt …</div></div>`).join("")}</div>` : ""}
      <button class="btn-full primary" type="button" data-act="map">🗺 Auf Karte zeigen</button>
      <button class="btn-full" type="button" data-act="back">← Zurück zur Liste</button>
    </div>`;
  el.querySelector('[data-act="map"]').onclick = () => showActiveWaypointOnMap();
  el.querySelector('[data-act="back"]').onclick = () => renderWaypointList(app.currentData.route);
  const panes = el.closest(".tab-panes, .panel-body, .tab-pane");
  if (panes) panes.scrollTop = 0;
  if (!rels.length) return;
  const items = [];
  for (const rel of rels) {
    let url = null;
    try { url = await app.currentData.getImageURL(rel); } catch (e) {}
    items.push({ url: url || null, caption: wp.name || "Wegpunkt" });
  }
  if (app.activeWaypoint !== wp) return;
  const validItems = items.filter(x => x.url);
  const cards = el.querySelectorAll(".img-card");
  items.forEach((item, i) => {
    const card = cards[i];
    if (!card) return;
    if (item.url) {
      card.innerHTML = `<img class="thumb" src="${item.url}" alt="">`;
      const li = validItems.indexOf(item);
      card.onclick = () => AndromedaLightbox.open(validItems, li >= 0 ? li : 0);
    } else card.innerHTML = `<div class="thumb-missing">Bild fehlt</div>`;
  });
}

function closeWaypointDetail() {
  const panel = $("wpDetail");
  if (panel) panel.classList.remove("show");
  app.activeWaypoint = null;
}

function showActiveWaypointOnMap() {
  const wp = app.activeWaypoint;
  if (!wp || wp.lat == null || wp.lon == null) return;
  closeWaypointDetail();
  if (app.isMobile) closePanel();
  if (app.map) {
    app.map.setView([wp.lat, wp.lon], Math.max(app.map.getZoom(), 15), { animate: true });
  }
}

/* ============================================================
 * Wegpunkt-Liste
 * ============================================================ */
function renderWaypointList(route) {
  const container = $("waypointList");
  container.innerHTML = "";
  const wps = route.waypoints || [];
  if (!wps.length) {
    container.innerHTML = `<div class="placeholder">
        <div class="icon">📍</div>
        <p>Diese Tour hat keine Wegpunkte.</p></div>`;
    return;
  }
  wps.forEach((wp, i) => {
    const div = document.createElement("div");
    div.className = "wp-item";
    const nImg = (wp.images || []).length;
    div.innerHTML = `
      <span class="num">${String(i + 1).padStart(2, "0")}</span>
      <span class="dot"></span>
      <span class="name">${escapeHtml(wp.name || "Wegpunkt")}</span>
      ${nImg ? `<span class="chip">${nImg} 📷</span>` : ""}
      <button class="nav-btn" type="button" title="Auf Karte zeigen">🗺</button>`;
    div.onclick = (e) => {
      if (e.target.closest(".nav-btn")) {
        e.stopPropagation();
        app.activeWaypoint = wp;
        showActiveWaypointOnMap();
        return;
      }
      openWaypointDetail(wp);
    };
    container.appendChild(div);
  });
}

/* ============================================================
 * Galerie
 * ============================================================ */
async function renderGallery(route, getImageURL) {
  const container = $("gallery");
  const empty = $("galleryEmpty");
  container.innerHTML = "";
  const rawImgs = route.images || [];

  const seen = new Set();
  const imgs = [];
  for (const item of rawImgs) {
    if (!item || !item.path) continue;
    if (seen.has(item.path)) continue;
    seen.add(item.path);
    imgs.push(item);
  }

  if (!imgs.length) {
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");

  const items = [];
  for (const item of imgs) {
    const url = await getImageURL(item.path);
    items.push({ url: url || null, caption: item.caption || "" });
  }
  const validItems = items.filter(x => x.url);

  items.forEach((item) => {
    const card = document.createElement("div");
    card.className = "img-card";
    if (item.url) {
      const imgEl = document.createElement("img");
      imgEl.className = "thumb";
      imgEl.src = item.url;
      imgEl.alt = item.caption;
      const li = validItems.indexOf(item);
      imgEl.onclick = () => AndromedaLightbox.open(validItems, li >= 0 ? li : 0);
      card.appendChild(imgEl);
    } else {
      const m = document.createElement("div");
      m.className = "thumb-missing"; m.textContent = "Bild fehlt";
      card.appendChild(m);
    }
    if (item.caption && item.caption.trim()) {
      const c = document.createElement("div");
      c.className = "caption"; c.textContent = item.caption;
      card.appendChild(c);
    }
    container.appendChild(card);
  });
}

function updateTabCounts(route) {
  const wpCount = (route.waypoints || []).length;
  const imgCount = (route.images || []).length;
  const wpTab = $("wpTabCount");
  if (wpCount > 0) { wpTab.textContent = wpCount; wpTab.classList.remove("hidden"); }
  else { wpTab.textContent = "0"; wpTab.classList.add("hidden"); }
  const imgTab = $("imgTabCount");
  if (imgCount > 0) { imgTab.textContent = imgCount; imgTab.classList.remove("hidden"); }
  else { imgTab.textContent = "0"; imgTab.classList.add("hidden"); }
}

/* ============================================================
 * Panel / Tabs
 * ============================================================ */
function openPanel(tab) {
  if (tab) switchTab(tab);
  if (app.isMobile) $("sidebar").classList.add("show");
}
function closePanel() {
  if (app.isMobile) $("sidebar").classList.remove("show");
}
function switchTab(name) {
  $$(".tab-bar button").forEach(b => {
    b.classList.toggle("active", b.dataset.tab === name);
  });
  $$(".tab-pane").forEach(p => {
    p.classList.toggle("active", p.dataset.pane === name);
  });
}

/* ============================================================
 * GPX-Export
 * ============================================================ */
function exportGpx() {
  if (!app.currentData) {
    toast("Keine Tour geladen.", "error");
    return;
  }
  const { route, geometry } = app.currentData;
  const coords = extractLineCoords(geometry);
  if (!coords.length) {
    toast("Keine Streckendaten vorhanden.", "error");
    return;
  }

  const title = route.title || "Tour";
  // Trackpunkte genau so, wie sie exportiert werden (für die Offsets
  // der Abbiegeanweisungen, siehe turninstr.js).
  const points = [];
  let trk = `  <trk>\n    <name>${escapeXml(title)}</name>\n`;
  if (route.type) trk += `    <type>${escapeXml(route.type)}</type>\n`;
  const trkpt = c => {
    points.push(c);
    let x = `      <trkpt lat="${c[1].toFixed(7)}" lon="${c[0].toFixed(7)}">`;
    if (c.length >= 3 && isFinite(c[2])) x += `<ele>${c[2].toFixed(1)}</ele>`;
    return x + `</trkpt>\n`;
  };

  // Check ob tagSegments existieren und ob wir sie exportieren können
  const segments = app.currentData.tagSegments;
  if (segments && segments.length > 0) {
    for (const seg of segments) {
      trk += `    <trkseg>\n`;
      if (seg.properties && seg.properties.wayTags) {
        trk += `      <extensions>\n`;
        trk += `        <andromeda:way-tags xmlns:andromeda="https://andromeda-explorer.com/gpx">${escapeXml(seg.properties.wayTags)}</andromeda:way-tags>\n`;
        trk += `      </extensions>\n`;
      }
      for (const c of seg.coords) trk += trkpt(c);
      trk += `    </trkseg>\n`;
    }
  } else {
    // Fallback wenn keine Segmente
    trk += `    <trkseg>\n`;
    for (const c of coords) trk += trkpt(c);
    trk += `    </trkseg>\n`;
  }
  trk += `  </trk>\n`;

  const hints = AndromedaTurns.alignToCoords(AndromedaTurns.fromTourpack(route.turn_instructions), coords);
  const rte = AndromedaTurns.gpxRte(points, AndromedaTurns.remap(hints, coords, points));

  let gpx = `<?xml version="1.0" encoding="UTF-8"?>\n`;
  gpx += `<gpx version="1.1" creator="${rte ? AndromedaTurns.OSMAND_CREATOR : "TourPack Viewer"}" xmlns="http://www.topografix.com/GPX/1/1">\n`;
  gpx += `  <metadata>\n    <name>${escapeXml(title)}</name>\n`;
  gpx += `    <time>${new Date().toISOString()}</time>\n  </metadata>\n`;

  for (const wp of route.waypoints || []) {
    if (wp.lat == null || wp.lon == null) continue;
    gpx += `  <wpt lat="${wp.lat.toFixed(7)}" lon="${wp.lon.toFixed(7)}">\n`;
    if (wp.ele != null && isFinite(wp.ele)) {
      gpx += `    <ele>${wp.ele.toFixed(1)}</ele>\n`;
    }
    gpx += `    <name>${escapeXml(wp.name || "Wegpunkt")}</name>\n`;
    if (wp.note && wp.note.trim()) {
      gpx += `    <desc>${escapeXml(wp.note)}</desc>\n`;
    }
    gpx += `  </wpt>\n`;
  }
  gpx += rte;
  gpx += trk;

  gpx += `</gpx>\n`;

  const filename =
    (title.replace(/[^a-zA-Z0-9_\-äöüÄÖÜß ]+/g, "_").trim() || "tour") + ".gpx";
  const blob = new Blob([gpx], { type: "application/gpx+xml" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast("GPX exportiert.", "success");
}

/* ============================================================
 * Print
 * ============================================================ */
function setPrintProgress(msg) {
  const el = $("printProgress");
  if (msg) { el.textContent = msg; el.classList.add("show"); }
  else el.classList.remove("show");
}

async function doPrint() {
  const data = app.currentData;
  if (!data) return;
  const route = data.route;
  const description = data.description || "";

  const opt = {
    title: $("printTitle").checked,
    stats: $("printStats").checked,
    difficulty: $("printDifficulty").checked,
    duration: $("printDuration").checked,
    tags: $("printTags").checked,
    map: $("printMap").checked,
    elevation: $("printElevationChart").checked,
    description: $("printDescription").checked,
    waypoints: $("printWaypoints").checked,
    waypointImages: $("printWaypointImages").checked,
    generalImages: $("printGeneralImages").checked,
  };

  const formatEl = document.querySelector('input[name="printFormat"]:checked');
  const landscape = formatEl && formatEl.value === "landscape";

  setPrintProgress("Bilder werden vorbereitet …");
  const imageDataURLs = new Map();
  const pathsToLoad = new Set();
  for (const wp of route.waypoints || []) {
    for (const rel of wp.images || []) pathsToLoad.add(rel);
  }
  for (const item of route.images || []) pathsToLoad.add(item.path);

  let loaded = 0;
  for (const path of pathsToLoad) {
    setPrintProgress(`Bilder werden vorbereitet … (${loaded}/${pathsToLoad.size})`);
    try {
      const durl = await imageToDataURL(path);
      if (durl) imageDataURLs.set(path, durl);
    } catch (e) {
      console.warn("Bild konnte nicht geladen werden:", path, e);
    }
    loaded++;
  }
  setPrintProgress("Bilder fertig.");

  let mapImageDataURL = null;
  if (opt.map) {
    try {
      setPrintProgress("Karte wird gerendert …");
      const w = landscape ? 1400 : 1200;
      const h = landscape ? 800 : 900;
      const canvas = await renderMapImage(w, h);
      if (canvas) mapImageDataURL = canvas.toDataURL("image/png");
    } catch (e) {
      console.warn("Karte konnte nicht gerendert werden:", e);
    }
  }

  let elevationImageDataURL = null;
  if (opt.elevation && app.elevationData) {
    try {
      setPrintProgress("Höhenprofil wird gerendert …");
      elevationImageDataURL = renderElevationProfileToDataURL(landscape);
    } catch (e) {
      console.warn("Höhenprofil konnte nicht gerendert werden:", e);
    }
  }

  setPrintProgress("HTML wird zusammengestellt …");

  const pageRule = landscape
    ? "@page { size: A4 landscape; margin: 15mm; }"
    : "@page { size: A4 portrait; margin: 15mm; }";

  let html = "";
  if (opt.title) {
    html += `<h1 class="title" data-no-i18n>${escapeHtml(route.title || "Unbenannte Tour")}</h1>`;
    const actKey = route.type || "hiking";
    const act = ACTIVITY_LABELS[actKey] || actKey;
    html += `<div class="subtitle">${escapeHtml(act)}</div>`;
  }
  const stats = route.stats || {};
  if (opt.stats) {
    const parts = [];
    if (stats.distance_m != null) parts.push(`<b>Strecke:</b> ${fmtDistance(stats.distance_m)}`);
    if (stats.ascent_m) parts.push(`<b>Aufstieg:</b> ${Math.round(stats.ascent_m)} m`);
    if (stats.descent_m) parts.push(`<b>Abstieg:</b> ${Math.round(stats.descent_m)} m`);
    if (parts.length) html += `<div class="stats">${parts.join("  ·  ")}</div>`;
  }
  const dur = (stats.duration_text || "").trim();
  if (opt.duration && dur) {
    html += `<div class="duration"><b>Geschätzte Dauer:</b> ${escapeHtml(dur)}</div>`;
  }

  const diff = route.difficulty || {};
  const ratings = diff.ratings || {};
  if (opt.difficulty) {
    const hasAny = Object.values(ratings).some(v => v > 0);
    const hasText = (diff.text || "").trim().length > 0;
    if (hasAny || hasText) {
      html += `<h2>Schwierigkeit</h2>`;
      html += `<table class="ratings">`;
      html += ratingTr("Schwierigkeit", ratings.overall);
      html += ratingTr("Technik", ratings.technique);
      html += ratingTr("Kondition", ratings.condition);
      html += `</table>`;
      if (hasText) html += `<div class="diff-text" data-no-i18n>${escapeHtml(diff.text)}</div>`;
    }
  }

  if (opt.tags && route.tags && route.tags.length) {
    html += `<div class="tags" data-no-i18n>`;
    for (const t of route.tags) html += `<span class="tag">${escapeHtml(t)}</span>`;
    html += `</div>`;
  }

  if (opt.map && mapImageDataURL) {
    html += `<h2>Karte</h2>`;
    html += `<img class="map-img" src="${mapImageDataURL}" alt="Karte">`;
  }

  if (opt.elevation && elevationImageDataURL) {
    html += `<h2>Höhenprofil</h2>`;
    html += `<img class="elev-img" src="${elevationImageDataURL}" alt="Höhenprofil">`;
  }

  if (opt.description && description.trim()) {
    html += `<h2>Beschreibung</h2>`;
    html += `<div class="description">${renderMarkdown(description)}</div>`;
  }

  const waypoints = route.waypoints || [];
  if (opt.waypoints && waypoints.length) {
    html += `<h2>Wegpunkte</h2>`;
    waypoints.forEach((wp, i) => {
      html += `<div class="wp">`;
      html += `<div class="wp-title">${i + 1}. ${escapeHtml(wp.name || "Wegpunkt")}</div>`;
      const coords = [];
      if (wp.lat != null) coords.push(`Lat ${wp.lat.toFixed(5)}`);
      if (wp.lon != null) coords.push(`Lon ${wp.lon.toFixed(5)}`);
      if (wp.ele != null) coords.push(`${Math.round(wp.ele)} m`);
      if (coords.length) html += `<div class="wp-coords">${coords.join(" · ")}</div>`;
      if (wp.note && wp.note.trim()) {
        html += `<div class="wp-note">${escapeHtml(wp.note)}</div>`;
      }
      if (opt.waypointImages && (wp.images || []).length) {
        html += `<div class="wp-imgs">`;
        for (const rel of wp.images) {
          const durl = imageDataURLs.get(rel);
          if (durl) html += `<img src="${durl}" alt="">`;
        }
        html += `</div>`;
      }
      html += `</div>`;
    });
  }

  const generalImgs = route.images || [];
  if (opt.generalImages && generalImgs.length) {
    const withImages = generalImgs.filter(it => imageDataURLs.has(it.path));
    if (withImages.length) {
      html += `<h2>Weitere Bilder</h2>`;
      html += `<div class="general-imgs">`;
      for (const item of withImages) {
        const durl = imageDataURLs.get(item.path);
        html += `<div class="general-img-cell">`;
        html += `<img src="${durl}" alt="">`;
        if (item.caption && item.caption.trim()) {
          html += `<div class="cap" data-no-i18n>${escapeHtml(item.caption)}</div>`;
        }
        html += `</div>`;
      }
      html += `</div>`;
    }
  }

  const printDoc = `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(route.title || "Tour")} · Druck</title>
<style>
  ${pageRule}
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 11pt; line-height: 1.5; color: #1a1a1a; margin: 0; padding: 0; }
  h1.title { font-size: 22pt; margin: 0 0 4pt 0; font-weight: 700;
    letter-spacing: -0.01em; page-break-after: avoid; }
  .subtitle { font-size: 12pt; color: #555; margin-bottom: 12pt;
    text-transform: uppercase; letter-spacing: 0.08em;
    font-weight: 600; page-break-after: avoid; }
  h2 { font-size: 14pt; margin: 18pt 0 8pt 0; font-weight: 700;
    border-bottom: 1px solid #ddd; padding-bottom: 4pt;
    page-break-after: avoid; }
  .stats { font-size: 11pt; margin-bottom: 6pt; padding: 8pt 10pt;
    background: #f5f7f9; border-radius: 4pt; }
  .duration { font-size: 11pt; margin-bottom: 12pt; padding: 8pt 10pt;
    background: #e8f0fa; border-radius: 4pt; color: #1e5a99; }
  .ratings { width: 100%; margin-bottom: 8pt; border-collapse: collapse; }
  .ratings td { padding: 3pt 8pt 3pt 0; vertical-align: middle; font-size: 11pt; }
  .ratings .stars { color: #c9a227; font-size: 14pt; letter-spacing: 2pt; }
  .diff-text { font-style: italic; color: #333; padding: 6pt 8pt;
    background: #f7f9fb; border-left: 3pt solid #2a6fbf;
    border-radius: 3pt; margin-bottom: 12pt; page-break-inside: avoid; }
  .tags { margin-bottom: 12pt; }
  .tag { display: inline-block; background: #e8f0fa; color: #1e5a99;
    padding: 2pt 8pt; border-radius: 10pt; font-size: 10pt;
    margin: 0 4pt 4pt 0; }
  .description { font-size: 11pt; line-height: 1.55; }
  .description h4 { font-size: 12pt; margin: 12pt 0 4pt 0; }
  .description h5 { font-size: 11pt; margin: 10pt 0 4pt 0; }
  .description p { margin: 6pt 0; }
  .description ul { padding-left: 20pt; margin: 6pt 0; }
  .description li { margin: 2pt 0; }
  .description code { background: #eef1f4; padding: 1pt 4pt; border-radius: 3pt;
    font-family: monospace; font-size: 10pt; }
  .map-img, .elev-img {
    width: 100%; max-width: 100%;
    margin: 6pt 0 12pt 0;
    border: 1pt solid #e2e6ea;
    border-radius: 4pt;
    display: block;
  }
  .wp { margin-bottom: 12pt; padding: 8pt 10pt;
    border: 1pt solid #e2e6ea; border-radius: 4pt; page-break-inside: avoid; }
  .wp-title { font-size: 12pt; font-weight: 700; margin-bottom: 3pt; }
  .wp-coords { font-family: monospace; font-size: 10pt; color: #666; margin-bottom: 5pt; }
  .wp-note { font-size: 10.5pt; line-height: 1.5; margin: 5pt 0; white-space: pre-wrap; }
  .wp-imgs { display: grid; grid-template-columns: 1fr 1fr; gap: 6pt; margin-top: 6pt; }
  .wp-imgs img { width: 100%; height: 130pt; object-fit: cover;
    border-radius: 3pt; border: 1pt solid #e2e6ea; display: block; }
  .general-imgs { display: grid; grid-template-columns: 1fr 1fr; gap: 8pt; }
  .general-img-cell { page-break-inside: avoid; text-align: center; }
  .general-img-cell img { width: 100%; height: 140pt; object-fit: cover;
    border-radius: 3pt; border: 1pt solid #e2e6ea; display: block; }
  .general-img-cell .cap { font-size: 10pt; font-style: italic;
    color: #444; margin-top: 3pt; line-height: 1.3; }
  @media print { a { color: inherit; text-decoration: none; } }
</style>
</head>
<body>
${html}
</body>
</html>`;

  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.visibility = "hidden";
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument || iframe.contentWindow.document;
  doc.open();
  doc.write(printDoc);
  doc.close();
  // Ausdruck in der Sprache der Oberfläche (Tour-Inhalte bleiben)
  if (window.AndromedaI18n) { doc.documentElement.lang = AndromedaI18n.lang(); AndromedaI18n.translate(doc.body); }

  setPrintProgress("Druckdialog wird geöffnet …");

  await new Promise(resolve => {
    const check = () => {
      const imgs = Array.from(doc.images);
      if (imgs.every(img => img.complete)) resolve();
      else setTimeout(check, 100);
    };
    check();
    setTimeout(resolve, 3000);
  });

  await new Promise(resolve => setTimeout(resolve, 200));
  try {
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
  } catch (e) {
    console.error("Print fehlgeschlagen:", e);
    throw e;
  }
  setTimeout(() => document.body.removeChild(iframe), 3000);
}

function ratingTr(label, value) {
  const v = Math.max(0, Math.min(5, parseInt(value) || 0));
  let stars = "";
  for (let i = 1; i <= 5; i++) stars += (i <= v) ? "★" : "☆";
  const valText = v > 0 ? `${v} / 5` : "—";
  return `<tr>
    <td style="width:110pt;">${escapeHtml(label)}:</td>
    <td class="stars">${stars}</td>
    <td style="color:#666;font-size:10pt;">${valText}</td>
  </tr>`;
}

async function imageToDataURL(relPath) {
  if (!app.currentData || !app.currentData.getImageURL) return null;
  const url = await app.currentData.getImageURL(relPath);
  if (!url) return null;
  const res = await fetch(url);
  const blob = await res.blob();
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function renderElevationProfileToDataURL(landscape) {
  if (!app.elevationData) return null;
  const W = landscape ? 2200 : 1600;
  const H = 460;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  AndromedaElevation.drawChart(
    c, app.elevationData, app.elevationData.activity,
    { forceWidth: W, forceHeight: H, forceLight: true, fontSize: 16, lineWidth: 4, markerRadius: 6,
      pad: { top: 30, right: 30, bottom: 50, left: 90 } }
  );
  return c.toDataURL("image/png");
}

/* ============================================================
 * Print-Karte (statisches Canvas mit Kacheln)
 * ============================================================ */
function _mercatorProject(lat, lon, zoom) {
  const n = 256 * Math.pow(2, zoom);
  const x = n * ((lon + 180) / 360);
  const latRad = lat * Math.PI / 180;
  const y = n * (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2;
  return { x, y };
}
function _loadTile(url) {
  return new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
function _getActiveTileURLTemplate() {
  const key = app.activeBaseKey || "osm";
  const cfg = AndromedaMap.BASE_LAYERS[key] || AndromedaMap.BASE_LAYERS.osm;
  return cfg.url.replace("{s}", "a");
}
function _niceScale(meters) {
  const choices = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000,
                   20000, 50000, 100000, 200000, 500000];
  for (const c of choices) if (c >= meters) return c;
  return choices[choices.length - 1];
}

async function renderMapImage(width, height) {
  if (!app.currentData || !app.map) return null;
  const tileSize = 256;
  const template = _getActiveTileURLTemplate();

  const coords = extractLineCoords(app.currentData.geometry);
  let bounds;
  if (coords.length) {
    const latlngs = coords.map(c => [c[1], c[0]]);
    bounds = L.latLngBounds(latlngs);
    for (const wp of app.currentData.route.waypoints || []) {
      if (wp.lat != null && wp.lon != null) bounds.extend([wp.lat, wp.lon]);
    }
    bounds = bounds.pad(0.08);
  } else {
    bounds = app.map.getBounds();
  }

  const latN = bounds.getNorth();
  const latS = bounds.getSouth();
  const lonW = bounds.getWest();
  const lonE = bounds.getEast();

  let zoom = 17;
  for (let z = 17; z >= 1; z--) {
    const tl = _mercatorProject(latN, lonW, z);
    const br = _mercatorProject(latS, lonE, z);
    if ((br.x - tl.x) <= width && (br.y - tl.y) <= height) { zoom = z; break; }
  }

  const centerLat = (latN + latS) / 2;
  const centerLon = (lonW + lonE) / 2;
  const center = _mercatorProject(centerLat, centerLon, zoom);
  const x0 = center.x - width / 2;
  const y0 = center.y - height / 2;
  const x1 = center.x + width / 2;
  const y1 = center.y + height / 2;

  const txMin = Math.floor(x0 / tileSize);
  const tyMin = Math.floor(y0 / tileSize);
  const txMax = Math.floor(x1 / tileSize);
  const tyMax = Math.floor(y1 / tileSize);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#e8eef5";
  ctx.fillRect(0, 0, width, height);

  const tasks = [];
  for (let ty = tyMin; ty <= tyMax; ty++) {
    for (let tx = txMin; tx <= txMax; tx++) {
      const url = template
        .replace("{z}", zoom)
        .replace("{x}", tx)
        .replace("{y}", ty);
      const px = tx * tileSize - x0;
      const py = ty * tileSize - y0;
      tasks.push(_loadTile(url).then(img => { if (img) ctx.drawImage(img, px, py); }));
    }
  }
  await Promise.all(tasks);

  if (coords.length >= 2) {
    ctx.beginPath();
    for (let i = 0; i < coords.length; i++) {
      const p = _mercatorProject(coords[i][1], coords[i][0], zoom);
      const px = p.x - x0, py = p.y - y0;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = "rgba(255,255,255,0.5)";
    ctx.lineWidth = 8;
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.stroke();
    ctx.strokeStyle = app.routeColor;
    ctx.lineWidth = 5;
    ctx.stroke();
  }

  if (coords.length) {
    _drawCircleMarker(ctx, coords[0][1], coords[0][0], zoom, x0, y0, "#2e8b57", "S");
    _drawCircleMarker(ctx, coords[coords.length - 1][1],
                      coords[coords.length - 1][0], zoom, x0, y0, "#c0392b", "Z");
  }

  const waypoints = app.currentData.route.waypoints || [];
  waypoints.forEach((wp, i) => {
    if (wp.lat == null || wp.lon == null) return;
    const p = _mercatorProject(wp.lat, wp.lon, zoom);
    const px = p.x - x0, py = p.y - y0;
    if (px < -20 || py < -20 || px > width + 20 || py > height + 20) return;
    ctx.beginPath();
    ctx.arc(px, py, 12, 0, Math.PI * 2);
    ctx.fillStyle = "#d9534f"; ctx.fill();
    ctx.strokeStyle = "white"; ctx.lineWidth = 2.5; ctx.stroke();
    ctx.font = "bold 14px -apple-system, sans-serif";
    ctx.fillStyle = "white"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(String(i + 1), px, py);
  });

  _drawScaleBar(ctx, width, height, centerLat, zoom);

  ctx.font = "11px -apple-system, sans-serif";
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.strokeStyle = "rgba(0,0,0,0.4)"; ctx.lineWidth = 2;
  const attr = AndromedaI18n.tr("© OpenStreetMap-Mitwirkende");
  ctx.textAlign = "right"; ctx.textBaseline = "bottom";
  const attX = width - 8, attY = height - 6;
  ctx.strokeText(attr, attX, attY); ctx.fillText(attr, attX, attY);

  return canvas;
}
function _drawCircleMarker(ctx, lat, lon, zoom, x0, y0, color, letter) {
  const p = _mercatorProject(lat, lon, zoom);
  const px = p.x - x0, py = p.y - y0;
  ctx.beginPath();
  ctx.arc(px, py, 13, 0, Math.PI * 2);
  ctx.fillStyle = color; ctx.fill();
  ctx.strokeStyle = "white"; ctx.lineWidth = 3; ctx.stroke();
  ctx.font = "bold 15px -apple-system, sans-serif";
  ctx.fillStyle = "white"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(letter, px, py);
}
function _drawScaleBar(ctx, W, H, centerLat, zoom) {
  const centerLatRad = centerLat * Math.PI / 180;
  const metersPerPixel = 156543.03392 * Math.cos(centerLatRad) / Math.pow(2, zoom);
  const targetPx = 120;
  const niceM = _niceScale(metersPerPixel * targetPx);
  const barPx = niceM / metersPerPixel;
  if (barPx < 30 || barPx > W * 0.5) return;
  const label = niceM < 1000 ? `${niceM} m` : `${niceM / 1000} km`;
  const x0 = 20; const y0 = H - 30; const x1 = x0 + barPx;
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.strokeStyle = "rgba(0,0,0,0.4)"; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.rect(x0 - 8, y0 - 28, barPx + 60, 42); ctx.fill(); ctx.stroke();
  ctx.strokeStyle = "#000"; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y0); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x0, y0 - 6); ctx.lineTo(x0, y0 + 6);
  ctx.moveTo(x1, y0 - 6); ctx.lineTo(x1, y0 + 6);
  const mid = (x0 + x1) / 2;
  ctx.moveTo(mid, y0 - 3); ctx.lineTo(mid, y0 + 3);
  ctx.stroke();
  ctx.font = "bold 13px -apple-system, sans-serif";
  ctx.fillStyle = "#000"; ctx.textAlign = "left"; ctx.textBaseline = "bottom";
  ctx.fillText(label, x0, y0 - 10);
}

/* ============================================================
 * Geolocation (eigene Position)
 * ============================================================ */
function toggleGeolocation() {
  if (app.geoActive) stopGeolocation();
  else startGeolocation();
}
async function startGeolocation() {
  if (!("geolocation" in navigator)) {
    toast("Geolocation nicht unterstützt.", "error"); return;
  }
  initMap();
  if (AndromedaUtils.IS_FIREFOX) {
    toast("Firefox für Android: Die Position ist ungenau, da sie nur über das Netzwerk bestimmt wird.", "warn");
  } else {
    toast("Standort wird ermittelt …", "warn");
  }
  $("geoBtn").classList.add("active");
  $("geoBtnM").classList.add("active");
  $("geoSwitch").checked = true;

  try {
    const pos = await AndromedaUtils.getGpsPosition({ maxWaitMs: 15000 });
    app.geoActive = true;
    onGeoSuccess(pos);
  } catch (e) {
    if (e && e.code === "no-gps") {
      if (AndromedaUtils.IS_FIREFOX) {
        toast("Kein Standort empfangen. Ist die Ortung aktiviert?", "warn");
      } else {
        toast("Kein GPS-Signal. Bitte GPS einschalten.", "warn");
      }
    } else if (e && e.code === "permission-denied") {
      toast("Standort-Zugriff verweigert.", "error");
    } else if (e && e.code === "not-supported") {
      toast("Geolocation nicht unterstützt.", "error");
    } else {
      toast("Standort konnte nicht ermittelt werden.", "error");
    }
    onGeoError(e);
  }
}
function stopGeolocation() {
  app.geoActive = false;
  if (app.userWatchId != null) {
    try { navigator.geolocation.clearWatch(app.userWatchId); } catch (e) {}
    app.userWatchId = null;
  }
  if (app.userMarker && app.map) {
    app.map.removeLayer(app.userMarker); app.userMarker = null;
  }
  if (app.userAccuracyCircle && app.map) {
    app.map.removeLayer(app.userAccuracyCircle); app.userAccuracyCircle = null;
  }
  app.firstFix = true;
  $("geoBtn").classList.remove("active");
  $("geoBtnM").classList.remove("active");
  $("geoSwitch").checked = false;
}
function onGeoSuccess(pos) {
  if (!app.map) return;
  const lat = pos.coords.latitude, lon = pos.coords.longitude;
  const acc = pos.coords.accuracy || 0;
  const ll = [lat, lon];
  if (!app.userMarker) {
    const icon = L.divIcon({
      html: '<div class="user-marker"></div>',
      className: "", iconSize: [24, 24], iconAnchor: [12, 12] });
    app.userMarker = L.marker(ll, {
      icon, interactive: false, zIndexOffset: 1000 }).addTo(app.map);
  } else app.userMarker.setLatLng(ll);
  if (!app.userAccuracyCircle) {
    app.userAccuracyCircle = L.circle(ll, {
      radius: acc, color: "#1a73e8", weight: 1, opacity: 0.5,
      fillColor: "#1a73e8", fillOpacity: 0.10, interactive: false }).addTo(app.map);
  } else {
    app.userAccuracyCircle.setLatLng(ll);
    app.userAccuracyCircle.setRadius(acc);
  }
  if (app.firstFix) {
    app.map.setView(ll, Math.max(app.map.getZoom(), 15), { animate: true });
    app.firstFix = false;
  }
}
function onGeoError(err) {
  let msg = "Position nicht verfügbar.";
  if (err && err.code === 1) msg = "Standort-Zugriff verweigert.";
  else if (err && err.code === 2) msg = "Standort nicht ermittelbar.";
  else if (err && err.code === 3) msg = "Zeitüberschreitung.";
  toast(msg, "error");
  if (!app.userMarker) {
    $("geoBtn").classList.remove("active");
    $("geoBtnM").classList.remove("active");
    $("geoSwitch").checked = false;
    app.geoActive = false;
    if (app.userWatchId != null) {
      try { navigator.geolocation.clearWatch(app.userWatchId); } catch (e) {}
      app.userWatchId = null;
    }
  }
}

/* ============================================================
 * Reset / Cleanup
 * ============================================================ */
function cleanup() {
  wayHighlight.clear();

  // Aktions-Menü im Übersichts-Tab wieder einklappen
  const actionsInner = $("overviewActionsInner");
  if (actionsInner) actionsInner.style.display = "none";
  const actionsIcon = $("toggleActionsIcon");
  if (actionsIcon) actionsIcon.textContent = "▼";
  for (const url of app.imageURLs) {
    try { URL.revokeObjectURL(url); } catch (e) {}
  }
  app.imageURLs = [];
  if (app.arrowLayer) app.arrowLayer.clearLayers();
  if (app.markerLayer) app.markerLayer.clearLayers();
  if (app.highlightLayer) app.highlightLayer.clearLayers();
  if (app.routeLayer && app.map) {
    app.map.removeLayer(app.routeLayer); app.routeLayer = null;
  }
  elevPanel.setData(null);
  app.currentData = null;
  app.sourceMode = null;
  app.serverRouteId = null;
}

function resetUI() {
  $("routeTitle").textContent = "TourPack Viewer";
  $("routeTitle").removeAttribute("data-full-title");
  document.title = "TourPack Viewer";
  const popup = $("titlePopup");
  if (popup) popup.classList.add("hidden");
  $("activityBadge").classList.add("hidden");

  $("overviewContent").innerHTML = `
    <div class="placeholder">
      <div class="icon">🥾</div>
      <p><b>Keine Tour geladen</b></p>
      <p>Eine <b>.tourpack</b>-Datei ins Fenster ziehen oder oben auf „TourPack öffnen" klicken.</p>
    </div>`;
  $("waypointList").innerHTML = "";
  $("gallery").innerHTML = "";
  $("galleryEmpty").classList.add("hidden");

  $("wpTabCount").textContent = "0";
  $("wpTabCount").classList.add("hidden");
  $("imgTabCount").textContent = "0";
  $("imgTabCount").classList.add("hidden");

  switchTab("overview");
  AndromedaDirections.close();

  if (app.arrowLayer) app.arrowLayer.clearLayers();
  if (app.markerLayer) app.markerLayer.clearLayers();
  if (app.routeLayer && app.map) {
    app.map.removeLayer(app.routeLayer); app.routeLayer = null;
  }
  elevPanel.setData(null);
  setControlsEnabled(false);

  $("primaryLine").textContent = "Keine Tour geladen";
  $("secondaryLine").textContent = "Zum Starten auf Öffnen tippen";
  $("bottomBar").classList.remove("has-stats");

  setStatus("Bereit. Bitte eine .tourpack-Datei öffnen.");
}

/* ============================================================
 * Übergabe an den Navigator
 * ============================================================ */
async function saveTourpackToNavState(blob, fileName) {
  return new Promise((resolve) => {
    let finished = false;
    const finish = (v) => { if (!finished) { finished = true; resolve(v); } };
    try {
      const req = indexedDB.open(Andromeda.NAV_HANDOFF_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(Andromeda.NAV_HANDOFF_STORE)) {
          db.createObjectStore(Andromeda.NAV_HANDOFF_STORE);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(Andromeda.NAV_HANDOFF_STORE, "readwrite");
        tx.objectStore(Andromeda.NAV_HANDOFF_STORE).put({
          type: "tourpack",
          fileName,
          blob,
          savedAt: new Date().toISOString(),
        }, Andromeda.NAV_HANDOFF_KEY);
        tx.oncomplete = () => {
          try {
            const vtx = db.transaction(Andromeda.NAV_HANDOFF_STORE, "readonly");
            const vreq = vtx.objectStore(Andromeda.NAV_HANDOFF_STORE).get(Andromeda.NAV_HANDOFF_KEY);
            vreq.onsuccess = () => {
              const v = vreq.result;
              finish(!!(v && v.blob && v.fileName));
            };
            vreq.onerror = () => finish(false);
          } catch (e) {
            finish(false);
          }
        };
        tx.onerror = () => finish(false);
        tx.onabort = () => finish(false);
      };
      req.onerror = () => finish(false);
      setTimeout(() => finish(false), 3000);
    } catch (e) {
      finish(false);
    }
  });
}

async function ensureZipBlob() {
  if (!app.currentData) return null;
  if ((app.currentData.sourceMode === "zip" || app.currentData.sourceMode === "gpx") && app.currentData.sourceFile) {
    return app.currentData.sourceFile;
  }
  return await buildZipFromServerData();
}

function safeStringify(obj, indent) {
  const seen = new WeakSet();
  return JSON.stringify(obj, function (key, value) {
    if (typeof key === "string" && key.startsWith("_")) return undefined;
    if (typeof value === "object" && value !== null) {
      if (seen.has(value)) return undefined;
      seen.add(value);
    }
    return value;
  }, indent);
}

async function buildZipFromServerData() {
  if (!app.currentData || !app.currentData.serverRouteId) return null;
  const routeId = app.currentData.serverRouteId;
  const base = `${HANDLER_URL}/tourpack/${encodeURIComponent(routeId)}`;
  const zip = new JSZip();

  zip.file("mimetype", TOURPACK_MIMETYPE, { compression: "STORE" });
  zip.file("manifest.json", safeStringify(app.currentData.manifest, 2));
  zip.file("route.json", safeStringify(app.currentData.route, 2));
  zip.file("geometry.geojson", safeStringify(app.currentData.geometry, 2));
  zip.file("description.md", app.currentData.description || "");

  const paths = new Set();
  for (const img of app.currentData.route.images || []) {
    if (img && img.path) paths.add(img.path);
  }
  for (const wp of app.currentData.route.waypoints || []) {
    for (const p of wp.images || []) paths.add(p);
  }

  showLoading("TourPack wird gepackt …");
  try {
    for (const p of paths) {
      try {
        const res = await fetch(`${base}/${p}`, { credentials: "omit" });
        if (!res.ok) continue;
        const blob = await res.blob();
        zip.file(p, blob, { compression: "STORE" });
      } catch (e) {
        console.warn("Bild konnte nicht geladen werden:", p, e);
      }
    }
    return await zip.generateAsync({
      type: "blob",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });
  } finally {
    hideLoading();
  }
}

function buildFileName() {
  if ((app.currentData.sourceMode === "zip" || app.currentData.sourceMode === "gpx") && app.currentData.sourceFile) {
    return app.currentData.sourceFile.name || (app.currentData.sourceMode === "gpx" ? "tour.gpx" : "tourpack.tourpack");
  }
  const title = (app.currentData.route && app.currentData.route.title)
             || "tourpack";
  const safe = title
    .replace(/[^a-zA-Z0-9_\-äöüÄÖÜß ]+/g, "_")
    .trim() || "tourpack";
  return safe + ".tourpack";
}

async function openInNavigator() {
  if (!app.currentData) {
    toast("Keine Tour geladen.", "error");
    return;
  }
  const blob = await ensureZipBlob();
  if (!blob) {
    toast("Übergabe an den Navigator fehlgeschlagen.", "error");
    return;
  }
  const fileName = buildFileName();
  const ok = await saveTourpackToNavState(blob, fileName);
  if (!ok) {
    toast("Übergabe an den Navigator fehlgeschlagen.", "error");
    return;
  }
  toast("Navigator wird geöffnet …", "success");
  const ts = Date.now();
  setTimeout(() => {
    window.location.href = `${Andromeda.NAV_URL}?handoff=1&t=${ts}`;
  }, 500);
}

/* ============================================================
 * UI-Bindings
 * ============================================================ */
function bindTitlePopup() {
  const el = $("routeTitle");
  const popup = $("titlePopup");
  if (!el || !popup) return;
  let hideTimer = null;
  el.addEventListener("click", e => {
    e.stopPropagation();
    const full = el.dataset.fullTitle || el.textContent;
    if (!full) return;
    popup.textContent = full;
    popup.classList.remove("hidden");
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => popup.classList.add("hidden"), 3500);
  });
  document.addEventListener("click", e => {
    if (!e.target.closest("#titlePopup") && !e.target.closest("#routeTitle")) {
      popup.classList.add("hidden");
    }
  });
}

function bindUI() {
  bindTitlePopup();

  // Firefox-Hinweis im Optionen-Tab sichtbar schalten
  const ffHint = $("firefoxGeoHint");
  if (ffHint && AndromedaUtils.IS_FIREFOX) {
    ffHint.style.display = "";
  }

  // Header
  $("openBtn").onclick = () => $("fileInput").click();
  $("downloadBtn").onclick = downloadCurrentTourpack;
  $("navBtn").onclick = openInNavigator;
  const gpxBtn = $("gpxBtn");
  if (gpxBtn) gpxBtn.onclick = exportGpx;
  $("printBtn").onclick = () => {
    if (!app.currentData) return;
    $("printDialog").classList.add("show");
  };

  $("directionsBtn").onclick = openDirections;
  $("directionsBtnM").onclick = openDirections;

  // Aktions-Menü im Übersichts-Tab (Mobile)
  const toggleActionsBtn = $("toggleActionsBtn");
  if (toggleActionsBtn) {
    toggleActionsBtn.addEventListener("click", () => {
      const content = $("overviewActionsInner");
      const icon = $("toggleActionsIcon");
      const isHidden = content.style.display === "none";
      content.style.display = isHidden ? "block" : "none";
      icon.textContent = isHidden ? "▲" : "▼";
    });
  }

  // Mobile Panel
  $("menuBtn").onclick = () => openPanel("overview");
  $("panelClose").onclick = () => closePanel();
  $("sidebar").onclick = (e) => {
    if (app.isMobile && e.target === $("sidebar")) closePanel();
  };
  $$(".tab-bar button").forEach(btn => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  // File-Input
  $("fileInput").onchange = async e => {
    const f = e.target.files[0];
    if (f) {
      if (f.name.toLowerCase().endsWith(".gpx")) await loadGpxFile(f);
      else await loadFromZipFile(f);
    }
    e.target.value = "";
  };

  // Höhenprofil
  $("elevBtn").onclick = elevPanel.toggle;
  $("elevBtnM").onclick = elevPanel.toggle;
  $("closeElev").onclick = elevPanel.hide;

  // Wegpunkt-Detail-Sheet
  $("wpdClose").onclick = closeWaypointDetail;
  $("wpdShowOnMap").onclick = showActiveWaypointOnMap;
  $("wpDetail").addEventListener("click", (e) => {
    if (e.target === $("wpDetail")) closeWaypointDetail();
  });

  // Geolocation
  $("geoBtn").onclick = toggleGeolocation;
  $("geoBtnM").onclick = toggleGeolocation;
  $("geoSwitch").onchange = (e) => {
    if (e.target.checked) startGeolocation();
    else stopGeolocation();
  };

  // Darstellung
  $$(".route-color-input").forEach(el => {
    el.addEventListener("input", e => setRouteColor(e.target.value));
  });
  $$(".route-opacity-input").forEach(el => {
    el.addEventListener("input", e => setRouteOpacity(parseFloat(e.target.value)));
  });
  $$(".show-arrows-input").forEach(el => {
    el.addEventListener("change", e => setShowArrows(e.target.checked));
  });

  // Print-Dialog
  $("printCancel").onclick = () => $("printDialog").classList.remove("show");
  $("printOk").onclick = async () => {
    const btn = $("printOk");
    btn.disabled = true;
    try {
      await doPrint();
    } catch (e) {
      console.error(e);
      alert("Drucken fehlgeschlagen: " + e.message);
    } finally {
      btn.disabled = false;
      $("printDialog").classList.remove("show");
      setPrintProgress(false);
    }
  };
  $("printBtnM").onclick = () => {
    if (!app.currentData) return;
    $("printDialog").classList.add("show");
  };

  // Datei-Öffnen (Options-Tab)
  $("openBtnM").onclick = () => $("fileInput").click();
  // Aktionen in der Übersicht
  const gpxBtnM = $("gpxBtnM");
  if (gpxBtnM) gpxBtnM.onclick = exportGpx;
  const downloadBtnM = $("downloadBtnM");
  if (downloadBtnM) downloadBtnM.onclick = downloadCurrentTourpack;
  const navBtnM = $("navBtnM");
  if (navBtnM) navBtnM.onclick = openInNavigator;
  $("closeTourBtnM").onclick = () => {
    if (!app.currentData) {
      toast("Keine Tour geladen.", "error"); return;
    }
    if (!confirm("Tour wirklich schließen?")) return;
    cleanup();
    resetUI();
    closePanel();
    toast("Tour geschlossen.", "success");
  };

  // Drag & Drop
  const dropOverlay = $("dropOverlay");
  let dragCounter = 0;
  window.addEventListener("dragenter", e => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
      dragCounter++; dropOverlay.classList.add("show");
    }
  });
  window.addEventListener("dragleave", () => {
    dragCounter--;
    if (dragCounter <= 0) {
      dragCounter = 0;
      dropOverlay.classList.remove("show");
    }
  });
  window.addEventListener("dragover", e => e.preventDefault());
  window.addEventListener("drop", async e => {
    e.preventDefault();
    dragCounter = 0;
    dropOverlay.classList.remove("show");
    const f = e.dataTransfer.files[0];
    if (f) {
      if (f.name.toLowerCase().endsWith(".gpx")) await loadGpxFile(f);
      else await loadFromZipFile(f);
    }
  });

  // Keyboard
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      if ($("wpDetail") && $("wpDetail").classList.contains("show")) {
        closeWaypointDetail();
        return;
      }
      $("printDialog").classList.remove("show");
      closePanel();
    }
  });

  // Resize
  window.addEventListener("resize", () => {
    detectMobile();
    if (app.map) app.map.invalidateSize();
    if (app.elevationOpen) elevPanel.redraw();
  });
  window.addEventListener("orientationchange", () => {
    setTimeout(() => {
      if (app.map) app.map.invalidateSize();
      if (app.elevationOpen) elevPanel.redraw();
    }, 300);
  });

  window.addEventListener("beforeunload", () => {
    cleanup();
    stopGeolocation();
  });
}

/* ============================================================
 * Autoload über ?open=<id> oder ?src=<url>
 * ============================================================ */
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

async function tryLoadFromSrc() {
  const params = new URLSearchParams(window.location.search);
  const src = params.get("src");
  if (!src) return false;
  // Nur eigene Pfade (Prüfung im Admin, veröffentlichte Touren), keine fremden Adressen
  let srcUrl = null;
  try { srcUrl = new URL(src, location.href); } catch (e) { srcUrl = null; }
  if (!srcUrl || srcUrl.origin !== location.origin
      || !/^\/(admin\/api\/(pending|staging|published|version)\/|tourpack\/)/.test(srcUrl.pathname)) {
    toast("Diese Adresse lässt sich hier nicht öffnen.", "error");
    return false;
  }

  showLoading("TourPack wird geladen …");
  try {
    const res = await fetch(srcUrl.href, { credentials: "same-origin" });
    if (!res.ok) throw new Error("HTTP " + res.status);

    let fileName = "tourpack.tourpack";
    const cd = res.headers.get("Content-Disposition") || "";
    const m = /filename="([^"]+)"/.exec(cd);
    if (m && m[1]) fileName = m[1];

    const blob = await res.blob();
    const file = new File([blob], fileName, { type: "application/zip" });
    app.openedViaUrl = true;
    if (fileName.toLowerCase().endsWith(".gpx")) {
       await loadGpxFile(file);
    } else {
       await loadFromZipFile(file);
    }
    updateHeaderForUrlMode();
    return true;
  } catch (e) {
    console.error("Konnte TourPack nicht laden:", e);
    toast("TourPack konnte nicht geladen werden.", "error");
    setStatus("TourPack konnte nicht geladen werden.");
    return false;
  } finally {
    hideLoading();
  }
}

async function tryLoadFromUrl() {
  if (await tryLoadFromSrc()) return true;

  const params = new URLSearchParams(window.location.search);
  const id = params.get("open");
  if (!id || !SAFE_ID_RE.test(id)) return false;

  showLoading("TourPack wird geladen …");
  app.openedViaUrl = true;
  try {
    await loadFromServer(id);
    updateHeaderForUrlMode();
    return true;
  } finally {
    hideLoading();
  }
}

function updateHeaderForUrlMode() {
  const openBtn = $("openBtn");
  if (!openBtn) return;
  openBtn.hidden = !!app.openedViaUrl;
}

async function downloadCurrentTourpack() {
  if (!app.currentData) {
    toast("Keine Tour geladen.", "error");
    return;
  }
  const blob = await ensureZipBlob();
  if (!blob) {
    toast("Download fehlgeschlagen.", "error");
    return;
  }
  const fileName = buildFileName();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast("Datei heruntergeladen.", "success");
}

/* ============================================================
 * Init
 * ============================================================ */
document.addEventListener("DOMContentLoaded", async () => {
  // Service Worker (derselbe wie im Navigator): Viewer offline nutzbar
  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("./tourpack-nav-sw.js", { scope: "./" }).catch(() => {});
  }
  detectMobile();
  AndromedaDarkmode.init();
  initMap();
  bindUI();
  setControlsEnabled(false);
  switchTab("overview");

  const params = new URLSearchParams(window.location.search);
  const hasUrlLoad = !!params.get("open") || !!params.get("src");
  if (!hasUrlLoad) {
    hideLoading();
    return;
  }
  await tryLoadFromUrl();
});

