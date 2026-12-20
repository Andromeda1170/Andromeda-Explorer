/* ============================================================
 * Suche offline: Suchdateien der installierten Kartenpakete
 *
 * Je Kachel eine gzip-Textdatei (services/trails/…/SearchIndex.java):
 *   Name TAB weitere Namen (|) TAB Art TAB Länge TAB Breite TAB Höhe TAB Ort TAB Rang [TAB Hausnummern]
 * Hausnummern liegen in einer eigenen Datei (<Kachel>.addr.bin), je Straße
 * ein gzip-Block; die letzte Spalte ist „Offset:Länge“. Gelesen wird nur
 * der Block der gefundenen Straße (Tiles.readRange).
 * Sie wird beim ersten Suchen geladen und spaltenweise im Speicher
 * gehalten. Namenssuche: alle Wörter der Eingabe müssen als Wortanfang
 * vorkommen (Umlaute gefaltet); Umgebungssuche: Kategorie + Umkreis.
 * Online nur auf Knopfdruck: Ergänzung über den Server (Nominatim).
 * ============================================================ */
import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { Tiles } from "andromeda-native";
import { availableNames as installedNames, hasKind, pathFor, onPackagesChange } from "./packages.js";
import { getSettings } from "./settings.js";
import { routesNear, routesInBounds } from "./routechain.js";

export const KIND_INFO = {
  city: { label: "Stadt", emoji: "🏙️" },
  town: { label: "Ort", emoji: "🏘️" },
  village: { label: "Dorf", emoji: "🏡" },
  suburb: { label: "Ortsteil", emoji: "🏘️" },
  quarter: { label: "Stadtteil", emoji: "🏘️" },
  neighbourhood: { label: "Viertel", emoji: "🏘️" },
  hamlet: { label: "Weiler", emoji: "🏠" },
  isolated_dwelling: { label: "Einzelhof", emoji: "🏠" },
  locality: { label: "Flurname", emoji: "📍" },
  lake: { label: "See", emoji: "🌊" },
  valley: { label: "Tal", emoji: "🏞️" },
  glacier: { label: "Gletscher", emoji: "🧊" },
  saddle: { label: "Sattel", emoji: "⛰️" },
  pass: { label: "Pass", emoji: "⛰️" },
  street: { label: "Straße / Weg", emoji: "🛣️" },
  address: { label: "Adresse", emoji: "🏠" },
  route_hike: { label: "Wanderweg", emoji: "🥾" },
  route_bike: { label: "Radweg", emoji: "🚲" },
  route_mtb: { label: "MTB-Strecke", emoji: "🚵" },
};

/* Kleinschreibung, Akzente weg, ß → ss, ae/oe/ue → a/o/u, Satzzeichen → Leerzeichen */
const NON_ASCII = /[^\x00-\x7f]/;
export function fold(s) {
  let t = String(s || "").toLowerCase();
  // reines ASCII (die meisten Namen): Normalisieren und ß fallen weg
  if (NON_ASCII.test(t)) t = t.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss");
  return t.replace(/ae/g, "a").replace(/oe/g, "o").replace(/ue/g, "u")
    .replace(/[^a-z0-9]+/g, " ").trim();
}

/* Suche entlang der Route: eingestellter Abstand (50 m bis 1 km) */
export function alongKm() {
  const v = +getSettings().alongKm;
  return isFinite(v) && v > 0 ? Math.min(1, Math.max(0.05, v)) : 0.4;
}

/* ---------- Laden ---------- */
const CHUNK = 4 * 1024 * 1024;
const indexes = new Map();     // Kachel → Promise<Index | null>
onPackagesChange(() => indexes.clear());

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function readWhole(path) {
  const st = await Tiles.stat({ path });
  if (!st.exists || !st.size) return null;
  const out = new Uint8Array(st.size);
  for (let off = 0; off < st.size; off += CHUNK) {
    const len = Math.min(CHUNK, st.size - off);
    const r = await Tiles.readRange({ path, offset: off, length: len });
    out.set(b64ToBytes(r.data), off);
  }
  return out;
}

