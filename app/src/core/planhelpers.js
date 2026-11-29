/* ============================================================
 * Planungs-Hilfen — übernommen aus dem Routenplaner der Website
 * (www/routing.html), damit App und Website gleich rechnen:
 *   parseMessagesSegments     BRouter-„messages“ → Abschnitte mit Wegmerkmalen
 *   extractWaypointsFromGpx   Wegpunkte aus einem GPX-Track
 *   refineIndicesAgainstRoute zusätzliche Punkte, wo die Route vom Track abweicht
 * Bei Änderungen bitte beide Stellen anpassen.
 * ============================================================ */
const haversineM = (...a) => window.AndromedaUtils.haversineM(...a);

export const GPX_MAX_DEVIATION_M = 150;
export const GPX_MAX_WAYPOINTS = 25;
export const GPX_REFINE_TOLERANCE_M = 30;
export const GPX_REFINE_MIN_RUN_M = 40;
export const GPX_REFINE_PASSES = 3;              // App: 3 Durchgänge (Website 2)
export const GPX_MAX_WAYPOINTS_TOTAL = 200;       // App: 200 Punkte (Website 60)

export function parseMessagesSegments(messages, coords) {
  if (!Array.isArray(messages) || messages.length < 2) return [];
  if (!Array.isArray(coords) || coords.length < 2) return [];

  // 1. Kumulative Distanz für die gesamte Geometrie berechnen
  const cumDist = [0];
  for (let i = 1; i < coords.length; i++) {
    cumDist.push(cumDist[i - 1] + haversineM(coords[i-1][1], coords[i-1][0], coords[i][1], coords[i][0]));
  }

  // 2. Ende eines Wegstücks suchen – nur VORWÄRTS und nur in der Gegend,
  //    in der es laut BRouter-Länge liegen kann. Die Punkte der Messages sind
  //    meist Knoten der Geometrie (exakter Treffer). An Zwischenzielen
  //    liegt der Message-Punkt aber am Ende des Weges, die Geometrie kehrt
  //    schon am Zwischenziel um: dann der nächste Punkt im erlaubten Bereich.
  //    So springt nichts auf einen späteren Durchgang derselben Stelle
  //    (Rundtour, hin und zurück, Stichweg zu einem Zwischenziel).
  const EXACT = 4e-6 * 4e-6;
  function findForward(lon, lat, fromIdx, rowLen) {
    const n = coords.length;
    const limit = cumDist[fromIdx] + rowLen * 1.25 + 250;
    const c0 = coords[fromIdx];
    if (rowLen < 1 && (c0[0] - lon) ** 2 + (c0[1] - lat) ** 2 < EXACT) return fromIdx;
    let best = -1, bestD = Infinity;
    for (let i = fromIdx + 1; i < n; i++) {
      if (cumDist[i] > limit && best >= 0) break;
      const c = coords[i];
      const d = (c[0] - lon) ** 2 + (c[1] - lat) ** 2;
      if (d < EXACT) return i;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best < 0 ? fromIdx : best;
  }

  const result = [];
  let skippedEmpty = 0;
  let lastIdx = 0;
  let sumRow3 = 0;

  // 3. Erstes verfügbares WayTags suchen (für den Start der Route)
  let lastKnownWayTags = "";
  for (let i = 1; i < messages.length; i++) {
    const row = messages[i];
    if (Array.isArray(row) && row.length >= 10 && typeof row[9] === "string" && row[9].length) {
      lastKnownWayTags = row[9];
      break;
    }
  }

  // 4. Durch alle Messages iterieren. Die Tags in messages[i] gelten für das
  //    Stück vom vorigen Messages-Punkt bis zu diesem.
  const rows = messages.filter((row, i) => i > 0 && Array.isArray(row) && row.length >= 10
    && isFinite(parseFloat(row[0])) && isFinite(parseFloat(row[1])));
  rows.forEach((row, k) => {
    const lon = parseFloat(row[0]) / 1000000;
    const lat = parseFloat(row[1]) / 1000000;
    const length_m = parseFloat(row[3]) || 0;
    sumRow3 += length_m;

    let wayTags = (typeof row[9] === "string" && row[9].length) ? row[9] : "";
    if (wayTags) lastKnownWayTags = wayTags;
    else wayTags = lastKnownWayTags;

    // das letzte Stück reicht immer bis zum Ende der Route
    const endIdx = k === rows.length - 1 ? coords.length - 1 : findForward(lon, lat, lastIdx, length_m);
    const startIdx = lastIdx;
    lastIdx = endIdx;
    if (!wayTags) { skippedEmpty++; return; }
    if (endIdx <= startIdx) return;
    result.push({
      coords: coords.slice(startIdx, endIdx + 1),
      length_m: cumDist[endIdx] - cumDist[startIdx],
      properties: { wayTags },
    });
  });

  return result;
}

function _distPointToSegment(lat, lon, a, b) {
  const midLat = (a[1] + b[1] + lat) / 3;
  const cosLat = Math.cos(midLat * Math.PI / 180);
  const ax = a[0] * cosLat, ay = a[1];
  const bx = b[0] * cosLat, by = b[1];
  const px = lon * cosLat, py = lat;
  const dx = bx - ax, dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 0) {
    t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
  }
  const projX = ax + t * dx, projY = ay + t * dy;
  const ddx = (px - projX) / cosLat, ddy = py - projY;
  return Math.sqrt(ddx * ddx + ddy * ddy) * 111320;
}

