/* ============================================================
 * Aufnahmen: starten, pausieren, beenden und speichern (mit Name, Art
 * und Notizen), Liste im Bereich „Aufnahmen“, Ansicht mit Karte,
 * Kennzahlen und Höhenprofil, Teilen als GPX, Nachplanen, Löschen.
 * Die Aufzeichnung selbst: core/recorder.js.
 * ============================================================ */
import { uiLocale, uiLang } from "../core/i18n-start.js";
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { $, toast, openSheet, closeSheet, escapeHtml, fmtKm, fmtDuration } from "../core/ui.js";
import {
  onRecording, recording, isRecording, startRecording, pauseRecording, resumeRecording,
  stopRecording, clearRecording, restoreRecording, recElapsed,
} from "../core/recorder.js";
import { listRecs, getRec, saveRec, loadSegs, updateRec, deleteRec, onRecsChange } from "../core/recstore.js";
import { computeRecStats, recCoords, recBbox, recGpx, recExtremes, speedSeries } from "../core/recstats.js";
import { onMapReady, elevationAt } from "../core/offlinemap.js";
import { nearestPlace } from "../core/search.js";
import { H } from "../core/recstats.js";
import { getSettings } from "../core/settings.js";
import { setFollow, isFollowing } from "../core/mapfollow.js";
import { viewList, renderTools, bindTools, folderRowsHtml, emptyRowHtml, moreBtn, folderTag, foldersOn, moveSheet } from "../core/listtools.js";
import { tx } from "../core/tx.js";

export const REC_ACT = {
  hiking: { label: "Wandern", icon: "🥾", noun: "Wanderung", group: "hiking", plan: "hiking" },
  cycling: { label: "Radfahren", icon: "🚲", noun: "Radtour", group: "cycling", plan: "trekking" },
  running: { label: "Laufen", icon: "🏃", noun: "Lauf", group: "running", plan: "running" },
  // alles andere: Mountainbike, Skitour, Langlauf, Paddeln …
  other: { label: "Andere Aktivität", icon: "🧭", noun: "Aufnahme", group: "hiking", plan: "hiking" },
};
const act = id => REC_ACT[id] || REC_ACT.other;
const EMPTY = { type: "FeatureCollection", features: [] };
const LIVE_COLOR = "#d6336c", VIEW_COLOR = "#c2255c";

let ctx = null;
let view = null;           // { entry, segs, coords, chart }
let unBack = null;
let returnTab = "records";

/* ---------- Anzeige-Hilfen ---------- */
const fmtTime = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`; };
const fmtHM = s => { const m = Math.floor(s / 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")} h`; };
const fmtSpeed = v => (v > 0 ? `${v.toFixed(1).replace(".", ",")} km/h` : "?");
const fmtPace = (dist, secs) => {
  if (!(dist > 50) || !(secs > 0)) return "?";
  const p = secs / (dist / 1000);
  return `${Math.floor(p / 60)}:${String(Math.round(p % 60)).padStart(2, "0")} /km`;
};
const fmtDate = t => new Date(t).toLocaleDateString(uiLocale(), { weekday: "short", day: "numeric", month: "numeric", year: "numeric" });
const fmtClock = t => new Date(t).toLocaleTimeString(uiLocale(), { hour: "2-digit", minute: "2-digit" });

/* Namensvorschlag ohne Ort (sofort), dann mit Ort, z. B.
 * „Wanderung von Wien Alsergrund nach Wien Favoriten 19.11.“ oder
 * „Rundwanderung Alsergrund 19.11.“ (Ortsnamen offline aus der Suchdatei) */
const NOUNS_DE = {
  hiking: ["Wanderung", "Rundwanderung"], cycling: ["Radtour", "Radrunde"],
  running: ["Lauf", "Laufrunde"], other: ["Tour", "Runde"],
};
const NOUNS_EN = {
  hiking: ["Hike", "Circular hike"], cycling: ["Bike ride", "Bike loop"],
  running: ["Run", "Running loop"], other: ["Tour", "Loop"],
};
/* Namen entstehen in der Sprache der Oberfläche und bleiben dann so */
const nameEn = () => uiLang() === "en";
const NOUNS = new Proxy({}, { get: (o, k) => (nameEn() ? NOUNS_EN : NOUNS_DE)[k] });
const dateTag = t => new Date(t || Date.now()).toLocaleDateString(uiLocale(), { day: "numeric", month: "numeric" });
function defaultName(r) {
  return `${(NOUNS[r.activity] || NOUNS.other)[0]} ${dateTag(r.startedAt)}`;
}
async function placeName(r, activity = r.activity) {
  const pts = r.segs.flat();
  if (pts.length < 2) return null;
  const a = pts[0], b = pts[pts.length - 1];
  const [noun, roundNoun] = NOUNS[activity] || NOUNS.other;
  const date = dateTag(a[0]);
  const round = H(a[2], a[1], b[2], b[1]) < Math.max(300, Math.min(1000, (r.dist || 0) * 0.1));
  const [pa, pb] = await Promise.all([nearestPlace(a[1], a[2]), round ? null : nearestPlace(b[1], b[2])]);
  const full = p => (p && ["suburb", "quarter", "neighbourhood"].includes(p.kind) && p.ctx && p.ctx !== p.name ? `${p.ctx} ${p.name}` : p && p.name);
  if (round) return pa ? `${roundNoun} ${pa.name} ${date}` : null;
  if (pa && pb && pa.name !== pb.name) return nameEn() ? `${noun} from ${full(pa)} to ${full(pb)} ${date}` : `${noun} von ${full(pa)} nach ${full(pb)} ${date}`;
  if (pa || pb) return `${noun} in ${full(pa || pb)} ${date}`;
  return null;
}

/* ---------- Steuerung (Knöpfe auf Karte, Navigation, Aufnahmen) ---------- */
export function recordButton(activity = null) {
  const r = recording();
  if (r && r.status === "stopped") { saveSheet(); return; }
  if (isRecording()) { controlSheet(); return; }
  if (activity) { start(activity); return; }
  startSheet();
}

