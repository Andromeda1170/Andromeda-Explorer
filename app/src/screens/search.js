/* ============================================================
 * Suche: Namen (offline, ergänzt um online) und Umgebungssuche
 * (Kategorien wie im Navigator der Website), Treffer auf der Karte.
 * ============================================================ */
import { $, escapeHtml } from "../core/ui.js";
import { searchOffline, searchOnline, searchNearby, searchInBounds, searchTiles, preloadSearch, searchSmart, fold, routesAround, routesInView, alongKm } from "../core/search.js";
import { setSetting } from "../core/settings.js";
import { tx } from "../core/tx.js";
import { parseQuery } from "../core/query.js";
import { lastPosition } from "../core/location.js";
import { POI_GROUPS, POI_CATS, poiInfo, drawEmojiIcon, registerIconMaker, addBadges, badgeSuffix, markSuffix, specEmoji, emojiForPlace, badgesHtml, doctorSpec } from "../core/poicats.js";
import { imageData } from "../core/osmc.js";
import { placeInfo, showPlace, showWholeRoute, showRouteSheet, showRoutesSheet, specText } from "./mapinfo.js";
import { uiLang } from "../core/i18n-start.js";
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
  fixScope();
  updatePlaceholder();
  render();
  setTimeout(() => $("searchInput").focus(), 50);
}

/* Hinweis „7 × Trinkwasser“ angetippt: dieselbe Liste wie vorhin zeigen */
function reopenList() {
  const v = reopenView;
  $("searchScreen").hidden = false;
  document.body.classList.add("searching");
  if (!unregisterBack) unregisterBack = ctx.pushBack(close);
  preloadSearch();
  scope = v.scope;
  $("searchInput").value = v.q;
  $("searchClear").hidden = !v.q;
  updatePlaceholder();
  frozen = v;
  try { v.rerun(); } finally { frozen = null; }
}

export function closeSearch() { if (!$("searchScreen").hidden) close(); }

function close() {
  $("searchScreen").hidden = true;
  document.body.classList.remove("searching");
  $("searchInput").blur();
  if (unregisterBack) { unregisterBack(); unregisterBack = null; }
}

/* Beim Wiederöffnen einer Ergebnisliste gelten Kartenmitte und Ausschnitt von damals */
let frozen = null;
function center() {
  if (frozen) return frozen.center;
  const c = ctx.map.getCenter();
  return [c.lng, c.lat];
}
function myPos() {
  const me = lastPosition();
  return me ? [me.lon, me.lat] : null;
}
/* Bezugspunkt der Suche: eigener Standort oder Kartenmitte */
function origin() {
  return (scope === "near" && myPos()) || center();
}
function viewBounds() {
  if (frozen) return frozen.bounds;
  const b = ctx.map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
}
const SCOPE_TITLE = { near: "In der Nähe", map: "Im Kartenausschnitt", route: "Entlang der Route" };

