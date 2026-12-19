/* Touren → Meine Touren (gespeicherte TourPacks) und Entdecken (Suche
 * beim Tourhoster). Dazu das Öffnen von .tourpack-Dateien: über die
 * Dateiauswahl oder von außen („Öffnen mit“ aus WhatsApp, Mail, Dateien). */
import { App } from "@capacitor/app";
import { Filesystem } from "@capacitor/filesystem";
import { $, toast, openSheet, closeSheet, escapeHtml, fmtKm } from "../core/ui.js";
import { listTours, onToursChange, isOwnTour, imageUrl, findBySource, base64ToBytes } from "../core/tourstore.js";
import { looksLikeGpx, openGpxText } from "./gpxopen.js";
import { readTourPack, TourPackError } from "../core/tourpack.js";
import { searchTours, hostName } from "../core/tourhost.js";
import { lastPosition } from "../core/location.js";
import { pickPlace } from "./placepick.js";
import { looksLikePlanFile } from "../core/planfile.js";
import { openSaved, openRemote, openPack, TOUR_ACT } from "./tourview.js";
import { startDiscMap } from "./discmap.js";
import { viewList, renderTools, bindTools, folderRowsHtml, emptyRowHtml, moreBtn, folderTag } from "../core/listtools.js";

let ctx = null;

/* ---------- Meine Touren ---------- */
function subLine(t) {
  const a = TOUR_ACT[t.activity] || TOUR_ACT.hiking;
  const st = t.stats || {};
  return [a.label, st.distance_m != null ? fmtKm(st.distance_m) : "", st.ascent_m ? `↑ ${Math.round(st.ascent_m)} m` : "", t.place || t.region || ""]
    .filter(Boolean).join(" · ");
}

const accTour = t => ({ id: t.id, name: t.title || "", date: t.savedAt || 0, dist: t.stats ? t.stats.distance_m : null,
  act: t.activity, actLabel: (TOUR_ACT[t.activity] || TOUR_ACT.hiking).label, place: `${t.place || ""} ${t.region || ""}`, ll: t.start,
  own: isOwnTour(t), extra: isOwnTour(t) ? "eigene selbst erstellt bearbeitet" : "" });

export function renderTours() { renderMine(); }

function renderMine() {
  const all = listTours();
  const data = viewList("tours", all, accTour);
  renderTools("tours", $("toursTools"), data, Object.fromEntries(Object.entries(TOUR_ACT).map(([k, a]) => [k, `${a.icon} ${a.label}`])));
  $("toursEmpty").hidden = all.length > 0;
  const list = data.rows.map(r => r.item);
  $("toursList").innerHTML = folderRowsHtml(data) + data.rows.map(row => {
    const t = row.item;
    const a = TOUR_ACT[t.activity] || TOUR_ACT.hiking;
    return `<li data-id="${escapeHtml(t.id)}"><span class="ti-thumb" data-thumb="${t.thumb ? escapeHtml(t.thumb) : ""}">${a.icon}</span>
      <span class="grow"><b>${escapeHtml(t.title)}</b><small>${escapeHtml(subLine(t) + folderTag(data, row))}</small></span>${moreBtn(data, t.id)}</li>`;
  }).join("") + emptyRowHtml("tours", data);
  for (const t of list) {
    if (!t.thumb) continue;
    imageUrl(t.id, t.thumb).then(url => {
      const el = document.querySelector(`#toursList li[data-id="${CSS.escape(t.id)}"] .ti-thumb`);
      if (el && url) el.innerHTML = `<img src="${escapeHtml(url)}" alt="">`;
    });
  }
}

