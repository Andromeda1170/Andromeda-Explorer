/* Navigationslogik — übernommen aus dem Navigator der Website
 * (www/scripts/nav/route-geometry.js, turns.js, constants.js), dort
 * globale Skripte für Leaflet; hier als Modul ohne Karte und ohne DOM.
 * Schwellwerte und Verfahren sind unverändert, damit App und Website
 * gleich navigieren:
 *
 *  - Route auf 10 m verdichten, Meter ab Start je Punkt
 *  - Abbiegepunkte aus den Abbiegeanweisungen (BRouter/TourPack), sonst
 *    aus der Geometrie
 *  - Position auf jedes Segment projizieren, Durchgänge (Hin-/Rückweg),
 *    Richtungsfilter, Kontinuität
 *  - falsche Richtung: 25 m netto entgegen der Route
 */
const U = () => window.AndromedaUtils;
const TT = () => window.AndromedaTurns;
const H = (a, b, c, d) => U().haversineM(a, b, c, d);
const B = (a, b, c, d) => U().bearing(a, b, c, d);

export const OFF_ROUTE_M = 30;              // OFF_ROUTE_THRESHOLD_M
export const APPROACH_THRESHOLD_M = 50;     // ab hier „Zurück zur Route“ anbieten
export const APPROACH_ARRIVAL_M = 50;       // (alt) Weg zur Route: angekommen
export const APPROACH_ON_ROUTE_M = 12;      // Weg zur Route: wirklich auf der Route
export const APPROACH_ARRIVAL_POINT_M = 25; // Abstecher zu einem Punkt: angekommen
const INTERVAL_M = 10;
const TURN_WINDOW_M = 20;
const TURN_MIN_ANGLE_DEG = 25;
const TURN_MIN_SPACING_M = 12;
const TURN_MAX_ANGLE_DEG = 160;
const TURN_LOCAL_MAX_IDX = 2;
export const TURN_HOLD_M = 5;
export const TURN_SHOW_DISTANCE_M = { hiking: 200, running: 200, cycling: 1000 };
export const TURN_NOW_M = 5;
// Zwei Abbiegungen kurz hintereinander: die erste sagt die zweite mit an
// („…, danach gleich rechts“), die Anzeige springt sofort zur zweiten.
// Gleich der „Jetzt“-Distanz der Sprachansage (wie NavGuidance.chained).
export const TURN_CHAIN_M = { hiking: 15, running: 20, cycling: 35 };
const TURN_JITTER_M = 8;
const UTURN_MIN_ANGLE_DEG = 150;
const UTURN_CHECK_M = [20, 40];
const UTURN_RETRACE_M = 4;
const PROJECTION_TOLERANCE_M = 20;
const WRONG_WAY_M = 25;
const JUMP_M = 60;              // so weit auf einmal zurück = Sprung, nicht Umkehren
const TRAIL_MAX_AGE_MS = 30000;
const TRAIL_MIN_DIST_M = 8;

/* ---------- Verdichten, Distanzen, Höhenmeter ---------- */
function interpolate(coords, maxGap) {
  if (!coords || coords.length < 2) return coords || [];
  const out = [coords[0]];
  for (let i = 1; i < coords.length; i++) {
    const p = coords[i - 1], c = coords[i];
    const d = H(p[1], p[0], c[1], c[0]);
    if (d > maxGap) {
      const steps = Math.ceil(d / maxGap);
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        const lon = p[0] + t * (c[0] - p[0]), lat = p[1] + t * (c[1] - p[1]);
        out.push(p.length >= 3 && c.length >= 3 && p[2] != null && c[2] != null ? [lon, lat, p[2] + t * (c[2] - p[2])] : [lon, lat]);
      }
    }
    out.push(c);
  }
  return out;
}

/* coords: [[lon, lat, ele?]…], hints: Abbiegeanweisungen (turninstr.js)
 * → { latlngs [[lat,lon,ele?]], cumDist, cumAsc, total, turns, turnSource } */
