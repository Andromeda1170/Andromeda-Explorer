/* ============================================================
 * Routen-Assistent: eine Tour entlang einer Wander- oder Radroute
 * planen, Schritt für Schritt und ohne Vorwissen:
 *   1. Was hast du vor? ganze Strecke · Teilstück · Rundtour
 *   2. Wo startest du? (hier, in deiner Nähe, Anfang/Ende, Parkplatz,
 *      Haltestelle/Bahnhof, auf der Karte)
 *   3. Wohin? (Ende der Route, bestimmte Strecke, Haltestelle …) bzw.
 *      bei der Rundtour: wie weit, und auf welchem Weg zurück
 * Ergebnis: Start, Zwischenpunkte entlang der Route und Ziel im Planer;
 * BRouter rechnet den Weg (offline) – er folgt dabei der markierten Route.
 * ============================================================ */
import { uiLocale, uiLang } from "../core/i18n-start.js";
import { $, toast, openSheet, closeSheet, escapeHtml, fmtKm } from "../core/ui.js";
import { loadRouteChain, nearestIndex, indexAtDistance, viasBetween, orientChain, isCounterClockwise } from "../core/routechain.js";
import { onMapReady } from "../core/offlinemap.js";
import { nearestPlace, searchAlong } from "../core/search.js";
import { lastPosition } from "../core/location.js";
import { showWholeRoute, clearWholeRoute } from "./mapinfo.js";
import { poiInfo, badgesHtml, badgeSuffix, emojiForPlace } from "../core/poicats.js";

const TYPE = { hike: "Wanderroute", bike: "Radroute", mtb: "Mountainbike-Route" };
const PARKING = ["parking"];
const TRANSIT = ["railway_station", "subway", "tram_stop", "bus_stop", "aerialway"];
const BOTH = [...TRANSIT, ...PARKING];
const poiWord = cats => (cats === PARKING ? ["Keine Parkplätze", "einen Parkplatz"]
  : cats === BOTH ? ["Keine Haltestellen oder Parkplätze", "eine Haltestelle oder einen Parkplatz"]
  : ["Keine Haltestellen oder Bahnhöfe", "eine Haltestelle oder einen Bahnhof"]);

let ctx = null;
let W = null;          // Zustand des Assistenten

const km = m => (m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : fmtKm(m));
const isBike = () => W.route.t === "bike" || W.route.t === "mtb";
const activity = () => (isBike() ? "trekking" : "hiking");
const wayGen = () => (isBike() ? "des Radweges" : "des Wanderweges");      // „entlang des Wanderweges“

/* Menüeintrag mit Titel und Unterzeile */
const opt = (id, title, sub = "", disabled = false, ico = "") =>
  `<button type="button" class="menu-item${disabled ? " no-chev" : ""}" data-o="${escapeHtml(id)}"${disabled ? " disabled" : ""}>
    ${ico}<span class="grow">${escapeHtml(title)}${sub ? `<small>${escapeHtml(sub)}</small>` : ""}</span></button>`;
/* Symbol mit Münze und Uhr wie auf der Karte (Parkplätze) */
const candIco = p => { const i = poiInfo(p.kind); return `<span class="poi-ico sm" style="border-color:${i.color}">${emojiForPlace(p.kind, p, i.emoji)}${badgesHtml(p, p.kind)}</span>`; };
const feeText = p => [p.fee === 1 ? "gebührenpflichtig" : p.fee === 0 ? "kostenlos" : "", p.ms ? "Parkdauer begrenzt" : ""].filter(Boolean);

function step(n, of, title, body, onPick, back) {
  openSheet({
    title,
    html: `<p class="muted rp-step">Schritt ${n} von ${of} · ${escapeHtml(W.name)}</p>${body}`,
    actions: [
      back ? { label: "Zurück", onClick: back } : { label: "Abbrechen", onClick: closeSheet },
    ],
  });
  $("sheetBody").querySelectorAll("[data-o]").forEach(b => b.addEventListener("click", () => onPick(b.dataset.o)));
}

