/* ============================================================
 * TourPack-Editor (Mehr → TourPacks erstellen & bearbeiten)
 *
 * Aus einer Planung, einer Aufnahme, einer GPX-Datei oder einer
 * gespeicherten Tour ein TourPack machen – mit allem, was der Editor der
 * Website kann: Titel, Art, Dauer, Schwierigkeit, Beschreibung, Region,
 * Wegpunkte mit Notiz und Fotos, Bildergalerie mit Vorschaubild.
 * Strecken ohne Abbiegehinweise (Aufnahme, GPX) werden im Planer
 * automatisch nachgeplant; man schaut nur noch drüber.
 * Speichern unter Touren, Teilen als .tourpack, Hochladen zu einem
 * Tourhoster (Standard: andromeda-explorer.com).
 * ============================================================ */
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { $, toast, openSheet, closeSheet, escapeHtml, fmtKm, fmtDuration } from "../core/ui.js";
import {
  TP_ACT, newDraft, draftFromPlan, draftFromRec, draftFromGpx, draftFromTour, setRoute, stats, locationPoints,
  hasRegion, sortWaypoints, addImage, imageUrl, dropUnusedImages, persistDraft, loadDraft, discardDraft, resetCaches,
  buildPack, packBytes, fingerprint, isNative, isDirty as draftDirty,
} from "../core/tpdraft.js";
import { saveTour, loadTour, listTours, getTourEntry } from "../core/tourstore.js";
import { listRecs, loadSegs } from "../core/recstore.js";
import { recCoords } from "../core/recstats.js";
import { listRoutes } from "../core/routestore.js";
import { nearestPlace, reverseOnline } from "../core/search.js";
import { onMapReady } from "../core/offlinemap.js";
import { ACTIVITIES } from "../core/routing.js";
import { pickFromScreen } from "../core/picklist.js";
import { listHosts, selectedHost, selectHost, uploadTourpack, hostLabel, hostOf, MAX_UPLOAD_BYTES } from "../core/tourhosts.js";
import * as Acc from "../core/account.js";
import { tx } from "../core/tx.js";

let ctx = null;
let D = null;                 // aktueller Entwurf
let tab = "route";
let unBack = null;
let away = null;              // Editor kurz ausgeblendet (Karte, Planer): Funktion zum Zurückkehren

const REC_ICON = { hiking: { icon: "🥾", label: "Wandern" }, cycling: { icon: "🚲", label: "Radfahren" }, running: { icon: "🏃", label: "Laufen" }, other: { icon: "🧭", label: "Andere Aktivität" } };
const REC_TO_TP = { hiking: "hiking", cycling: "cycling", running: "running", other: "hiking" };
const TP_TO_PLAN = d => d.activity === "cycling" ? (d.roadbike ? "roadbike" : "trekking") : d.activity === "running" ? "running" : "hiking";
const MONTHS = ["Jän", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];

/* ============================================================
 * Öffnen
 * ============================================================ */
export function initTpEditor(c) {
  ctx = c;
  $("tpBack").addEventListener("click", askClose);
  $("tpSave").addEventListener("click", save);
  $("tpShare").addEventListener("click", share);
  $("tpUpload").addEventListener("click", uploadSheet);
  document.querySelectorAll("#tpTabs button").forEach(b => b.addEventListener("click", () => { tab = b.dataset.tab; render(); }));
  $("tpGpxFile").addEventListener("change", onGpxFile);
  $("tpImgFile").addEventListener("change", onImgFiles);
  $("tpBody").addEventListener("input", onInput);
  $("tpBody").addEventListener("change", onInput);
  $("tpBody").addEventListener("click", onClick);
}

/* Mehr → TourPacks: woraus? */
export async function openMenu() {
  const draft = await loadDraft();
  const plan = ctx.plan.currentRoute();
  const item = (act, icon, label, sub = "", enabled = true) =>
    `<button type="button" class="menu-item" data-src="${act}"${enabled ? "" : " disabled"}><span>${icon}</span><span class="grow">${escapeHtml(label)}${sub ? `<small>${escapeHtml(sub)}</small>` : ""}</span></button>`;
  openSheet({
    title: "TourPack erstellen oder bearbeiten",
    html: `${draft ? `<div class="menu-list">${item("draft", "✎", `Weiter bearbeiten: ${draft.title || "Entwurf"}`, "Zuletzt bearbeitetes TourPack")}</div><h3 class="sheet-h">Neu</h3>` : ""}
      <div class="menu-list">
        ${item("plan", "🗺️", "Aus der aktuellen Planung", plan ? `${plan.name} · ${fmtKm(statsOf(plan.coords).distance_m)}` : "Setzt eine Route im Planer voraus", !!plan)}
        ${item("route", "📌", "Aus einer gespeicherten Route", listRoutes().length ? `${listRoutes().length} unter Touren → Routen` : "Noch keine gespeicherten Routen", listRoutes().length > 0)}
        ${item("rec", "⏺️", "Aus einer Aufnahme", listRecs().length ? "Wird für die Abbiegehinweise automatisch nachgeplant" : "Noch keine Aufnahmen", listRecs().length > 0)}
        ${item("gpx", "📄", "Aus einer GPX-Datei", "Etwa aus einer anderen App oder von einer Website")}
      </div>
      <h3 class="sheet-h">Bearbeiten</h3>
      <div class="menu-list">${item("tour", "🎒", "Ein gespeichertes TourPack", listTours().length ? `${listTours().length} unter Touren → Touren` : "Noch keine TourPacks", listTours().length > 0)}</div>`,
  });
  $("sheetBody").querySelectorAll("[data-src]").forEach(b => b.addEventListener("click", () => {
    const s = b.dataset.src;
    if (s === "draft") { closeSheet(); resume(draft); }
    else if (s === "plan") { closeSheet(); openFromPlan(); }
    else if (s === "route") pickRoute();
    else if (s === "rec") pickRec();
    else if (s === "gpx") { closeSheet(); $("tpGpxFile").click(); }
    else if (s === "tour") pickTour();
  }));
}

const statsOf = coords => (coords && coords.length > 1 ? window.AndromedaTour.computeStats(coords) : { distance_m: 0 });

/* Auswahl in derselben Liste wie unter Touren bzw. Aufnahmen */
function pickRoute() {
  closeSheet();
  pickFromScreen({
    title: "Geplante Routen", ids: ["routesTools", "routesList", "routesEmpty"],
    render: ctx.lists.routes, itemSel: "li[data-id]", idAttr: "data-id",
    pushBack: ctx.pushBack, onBack: openMenu,
    onPick: async id => {
      const r = listRoutes().find(x => x.id === id);
      if (!r) return;
      ctx.plan.openSaved(r);
      toast("Route wird berechnet …");
      const route = await ctx.plan.routeReady();
      if (!route) { toast("Die Route ließ sich nicht berechnen, siehe Planer.", "error"); return; }
      openFromPlan();
    },
  });
}