function startSheet() {
  openSheet({
    title: "Aufnahme starten",
    html: `<div class="menu-list">${Object.entries(REC_ACT).map(([id, a]) =>
        `<button type="button" class="menu-item" data-ract="${id}"><span class="grow">${escapeHtml(a.label)}</span></button>`).join("")}</div>`,
    actions: [{ label: "Abbrechen", onClick: closeSheet }],
  });
  $("sheetBody").querySelectorAll("[data-ract]").forEach(b => b.addEventListener("click", () => { closeSheet(); start(b.dataset.ract); }));
}

async function start(activity, opts) {
  try {
    await startRecording(activity, opts);
    if (!(opts && opts.auto)) toast("Aufnahme läuft");
  } catch (e) {
    toast(/PERMISSION/.test(String(e && (e.code || e.message))) ? "Ohne Zugriff auf den Standort geht keine Aufnahme." : "Aufnahme: " + (e.message || e), "error");
  }
}

function liveStats(r) {
  const el = recElapsed(r);
  return `<div class="stats rec-live-stats">
    <div><b>${fmtKm(r.dist)}</b><span>Strecke</span></div>
    <div><b>${fmtTime(el)}</b><span>Zeit</span></div>
    <div><b>${r.status === "recording" && r.speed != null ? fmtSpeed(r.speed) : "?"}</b><span>Tempo</span></div>
    <div><b>↑ ${Math.round(r.ascent || 0)} m</b><span>Aufstieg (ca.)</span></div>
  </div>`;
}

/* ---------- Tacho-Ansicht: Aufnahme ohne Navigation wie ein Radcomputer ----------
 * Tempo, Strecke, Zeit, Aufstieg unten auf der Karte; die Karte folgt dem
 * Standort, gedreht nach der Bewegungsrichtung (langsam: Kompass). */
const dash = { on: false, timer: null };
function dashHtml(r) {
  const following = isFollowing();
  return `<div class="rd big"><b>${r.speed != null && r.status === "recording" ? (r.speed > 0 ? r.speed.toFixed(1).replace(".", ",") : "0") : "?"}</b><span>km/h</span></div>
    <div class="rd"><b>${fmtKm(r.dist)}</b><span>Strecke</span></div>
    <div class="rd"><b>${fmtHM(recElapsed(r))}</b><span>Zeit</span></div>
    <div class="rd"><b>↑ ${Math.round(r.ascent || 0)}</b><span>m${following ? "" : " · ◎ folgen"}</span></div>
    <button type="button" class="rd-x" data-x aria-label="Tacho-Ansicht schließen">✕</button>`;
}
function dashRender() {
  const r = recording(), el = $("recDash");
  if (!el) return;
  if (!r || r.status === "idle" || r.status === "stopped") { dashOff(); return; }
  el.innerHTML = dashHtml(r);
}
function dashFollow() {
  setFollow(true, { rotate: true, course: true, padBottom: 130, onStop: dashRender });
}
function dashOn() {
  let el = $("recDash");
  if (!el) {
    el = document.createElement("div");
    el.id = "recDash";
    el.className = "rec-dash";
    $("mapChrome").appendChild(el);
    el.addEventListener("click", e => {
      if (e.target.closest("[data-x]")) { dashOff(); return; }
      if (!isFollowing()) { dashFollow(); dashRender(); }      // antippen: wieder folgen
    });
  }
  dash.on = true;
  el.hidden = false;
  document.body.classList.add("rec-dash-on");
  if (ctx.activeTab() !== "map") ctx.showTab("map");
  dashFollow();
  dashRender();
  clearInterval(dash.timer);
  dash.timer = setInterval(dashRender, 1000);
}
function dashOff() {
  if (!dash.on) return;
  dash.on = false;
  clearInterval(dash.timer); dash.timer = null;
  const el = $("recDash");
  if (el) el.hidden = true;
  document.body.classList.remove("rec-dash-on");
  if (isFollowing()) setFollow(false, { onStop: null });
}

let controlTimer = null;
function controlSheet() {
  const r = recording();
  if (!r) return;
  const paused = r.status === "paused";
  openSheet({
    title: paused ? "Aufnahme pausiert" : "Aufnahme läuft",
    html: `<div id="recLive">${liveStats(r)}</div>
      <p class="muted">${escapeHtml(act(r.activity).label)} · seit ${fmtClock(r.startedAt)}${r.auto ? " · mit der Navigation gestartet" : ""}</p>`,
    actions: [
      paused ? { label: "Fortsetzen", icon: "play", onClick: () => { closeSheet(); resumeRecording().catch(e => toast(String(e.message || e), "error")); } }
        : { label: "Pause", icon: "pause", onClick: () => { closeSheet(); pauseRecording(); } },
      { label: "Beenden und Speichern", icon: "stop", primary: true, onClick: async () => { closeSheet(); await stopRecording(); saveSheet(); } },
      ...(ctx.activeTab() !== "nav" && !paused ? [{ label: dash.on ? "Tacho-Ansicht ausblenden" : "Tacho-Ansicht auf der Karte", wide: true,
        onClick: () => { closeSheet(); if (dash.on) dashOff(); else dashOn(); } }] : []),
      { label: "Aufnahme verwerfen", icon: "trash", danger: true, wide: true, onClick: confirmDiscard },
    ],
    onClose: () => { clearInterval(controlTimer); controlTimer = null; },
  });
  clearInterval(controlTimer);
  controlTimer = setInterval(() => { const el = $("recLive"); const rr = recording(); if (el && rr) el.innerHTML = liveStats(rr); else clearInterval(controlTimer); }, 1000);
}

function confirmDiscard() {
  openSheet({
    title: "Aufnahme verwerfen?",
    html: `<p class="muted">Die aufgenommene Strecke geht verloren.</p>`,
    actions: [
      { label: "Abbrechen", onClick: () => { closeSheet(); const r = recording(); if (r && r.status === "stopped") saveSheet(); } },
      { label: "Verwerfen", danger: true, onClick: async () => { closeSheet(); await clearRecording(); toast("Aufnahme verworfen"); } },
    ],
  });
}