/* ---------- Start ---------- */
export async function planAlongRoute(c, route, tap) {
  ctx = c;
  const name = route.nm || (route.r ? `${TYPE[route.t] || "Route"} ${route.r}` : TYPE[route.t] || "Route");
  showWholeRoute(ctx, route);
  openSheet({ title: "Route planen", html: `<p class="muted"><span class="spinner"></span> ${escapeHtml(name)} wird gelesen …</p>` });
  let chain = null;
  try { chain = await loadRouteChain(route); } catch (e) { console.warn("Route", e); }
  if (!chain || chain.length < 200) {
    openSheet({
      title: "Route planen",
      html: `<p class="muted">Der Verlauf von „${escapeHtml(name)}“ ist in den Offline-Karten nicht (vollständig) enthalten. Abhilfe: Offline-Karte für dieses Gebiet laden bzw. aktualisieren.</p>`,
      actions: [{ label: "OK", primary: true, onClick: closeSheet }],
    });
    return;
  }
  const a = chain.coords[0], b = chain.coords[chain.coords.length - 1];
  const [pa, pb] = await Promise.all([nearestPlace(a[0], a[1]), nearestPlace(b[0], b[1])]);
  W = {
    route, name, chain,
    ends: [pa ? pa.name : "Anfang", pb ? pb.name : "Ende"],
    tap: tap ? nearestIndex(chain, tap[0], tap[1]) : null,
    loop: chain.loop || (chain.length > 500 && Math_dist(a, b) < 400),   // Route selbst ist eine Runde
  };
  W.base = chain;
  if (W.ends[0] === W.ends[1] && !W.loop) W.ends = [`${W.ends[0]} (Anfang)`, `${W.ends[1]} (Ende)`];
  stepMode();
}

