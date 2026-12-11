/* ============================================================
 * Routing mit BRouter (am Gerät über das native Plugin)
 *
 * Profile und Optionen wie im Routenplaner der Website
 * (routing.html, collectProfileRequest): Die Werte überschreiben die
 * assign-Variablen im Profil; das Profil selbst bleibt unverändert.
 * ============================================================ */
import { BRouter } from "andromeda-native";
import { tilesAlongLine } from "./tilemath.js";
import { isInstalled } from "./packages.js";
import { parseMessagesSegments } from "./planhelpers.js";
import { listProfiles, onProfilesChange, activityId, profileForActivity } from "./profiles.js";
import { isCustomSegment } from "./segments.js";
import { getSettings } from "./settings.js";
import { safeEmoji, safeText } from "./safe.js";
import { toBrouter } from "./nogo.js";

export const ACTIVITIES = {
  hiking:   { label: "Wandern",     icon: "🥾", profile: "wandern",  kind: "foot", group: "hiking",  timeLabel: "Gehzeit" },
  trekking: { label: "Trekkingrad", icon: "🚲", profile: "trekking", kind: "bike", group: "cycling", timeLabel: "Fahrzeit" },
  roadbike: { label: "Rennrad",     icon: "🚴", profile: "rennrad",  kind: "bike", group: "cycling", timeLabel: "Fahrzeit" },
  running:  { label: "Laufen",      icon: "🏃", profile: "laufen",   kind: "foot", group: "running", timeLabel: "Laufzeit" },
};

/* Eigene Profile als weitere Aktivitäten (Schlüssel c_<id>) */
export function syncCustomActivities() {
  for (const k of Object.keys(ACTIVITIES)) if (ACTIVITIES[k].custom) delete ACTIVITIES[k];
  for (const p of listProfiles()) {
    const bike = p.kind === "bike";
    ACTIVITIES[activityId(p)] = { label: safeText(p.name, 60), icon: safeEmoji(p.emoji, "🧩"), profile: `custom_${p.id}`, kind: p.kind, custom: true,
      group: bike ? "cycling" : "hiking", timeLabel: bike ? "Fahrzeit" : "Gehzeit" };
  }
}
syncCustomActivities();
onProfilesChange(syncCustomActivities);

/* Persönliche Einstellung wie auf der Website: Zeit × Faktor */
export const FITNESS = [
  { v: 0.85, label: "Sehr fit / sportlich" },
  { v: 1.0, label: "Fit" },
  { v: 1.2, label: "Durchschnittlich" },
  { v: 1.4, label: "Gemütlich" },
  { v: 1.6, label: "Entspannt / mit Pausen" },
];
export const DEFAULT_FITNESS = 1.2;
/* wie www/scripts/config.js (ACTIVITY_BASE_TIME_MULT) und routing.html */
const ACT_MULT = { hiking: 1.0, cycling: 1.0, running: 0.6 };
const STRAIGHT_KMH = { hiking: 4.0, cycling: 15.0, running: 9.0 };

/* Optionen: key = Profilvariable */
export const FOOT_OPTIONS = [
  { key: "consider_elevation", label: "Höhenmeter berücksichtigen", def: false },
  { key: "consider_river", label: "Flüsse / Seen bevorzugen", def: false },
  { key: "consider_forest", label: "Wald / Grünflächen bevorzugen", def: false },
  { key: "consider_town", label: "Städte meiden", def: false },
  { key: "consider_noise", label: "Lärm meiden", def: false },
  { key: "iswet", label: "Nasses Wetter berücksichtigen", def: false },
  { key: "shortest_way", label: "Möglichst schnell am Ziel", def: false },
  { key: "allow_poor_visibility", label: "Schlecht sichtbare Wege zulassen", def: false },
];
export const BIKE_OPTIONS = [
  { key: "stick_to_cycleroutes", label: "Auf Radrouten bleiben", def: false },
  { key: "avoid_unsafe", label: "Hauptstraßen vermeiden", def: false },
  { key: "consider_elevation", label: "Höhenmeter berücksichtigen", def: true },
  { key: "consider_traffic", label: "Verkehr berücksichtigen", def: false },
  { key: "consider_river", label: "Flüsse / Seen bevorzugen", def: false },
  { key: "consider_forest", label: "Wald / Grünflächen bevorzugen", def: false },
  { key: "consider_town", label: "Städte meiden", def: false },
  { key: "consider_noise", label: "Lärm meiden", def: false },
  { key: "fastest_way", label: "Möglichst schnell am Ziel", def: false },
];
export const SAC_LEVELS = [
  { v: "0", label: "T0: nur einfachste Wege" },
  { v: "1", label: "T1: Wandern" },
  { v: "2", label: "T2: Bergwandern" },
  { v: "3", label: "T3: anspruchsvolles Bergwandern" },
  { v: "4", label: "T4: Alpinwandern" },
  { v: "5", label: "T5: anspruchsvolles Alpinwandern" },
  { v: "6", label: "T6: schwieriges Alpinwandern" },
];