async function gunzipText(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

/* Dem Browser zwischendurch Zeit für Eingaben und Zeichnen lassen.
 * Eine Suchdatei hat leicht eine Million Zeilen; in einem Stück
 * verarbeitet, hängt die Oberfläche am Handy mehrere Sekunden. */
const SLICE_MS = 12;
// setTimeout statt scheduler.yield: dazwischen kommt auch das Zeichnen dran
const pause = () => new Promise(r => setTimeout(r, 0));

function newIndex() {
  return { n: 0, name: [], alt: [], kind: [], ctx: [], fname: [], fctx: [], addr: [], tile: "",
    lon: [], lat: [], ele: [], rank: [], _kinds: new Map(), _ctxs: new Map(), _fctx: new Map() };
}
function addLine(ix, line) {
  if (!line || line.charCodeAt(0) === 35) return;     // "#"
  const f = line.split("\t");
  if (f.length < 8) return;
  const k = ix.n;
  const intern = (m, v) => { const o = m.get(v); if (o !== undefined) return o; m.set(v, v); return v; };
  ix.name[k] = f[0];
  ix.alt[k] = f[1];
  ix.kind[k] = intern(ix._kinds, f[2]);
  ix.lon[k] = +f[3];
  ix.lat[k] = +f[4];
  ix.ele[k] = f[5] === "" ? -32768 : Math.max(-32767, Math.min(32767, +f[5]));
  ix.ctx[k] = intern(ix._ctxs, f[6]);
  ix.rank[k] = +f[7] || 0;
  ix.addr[k] = f.length > 8 && f[8] ? f[8] : undefined;
  ix.fname[k] = f[0] ? " " + fold(f[1] ? f[0] + " " + f[1].replace(/\|/g, " ") : f[0]) : "";
  let fc = ix._fctx.get(f[6]);
  if (fc === undefined) { fc = f[6] ? " " + fold(f[6]) : ""; ix._fctx.set(f[6], fc); }
  ix.fctx[k] = fc;
  ix.n = k + 1;
}
function finishIndex(ix) {
  ix.lon = Float64Array.from(ix.lon); ix.lat = Float64Array.from(ix.lat);
  ix.ele = Int16Array.from(ix.ele); ix.rank = Uint8Array.from(ix.rank);
  delete ix._kinds; delete ix._ctxs; delete ix._fctx;
  return ix;
}

/* Text (ganz oder in Stücken aus einem Strom) zeilenweise einlesen, mit Pausen */
async function parseStream(chunks) {
  const ix = newIndex();
  let rest = "", t0 = performance.now();
  for await (const chunk of chunks) {
    const text = rest + chunk;
    let pos = 0;
    for (;;) {
      const nl = text.indexOf("\n", pos);
      if (nl < 0) break;
      addLine(ix, text.slice(pos, nl));
      pos = nl + 1;
      if (((ix.n & 1023) === 0) && performance.now() - t0 > SLICE_MS) { await pause(); t0 = performance.now(); }
    }
    rest = text.slice(pos);
  }
  if (rest) addLine(ix, rest);
  return finishIndex(ix);
}
async function* streamChunks(stream) {
  const rd = stream.getReader();
  for (;;) { const { done, value } = await rd.read(); if (done) return; yield value; }
}

/* Datei direkt über den lokalen Server des WebViews lesen: kein base64
 * über die Brücke, Entpacken und Dekodieren laufen nebenher */
let rootDir = null;
async function openStream(path) {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    if (rootDir == null) rootDir = (await Tiles.getInfo()).root || "";
    if (!rootDir) return null;
    const r = await fetch(Capacitor.convertFileSrc("file://" + rootDir + "/" + path));
    if (!r.ok || !r.body) return null;
    return r.body;
  } catch { return null; }
}

async function readIndex(name) {
  const path = pathFor(name, "search");
  const body = await openStream(path);
  if (body) {
    try {
      return await parseStream(streamChunks(body.pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream())));
    } catch (e) { console.warn("Suchdatei direkt lesen", name, e); }
  }
  const bytes = await readWhole(path);
  if (!bytes) return null;
  return parseStream([await gunzipText(bytes)]);
}

function loadIndex(name) {
  let p = indexes.get(name);
  if (!p) {
    p = (async () => {
      const ix = await readIndex(name);
      if (!ix) return null;
      ix.tile = name;
      return ix;
    })().catch(e => { console.warn("Suchdatei", name, e); indexes.delete(name); return null; });
    indexes.set(name, p);
  }
  return p;
}

/** Suchdateien schon im Hintergrund laden (z. B. beim Öffnen der Suche) */
export function preloadSearch() {
  searchTiles().forEach(n => { loadIndex(n); });
}

/** Kacheln mit Suchdatei (installiert) */
export function searchTiles() {
  return installedNames().filter(n => hasKind(n, "search"));
}

async function allIndexes() {
  const list = await Promise.all(searchTiles().map(loadIndex));
  return list.filter(Boolean);
}

function distKm(lon1, lat1, lon2, lat2) {
  const cos = Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  const dx = (lon2 - lon1) * cos, dy = lat2 - lat1;
  return Math.sqrt(dx * dx + dy * dy) * 111.32;
}