function Math_dist(a, b) {
  const R = 6371000, toR = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toR, dLon = (b[0] - a[0]) * toR;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toR) * Math.cos(b[1] * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/* 1. Was hast du vor? */
function stepMode() {
  const L = W.chain.length;
  const body = `<div class="menu-list">
    ${opt("whole", "Die ganze Strecke", W.loop ? `${km(L)} rundherum, zurück zum Start` : `${km(L)} von ${W.ends[0]} nach ${W.ends[1]} oder umgekehrt`)}
    ${opt("part", "Ein Teilstück", "Start und Ziel frei wählbar")}
    ${opt("round", "Eine Rundtour", `Ein Stück entlang ${wayGen()} und zurück zum Start`)}
  </div>`;
  step(1, 3, "Art der Tour", body, o => {
    W.mode = o;
    W.chain = W.base; W.oriented = false; W.dir = null;
    if (o === "whole") stepWhole();
    else stepStart();
  });
}

/* Die ganze Strecke
 * Runde:     Start (beim vorgegebenen Routenstart · Haltestelle/Parkplatz · Karte) → Richtung
 * sonst:     Richtung (von … bis …) → Start (Streckenstart · Haltestelle/Parkplatz · Karte)
 *            → Ende (Streckenende · Haltestelle/Parkplatz · Karte) */
function stepWhole() {
  if (W.loop) { stepWholeLoopStart(); return; }
  const n = W.chain.coords.length - 1;
  const body = `<div class="menu-list">
    ${opt("ab", `Von ${W.ends[0]} bis ${W.ends[1]}`, km(W.chain.length))}
    ${opt("ba", `Von ${W.ends[1]} bis ${W.ends[0]}`, km(W.chain.length))}
  </div>`;
  step(2, 4, "In welche Richtung?", body, o => {
    W.wholeFrom = o === "ab" ? 0 : n; W.wholeTo = o === "ab" ? n : 0;
    W.startPt = null; W.endPt = null;
    stepWholeStart();
  }, stepMode);
}

/* Punkt neben der Route: Index auf der Route + der Punkt selbst, wenn er abseits liegt */
const snap = ll => { const ni = nearestIndex(W.chain, ll[0], ll[1]); return { idx: ni.index, pt: ni.dist > 60 ? ll : null }; };

function stepWholeLoopStart() {
  const body = `<div class="menu-list">
    ${opt("start", "Beim vorgegebenen Routenstart", "Die ganze Runde ab dem eingetragenen Anfang")}
    ${opt("transit", "Bei einer Haltestelle oder einem Bahnhof", "Bus, Bahn, U-Bahn, Straßenbahn, Seilbahn")}
    ${opt("park", "Bei einem Parkplatz")}
    ${opt("map", "Auf der Karte wählen")}
  </div>`;
  step(2, 3, "Start", body, o => {
    const set = (idx, pt = null) => { W.startIdx = idx; W.startPt = pt; W.dir = null; stepLoopDir(); };
    if (o === "start") set(0);
    else if (o === "transit" || o === "park") pickPoi(o === "park" ? PARKING : TRANSIT, "start", poi => { const s = snap([poi.lon, poi.lat]); set(s.idx, [poi.lon, poi.lat]); }, stepWholeLoopStart);
    else if (o === "map") pickOnMap("Startpunkt auf der Karte antippen", ll => { const s = snap(ll); set(s.idx, s.pt); }, stepWholeLoopStart);
  }, stepMode);
}

function stepWholeStart() {
  const body = `<div class="menu-list">
    ${opt("start", `Beim Streckenstart: ${W.ends[W.wholeFrom === 0 ? 0 : 1]}`)}
    ${opt("transit", "Bei einer Haltestelle oder einem Bahnhof", "Bus, Bahn, U-Bahn, Straßenbahn, Seilbahn")}
    ${opt("park", "Bei einem Parkplatz")}
    ${opt("map", "Auf der Karte wählen")}
  </div>`;
  step(3, 4, "Start", body, o => {
    const set = (idx, pt = null) => { W.startIdx = idx; W.startPt = pt; stepWholeEnd(); };
    if (o === "start") set(W.wholeFrom);
    else if (o === "transit" || o === "park") pickPoi(o === "park" ? PARKING : TRANSIT, "start", poi => { const s = snap([poi.lon, poi.lat]); set(s.idx, [poi.lon, poi.lat]); }, stepWholeStart);
    else if (o === "map") pickOnMap("Startpunkt auf der Karte antippen", ll => { const s = snap(ll); set(s.idx, s.pt); }, stepWholeStart);
  }, stepWhole);
}

function stepWholeEnd() {
  const body = `<div class="menu-list">
    ${opt("end", `Am Streckenende: ${W.ends[W.wholeTo === 0 ? 0 : 1]}`)}
    ${opt("transit", "Bei einer Haltestelle oder einem Bahnhof", "Bus, Bahn, U-Bahn, Straßenbahn, Seilbahn")}
    ${opt("park", "Bei einem Parkplatz")}
    ${opt("map", "Auf der Karte wählen")}
  </div>`;
  step(4, 4, "Ende", body, o => {
    const set = (idx, pt = null) => { W.endIdx = idx; W.endPt = pt; build(); };
    if (o === "end") set(W.wholeTo);
    else if (o === "transit" || o === "park") pickPoi(o === "park" ? PARKING : TRANSIT, "end", poi => { const s = snap([poi.lon, poi.lat]); set(s.idx, [poi.lon, poi.lat]); }, stepWholeEnd);
    else if (o === "map") pickOnMap("Ziel auf der Karte antippen", ll => { const s = snap(ll); set(s.idx, s.pt); }, stepWholeEnd);
  }, stepWholeStart);
}

/* 2. Wo startest du? */
async function stepStart() {
  const of = W.mode === "round" ? 4 : 3;
  const me = lastPosition();
  const mine = me ? nearestIndex(W.chain, me.lon, me.lat) : null;
  const n = W.chain.coords.length - 1;
  const body = `<div class="menu-list">
    ${mine && mine.dist < 30000 ? opt("me", "Aktueller Standort", mine.dist < 60 ? "Direkt an der Route" : `Einstieg ${km(mine.dist)} entfernt`) : ""}
    ${W.loop ? "" : opt("a", `Am Anfang: ${W.ends[0]}`)}
    ${W.loop ? "" : opt("b", `Am Ende: ${W.ends[1]}`)}
    ${opt("park", "Bei einem Parkplatz", "Parkplätze nahe der Route")}
    ${opt("transit", "Bei einer Haltestelle oder einem Bahnhof", "Öffis nahe der Route")}
    ${opt("map", "Auf der Karte wählen")}
  </div>`;
  step(2, W.mode === "whole" ? 3 : of, "Start", body, async o => {
    const set = (idx, pt = null, label = "") => {
      W.startIdx = idx; W.startPt = pt; W.startLabel = label; W.dir = null;
      if (W.loop) stepLoopDir();
      else if (W.mode === "round") stepRoundDir(); else stepEnd();
    };
    if (o === "me") set(mine.index, [me.lon, me.lat], "Standort");
    else if (o === "a") set(0);
    else if (o === "b") set(n);
    else if (o === "park" || o === "transit") pickPoi(o === "park" ? PARKING : TRANSIT, "start", poi => {
      const ni = nearestIndex(W.chain, poi.lon, poi.lat);
      set(ni.index, [poi.lon, poi.lat], poi.name || "");
    }, stepStart);
    else if (o === "map") pickOnMap("Startpunkt auf der Karte antippen", ll => {
      const ni = nearestIndex(W.chain, ll[0], ll[1]);
      set(ni.index, ni.dist > 60 ? ll : null);
    }, stepStart);
  }, stepMode);
}

/* Rundweg: Richtung wählen, danach geht alles „vorwärts“ ab dem Start */
async function stepLoopDir() {
  const fw = orientChain(W.base, W.startIdx, 1), bw = orientChain(W.base, W.startIdx, -1);
  const ccw = isCounterClockwise(W.base);
  const via = async ch => { const p = ch.coords[indexAtDistance(ch, 0, ch.length * 0.3, 1)]; const pl = await nearestPlace(p[0], p[1]); return pl ? pl.name : null; };
  let [vf, vb] = await Promise.all([via(fw), via(bw)]);
  if (vf === vb) { vf = null; vb = null; }          // gleicher Ort: kein Hinweis
  const lbl = (isCcw, v) => ({ t: isCcw ? "Gegen den Uhrzeigersinn" : "Im Uhrzeigersinn", s: v ? `zuerst Richtung ${v}` : "" });
  const A = lbl(ccw, vf), B = lbl(!ccw, vb);
  const of = W.mode === "whole" ? 3 : 4;
  const body = `<div class="menu-list">${opt("f", A.t, A.s)}${opt("b", B.t, B.s)}</div>`;
  step(3, of, "In welche Richtung?", body, o => {
    W.chain = o === "f" ? fw : bw;
    W.startIdx = 0; W.dir = 1; W.oriented = true;
    if (W.mode === "whole") { W.endIdx = W.chain.coords.length - 1; W.endPt = null; build(); }
    else if (W.mode === "round") stepDistance(true);
    else stepEnd();
  }, () => { W.chain = W.base; if (W.mode === "whole") stepWholeLoopStart(); else stepStart(); });
}

/* Parkplatz / Haltestelle entlang der Route auswählen */
/* Kandidaten gleichmäßig entlang der Route: Route in Abschnitte teilen und je
 * Abschnitt den besten nehmen (Bahnhof vor U-Bahn/Straßenbahn vor Seilbahn vor
 * Bus, dann der nächste zur Route); Bahnhöfe immer. Gleichnamige Haltestellen
 * (beide Richtungen) nur einmal. → nach Lage an der Route sortiert */
const RANK = { railway_station: 0, subway: 1, tram_stop: 2, aerialway: 3, bus_stop: 4, parking: 5 };
function spreadAlong(list, totalKm, max = 150) {
  const byName = new Map();
  const uniq = [];
  for (const p of list) {
    const key = (p.name || "").toLowerCase();
    const prev = key && byName.get(key);
    if (prev && Math.abs(prev.alongKm - p.alongKm) < 0.6) {
      if ((RANK[p.kind] ?? 9) < (RANK[prev.kind] ?? 9) || p.dist < prev.dist) uniq[uniq.indexOf(prev)] = p, byName.set(key, p);
      continue;
    }
    if (key) byName.set(key, p);
    uniq.push(p);
  }
  if (uniq.length <= max) return uniq.sort((a, b) => a.alongKm - b.alongKm);
  const bin = Math.max(0.4, totalKm / max);
  const best = new Map();
  const better = (a, b) => (RANK[a.kind] ?? 9) - (RANK[b.kind] ?? 9) || a.dist - b.dist;
  for (const p of uniq) {
    const k = Math.floor(p.alongKm / bin);
    const cur = best.get(k);
    if (!cur || better(p, cur) < 0) best.set(k, p);
  }
  const out = new Set(best.values());
  for (const p of uniq) if (p.kind === "railway_station") out.add(p);
  return [...out].sort((a, b) => a.alongKm - b.alongKm);
}

async function pickPoi(cats, which, done, back) {
  openSheet({ title: which === "start" ? "Startpunkt wählen" : "Ziel wählen", html: `<p class="muted"><span class="spinner"></span> Suche entlang ${wayGen()} …</p>` });
  let list = [];
  try { list = await searchAlong(W.chain.coords, cats, cats === PARKING ? 1.0 : 1.5); } catch {}
  if (which === "end" && W.startIdx != null) {
    const s = W.chain.cum[W.startIdx] / 1000;
    list = list.filter(p => Math.abs(p.alongKm - s) > 0.5);
  }
  // über die ganze Route verteilen (nicht nur die ersten 40 ab dem Start)
  list = spreadAlong(list, W.chain.length / 1000);
  if (!list.length) {
    openSheet({
      title: "Nichts gefunden",
      html: `<p class="muted">${poiWord(cats)[0]} in der Nähe der Route (in den Offline-Daten).</p>`,
      actions: [{ label: "Zurück", onClick: back }],
    });
    return;
  }
  const LABEL = { railway_station: "Bahnhof", subway: "U-Bahn", tram_stop: "Straßenbahn", bus_stop: "Bus", aerialway: "Seilbahn", parking: "Parkplatz" };
  const fromStart = p => (W.startIdx != null && which === "end" ? `${km(Math.abs(p.alongKm * 1000 - W.chain.cum[W.startIdx]))} entlang ${wayGen()}` : `bei km ${(p.alongKm).toFixed(1).replace(".", ",")}`);
  const title = which === "start" ? "Startpunkt" : "Ziel";
  const choose = p => { clearCands(); done(p); };
  // Liste (als Alternative zur Karte)
  const showList = () => {
    openSheet({
      title,
      html: `<div class="menu-list">${list.map((p, i) => opt(String(i), p.name || LABEL[p.kind] || "Punkt",
        [LABEL[p.kind] || "", ...feeText(p), fromStart(p), p.dist < 0.05 ? "direkt an der Route" : `${km(p.dist * 1000)} abseits`].filter(Boolean).join(" · "),
        false, candIco(p))).join("")}</div>`,
      actions: [
        { label: "Zurück", onClick: () => { clearCands(); back(); } },
        { label: "Auf der Karte anzeigen", primary: true, onClick: showMap },
      ],
    });
    $("sheetBody").querySelectorAll("[data-o]").forEach(b => b.addEventListener("click", () => choose(list[+b.dataset.o])));
  };
  // Karte: alle Kandidaten mit Symbol und Namen, antippen wählt
  const showMap = () => {
    closeSheet();
    drawCands(list);
    const noun = poiWord(cats)[1];
    pickBar(`${which === "start" ? "Start" : "Ziel"}: ${noun} antippen`, ll => {
      const pt = ctx.map.project({ lng: ll[0], lat: ll[1] });
      let best = -1, bd = 28 * 28;
      list.forEach((p, i) => { const q = ctx.map.project({ lng: p.lon, lat: p.lat }); const d = (q.x - pt.x) ** 2 + (q.y - pt.y) ** 2; if (d < bd) { bd = d; best = i; } });
      if (best < 0) { toast(`Kein Symbol getroffen. Bitte ${noun} antippen.`); return false; }
      choose(list[best]);
      return true;
    }, () => { clearCands(); back(); }, showList);
  };
  showMap();
}

/* Kandidaten auf der Karte */
const CAND_SRC = "rp-cands";
function drawCands(list) {
  onMapReady(ctx.map, () => {
    const map = ctx.map;
    if (!map.getSource(CAND_SRC)) {
      map.addSource(CAND_SRC, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: "rp-cands-halo", type: "circle", source: CAND_SRC,
        paint: { "circle-radius": 17, "circle-color": "#ffffff", "circle-stroke-color": "#2a6fbf", "circle-stroke-width": 3 } });
      map.addLayer({ id: "rp-cands", type: "symbol", source: CAND_SRC,
        layout: { "icon-image": ["concat", "poi:", ["get", "kind"], ["get", "marks"]], "icon-size": 1, "icon-allow-overlap": true,
          "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-offset": [0, 1.7],
          "text-anchor": "top", "text-optional": true, "text-max-width": 9 },
        paint: { "text-color": "#1d2a3a", "text-halo-color": "#ffffff", "text-halo-width": 1.5 } });
    }
    map.getSource(CAND_SRC).setData({ type: "FeatureCollection", features: list.map(p => ({
      type: "Feature", geometry: { type: "Point", coordinates: [p.lon, p.lat] }, properties: { kind: p.kind, name: p.name || "", marks: badgeSuffix(p.fee, p.ms) } })) });
    // Route und Kandidaten zeigen, unten Platz für den Hinweis
    let w = 180, s = 90, e = -180, n = -90;
    for (const c of W.chain.coords.concat(list.map(p => [p.lon, p.lat]))) { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); }
    map.fitBounds([[w, s], [e, n]], { padding: { top: 200, bottom: 90, left: 40, right: 70 }, maxZoom: 16, duration: 500 });
  });
}
function clearCands() {
  const src = ctx.map.getSource(CAND_SRC);
  if (src) src.setData({ type: "FeatureCollection", features: [] });
}