export function defaultOptions(activity) {
  const a = ACTIVITIES[activity];
  const o = {};
  if (!a || a.custom) return o;        // eigenes Profil: Werte stehen im Profil selbst
  for (const opt of a.kind === "bike" ? BIKE_OPTIONS : FOOT_OPTIONS) o[opt.key] = opt.def;
  if (a.kind === "foot") { o.SAC_scale_limit = "2"; o.SAC_scale_preferred = "1"; }
  if (a.profile === "trekking") o.consider_traffic = true;   // Trekkingrad: Verkehr standardmäßig berücksichtigen
  return o;
}

/* Standard-Planungsparameter (Einstellungen): gelten für jede neue Planung */
export function standardOptions(activity) {
  const own = ((getSettings().planDefaults || {}).options || {})[activity];
  return { ...defaultOptions(activity), ...(own || {}) };
}
export function standardFitness() {
  const f = +(getSettings().planDefaults || {}).fitness;
  return FITNESS.some(x => x.v === f) ? f : DEFAULT_FITNESS;
}

/* SAC-Stufe (0–6) aus den Weg-Merkmalen von BRouter */
const SAC_NUM = { hiking: 1, mountain_hiking: 2, demanding_mountain_hiking: 3, alpine_hiking: 4, demanding_alpine_hiking: 5, difficult_alpine_hiking: 6 };
export function maxSacOf(tagSegments) {
  let m = 0;
  for (const t of tagSegments || []) {
    const s = /(?:^|\s)sac_scale=([a-z_]+)/.exec((t.properties && t.properties.wayTags) || "");
    if (s && SAC_NUM[s[1]] > m) m = SAC_NUM[s[1]];
  }
  return m;
}

function profileParams(activity, options) {
  const a = ACTIVITIES[activity];
  const p = { processUnusedTags: "1", turnInstructionMode: "3" };
  // BRouter liest Profil-Variablen als Zahl → Booleans als 1/0 übergeben
  if (a.custom) return p;
  for (const [k, v] of Object.entries(options || {})) p[k] = typeof v === "boolean" ? (v ? "1" : "0") : String(v);
  delete p.use_proposed_cycleroutes;   // Schalter entfernt; ältere Einstellungen und Plandateien wirken nicht mehr
  // Rennrad: Verkehr ist dort eine Gewichtung – aus = leicht (0.4), ein = stark (1)
  if (a.profile === "rennrad") p.consider_traffic = options && options.fastest_way ? "0" : options && options.consider_traffic ? "1" : "0.4";
  if (a.kind === "foot") p.SAC_access_penalty = "100000";
  return p;
}

const profileCache = new Map();
async function profileText(name, activity) {
  const own = profileForActivity(activity);
  if (own) return own.text;
  if (!profileCache.has(name)) {
    const res = await fetch(`profiles/${name}.brf`);
    if (!res.ok) throw new Error(`Profil ${name} fehlt in der App (npm run assets).`);
    profileCache.set(name, await res.text());
  }
  return profileCache.get(name);
}

/* Kacheln, die für diese Wegpunkte fehlen */
export function missingTiles(lonlats) {
  return tilesAlongLine(lonlats).filter(n => !isInstalled(n) && !isCustomSegment(n));
}

/* nogos: Sperrgebiete (core/nogo.js), optional
 * → { coords: [[lon,lat,ele]…], distance, ascent, time, hints, geojson } */
export async function calcRoute(lonlats, activity, options, nogos = null) {
  const a = ACTIVITIES[activity];
  const ng = toBrouter(nogos);
  let res;
  try {
    res = await BRouter.route({
      lonlats,
      profileName: a.profile,
      profileText: await profileText(a.profile, activity),
      params: profileParams(activity, options),
      timode: 3,
      ...(ng ? { nogos: ng } : {}),
    });
  } catch (e) {
    // Ohne Weg um die Sperrgebiete herum meldet BRouter nur „keine Route“
    const msg = String((e && e.message) || e);
    if (ng && /keine route|no track|island|not found/i.test(msg)) throw new Error(`${msg} Möglicherweise führt kein Weg um die Sperrgebiete herum.`);
    throw e;
  }
  const gj = JSON.parse(res.geojson);
  const f = gj.features && gj.features[0];
  if (!f) throw new Error("Leere Antwort von BRouter");
  const props = f.properties || {};
  const coords = f.geometry.type === "LineString" ? f.geometry.coordinates : f.geometry.coordinates.flat();
  const messages = [];
  for (const feat of gj.features || []) {
    const m = feat.properties && feat.properties.messages;
    if (Array.isArray(m)) messages.push(...m);
  }
  // Wandern: Zeit von BRouter, Abschnitte über T3 nach DIN 33466 mit Aufschlag (siehe utils.js)
  let time = parseFloat(props["total-time"]) || 0;
  let hike = null;
  if (ACTIVITIES[activity] && ACTIVITIES[activity].group === "hiking" && window.AndromedaUtils.hikingTime) {
    hike = window.AndromedaUtils.hikingTime(coords, parseMessagesSegments(messages, coords), time);
    time = hike.seconds;
  }
  return {
    geojson: gj,
    coords,
    messages,
    distance: parseFloat(props["track-length"]) || 0,
    ascent: parseFloat(props["filtered ascend"]) || 0,
    time,
    hike,
    hints: window.AndromedaTurns ? window.AndromedaTurns.fromBrouterGeojson(gj) : [],
    millis: res.millis,
  };
}