export function buildNavTrack(coords, hints) {
  const dense = interpolate(coords, INTERVAL_M);
  const latlngs = dense.map(c => (c.length >= 3 && c[2] != null ? [c[1], c[0], c[2]] : [c[1], c[0]]));
  const cumDist = [0];
  for (let i = 1; i < latlngs.length; i++) {
    cumDist.push(cumDist[i - 1] + H(latlngs[i - 1][0], latlngs[i - 1][1], latlngs[i][0], latlngs[i][1]));
  }
  // Aufstieg mit 3 m Schwelle (Rauschen der Höhendaten)
  const cumAsc = new Float64Array(latlngs.length);
  let ref = null, asc = 0;
  for (let i = 0; i < latlngs.length; i++) {
    const e = latlngs[i][2];
    if (e != null && isFinite(e)) {
      if (ref == null) ref = e;
      else if (e > ref + 3) { asc += e - ref; ref = e; }
      else if (e < ref - 3) ref = e;
    }
    cumAsc[i] = asc;
  }
  let turns = [];
  try { turns = turnsFromInstructions(coords, hints, latlngs, cumDist); } catch { turns = []; }
  const turnSource = turns.length ? "instructions" : "geometry";
  if (!turns.length) turns = computeTurnsForRoute(latlngs, cumDist);
  return { latlngs, cumDist, cumAsc, total: cumDist[cumDist.length - 1] || 0, turns, turnSource };
}

/* Punkt auf der Route bei Distanz cum → [lat, lon] */
export function pointAt(track, cum) {
  const { latlngs, cumDist } = track;
  let lo = 0, hi = cumDist.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cumDist[m] < cum) lo = m + 1; else hi = m; }
  return latlngs[Math.max(0, lo)];
}
/* Punkt auf der Route bei Distanz cum, zwischen den Stützpunkten interpoliert → [lat, lon] */
export function pointAtExact(track, cum) {
  const { latlngs, cumDist } = track;
  const n = cumDist.length;
  if (!n) return null;
  if (!(cum > 0)) return latlngs[0];
  if (cum >= cumDist[n - 1]) return latlngs[n - 1];
  let lo = 0, hi = n - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cumDist[m] < cum) lo = m + 1; else hi = m; }
  const i = Math.max(1, lo), a = latlngs[i - 1], b = latlngs[i];
  const span = cumDist[i] - cumDist[i - 1], f = span > 0 ? (cum - cumDist[i - 1]) / span : 0;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}
/* Richtung der Route an der Stelle cum (über ein kurzes Stück, gegen Knicke im Millimeterbereich) */
export function bearingAtCum(track, cum) {
  const a = pointAtExact(track, Math.max(0, cum - 5)), b = pointAtExact(track, Math.min(track.total, cum + 20));
  if (!a || !b || (a[0] === b[0] && a[1] === b[1])) return null;
  return B(a[0], a[1], b[0], b[1]);
}
export function ascentLeft(track, cum, index) {
  const a = track.cumAsc;
  if (!a || !a.length) return null;
  return Math.max(0, a[a.length - 1] - a[Math.min(a.length - 1, Math.max(0, index + 1))]);
}

/* ---------- Bewegungsrichtung ---------- */
export class Trail {
  constructor() { this.pts = []; }
  push(pos) {
    this.pts.push({ lat: pos.lat, lon: pos.lon, t: pos.t });
    while (this.pts.length > 2 && pos.t - this.pts[0].t > TRAIL_MAX_AGE_MS) this.pts.shift();
    if (this.pts.length > 40) this.pts.shift();
  }
  bearing(cur) {
    if (!cur) return null;
    for (let i = this.pts.length - 2; i >= 0; i--) {
      const p = this.pts[i];
      const d = H(p.lat, p.lon, cur.lat, cur.lon);
      if (d >= TRAIL_MIN_DIST_M) return d <= 300 ? B(p.lat, p.lon, cur.lat, cur.lon) : null;
    }
    return cur.heading != null && isFinite(cur.heading) ? cur.heading : null;
  }
}

/* ---------- Projektion ---------- */
export function newProj() { return { lastIndex: null, lastCum: null, backM: 0, wrongWay: false }; }

