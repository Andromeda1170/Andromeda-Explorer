/* ============================================================
 * Aktualitätsprüfung einer Tour
 *
 * Die Route der Tour wird mit BRouter auf dem Wegenetz der installierten
 * Offline-Karte nachgeplant und mit dem Original verglichen. Gemeldet
 * werden grobe Änderungen: abweichender Verlauf (Weg fehlt oder ist
 * gesperrt), geänderte SAC-Einstufung, gesperrte Wege und Baustellen auf
 * der Prüfroute, deutlich geänderte Länge oder Höhenmeter.
 *
 * Einstellungen der Prüfroute: alle Vorlieben aus, SAC-Grenze T6, schlecht
 * sichtbare Wege zugelassen (die Tour darf jeden Weg enthalten, den sie schon
 * bisher enthielt). Wegpunkte wie
 * beim Nachplanen einer GPX-Datei, mit Nachbesserung, wo die Route vom
 * Original abweicht. Abschnitte abseits des Wegenetzes (Luftlinie in der
 * Planung) werden übernommen und nicht geprüft.
 *
 * Nichts davon wird gespeichert.
 * ============================================================ */
import { ACTIVITIES, calcRoute, defaultOptions, maxSacOf, missingTiles } from "./routing.js";
import {
  parseMessagesSegments, extractWaypointsFromGpx, refineIndicesAgainstRoute,
  trackDeviationFromRoute, GPX_REFINE_PASSES, GPX_MAX_WAYPOINTS_TOTAL,
} from "./planhelpers.js";

const H = (a, b) => window.AndromedaUtils.haversineM(a[1], a[0], b[1], b[0]);
export const AGE_WARN_DAYS = 365;

/* Abweichung ab dieser Entfernung vom Original, auf mindestens dieser Länge */
const DEV_M = { foot: 40, bike: 50 };
const MIN_RUN_M = 120;
const SAC_NUM = { hiking: 1, mountain_hiking: 2, demanding_mountain_hiking: 3, alpine_hiking: 4, demanding_alpine_hiking: 5, difficult_alpine_hiking: 6 };

/* Datum der Tour (zuletzt geändert, sonst erstellt) */
export function tourDate(data) {
  const m = (data && data.manifest) || {};
  for (const v of [m.modified, m.created]) {
    const d = v ? new Date(v) : null;
    if (d && !isNaN(d)) return d;
  }
  return null;
}
export function tourAgeDays(data, now = Date.now()) {
  const d = tourDate(data);
  return d ? (now - d.getTime()) / 86400000 : null;
}

/* Prüf-Einstellungen: Vorlieben aus, nichts ausschließen, was die Tour enthalten kann */
export function checkOptions(activity) {
  const o = defaultOptions(activity);
  for (const k of Object.keys(o)) if (typeof o[k] === "boolean") o[k] = false;
  const a = ACTIVITIES[activity];
  if (a && a.kind === "foot") { o.SAC_scale_limit = "6"; o.SAC_scale_preferred = "1"; o.allow_poor_visibility = true; }
  return o;
}

/* ---------- Hilfen ---------- */
function cumDist(coords) {
  const d = [0];
  for (let i = 1; i < coords.length; i++) d.push(d[i - 1] + H(coords[i - 1], coords[i]));
  return d;
}
const tagsOf = s => " " + (((s && s.properties) || {}).wayTags || "") + " ";
const tagVal = (tags, k) => { const m = new RegExp(`\\s${k.replace(/[:]/g, "\\:")}=([^\\s]+)`).exec(tags); return m ? m[1] : null; };
export function sacOfSeg(s) { const v = tagVal(tagsOf(s), "sac_scale"); return v ? SAC_NUM[v] || 0 : 0; }

/* Läufe (zusammenhängende Indexbereiche), in denen pred gilt, ab einer Mindestlänge */
function runs(coords, pred, minLen) {
  const cd = cumDist(coords);
  const out = [];
  let s = -1;
  for (let i = 0; i <= coords.length; i++) {
    const on = i < coords.length && pred(i);
    if (on && s < 0) s = i;
    else if (!on && s >= 0) {
      const a = Math.max(0, s - 1), b = Math.min(coords.length - 1, i);
      const len = cd[b] - cd[a];
      if (len >= minLen) out.push({ from: a, to: b, len });
      s = -1;
    }
  }
  return out;
}
const mid = c => c[Math.floor(c.length / 2)];