function pickRec() {
  closeSheet();
  pickFromScreen({
    title: "Aufnahmen", ids: ["recTools", "recList", "recEmpty"],
    render: ctx.lists.recs, itemSel: "li[data-rec]", idAttr: "data-rec",
    pushBack: ctx.pushBack, onBack: openMenu,
    onPick: id => openFromRec(listRecs().find(x => x.id === id)),
  });
}

function pickTour() {
  closeSheet();
  pickFromScreen({
    title: "Touren", ids: ["toursTools", "toursList", "toursEmpty"],
    render: ctx.lists.tours, itemSel: "li[data-id]", idAttr: "data-id",
    pushBack: ctx.pushBack, onBack: openMenu,
    onPick: id => openFromTour(id),
  });
}

export function openFromPlan() {
  const r = ctx.plan.currentRoute();
  if (!r) { toast("Im Planer gibt es noch keine Route.", "error"); return; }
  const a = ACTIVITIES[r.activity] || ACTIVITIES.hiking;
  start(draftFromPlan(r, { activity: a.group === "cycling" ? "cycling" : a.group === "running" ? "running" : "hiking", roadbike: r.activity === "roadbike", title: r.name }));
}

export async function openFromRec(entry) {
  if (!entry) return;
  let segs;
  try { segs = await loadSegs(entry.id); } catch { toast("Aufnahme nicht lesbar.", "error"); return; }
  const coords = recCoords(segs);
  if (coords.length < 2) { toast("Die Aufnahme hat zu wenige Punkte.", "error"); return; }
  start(draftFromRec(entry, coords, REC_TO_TP[entry.activity] || "hiking"));
}

export async function openFromTour(id) {
  try {
    const t = await loadTour(id);
    start(draftFromTour(t), { fresh: true });
  } catch (e) { toast("Tour nicht lesbar: " + (e.message || e), "error"); }
}

async function onGpxFile() {
  const f = $("tpGpxFile").files && $("tpGpxFile").files[0];
  $("tpGpxFile").value = "";
  if (!f) return;
  let parsed;
  try { parsed = window.AndromedaGpx.parse(await f.text()); } catch (e) { toast("GPX nicht lesbar: " + (e.message || e), "error"); return; }
  if (!parsed.coords || parsed.coords.length < 2) { toast("Die GPX-Datei enthält keinen Track.", "error"); return; }
  if (D && D.replacing) {                       // „Route ersetzen“
    D.replacing = false;
    setRoute(D, { coords: parsed.coords, hints: parsed.turnInstructions || [], tagSegments: parsed.tagSegments || [] }, (parsed.turnInstructions || []).length > 0);
    changed(); render(); maybeOfferReplan();
    return;
  }
  start(draftFromGpx(parsed, f.name));
}

/* neuen Entwurf beginnen – ein ungespeicherter alter wird nicht stillschweigend verworfen */
async function start(d, { fresh = false } = {}) {
  const old = D || await loadDraft();
  if (old && old.id !== d.id && (old.coords || []).length && draftDirty(old)) {
    openSheet({
      title: "Ungespeicherter Entwurf",
      html: `<p>„${escapeHtml(old.title || "Entwurf")}“ ist noch nicht gespeichert. Verwerfen und das neue TourPack beginnen?</p>`,
      actions: [
        { label: "Alten weiter bearbeiten", onClick: () => { closeSheet(); resume(old); } },
        { label: "Verwerfen", danger: true, onClick: async () => { closeSheet(); await discardDraft(); D = null; begin(d, fresh); } },
      ],
    });
    return;
  }
  await discardDraft();
  begin(d, fresh);
}

function begin(d, fresh) {
  resetCaches();
  D = d;
  sortWaypoints(D);
  D._saved = fresh ? fingerprint(D) : null;
  tab = "route";
  show();
  persistDraft(D);
  fillPlacesOffline();
  maybeOfferReplan();
}

function resume(d) {
  resetCaches();
  D = d;
  show();
}

function show() {
  $("tpEditor").hidden = false;
  document.body.classList.add("tp-open");
  if (!unBack) unBack = ctx.pushBack(() => { unBack = null; askClose(); });
  render();
}

function hideEditor() {
  $("tpEditor").hidden = true;
  document.body.classList.remove("tp-open");
  if (unBack) { unBack(); unBack = null; }
}

function isDirty() { return draftDirty(D); }

function askClose() {
  if (!D) { hideEditor(); return; }
  if (!isDirty()) { close(true); return; }
  openSheet({
    title: "Editor schließen?",
    html: `<p>Die Änderungen an „${escapeHtml(D.title || "TourPack")}“ sind noch nicht gespeichert.</p>
      <p class="muted">„Später weitermachen“ behält den Entwurf: Mehr → TourPacks → Weiter bearbeiten.</p>`,
    actions: [
      { label: "Verwerfen", danger: true, onClick: () => { closeSheet(); close(true); } },
      { label: "Später weitermachen", primary: true, onClick: () => { closeSheet(); persistDraft(D); close(false); } },
    ],
  });
  // „Zurück“ kann das Blatt schließen; der Editor bleibt dann offen
  if (!unBack) unBack = ctx.pushBack(() => { unBack = null; askClose(); });
}

function close(discard) {
  hideEditor();
  if (discard) { discardDraft(); D = null; }
}

function changed() {
  persistDraft(D);
  renderHead();
}

/* ============================================================
 * Nachplanen
 * ============================================================ */
function maybeOfferReplan() {
  if (!D || D.planned || D.coords.length < 2) return;
  const what = D.origin === "rec" ? "Diese Aufnahme" : D.origin === "gpx" ? "Diese GPX-Datei" : "Diese Strecke";
  openSheet({
    title: "Abbiegehinweise ergänzen?",
    html: `<p>${what} enthält keine Abbiegehinweise, ohne diese werden Nutzern der Tour bei der Navigation nur nachträglich berechnete, ungenauere Hinweise angezeigt.</p>
      <p>Es wird empfohlen, die Strecke anhand der OpenStreetMap-Kartendaten nachzuplanen, dies erledigt die App automatisch. Wenn gewünscht lassen sich einzelne Wegpunkte danach auch noch verschieben.</p>`,
    actions: [
      { label: "Nicht nachplanen", onClick: closeSheet },
      { label: "Jetzt nachplanen", primary: true, onClick: () => { closeSheet(); replan(); } },
    ],
  });
}