/* Suchdatei Spalte 9 bei Parkplätzen und Toiletten: „f:“ + Gebühr 1/0/- + „t“ bei Höchstparkdauer,
 * bei Ärzten „s:“ + Fachrichtung, bei Gotteshäusern „r:“ + Religion.
 * ms ist hier nur ein Kennzeichen; den Wert liefert die Kachel beim Antippen. */
function feeFlag(v) {
  // Ärzte: „s:“ + Fachrichtung wie in OSM (healthcare:speciality)
  if (v && v.startsWith("s:")) return { sp: v.slice(2, 82) };
  // Gotteshäuser: „r:“ + Religion wie in OSM (religion), „none“ ohne Angabe
  if (v && v.startsWith("r:")) return { rel: v.slice(2, 32) };
  const m = /^f:([01-])(t?)$/.exec(v || "");
  if (!m) return {};
  const x = {};
  if (m[1] !== "-") x.fee = +m[1];
  if (m[2]) x.ms = "?";
  return x;
}

function item(ix, i, center) {
  return {
    name: ix.name[i], alt: ix.alt[i], kind: ix.kind[i], lon: ix.lon[i], lat: ix.lat[i],
    ele: ix.ele[i] === -32768 ? null : ix.ele[i], ctx: ix.ctx[i], rank: ix.rank[i],
    dist: center ? distKm(center[0], center[1], ix.lon[i], ix.lat[i]) : null,
    addr: ix.addr[i] && !/^[rfs]:/.test(ix.addr[i]) && hasKind(ix.tile, "addr") ? { tile: ix.tile, ref: ix.addr[i] } : null,
    ...feeFlag(ix.addr[i]),                              // Parkplatz, Toilette: Gebühr, Parkdauer
    route: ix.addr[i] && ix.addr[i].startsWith("r:") ? parseRoute(ix.addr[i]) : null,
  };
}

/* Wander-/Radweg aus der Suchdatei: „r:{id, bb, n, t, r, nm, o}“ */
function parseRoute(s) {
  try { const r = JSON.parse(s.slice(2)); return r && r.id && Array.isArray(r.bb) ? r : null; } catch { return null; }
}

/* ---------- Hausnummern ---------- */
const addrCache = new Map();
/* it.addr = { tile, ref: "Offset:Länge" } → [{ num, lon, lat }] */
export async function houseNumbers(it) {
  if (!it || !it.addr) return [];
  const key = it.addr.tile + ":" + it.addr.ref;
  if (addrCache.has(key)) return addrCache.get(key);
  const [off, len] = it.addr.ref.split(":").map(Number);
  if (!(len > 0) || len > 8 * 1024 * 1024) return [];
  const r = await Tiles.readRange({ path: pathFor(it.addr.tile, "addr"), offset: off, length: len });
  const text = await gunzipText(b64ToBytes(r.data));
  const list = [];
  for (const line of text.split("\n")) {
    const f = line.split("\t");
    if (f.length >= 3 && f[0]) list.push({ num: f[0], lon: +f[1], lat: +f[2] });
  }
  if (addrCache.size > 50) addrCache.clear();
  addrCache.set(key, list);
  return list;
}

/* Eintrag für eine Hausnummer (wie ein Suchergebnis) */
export function addressItem(street, h, center) {
  return {
    name: `${street.name} ${h.num}`, alt: "", kind: "address", lon: h.lon, lat: h.lat, ele: null,
    ctx: street.kind === "street" ? street.ctx : "", rank: 0,
    dist: center ? distKm(center[0], center[1], h.lon, h.lat) : null, addr: null,
  };
}

/* „12“, „12a“, „3b“ – sieht aus wie eine Hausnummer */
const HOUSE_RE = /^\d{1,5}[a-z]?$/;

/* ---------- Namenssuche ---------- */
/* Name oder ein Zweitname entspricht genau der Suche */
function isExactName(ix, i, q) {
  if (fold(ix.name[i]) === q) return true;
  return !!ix.alt[i] && ix.alt[i].split("|").some(a => fold(a) === q);
}

