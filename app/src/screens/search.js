/* ============================================================
 * Suche: Namen (offline, ergänzt um online) und Umgebungssuche
 * (Kategorien wie im Navigator der Website), Treffer auf der Karte.
 * ============================================================ */
import { $, escapeHtml } from "../core/ui.js";
import { searchOffline, searchOnline, searchNearby, searchTiles, preloadSearch, searchSmart, fold, routesAround } from "../core/search.js";
import { parseQuery } from "../core/query.js";
import { lastPosition } from "../core/location.js";
import { POI_GROUPS, POI_CATS, poiInfo, drawEmojiIcon } from "../core/poicats.js";
import { imageData } from "../core/osmc.js";
import { placeInfo, showPlace, showWholeRoute, showRouteSheet, showRoutesSheet } from "./mapinfo.js";
import { installedNames } from "../core/packages.js";
import { onMapReady } from "../core/offlinemap.js";
import { setRouteFocus, COLORS } from "../core/offlinemap.js";

let ctx = null;
let unregisterBack = null;
let seq = 0;
let typingTimer = null;
const RESULTS_SRC = "search-results";

/* ---------- Öffnen / Schließen ---------- */
function open() {
  $("searchScreen").hidden = false;
  document.body.classList.add("searching");
  unregisterBack = ctx.pushBack(close);
  preloadSearch();                      // während der Eingabe laden (einige MB)
  if (!hasRoute()) scope = "near";
  updatePlaceholder();
  render();
  setTimeout(() => $("searchInput").focus(), 50);
}

export function closeSearch() { if (!$("searchScreen").hidden) close(); }

function close() {
  $("searchScreen").hidden = true;
  document.body.classList.remove("searching");
  $("searchInput").blur();
  if (unregisterBack) { unregisterBack(); unregisterBack = null; }
}

function center() {
  const c = ctx.map.getCenter();
  return [c.lng, c.lat];
}