/* ---------- Anzeige ---------- */
function fmtDist(km) {
  if (km == null) return "";
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km < 10 && !Number.isInteger(km) ? km.toFixed(1).replace(".", ",") : Math.round(km)} km`;
}

/* Trefferliste: Gebühr und Parkdauer kurz (Parkplätze, Toiletten) */
function feeWords(it) {
  return [it.fee === 1 ? "gebührenpflichtig" : it.fee === 0 ? "kostenlos" : "", it.ms ? "Parkdauer begrenzt" : ""];
}

/* Art des Treffers: bei Ärzten die Fachrichtung, Allgemeinmedizin hervorgehoben */
function kindPart(it, info) {
  if (it.kind === "doctors" && it.sp) {
    const t = escapeHtml(specText(it.sp, uiLang() === "en"));
    return doctorSpec(it.sp) === "gp" ? `<strong class="gp">${t}</strong>` : t;
  }
  return it.name ? escapeHtml(info.label) : "";
}

/* Symbol wie auf der Karte: Emoji (Ärzte je Fachrichtung), Münze, Uhr */
function icoHtml(it, info) {
  return `<span class="poi-ico sm" style="border-color:${info.color}">${emojiForPlace(it.kind, it, info.emoji)}${badgesHtml(it, it.kind)}</span>`;
}

function row(it, idx) {
  const info = placeInfo(it.kind, it);
  const title = it.name || info.label;
  const near = it.dist == null ? "" : it.route && it.dist < 0.05 ? "direkt hier" : `↔ ${fmtDist(it.dist)}`;
  const len = it.route && it.route.l ? `${String(it.route.l).replace(".", ",")} km lang` : "";   // Länge (neuere Suchdateien)
  const join = (head, rest) => [head, ...rest.filter(Boolean).map(escapeHtml)].filter(Boolean).join(" · ");
  const head = kindPart(it, info);
  const sub = it.alongKm != null
    ? join(head, [...feeWords(it), it.ele != null ? `▲ ${it.ele} m` : "", `nach ${fmtDist(Math.max(0, it.alongKm))}`,
        it.dist < 0.03 ? "an der Route" : `${fmtDist(it.dist)} neben der Route`])
    : join(head, [...feeWords(it), len, it.ele != null ? `▲ ${it.ele} m` : "", it.ctx, near]);
  return `<li data-idx="${idx}">${icoHtml(it, info)}
    <span><b>${escapeHtml(title)}</b><small>${sub}</small></span></li>`;
}

let current = [];     // angezeigte Treffer (für Antippen)
let scope = null;     // "near" (eigener Standort) | "map" (Kartenausschnitt) | "route" (entlang der Route)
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
  // gleich in der Sprache der Oberfläche setzen (nicht erst über die Übersetzung im Hintergrund)
  $("searchInput").placeholder = tx("Suche …");
}
function fixScope() {
  if (scope === "route" && !hasRoute()) scope = null;
  if (scope === "near" && !myPos()) scope = null;
  if (!scope) scope = myPos() ? "near" : "map";
}
function scopeSwitch() {
  fixScope();
  updatePlaceholder();
  const opts = [];
  if (myPos()) opts.push(["near", "In der Nähe"]);
  opts.push(["map", "Kartenausschnitt"]);
  if (hasRoute()) opts.push(["route", "Entlang der Route"]);
  if (opts.length < 2) return "";
  return `<div class="seg search-scope">${opts.map(([id, label]) =>
    `<button type="button" data-scope="${id}" class="${scope === id ? "active" : ""}">${label}</button>`).join("")}</div>`;
}

/* Höchster Abstand bei „Entlang der Route“ */
const ALONG_STEPS = [0.1, 0.2, 0.4, 0.7, 1];
let lastAlong = null;            // zuletzt gewählte Kategorie entlang der Route (zum Neuladen)
function alongDist() {
  const cur = alongKm();
  return `<div class="along-dist"><span class="muted">Höchstens so weit neben der Route:</span>
    <div class="seg">${ALONG_STEPS.map(k => `<button type="button" data-along-km="${k}" class="${Math.abs(k - cur) < 0.001 ? "active" : ""}">${fmtDist(k)}</button>`).join("")}</div></div>`;
}

function renderHome() {
  current = [];
  lastAlong = null;
  const sw = scopeSwitch();
  // Gruppen ohne Kachel (Sport & Freizeit, Öffentliches) nur über die Textsuche
  const groups = Object.entries(POI_GROUPS).filter(([, g]) => g.tiles !== false).map(([gid, g]) => {
    const cats = Object.entries(POI_CATS).filter(([, c]) => c.group === gid);
    return `<h3 class="cat-head" style="color:${g.color}">${escapeHtml(g.label)}</h3>
      <div class="cat-grid">${cats.map(([id, c]) =>
        `<button type="button" class="cat-btn" data-cat="${id}"><span>${c.emoji}</span>${escapeHtml(c.label)}</button>`).join("")}</div>`;
  }).join("");
  const routes = `<h3 class="cat-head" style="color:#2f6f3e">Wander- und Radwege</h3>
      <div class="cat-grid">${Object.entries(ROUTE_CATS).map(([id, c]) =>
        `<button type="button" class="cat-btn" data-rcat="${id}"><span>${c.emoji}</span>${escapeHtml(c.label)}</button>`).join("")}</div>`;
  $("searchBody").innerHTML = scope === "route"
    ? `${sw}${alongDist()}${noIndexNote()}<h2 class="search-sec">Entlang der Route</h2>${groups}`
    : `${sw}${noIndexNote()}<h2 class="search-sec">${SCOPE_TITLE[scope]}</h2>${routes}${groups}`;
}

function render() {
  const q = $("searchInput").value.trim();
  $("searchClear").hidden = !q;
  if (!q) { renderHome(); return; }
  runQuery(q);
}

async function runQuery(q) {
  const my = ++seq;
  lastAlong = null;
  fixScope();
  const c = origin();
  $("searchBody").innerHTML = `<p class="muted"><span class="spinner"></span> Wird gesucht …</p>`;
  let offline = [], smart = null;
  let pq = parseQuery(q);
  // „Entlang der Route“ gewählt: Kategorien („Trinkwasser“) wie „Trinkwasser entlang der Route“
  if (scope === "route" && hasRoute() && !(pq && pq.anchor && pq.anchor.type !== "route" && pq.anchor.type !== "center" && pq.anchor.type !== "me")) {
    const p2 = parseQuery(`${q} entlang der Route`);
    if (p2 && p2.cats.length && p2.anchor && p2.anchor.type === "route") pq = p2;
  }
  // „Kartenausschnitt“ gewählt: „Friedhof“ wie „Friedhof im Kartenausschnitt“
  if (scope === "map" && pq && pq.anchor && pq.anchor.type === "center") pq.anchor = { type: "view" };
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
  $("searchBody").innerHTML = `${noIndexNote()}${smart && smart.route && pq.radius == null ? alongDist() : ""}${head}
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
  if (sm) sm.addEventListener("click", () => { showOnMap(smart.items, `${pq.emoji} ${smart.items.length} × ${smartTitle(pq, smart)}`, () => runQuery(q)); close(); });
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
  return { center: c, me: me ? [me.lon, me.lat] : null, route, bounds: viewBounds() };
}