/* Hinweisleiste unten, nächster Tipp auf die Karte geht an onTap
 * (onTap gibt false zurück = weiter warten); optional Knopf „Liste“ */
export function pickBar(text, onTap, onCancel, onList = null, cancelLabel = "Abbrechen") {
  const bar = $("pickBar");
  $("pickText").textContent = text;
  $("pickList").hidden = !onList;
  $("pickCancel").textContent = cancelLabel;
  bar.hidden = false;
  ctx.picking = true;
  const map = ctx.map;
  const finish = () => { bar.hidden = true; ctx.picking = false; map.off("click", onClick); $("pickCancel").onclick = null; $("pickList").onclick = null; };
  const onClick = e => { if (onTap([e.lngLat.lng, e.lngLat.lat]) !== false) finish(); };
  map.on("click", onClick);
  $("pickCancel").onclick = () => { finish(); onCancel(); };
  if (onList) $("pickList").onclick = () => { finish(); onList(); };
}

/* Punkt auf der Karte antippen */
function pickOnMap(text, done, back) {
  closeSheet();
  pickBar(text, ll => { done(ll); return true; }, back);
}

/* 3. Wohin? (Teilstück) */
function stepEnd() {
  const s = W.startIdx, n = W.chain.coords.length - 1;
  const toA = W.chain.cum[s], toB = W.chain.length - W.chain.cum[s];
  const body = `<div class="menu-list">
    ${toB > 300 ? opt("b", W.oriented ? "Die ganze Runde, zurück zum Start" : `Bis ${W.ends[1]}`, km(toB)) : ""}
    ${toA > 300 && !W.loop ? opt("a", `Bis ${W.ends[0]}`, km(toA)) : ""}
    ${opt("dist", "Eine bestimmte Strecke", "Länge selbst festlegen")}
    ${opt("transit", "Bis zu einer Haltestelle oder einem Bahnhof")}
    ${opt("park", "Bis zu einem Parkplatz")}
    ${opt("map", "Auf der Karte wählen")}
  </div>`;
  step(3, 3, "Wie weit soll es gehen?", body, o => {
    const set = (idx, pt = null) => { W.endIdx = idx; W.endPt = pt; build(); };
    if (o === "b") set(n);
    else if (o === "a") set(0);
    else if (o === "dist") stepDistance(false);
    else if (o === "transit" || o === "park") pickPoi(o === "park" ? PARKING : TRANSIT, "end", poi => {
      set(nearestIndex(W.chain, poi.lon, poi.lat).index, [poi.lon, poi.lat]);
    }, stepEnd);
    else if (o === "map") pickOnMap("Ziel auf der Karte antippen", ll => {
      const ni = nearestIndex(W.chain, ll[0], ll[1]);
      set(ni.index, ni.dist > 60 ? ll : null);
    }, stepEnd);
  }, W.oriented ? stepLoopDir : stepStart);
}