/* Abschnitte der Tour zwischen Luftlinien-Stücken der ursprünglichen Planung */
export function splitAtStraight(coords, origSegs) {
  const straight = (origSegs || []).filter(s => s && s.type === "straight" && s.coords && s.coords.length >= 2);
  if (!straight.length) return { parts: [{ from: 0, to: coords.length - 1 }], straight: [] };
  const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
  const cuts = [];
  let from = 0;
  for (const s of straight) {
    const p = s.coords[0], q = s.coords[s.coords.length - 1];
    let i = -1;
    for (let k = from; k < coords.length - 1; k++) if (same(coords[k], p) && same(coords[k + 1], q)) { i = k; break; }
    if (i >= 0) { cuts.push(i); from = i + 1; }
  }
  const parts = [];
  let start = 0;
  for (const i of cuts) {
    if (i > start) parts.push({ from: start, to: i });
    start = i + 1;
  }
  if (start < coords.length - 1) parts.push({ from: start, to: coords.length - 1 });
  return { parts, straight: cuts };
}

/* ---------- Nachplanen ---------- */
async function routeAlong(track, activity, options, onPass) {
  let idx = extractWaypointsFromGpx(track);
  if (idx.length < 2) idx = [0, track.length - 1];
  onPass && onPass(1);
  let res = await calcRoute(idx.map(i => track[i]), activity, options);
  for (let pass = 0; pass < GPX_REFINE_PASSES; pass++) {
    const add = refineIndicesAgainstRoute(track, idx, res.coords);
    if (!add.length) break;
    const next = Array.from(new Set(idx.concat(add))).sort((a, b) => a - b);
    if (next.length > GPX_MAX_WAYPOINTS_TOTAL) break;
    onPass && onPass(pass + 2);
    try {
      res = await calcRoute(next.map(i => track[i]), activity, options);
      idx = next;
    } catch { break; }                  // bisheriges Ergebnis behalten
  }
  return res;
}

/* coords: Route der Tour; origSegs: tag_segments der Tour (falls vorhanden)
 * → { coords, segs, parts } oder Fehler */
export async function planCheckRoute(coords, origSegs, activity, { onProgress, cancelled } = {}) {
  const options = checkOptions(activity);
  const pts = coords.map(c => [c[0], c[1]]);
  const { parts, straight } = splitAtStraight(pts, origSegs);
  const out = [], segs = [];
  let n = 0;
  for (const p of parts) {
    if (cancelled && cancelled()) throw new Error("abgebrochen");
    n++;
    const track = pts.slice(p.from, p.to + 1);
    const res = await routeAlong(track, activity, options, pass => onProgress && onProgress(n, parts.length, pass));
    // Luftlinie davor übernehmen
    if (out.length) {
      const last = out[out.length - 1], first = res.coords[0];
      segs.push({ type: "straight", coords: [[last[0], last[1]], [first[0], first[1]]], properties: {} });
    }
    out.push(...res.coords);
    segs.push(...parseMessagesSegments(res.messages, res.coords));
  }
  return { coords: out, segs, straightCount: straight.length };
}

/* Fehlende Offline-Karten für die Prüfung */
export function missingForCheck(coords) {
  return missingTiles(coords.filter((_, i) => i % 5 === 0 || i === coords.length - 1).map(c => [c[0], c[1]]));
}

/* ---------- Vergleich ----------
 * orig/neu: [[lon,lat,(ele)]…], origSegs/newSegs: tag_segments.
 * → { findings: [{ kind, level, text, coords, at, len }], lines: GeoJSON-Features } */
const CLOSED = [
  { re: /\s(?:access|foot)=(?:no)\s/, foot: true, label: "Zutritt verboten" },
  { re: /\s(?:access|foot)=(?:private)\s/, foot: true, label: "Privatweg" },
  { re: /\s(?:access|bicycle|vehicle)=(?:no)\s/, bike: true, label: "Zufahrt verboten" },
  { re: /\s(?:access|bicycle|vehicle)=(?:private)\s/, bike: true, label: "Privatweg" },
  { re: /\shighway=construction\s|\sconstruction=/, foot: true, bike: true, label: "Baustelle" },
  { re: /\shighway=(?:abandoned|disused)\s|\sabandoned:highway=|\sdisused:highway=/, foot: true, bike: true, label: "Aufgelassener Weg" },
  { re: /\shighway=proposed\s/, foot: true, bike: true, label: "Geplanter, noch nicht gebauter Weg" },
];