export async function searchOffline(query, center, limit = 40) {
  let q = fold(query);
  if (!q) return [];
  // Hausnummer abtrennen („hauptstrasse 12 liezen“): Straße suchen, dann ihre Nummern
  const all = q.split(" ");
  const numTok = all.length > 1 ? all.find(t => HOUSE_RE.test(t)) : null;
  if (numTok) q = all.filter(t => t !== numTok).join(" ");
  const tokens = q.split(" ");
  const sq = " " + q;
  const hits = [];
  for (const ix of await allIndexes()) {
    for (let i = 0; i < ix.n; i++) {
      const fn = ix.fname[i];
      if (!fn) continue;
      // jedes Wort muss als Wortanfang im Namen (oder im Ort) vorkommen
      let inName = 0, ok = true;
      for (const t of tokens) {
        if (fn.includes(" " + t)) inName++;
        else if (!ix.fctx[i].includes(" " + t)) { ok = false; break; }
      }
      if (!ok) continue;
      let m;
      // genau der Name – auch ein Zweitname (z. B. Bozen mit italienischem Namen)
      if (fn === sq || (fn.startsWith(sq + " ") && isExactName(ix, i, q))) m = 0;
      else if (fn.startsWith(sq + " ") || fn.startsWith(sq)) m = 1;  // Name beginnt damit
      else if (inName === tokens.length) m = 2;              // alle Wörter im Namen
      else m = 3;                                            // teils über den Ort
      const d = center ? distKm(center[0], center[1], ix.lon[i], ix.lat[i]) : 0;
      const score = m * 100 + ix.rank[i] + 8 * Math.log2(1 + d);
      hits.push({ ix, i, score });
    }
  }
  hits.sort((a, b) => a.score - b.score);
  // gleiche Namen am selben Ort (z. B. aus zwei Kacheln) nur einmal
  const seen = new Set(), out = [];
  for (const h of hits) {
    const it = item(h.ix, h.i, center);
    const key = `${it.name}|${it.kind}|${it.lon.toFixed(3)}|${it.lat.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it);
    if (out.length >= limit) break;
  }
  if (!numTok) return out;
  // Hausnummern der besten Straßen/Orte nachladen; Treffer kommen nach oben
  const found = [];
  for (const it of out.filter(x => x.addr).slice(0, 6)) {
    let list = [];
    try { list = await houseNumbers(it); } catch (e) { console.warn("Hausnummern", e); }
    const exact = list.filter(h => fold(h.num).replace(/ /g, "") === numTok);
    const near = exact.length ? exact : list.filter(h => fold(h.num).replace(/ /g, "").startsWith(numTok)).slice(0, 3);
    for (const h of near) found.push(addressItem(it, h, center));
  }
  return found.concat(out);
}

/* ---------- Umgebungssuche ---------- */
export const NEARBY_MIN_KM = 3, NEARBY_MAX_KM = 15, NEARBY_MAX = 150;
// Kartenausschnitt: alles zeigen, was darin liegt (Obergrenze nur zum Schutz vor sehr großen Ausschnitten)
export const VIEW_MAX = 5000;

/* Nächste Einträge der Kategorien cats um center; Umkreis wächst von 3 bis 15 km,
 * bis genug gefunden ist (wie die Umgebungssuche der Website). */
export async function searchNearby(cats, center, wanted = 20) {
  const set = new Set(cats);
  const found = [];
  for (const ix of await allIndexes()) {
    for (let i = 0; i < ix.n; i++) {
      if (!set.has(ix.kind[i])) continue;
      const d = distKm(center[0], center[1], ix.lon[i], ix.lat[i]);
      if (d <= NEARBY_MAX_KM) found.push({ ix, i, d });
    }
  }
  found.sort((a, b) => a.d - b.d);
  let radius = NEARBY_MIN_KM;
  while (radius < NEARBY_MAX_KM && found.filter(f => f.d <= radius).length < wanted) radius = Math.min(NEARBY_MAX_KM, radius * 1.6);
  const out = found.filter(f => f.d <= radius).slice(0, NEARBY_MAX).map(f => item(f.ix, f.i, center));
  return { items: out, radius };
}

/* Kategorien im sichtbaren Kartenausschnitt (w, s, e, n), nach Abstand zur Kartenmitte */
export async function searchInBounds(cats, bounds, center) {
  const set = new Set(cats);
  const [w, sLat, e, n] = bounds;
  const found = [];
  for (const ix of await allIndexes()) {
    for (let i = 0; i < ix.n; i++) {
      if (!set.has(ix.kind[i])) continue;
      const lon = ix.lon[i], lat = ix.lat[i];
      if (lon < w || lon > e || lat < sLat || lat > n) continue;
      found.push({ ix, i, d: distKm(center[0], center[1], lon, lat) });
    }
  }
  found.sort((a, b) => a.d - b.d);
  return { items: found.slice(0, VIEW_MAX).map(f => item(f.ix, f.i, center)), total: found.length };
}

/* ---------- Online (über den eigenen Server) ---------- */
function geoBase() {
  if (!Capacitor.isNativePlatform()) return "/dev-geo";   // Vite-Proxy beim Entwickeln
  try { return new URL(getSettings().manifestUrl).origin; } catch { return "https://andromeda-explorer.com"; }
}

/* Markierte Wege um einen Punkt (Wege-Ebene der Offline-Karte) → Trefferliste
 * wie die Suche: { name, kind: route_*, route, lon/lat (nächste Stelle), dist } */
const ROUTE_ONE = { hike: "Wanderweg", bike: "Radweg", mtb: "MTB-Strecke" };
const NET_LABEL = { 4: "international", 3: "national", 2: "regional", 1: "lokal" };
const routeItems = (list, rtype, lon, lat, max) =>
  list.slice(0, max).map(({ route, dist, at }) => ({
    name: route.nm || (route.r ? `${ROUTE_ONE[rtype]} ${route.r}` : ROUTE_ONE[rtype]),
    kind: "route_" + rtype, route, dist, lon: at ? at[0] : lon, lat: at ? at[1] : lat, ele: null,
    ctx: [route.r && route.nm ? `Nr. ${route.r}` : "", NET_LABEL[route.n] || ""].filter(Boolean).join(" · "),
  }));
export async function routesAround(lon, lat, rtype, radius = null) {
  let r = radius || 5;
  let list = await routesNear(lon, lat, r, [rtype]);
  if (!radius && list.length < 5) { r = 12; list = await routesNear(lon, lat, r, [rtype]); }
  return { items: routeItems(list, rtype, lon, lat, 80), radius: r };
}
/* Wege im sichtbaren Kartenausschnitt, nach Abstand zur Kartenmitte */
export const ROUTES_VIEW_MAX = 150;
export async function routesInView(bounds, center, rtype) {
  const list = await routesInBounds(bounds, center, [rtype]);
  return { items: routeItems(list, rtype, center[0], center[1], ROUTES_VIEW_MAX), total: list.length };
}

/* Region, Bezirk, Land zu einem Punkt (über den eigenen Server, nur auf
 * Knopfdruck) – Felder wie im Editor der Website */
export async function reverseOnline(lat, lon) {
  const url = `${geoBase()}/nominatim/reverse?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}&format=json&addressdetails=1&accept-language=zxx`;
  let data;
  if (Capacitor.isNativePlatform()) {
    const r = await CapacitorHttp.get({ url, headers: { Accept: "application/json" }, connectTimeout: 10000, readTimeout: 10000 });
    if (r.status !== 200) throw new Error("HTTP " + r.status);
    data = typeof r.data === "string" ? JSON.parse(r.data) : r.data;
  } else {
    const r = await fetch(url, { headers: { Accept: "application/json" } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    data = await r.json();
  }
  const a = (data && data.address) || {};
  return {
    country: a.country || "", country_code: (a.country_code || "").toLowerCase(),
    region: a.state || a.state_district || a.region || "",
    county: a.county || a.state_district || "",
    municipality: a.municipality || a.city || a.town || a.village || a.hamlet || "",
    place: a.village || a.hamlet || a.town || a.city || a.municipality || a.suburb || "",
  };
}

export async function searchOnline(query, center) {
  const params = new URLSearchParams({
    q: query, format: "json", limit: "8", addressdetails: "1", "accept-language": "de",
  });
  if (center) {
    const [lon, lat] = center;
    params.set("viewbox", `${lon - 1},${lat + 0.7},${lon + 1},${lat - 0.7}`);
  }
  const url = `${geoBase()}/nominatim/search?${params}`;
  let data;
  if (Capacitor.isNativePlatform()) {
    const r = await CapacitorHttp.get({ url, headers: { Accept: "application/json" }, connectTimeout: 8000, readTimeout: 8000 });
    if (r.status !== 200) throw new Error("HTTP " + r.status);
    data = typeof r.data === "string" ? JSON.parse(r.data) : r.data;
  } else {
    const r = await fetch(url, { headers: { Accept: "application/json" } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    data = await r.json();
  }
  return (Array.isArray(data) ? data : []).map(d => {
    const lon = parseFloat(d.lon), lat = parseFloat(d.lat);
    const parts = String(d.display_name || "").split(",").map(s => s.trim());
    return {
      name: d.name || parts[0] || "Ort", kind: "online", lon, lat, ele: null,
      ctx: parts.slice(1, 3).join(", "), rank: 50, online: true,
      dist: center ? distKm(center[0], center[1], lon, lat) : null,
    };
  }).filter(d => isFinite(d.lon) && isFinite(d.lat));
}

/* ---------- Suchfragen („Arzt in Bad Aussee“, siehe query.js) ---------- */
const PLACE_KINDS_SET = new Set(["city", "town", "village", "suburb", "quarter", "neighbourhood", "hamlet", "isolated_dwelling", "locality"]);
// „im Ort“: so weit reicht ein Ort ungefähr
const IN_RADIUS = { city: 6, town: 3.5, village: 2.5, suburb: 2, quarter: 1.5, neighbourhood: 1, hamlet: 1, isolated_dwelling: 0.6, locality: 1.2 };

/* Ort für eine Suchfrage: zuerst Orte (Stadt, Dorf …), sonst alles mit diesem Namen.
 * Gibt es mehrere Orte mit diesem Namen („Aspang“ als Flurname und
 * „Aspang-Markt“), gewinnt der größere bzw. nähere; die anderen kommen als
 * Auswahl mit (alts). */
const isPlaceKindName = k => PLACE_KINDS_SET.has(k);
const PLACE_WEIGHT = { city: 6, town: 5, village: 4, suburb: 3.5, quarter: 3, neighbourhood: 2.5, hamlet: 2, isolated_dwelling: 1, locality: 1 };
export async function findPlace(text, center, { placesOnly = false, strict = false } = {}) {
  const q = fold(text);
  if (!q) return null;
  const res = await searchOffline(text, center, 80);
  const good = it => { const f = fold(it.name); return f === q || f.startsWith(q + " ") || f.endsWith(" " + q) || f.split(" ").includes(q); };
  const places = res.filter(it => PLACE_KINDS_SET.has(it.kind));
  const cands = places.filter(good);
  if (cands.length) {
    const score = it => {
      const d = center ? distKm(center[0], center[1], it.lon, it.lat) : 0;
      return (PLACE_WEIGHT[it.kind] || 1) + (fold(it.name) === q ? 0.5 : 0) - 1.5 * Math.log10(1 + d / 5);
    };
    const ranked = cands.map(it => ({ it, s: score(it) })).sort((a, b) => b.s - a.s).map(x => x.it);
    // gleicher Ort mehrfach (Knoten und Fläche, Nachbarkacheln): nur einmal
    const uniq = [];
    for (const it of ranked) {
      if (uniq.some(u => fold(u.name) === fold(it.name) && distKm(u.lon, u.lat, it.lon, it.lat) < 3)) continue;
      uniq.push(it);
    }
    return { ...uniq[0], alts: uniq.slice(1, 6) };
  }
  if (placesOnly) return null;
  return (strict ? res.find(good) : places[0] || res.find(good)) || null;
}

/* Abstand eines Punkts zu einer Linie (km) und Stelle entlang der Linie (km) */
function nearLine(coords, cum, lon, lat) {
  let best = Infinity, along = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i], b = coords[i + 1];
    const cos = Math.cos(a[1] * Math.PI / 180);
    const ax = a[0] * cos, ay = a[1], bx = b[0] * cos, by = b[1], px = lon * cos, py = lat;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const ex = ax + t * dx - px, ey = ay + t * dy - py;
    const d = Math.sqrt(ex * ex + ey * ey) * 111.32;
    if (d < best) { best = d; along = cum[i] + t * (cum[i + 1] - cum[i]); }
  }
  return { d: best, along };
}

/*
 * pq: Ergebnis von parseQuery; env: { center, me: [lon,lat]|null, route: { coords, doneKm }|null,
 *      bounds: [w, s, e, n] (sichtbarer Kartenausschnitt) }
 * → { items, anchor: { name, kind, lon, lat, type }, radius, note, widened }
 */
export async function searchSmart(pq, env, wanted = 20) {
  const center = env.center;
  let anchor = null, note = "", name = pq.name ? fold(pq.name) : "";
  let mode = pq.mode, nameGuess = false;
  const t = pq.anchor.type;
  if (t === "place") {
    const pick = pq.anchor.pick;              // vom Benutzer gewählter Ort gleichen Namens
    let pl = pick || await findPlace(pq.anchor.text, center, { placesOnly: !!pq.anchor.guess, strict: !!pq.anchor.soft });
    // „Gasthaus am See“: gefunden wurde das Gasthaus selbst, kein Ort
    if (pl && !pick && pq.anchor.soft && !isPlaceKindName(pl.kind) && (pq.cats || []).includes(pl.kind)) pl = null;
    if (pl) anchor = { type: "place", name: pl.name, kind: pl.kind, ctx: pl.ctx, lon: pl.lon, lat: pl.lat, alts: pick ? pq.anchor.alts || [] : pl.alts || [] };
    else if (pq.anchor.guess) {               // „Gasthaus Krone“: kein Ort, also ein Name
      name = fold(pq.anchor.text);
      mode = "near";
      nameGuess = true;
    } else if (pq.anchor.soft) {              // „Gasthaus am See“: „am See“ gehört zum Namen
      name = fold([pq.name, pq.anchor.prep, pq.anchor.text].filter(Boolean).join(" "));
      mode = "near";
      nameGuess = true;
    } else return { items: [], anchor: null, note: `„${pq.anchor.text}“ nicht gefunden.` };
  }
  if (t === "route") {
    if (!env.route || !env.route.coords || env.route.coords.length < 2) {
      return { items: [], anchor: null, note: "Keine Route: zuerst eine Route planen, eine Tour öffnen oder navigieren." };
    }
    anchor = { type: "route", name: env.route.name || "Route" };
  }
  // sichtbarer Kartenausschnitt: um dessen Mitte, nur Treffer darin
  let view = null;
  if (!anchor && t === "view" && env.bounds) {
    const [w, s, e, n] = env.bounds;
    view = env.bounds;
    anchor = { type: "view", name: "dem Kartenausschnitt", lon: (w + e) / 2, lat: (s + n) / 2 };
  }
  if (!anchor) {
    const me = t === "me" && env.me;
    const p = me || center;
    anchor = { type: me ? "me" : "center", name: me ? "dem Standort" : "der Kartenmitte", lon: p[0], lat: p[1] };
    if (t === "me" && !env.me) note = "Position unbekannt, gesucht wird um die Kartenmitte.";
  }

  // --- Wanderwege, Radwege, MTB-Strecken ---
  if (pq.rtype) {
    const p = anchor.type === "route" ? center : [anchor.lon, anchor.lat];
    const vr = view ? Math.min(50, distKm(view[0], view[1], view[2], view[3]) / 2) : null;
    const r = await routesAround(p[0], p[1], pq.rtype, pq.mode === "fixed" ? pq.radius : vr);
    return { items: r.items, anchor, radius: r.radius, note, routes: true };
  }

  const cats = new Set(pq.cats);
  const toks = name ? name.split(" ") : [];
  const matchName = (ix, i) => {
    if (!toks.length) return true;
    const fn = ix.fname[i];
    return !!fn && toks.every(tk => fn.includes(" " + tk));
  };
  const eleOk = (ix, i) => {
    if (pq.eleMin == null && pq.eleMax == null) return true;
    const e = ix.ele[i];
    if (e === -32768) return false;
    return (pq.eleMin == null || e >= pq.eleMin) && (pq.eleMax == null || e <= pq.eleMax);
  };

  // --- entlang der Route ---
  if (anchor.type === "route") {
    const coords = env.route.coords;
    const cum = [0];
    for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + distKm(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]));
    const corridor = pq.radius != null ? Math.min(5, pq.radius) : alongKm();
    let w = 180, s = 90, e = -180, n = -90;
    for (const c of coords) { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); }
    const m = corridor / 111 * 1.6;
    const found = [];
    for (const ix of await allIndexes()) {
      for (let i = 0; i < ix.n; i++) {
        if (cats.size && !cats.has(ix.kind[i])) continue;
        if (!cats.size && !ix.fname[i]) continue;
        const lon = ix.lon[i], lat = ix.lat[i];
        if (lon < w - m || lon > e + m || lat < s - m || lat > n + m) continue;
        if (!matchName(ix, i) || !eleOk(ix, i)) continue;
        const r = nearLine(coords, cum, lon, lat);
        if (r.d > corridor) continue;
        if (env.route.doneKm != null && r.along < env.route.doneKm - 0.05) continue;   // schon vorbei
        found.push({ ix, i, d: r.d, along: r.along });
      }
    }
    found.sort((a, b) => a.along - b.along);
    const items = dedupe(found.map(f => ({ ...item(f.ix, f.i, null), dist: f.d, alongKm: f.along - (env.route.doneKm || 0) })));
    return { items: items.slice(0, NEARBY_MAX), anchor, radius: corridor, note, route: true, total: cum[cum.length - 1] };
  }

  // --- um einen Punkt ---
  const maxKm = view ? Math.min(50, distKm(view[0], view[1], view[2], view[3]) / 2 + 0.01)
    : mode === "fixed" ? Math.min(50, Math.max(0.1, pq.radius)) : 25;
  const placeF = anchor.type === "place" ? fold(anchor.name) : null;
  const found = [];
  for (const ix of await allIndexes()) {
    for (let i = 0; i < ix.n; i++) {
      if (cats.size ? !cats.has(ix.kind[i]) : !ix.fname[i]) continue;
      const d = distKm(anchor.lon, anchor.lat, ix.lon[i], ix.lat[i]);
      if (d > maxKm) continue;
      if (view && (ix.lon[i] < view[0] || ix.lon[i] > view[2] || ix.lat[i] < view[1] || ix.lat[i] > view[3])) continue;
      if (!matchName(ix, i) || !eleOk(ix, i)) continue;
      // Anker selbst nicht als Treffer
      if (anchor.type === "place" && d < 0.001 && ix.name[i] === anchor.name) continue;
      found.push({ ix, i, d, inPlace: placeF != null && fold(ix.ctx[i]) === placeF });
    }
  }
  found.sort((a, b) => a.d - b.d);
  let radius, widened = false, sel;
  if (view || mode === "fixed") { radius = maxKm; sel = found; }
  else if (mode === "in" && anchor.type === "place") {
    radius = IN_RADIUS[anchor.kind] || 1.5;
    sel = found.filter(f => f.d <= radius || (f.inPlace && f.d <= 12));
    if (!sel.length) widened = true;
  }
  if (!sel || widened) {
    radius = NEARBY_MIN_KM;
    while (radius < maxKm && found.filter(f => f.d <= radius).length < wanted) radius = Math.min(maxKm, radius * 1.6);
    sel = found.filter(f => f.d <= radius);
  }
  const items = dedupe(sel.slice(0, view ? VIEW_MAX : NEARBY_MAX).map(f => item(f.ix, f.i, [anchor.lon, anchor.lat])));
  return { items, anchor, radius, note, widened, nameGuess, total: view ? found.length : undefined };
}

const STOP_KINDS = new Set(["tram_stop", "bus_stop", "subway", "railway_station"]);
function dedupe(list) {
  const seen = new Set(), out = [];
  const stops = new Map();
  for (const it of list) {
    // Haltestellen gibt es oft je Richtung: gleicher Name im Umkreis von 150 m nur einmal
    if (STOP_KINDS.has(it.kind) && it.name) {
      const k = `${it.kind}|${it.name}`;
      const prev = stops.get(k) || [];
      if (prev.some(p => distKm(p.lon, p.lat, it.lon, it.lat) < 0.15)) continue;
      prev.push(it); stops.set(k, prev);
    }
    const key = `${it.name}|${it.kind}|${it.lon.toFixed(4)}|${it.lat.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it);
  }
  return out;
}