/* Nach dem Beenden: Name, Art, Notizen */
export function saveSheet() {
  const r = recording();
  if (!r) return;
  const pts = r.segs.reduce((n, s) => n + s.length, 0);
  if (pts < 2) {
    openSheet({
      title: "Nichts aufgenommen",
      html: `<p class="muted">Es gibt noch keine Strecke (kein GPS-Empfang oder nicht bewegt).</p>`,
      actions: [{ label: "OK", primary: true, onClick: async () => { closeSheet(); await clearRecording(); } }],
    });
    return;
  }
  const st = computeRecStats(r.segs);
  openSheet({
    title: "Aufnahme speichern",
    html: `<div class="stats rec-live-stats">
        <div><b>${fmtKm(st.distance)}</b><span>Strecke</span></div>
        <div><b>${fmtDuration(st.duration)}</b><span>Dauer</span></div>
        <div><b>${fmtDuration(st.moving)}</b><span>in Bewegung</span></div>
        <div><b>↑ ${Math.round(r.ascent || 0)} m</b><span>Aufstieg (ca.)</span></div>
      </div>
      <label class="field"><span>Name</span><input type="text" id="recName" maxlength="80" value="${escapeHtml(defaultName(r))}"></label>
      <label class="field"><span>Art</span><select id="recAct">${Object.entries(REC_ACT).map(([id, a]) =>
        `<option value="${id}"${id === r.activity ? " selected" : ""}>${a.icon} ${escapeHtml(a.label)}</option>`).join("")}</select></label>
      <label class="field"><span>Notizen (optional)</span><textarea id="recNote" rows="3" maxlength="4000" placeholder="Wie war's? Wegzustand, Einkehr, Tipps …"></textarea></label>
      <p class="muted">${fmtDate(st.start)}, ${fmtClock(st.start)} bis ${fmtClock(st.end)} · ${st.points} Punkte</p>`,
    actions: [
      { label: "Verwerfen", danger: true, onClick: () => { closeSheet(); confirmDiscard(); } },
      { label: "Speichern", primary: true, onClick: () => finish() },
    ],
  });
  // Namen mit Ort nachreichen, solange nichts selbst eingetippt wurde
  const inp = $("recName");
  let typed = false;
  inp.addEventListener("input", () => { typed = true; });
  const suggest = () => placeName(r, $("recAct") ? $("recAct").value : r.activity).then(n => {
    if (n && !typed && document.body.contains(inp)) inp.value = n;
  }).catch(() => {});
  suggest();
  $("recAct").addEventListener("change", suggest);
}

async function finish() {
  const r = recording();
  if (!r) return;
  const name = ($("recName").value || "").trim() || defaultName(r);
  const activity = $("recAct").value;
  const note = ($("recNote").value || "").trim();
  closeSheet();
  toast("Wird gespeichert …");
  const segs = r.segs.filter(s => s.length).map(s => s.map(p => p.slice(0, 5)));
  // Höhe aus den Höhendaten der Offline-Karte: viel genauer als die GPS-Höhe
  let dem = 0;
  for (const seg of segs) for (const p of seg) {
    let e = null;
    try { e = await elevationAt(p[1], p[2]); } catch {}
    p[5] = e != null ? Math.round(e * 10) / 10 : null;
    if (e != null) dem++;
  }
  const stats = computeRecStats(segs);
  const entry = { id: r.id, name, note, activity, start: stats.start, end: stats.end, stats, bbox: recBbox(segs), dem: dem > 0 };
  try {
    await saveRec(entry, segs);
  } catch (e) {
    toast("Speichern fehlgeschlagen: " + (e.message || e), "error");
    return;
  }
  await clearRecording();
  toast("Aufnahme gespeichert");
  openRec(entry.id, ctx.activeTab() === "nav" ? "map" : ctx.activeTab() === "records" ? "records" : ctx.activeTab());
}

/* ---------- Live: Knöpfe, Hinweis oben, Spur auf der Karte ---------- */
let liveAt = 0, liveTimer = null;
function renderLive(r) {
  const on = isRecording();
  const paused = r && r.status === "paused";
  for (const id of ["btnRecord", "navRec"]) {
    const b = $(id);
    if (!b) continue;
    b.classList.toggle("on", on && !paused);
    b.classList.toggle("paused", !!paused);
  }
  const chip = $("recChip");
  chip.hidden = !(r && r.status !== "idle");
  if (r) {
    chip.innerHTML = r.status === "stopped" ? `Aufnahme speichern`
      : paused ? `Aufnahme pausiert · ${fmtKm(r.dist)}`
      : `<span class="rec-blink"></span>Aufnahme · ${fmtKm(r.dist)} · ${fmtHM(recElapsed(r))}`;
  }
  if (ctx && ctx.activeTab() === "records") renderList();
  // Spur höchstens alle 5 s neu zeichnen (lange Aufnahmen haben viele Punkte)
  const now = Date.now();
  clearTimeout(liveTimer);
  if (now - liveAt > 5000) drawLive(); else liveTimer = setTimeout(drawLive, 5000 - (now - liveAt));
}