function routeBearingAt(latlngs, idx) {
  const N = latlngs.length;
  if (N < 2) return null;
  if (idx >= N - 1) { const a = latlngs[N - 2], b = latlngs[N - 1]; return B(a[0], a[1], b[0], b[1]); }
  const a = latlngs[idx];
  let j = idx + 1;
  while (j < N && H(a[0], a[1], latlngs[j][0], latlngs[j][1]) < 20) j++;
  if (j >= N) j = N - 1;
  if (j === idx) return null;
  return B(a[0], a[1], latlngs[j][0], latlngs[j][1]);
}

/* → { distance, index, cumDist, wrongWay } (siehe projectOntoRoute im Navigator) */
export function project(track, lat, lon, ps, moveBearing, acc = null) {
  const { latlngs, cumDist } = track;
  const N = latlngs.length;
  if (!N) return null;
  if (N === 1) {
    ps.lastIndex = 0; ps.lastCum = 0;
    return { distance: H(lat, lon, latlngs[0][0], latlngs[0][1]), index: 0, cumDist: 0, wrongWay: false };
  }
  const cosLat = Math.cos(lat * Math.PI / 180);
  const px = lon * cosLat, py = lat;
  const segD = new Float64Array(N - 1), segC = new Float64Array(N - 1);
  let minD = Infinity;
  for (let i = 0; i < N - 1; i++) {
    const a = latlngs[i], b = latlngs[i + 1];
    const ax = a[1] * cosLat, ay = a[0];
    const dx = b[1] * cosLat - ax, dy = b[0] - ay;
    const lenSq = dx * dx + dy * dy;
    let f = lenSq > 0 ? ((px - ax) * dx + (py - ay) * dy) / lenSq : 0;
    f = Math.max(0, Math.min(1, f));
    const d = H(lat, lon, ay + f * dy, (ax + f * dx) / cosLat);
    segD[i] = d;
    segC[i] = cumDist[i] + f * (cumDist[i + 1] - cumDist[i]);
    if (d < minD) minD = d;
  }
  const limit = minD + PROJECTION_TOLERANCE_M;
  const passes = [];
  let cur = null, prevBearing = null;
  for (let i = 0; i < N - 1; i++) {
    if (segD[i] > limit) { cur = null; continue; }
    const a = latlngs[i], b = latlngs[i + 1];
    const sb = B(a[0], a[1], b[0], b[1]);
    let reversed = false;
    if (cur && prevBearing != null) {
      let diff = Math.abs(sb - prevBearing);
      if (diff > 180) diff = 360 - diff;
      reversed = diff > 120;
    }
    if (!cur || reversed) { cur = { seg: i }; passes.push(cur); }
    else if (segD[i] < segD[cur.seg]) cur.seg = i;
    prevBearing = sb;
  }
  let pool = passes;
  if (moveBearing != null && passes.length > 1) {
    const dir = passes.filter(p => {
      const rb = routeBearingAt(latlngs, p.seg);
      if (rb == null) return true;
      let diff = Math.abs(moveBearing - rb);
      if (diff > 180) diff = 360 - diff;
      return diff <= 60;
    });
    if (dir.length) pool = dir;
  }
  let chosen = pool[0];
  if (ps.lastCum != null) {
    let best = Infinity;
    for (const p of pool) {
      const delta = segC[p.seg] - ps.lastCum;
      const score = Math.abs(delta) + (delta < 0 ? 10 : 0);
      if (score < best) { best = score; chosen = p; }
    }
  }
  const seg = chosen.seg, cum = segC[seg], distance = segD[seg];
  // Falsche Richtung: nur aus kleinen, genauen Schritten zurück – UND die eigene
  // Bewegung zeigt gegen die Route. Ein Sprung (z. B. WLAN-Position am Anfang)
  // setzt nur neu auf, statt „zurück“ zu zählen.
  const good = acc == null || acc <= 30;
  if (ps.lastCum != null && distance < OFF_ROUTE_M && good) {
    const delta = cum - ps.lastCum;
    if (delta < -JUMP_M || delta > 500) ps.backM = 0;
    else ps.backM = Math.max(0, ps.backM - delta);
  } else if (distance >= OFF_ROUTE_M) {
    ps.backM = 0;
  }
  let against = false;
  if (moveBearing != null) {
    const rb = routeBearingAt(latlngs, seg);
    if (rb != null) { let diff = Math.abs(moveBearing - rb); if (diff > 180) diff = 360 - diff; against = diff > 120; }
  }
  if (!against && ps.backM > WRONG_WAY_M) ps.backM = WRONG_WAY_M;   // nicht aufstauen
  ps.wrongWay = ps.backM >= WRONG_WAY_M && against;
  if (!good && ps.lastCum != null) {               // ungenau: Stelle nicht weiterschieben
    return { distance, index: seg, cumDist: cum, wrongWay: ps.wrongWay };
  }
  ps.lastIndex = seg;
  ps.lastCum = cum;
  return { distance, index: seg, cumDist: cum, wrongWay: ps.wrongWay };
}