/* Nächster Ortsname zu einem Punkt (offline, für Namen von Aufnahmen):
 * Stadtteile, Dörfer, Städte; Weiler nur, wenn nichts Größeres nahe ist. */
const NAME_KINDS = { suburb: 2.5, quarter: 1.5, neighbourhood: 1, village: 3, town: 5, city: 8, hamlet: 1.2, isolated_dwelling: 0.6, locality: 1 };
export async function nearestPlace(lon, lat) {
  let best = null, bestScore = Infinity;
  try {
    for (const ix of await allIndexes()) {
      for (let i = 0; i < ix.n; i++) {
        const reach = NAME_KINDS[ix.kind[i]];
        if (!reach || !ix.name[i]) continue;
        const d = distKm(lon, lat, ix.lon[i], ix.lat[i]);
        if (d > 15) continue;
        const score = d / reach;            // größere Orte reichen weiter
        if (score < bestScore) { bestScore = score; best = { name: ix.name[i], kind: ix.kind[i], ctx: ix.ctx[i], d }; }
      }
    }
  } catch {}
  return best;
}

/* Punkte bestimmter Arten entlang einer Linie (für den Routen-Assistenten):
 * → [{ …Treffer, dist (km zur Linie), alongKm }] nach Kilometer sortiert */
export async function searchAlong(coords, cats, corridorKm = 1.5) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + distKm(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]));
  let w = 180, s = 90, e = -180, n = -90;
  for (const c of coords) { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); }
  const m = corridorKm / 111 * 1.6;
  const set = new Set(cats);
  // Linie für die Abstandsrechnung ausdünnen (schneller)
  const step = Math.max(1, Math.floor(coords.length / 1500));
  const thinC = [], thinCum = [];
  for (let i = 0; i < coords.length; i += step) { thinC.push(coords[i]); thinCum.push(cum[i]); }
  if (thinC[thinC.length - 1] !== coords[coords.length - 1]) { thinC.push(coords[coords.length - 1]); thinCum.push(cum[cum.length - 1]); }
  const found = [];
  for (const ix of await allIndexes()) {
    for (let i = 0; i < ix.n; i++) {
      if (!set.has(ix.kind[i])) continue;
      const lon = ix.lon[i], lat = ix.lat[i];
      if (lon < w - m || lon > e + m || lat < s - m || lat > n + m) continue;
      const r = nearLine(thinC, thinCum, lon, lat);
      if (r.d > corridorKm) continue;
      found.push({ ...item(ix, i, null), dist: r.d, alongKm: r.along });
    }
  }
  found.sort((a, b) => a.alongKm - b.alongKm);
  return dedupe(found);
}
