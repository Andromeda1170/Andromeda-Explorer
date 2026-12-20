/* ============================================================
 * Offline-Karten: Kachelbrowser
 *
 * Weltkarte mit dem 5°-Gitter der verfügbaren Kartenpakete (aus dem
 * Katalog der eingestellten Quelle). Antippen zeigt Größe und Stand,
 * Herunterladen lädt Routing-Daten, Karte, Höhendaten und Wege-Ebene in einem.
 * ============================================================ */
import { $, toast, openSheet, closeSheet, escapeHtml, fmtBytes } from "../core/ui.js";
import { createMap, reloadOfflineSources } from "../core/offlinemap.js";
import { tileBounds } from "../core/tilemath.js";
import {
  getManifest, refreshManifest, status, install, cancel, remove, packageSize,
  installedNames, getProgress, onPackagesChange, storageInfo,
} from "../core/packages.js";
import { uiLang } from "../core/i18n-start.js";
import { donateHint } from "./donate.js";

let map = null;
let ctx = null;
let openTile = null;   // Name im offenen Sheet
let openTileBusy = false;

const COLORS = {
  installed: "#2e8b57", update: "#e08e0b", downloading: "#7b4fa0", available: "#2a6fbf",
};

function gridData() {
  const m = getManifest();
  const features = [];
  for (const name of Object.keys(m?.tiles || {})) {
    const b = tileBounds(name);
    if (!b) continue;
    const [w, s, e, n] = b;
    features.push({
      type: "Feature",
      properties: { name, status: status(name) },
      geometry: { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
    });
  }
  return { type: "FeatureCollection", features };
}

function colorExpr() {
  return ["match", ["get", "status"],
    "installed", COLORS.installed, "update", COLORS.update,
    "downloading", COLORS.downloading, COLORS.available];
}

function setupLayers() {
  map.addSource("grid", { type: "geojson", data: gridData() });
  map.addLayer({
    id: "grid-fill", type: "fill", source: "grid",
    paint: { "fill-color": colorExpr(), "fill-opacity": ["match", ["get", "status"], "available", 0.12, 0.3] },
  });
  map.addLayer({
    id: "grid-line", type: "line", source: "grid",
    paint: { "line-color": colorExpr(), "line-width": 1.5 },
  });
  map.addLayer({
    id: "grid-label", type: "symbol", source: "grid",
    layout: {
      "text-field": ["get", "name"], "text-font": ["Noto Sans Medium"], "text-size": 11,
      "text-allow-overlap": false,
    },
    paint: { "text-color": "#1d2a3a", "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
    minzoom: 3,
  });
  map.on("click", "grid-fill", e => {
    const f = e.features && e.features[0];
    if (f) showTile(f.properties.name);
  });
  map.on("mouseenter", "grid-fill", () => { map.getCanvas().style.cursor = "pointer"; });
  map.on("mouseleave", "grid-fill", () => { map.getCanvas().style.cursor = ""; });
}

function refreshGrid() {
  if (map && map.getSource("grid")) map.getSource("grid").setData(gridData());
}

function tileSheetHtml(name) {
  const m = getManifest();
  const t = m?.tiles[name];
  const st = status(name);
  const p = getProgress(name);
  const label = t?.label?.[uiLang()] || name;
  const f = t?.files || {};
  let html = `<p class="muted">${escapeHtml(name)} · Stand ${escapeHtml(t?.version || "unbekannt")}</p>
    <table class="sizes">
      <tr><td>Routing (BRouter)</td><td>${fmtBytes(f.routing?.size)}</td></tr>
      <tr><td>Karte</td><td>${fmtBytes(f.map?.size)}</td></tr>
      <tr><td>Höhendaten</td><td>${fmtBytes(f.terrain?.size)}</td></tr>
      ${f.trails ? `<tr><td>Wege-Ebene</td><td>${fmtBytes(f.trails.size)}</td></tr>` : ""}
      <tr class="sum"><td>Gesamt</td><td>${fmtBytes(packageSize(name))}</td></tr>
    </table>`;
  if (p) {
    const pct = p.total ? Math.min(100, Math.round((p.received / p.total) * 100)) : 0;
    html += `<div class="progress"><div style="width:${pct}%"></div></div>
      <p class="muted">${fmtBytes(p.received)} von ${fmtBytes(p.total)} (${pct} %). Die App bitte offen lassen.</p>`;
  } else if (st === "installed") {
    html += `<p class="ok">✓ Installiert</p>`;
  } else if (st === "update") {
    html += `<p class="warn">Eine neuere Version ist verfügbar.</p>`;
  }
  return { title: label, html, st, p };
}

function showTile(name) {
  openTile = name;
  const { title, html, st, p } = tileSheetHtml(name);
  openTileBusy = !!p;
  const actions = [];
  if (p) {
    actions.push({ label: "Abbrechen", danger: true, onClick: () => cancel(name) });
  } else {
    if (st === "available" || st === "update") {
      actions.push({ label: st === "update" ? "Aktualisieren" : "Herunterladen", primary: true, onClick: () => startDownload(name) });
    }
    if (st === "installed" || st === "update") {
      actions.push({ label: "Löschen", danger: true, onClick: () => confirmRemove(name) });
    }
  }
  openSheet({ title, html, actions, onClose: () => { openTile = null; } });
}

async function startDownload(name) {
  const info = await storageInfo();
  const need = packageSize(name);
  if (info.freeBytes > 0 && info.freeBytes < need * 1.1) {
    toast("Zu wenig freier Speicher am Gerät.", "error");
    return;
  }
  const conn = navigator.connection;
  if (conn && conn.type === "cellular" && need > 200e6 &&
      !confirm(`${fmtBytes(need)} über mobile Daten laden?`)) return;
  install(name)
    .then(() => {
      toast(`Karte ${getManifest()?.tiles[name]?.label?.[uiLang()] || name} ist installiert.`, "success");
      donateHint({ replace: openTile === name });
    })
    .catch(e => toast(`Download: ${e.message}`, /Abgebrochen/.test(e.message) ? "" : "error"));
  showTile(name);
}

function confirmRemove(name) {
  openSheet({
    title: "Karte löschen?",
    html: `<p>${escapeHtml(getManifest()?.tiles[name]?.label?.[uiLang()] || name)} wird vom Gerät entfernt. Routing und Offline-Karte funktionieren dort dann nicht mehr.</p>`,
    actions: [
      { label: "Abbrechen", onClick: closeSheet },
      { label: "Löschen", danger: true, onClick: async () => { closeSheet(); await remove(name); toast("Karte gelöscht."); } },
    ],
  });
}

async function renderList() {
  const el = $("tilesList");
  const names = installedNames();
  const m = getManifest();
  const info = await storageInfo();
  let html = `<div class="list-head">Auf dem Gerät${info.freeBytes > 0 ? ` · frei: ${fmtBytes(info.freeBytes)}` : ""}</div>`;
  if (!names.length) {
    html += `<p class="muted pad">Noch keine Offline-Karte. Ein Feld in der Karte antippen, um es herunterzuladen.</p>`;
  }
  for (const n of names) {
    const st = status(n);
    html += `<button class="list-row" data-tile="${n}">
      <span class="dot" style="background:${COLORS[st] || COLORS.installed}"></span>
      <span class="grow">${escapeHtml(m?.tiles[n]?.label?.[uiLang()] || n)}<small>${n}${st === "update" ? " · Update verfügbar" : ""}</small></span>
      <span class="muted">${fmtBytes(packageSize(n))}</span></button>`;
  }
  el.innerHTML = html;
}

async function loadCatalog(showErrors) {
  $("tilesStatus").textContent = "Katalog wird geladen …";
  try {
    const m = await refreshManifest();
    $("tilesStatus").textContent = `${Object.keys(m.tiles).length} Karten verfügbar · Stand ${m.updated?.slice(0, 10) || "?"}`;
  } catch (e) {
    const m = getManifest();
    $("tilesStatus").textContent = m
      ? "Offline. Angezeigt wird der zuletzt geladene Katalog."
      : "Katalog nicht erreichbar. Für den Download wird Internet benötigt.";
    if (showErrors) toast(e.message, "error");
  }
  refreshGrid();
  renderList();
}

export function initTiles(c) {
  ctx = c;
  $("tilesList").addEventListener("click", ev => {
    const b = ev.target.closest("[data-tile]");
    if (b) { focusTile(b.dataset.tile); showTile(b.dataset.tile); }
  });
  $("tilesRefresh").addEventListener("click", () => loadCatalog(true));
  let listTimer = null;
  onPackagesChange(() => {
    refreshGrid();
    clearTimeout(listTimer);                  // Liste gebündelt neu zeichnen
    listTimer = setTimeout(renderList, 300);
    if (openTile && $("sheet").classList.contains("show")) {
      const { html, p } = tileSheetHtml(openTile);
      if (!!p !== openTileBusy) showTile(openTile);      // Knöpfe anpassen (Start/Ende)
      else $("sheetBody").innerHTML = html;
    }
    if (ctx.map) reloadOfflineSources(ctx.map);
    if (map) reloadOfflineSources(map);
  });
}

function focusTile(name) {
  const b = tileBounds(name);
  if (b && map) map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, maxZoom: 7, duration: 600 });
}

/* Bildschirm öffnen (optional mit vorgewählter Kachel) */
export function showTilesScreen(name) {
  if (!map) {
    map = createMap($("tilesMap"), { center: [14, 47], zoom: 3.5, overlays: false, rotate: false });
    map.on("load", () => {
      setupLayers();
      if (name) { focusTile(name); showTile(name); }
    });
    loadCatalog(false);
  } else {
    setTimeout(() => map.resize(), 50);
    loadCatalog(false);
    if (name) { focusTile(name); showTile(name); }
  }
}