/* Richtung (Rundtour bzw. bestimmte Strecke) */
function stepRoundDir() {
  const s = W.startIdx;
  const toA = W.chain.cum[s], toB = W.chain.length - W.chain.cum[s];
  if (toA < 300 || toB < 300) { W.dir = toB >= toA ? 1 : -1; stepDistance(true); return; }
  const body = `<div class="menu-list">
    ${opt("b", `Richtung ${W.ends[1]}`, `bis zu ${km(toB)} möglich`)}
    ${opt("a", `Richtung ${W.ends[0]}`, `bis zu ${km(toA)} möglich`)}
  </div>`;
  step(3, 4, "In welche Richtung?", body, o => { W.dir = o === "b" ? 1 : -1; stepDistance(true); }, stepStart);
}

/* Wie weit? */
function stepDistance(round) {
  if (!round && W.dir == null) {
    // bestimmte Strecke beim Teilstück: Richtung fragen, falls beide gehen
    const s = W.startIdx, toA = W.chain.cum[s], toB = W.chain.length - toA;
    if (toA >= 300 && toB >= 300 && !W.loop) {
      const body = `<div class="menu-list">${opt("b", `Richtung ${W.ends[1]}`)}${opt("a", `Richtung ${W.ends[0]}`)}</div>`;
      step(3, 3, "In welche Richtung?", body, o => { W.dir = o === "b" ? 1 : -1; stepDistance(false); }, stepEnd);
      return;
    }
    W.dir = toB >= toA ? 1 : -1;
  }
  const s = W.startIdx;
  const avail = W.dir > 0 ? W.chain.length - W.chain.cum[s] : W.chain.cum[s];
  const maxKm = Math.max(0.1, Math.round(avail / 100) / 10);   // genaue Länge bis zum Ende
  const stepKm = isBike() ? 1 : 0.5;
  // Schieber in ganzen Schritten, der letzte Schritt heißt „bis zum Ende“ (z. B. 4,7 km)
  const topKm = Math.max(stepKm, Math.ceil(maxKm / stepKm - 1e-9) * stepKm);
  const kmOf = v => (v >= maxKm ? maxKm : v);
  const quick = (isBike() ? [5, 10, 20, 30, 50] : [1, 2, 3, 5, 10]).filter(k => k < maxKm - 0.2);
  const start = Math.min(topKm, isBike() ? 10 : 3);
  const f1 = v => (Math.round(v * 10) / 10).toLocaleString("de-AT");
  const body = `<div class="rp-dist">
      <div class="rp-dist-val"><b id="rpKm"></b><small id="rpKmSub"></small></div>
      <input type="range" id="rpRange" min="${Math.min(stepKm, topKm)}" max="${topKm}" step="${stepKm}" value="${start}">
      <div class="rp-dist-scale"><span>${f1(Math.min(stepKm, maxKm))} km</span><span>${f1(maxKm)} km</span></div>
      <div class="seg-scroll rp-quick">${quick.map(k => `<button type="button" data-km="${k}">${k} km</button>`).join("")}
        <button type="button" data-km="${topKm}">Bis zum Ende</button></div>
    </div>`;
  openSheet({
    title: `Wie weit entlang ${wayGen()}?`,
    html: `<p class="muted rp-step">Schritt ${round ? 4 : 3} von ${round ? 4 : 3} · ${escapeHtml(W.name)}</p>${body}`,
    actions: [
      { label: "Zurück", onClick: round ? (W.oriented ? stepLoopDir : stepRoundDir) : stepEnd },
      { label: "Weiter", primary: true, onClick: () => {
        const v = +$("rpRange").value;
        const m = v >= maxKm ? avail : v * 1000;          // letzter Schritt: ganz bis zum Ende
        const idx = indexAtDistance(W.chain, s, m, W.dir);
        if (round) { W.turnIdx = idx; stepBack(); }
        else { W.endIdx = idx; W.endPt = null; build(); }
      } },
    ],
  });
  const range = $("rpRange");
  const show = () => {
    const v = +range.value;
    const km = kmOf(v);
    $("rpKm").textContent = `${f1(km)} km`;
    // gesamt nur ungefähr: zurück über einen anderen Weg ist meist anders lang
    // keine Schätzung der Gesamtlänge: der Rückweg ist oft ganz anders lang
    $("rpKmSub").textContent = km >= maxKm ? `bis zum Ende ${wayGen()}` : `entlang ${wayGen()}`;
    $("sheetBody").querySelectorAll("[data-km]").forEach(b => b.classList.toggle("active", Math.abs(+b.dataset.km - v) < 1e-6));
  };
  range.addEventListener("input", show);
  $("sheetBody").querySelectorAll("[data-km]").forEach(b => b.addEventListener("click", () => { range.value = b.dataset.km; show(); }));
  show();
}

