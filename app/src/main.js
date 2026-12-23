/* ============================================================
 * Andromeda-Explorer App — Einstieg
 *
 * Fünf Bereiche (untere Leiste): Karte · Touren · Planen ·
 * Aufnahmen · Mehr. Karte und Planen teilen sich eine MapLibre-Karte;
 * die anderen Bereiche liegen als Bildschirme darüber.
 * ============================================================ */
import { isFollowing, followState, setFollow } from "./core/mapfollow.js";
import "maplibre-gl/dist/maplibre-gl.css";
import "./styles.css";

// Gemeinsamer Code der Website (setzt window.AndromedaUtils, AndromedaI18n,
// AndromedaTurns, AndromedaGpx, AndromedaElevation, AndromedaWayStats)
import "./core/lang-init.js";
import "../../www/scripts/utils.js";
import "../../www/scripts/i18n.js";
import "../../www/scripts/lang/de.js";
import "../../www/scripts/lang/en.js";
import "../../www/scripts/lang/en-phrases.js";
import "./lang/en-app.js";
import "./core/i18n-start.js";
import "../../www/scripts/turninstr.js";
import "../../www/scripts/gpx.js";
import "../../www/scripts/elevation.js";
import "../../www/scripts/waystats.js";
import "../../www/scripts/tourdata.js";

import { App } from "@capacitor/app";
import { Nav } from "andromeda-native";
import { $, closeSheet, spinTo, toast } from "./core/ui.js";
import { initKeyboard } from "./core/keyboard.js";
import { createMap, applyMapSettings, onMapReady, migratePoiOff } from "./core/offlinemap.js";
import { attachTo, startLocation } from "./core/location.js";
import { getManifest, refreshManifest, installedNames } from "./core/packages.js";
import { tileBounds } from "./core/tilemath.js";
import { initMapScreen, updateBanner } from "./screens/mapscreen.js";
import * as plan from "./screens/plan.js";
import { initTiles, showTilesScreen } from "./screens/tiles.js";
import { firstRun } from "./screens/firstrun.js";
import { initMore } from "./screens/more.js";
import { initSearch, closeSearch } from "./screens/search.js";
import { initRoutes, renderRoutes } from "./screens/routes.js";
import * as tourview from "./screens/tourview.js";
import * as records from "./screens/records.js";
import * as nav from "./screens/nav.js";
import * as tpeditor from "./screens/tpeditor.js";
import { initTheme } from "./core/theme.js";
import { initPlaces, onPlacesShown } from "./screens/places.js";
import { initAccount, onAccountShown } from "./screens/account.js";
import * as discmap from "./screens/discmap.js";
import { onHelpShown, onLegalShown } from "./screens/help.js";
import { showPlace } from "./screens/mapinfo.js";
import { initTours, onToursShown, renderTours, showMapTours } from "./screens/tours.js";
import { initGpxOpen } from "./screens/gpxopen.js";

const VIEW_KEY = "ae.view";
let activeTab = "map";
const subStack = [];   // geöffnete Unterseiten (tiles, settings, about)
const backStack = [];  // weitere Ebenen, die „Zurück“ schließt (z. B. Suche)

function savedView() {
  try { return JSON.parse(localStorage.getItem(VIEW_KEY) || "null"); } catch { return null; }
}

function initialView() {
  const v = savedView();
  if (v) return v;
  const n = installedNames()[0];
  const b = n && tileBounds(n);
  return b ? { center: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], zoom: 8 } : { center: [14.5, 47.5], zoom: 6 };
}

migratePoiOff();
const map = createMap($("map"), initialView());
onMapReady(map, () => applyMapSettings(map));        // z. B. Wegfarben nach Markierung
/* Nach dem Wechsel aus einer anderen App blieb die Karte manchmal grau, bis man
 * sie bewegt: Android gibt die Zeichenfläche beim Wechsel frei, und MapLibre
 * zeichnet erst bei der nächsten Bewegung neu. Daher beim Zurückkommen neu
 * vermessen und neu zeichnen (zweimal, weil die Fläche manchmal etwas später
 * wieder bereitsteht). Nach einem Verlust des WebGL-Kontexts ebenso. */