/* ---------- Datei öffnen ---------- */
async function openBytes(bytes, name) {
  // Plandatei (.tourplan) → Planer
  if (looksLikePlanFile(bytes)) { ctx.plan.openPlanFile(new TextDecoder().decode(bytes)); return; }
  // GPX → nachplanen oder direkt navigieren
  if (looksLikeGpx(bytes)) { openGpxText(new TextDecoder().decode(bytes), name); return; }
  toast("TourPack wird geprüft …");
  try {
    const pack = await readTourPack(bytes);
    await openPack(pack, name);
  } catch (e) {
    const msg = e instanceof TourPackError ? e.message
      : bytes[0] === 0x3c || bytes[0] === 0xef ? "Die Datei ist weder ein TourPack noch eine GPX- oder Plandatei." : "Diese Datei ist kein gültiges TourPack.";
    openSheet({ title: "TourPack nicht lesbar", html: `<p>${escapeHtml(msg)}</p>${name ? `<p class="muted">${escapeHtml(name)}</p>` : ""}`,
      actions: [{ label: "OK", primary: true, onClick: closeSheet }] });
  }
}

/* Von außen geöffnete Datei (content:// oder file://) */
let lastUri = { url: "", at: 0 };
async function openUri(url) {
  if (!/^(content|file):\/\//i.test(url || "")) return;
  // file://: nur geteilter Speicher, nie die eigenen App-Daten (ein fremdes
  // „Öffnen mit“ könnte sonst Dateien der App selbst einlesen lassen)
  if (/^file:/i.test(url)) {
    let p = "";
    try { p = decodeURIComponent(new URL(url).pathname); } catch { return; }
    if (p.includes("..") || !/^\/(storage|sdcard|mnt\/sdcard)\//.test(p) || /\/Android\/data\//i.test(p)) return;
  }
  // beim Kaltstart kommt dieselbe Datei zweimal (Start-Adresse und Ereignis)
  if (url === lastUri.url && Date.now() - lastUri.at < 10000) return;
  lastUri = { url, at: Date.now() };
  try {
    const r = await Filesystem.readFile({ path: url });
    const bytes = typeof r.data === "string" ? base64ToBytes(r.data) : new Uint8Array(await r.data.arrayBuffer());
    // GPX und Plandateien zeigen ihre Auswahl über der aktuellen Ansicht
    if (!looksLikeGpx(bytes) && !looksLikePlanFile(bytes)) ctx.showTab("tours");
    await openBytes(bytes, decodeURIComponent(url.split("/").pop() || ""));
  } catch (e) {
    toast("Datei lässt sich nicht lesen: " + (e.message || e), "error");
  }
}

/* ---------- Entdecken ---------- */
const disc = {
  q: "", activity: "", roundtrip: false, len: 0,
  months: "",              // empfohlene Monate („6,7,8“), "" = alle
  mode: "me",              // "me" = um den Standort, "place" = um einen gewählten Ort, "" = kein Umkreis
  center: null,            // gewählter Ort { lat, lon, name }
  radius: 50,              // um den Standort (fix)
  placeRadius: 25,         // um den gewählten Ort
  results: [], total: 0, offset: 0, loading: false, point: null, searched: false,
};
/* Jahreszeiten und Monate für den Filter (Empfehlung der Tourersteller) */
const SEASONS = [
  ["", "Alle"], ["3,4,5", "Frühling"], ["6,7,8", "Sommer"], ["9,10,11", "Herbst"], ["12,1,2", "Winter"],
];
const MONTH_SHORT = ["Jän", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const LENGTHS = [
  { label: "Jede Länge" },
  { label: "bis 10 km", max: 10 },
  { label: "10 bis 25 km", min: 10, max: 25 },
  { label: "25 bis 50 km", min: 25, max: 50 },
  { label: "über 50 km", min: 50 },
];
const PAGE = 30;
// keine Skitouren im Andromeda Explorer
const DISC_ACTS = ["hiking", "cycling", "running"];

function renderChips() {
  const acts = [["", "Alle"], ...DISC_ACTS.map(id => [id, `${TOUR_ACT[id].icon} ${TOUR_ACT[id].label}`])];
  $("discAct").innerHTML = acts.map(([id, l]) => `<button type="button" data-act="${id}" class="${disc.activity === id ? "active" : ""}">${escapeHtml(l)}</button>`).join("");
  const extra = (disc.roundtrip ? 1 : 0) + (disc.len ? 1 : 0) + (disc.months ? 1 : 0);
  $("discFilters").innerHTML = `
    <button type="button" data-f="map" class="${disc.mapList ? "active" : ""}">🗺 Auf der Karte</button>
    <button type="button" data-f="me" class="${disc.mode === "me" ? "active" : ""}">📍 Im Umkreis vom Standort</button>
    <button type="button" data-f="place" class="${disc.mode === "place" ? "active" : ""}">🔎 ${disc.mode === "place" && disc.center
      ? `${escapeHtml(disc.center.name)} · ${disc.placeRadius} km` : "Im Umkreis von bestimmtem Ort"}</button>
    <button type="button" data-f="more" class="${extra ? "active" : ""}">Mehr …${extra ? ` (${extra})` : ""}</button>`;
}

function nearPoint() {
  if (disc.mode === "place" && disc.center) return { lat: disc.center.lat, lon: disc.center.lon, label: `um ${disc.center.name}`, radius: disc.placeRadius };
  const me = lastPosition();
  if (me) return { lat: me.lat, lon: me.lon, label: "um den Standort", radius: disc.radius };
  const c = ctx.map.getCenter();
  return { lat: c.lat, lon: c.lng, label: "um die Kartenmitte", radius: disc.radius };
}

function distKm(a, lat, lon) {
  const R = 6371, toR = Math.PI / 180;
  const dLat = (lat - a.lat) * toR, dLon = (lon - a.lon) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(lat * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function runSearch(more = false) {
  if (disc.loading) return;
  if (disc.mapList) {
    if (more) return;
    disc.mapList = false;
    renderChips();
  }
  if (!more) { disc.offset = 0; disc.results = []; }
  const L = LENGTHS[disc.len];
  if (!disc.q && !disc.mode && !disc.roundtrip && !disc.len && !disc.months) {
    disc.searched = false;
    renderResults("Suchbegriff eingeben oder einen Umkreis wählen.");
    return;
  }
  disc.point = disc.mode ? nearPoint() : null;
  disc.loading = true;
  renderResults();
  try {
    const r = await searchTours({
      q: disc.q, activity: disc.activity,
      near: disc.point ? [disc.point.lat, disc.point.lon] : null, radius_km: disc.point ? disc.point.radius : null,
      min_km: L.min, max_km: L.max, roundtrip: disc.roundtrip, months: disc.months, limit: PAGE, offset: disc.offset,
    });
    disc.results = disc.results.concat(r.results);
    disc.total = r.total;
    disc.offset += r.results.length;
    disc.searched = true;
    disc.loading = false;
    renderResults();
  } catch (e) {
    disc.loading = false;
    renderResults(navigator.onLine === false
      ? "Keine Internetverbindung. Heruntergeladene Touren stehen unter „Touren“."
      : "Suche nicht möglich: " + (e.message || e));
  }
}

function renderResults(msg = "") {
  const st = $("discStatus");
  if (disc.loading) st.innerHTML = `<span class="spinner"></span> Wird gesucht …`;
  else if (msg) st.textContent = msg;
  else if (disc.searched && disc.mapList) {
    st.textContent = `${disc.total} Tour${disc.total === 1 ? "" : "en"} im Kartenausschnitt${disc.mapLabel ? " · " + disc.mapLabel : ""}`;
  } else if (disc.searched) {
    st.textContent = disc.total === 0 ? "Keine Touren gefunden." :
      `${disc.total} Tour${disc.total === 1 ? "" : "en"}${disc.point ? " " + disc.point.label : ""}`;
  } else st.textContent = "";
  const host = hostName();
  // Monatsfilter: Touren ohne Angabe stehen am Ende, mit eigener Überschrift
  const firstUnknown = disc.months ? disc.results.findIndex(t => !(Array.isArray(t.months) && t.months.length)) : -1;
  $("discList").innerHTML = disc.results.map((t, i) => {
    const a = TOUR_ACT[t.activity] || TOUR_ACT.hiking;
    const s = t.stats || {};
    const loc = (t.location && (t.location.start || {})) || {};
    const place = loc.place || loc.municipality || loc.region || "";
    // Entfernung zum Startpunkt (ältere Server liefern nur den Mittelpunkt)
    const sc = Array.isArray(t.start_coord) ? t.start_coord : Array.isArray(t.center_coord) ? t.center_coord : null;
    const d = disc.point && sc ? distKm(disc.point, sc[1], sc[0]) : null;
    const sub = [a.label, s.distance_m != null ? fmtKm(s.distance_m) : "", s.ascent_m ? `↑ ${Math.round(s.ascent_m)} m` : "", t.is_roundtrip ? "↻" : "", place].filter(Boolean).join(" · ");
    const saved = findBySource(host, t.id);
    const head = i === firstUnknown ? `<li class="list-subhead">Ohne Angabe zur Jahreszeit</li>` : "";
    return `${head}<li data-i="${i}"><span class="ti-thumb">${t.thumbnail ? `<img src="${escapeHtml(t.thumbnail)}" alt="" loading="lazy">` : a.icon}</span>
      <span class="grow"><b>${escapeHtml(t.title || "Tour")}</b><small>${escapeHtml(sub)}</small>
      ${d != null ? `<small>${d < 10 ? d.toFixed(1).replace(".", ",") : Math.round(d)} km entfernt</small>` : ""}</span>
      ${saved ? `<span class="saved" title="Heruntergeladen">✓</span>` : ""}</li>`;
  }).join("");
  $("discMore").hidden = disc.loading || disc.results.length >= disc.total || !disc.results.length;
}

/* Mehr …: Rundtour und Länge (Umkreis um den Standort fix 50 km) */
function moreSheet() {
  const chips = (attr, list, cur) => list.map(([v, l]) => `<button type="button" data-${attr}="${v}" class="${v === cur ? "active" : ""}">${escapeHtml(l)}</button>`).join("");
  openSheet({
    title: "Weitere Filter",
    html: `<div class="set-group"><label class="set-row"><span class="set-text">↻ Nur Rundtouren</span><input type="checkbox" class="switch" id="discRound"${disc.roundtrip ? " checked" : ""}></label></div>
      <h3 class="sheet-h">Länge</h3>
      <div class="seg-scroll disc-chips" id="discLen">${chips("len", LENGTHS.map((l, i) => [String(i), l.label]), String(disc.len))}</div>
      <h3 class="sheet-h">Jahreszeit</h3>
      <div class="disc-chips wrap" id="discMonths">${chips("mo", [...SEASONS, ...MONTH_SHORT.map((m, i) => [String(i + 1), m])], disc.months)}</div>
      <p class="muted" style="font-size:12.5px;margin:6px 0 0">Nach den empfohlenen Monaten der Touren. Touren ohne Angabe erscheinen getrennt darunter.</p>
`,
    actions: [{ label: "Fertig", primary: true, onClick: closeSheet }],
  });
  const apply = () => { renderChips(); runSearch(); };
  $("discRound").addEventListener("change", e => { disc.roundtrip = e.target.checked; apply(); });
  const pickChip = (id, attr, set) => $(id).addEventListener("click", e => {
    const b = e.target.closest(`[data-${attr}]`);
    if (!b) return;
    set(b.dataset[attr]);
    $(id).querySelectorAll("button").forEach(x => x.classList.toggle("active", x === b));
    apply();
  });
  pickChip("discLen", "len", v => { disc.len = +v; });
  pickChip("discMonths", "mo", v => { disc.months = v; });
}

/* Aus der Karte: die Touren im Kartenausschnitt als Liste */
export function showMapTours(list, label) {
  disc.mapList = true;
  disc.point = null;
  disc.results = list.map(t => ({
    id: t.id, version: t.v, title: t.t, activity: t.a, is_roundtrip: t.rt, thumbnail: t.thumbnail,
    stats: { distance_m: t.km ? t.km * 1000 : null, ascent_m: t.up || null },
    location: { start: { place: t.loc || "" } },
  }));
  disc.total = disc.results.length;
  disc.offset = disc.results.length;
  disc.searched = true;
  disc.mapLabel = label || "";
  renderChips();
  renderResults();
}

/* Kartenansicht: Touren im Ausschnitt als Linien. Übernimmt Art, Rundtour
 * und Länge; Umkreis und Suchbegriff gibt dort der Kartenausschnitt vor. */
function openMap() {
  const L = LENGTHS[disc.len];
  const map = ctx.map;
  const me = lastPosition();
  const target = disc.mode === "place" && disc.center ? [disc.center.lon, disc.center.lat]
    : disc.mode === "me" && me ? [me.lon, me.lat] : null;
  if (target) map.jumpTo({ center: target, zoom: Math.max(map.getZoom(), 11) });
  else if (map.getZoom() < 9) map.jumpTo({ zoom: 10 });
  startDiscMap({
    activity: disc.activity || "", roundtrip: disc.roundtrip, min_km: L.min, max_km: L.max, months: disc.months,
    label: [disc.activity ? TOUR_ACT[disc.activity].label : "", disc.roundtrip ? "Rundtouren" : "", disc.len ? L.label : "",
      disc.months ? (SEASONS.find(x => x[0] === disc.months) || [0, MONTH_SHORT[+disc.months - 1]])[1] : ""].filter(Boolean).join(", "),
  });
}

function placeSearch() {
  pickPlace(ctx, {
    radius: disc.placeRadius,
    onPick: (place, km) => { disc.center = place; disc.placeRadius = km; disc.mode = "place"; renderChips(); runSearch(); },
  });
}

/* ---------- Start ---------- */
export function initTours(c) {
  ctx = c;
  onToursChange(() => { renderMine(); if (disc.results.length) renderResults(); });
  bindTools("tours", $("toursTools"), $("toursList"), renderMine);
  renderMine();
  $("toursList").addEventListener("click", e => {
    const li = e.target.closest("li[data-id]");
    if (li) openSaved(li.dataset.id);
  });
  $("tourOpenFile").addEventListener("click", () => $("tourFile").click());
  $("tourFile").addEventListener("change", async () => {
    const f = $("tourFile").files && $("tourFile").files[0];
    $("tourFile").value = "";
    if (f) openBytes(new Uint8Array(await f.arrayBuffer()), f.name);
  });

  renderChips();
  $("discForm").addEventListener("submit", e => {
    e.preventDefault();
    disc.q = ($("discQ").value || "").trim();
    $("discQ").blur();
    runSearch();
  });
  $("discAct").addEventListener("click", e => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    disc.activity = b.dataset.act; renderChips(); runSearch();
  });
  $("discFilters").addEventListener("click", e => {
    const b = e.target.closest("[data-f]");
    if (!b) return;
    const f = b.dataset.f;
    if (f === "more") return moreSheet();
    if (f === "map") return openMap();
    if (f === "place") return placeSearch();
    disc.mode = disc.mode === "me" ? "" : "me";        // Standort ein/aus
    renderChips(); runSearch();
  });
  $("discList").addEventListener("click", e => {
    const li = e.target.closest("li[data-i]");
    if (!li) return;
    const t = disc.results[+li.dataset.i];
    if (t) openRemote({ id: t.id, version: t.version, host: hostName() });
  });
  $("discMore").addEventListener("click", () => runSearch(true));
  // Erste Suche, sobald „Entdecken“ zum ersten Mal sichtbar wird
  document.querySelector('#toursSeg [data-seg="discover"]').addEventListener("click", () => {
    if (!disc.searched && !disc.loading) runSearch();
  });

  // „Öffnen mit“ von außen
  App.addListener("appUrlOpen", ev => openUri(ev && ev.url)).catch(() => {});
  App.getLaunchUrl().then(r => { if (r && r.url) openUri(r.url); }).catch(() => {});
}

/* Wird „Entdecken“ beim Start schon angezeigt (zuletzt gewählter Reiter), gleich suchen */
export function onToursShown() {
  const pane = $("toursPane-discover");
  if (pane && !pane.hidden && !disc.searched && !disc.loading) runSearch();
}