/* Rundtour: wie zurück? */
function stepBack() {
  const body = `<div class="menu-list">
    ${opt("same", "Auf demselben Weg zurück")}
    ${opt("other", "Auf einem anderen Weg zurück")}
  </div>`;
  step(4, 4, "Wie zurück zum Start?", body, o => { W.back = o; build(); }, () => stepDistance(true));
}

/* ---------- Planung erzeugen ---------- */
function build() {
  closeSheet();
  const C = W.chain;
  const pts = [];
  const startPt = W.startPt || C.coords[W.startIdx];
  pts.push(startPt);
  if (W.startPt && Math_dist(W.startPt, C.coords[W.startIdx]) > 50) pts.push(C.coords[W.startIdx]);   // Zugang zur Route
  let name;
  const date = new Date().toLocaleDateString(uiLocale(), { day: "numeric", month: "numeric" });
  if (W.mode === "round") {
    pts.push(...viasBetween(C, W.startIdx, W.turnIdx));
    if (W.back === "same") pts.push(...viasBetween(C, W.turnIdx, W.startIdx).slice(0, -1));
    pts.push(startPt);
    name = uiLang() === "en" ? `${isBike() ? "Bike loop" : "Circular tour"} on ${W.name} ${date}` : `${isBike() ? "Radrunde" : "Rundtour"} am ${W.name} ${date}`;
  } else {
    pts.push(...viasBetween(C, W.startIdx, W.endIdx));
    const closes = W.oriented && W.endIdx === C.coords.length - 1;      // ganze Runde
    if (closes && W.startPt) pts.push(W.startPt);
    else if (W.endPt && Math_dist(W.endPt, C.coords[W.endIdx]) > 50) pts.push(W.endPt);
    name = W.mode === "whole" || closes ? `${W.name} ${date}` : `${W.name}, ${uiLang() === "en" ? "section" : "Teilstück"} ${date}`;
  }
  // doppelte Punkte direkt hintereinander weglassen
  const clean = pts.filter((p, i) => i === 0 || Math_dist(p, pts[i - 1]) > 30);
  if (clean.length < 2) { toast("Start und Ziel liegen zu nah beieinander."); return; }
  // die markierte Route in Gehrichtung – der Planer prüft danach, ob er ihr folgt
  const seg = (i, j) => (j >= i ? C.coords.slice(i, j + 1) : C.coords.slice(j, i + 1).reverse());
  let follow;
  if (W.mode === "round") {
    follow = seg(W.startIdx, W.turnIdx);
    if (W.back === "same") follow = follow.concat(seg(W.turnIdx, W.startIdx).slice(1));
  } else follow = seg(W.startIdx, W.endIdx);
  clearWholeRoute(ctx);
  // freie Abschnitte (dort darf man Punkte einfügen, z. B. einen anderen Rückweg erzwingen):
  // Zugang vom Parkplatz/der Haltestelle und der Rückweg einer Rundtour
  const freeLegs = [];
  const last = clean.length - 2;
  if (W.startPt && Math_dist(W.startPt, C.coords[W.startIdx]) > 50) freeLegs.push(0);
  if (W.mode === "round" && W.back !== "same") freeLegs.push(last);
  else if (W.mode !== "round" && (W.endPt || (W.oriented && W.endIdx === C.coords.length - 1 && W.startPt))) freeLegs.push(last);
  ctx.plan.planFromPoints(clean, activity(), name, follow, { ask: true, freeLegs });
}
