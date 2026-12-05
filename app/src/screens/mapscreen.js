/* Karte (Startbildschirm): Position, Long-Press-Menü, Hinweis auf
 * fehlende Offline-Karte, Platzhalter für Suche und Aufnahme. */
import { $, openSheet, closeSheet, comingSoon, escapeHtml } from "../core/ui.js";
import { showPlace } from "./mapinfo.js";
import { locate, lastPosition } from "../core/location.js";
import { tileNameFor } from "../core/tilemath.js";
import { status, getManifest, onPackagesChange, mapUpdateSha, isUpdateDismissed, dismissUpdate } from "../core/packages.js";
import { getSettings } from "../core/settings.js";
import { openLayersSheet } from "./layers.js";
import { initMapInfo } from "./mapinfo.js";
import { initMapFollow, setFollow, followState } from "../core/mapfollow.js";
import { setSetting } from "../core/settings.js";
import { uiLang } from "../core/i18n-start.js";
import { initSwipeAway } from "../core/swipeaway.js";

let ctx = null;   // { map, showTab, openTiles, plan }
let lastPress = 0;

/* Standort-Knopf lange gedrückt: dem Standort folgen, Karte nach dem Kompass drehen */
function followSheet() {
  const st = followState();
  const rot = getSettings().followRotate !== false;
  openSheet({
    title: "Standort",
    html: `<div class="set-group">
        <label class="set-row"><span class="set-text">Dem Standort folgen<small>Die Karte bleibt auf den eigenen Standort zentriert und folgt der Blickrichtung des Kompasses. Ein Verschieben der Karte beendet das Folgen.</small></span><input type="checkbox" class="switch" id="flOn"${st.on ? " checked" : ""}></label>
        <label class="set-row"><span class="set-text">Karte nach dem Kompass drehen</span><input type="checkbox" class="switch" id="flRot"${rot ? " checked" : ""}></label>
      </div>`,
    actions: [{ label: "Fertig", primary: true, onClick: closeSheet }],
  });
  $("flOn").addEventListener("change", e => setFollow(e.target.checked, { rotate: getSettings().followRotate !== false, course: false, padBottom: 0 }));
  $("flRot").addEventListener("change", e => {
    setSetting("followRotate", e.target.checked);
    if (followState().on) setFollow(true, { rotate: e.target.checked });
  });
}

export function initMapScreen(c) {
  ctx = c;
  const { map } = c;
  initMapFollow(ctx);
  // Antippen: zum Standort; lange drücken: Folgen und Kompass
  let locTimer = null, locLong = false;
  const lb = $("btnLocate");
  lb.addEventListener("pointerdown", () => { locLong = false; clearTimeout(locTimer); locTimer = setTimeout(() => { locLong = true; followSheet(); }, 550); });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) lb.addEventListener(ev, () => clearTimeout(locTimer));
  lb.addEventListener("contextmenu", e => e.preventDefault());
  // Antippen beim Folgen: Folgen aus
  lb.addEventListener("click", () => { if (locLong) { locLong = false; return; } if (followState().on) setFollow(false); else locate(map); });
  $("btnLayers").addEventListener("click", () => openLayersSheet(ctx));
  initMapInfo(ctx);   // Antippen: Routen und Wegeigenschaften
  // Suche: screens/search.js
  // Hinweise mit ✕ lassen sich auch seitlich wegwischen
  initSwipeAway([$("mapChips"), $("mapBanner")]);
  $("mapBanner").addEventListener("click", ev => {
    const close = ev.target.closest("button[data-dismiss]");
    if (close) { dismissUpdate(close.dataset.dismiss, close.dataset.sha); return; }
    const btn = ev.target.closest("button[data-tile]");
    if (btn) ctx.openTiles(btn.dataset.tile);
  });

  // Long-Press (Touch) bzw. Rechtsklick (PC)
  let pressTimer = null, pressPoint = null;
  const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
  map.on("touchstart", e => {
    if (e.originalEvent.touches.length !== 1) return cancelPress();
    const t = e.originalEvent.target;
    if (t && t.closest && t.closest(".maplibregl-marker")) return cancelPress();   // Punkt verschieben
    pressPoint = e.point;
    const lngLat = e.lngLat, pt = e.point;
    pressTimer = setTimeout(() => { pressTimer = null; onLongPress(lngLat, pt); }, 550);
  });
  map.on("touchmove", e => { if (pressPoint && e.point.dist(pressPoint) > 10) cancelPress(); });
  map.on("touchend", cancelPress);
  map.on("movestart", cancelPress);
  map.on("contextmenu", e => {
    cancelPress();
    if (Date.now() - lastPress < 800) return;   // Android meldet den langen Druck manchmal doppelt
    onLongPress(e.lngLat, e.point);
  });

  map.on("moveend", updateBanner);
  onPackagesChange(updateBanner);
}

function onLongPress(lngLat, point) {
  lastPress = Date.now();
  if (ctx.picking) { if (ctx.pickLongPress) ctx.pickLongPress(lngLat, point); return; }
  const tab = ctx.activeTab();
  if (tab === "plan") { ctx.plan.planPress(lngLat, point); return; }
  if (tab !== "map" && tab !== "nav") return;
  showPlace(ctx, { name: "", kind: "point", lon: lngLat.lng, lat: lngLat.lat });
}

export function updateBanner() {
  if (!ctx) return;
  const el = $("mapBanner");
  const tab = ctx.activeTab();
  if ((tab !== "map" && tab !== "plan") || ctx.map.getZoom() < 7) { el.hidden = true; return; }
  const c = ctx.map.getCenter();
  const name = tileNameFor(c.lng, c.lat);
  let st = status(name);
  if (st === "update") {
    // nur bei neuer Grundkarte, nicht weggeklickt und nicht abgeschaltet
    const sha = mapUpdateSha(name);
    if (!sha || getSettings().mapUpdateHint === false || isUpdateDismissed(name, sha)) { el.hidden = true; return; }
    const label = getManifest()?.tiles[name]?.label?.[uiLang()] || name;
    el.innerHTML = `<span>Für <b>${escapeHtml(label)}</b> gibt es eine neuere Karte.</span><button data-tile="${escapeHtml(name)}">Aktualisieren</button>`
      + `<button class="banner-x" data-dismiss="${escapeHtml(name)}" data-sha="${escapeHtml(sha)}" aria-label="Hinweis schließen">✕</button>`;
    el.hidden = false;
    return;
  }
  if (st === "installed") { el.hidden = true; return; }
  const m = getManifest();
  const label = m?.tiles[name]?.label?.[uiLang()] || name;
  if (st === "available") {
    el.innerHTML = `<span>Hier ist keine Offline-Karte installiert.</span><button data-tile="${escapeHtml(name)}">Herunterladen</button>`;
  } else if (st === "downloading") {
    el.innerHTML = `<span>Karte <b>${escapeHtml(label)}</b> wird geladen …</span><button data-tile="${escapeHtml(name)}">Ansehen</button>`;
  } else {
    el.innerHTML = m
      ? `<span>Für diesen Bereich gibt es noch keine Offline-Karte.</span>`
      : `<span>Kartenkatalog noch nicht geladen.</span><button data-tile="${escapeHtml(name)}">Karten</button>`;
  }
  el.hidden = false;
}