function smartTitle(pq, r) {
  const a = r.anchor;
  if (!a) return pq.label;
  if (a.type === "route") return `${pq.label} entlang der ${a.name === "Tour" ? "Tour" : "Route"}`;
  if (a.type === "view") return `${pq.label} im Kartenausschnitt`;
  const where = a.type === "place" ? (pq.mode === "in" && !r.widened ? `in ${a.name}` : `bei ${a.name}`)
    : "in der Nähe";
  return `${pq.label} ${where}`;
}

function smartSection(pq, r) {
  const a = r.anchor;
  let sub = "";
  if (!a) sub = r.note;
  else if (a.type === "view") sub = r.routes ? `${r.items.length || "Keine"} Treffer` : r.total > r.items.length
    ? `${r.items.length} von ${r.total} Treffern, die nähesten zur Kartenmitte` : `${r.items.length || "Keine"} Treffer`;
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
  const inMap = scope === "map";
  const c = origin();
  $("searchBody").innerHTML = `<p class="muted"><span class="spinner"></span> ${escapeHtml(info.label)} ${inMap ? "im Kartenausschnitt" : "in der Nähe"} …</p>`;
  if (!searchTiles().length) { $("searchBody").innerHTML = noIndexNote(); return; }
  let items, sub;
  if (inMap) {
    const r = await searchInBounds([cat], viewBounds(), c);
    items = r.items;
    sub = !r.total ? "nichts im Kartenausschnitt"
      : r.total > items.length ? `${items.length} von ${r.total}, die nähesten zur Kartenmitte` : `${items.length} im Kartenausschnitt`;
  } else {
    const r = await searchNearby([cat], c);
    items = r.items;
    sub = items.length ? `${items.length} im Umkreis von ${Math.round(r.radius)} km` : "nichts im Umkreis von 15 km";
  }
  if (my !== seq) return;
  current = items;
  $("searchBody").innerHTML = `
    ${nearbyHead(`${info.emoji} ${escapeHtml(info.label)} ${inMap ? "im Kartenausschnitt" : "in der Nähe"}`, sub)}
    ${items.length ? `<button type="button" class="btn primary block" id="nearbyMap">Auf der Karte zeigen</button>${renderList(items)}` : ""}`;
  $("nearbyBack").addEventListener("click", renderHome);
  const m = $("nearbyMap");
  if (m) m.addEventListener("click", () => { showOnMap(items, `${info.emoji} ${items.length} × ${info.label}`, () => runNearby(cat)); close(); });
}