export function extractWaypointsFromGpx(coords) {
  const N = coords.length;
  if (N < 2) return N ? [0] : [];
  if (N === 2) return [0, 1];

  const segments = [{ start: 0, end: N - 1, maxD: 0, maxIdx: -1 }];

  function updateSegment(seg) {
    const a = coords[seg.start];
    const b = coords[seg.end];
    let maxD = 0, maxIdx = -1;
    for (let i = seg.start + 1; i < seg.end; i++) {
      const d = _distPointToSegment(coords[i][1], coords[i][0], a, b);
      if (d > maxD) { maxD = d; maxIdx = i; }
    }
    seg.maxD = maxD;
    seg.maxIdx = maxIdx;
  }

  updateSegment(segments[0]);
  let waypointCount = 2;

  while (waypointCount < GPX_MAX_WAYPOINTS) {
    let worst = null;
    for (const seg of segments) {
      if (seg.maxIdx >= 0 && seg.maxD > GPX_MAX_DEVIATION_M) {
        if (!worst || seg.maxD > worst.maxD) worst = seg;
      }
    }
    if (!worst) break;

    const midIdx = worst.maxIdx;
    const s1 = { start: worst.start, end: midIdx, maxD: 0, maxIdx: -1 };
    const s2 = { start: midIdx, end: worst.end, maxD: 0, maxIdx: -1 };
    updateSegment(s1);
    updateSegment(s2);
    const idx = segments.indexOf(worst);
    segments.splice(idx, 1, s1, s2);
    waypointCount++;
  }

  const idxSet = new Set([0, N - 1]);
  for (const seg of segments) {
    idxSet.add(seg.start);
    idxSet.add(seg.end);
  }
  return Array.from(idxSet).sort((a, b) => a - b);
}

export function trackDeviationFromRoute(track, route) {
  const CELL = 0.001;   // ~110 m
  const cosLat = Math.cos(((track[0] && track[0][1]) || 47) * Math.PI / 180);
  const key = (x, y) => x + ":" + y;
  const grid = new Map();
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i], b = route[i + 1];
    const x0 = Math.floor(Math.min(a[0], b[0]) * cosLat / CELL), x1 = Math.floor(Math.max(a[0], b[0]) * cosLat / CELL);
    const y0 = Math.floor(Math.min(a[1], b[1]) / CELL), y1 = Math.floor(Math.max(a[1], b[1]) / CELL);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) continue;   // gerade Linie über weite Strecke
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = key(x, y);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(i);
    }
  }
  return track.map(p => {
    const cx = Math.floor(p[0] * cosLat / CELL), cy = Math.floor(p[1] / CELL);
    let best = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const i of grid.get(key(cx + dx, cy + dy)) || []) {
        const d = _distPointToSegment(p[1], p[0], route[i], route[i + 1]);
        if (d < best) best = d;
      }
    }
    return best;
  });
}

export function refineIndicesAgainstRoute(track, wpIdx, route) {
  const dev = trackDeviationFromRoute(track, route);
  const add = [];
  for (let k = 0; k < wpIdx.length - 1; k++) {
    let maxD = -1, maxI = -1, offLen = 0;
    for (let i = wpIdx[k] + 1; i < wpIdx[k + 1]; i++) {
      const d = isFinite(dev[i]) ? dev[i] : 1e9;
      if (d > GPX_REFINE_TOLERANCE_M) {
        offLen += haversineM(track[i - 1][1], track[i - 1][0], track[i][1], track[i][0]);
        if (d > maxD) { maxD = d; maxI = i; }
      }
    }
    // sehr kurze, knappe Abweichungen (GPS-Zittern) zählen nicht
    if (maxI >= 0 && (offLen >= GPX_REFINE_MIN_RUN_M || maxD > 3 * GPX_REFINE_TOLERANCE_M)) add.push(maxI);
  }
  // Die größten Abweichungen zuerst, bis zur Obergrenze
  const room = Math.max(0, GPX_MAX_WAYPOINTS_TOTAL - wpIdx.length);
  return add.sort((a, b) => dev[b] - dev[a]).slice(0, room);
}