export function compareRoutes({ orig, origSegs, neu, newSegs, kind = "foot", straightCount = 0 }) {
  const foot = kind !== "bike";
  const findings = [], lines = [];
  const TH = DEV_M[foot ? "foot" : "bike"];
  const fmtLen = m => m >= 1000 ? `${(m / 1000).toFixed(1).replace(".", ",")} km` : `${Math.round(m / 10) * 10} m`;
  const line = (c, k) => ({ type: "Feature", properties: { k }, geometry: { type: "LineString", coordinates: c.map(p => [p[0], p[1]]) } });

  // 1. Verlauf: wo das Original nicht mehr befolgt wird, wo die Prüfroute anders führt
  if (orig.length > 1 && neu.length > 1) {
    const straightOrig = new Set();
    for (const s of (origSegs || []).filter(s => s.type === "straight")) for (const p of s.coords || []) straightOrig.add(p[0].toFixed(6) + "," + p[1].toFixed(6));
    const devO = trackDeviationFromRoute(orig, neu);
    const offO = i => !(devO[i] <= TH) && !straightOrig.has(orig[i][0].toFixed(6) + "," + orig[i][1].toFixed(6));
    const gone = runs(orig, offO, MIN_RUN_M);
    const devN = trackDeviationFromRoute(neu, orig);
    const detours = runs(neu, i => !(devN[i] <= TH), MIN_RUN_M);
    for (const d of detours) lines.push(line(neu.slice(d.from, d.to + 1), "detour"));
    for (const g of gone) {
      const c = orig.slice(g.from, g.to + 1);
      lines.push(line(c, "gone"));
      findings.push({ kind: "route", level: "warn", at: mid(c), coords: c, len: g.len, order: g.from,
        text: `Abweichender Verlauf auf ${fmtLen(g.len)}`,
        detail: "Der Weg der Tour ist im Kartenstand hier nicht durchgehend vorhanden oder nicht begehbar, etwa wegen einer Sperre. Die Prüfroute führt anders." });
    }
    // Umwege ohne verlassenes Original in der Nähe (z. B. Stichweg zu einem verlegten Weg)
    for (const d of detours) {
      const c = neu.slice(d.from, d.to + 1), m = mid(c);
      const near = gone.some(g => orig.slice(g.from, g.to + 1).some(p => H(p, m) < 400));
      if (near) continue;
      findings.push({ kind: "route", level: "warn", at: m, coords: c, len: d.len, order: nearestIdx(orig, m),
        text: `Abweichender Verlauf auf ${fmtLen(d.len)}`,
        detail: "Die Prüfroute weicht hier vom Weg der Tour ab. Möglicherweise wurde der Weg verlegt oder ein Teil ist gesperrt." });
    }
  }

  // 2. Gesperrte Wege, Baustellen, aufgelassene Wege auf der Prüfroute
  for (const rule of CLOSED.filter(r => (foot ? r.foot : r.bike))) {
    const hit = (newSegs || []).map(s => rule.re.test(tagsOf(s)));
    for (const g of groupSegs(newSegs || [], hit)) {
      if (g.len < 20) continue;
      lines.push(line(g.coords, "closed"));
      findings.push({ kind: "closed", level: "warn", at: mid(g.coords), coords: g.coords, len: g.len, order: nearestIdx(orig, mid(g.coords)),
        text: `${rule.label} auf ${fmtLen(g.len)}`,
        detail: "Laut Kartenstand ist dieser Abschnitt gesperrt oder nicht benutzbar. Die Prüfroute verwendet ihn, weil sonst keine Verbindung besteht oder er Teil einer markierten Route ist." });
    }
  }

  // 3. SAC-Skala (zu Fuß)
  if (foot) {
    const oldHas = (origSegs || []).some(s => s.type !== "straight" && (s.properties || {}).wayTags);
    const oldMax = maxSacOf(origSegs), newMax = maxSacOf(newSegs);
    if (oldHas) {
      // abschnittsweise: SAC der Prüfroute gegen das Original an derselben Stelle
      const oldPts = [];
      for (const s of origSegs || []) {
        const v = sacOfSeg(s);
        for (const p of s.coords || []) oldPts.push([p[0], p[1], v]);
      }
      const sacAt = p => {
        let best = null, bd = 30;
        for (const q of oldPts) { const d = H(p, q); if (d < bd) { bd = d; best = q[2]; } }
        return best;
      };
      const ch = (newSegs || []).map(s => {
        if (s.type === "straight" || !s.coords || s.coords.length < 2) return null;
        const o = sacAt(mid(s.coords));
        const v = sacOfSeg(s);
        return o == null || o === v ? null : `${o}>${v}`;
      });
      for (const g of groupSegs(newSegs || [], ch, true)) {
        const [o, v] = g.key.split(">").map(Number);
        if (g.len < 50 && Math.abs(v - o) < 2) continue;
        const up = v > o;
        lines.push(line(g.coords, "sac"));
        findings.push({ kind: "sac", level: up ? "warn" : "info", at: mid(g.coords), coords: g.coords, len: g.len, order: nearestIdx(orig, mid(g.coords)),
          text: `SAC-Skala auf ${fmtLen(g.len)}: jetzt ${sacName(v)}, bisher ${sacName(o)}`,
          detail: up ? "Der Abschnitt ist im Kartenstand schwieriger eingestuft als in der Tour." : "Der Abschnitt ist im Kartenstand leichter eingestuft als in der Tour." });
      }
      if (newMax > oldMax && !findings.some(f => f.kind === "sac" && f.level === "warn")) {
        findings.push({ kind: "sac", level: "warn", order: 0, text: `Höchste SAC-Stufe jetzt T${newMax}, bisher T${oldMax || 0}` });
      }
    } else if (newMax > 0) {
      findings.push({ kind: "sac", level: "info", order: -1, text: `Höchste SAC-Stufe laut Kartenstand: T${newMax}`,
        detail: "Die Tour enthält keine Wegmerkmale, ein Vergleich der Einstufung ist daher nicht möglich." });
    }
  }

  // 4. Länge und Höhenmeter
  const len = c => { let d = 0; for (let i = 1; i < c.length; i++) d += H(c[i - 1], c[i]); return d; };
  const lo = len(orig), ln = len(neu);
  if (lo > 0 && Math.abs(ln - lo) >= 500 && Math.abs(ln - lo) / lo >= 0.1) {
    findings.push({ kind: "stats", level: "info", order: 1e9, text: `Länge der Prüfroute ${fmtLen(ln)}, Tour ${fmtLen(lo)}` });
  }
  const asc = c => {
    const e = c.map(p => (p.length > 2 && isFinite(p[2]) ? p[2] : null));
    return e.filter(x => x != null).length >= 20 ? window.AndromedaUtils.ascentDescent(e).ascent : null;
  };
  const ao = asc(orig), an = asc(neu);
  if (ao != null && an != null && Math.abs(an - ao) >= 100 && Math.abs(an - ao) / Math.max(ao, 1) >= 0.15) {
    findings.push({ kind: "stats", level: "info", order: 1e9 + 1, text: `Anstieg der Prüfroute ${Math.round(an)} m, Tour ${Math.round(ao)} m` });
  }

  if (straightCount) {
    findings.push({ kind: "straight", level: "info", order: 1e9 + 2, text: `Abschnitte abseits des Wegenetzes nicht geprüft: ${straightCount}`,
      detail: "Diese Abschnitte wurden in der Planung als Luftlinie gezeichnet und haben keinen Weg im Kartenstand." });
  }

  findings.sort((a, b) => (a.level === b.level ? 0 : a.level === "warn" ? -1 : 1) || a.order - b.order);
  return { findings, lines, lenOrig: lo, lenNew: ln };
}

function sacName(v) { return v > 0 ? `T${v}` : "ohne Angabe"; }

function nearestIdx(coords, p) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < coords.length; i++) { const d = (coords[i][0] - p[0]) ** 2 + (coords[i][1] - p[1]) ** 2; if (d < bd) { bd = d; best = i; } }
  return best;
}

/* Aufeinanderfolgende Abschnitte mit gleichem Wert zusammenfassen */
function groupSegs(segs, vals, byKey = false) {
  const out = [];
  let cur = null;
  segs.forEach((s, i) => {
    const v = vals[i];
    if (v && (!cur || (byKey && cur.key !== v))) {
      if (cur) out.push(cur);
      cur = { key: v, coords: (s.coords || []).slice(), len: s.length_m || 0 };
    } else if (v && cur) {
      cur.coords.push(...(s.coords || []).slice(1));
      cur.len += s.length_m || 0;
    } else if (cur) { out.push(cur); cur = null; }
  });
  if (cur) out.push(cur);
  return out.filter(g => g.coords.length > 1);
}