/* ---------- Anzeige ---------- */
function fmtDist(km) {
  if (km == null) return "";
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km < 10 ? km.toFixed(1).replace(".", ",") : Math.round(km)} km`;
}

function row(it, idx) {
  const info = placeInfo(it.kind);
  const title = it.name || info.label;
  const near = it.dist == null ? "" : it.route && it.dist < 0.05 ? "direkt hier" : `↔ ${fmtDist(it.dist)}`;
  const len = it.route && it.route.l ? `${String(it.route.l).replace(".", ",")} km lang` : "";   // Länge (neuere Suchdateien)
  const sub = [it.name ? info.label : "", len, it.ele != null ? `▲ ${it.ele} m` : "", it.ctx, near]
    .filter(Boolean).join(" · ");
  if (it.alongKm != null) {
    const off = it.dist < 0.03 ? "an der Route" : `${fmtDist(it.dist)} neben der Route`;
    const sub2 = [it.name ? info.label : "", it.ele != null ? `▲ ${it.ele} m` : "", `nach ${fmtDist(Math.max(0, it.alongKm))}`, off].filter(Boolean).join(" · ");
    return `<li data-idx="${idx}"><span class="poi-ico sm" style="border-color:${info.color}">${info.emoji}</span>
    <span><b>${escapeHtml(title)}</b><small>${escapeHtml(sub2)}</small></span></li>`;
  }
  return `<li data-idx="${idx}"><span class="poi-ico sm" style="border-color:${info.color}">${info.emoji}</span>
    <span><b>${escapeHtml(title)}</b><small>${escapeHtml(sub)}</small></span></li>`;
}

let current = [];     // angezeigte Treffer (für Antippen)
let scope = "near";   // "near" | "route": Kategorien und Suchfragen entlang der Route
let placePick = null; // { q, place, alts }: anderer Ort gleichen Namens

function renderList(items, offset = 0) {
  return `<ul class="result-list">${items.map((it, i) => row(it, offset + i)).join("")}</ul>`;
}

function noIndexNote() {
  if (searchTiles().length) return "";
  const has = installedNames().length > 0;
  return `<p class="note">${has
    ? "Für die Offline-Suche fehlt in den Offline-Karten noch die Suchdatei. Abhilfe: unter Mehr → Offline-Karten aktualisieren."
    : "Für die Offline-Suche zuerst eine Offline-Karte laden (Mehr → Offline-Karten)."}</p>`;
}

function hasRoute() {
  try { return !!env(center()).route; } catch { return false; }
}
function updatePlaceholder() {
  $("searchInput").placeholder = scope === "route" ? "Entlang der Route suchen …" : "Orte, Gipfel, Hütten, Straßen …";
}
function scopeSwitch() {
  if (!hasRoute()) { scope = "near"; updatePlaceholder(); return ""; }
  return `<div class="seg search-scope">
      <button type="button" data-scope="near" class="${scope === "near" ? "active" : ""}">In der Nähe</button>
      <button type="button" data-scope="route" class="${scope === "route" ? "active" : ""}">Entlang der Route</button>
    </div>`;
}

function renderHome() {
  current = [];
  const sw = scopeSwitch();
  const groups = Object.entries(POI_GROUPS).map(([gid, g]) => {
    const cats = Object.entries(POI_CATS).filter(([, c]) => c.group === gid);
    return `<h3 class="cat-head" style="color:${g.color}">${escapeHtml(g.label)}</h3>
      <div class="cat-grid">${cats.map(([id, c]) =>
        `<button type="button" class="cat-btn" data-cat="${id}"><span>${c.emoji}</span>${escapeHtml(c.label)}</button>`).join("")}</div>`;
  }).join("");
  const routes = `<h3 class="cat-head" style="color:#2f6f3e">Wander- und Radwege</h3>
      <div class="cat-grid">${Object.entries(ROUTE_CATS).map(([id, c]) =>
        `<button type="button" class="cat-btn" data-rcat="${id}"><span>${c.emoji}</span>${escapeHtml(c.label)}</button>`).join("")}</div>`;
  $("searchBody").innerHTML = scope === "route"
    ? `${sw}${noIndexNote()}<h2 class="search-sec">Entlang der Route</h2>${groups}`
    : `${sw}${noIndexNote()}<h2 class="search-sec">In der Nähe</h2>${routes}${groups}`;
}

function render() {
  const q = $("searchInput").value.trim();
  $("searchClear").hidden = !q;
  if (!q) { renderHome(); return; }
  runQuery(q);
}

async function runQuery(q) {
  const my = ++seq;
  const c = center();
  $("searchBody").innerHTML = `<p class="muted"><span class="spinner"></span> Suche …</p>`;
  let offline = [], smart = null;
  let pq = parseQuery(q);
  // „Entlang der Route“ gewählt: Kategorien („Trinkwasser“) wie „Trinkwasser entlang der Route“
  if (scope === "route" && hasRoute() && !(pq && pq.anchor && pq.anchor.type !== "route" && pq.anchor.type !== "center" && pq.anchor.type !== "me")) {
    const p2 = parseQuery(`${q} entlang der Route`);
    if (p2 && p2.cats.length && p2.anchor && p2.anchor.type === "route") pq = p2;
  }
  // anderer Ort gleichen Namens gewählt („Aspang“ → „Aspang-Markt“)
  if (pq && pq.anchor && pq.anchor.type === "place" && placePick && placePick.q === q) {
    pq.anchor.pick = placePick.place;
    pq.anchor.alts = placePick.alts;
  }
  try {
    if (pq) smart = await searchSmart(pq, env(c));
  } catch (e) {
    console.warn("Suchfrage", e);
  }
  try {
    offline = await searchOffline(q, c);
  } catch (e) {
    console.warn("Suche", e);
  }
  if (my !== seq) return;
  // „Billa in Liezen“ ohne Treffer, aber der ganze Text ist ein Name (z. B. „Neudorf im Weinviertel“)
  if (smart && !pq.cats.length && !pq.rtype && (!smart.items.length || offline.some(it => fold(it.name) === fold(q)))) smart = null;
  // „Gasthaus Krone“: dieselben Treffer wie die Namenssuche → nur einmal
  if (smart && smart.nameGuess && smart.items.every(a => offline.some(b => b.name === a.name && b.lon === a.lon && b.lat === a.lat))) smart = null;
  current = (smart ? smart.items : []).concat(offline);
  const head = smart ? smartSection(pq, smart) : "";
  // Online nur auf Knopfdruck (Nutzungsregeln von Nominatim: keine Suche beim Tippen)
  $("searchBody").innerHTML = `${noIndexNote()}${head}
    ${smart && offline.length ? `<h2 class="search-sec">Namen</h2>` : ""}
    ${offline.length ? renderList(offline, smart ? smart.items.length : 0) : smart ? "" : `<p class="muted">Offline nichts gefunden.</p>`}
    <div id="searchOnline" class="search-online">
      <button type="button" class="btn block" id="searchOnlineBtn">🌐 Online suchen</button>
      <p class="muted">Sucht zusätzlich über OpenStreetMap (braucht Internet).</p>
    </div>`;
  $("searchOnlineBtn").addEventListener("click", () => runOnline(q, c, offline, my));
  document.querySelectorAll("#searchBody [data-alt]").forEach(b => b.addEventListener("click", () => {
    const a = smart.anchor;
    const chosen = a.alts[+b.dataset.alt];
    const others = [{ name: a.name, kind: a.kind, ctx: a.ctx, lon: a.lon, lat: a.lat }, ...a.alts.filter(x => x !== chosen)];
    placePick = { q, place: chosen, alts: others };
    runQuery(q);
  }));
  const sm = $("smartMap");
  if (sm) sm.addEventListener("click", () => { showOnMap(smart.items, `${pq.emoji} ${smart.items.length} × ${smartTitle(pq, smart)}`); close(); });
}

/* Umgebung für Suchfragen: eigene Position, Route (Navigation > offene Tour > Planung) */
function env(c) {
  const me = lastPosition();
  let route = null;
  try {
    route = (ctx.nav && ctx.nav.routeCoords && ctx.nav.routeCoords())
      || (ctx.activeTab() === "tour" && ctx.tourview && ctx.tourview.routeCoords && ctx.tourview.routeCoords())
      || (ctx.plan && ctx.plan.routeCoords && ctx.plan.routeCoords())
      || (ctx.tourview && ctx.tourview.routeCoords && ctx.tourview.routeCoords());
  } catch {}
  return { center: c, me: me ? [me.lon, me.lat] : null, route };
}

function smartTitle(pq, r) {
  const a = r.anchor;
  if (!a) return pq.label;
  if (a.type === "route") return `${pq.label} entlang der ${a.name === "Tour" ? "Tour" : "Route"}`;
  const where = a.type === "place" ? (pq.mode === "in" && !r.widened ? `in ${a.name}` : `bei ${a.name}`)
    : "in der Nähe";
  return `${pq.label} ${where}`;
}

function smartSection(pq, r) {
  const a = r.anchor;
  let sub = "";
  if (!a) sub = r.note;
  else if (a.type === "route") sub = `${r.items.length || "Keine"} Treffer bis ${fmtDist(r.radius)} neben der ${a.name === "Tour" ? "Tour" : "Route"}${r.total ? ` (${fmtDist(r.total)} lang)` : ""}`;
  else {
    const kind = a.type === "place" ? [placeInfo(a.kind).label, a.ctx].filter(Boolean).join(", ") : "";
    const cnt = r.items.length ? `${r.items.length} im Umkreis von ${fmtDist(r.radius)}` : `nichts im Umkreis von ${fmtDist(r.radius)}`;
    sub = `${kind ? `${kind} · ` : ""}${r.widened ? `Im Ort nichts gefunden, ${cnt}` : cnt}${r.note ? ` · ${r.note}` : ""}`;
  }
  const alts = a && a.type === "place" && a.alts && a.alts.length
    ? `<div class="place-alts"><span class="muted">Anderer Ort:</span>${a.alts.map((p, i) =>
      `<button type="button" class="chip-btn" data-alt="${i}">${escapeHtml(p.name)}<small>${escapeHtml([placeInfo(p.kind).label, p.ctx].filter(Boolean).join(", "))}</small></button>`).join("")}</div>`
    : "";
  const filt = [pq.eleMin != null ? `über ${pq.eleMin} m` : "", pq.eleMax != null ? `unter ${pq.eleMax} m` : "",
    pq.name && pq.cats.length ? `„${pq.name}“` : ""].filter(Boolean).join(", ");
  return `<div class="smart-head">
      <h2 class="search-sec">${pq.emoji} ${escapeHtml(smartTitle(pq, r))}${filt ? ` <small>${escapeHtml(filt)}</small>` : ""}</h2>
      <p class="muted">${escapeHtml(sub)}</p>
      ${alts}
    </div>
    ${r.items.length ? `<button type="button" class="btn primary block" id="smartMap">Auf der Karte zeigen</button>${renderList(r.items)}` : ""}`;
}

async function runOnline(q, c, offline, my) {
  const el = $("searchOnline");
  if (!navigator.onLine) { el.innerHTML = `<p class="muted">Keine Internetverbindung.</p>`; return; }
  el.innerHTML = `<h2 class="search-sec">Online</h2><p class="muted"><span class="spinner"></span> Suche online …</p>`;
  try {
    const res = await searchOnline(q, c);
    if (my !== seq) return;
    // Online-Treffer, die schon offline gefunden wurden, weglassen
    const fresh = res.filter(r => !offline.some(o => o.name === r.name && Math.abs(o.lat - r.lat) < 0.01 && Math.abs(o.lon - r.lon) < 0.01));
    const offset = current.length;
    current = current.concat(fresh);
    el.innerHTML = `<h2 class="search-sec">Online</h2>${fresh.length ? renderList(fresh, offset) : `<p class="muted">Keine weiteren Treffer.</p>`}`;
  } catch (e) {
    if (my !== seq) return;
    el.innerHTML = `<h2 class="search-sec">Online</h2><p class="muted">Online-Suche nicht erreichbar.</p>`;
  }
}

async function runNearby(cat) {
  const my = ++seq;
  const info = poiInfo(cat);
  const c = center();
  $("searchBody").innerHTML = `<p class="muted"><span class="spinner"></span> ${escapeHtml(info.label)} in der Nähe …</p>`;
  if (!searchTiles().length) { $("searchBody").innerHTML = noIndexNote(); return; }
  const { items, radius } = await searchNearby([cat], c);
  if (my !== seq) return;
  current = items;
  $("searchBody").innerHTML = `
    ${nearbyHead(`${info.emoji} ${escapeHtml(info.label)} in der Nähe`, items.length ? `${items.length} im Umkreis von ${Math.round(radius)} km` : "nichts im Umkreis von 15 km")}
    ${items.length ? `<button type="button" class="btn primary block" id="nearbyMap">Auf der Karte zeigen</button>${renderList(items)}` : ""}`;
  $("nearbyBack").addEventListener("click", renderHome);
  const m = $("nearbyMap");
  if (m) m.addEventListener("click", () => { showOnMap(items, `${info.emoji} ${items.length} × ${info.label}`); close(); });
}

/* Kategorie entlang der Route (Navigation, offene Tour oder Planung) */
async function runAlong(cat) {
  const my = ++seq;
  const info = poiInfo(cat);
  const c = center();
  $("searchBody").innerHTML = `<p class="muted"><span class="spinner"></span> ${escapeHtml(info.label)} entlang der Route …</p>`;
  if (!searchTiles().length) { $("searchBody").innerHTML = noIndexNote(); return; }
  const pq = { cats: [cat], words: [], anchor: { type: "route" }, mode: "near", radius: null, eleMin: null, eleMax: null,
    nearest: false, name: "", label: info.label, emoji: info.emoji };
  let r = null;
  try { r = await searchSmart(pq, env(c)); } catch (e) { console.warn("Suche entlang der Route", e); }
  if (my !== seq) return;
  const items = r ? r.items : [];
  current = items;
  const where = r && r.anchor && r.anchor.name === "Tour" ? "Tour" : "Route";
  const sub = r ? `${items.length || "Keine"} Treffer bis ${fmtDist(r.radius)} neben der ${where}${r.total ? ` (${fmtDist(r.total)} lang)` : ""}` : "";
  $("searchBody").innerHTML = `
    ${nearbyHead(`${info.emoji} ${escapeHtml(info.label)} entlang der ${where}`, escapeHtml(sub))}
    ${items.length ? `<button type="button" class="btn primary block" id="nearbyMap">Auf der Karte zeigen</button>${renderList(items)}` : ""}`;
  $("nearbyBack").addEventListener("click", renderHome);
  const m = $("nearbyMap");
  if (m) m.addEventListener("click", () => { showOnMap(items, `${info.emoji} ${items.length} × ${info.label}`); close(); });
}

/* Markierte Wege in der Nähe (aus der Wege-Ebene der Offline-Karte) */
const ROUTE_CATS = {
  hike: { emoji: "🥾", label: "Wanderwege" },
  bike: { emoji: "🚲", label: "Radwege" },
  mtb: { emoji: "🚵", label: "MTB-Strecken" },
};
const BACK_SVG = `<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>`;
function nearbyHead(title, sub = "") {
  return `<div class="nearby-head">
      <button type="button" class="icon-btn nb-back" id="nearbyBack" aria-label="Zurück zu den Kategorien">${BACK_SVG}</button>
      <div class="nb-text"><b>${title}</b>${sub ? `<small>${sub}</small>` : ""}</div>
    </div>`;
}
async function runRoutesNear(t) {
  const my = ++seq;
  const cat = ROUTE_CATS[t];
  const c = center();
  $("searchBody").innerHTML = `<p class="muted"><span class="spinner"></span> ${escapeHtml(cat.label)} in der Nähe …</p>`;
  let r = { items: [], radius: 12 };
  try { r = await routesAround(c[0], c[1], t); } catch (e) { console.warn(e); }
  if (my !== seq) return;
  const items = r.items.map(it => ({ ...it, dist: it.dist }));
  current = items;
  $("searchBody").innerHTML = `
    ${nearbyHead(`${cat.emoji} ${escapeHtml(cat.label)} in der Nähe`, items.length ? `${items.length} im Umkreis von ${r.radius} km` : `keine im Umkreis von ${r.radius} km`)}
    ${items.length ? `<button type="button" class="btn primary block" id="nearbyMap">Auf der Karte zeigen</button>${renderList(items)}`
      : `<p class="muted">Keine markierten Wege gefunden, oder hier ist keine Offline-Karte installiert.</p>`}`;
  $("nearbyBack").addEventListener("click", renderHome);
  const m = $("nearbyMap");
  if (m) m.addEventListener("click", () => { showOnMap(items, `${cat.emoji} ${items.length} ${cat.label}`); close(); });
}

/* ---------- Treffer auf der Karte ---------- */
function ensureLayer() {
  const map = ctx.map;
  if (map.getSource(RESULTS_SRC)) return;
  map.addSource(RESULTS_SRC, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({
    id: "search-results-ring", type: "circle", source: RESULTS_SRC,
    paint: { "circle-radius": 15, "circle-color": "rgba(255,255,255,0)", "circle-stroke-color": ["coalesce", ["get", "col"], "#e8590c"], "circle-stroke-width": 3 },
  });
  map.addLayer({
    id: "search-results", type: "symbol", source: RESULTS_SRC,
    layout: { "icon-image": ["get", "icon"], "icon-allow-overlap": true, "text-field": ["get", "name"],
      "text-font": ["Noto Sans Medium"], "text-size": 11, "text-anchor": "top", "text-offset": [0, 1.3], "text-optional": true },
    paint: { "text-color": "#212529", "text-halo-color": "#ffffff", "text-halo-width": 1.4 },
  });
  map.on("click", "search-results", e => {
    if (ctx.picking) return;
    if (ctx.activeTab() === "plan") return;           // Planen: screens/plan.js (placeAt)
    const f = e.features && e.features[0];
    if (!f) return;
    const it = current[+f.properties.idx];
    if (!it) return;
    if (it.route) showRoutesSheet(ctx, [it.route], [it.lon, it.lat]);   // wie ein Tipp auf den Weg selbst
    else showPlace(ctx, it);
  });
}

function iconFor(kind) {
  const id = `sr:${kind}`;
  if (!ctx.map.hasImage(id)) {
    const info = placeInfo(kind);
    ctx.map.addImage(id, imageData(drawEmojiIcon(info.emoji, info.color, 44)), { pixelRatio: 2 });
  }
  return id;
}

let routesFocused = false;
const PALETTE = ["#e03131", "#1971c2", "#2f9e44", "#f08c00", "#9c36b5", "#0c8599", "#c2255c", "#5c940d", "#3b5bdb", "#e8590c", "#862e9c", "#087f5b"];
const typeColor = t => (t === "mtb" ? COLORS.mtb : ((COLORS[t] || COLORS.hike)[2] || COLORS.hike[1]));
function showOnMap(items, label) {
  ensureLayer();
  // Wege: alle ganz hervorheben (wie beim Antippen eines Weges)
  const rs = items.filter(it => it.route && it.route.id);
  if (rs.length === 1) { setRouteFocus(ctx.map, [rs[0].route.id], typeColor(rs[0].route.t)); routesFocused = true; }
  else if (rs.length) {
    // mehrere Wege: jeder in eigener Farbe (nur in dieser Anzeige), Symbol mit passendem Rand
    rs.forEach((it, i) => { it.col = PALETTE[i % PALETTE.length]; });
    setRouteFocus(ctx.map, rs.map(it => it.route.id), rs.map(it => it.col));
    routesFocused = true;
  }
  else if (routesFocused) { setRouteFocus(ctx.map, null); routesFocused = false; }
  ctx.map.getSource(RESULTS_SRC).setData({
    type: "FeatureCollection",
    features: items.map((it, i) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [it.lon, it.lat] },
      properties: { idx: i, name: it.name || "", kind: it.kind || "point", icon: iconFor(it.kind), col: it.col || "#e8590c" },
    })),
  });
  if (!items.length) { $("searchChip").hidden = false; return; }
  if (items.length > 1) {
    let w = 180, s = 90, e = -180, n = -90;
    for (const it of items) { w = Math.min(w, it.lon); e = Math.max(e, it.lon); s = Math.min(s, it.lat); n = Math.max(n, it.lat); }
    chipFocus = () => ctx.map.fitBounds([[w, s], [e, n]], { padding: 70, maxZoom: 15, duration: 600 });
  } else {
    const it = items[0], z = Math.max(ctx.map.getZoom(), 14);
    chipFocus = () => ctx.map.flyTo({ center: [it.lon, it.lat], zoom: z });
  }
  chipFocus();
  const chip = $("searchChip");
  chip.innerHTML = `${escapeHtml(label)} <span class="x">✕</span>`;
  chip.hidden = false;
}

/* Hinweis oben: antippen = wieder hinschauen, ✕ = entfernen */
let chipFocus = null;

function clearMap() {
  chipFocus = null;
  if (routesFocused) { setRouteFocus(ctx.map, null); routesFocused = false; }
  const src = ctx.map.getSource(RESULTS_SRC);
  if (src) src.setData({ type: "FeatureCollection", features: [] });
  $("searchChip").hidden = true;
}

function zoomFor(kind) {
  if (kind === "city") return 11;
  if (kind === "town") return 12.5;
  if (["village", "suburb", "lake", "valley", "glacier"].includes(kind)) return 13.5;
  if (kind === "address") return 17;
  return 15.5;
}

function pick(idx) {
  const it = current[idx];
  if (!it) return;
  close();
  // Wander-/Radweg: ganz zeigen, unten das Blatt mit „Route planen“
  if (it.route) {
    if (ctx.activeTab() !== "map" && ctx.activeTab() !== "nav") ctx.showTab("map");
    showWholeRoute(ctx, it.route);
    showRouteSheet(ctx, it.route);
    return;
  }
  current = [it];                       // Index 0 im Ergebnis-Layer
  showOnMap([], "");
  ensureLayer();
  ctx.map.getSource(RESULTS_SRC).setData({ type: "FeatureCollection", features: [{
    type: "Feature", geometry: { type: "Point", coordinates: [it.lon, it.lat] },
    properties: { idx: 0, name: it.name || "", kind: it.kind || "point", icon: iconFor(it.kind) } }] });
  $("searchChip").innerHTML = `${placeInfo(it.kind).emoji} ${escapeHtml(it.name || placeInfo(it.kind).label)} <span class="x">✕</span>`;
  chipFocus = () => ctx.map.flyTo({ center: [it.lon, it.lat], zoom: zoomFor(it.kind), duration: 700 });
  chipFocus();
  // aus dem Planer gesucht: als Start, Ziel oder Zwischenpunkt anbieten
  if (ctx.activeTab() === "plan") { setTimeout(() => ctx.plan.planPress({ lng: it.lon, lat: it.lat }, null, it), 750); return; }
  ctx.showTab("map");
  setTimeout(() => showPlace(ctx, it), 750);
}

/* ---------- Start ---------- */
export function initSearch(c) {
  ctx = c;
  $("searchBar").addEventListener("click", open);
  $("searchBack").addEventListener("click", close);
  $("searchClear").addEventListener("click", () => { $("searchInput").value = ""; render(); $("searchInput").focus(); });
  $("searchInput").addEventListener("input", () => {
    clearTimeout(typingTimer);
    typingTimer = setTimeout(render, 220);
  });
  $("searchInput").addEventListener("keydown", e => {
    if (e.key === "Enter") { clearTimeout(typingTimer); render(); $("searchInput").blur(); }
  });
  $("searchBody").addEventListener("click", e => {
    const li = e.target.closest("li[data-idx]");
    if (li) { pick(+li.dataset.idx); return; }
    const sc = e.target.closest("[data-scope]");
    if (sc) { scope = sc.dataset.scope; updatePlaceholder(); render(); return; }
    const cb = e.target.closest("[data-cat]");
    if (cb) { if (scope === "route" && hasRoute()) runAlong(cb.dataset.cat); else runNearby(cb.dataset.cat); }
    const rb = e.target.closest("[data-rcat]");
    if (rb) runRoutesNear(rb.dataset.rcat);
  });
  $("searchChip").addEventListener("click", e => {
    if (e.target.closest(".x") || !chipFocus) clearMap();
    else chipFocus();
  });
  const ready = () => ensureLayer();
  onMapReady(ctx.map, ready);
}