/* ---------- Abbiegepunkte ---------- */
function classifyTurn(deltaDeg) {
  const a = Math.abs(deltaDeg);
  if (a < TURN_MIN_ANGLE_DEG || a >= TURN_MAX_ANGLE_DEG) return null;
  if (a < 60) return "slight";
  if (a < 120) return "normal";
  return "sharp";
}

function isRetrace(latlngs, cumDist, i) {
  const N = latlngs.length;
  for (const off of UTURN_CHECK_M) {
    let b = i, a = i;
    while (b > 0 && cumDist[i] - cumDist[b] < off) b--;
    while (a < N - 1 && cumDist[a] - cumDist[i] < off) a++;
    if (cumDist[i] - cumDist[b] < off * 0.75 || cumDist[a] - cumDist[i] < off * 0.75) return false;
    if (H(latlngs[b][0], latlngs[b][1], latlngs[a][0], latlngs[a][1]) > UTURN_RETRACE_M) return false;
  }
  return true;
}

export function computeTurnsForRoute(latlngs, cumDist) {
  const turns = [];
  if (!latlngs || latlngs.length < 5) return turns;
  const N = latlngs.length;
  const totalDist = cumDist[N - 1] || 0;
  if (totalDist < 30) return turns;
  const windowM = Math.max(6, Math.min(TURN_WINDOW_M, totalDist / 8));
  const at = (from, m) => {
    let i = from;
    if (m > 0) { while (i < N - 1 && cumDist[i] < cumDist[from] + m) i++; }
    else { while (i > 0 && cumDist[i] > cumDist[from] + m) i--; }
    return i;
  };
  const deltas = new Array(N).fill(0);
  for (let i = 1; i < N - 1; i++) {
    const ib = at(i, -windowM), ia = at(i, windowM);
    if (ib === i || ia === i) continue;
    const bB = B(latlngs[ib][0], latlngs[ib][1], latlngs[i][0], latlngs[i][1]);
    const bA = B(latlngs[i][0], latlngs[i][1], latlngs[ia][0], latlngs[ia][1]);
    let d = bA - bB;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    deltas[i] = d;
  }
  const peaks = [];
  for (let i = 1; i < N - 1; i++) {
    const a = Math.abs(deltas[i]);
    if (a < TURN_MIN_ANGLE_DEG) continue;
    let severity;
    if (a >= UTURN_MIN_ANGLE_DEG && isRetrace(latlngs, cumDist, i)) severity = "uturn";
    else if (a >= TURN_MAX_ANGLE_DEG) continue;
    else severity = classifyTurn(deltas[i]);
    const signI = deltas[i] > 0 ? 1 : -1;
    let isMax = true;
    for (let j = Math.max(1, i - TURN_LOCAL_MAX_IDX); j <= Math.min(N - 2, i + TURN_LOCAL_MAX_IDX); j++) {
      if (j === i) continue;
      if (severity !== "uturn" && (deltas[j] > 0 ? 1 : -1) !== signI) continue;
      if (Math.abs(deltas[j]) > a) { isMax = false; break; }
    }
    if (!isMax) continue;
    peaks.push({ index: i, cumDist: cumDist[i], deltaDeg: deltas[i], kind: severity === "uturn" ? "uturn" : "turn",
      direction: deltas[i] > 0 ? "right" : "left", severity });
  }
  const minSpacing = Math.min(TURN_MIN_SPACING_M, totalDist / 10);
  for (const p of peaks) {
    const last = turns[turns.length - 1];
    const close = last && p.cumDist - last.cumDist < minSpacing;
    if (close && (p.severity === "uturn" || last.severity === "uturn")) {
      if (p.severity === "uturn" && last.severity !== "uturn") turns[turns.length - 1] = p;
      continue;
    }
    if (close && p.direction === last.direction) {
      if (Math.abs(p.deltaDeg) > Math.abs(last.deltaDeg)) turns[turns.length - 1] = p;
      continue;
    }
    turns.push(p);
  }
  return turns;
}