function replan() {
  if (D.coords.length < 2) { toast("Es gibt noch keine Strecke.", "error"); return; }
  const back = () => show();
  hideEditor();
  away = back;
  ctx.plan.replanForTour(D.coords, TP_TO_PLAN(D), {
    onDone: r => {
      away = null;
      const keepTime = D.duration_h || D.duration_min;
      const dur = { h: D.duration_h, m: D.duration_min };
      setRoute(D, r, true);
      if (keepTime && D.origin === "rec") { D.duration_h = dur.h; D.duration_min = dur.m; }   // echte Zeit der Aufnahme bleibt
      const a = ACTIVITIES[r.activity];
      if (a) { D.activity = a.group === "cycling" ? "cycling" : a.group === "running" ? "running" : "hiking"; if (r.activity === "roadbike") D.roadbike = true; }
      sortWaypoints(D);
      changed();
      tab = "route";
      ctx.showTab("more");
      back();
      toast(`Nachgeplant: ${D.hints.length} ${D.hints.length === 1 ? "Abbiegehinweis" : "Abbiegehinweise"}`, "success");
    },
    onCancel: () => { away = null; ctx.showTab("more"); back(); },
  });
}

/* ============================================================
 * Karte: ansehen, Wegpunkt setzen
 * ============================================================ */