/* Kategorie entlang der Route (Navigation, offene Tour oder Planung) */
async function runAlong(cat) {
  const my = ++seq;
  lastAlong = cat;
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
    ${alongDist()}
    ${items.length ? `<button type="button" class="btn primary block" id="nearbyMap">Auf der Karte zeigen</button>${renderList(items)}` : ""}`;
  $("nearbyBack").addEventListener("click", renderHome);
  const m = $("nearbyMap");
  if (m) m.addEventListener("click", () => { showOnMap(items, `${info.emoji} ${items.length} × ${info.label}`, () => runAlong(cat)); close(); });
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
/* Netz der Wege: lokal, regional, national (national auch international).
 * Mehrfachauswahl, mindestens eines bleibt gewählt; gilt für alle Wegarten. */
const NETS = [["loc", "Lokal"], ["reg", "Regional"], ["nat", "National"]];
const netOf = r => (r && r.n >= 3 ? "nat" : r && r.n === 2 ? "reg" : "loc");
let netSel = new Set(NETS.map(n => n[0]));
try { const v = JSON.parse(localStorage.getItem("ae.routeNets") || "null"); if (Array.isArray(v) && v.some(x => NETS.some(n => n[0] === x))) netSel = new Set(v.filter(x => NETS.some(n => n[0] === x))); } catch {}

async function runRoutesNear(t) {
  const my = ++seq;
  const cat = ROUTE_CATS[t];
  const inMap = scope === "map";
  const where = inMap ? "im Kartenausschnitt" : "in der Nähe";
  $("searchBody").innerHTML = `<p class="muted"><span class="spinner"></span> ${escapeHtml(cat.label)} ${where} …</p>`;
  let r = { items: [], radius: 12, total: 0 };
  try { r = inMap ? await routesInView(viewBounds(), center(), t) : await routesAround(...origin(), t); } catch (e) { console.warn(e); }
  if (my !== seq) return;
  const all = r.items.map(it => ({ ...it, dist: it.dist }));
  const draw = () => {
    const items = all.filter(it => netSel.has(netOf(it.route)));
    current = items;
    const cut = inMap && r.total > all.length;      // Obergrenze erreicht: nur die nähesten
    const sub = inMap
      ? (!items.length ? "keine im Kartenausschnitt" : cut ? `${items.length}, die nähesten zur Kartenmitte` : `${items.length} im Kartenausschnitt`)
      : (items.length ? `${items.length} im Umkreis von ${r.radius} km` : `keine im Umkreis von ${r.radius} km`);
    const chips = `<div class="seg-scroll disc-chips route-nets">${NETS.map(([k, l]) =>
      `<button type="button" data-net="${k}" class="${netSel.has(k) ? "active" : ""}" aria-pressed="${netSel.has(k)}">${netSel.has(k) ? `<span aria-hidden="true">✓</span>` : ""}<span>${l}</span></button>`).join("")}</div>`;
    $("searchBody").innerHTML = `
      ${nearbyHead(`${cat.emoji} ${escapeHtml(cat.label)} ${where}`, sub)}
      ${all.length ? chips : ""}
      ${items.length ? `<button type="button" class="btn primary block" id="nearbyMap">Auf der Karte zeigen</button>${renderList(items)}`
        : all.length ? `<p class="muted">Keine Wege in dieser Auswahl.</p>`
        : `<p class="muted">Keine markierten Wege gefunden, oder hier ist keine Offline-Karte installiert.</p>`}`;
    $("nearbyBack").addEventListener("click", renderHome);
    const box = $("searchBody").querySelector(".route-nets");
    if (box) box.addEventListener("click", e => {
      const b = e.target.closest("[data-net]");
      if (!b) return;
      const k = b.dataset.net;
      if (netSel.has(k)) { if (netSel.size === 1) return; netSel.delete(k); } else netSel.add(k);
      try { localStorage.setItem("ae.routeNets", JSON.stringify([...netSel])); } catch {}
      draw();
    });
    const m = $("nearbyMap");
    if (m) m.addEventListener("click", () => { showOnMap(items, `${cat.emoji} ${items.length} ${cat.label}`, () => runRoutesNear(t)); close(); });
  };
  draw();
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

/* Suchtreffer-Symbol, bei Parkplätzen und Toiletten mit Münze und Uhr wie auf der Karte */
function srIcon(sid) {
  const [kind, ...marks] = sid.slice(3).split("~");
  const i = placeInfo(kind);
  return addBadges(drawEmojiIcon(specEmoji(marks) || i.emoji, i.color, 44), marks, 44);
}
function iconFor(kind, it = {}) {
  const id = `sr:${kind}${markSuffix(kind, it)}`;
  if (!ctx.map.hasImage(id)) {
    ctx.map.addImage(id, imageData(srIcon(id)), { pixelRatio: 2 });
    registerIconMaker("sr:", srIcon);
  }
  return id;
}

let routesFocused = false;
const PALETTE = ["#e03131", "#1971c2", "#2f9e44", "#f08c00", "#9c36b5", "#0c8599", "#c2255c", "#5c940d", "#3b5bdb", "#e8590c", "#862e9c", "#087f5b"];
const typeColor = t => (t === "mtb" ? COLORS.mtb : ((COLORS[t] || COLORS.hike)[2] || COLORS.hike[1]));
/* rerun: Liste von vorhin wieder aufbauen (Hinweis oben antippen) */
let reopenView = null;
function showOnMap(items, label, rerun = null) {
  reopenView = rerun ? { rerun, scope, q: $("searchInput").value, center: center(), bounds: viewBounds() } : null;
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
      properties: { idx: i, name: it.name || "", kind: it.kind || "point", icon: iconFor(it.kind, it), col: it.col || "#e8590c" },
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
  reopenView = null;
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
    properties: { idx: 0, name: it.name || "", kind: it.kind || "point", icon: iconFor(it.kind, it) } }] });
  $("searchChip").innerHTML = `${placeInfo(it.kind, it).emoji} ${escapeHtml(it.name || placeInfo(it.kind, it).label)} <span class="x">✕</span>`;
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
    const ak = e.target.closest("[data-along-km]");
    if (ak) { setSetting("alongKm", +ak.dataset.alongKm); if (lastAlong) runAlong(lastAlong); else render(); return; }
    const cb = e.target.closest("[data-cat]");
    if (cb) { if (scope === "route" && hasRoute()) runAlong(cb.dataset.cat); else runNearby(cb.dataset.cat); }
    const rb = e.target.closest("[data-rcat]");
    if (rb) runRoutesNear(rb.dataset.rcat);
  });
  $("searchChip").addEventListener("click", e => {
    if (e.target.closest(".x")) clearMap();
    else if (reopenView) reopenList();
    else if (chipFocus) chipFocus();
    else clearMap();
  });
  const ready = () => ensureLayer();
  onMapReady(ctx.map, ready);
}