function drawLive() {
  liveAt = Date.now();
  if (!ctx) return;
  onMapReady(ctx.map, () => {
    const map = ctx.map;
    if (!map.getSource("rec-live")) {
      map.addSource("rec-live", { type: "geojson", data: EMPTY });
      map.addLayer({ id: "rec-live", type: "line", source: "rec-live", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": LIVE_COLOR, "line-width": 4, "line-opacity": 0.85 } });
    }
    const r = recording();
    const lines = r ? r.segs.filter(s => s.length > 1).map(s => s.map(p => [p[1], p[2]])) : [];
    map.getSource("rec-live").setData(lines.length ? { type: "Feature", geometry: { type: "MultiLineString", coordinates: lines }, properties: {} } : EMPTY);
  });
}

/* ---------- Liste ---------- */
function currentCard() {
  const r = recording();
  if (!r) {
    const auto = getSettings().autoRecord;
    return `<button type="button" class="btn primary block rec-start" id="recStartBtn"><span class="rec-dot"></span> Aufnahme starten</button>
      ${auto ? `<p class="muted rec-hint">Beim Navigieren wird automatisch aufgenommen.</p>` : ""}`;
  }
  if (r.status === "stopped") return `<div class="rec-card"><b>Aufnahme beendet</b><button type="button" class="btn primary block" id="recSaveBtn">Speichern …</button></div>`;
  return `<div class="rec-card ${r.status}"><div class="rec-card-head"><span class="rec-blink"></span><b>${r.status === "paused" ? "Pausiert" : "Aufnahme läuft"}</b>
      <small>${act(r.activity).icon} seit ${fmtClock(r.startedAt)}</small></div>${liveStats(r)}
      <button type="button" class="btn block" id="recCtlBtn">Pause / Beenden</button></div>`;
}

function renderList() {
  $("recCurrent").innerHTML = currentCard();
  const s = $("recStartBtn"); if (s) s.addEventListener("click", () => recordButton());
  const c = $("recCtlBtn"); if (c) c.addEventListener("click", controlSheet);
  const v = $("recSaveBtn"); if (v) v.addEventListener("click", saveSheet);
  const list = listRecs();
  $("recEmpty").hidden = list.length > 0 || !!recording();
  const data = viewList("recs", list, accRec);
  renderTools("recs", $("recTools"), data, Object.fromEntries(Object.entries(REC_ACT).map(([k, a]) => [k, `${a.icon} ${a.label}`])));
  $("recList").innerHTML = folderRowsHtml(data) + data.rows.map(row => {
    const e = row.item;
    const a = act(e.activity), st = e.stats || {};
    return `<li data-rec="${escapeHtml(e.id)}"><span class="rec-ico">${a.icon}</span>
      <span class="grow"><b>${escapeHtml(e.name)}</b><small>${fmtDate(e.start)} · ${fmtKm(st.distance)} · ${fmtDuration(st.duration)} · ↑ ${st.ascent ?? "?"} m${escapeHtml(folderTag(data, row))}</small></span>${moreBtn(data, e.id)}</li>`;
  }).join("") + emptyRowHtml("recs", data);
}

const accRec = e => ({ id: e.id, name: e.name || "", date: e.start || 0, dist: e.stats ? e.stats.distance : null,
  act: e.activity, actLabel: act(e.activity).label, extra: fmtDate(e.start),
  ll: e.bbox ? [(e.bbox[0] + e.bbox[2]) / 2, (e.bbox[1] + e.bbox[3]) / 2] : null });

export function onRecordsShown() { renderList(); }

/* ---------- Ansicht einer Aufnahme ---------- */
export async function openRec(id, from = "records") {
  const entry = getRec(id);
  if (!entry) return;
  let segs;
  try { segs = await loadSegs(id); } catch (e) { toast("Aufnahme nicht lesbar.", "error"); return; }
  returnTab = from === "rec" ? returnTab : from;
  view = { entry, segs, coords: recCoords(segs), ext: recExtremes(segs) };
  ctx.showTab("rec");
  if (!unBack) unBack = ctx.pushBack(closeRec);
  $("recPanel").classList.remove("collapsed");
  renderView();
  drawView();
}

function statCell(v, l) { return `<div><b>${v}</b><span>${l}</span></div>`; }
/* Kennzahl mit Stelle auf der Karte: antippen zeigt die Stelle */
function statGo(v, l, key) {
  if (!view || !view.ext || !view.ext[key]) return statCell(v, l);
  return `<button type="button" class="rec-go" data-go="${key}"><b>${v}</b><span>${l}</span><i aria-hidden="true">📍</i></button>`;
}
function goTo(key) {
  const p = view && view.ext && view.ext[key];
  if (!p) return;
  const s = ctx.map.getSource("rec-hover");
  if (s) s.setData({ type: "Feature", geometry: { type: "Point", coordinates: p }, properties: {} });
  const ph = $("recPanel").offsetHeight || 300;
  ctx.map.easeTo({ center: p, zoom: Math.max(ctx.map.getZoom(), 15),
    padding: { top: 60, bottom: Math.min(ph + 20, window.innerHeight * 0.6), left: 20, right: 20 }, duration: 600 });
}

function renderView() {
  $("recPanel").classList.remove("elev-open");
  const { entry } = view;
  const st = entry.stats || {};
  const a = act(entry.activity);
  $("recTitle").textContent = entry.name;
  $("recSub").textContent = `${a.icon} ${a.label} · ${fmtDate(entry.start)}, ${fmtClock(entry.start)} bis ${fmtClock(entry.end)}`;
  $("recStats").innerHTML = `<div class="stats">${statCell(fmtKm(st.distance), "Strecke")}${statCell(fmtDuration(st.moving), "in Bewegung")}${statCell(`↑ ${st.ascent ?? "?"} m`, `↓ ${st.descent ?? "?"} m`)}</div>`;
  const run = a.group === "running";
  const sc = speedScale(a.group, view && view.segs ? speedData() : null);
  $("recBody").innerHTML = `
    <div class="set-group rec-speed"><label class="set-row"><span class="set-text">Tempo auf der Karte</span>
      <input type="checkbox" class="switch" id="recSpeedSw"${speedOn ? " checked" : ""}></label>
      <div class="speed-legend" id="recSpeedLegend"${speedOn ? "" : " hidden"}><i style="background:linear-gradient(90deg,${sc.colors.join(",")})"></i>
        <span>langsam</span><span>schnell (${sc.stops[sc.stops.length - 1]} km/h)</span></div></div>
    <section class="tv-sec"><h3>Kennzahlen</h3><div class="rec-grid">
      ${statCell(fmtDuration(st.duration), "Gesamtzeit")}
      ${statCell(fmtDuration(st.moving), "in Bewegung")}
      ${statCell(run ? fmtPace(st.distance, st.moving) : fmtSpeed(st.avgSpeed), run ? "Ø Pace" : "Ø Tempo (Bewegung)")}
      ${statGo(fmtSpeed(st.maxSpeed), "Höchsttempo", "maxSpeed")}
      ${statGo(st.maxEle != null ? `${st.maxEle} m` : "?", "höchster Punkt", "maxEle")}
      ${statGo(st.minEle != null ? `${st.minEle} m` : "?", "tiefster Punkt", "minEle")}
    </div>${entry.dem ? "" : `<p class="muted">Höhen aus dem GPS (für diese Gegend sind keine Höhendaten installiert), Höhenmeter daher ungenauer.</p>`}</section>
    <div class="extra-btns rec-elev-btn">${view.coords.some(c => c.length >= 3) ? `<button class="btn" id="recElevOpen" type="button">Höhenprofil</button>` : ""}
      <button class="btn" id="recSpeedOpen" type="button">Geschwindigkeitsprofil</button></div>
    ${entry.note ? `<section class="tv-sec"><h3>Notizen</h3><p class="place-note">${escapeHtml(entry.note)}</p></section>` : ""}`;
  const eb = $("recElevOpen");
  if (eb) eb.addEventListener("click", openElev);
  $("recSpeedOpen").addEventListener("click", openSpeedProfile);
  $("recBody").querySelectorAll("[data-go]").forEach(b => b.addEventListener("click", () => goTo(b.dataset.go)));
}

/* ---------- Geschwindigkeitsprofil: Tempo über der Strecke ---------- */
function openSpeedProfile() {
  if (!view) return;
  $("recPanel").classList.remove("collapsed");
  $("recPanel").classList.add("elev-open");
  $("recBody").innerHTML = `<div class="panel-sub"><div class="sub-head"><button id="recSpdBack" class="icon-btn" type="button" aria-label="Zurück">
      <svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button><b>Geschwindigkeitsprofil</b></div>
    <div class="plan-elev"><div class="elev-wrap"><canvas id="recSpdChart"></canvas><div id="recSpdTip" class="elev-tip"></div></div>
      <p class="muted spd-note">Tempo über ±15 Sekunden gemittelt. Pausen erscheinen als 0 km/h.</p></div></div>`;
  $("recSpdBack").addEventListener("click", closeElev);
  if (!unElevBack) unElevBack = ctx.pushBack(closeElev);
  $("recBody").scrollTop = 0;
  if (!view.series) view.series = speedSeries(view.segs);
  requestAnimationFrame(() => drawSpeedChart());
}

function drawSpeedChart(hi = -1) {
  const cv = $("recSpdChart");
  const S = view && view.series;
  if (!cv || !S || S.d.length < 2) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, Hh = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(Hh * dpr); }
  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, Hh);
  const L = 38, R = 8, T = 8, B = 20;
  const total = S.d[S.d.length - 1] || 1;
  const sorted = S.v.filter(x => x > 0).sort((a, b) => a - b);
  const top0 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.995))] : 1;
  const step = top0 > 40 ? 10 : top0 > 16 ? 5 : top0 > 6 ? 2 : 1;
  const top = Math.max(step, Math.ceil(top0 / step) * step);
  const x = m => L + (W - L - R) * m / total, y = v => T + (Hh - T - B) * (1 - Math.min(v, top) / top);
  const css = getComputedStyle(document.body);
  const muted = css.getPropertyValue("--muted").trim() || "#868e96";
  g.font = "11px sans-serif"; g.fillStyle = muted; g.strokeStyle = "rgba(134,142,150,.25)"; g.lineWidth = 1;
  // waagrechte Linien und Beschriftung (km/h)
  g.textAlign = "right"; g.textBaseline = "middle";
  for (let v = 0; v <= top; v += step) { g.beginPath(); g.moveTo(L, y(v)); g.lineTo(W - R, y(v)); g.stroke(); g.fillText(String(v), L - 5, y(v)); }
  // Strecke (km)
  g.textAlign = "center"; g.textBaseline = "top";
  const km = total / 1000, kstep = km > 50 ? 10 : km > 20 ? 5 : km > 8 ? 2 : km > 3 ? 1 : 0.5;
  for (let k = 0; k <= km + 1e-6; k += kstep) g.fillText(`${String(Math.round(k * 10) / 10).replace(".", uiLang() === "en" ? "." : ",")}`, x(k * 1000), Hh - B + 4);
  // Fläche und Linie
  g.beginPath(); g.moveTo(x(0), y(0));
  for (let i = 0; i < S.d.length; i++) g.lineTo(x(S.d[i]), y(S.v[i]));
  g.lineTo(x(total), y(0)); g.closePath();
  g.fillStyle = "rgba(194,37,92,.15)"; g.fill();
  g.beginPath();
  for (let i = 0; i < S.d.length; i++) i ? g.lineTo(x(S.d[i]), y(S.v[i])) : g.moveTo(x(S.d[i]), y(S.v[i]));
  g.strokeStyle = VIEW_COLOR; g.lineWidth = 2; g.stroke();
  g.textAlign = "left"; g.textBaseline = "top"; g.fillStyle = muted;
  g.fillText("km/h", 2, 0);
  if (hi >= 0) {
    g.strokeStyle = muted; g.lineWidth = 1; g.beginPath(); g.moveTo(x(S.d[hi]), T); g.lineTo(x(S.d[hi]), Hh - B); g.stroke();
    g.fillStyle = "#fff"; g.strokeStyle = VIEW_COLOR; g.lineWidth = 2;
    g.beginPath(); g.arc(x(S.d[hi]), y(S.v[hi]), 4, 0, Math.PI * 2); g.fill(); g.stroke();
  }
  if (!cv._bound) {
    cv._bound = true;
    const tip = $("recSpdTip");
    const pick = e => {
      const r = cv.getBoundingClientRect();
      const m = (e.clientX - r.left - L) / (r.width - L - R) * total;
      let lo = 0, hiI = S.d.length - 1;
      while (lo < hiI) { const mid = (lo + hiI) >> 1; if (S.d[mid] < m) lo = mid + 1; else hiI = mid; }
      const i = Math.max(0, Math.min(S.d.length - 1, lo));
      drawSpeedChart(i);
      const run = act(view.entry.activity).group === "running";
      const sp = S.v[i];
      const pace = run && sp > 2 ? ` · ${Math.floor(60 / sp)}:${String(Math.round(3600 / sp % 60)).padStart(2, "0")} /km` : "";
      tip.textContent = `${sp.toFixed(1).replace(".", uiLang() === "en" ? "." : ",")} km/h${pace} · ${fmtKm(S.d[i])}`;
      tip.classList.add("show");
      const px = Math.min(r.width - tip.offsetWidth - 2, Math.max(2, e.clientX - r.left - tip.offsetWidth / 2));
      tip.style.left = px + "px"; tip.style.top = "2px";
      const s = ctx.map.getSource("rec-hover");
      if (s) s.setData({ type: "Feature", geometry: { type: "Point", coordinates: S.ll[i] }, properties: {} });
    };
    const leave = () => {
      tip.classList.remove("show");
      drawSpeedChart();
      const s = ctx.map.getSource("rec-hover"); if (s) s.setData(EMPTY);
    };
    cv.addEventListener("pointerdown", e => { cv.setPointerCapture(e.pointerId); pick(e); });
    cv.addEventListener("pointermove", e => { if (e.buttons || e.pointerType === "mouse") pick(e); });
    cv.addEventListener("pointerup", leave);
    cv.addEventListener("pointercancel", leave);
    cv.addEventListener("pointerleave", e => { if (e.pointerType === "mouse") leave(); });
  }
}