function turnsFromInstructions(coords, hints, latlngs, cumDist) {
  if (!hints || !hints.length || !coords || coords.length < 2 || !TT()) return [];
  const aligned = TT().alignToCoords(hints, coords);
  if (!aligned.length) return [];
  const rawCum = [0];
  for (let i = 1; i < coords.length; i++) rawCum.push(rawCum[i - 1] + H(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]));
  const out = [];
  for (const h of aligned) {
    const d = TT().describe(h.turn);
    if (!d) continue;
    const cum = rawCum[h.index];
    let lo = 0, hi = cumDist.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cumDist[m] < cum - 0.05) lo = m + 1; else hi = m; }
    out.push({ index: lo, cumDist: cum, deltaDeg: h.angle != null ? h.angle : 0, kind: d.kind, direction: d.direction,
      severity: d.severity || (d.kind === "uturn" ? "uturn" : null), exit: d.exit || null, turn: h.turn, angle: h.angle });
  }
  return out;
}

/* Nächster Abbiegepunkt: im Anzeigebereich vor einem oder gerade
 * passiert (TURN_HOLD_M). far: der nächste überhaupt (für „in 1,2 km“). */
export function nextTurn(turns, cum, activity) {
  const maxShow = TURN_SHOW_DISTANCE_M[activity] || 200;
  let ahead = null, aheadD = Infinity, passed = null, passedD = -Infinity, far = null, farD = Infinity;
  for (const t of turns) {
    if (t.kind === "straight") continue;
    const d = t.cumDist - cum;
    if (d > 0 && d < farD) { far = t; farD = d; }
    if (d > 0 && d <= maxShow) { if (d < aheadD) { ahead = t; aheadD = d; } }
    else if (d <= 0 && d >= -TURN_HOLD_M) { if (d > passedD) { passed = t; passedD = d; } }
  }
  // gerade vorbei, die nächste folgt gleich: gleich die nächste zeigen
  if (passed && ahead && ahead.cumDist - passed.cumDist <= (TURN_CHAIN_M[activity] || 30)) passed = null;
  const t = passed || ahead;
  return t ? { turn: t, dist: passed ? passedD : aheadD, far: null } : { turn: null, dist: null, far: far ? { turn: far, dist: farD } : null };
}

/* Die Abbiegung direkt nach turn, wenn sie gleich folgt (sonst null) */
export function chainedTurn(turns, turn, activity) {
  let next = null;
  for (const t of turns) {
    if (t.kind === "straight" || t === turn || t.cumDist <= turn.cumDist) continue;
    if (!next || t.cumDist < next.cumDist) next = t;
  }
  return next && next.cumDist - turn.cumDist <= (TURN_CHAIN_M[activity] || 30) ? next : null;
}

/* Gegen GPS-Rauschen: Restdistanz springt nicht um < 8 m nach oben */
export function stableDistance(state, turn, actual) {
  const s = state.shown;
  if (s && s.turn === turn && actual > s.value && actual - s.value < TURN_JITTER_M) return s.value;
  state.shown = { turn, value: actual };
  return actual;
}