function repaintMap() {
  try { map.resize(); map.triggerRepaint(); } catch {}
}
function repaintSoon() {
  requestAnimationFrame(repaintMap);
  setTimeout(repaintMap, 300);
  setTimeout(repaintMap, 1000);
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") repaintSoon(); });
window.addEventListener("focus", repaintSoon);
map.on("webglcontextrestored", repaintSoon);
map.on("moveend", () => {
  const c = map.getCenter();
  try { localStorage.setItem(VIEW_KEY, JSON.stringify({ center: [c.lng, c.lat], zoom: map.getZoom() })); } catch {}
});
attachTo(map);

/* ---------- Bereiche und Unterseiten ---------- */
function showTab(tab) {
  closeSearch();                         // Suche gehört zu Karte/Planer: beim Wechseln schließen
  while (subStack.length) closeSub();
  const prevTab = activeTab;
  activeTab = tab;
  // „tour“ = Tour-Viewer über der Karte, gehört zum Bereich Touren
  const barTab = tab === "tour" ? "tours" : tab === "rec" ? "records" : tab;
  document.querySelectorAll("#tabbar button").forEach(b => b.classList.toggle("active", b.dataset.tab === barTab));
  const onMap = tab === "map" || tab === "plan" || tab === "tour" || tab === "nav" || tab === "rec";
  document.querySelectorAll(".screen").forEach(s => { s.hidden = s.id !== `screen-${tab}`; });
  $("mapChrome").hidden = tab !== "map";
  $("searchBar").hidden = tab !== "map" && tab !== "plan";
  $("planPanel").hidden = tab !== "plan";
  $("tourPanel").hidden = tab !== "tour";
  $("recPanel").hidden = tab !== "rec";
  $("navView").hidden = tab !== "nav";
  document.body.dataset.tab = tab;
  tourview.onTab(tab);
  discmap.onTab(tab);
  records.onTab(tab);
  plan.setPlanVisible(tab !== "tour" && tab !== "nav" && tab !== "rec");
  plan.setPlanEditable(tab === "plan");
  if (tab === "plan" && prevTab !== "plan") plan.expandPanel();
  nav.onTab(tab);
  if (typeof updateCompassBtn === "function") updateCompassBtn();
  document.body.classList.toggle("on-map", onMap);
  document.body.dataset.tab = tab;
  if (onMap) setTimeout(() => map.resize(), 30);
  if (tab === "plan") plan.onShow();
  if (tab === "tours") onToursShown();
  if (tab === "records") records.onRecordsShown();
  updateBanner();
}

/* Unterseiten liegen in ihrem Bildschirm (.screen). Solange eine offen ist,
 * darf dieser nicht mitscrollen: sonst verrutscht die Unterseite (etwa wenn
 * Android ein Auswahlfeld beim Antippen in den sichtbaren Bereich schiebt)
 * und darunter erscheint der Bildschirm. */
function lockParent(el, on) {
  const p = el.parentElement && el.parentElement.closest(".screen");
  if (!p) return;
  if (on) {
    if (!p.classList.contains("sub-open")) { p.dataset.keepScroll = String(p.scrollTop); p.scrollTop = 0; }
    p.classList.add("sub-open");
  } else if (!p.querySelector(":scope > .sub:not([hidden])")) {
    p.classList.remove("sub-open");
    p.scrollTop = +p.dataset.keepScroll || 0;
  }
}

function openSub(name, arg) {
  const el = $(`sub-${name}`);
  el.hidden = false;
  lockParent(el, true);
  subStack.push(name);
  if (name === "tiles") showTilesScreen(arg);
  if (name === "places") onPlacesShown();
  if (name === "account") onAccountShown(arg);
  if (name === "help") onHelpShown();
  if (name === "legal") onLegalShown();
}

function closeSub() {
  const name = subStack.pop();
  if (name) { const el = $(`sub-${name}`); el.hidden = true; lockParent(el, false); }
}

function openTiles(name) {
  if (activeTab !== "more") showTab("more");
  openSub("tiles", name);
}

const ctx = {
  map,
  showTab,
  activeTab: () => activeTab,
  openTiles,
  openSub,
  applyMapSettings: () => applyMapSettings(map),
  plan,
  tourview,
  nav,
  records,
  tpeditor,
  lists: { tours: () => renderTours(), routes: () => renderRoutes(), recs: () => records.onRecordsShown() },
  showPlace: pl => showPlace(ctx, pl),
  /* fn wird bei „Zurück“ aufgerufen; Rückgabe: Funktion zum Abmelden */
  pushBack(fn) { backStack.push(fn); return () => { const i = backStack.indexOf(fn); if (i >= 0) backStack.splice(i, 1); }; },
};

document.querySelectorAll("#tabbar button").forEach(b => b.addEventListener("click", () => showTab(b.dataset.tab)));
document.querySelectorAll("[data-back]").forEach(b => b.addEventListener("click", closeSub));
$("sheetBackdrop").addEventListener("click", closeSheet);

initMapScreen(ctx);
plan.initPlan(ctx);
initTiles(ctx);
initMore(ctx);
tpeditor.initTpEditor(ctx);
initSearch(ctx);
initRoutes(ctx);
tourview.initTourView(ctx);
nav.initNav(ctx);
records.initRecords(ctx);
initTheme(map);
initKeyboard();
initPlaces(ctx);
initAccount(ctx);
discmap.initDiscMap(ctx, { back: () => {
  showMapTours(discmap.visibleTours(), discmap.discFilterLabel());
  showTab("tours");
  const b = document.querySelector('#toursSeg [data-seg="discover"]');
  if (b) b.click();
} });

/* Kompass-Knopf: erscheint, sobald die Karte gedreht ist; Antippen = Norden oben */
function updateCompassBtn() {
  const b = map.getBearing();
  const btn = $("compassBtn");
  btn.hidden = Math.abs(b) < 1 || activeTab === "nav";
  spinTo(btn.querySelector("svg"), -b);
}
map.on("rotate", updateCompassBtn);
$("compassBtn").addEventListener("click", () => {
  // folgt die Karte gedreht dem Standort: Drehen ausschalten, sonst kommt sie gleich wieder
  if (isFollowing() && followState().rotate) setFollow(true, { rotate: false });
  map.easeTo({ bearing: 0, duration: 400 });
});
$("fitBtn").addEventListener("click", () => (ctx.fitHook ? ctx.fitHook() : activeTab === "tour" ? tourview.fitFull() : activeTab === "rec" ? records.fitView() : plan.fitRoute()));
initTours(ctx);
initGpxOpen(ctx);
showTab("map");

/* Android-Zurück-Taste: Sheet → Unterseite → Karte → App verlassen */
App.addListener("backButton", () => {
  if ($("sheet").classList.contains("show")) return closeSheet();
  if (backStack.length) return backStack.pop()();
  if (subStack.length) return closeSub();
  if (activeTab !== "map") return showTab("map");
  App.exitApp();
}).catch(() => {});

/* Katalog im Hintergrund aktualisieren (offline: letzter Stand) */
refreshManifest().catch(() => {}).finally(updateBanner);
if (!getManifest()) updateBanner();
/* Nach einem Absturz der Darstellung (WebView-Renderer) hat die native Seite
 * die Ansicht neu geladen: eine vorher laufende Navigation ist dabei verloren,
 * deren GPS-Dienst wird beendet. Eine Aufnahme meldet sich selbst. */
Nav.renderRecovered().then(r => {
  if (!r || !r.recovered) return;
  if (!nav.isActive()) Nav.stop().catch(() => {});
  toast("Die Anzeige wurde nach einem Fehler der Darstellung neu geladen.");
}).catch(() => {});

startLocation();
firstRun(ctx);