/* Höhenprofil allein im Panel, Pfeil zurück (wie im Planer und bei Touren) */
let unElevBack = null;
function openElev() {
  if (!view) return;
  $("recPanel").classList.remove("collapsed");
  $("recPanel").classList.add("elev-open");     // Titel und Kennzahlen ausblenden: mehr Platz für die Karte
  $("recBody").innerHTML = `<div class="panel-sub"><div class="sub-head"><button id="recElevBack" class="icon-btn" type="button" aria-label="Zurück">
      <svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button><b>Höhenprofil</b></div>
    <div class="plan-elev"><div class="elev-wrap"><canvas id="recElevChart"></canvas><div id="recElevTip" class="elev-tip"></div></div>
      <div id="recElevLegend" class="slope-legend"></div></div></div>`;
  $("recElevBack").addEventListener("click", closeElev);
  if (!unElevBack) unElevBack = ctx.pushBack(closeElev);
  $("recBody").scrollTop = 0;
  drawElev();
}
function closeElev() {
  if (unElevBack) { const u = unElevBack; unElevBack = null; u(); }
  const s = ctx.map.getSource("rec-hover"); if (s) s.setData(EMPTY);
  if (view) renderView();
}

function drawElev() {
  const E = window.AndromedaElevation;
  if (!E || !view) return;
  const data = E.computeData(view.coords);
  if (!data) return;
  const grp = act(view.entry.activity).group;
  view.chartData = data;
  requestAnimationFrame(() => {
    const cv = $("recElevChart");
    if (!cv || !view) return;
    view.chart = E.drawChart(cv, data, grp);
    E.updateLegend($("recElevLegend"), grp);
    E.bindHover({
      canvas: cv, tooltip: $("recElevTip"),
      getData: () => view && view.chart,
      onRedraw: () => { if (view) view.chart = E.drawChart(cv, view.chartData, grp); },
      onIndex: i => { const p = view && view.coords[i]; const s = ctx.map.getSource("rec-hover"); if (p && s) s.setData({ type: "Feature", geometry: { type: "Point", coordinates: [p[0], p[1]] }, properties: {} }); },
      onLeave: () => { const s = ctx.map.getSource("rec-hover"); if (s) s.setData(EMPTY); },
    });
  });
}