export function turnText(turn) {
  if (!turn) return "";
  if (turn.text) return turn.text;              // eigener Text (z. B. Einbiegen auf die Route)
  return TT() ? TT().text(turn) : "";
}

/* ---------- Symbole (wie im Navigator) ---------- */
const ROT = { slight: 45, normal: 90, sharp: 135 };
const arrow = deg => `<svg viewBox="0 0 40 40" style="transform: rotate(${deg}deg)"><path d="M 20 34 L 20 12" stroke="currentColor" stroke-width="5" fill="none" stroke-linecap="round"/><polygon points="10,14 20,4 30,14" fill="currentColor"/></svg>`;
export function uturnIcon(direction) {
  const flip = direction === "left" ? ' style="transform: scaleX(-1)"' : "";
  return `<svg viewBox="0 0 40 40"${flip}><path d="M 12 34 L 12 16 A 8 8 0 0 1 28 16 L 28 26" stroke="currentColor" stroke-width="5" fill="none" stroke-linecap="round"/><polygon points="20,24 28,36 36,24" fill="currentColor"/></svg>`;
}
function keepIcon(direction) {
  const flip = direction === "left" ? ' style="transform: scaleX(-1)"' : "";
  return `<svg viewBox="0 0 40 40"${flip}><path d="M 20 23 L 10 10" stroke="currentColor" stroke-width="4" fill="none" stroke-linecap="round" opacity=".35"/><path d="M 20 36 L 20 23 L 26 14.5" stroke="currentColor" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><polygon points="31.5,7 30.3,17.5 21.7,10.7" fill="currentColor"/></svg>`;
}
function roundaboutIcon(turn) {
  const fallback = { 1: 90, 2: 0, 3: -90 };
  let a = turn.angle != null ? turn.angle : (fallback[turn.exit] != null ? fallback[turn.exit] : -135);
  a = Math.max(-150, Math.min(150, a));
  const cx = 20, cy = 22.5, R = 7.5, rad = a * Math.PI / 180, ux = Math.sin(rad), uy = -Math.cos(rad);
  const at = (k, off) => [cx + ux * k + (off || 0) * -uy, cy + uy * k + (off || 0) * ux];
  const f = p => p[0].toFixed(1) + "," + p[1].toFixed(1);
  const head = [at(18.5), at(11.5, 5.5), at(11.5, -5.5)].map(f).join(" ");
  const n = turn.exit ? `<text x="${cx}" y="${cy}" dy=".36em" text-anchor="middle" font-size="9.5" font-weight="800" fill="currentColor">${turn.exit}</text>` : "";
  return `<svg viewBox="0 0 40 40"><circle cx="${cx}" cy="${cy}" r="${R}" stroke="currentColor" stroke-width="3" fill="none"/><path d="M ${cx} 39 L ${cx} ${cy + R + 1}" stroke="currentColor" stroke-width="5" fill="none" stroke-linecap="round"/><path d="M ${f(at(R))} L ${f(at(12.5))}" stroke="currentColor" stroke-width="4.5" fill="none" stroke-linecap="round"/><polygon points="${head}" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>${n}</svg>`;
}
export function turnIcon(turn) {
  if (!turn) return arrow(0);
  switch (turn.kind) {
    case "uturn": return uturnIcon(turn.direction);
    case "straight": return arrow(0);
    case "keep": return keepIcon(turn.direction);
    case "roundabout": return roundaboutIcon(turn);
  }
  return arrow((ROT[turn.severity] || 90) * (turn.direction === "right" ? 1 : -1));
}
export const straightIcon = () => arrow(0);
export const offRouteIcon = () => `<svg viewBox="0 0 40 40" fill="none"><path d="M 20 5 L 37 34 L 3 34 Z" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><line x1="20" y1="15" x2="20" y2="25" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"/><circle cx="20" cy="30" r="1.8" fill="currentColor"/></svg>`;
export const flagIcon = () => `<svg viewBox="0 0 40 40"><path d="M 11 36 L 11 5" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><path d="M 12 6 L 31 11 L 12 18 Z" fill="currentColor"/></svg>`;