const EMPTY = { type: "FeatureCollection", features: [] };
function drawPreview() {
  const map = ctx.map;
  if (!map.getSource("tpe-line")) {
    map.addSource("tpe-line", { type: "geojson", data: EMPTY });
    map.addSource("tpe-wps", { type: "geojson", data: EMPTY });
    map.addLayer({ id: "tpe-casing", type: "line", source: "tpe-line", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#fff", "line-width": 8 } });
    map.addLayer({ id: "tpe-line", type: "line", source: "tpe-line", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#7048e8", "line-width": 4.5 } });
    map.addLayer({ id: "tpe-wps", type: "circle", source: "tpe-wps", paint: { "circle-radius": 9, "circle-color": "#e8590c", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
    map.addLayer({ id: "tpe-wps-num", type: "symbol", source: "tpe-wps", layout: { "text-field": ["get", "n"], "text-size": 11, "text-font": ["Noto Sans Bold"], "text-allow-overlap": true }, paint: { "text-color": "#fff" } });
  }
  map.getSource("tpe-line").setData(D.coords.length > 1 ? { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: D.coords.map(c => [c[0], c[1]]) } } : EMPTY);
  map.getSource("tpe-wps").setData({ type: "FeatureCollection", features: D.waypoints.map((w, i) => ({ type: "Feature", properties: { n: String(i + 1), id: w.id }, geometry: { type: "Point", coordinates: [w.lon, w.lat] } })) });
}
function clearPreview() {
  const map = ctx.map;
  for (const id of ["tpe-line", "tpe-wps"]) if (map.getSource(id)) map.getSource(id).setData(EMPTY);
}
function fitPreview(tries = 0) {
  const pts = D.coords.length ? D.coords : D.waypoints.map(w => [w.lon, w.lat]);
  if (!pts.length) return;
  // Karte gerade erst sichtbar oder in der Größe geändert: sonst landet
  // fitBounds bei einer leeren Fläche ganz herausgezoomt
  const box = ctx.map.getContainer();
  if ((box.clientWidth < 50 || box.clientHeight < 50) && tries < 10) { setTimeout(() => fitPreview(tries + 1), 100); return; }
  ctx.map.resize();
  let w = 180, s = 90, e = -180, n = -90;
  for (const c of pts) { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); }
  ctx.map.fitBounds([[w, s], [e, n]], { padding: { top: 190, bottom: 60, left: 40, right: 40 }, maxZoom: 15, duration: 400 });
}

/* Editor ausblenden, Karte zeigen, Leiste oben; onTap(ll) → true = fertig.
 * Ohne onTap (nur ansehen) öffnet ein Tipp auf einen Wegpunkt diesen im
 * Editor. focus = [lon, lat]: dorthin statt auf die ganze Tour. Kartenknöpfe
 * und Tableiste sind ausgeblendet (body.tp-map). */
function onMap(text, onTap, doneLabel = "Zurück zum Editor", focus = null) {
  hideEditor();
  ctx.showTab("map");
  document.body.classList.add("tp-map");
  requestAnimationFrame(() => ctx.map.resize());
  onMapReady(ctx.map, () => requestAnimationFrame(() => {
    ctx.map.resize();
    drawPreview();
    if (focus) ctx.map.jumpTo({ center: focus, zoom: Math.max(ctx.map.getZoom(), 16) });
    else fitPreview();
  }));
  // Knopf „Ganze Strecke zeigen“, sobald es etwas zu zeigen gibt
  const canFit = D.coords.length > 1 || D.waypoints.length > 0;
  document.body.classList.toggle("tp-fit", canFit);
  ctx.fitHook = canFit ? () => fitPreview() : null;
  const bar = $("pickBar");
  $("pickText").textContent = text;
  $("pickList").hidden = true;
  $("pickCancel").textContent = doneLabel;
  bar.hidden = false;
  ctx.picking = true;                      // keine Infoblätter zu Kartenobjekten
  const map = ctx.map;
  let unB = null;
  const finish = () => {
    bar.hidden = true; ctx.picking = false; map.off("click", click); $("pickCancel").onclick = null;
    $("pickCancel").textContent = "Abbrechen";
    document.body.classList.remove("tp-map", "tp-fit");
    ctx.fitHook = null;
    requestAnimationFrame(() => ctx.map.resize());
    if (unB) unB();
    clearPreview(); away = null;
    ctx.showTab("more"); show();
  };
  const wpAt = point => {
    if (!map.getLayer("tpe-wps")) return null;
    const f = map.queryRenderedFeatures([[point.x - 12, point.y - 12], [point.x + 12, point.y + 12]], { layers: ["tpe-wps", "tpe-wps-num"] })[0];
    return f && f.properties ? f.properties.id : null;
  };
  const click = e => {
    if (onTap) { if (onTap([e.lngLat.lng, e.lngLat.lat]) !== false) finish(); return; }
    const id = wpAt(e.point);
    if (!id) return;
    finish();
    tab = "wps"; render();
    setTimeout(() => editWaypoint(id), 50);
  };
  map.on("click", click);
  $("pickCancel").onclick = finish;
  unB = ctx.pushBack(() => { unB = null; finish(); });
  away = finish;
}

function addWaypointAt(ll, name = "") {
  const w = { id: crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") : String(Date.now()), name: name || `Wegpunkt ${D.waypoints.length + 1}`, lat: +ll[1].toFixed(6), lon: +ll[0].toFixed(6), ele: null, note: "", images: [] };
  D.waypoints.push(w);
  sortWaypoints(D);
  changed();
  return w;
}

/* ============================================================
 * Region und Ort
 * ============================================================ */
async function fillPlacesOffline() {
  const pts = locationPoints(D);
  if (!pts) return;
  const d = D;
  let any = false;
  for (const k of ["start", "center", "end"]) {
    const L = d.location[k] || (d.location[k] = {});
    if (L.place) continue;
    const p = await nearestPlace(pts[k][0], pts[k][1]).catch(() => null);
    if (p && p.name) { L.place = p.name; if (!L.municipality) L.municipality = p.name; any = true; }
  }
  if (any && d === D) { persistDraft(D); if (tab === "info") render(); }
}

async function fillRegionOnline(btn) {
  const pts = locationPoints(D);
  if (!pts) { toast("Zuerst eine Strecke oder Wegpunkte anlegen.", "error"); return; }
  if (btn) { btn.disabled = true; btn.textContent = "Wird ermittelt …"; }
  try {
    const out = {};
    for (const k of ["start", "center", "end"]) {
      out[k] = await reverseOnline(pts[k][1], pts[k][0]);
      await new Promise(r => setTimeout(r, 1100));            // höchstens eine Anfrage pro Sekunde
    }
    if (!["start", "center", "end"].some(k => out[k].region || out[k].place)) { toast("Keine Adressdaten gefunden.", "error"); return; }
    for (const k of ["start", "center", "end"]) D.location[k] = { ...D.location[k], ...Object.fromEntries(Object.entries(out[k]).filter(([, v]) => v)) };
    changed();
    toast("Region übernommen", "success");
  } catch (e) {
    toast("Ohne Internet geht das nicht: " + (e.message || e), "error");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Region online ermitteln"; }
    render();
  }
}

function editLocation(k) {
  const L = D.location[k] || {};
  const f = (id, label) => `<label class="field"><span>${label}</span><input type="text" id="tpL_${id}" maxlength="80" value="${escapeHtml(L[id] || "")}"></label>`;
  openSheet({
    title: { start: "Start", center: "Mitte", end: "Ende" }[k],
    html: `${f("place", "Ort")}${f("municipality", "Gemeinde")}${f("county", "Bezirk")}${f("region", "Bundesland / Region")}${f("country", "Land")}`,
    actions: [{ label: "Übernehmen", primary: true, onClick: () => {
      for (const id of ["place", "municipality", "county", "region", "country"]) {
        const v = $("tpL_" + id).value.trim();
        if (v) L[id] = v; else delete L[id];
      }
      D.location[k] = L;
      closeSheet(); changed(); render();
    } }],
  });
}

/* ============================================================
 * Anzeige
 * ============================================================ */
function renderHead() {
  $("tpTitle").textContent = D.title.trim() || (D.tourId ? "TourPack bearbeiten" : "Neues TourPack");
  $("tpTabs").querySelector('[data-tab="wps"]').innerHTML = `Wegpunkte${D.waypoints.length ? ` <b class="cnt">${D.waypoints.length}</b>` : ""}`;
  const nImg = D.images.length;
  $("tpTabs").querySelector('[data-tab="img"]').innerHTML = `Fotos${nImg ? ` <b class="cnt">${nImg}</b>` : ""}`;
}

function render() {
  if (!D) return;
  renderHead();
  document.querySelectorAll("#tpTabs button").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  const body = $("tpBody");
  body.innerHTML = tab === "route" ? routeHtml() : tab === "info" ? infoHtml() : tab === "wps" ? wpsHtml() : imgHtml();
  if (tab === "img" || tab === "wps") loadThumbs();
}

const row = (act, label, sub = "") => `<button type="button" class="set-row" data-a="${act}"><span class="set-text">${label}${sub ? `<small>${sub}</small>` : ""}</span><span class="chev">›</span></button>`;

function routeHtml() {
  const st = stats(D);
  const has = D.coords.length > 1;
  const dur = (+D.duration_h || 0) * 3600 + (+D.duration_min || 0) * 60;
  const acts = Object.entries(TP_ACT).map(([id, a]) => `<button type="button" data-act="${id}" class="${D.activity === id ? "active" : ""}">${a.icon} ${a.label}</button>`).join("");
  return `
    ${has ? `<div class="stats tp-stats">
      <div><b>${fmtKm(st.distance_m)}</b><span>Strecke</span></div>
      <div><b>↑ ${Math.round(st.ascent_m)} m</b><span>↓ ${Math.round(st.descent_m)} m</span></div>
      <div><b>${dur ? fmtDuration(dur) : "?"}</b><span>Dauer</span></div></div>` : `<p class="muted">Noch keine Strecke.</p>`}
    ${has ? (D.planned
      ? `<p class="tp-note ok">✓ ${D.hints.length} ${D.hints.length === 1 ? "Abbiegehinweis vorhanden" : "Abbiegehinweise vorhanden"}</p>`
      : `<div class="tp-note warn"><b>Ohne Abbiegehinweise</b><span>Die Navigation kann ohne Abbiegehinweise keine Abbiegungen ankündigen, durch Nachplanung werden diese automatisch ergänzt.</span>
          <button type="button" class="btn primary" data-a="replan">Jetzt nachplanen</button></div>`) : ""}
    <div class="set-group">
      ${has ? row("map", "Auf der Karte ansehen") : ""}
      ${has && D.planned ? row("replan", "Im Planer nachbessern", "Punkte verschieben, Profil wechseln") : ""}
      ${row("replace", has ? "Strecke ersetzen …" : "Strecke wählen …", "Aus Planung, Aufnahme oder GPX-Datei")}
    </div>
    <h2 class="set-h">Art</h2>
    <div class="seg-scroll tp-acts">${acts}</div>
    ${D.activity === "cycling" ? `<div class="set-group"><label class="set-row"><span class="set-text">Rennradtauglich<small>Durchgehend asphaltiert, ohne Schotter- oder grobe Waldwege</small></span><input type="checkbox" class="switch" data-f="roadbike"${D.roadbike ? " checked" : ""}></label></div>` : ""}
    <h2 class="set-h">Empfohlene Monate</h2>
    <div class="tp-months">${MONTHS.map((m, i) => `<button type="button" data-month="${i + 1}" class="${(D.months || []).includes(i + 1) ? "active" : ""}">${m}</button>`).join("")}</div>
    <h2 class="set-h">Geschätzte Dauer</h2>
    <div class="tp-dur">
      <label class="field"><span>Stunden</span><input type="number" inputmode="numeric" min="0" max="99" data-f="duration_h" value="${+D.duration_h || 0}"></label>
      <label class="field"><span>Minuten</span><input type="number" inputmode="numeric" min="0" max="59" step="5" data-f="duration_min" value="${+D.duration_min || 0}"></label>
    </div>`;
}

function stars(cat, label) {
  const v = D.ratings[cat] || 0;
  let s = "";
  for (let i = 1; i <= 5; i++) s += `<button type="button" data-star="${cat}" data-v="${i}" class="${i <= v ? "on" : ""}">${i <= v ? "★" : "☆"}</button>`;
  return `<div class="tp-stars"><span>${label}</span><span class="st">${s}</span>${v ? `<button type="button" class="x" data-star="${cat}" data-v="0" aria-label="Löschen">✕</button>` : ""}</div>`;
}

function locLine(k, label) {
  const L = D.location[k] || {};
  const txt = [L.place, L.county, L.region, L.country].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(", ");
  return `<button type="button" class="set-row" data-loc="${k}"><span class="set-text">${label}<small>${escapeHtml(txt || "?")}</small></span><span class="chev">›</span></button>`;
}

function infoHtml() {
  return `
    <label class="field"><span>Titel</span><input type="text" data-f="title" maxlength="120" value="${escapeHtml(D.title)}" placeholder="z. B. Rundwanderung zum Hochwechsel"></label>
    <label class="field"><span>Beschreibung</span><textarea data-f="description" rows="9" placeholder="Wegbeschreibung, Einkehr, Anreise, Tipps …">${escapeHtml(D.description)}</textarea>
      <small class="muted tp-md">**fett** · *kursiv* · # Überschrift · - Aufzählung · [Text](https://…)</small></label>
    <h2 class="set-h">Schwierigkeit</h2>
    <div class="set-group tp-starbox">${stars("overall", "Gesamt")}${stars("technique", "Technik")}${stars("condition", "Kondition")}</div>
    <label class="field"><span>Einschätzung (frei)</span><input type="text" data-f="diff_text" maxlength="200" value="${escapeHtml(D.diff_text)}" placeholder="z. B. technisch einfach, aber lang"></label>
    <label class="field"><span>Schlagwörter (mit Beistrich getrennt)</span><input type="text" data-f="tags" maxlength="300" value="${escapeHtml(D.tags.join(", "))}" placeholder="aussicht, hütte, kinderwagen"></label>
    <h2 class="set-h">Region</h2>
    <div class="set-group">${locLine("start", "Start")}${locLine("center", "Mitte")}${locLine("end", "Ende")}</div>
    <p class="muted tp-small">Über die Offline-Karte lässt sich nur die konkrete Ortschaft der Tour ermitteln, für die Ermittlung des Landes, Bundeslandes, Region etc. bitte unten auf „Region online ermitteln“ klicken. Dies ermöglicht auch, dass eine hochgeladene Tour in der Regionssuche aufscheint.</p>
    <button type="button" class="btn block" data-a="region">Region online ermitteln</button>`;
}

function wpsHtml() {
  const list = D.waypoints.map((w, i) => `<li><button type="button" class="tp-wp" data-wp="${escapeHtml(w.id)}">
      <span class="num">${i + 1}</span><span class="grow"><b>${escapeHtml(w.name || "Wegpunkt")}</b>
      <small>${escapeHtml((w.note || "").slice(0, 90)) || "Keine Notiz"}${w.images.length ? ` · 📷 ${w.images.length}` : ""}</small></span>
      ${w.images[0] ? `<img class="th" data-img="${escapeHtml(w.images[0])}" alt="">` : ""}</button></li>`).join("");
  return `
    <div class="row-btns tp-addrow">
      <button type="button" class="btn" data-a="wpmap">+ Auf der Karte setzen</button>
    </div>
    ${D.waypoints.length ? `<ul class="tp-wps">${list}</ul><p class="muted tp-small">Die Reihenfolge folgt der Strecke.</p>`
      : `<div class="empty small"><div class="empty-icon">📍</div><p>Wegpunkte sind Stellen mit Notiz und Fotos, etwa Gipfel, Hütte, Abzweigung oder Aussicht.</p></div>`}`;
}

function imgHtml() {
  const thumb = D.thumbnail || (D.images[0] && D.images[0].path);
  return `
    <button type="button" class="btn primary block" data-a="addimg">+ Fotos hinzufügen</button>
    <p class="muted tp-small">Fotos werden verkleinert (höchstens 1920 Pixel) und ohne Standort- und Kameradaten gespeichert.</p>
    ${D.images.length ? `<div class="tp-grid">${D.images.map((g, i) => `<button type="button" class="tp-ph" data-ph="${i}">
        <img data-img="${escapeHtml(g.path)}" alt="">${g.path === thumb ? `<span class="badge">Vorschau</span>` : ""}${g.caption ? `<span class="cap">${escapeHtml(g.caption)}</span>` : ""}</button>`).join("")}</div>`
      : `<div class="empty small"><div class="empty-icon">🖼️</div><p>Noch keine Fotos. Das erste ist das Vorschaubild in Listen und auf der Website.</p></div>`}`;
}

async function loadThumbs() {
  const d = D;
  for (const img of $("tpBody").querySelectorAll("img[data-img]")) {
    const url = await imageUrl(d, img.dataset.img);
    if (d !== D) return;
    if (url) img.src = url; else img.classList.add("missing");
  }
}

/* ============================================================
 * Eingaben
 * ============================================================ */
function onInput(e) {
  const el = e.target;
  const f = el.dataset && el.dataset.f;
  if (!f) return;
  if (f === "roadbike") D.roadbike = el.checked;
  else if (f === "duration_h") D.duration_h = Math.max(0, Math.min(99, parseInt(el.value, 10) || 0));
  else if (f === "duration_min") D.duration_min = Math.max(0, Math.min(59, parseInt(el.value, 10) || 0));
  else if (f === "tags") D.tags = el.value.split(",").map(s => s.trim()).filter(Boolean).slice(0, 30);
  else D[f] = el.value;
  changed();
}

function onClick(e) {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.act) { D.activity = t.dataset.act; if (D.activity !== "cycling") D.roadbike = false; changed(); render(); return; }
  if (t.dataset.star) { D.ratings[t.dataset.star] = +t.dataset.v; changed(); render(); return; }
  if (t.dataset.month) {
    const m = +t.dataset.month, set = new Set(D.months || []);
    if (set.has(m)) set.delete(m); else set.add(m);
    D.months = [...set].sort((a, b) => a - b);
    t.classList.toggle("active", set.has(m));
    changed();
    return;
  }
  if (t.dataset.loc) { editLocation(t.dataset.loc); return; }
  if (t.dataset.wp) { editWaypoint(t.dataset.wp); return; }
  if (t.dataset.ph != null) { editPhoto(+t.dataset.ph); return; }
  const a = t.dataset.a;
  if (a === "replan") replan();
  else if (a === "map") onMap(`${D.title || "TourPack"} · ${D.waypoints.length} Wegpunkte`, null);
  else if (a === "replace") replaceSheet();
  else if (a === "region") fillRegionOnline(t);
  else if (a === "wpmap") onMap("Stelle für den Wegpunkt antippen", ll => { const w = addWaypointAt(ll); setTimeout(() => { tab = "wps"; render(); editWaypoint(w.id, true); }, 50); return true; }, "Abbrechen");
  else if (a === "addimg") { imgTarget = null; $("tpImgFile").click(); }
}

function replaceSheet() {
  const plan = ctx.plan.currentRoute();
  const recs = listRecs();
  openSheet({
    title: "Strecke ersetzen",
    html: `<div class="menu-list">
      <button type="button" class="menu-item" data-r="plan"${plan ? "" : " disabled"}><span>🗺️</span><span class="grow">Aktuelle Planung<small>${plan ? escapeHtml(plan.name) : "Im Planer gibt es keine Route"}</small></span></button>
      <button type="button" class="menu-item" data-r="rec"${recs.length ? "" : " disabled"}><span>⏺️</span><span class="grow">Aufnahme</span></button>
      <button type="button" class="menu-item" data-r="gpx"><span>📄</span><span class="grow">GPX-Datei</span></button>
    </div><p class="muted">Titel, Beschreibung, Wegpunkte und Fotos bleiben.</p>`,
  });
  $("sheetBody").querySelectorAll("[data-r]").forEach(b => b.addEventListener("click", () => {
    const r = b.dataset.r;
    if (r === "plan") { closeSheet(); setRoute(D, plan, true); sortWaypoints(D); changed(); render(); toast("Strecke übernommen", "success"); }
    else if (r === "gpx") { closeSheet(); D.replacing = true; $("tpGpxFile").click(); }
    else if (r === "rec") {
      closeSheet();
      pickFromScreen({
        title: "Aufnahmen", ids: ["recTools", "recList", "recEmpty"],
        render: ctx.lists.recs, itemSel: "li[data-rec]", idAttr: "data-rec",
        pushBack: ctx.pushBack, onBack: replaceSheet,
        onPick: async id => {
          const entry = recs.find(x => x.id === id);
          if (!entry) return;
          const coords = recCoords(await loadSegs(entry.id));
          setRoute(D, { coords }, false);
          if (entry.stats && entry.stats.moving) { D.duration_h = Math.floor(entry.stats.moving / 3600); D.duration_min = Math.round((entry.stats.moving % 3600) / 300) * 5 % 60; }
          D.origin = "rec";
          sortWaypoints(D); changed(); render(); maybeOfferReplan();
        },
      });
    }
  }));
}

/* ---------- Wegpunkt ---------- */
let imgTarget = null;         // null = Galerie, sonst Wegpunkt-ID

function editWaypoint(id, isNew = false) {
  const w = D.waypoints.find(x => x.id === id);
  if (!w) return;
  const idx = D.waypoints.indexOf(w) + 1;
  openSheet({
    title: `Wegpunkt ${idx}`,
    html: `<label class="field"><span>Name</span><input type="text" id="tpWpName" maxlength="120" value="${escapeHtml(w.name)}"></label>
      <label class="field"><span>Notiz</span><textarea id="tpWpNote" rows="4" maxlength="4000" placeholder="Was gibt es hier? Worauf achten?">${escapeHtml(w.note)}</textarea></label>
      <div class="field"><span>Fotos</span><div class="tp-wpimgs" id="tpWpImgs">
        ${w.images.map(p => `<span class="tp-wpimg"><img data-img="${escapeHtml(p)}" alt=""><button type="button" data-rm="${escapeHtml(p)}" aria-label="Entfernen">✕</button></span>`).join("")}
        <button type="button" class="tp-wpadd" id="tpWpAdd">+ Foto</button></div></div>
      <p class="muted tp-small">${w.lat.toFixed(5)}, ${w.lon.toFixed(5)}</p>`,
    actions: [
      { label: "Löschen", danger: true, onClick: () => { D.waypoints = D.waypoints.filter(x => x !== w); dropUnusedImages(D); closeSheet(); changed(); render(); } },
      { label: "Auf der Karte anzeigen", onClick: () => { keep(); closeSheet(); onMap(w.name || tx("Wegpunkt"), null, "Zurück zum Editor", [w.lon, w.lat]); } },
      { label: "Verschieben", onClick: () => { keep(); closeSheet(); onMap("Neue Stelle antippen", ll => { w.lat = +ll[1].toFixed(6); w.lon = +ll[0].toFixed(6); sortWaypoints(D); changed(); return true; }, "Abbrechen"); } },
      { label: "Fertig", primary: true, onClick: () => { keep(); closeSheet(); render(); } },
    ],
    onClose: keep,
  });
  function keep() {
    const n = $("tpWpName"), t = $("tpWpNote");
    if (!n) return;
    w.name = n.value.trim() || w.name || tx("Wegpunkt");
    w.note = t.value;
    changed();
  }
  const sheet = $("sheetBody");
  (async () => { for (const img of sheet.querySelectorAll("img[data-img]")) { const u = await imageUrl(D, img.dataset.img); if (u) img.src = u; } })();
  $("tpWpAdd").addEventListener("click", () => { keep(); closeSheet(); imgTarget = w.id; $("tpImgFile").click(); });
  sheet.querySelectorAll("[data-rm]").forEach(b => b.addEventListener("click", () => {
    keep();
    w.images = w.images.filter(p => p !== b.dataset.rm);
    dropUnusedImages(D); changed(); editWaypoint(w.id);
  }));
  if (isNew) setTimeout(() => { const i = $("tpWpName"); if (i) { i.focus(); i.select(); } }, 80);
}

/* ---------- Fortschritt (Fotos vorbereiten, TourPack bauen) ---------- */
function busy(on, text = "", frac = null, sub = "") {
  $("tpBusy").hidden = !on;
  if (!on) return;
  $("tpBusyText").textContent = text;
  $("tpBusySub").textContent = sub;
  $("tpBusyBar").hidden = frac == null;
  if (frac != null) $("tpBusyBar").firstElementChild.style.width = `${Math.round(frac * 100)}%`;
}

/* ---------- Fotos ---------- */
async function onImgFiles() {
  const files = [...($("tpImgFile").files || [])];
  $("tpImgFile").value = "";
  if (!files.length) return;
  const target = imgTarget;
  imgTarget = null;
  let ok = 0, bad = 0;
  const todo = files.slice(0, 60);
  busy(true);
  for (const [k, f] of todo.entries()) {
    busy(true, todo.length > 1 ? `Foto ${k + 1} von ${todo.length} wird vorbereitet …` : "Foto wird vorbereitet …", k / todo.length,
      "Verkleinern und Standortdaten entfernen");
    try {
      const path = await addImage(D, f);
      if (target) { const w = D.waypoints.find(x => x.id === target); if (w) w.images.push(path); }
      else D.images.push({ path, caption: "" });
      ok++;
    } catch (e) { console.warn("Foto", e); bad++; }
  }
  busy(false);
  if (files.length > 60) toast("Höchstens 60 Fotos auf einmal. Die übrigen bitte nochmal auswählen.");
  changed();
  if (target) editWaypoint(target); else render();
  if (bad) toast(bad === 1 ? "Ein Foto ließ sich nicht lesen." : `${bad} Fotos ließen sich nicht lesen.`, "error");
  else if (ok) toast(ok === 1 ? "Foto hinzugefügt" : `${ok} Fotos hinzugefügt`, "success");
}

function editPhoto(i) {
  const g = D.images[i];
  if (!g) return;
  const thumb = D.thumbnail || (D.images[0] && D.images[0].path);
  openSheet({
    title: "Foto",
    html: `<img class="tp-big" id="tpBig" alt="">
      <label class="field"><span>Bildunterschrift</span><input type="text" id="tpCap" maxlength="300" value="${escapeHtml(g.caption)}"></label>
      <div class="menu-list">
        ${g.path !== thumb ? `<button type="button" class="menu-item" data-p="thumb"><span>★</span>Als Vorschaubild verwenden</button>` : ""}
        ${i > 0 ? `<button type="button" class="menu-item" data-p="up"><span>↑</span>Weiter nach vorne</button>` : ""}
        ${D.waypoints.length ? `<button type="button" class="menu-item" data-p="wp"><span>📍</span>Zu einem Wegpunkt verschieben</button>` : ""}
      </div>`,
    actions: [
      { label: "Entfernen", danger: true, onClick: () => { D.images.splice(i, 1); dropUnusedImages(D); closeSheet(); changed(); render(); } },
      { label: "Fertig", primary: true, onClick: () => { keep(); closeSheet(); render(); } },
    ],
    onClose: keep,
  });
  function keep() { const c = $("tpCap"); if (c) { g.caption = c.value.trim(); changed(); } }
  imageUrl(D, g.path).then(u => { const im = $("tpBig"); if (im && u) im.src = u; });
  $("sheetBody").querySelectorAll("[data-p]").forEach(b => b.addEventListener("click", () => {
    keep();
    const p = b.dataset.p;
    if (p === "thumb") { D.thumbnail = g.path; D.images.splice(i, 1); D.images.unshift(g); closeSheet(); changed(); render(); }
    else if (p === "up") { D.images.splice(i, 1); D.images.splice(i - 1, 0, g); closeSheet(); changed(); render(); }
    else if (p === "wp") {
      openSheet({
        title: "Zu welchem Wegpunkt?",
        html: `<div class="menu-list">${D.waypoints.map((w, k) => `<button type="button" class="menu-item" data-w="${escapeHtml(w.id)}"><span>${k + 1}</span>${escapeHtml(w.name)}</button>`).join("")}</div>`,
        actions: [{ label: "Zurück", onClick: () => editPhoto(i) }],
      });
      $("sheetBody").querySelectorAll("[data-w]").forEach(bw => bw.addEventListener("click", () => {
        const w = D.waypoints.find(x => x.id === bw.dataset.w);
        D.images.splice(i, 1);
        w.images.push(g.path);
        if (D.thumbnail === g.path) D.thumbnail = null;
        closeSheet(); changed(); render();
      }));
    }
  }));
}

/* ============================================================
 * Speichern, Teilen, Hochladen
 * ============================================================ */
function check() {
  if (D.coords.length < 2) { tab = "route"; render(); toast("Das TourPack braucht eine Strecke.", "error"); return false; }
  if (!D.title.trim()) {
    tab = "info"; render();
    toast("Bitte einen Titel eingeben.", "error");
    setTimeout(() => { const i = $("tpBody").querySelector('[data-f="title"]'); if (i) i.focus(); }, 60);
    return false;
  }
  return true;
}

async function save() {
  if (!check()) return;
  const btn = $("tpSave");
  btn.disabled = true;
  busy(true, "Wird gespeichert …");
  try {
    const pack = await buildPack(D);
    // bearbeitete Touren behalten ihre Herkunft, gelten aber als eigene
    const src = D.tourId && getTourEntry(D.tourId) ? { ...(getTourEntry(D.tourId).source || {}), edited: true } : { editor: true };
    await saveTour(pack, src);
    // ab jetzt kommen die Fotos aus der gespeicherten Tour
    D.tourId = D.id;
    for (const p of Object.keys(D.imgSrc)) D.imgSrc[p] = "tour:" + D.id;
    D._saved = fingerprint(D);
    persistDraft(D);
    renderHead();
    try { localStorage.setItem("ae.toursSeg", "tours"); } catch {}
    toast("Gespeichert unter Touren → Touren", "success");
  } catch (e) {
    toast("Speichern nicht möglich: " + (e.message || e), "error");
  } finally {
    btn.disabled = false;
    busy(false);
  }
}

function fileBase() {
  return (D.title.trim() || "tour").replace(/[^a-zA-Z0-9_\-äöüÄÖÜß ]+/g, "_").trim().slice(0, 80) || "tour";
}

async function share() {
  if (!check()) return;
  busy(true, "TourPack wird erstellt …");
  try {
    const bytes = await packBytes(await buildPack(D));
    busy(false);
    if (!isNative()) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.andromedaexplorer+zip" }));
      a.download = fileBase() + ".tourpack";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      return;
    }
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    const w = await Filesystem.writeFile({ path: `${fileBase()}.tourpack`, data: btoa(bin), directory: Directory.Cache });
    await Share.share({ title: D.title, files: [w.uri], dialogTitle: tx("TourPack teilen") });
  } catch (e) {
    busy(false);
    if (!/cancel/i.test(String(e && e.message))) toast("Teilen nicht möglich: " + (e.message || e), "error");
  }
}

function uploadSheet() {
  if (!check()) return;
  const hosts = listHosts();
  const sel = selectedHost();
  const noRegion = !hasRegion(D);
  let host = sel;
  let me = null;
  openSheet({
    title: "Hochladen",
    html: `<label class="field"${hosts.length < 2 ? " hidden" : ""}><span>Tourhoster</span><select id="tpHost">${hosts.map(h => `<option value="${escapeHtml(h.id)}"${h.id === sel.id ? " selected" : ""}>${escapeHtml(hostLabel(h))}</option>`).join("")}</select></label>
      <div id="tpAcc" class="tp-acc"><p class="muted">Anmeldung wird geprüft …</p></div>
      ${noRegion ? `<div class="tp-note warn"><b>Noch keine Region</b><span>Ohne Bezirk und Bundesland findet man die Tour in der Regionssuche nicht.</span>
        <button type="button" class="btn" id="tpUpRegion">Region online ermitteln</button></div>` : ""}
      <p class="muted">Voraussetzungen:</p>
      <ul class="tp-rules"><li>Nur selbst erstellte Inhalte (Fotos, Texte, Strecke).</li>
        <li>Keine personenbezogenen Daten anderer ohne deren Einwilligung, etwa Gesichter oder Autokennzeichen.</li>
        <li>Keine rechtswidrigen Inhalte.</li></ul>
      <label class="tp-agree"><input type="checkbox" id="tpAgree"> <span>Ich bestätige, dass alle Inhalte von mir selbst stammen, und stimme der Veröffentlichung unter der Lizenz CC BY-SA 4.0 zu.</span></label>
      <div class="tp-progress" id="tpUpProg" hidden><i></i></div>
      <p id="tpUpMsg" class="muted" hidden></p>`,
    actions: [
      { label: "Abbrechen", onClick: closeSheet },
      { label: "Hochladen", primary: true, onClick: doUpload },
    ],
  });
  const btn = [...$("sheetActions").querySelectorAll("button")].pop();
  const refreshBtn = () => { btn.disabled = !($("tpAgree").checked && me && me.logged_in); };
  btn.disabled = true;
  $("tpAgree").addEventListener("change", refreshBtn);
  $("tpHost").addEventListener("change", e => { host = listHosts().find(h => h.id === e.target.value) || sel; loadAccount(); });
  const r = $("tpUpRegion");
  if (r) r.addEventListener("click", async () => { await fillRegionOnline(r); if (hasRegion(D)) r.closest(".tp-note").remove(); });
  loadAccount();

  /* ---- Konto im Dialog ---- */
  const ownCandidate = () => Acc.uploadedTourId(host, D.id) || D.id;
  async function loadAccount() {
    const box = $("tpAcc");
    if (!box) return;
    box.innerHTML = '<p class="muted">Anmeldung wird geprüft …</p>';
    me = await Acc.fetchMe(host);
    renderAccount();
  }
  function renderAccount(fresh) {
    const box = $("tpAcc");
    if (!box) return;
    refreshBtn();
    if (me && me.offline) {
      box.innerHTML = '<p class="warn">Keine Verbindung zum Tourhoster.</p>';
      return;
    }
    if (!me || !me.logged_in) {
      box.innerHTML = `<p>Zum Hochladen ist ein Konto nötig. Es besteht nur aus einem vergebenen Namen und einem Schlüssel, ohne E-Mail-Adresse.</p>
        <div class="acc-btns"><button type="button" class="btn primary" id="tpAccReg">Konto erstellen</button>
          <button type="button" class="btn" id="tpAccLoginShow">Anmelden</button></div>
        <div id="tpAccLogin" hidden>
          <label class="field"><span>Name</span><input id="tpAccName" autocomplete="username" autocapitalize="off" spellcheck="false" class="mono"></label>
          <label class="field"><span>Schlüssel</span><input id="tpAccKey" type="password" autocomplete="current-password" autocapitalize="characters" spellcheck="false" class="mono"></label>
          <button type="button" class="btn primary" id="tpAccLogin2">Anmelden</button>
        </div>
        <p class="muted small-note">Mit einem anderen Gerät verbinden: Mehr → Konto.</p>
        <p class="warn" id="tpAccErr" hidden></p>`;
      const err = m => { const e = $("tpAccErr"); e.textContent = m || ""; e.hidden = !m; };
      $("tpAccLoginShow").onclick = () => { $("tpAccLogin").hidden = false; $("tpAccName").focus(); };
      $("tpAccLogin2").onclick = async ev => {
        ev.target.disabled = true;
        const res = await Acc.login(host, $("tpAccName").value.trim(), $("tpAccKey").value.trim());
        ev.target.disabled = false;
        if (!res.ok) return err(res.status === 401 ? "Name oder Schlüssel stimmt nicht." : res.error);
        loadAccount();
      };
      $("tpAccReg").onclick = async ev => {
        ev.target.disabled = true;
        ev.target.textContent = "Konto wird angelegt …";
        const res = await Acc.register(host);
        if (!res.ok) { ev.target.disabled = false; ev.target.textContent = "Konto erstellen"; return err(res.error); }
        me = await Acc.fetchMe(host);
        renderAccount(true);
      };
      return;
    }
    const acc = Acc.storedAccount(host);
    const own = (me.tours || []).find(t => t.id === ownCandidate() && t.published);
    const how = me.direct_publish ? "Die Tour erscheint sofort." : "Die Tour wird vor der Veröffentlichung geprüft.";
    box.innerHTML = `<p>Angemeldet als <b class="mono">${escapeHtml(me.name)}</b>. ${how}</p>
      ${fresh && acc ? `<div class="tp-note ok"><b>Konto erstellt</b><span>Schlüssel: <b class="mono">${escapeHtml(acc.key)}</b><br>Name und Schlüssel sind in der App gespeichert (Mehr → Konto). Für ein neues Handy oder die Website zusätzlich sicher aufbewahren.</span>
        <button type="button" class="btn" id="tpAccCopy">Kopieren</button></div>` : ""}
      ${own ? `<label class="tp-agree"><input type="radio" name="tpMode" value="update" checked> <span>Veröffentlichte Tour „${escapeHtml(own.title || "Ohne Titel")}“ ersetzen</span></label>
        <label class="tp-agree"><input type="radio" name="tpMode" value="new"> <span>Als neue Tour hochladen</span></label>` : ""}`;
    const cp = $("tpAccCopy");
    if (cp) cp.onclick = async () => {
      try { await navigator.clipboard.writeText(`Andromeda-Explorer (${hostOf(host.url)})\nName: ${acc.name}\nSchlüssel: ${acc.key}`); toast("Kopiert."); } catch {}
    };
    refreshBtn();
  }

  async function doUpload() {
    if (!$("tpAgree").checked || !me || !me.logged_in) return;
    selectHost(host.id);
    btn.disabled = true;
    btn.textContent = "Wird hochgeladen …";
    const msg = $("tpUpMsg"), prog = $("tpUpProg");
    msg.hidden = false; msg.className = "muted"; msg.textContent = "TourPack wird erstellt …";
    try {
      const token = await Acc.uploadToken(host);
      if (!token) throw new Error("Zum Hochladen anmelden.");
      const modeEl = document.querySelector('input[name="tpMode"]:checked');
      const update = modeEl && modeEl.value === "update";
      const bytes = await packBytes(await buildPack(D));
      if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`Das TourPack hat ${(bytes.length / 1048576).toFixed(1).replace(".", ",")} MB, höchstens 30 MB sind erlaubt. Bitte weniger Fotos verwenden.`);
      prog.hidden = false;
      msg.textContent = `${(bytes.length / 1048576).toFixed(1).replace(".", ",")} MB zu ${hostOf(host.url)} …`;
      const res = await uploadTourpack(host, bytes, D.title, f => { prog.firstElementChild.style.width = `${Math.round(f * 100)}%`; },
        { token, tourId: update ? ownCandidate() : null, forceNew: !update });
      if (!res.ok) {
        if (res.status === 401) { me = null; renderAccount(); }
        throw new Error(res.message);
      }
      // Server-ID merken: beim nächsten Hochladen wird daraus eine Änderung
      if (res.data && res.data.tour_id) Acc.rememberUpload(host, D.id, res.data.tour_id);
      const direct = !!(res.data && res.data.direct);
      const isUpdate = res.data && res.data.mode === "update";
      openSheet({
        title: "Hochladen",
        html: `<p class="ok">${isUpdate ? "Änderung hochgeladen." : "Hochgeladen."} ${direct
          ? "Die Tour ist veröffentlicht und erscheint in Kürze in der Suche."
          : "Die Tour wird geprüft und danach veröffentlicht."}</p>`,
        actions: [{ label: "Fertig", primary: true, onClick: closeSheet }],
      });
    } catch (e) {
      prog.hidden = true;
      msg.className = "warn";
      msg.textContent = /network|Unable|failed to connect|timeout|resolve host/i.test(String(e.message)) ? "Keine Verbindung zum Tourhoster. Bitte später nochmal versuchen." : String(e.message || e);
      btn.textContent = "Nochmal versuchen";
      refreshBtn();
    }
  }
}

/* ---------- von außen ---------- */
export function isOpen() { return !!D && !$("tpEditor").hidden; }
export function newEmpty() { start(newDraft()); }