function drawView() {
  onMapReady(ctx.map, () => {
    const map = ctx.map;
    if (!map.getSource("rec-view")) {
      map.addSource("rec-view", { type: "geojson", data: EMPTY });
      map.addSource("rec-ends", { type: "geojson", data: EMPTY });
      map.addSource("rec-hover", { type: "geojson", data: EMPTY });
      map.addLayer({ id: "rec-view-casing", type: "line", source: "rec-view", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#ffffff", "line-width": 7 } });
      map.addLayer({ id: "rec-view", type: "line", source: "rec-view", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": VIEW_COLOR, "line-width": 4 } });
      map.addLayer({ id: "rec-ends", type: "circle", source: "rec-ends",
        paint: { "circle-radius": 7, "circle-color": ["get", "c"], "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
      map.addLayer({ id: "rec-hover", type: "circle", source: "rec-hover",
        paint: { "circle-radius": 6, "circle-color": "#fff", "circle-stroke-color": VIEW_COLOR, "circle-stroke-width": 3 } });
    }
    if (!view) return;
    const lines = view.segs.filter(s => s.length > 1).map(s => s.map(p => [p[1], p[2]]));
    map.getSource("rec-view").setData(lines.length ? { type: "Feature", geometry: { type: "MultiLineString", coordinates: lines }, properties: {} } : EMPTY);
    const c = view.coords;
    map.getSource("rec-ends").setData(c.length ? { type: "FeatureCollection", features: [
      { type: "Feature", geometry: { type: "Point", coordinates: c[0].slice(0, 2) }, properties: { c: "#2b8a3e" } },
      { type: "Feature", geometry: { type: "Point", coordinates: c[c.length - 1].slice(0, 2) }, properties: { c: "#c92a2a" } },
    ] } : EMPTY);
    drawSpeed();
    fitView();
  });
}

/* ---------- Tempo auf der Karte (Linie nach Geschwindigkeit eingefärbt) ---------- */
let speedOn = (() => { try { return !!localStorage.getItem("ae.recSpeed"); } catch { return false; } })();
const SPEED_COLORS = ["#1971c2", "#40c057", "#fcc419", "#f08c00", "#c92a2a"];   // langsam blau … schnell rot
/* Skala nach der Aufnahme selbst: „schnell“ = fast das höchste Tempo (95 % der
 * Strecke langsamer – einzelne GPS-Ausreißer zählen nicht), z. B. auch beim Skifahren */
function speedScale(group, data) {
  const def = group === "cycling" ? 35 : group === "running" ? 14 : 6;
  let top = data && data.top > 0 ? data.top : def;
  top = Math.max(3, top);
  const nice = v => (v >= 20 ? Math.round(v / 5) * 5 : v >= 8 ? Math.round(v) : Math.round(v * 2) / 2);
  top = nice(top);
  const stops = [0.15, 0.4, 0.6, 0.8, 1].map((f, i) => (i === 4 ? top : Math.round(top * f * 10) / 10));
  return { stops, colors: SPEED_COLORS };
}
function speedData() {
  if (!view) return null;
  if (!view.speedData) view.speedData = speedFeatures(view.segs);
  return view.speedData;
}
/* Tempo je Punkt über ±15 s geglättet; gleiche Stufen zu Stücken zusammengefasst */
function speedFeatures(segs) {
  const feats = [];
  const byLen = [];                          // [Tempo, Länge] für die Skala
  for (const seg of segs) {
    if (seg.length < 2) continue;
    let j = 0, k = 0, cur = null;
    for (let i = 0; i < seg.length; i++) {
      const t = seg[i][0];
      while (j < i && t - seg[j][0] > 15000) j++;
      while (k < seg.length - 1 && seg[k + 1][0] - t <= 15000) k++;
      let d = 0;
      for (let q = j; q < k; q++) d += H(seg[q][2], seg[q][1], seg[q + 1][2], seg[q + 1][1]);
      const dt = (seg[k][0] - seg[j][0]) / 1000;
      const v = dt > 0 ? Math.round((d / dt) * 3.6 * 2) / 2 : 0;
      const pt = [seg[i][1], seg[i][2]];
      if (i > 0) byLen.push([v, H(seg[i - 1][2], seg[i - 1][1], seg[i][2], seg[i][1])]);
      if (cur && Math.abs(cur.v - v) < 0.5 && cur.c.length < 200) cur.c.push(pt);
      else {
        if (cur) { cur.c.push(pt); feats.push({ type: "Feature", properties: { v: cur.v }, geometry: { type: "LineString", coordinates: cur.c } }); }
        cur = { v, c: [pt] };
      }
    }
    if (cur && cur.c.length > 1) feats.push({ type: "Feature", properties: { v: cur.v }, geometry: { type: "LineString", coordinates: cur.c } });
  }
  byLen.sort((a, b) => a[0] - b[0]);
  const total = byLen.reduce((s, x) => s + x[1], 0);
  let acc = 0, top = 0;
  for (const [v, l] of byLen) { acc += l; top = v; if (acc >= total * 0.95) break; }
  return { fc: { type: "FeatureCollection", features: feats }, top };
}
function drawSpeed() {
  if (!ctx) return;
  onMapReady(ctx.map, () => {
    const map = ctx.map;
    if (!map.getSource("rec-speed")) {
      map.addSource("rec-speed", { type: "geojson", data: EMPTY });
      map.addLayer({ id: "rec-speed", type: "line", source: "rec-speed", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#888", "line-width": 5 } }, map.getLayer("rec-ends") ? "rec-ends" : undefined);
    }
    if (!view || !speedOn) { map.getSource("rec-speed").setData(EMPTY); return; }
    const sd = speedData();
    const sc = speedScale(act(view.entry.activity).group, sd);
    const expr = ["interpolate", ["linear"], ["get", "v"]];
    sc.stops.forEach((s, i) => expr.push(s, sc.colors[i]));
    map.setPaintProperty("rec-speed", "line-color", expr);
    map.getSource("rec-speed").setData(sd.fc);
  });
}

export function fitView() {
  if (!view || !view.entry.bbox) return;
  const [w, s, e, n] = view.entry.bbox;
  const ph = $("recPanel").offsetHeight || 300;
  ctx.map.fitBounds([[w, s], [e, n]], { padding: { top: 70, bottom: Math.min(ph + 20, window.innerHeight * 0.6), left: 40, right: 40 }, maxZoom: 16, duration: 500 });
}

function clearView() {
  const map = ctx.map;
  for (const id of ["rec-view", "rec-ends", "rec-hover", "rec-speed"]) { const s = map.getSource(id); if (s) s.setData(EMPTY); }
}

function closeRec() {
  if (unBack) { const u = unBack; unBack = null; u(); }
  ctx.showTab(returnTab && returnTab !== "rec" ? returnTab : "records");
}

export function onTab(tab) {
  if (tab === "rec" || !view) return;
  if (unElevBack) { const u = unElevBack; unElevBack = null; u(); }
  $("recPanel").classList.remove("elev-open");
  clearView();
  view = null;
  if (unBack) { const u = unBack; unBack = null; u(); }
}

/* ---------- Aktionen ---------- */
async function shareRec(entry = view.entry, segs = null) {
  if (!segs) {
    if (view && view.entry && view.entry.id === entry.id) segs = view.segs;
    else { try { segs = await loadSegs(entry.id); } catch { toast("Aufnahme nicht lesbar.", "error"); return; } }
  }
  const xml = recGpx(entry, segs);
  const file = entry.name.replace(/[^\wäöüÄÖÜß.-]+/g, "_") + ".gpx";
  if (!Capacitor.isNativePlatform()) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([xml], { type: "application/gpx+xml" }));
    a.download = file; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    return;
  }
  try {
    const w = await Filesystem.writeFile({ path: file, data: xml, directory: Directory.Cache, encoding: Encoding.UTF8 });
    const st = entry.stats || {};
    await Share.share({ title: entry.name, text: `${entry.name}: ${tx(`${fmtKm(st.distance)}, ${fmtDuration(st.moving)} in Bewegung`)}, ↑ ${st.ascent} m`,
      files: [w.uri], dialogTitle: tx("Aufnahme teilen oder speichern") });
  } catch (e) {
    if (!/cancel/i.test(String(e && e.message))) toast("Teilen fehlgeschlagen.", "error");
  }
}

function editSheet() {
  const { entry } = view;
  openSheet({
    title: "Aufnahme bearbeiten",
    html: `<label class="field"><span>Name</span><input type="text" id="recEName" maxlength="80" value="${escapeHtml(entry.name)}"></label>
      <label class="field"><span>Art</span><select id="recEAct">${Object.entries(REC_ACT).map(([id, a]) =>
        `<option value="${id}"${id === entry.activity ? " selected" : ""}>${a.icon} ${escapeHtml(a.label)}</option>`).join("")}</select></label>
      <label class="field"><span>Notizen</span><textarea id="recENote" rows="4" maxlength="4000">${escapeHtml(entry.note || "")}</textarea></label>`,
    actions: [
      { label: "Abbrechen", onClick: closeSheet },
      { label: "Speichern", primary: true, onClick: () => {
        const patch = { name: ($("recEName").value || "").trim() || entry.name, activity: $("recEAct").value, note: ($("recENote").value || "").trim() };
        updateRec(entry.id, patch);
        view.entry = { ...entry, ...patch };
        closeSheet(); renderView();
      } },
    ],
  });
}

function moreSheet() {
  openSheet({
    title: view.entry.name,
    html: `<div class="menu-list">
      <button type="button" class="menu-item" data-ra="edit"><span>✎</span>Name, Art und Notizen</button>
      <button type="button" class="menu-item" data-ra="fit"><span>⤢</span>Ganze Aufnahme zeigen</button>
      ${foldersOn() ? `<button type="button" class="menu-item" data-ra="folder"><span>📁</span>In Ordner verschieben</button>` : ""}
      <button type="button" class="menu-item" data-ra="gpx"><span>⬆</span>Als GPX exportieren</button>
      <button type="button" class="menu-item danger" data-ra="del"><span>🗑</span>Aufnahme löschen</button>
    </div>`,
  });
  $("sheetBody").querySelectorAll("[data-ra]").forEach(b => b.addEventListener("click", () => {
    closeSheet();
    const a = b.dataset.ra;
    if (a === "edit") editSheet();
    else if (a === "fit") fitView();
    else if (a === "gpx") shareRec();
    else if (a === "folder") moveSheet("recs", view.entry.id, renderList);
    else if (a === "del") confirmDelete();
  }));
}

/* Tipp auf eine Aufnahme in der Liste: wie bei geplanten Routen */
function listMenu(id) {
  const entry = getRec(id);
  if (!entry) return;
  const actions = [
    { label: "Öffnen", primary: true, wide: true, onClick: () => { closeSheet(); openRec(id, "records"); } },
    { label: "Aufnahme teilen", onClick: () => { closeSheet(); shareRec(entry); } },
    { label: "Umbenennen", onClick: () => renameSheet(entry) },
    ...(foldersOn() ? [{ label: "In Ordner", onClick: () => moveSheet("recs", id, renderList) }] : []),
    { label: "Löschen", danger: true, onClick: () => deleteSheet(entry, () => listMenu(id)) },
  ];
  const small = actions.filter(x => !x.wide);
  if (small.length === 3) small.forEach(x => { x.cls = "third"; });
  openSheet({
    title: entry.name,
    html: `<p class="muted">Aufgenommen am ${new Date(entry.start).toLocaleDateString(uiLocale())}</p>`,
    actions,
  });
}

function renameSheet(entry) {
  openSheet({
    title: "Umbenennen",
    html: `<label class="field"><span>Name</span><input type="text" id="recRename" maxlength="80" value="${escapeHtml(entry.name)}"></label>`,
    actions: [{ label: "Übernehmen", primary: true, onClick: () => {
      const v = ($("recRename").value || "").trim();
      if (v) updateRec(entry.id, { name: v });
      closeSheet(); renderList();
    } }],
  });
  setTimeout(() => { const i = $("recRename"); if (i) { i.focus(); i.select(); } }, 50);
}

function deleteSheet(entry, back) {
  openSheet({
    title: "Aufnahme löschen?",
    html: `<p class="muted">„${escapeHtml(entry.name)}“ wird endgültig gelöscht.</p>`,
    actions: [
      { label: "Abbrechen", onClick: back || closeSheet },
      { label: "Löschen", danger: true, onClick: async () => { closeSheet(); await deleteRec(entry.id); toast("Aufnahme gelöscht"); renderList(); } },
    ],
  });
}

function confirmDelete() {
  const { entry } = view;
  openSheet({
    title: "Aufnahme löschen?",
    html: `<p class="muted">„${escapeHtml(entry.name)}“ wird endgültig gelöscht.</p>`,
    actions: [
      { label: "Abbrechen", onClick: closeSheet },
      { label: "Löschen", danger: true, onClick: async () => { closeSheet(); await deleteRec(entry.id); toast("Aufnahme gelöscht"); closeRec(); } },
    ],
  });
}

/* ---------- Navigation: automatisch aufnehmen ---------- */
export function onNavStart(group) {
  if (!getSettings().autoRecord || isRecording()) return;
  start(group === "cycling" ? "cycling" : group === "running" ? "running" : "hiking", { auto: true });
}
export async function onNavEnd() {
  const r = recording();
  if (!r || !r.auto || r.status === "stopped") return;
  await stopRecording();
  setTimeout(saveSheet, 400);
}

/* ---------- Start ---------- */
export async function initRecords(c) {
  ctx = c;
  onRecording(renderLive);
  onRecsChange(() => { if (ctx.activeTab() === "records") renderList(); });
  $("btnRecord").addEventListener("click", () => recordButton());
  $("recChip").addEventListener("click", () => recordButton());
  bindTools("recs", $("recTools"), $("recList"), renderList);
  $("recList").addEventListener("click", e => { const li = e.target.closest("[data-rec]"); if (li) listMenu(li.dataset.rec); });
  $("recBack").addEventListener("click", closeRec);
  $("recToggle").addEventListener("click", () => $("recPanel").classList.toggle("collapsed"));
  // am Kopf wischen: runter = einklappen (Karte frei), hoch = wieder groß
  let sy = null;
  const head = $("recHead");
  head.addEventListener("pointerdown", e => {
    if (e.target.closest("button:not(#recToggle)")) return;
    sy = e.clientY;
    try { head.setPointerCapture(e.pointerId); } catch {}
  });
  head.addEventListener("pointermove", e => {
    if (sy == null) return;
    const dy = e.clientY - sy;
    if (Math.abs(dy) < 30) return;
    sy = null;
    $("recPanel").classList.toggle("collapsed", dy > 0);
  });
  const endSwipe = () => { sy = null; };
  head.addEventListener("pointerup", endSwipe);
  head.addEventListener("pointercancel", endSwipe);
  $("recBody").addEventListener("change", e => {
    if (e.target.id !== "recSpeedSw") return;
    speedOn = e.target.checked;
    try { localStorage.setItem("ae.recSpeed", speedOn ? "1" : ""); } catch {}
    drawSpeed();
    $("recSpeedLegend").hidden = !speedOn;
  });
  $("recShare").addEventListener("click", () => shareRec());
  $("recPlan").addEventListener("click", () => {
    if (!view) return;
    ctx.plan.importTrack(view.coords, view.entry.name, act(view.entry.activity).plan);
  });
  $("recMore").addEventListener("click", moreSheet);
  setInterval(() => { const r = recording(); if (r && r.status === "recording") renderLive(r); }, 30000);
  // Aufnahme nach einem Neustart der App
  const res = await restoreRecording().catch(() => null);
  if (!res) return;
  renderLive(res.rec);
  if (res.rec.status === "stopped") { saveSheet(); return; }
  if (res.interrupted) {
    openSheet({
      title: "Aufnahme unterbrochen",
      html: `<p class="muted">Die App wurde während einer Aufnahme beendet (${fmtKm(res.rec.dist)} seit ${fmtClock(res.rec.startedAt)}). Fortsetzen oder jetzt speichern?</p>`,
      actions: [
        { label: "Beenden und Speichern", icon: "stop", onClick: async () => { closeSheet(); await stopRecording(); saveSheet(); } },
        { label: "Fortsetzen", icon: "play", primary: true, onClick: () => { closeSheet(); resumeRecording().catch(e => toast(String(e.message || e), "error")); } },
      ],
    });
  }
}