/* ============================================================
 * Ganze Planung: BRouter-Abschnitte und Off-Grid-Abschnitte
 * (Luftlinie), wie der Routenplaner der Website.
 * points: [{ lngLat: [lon, lat], sl: bool }]; ein Abschnitt ist
 * Luftlinie, wenn einer seiner beiden Punkte „Off-Grid“ ist.
 * ============================================================ */
export function planSegments(points) {
  const segs = [];
  for (let i = 1; i < points.length; i++) {
    const straight = !!(points[i - 1].sl || points[i].sl);
    const last = segs[segs.length - 1];
    if (!straight && last && last.type === "route") last.pts.push(points[i].lngLat);
    else if (straight) segs.push({ type: "straight", pts: [points[i - 1].lngLat, points[i].lngLat] });
    else segs.push({ type: "route", pts: [points[i - 1].lngLat, points[i].lngLat] });
  }
  return segs;
}

/* Kacheln, die für die BRouter-Abschnitte fehlen */
export function missingTilesFor(points) {
  const pts = planSegments(points).filter(s => s.type === "route").flatMap(s => s.pts);
  return pts.length ? missingTiles(pts) : [];
}

const H = (a, b) => window.AndromedaUtils.haversineM(a[1], a[0], b[1], b[0]);

/* → { coords, distance, ascent, descent, baseTime, time, hints, tagSegments, parts, wpIdx } */
export async function calcPlan(points, activity, options, fitness, nogos = null) {
  const a = ACTIVITIES[activity];
  const mult = ACT_MULT[a.group] ?? 1.0;
  const coords = [], hints = [], tagSegments = [], parts = [];
  let distance = 0, baseTime = 0;
  for (const seg of planSegments(points)) {
    if (seg.type === "route") {
      const r = await calcRoute(seg.pts, activity, options, nogos);
      const offset = coords.length ? coords.length - 1 : 0;
      const add = coords.length ? r.coords.slice(1) : r.coords;
      coords.push(...add);
      for (const h of r.hints || []) hints.push({ ...h, index: h.index + offset });
      for (const t of parseMessagesSegments(r.messages, r.coords)) tagSegments.push(t);
      parts.push({ type: "route", coords: r.coords });
      distance += r.distance;
      baseTime += r.time;
    } else {
      const [p, q] = seg.pts;
      // Höhe der Endpunkte von den Nachbarabschnitten übernehmen, wenn bekannt
      const prev = coords[coords.length - 1];
      const A = prev && Math.abs(prev[0] - p[0]) < 1e-6 && Math.abs(prev[1] - p[1]) < 1e-6 ? prev : [p[0], p[1]];
      if (!coords.length || A !== prev) coords.push(A);
      coords.push([q[0], q[1]]);
      const d = H(p, q);
      distance += d;
      baseTime += (d / 1000) / (STRAIGHT_KMH[a.group] || 4) * 3600 / (mult || 1);
      parts.push({ type: "straight", coords: [[p[0], p[1]], [q[0], q[1]]] });
      tagSegments.push({ type: "straight", coords: [[p[0], p[1]], [q[0], q[1]]], length_m: d, properties: {} });
    }
  }
  const elev = coords.map(c => (c.length > 2 && isFinite(c[2]) ? c[2] : null));
  const ad = elev.some(e => e != null) ? window.AndromedaUtils.ascentDescent(elev) : { ascent: 0, descent: 0 };
  // Index jedes Wegpunkts in der Gesamtlinie (für „Zwischenpunkt einfügen“)
  const wpIdx = [];
  let from = 0;
  for (const p of points) {
    let best = from, bd = Infinity;
    for (let i = from; i < coords.length; i++) {
      const dx = coords[i][0] - p.lngLat[0], dy = coords[i][1] - p.lngLat[1];
      const dd = dx * dx + dy * dy;
      if (dd < bd) { bd = dd; best = i; }
    }
    wpIdx.push(best);
    from = best;
  }
  return {
    coords, distance, ascent: ad.ascent, descent: ad.descent,
    baseTime, time: baseTime * mult * (fitness || DEFAULT_FITNESS),
    hints, tagSegments, parts, wpIdx,
  };
}
