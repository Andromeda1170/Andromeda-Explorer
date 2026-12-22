/* Kennzahlen einer Aufnahme (siehe recstore.js für das Punktformat) */

export function H(lat1, lon1, lat2, lon2) {
  const R = 6371000, toR = Math.PI / 180;
  const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/* Höhe eines Punkts: aus den Höhendaten, sonst GPS */
export const eleOf = p => (p[5] != null && isFinite(p[5]) ? p[5] : p[3] != null && isFinite(p[3]) ? p[3] : null);

const MOVING_KMH = 1.0;      // langsamer gilt als Stehen
const MAX_GAP_S = 60;        // längere Lücken zählen nicht als Bewegung

export function computeRecStats(segs) {
  let distance = 0, duration = 0, moving = 0, ascent = 0, descent = 0, maxSpeed = 0;
  let minEle = Infinity, maxEle = -Infinity, start = null, end = null, points = 0;
  const AD = window.AndromedaUtils && window.AndromedaUtils.ascentDescent;
  for (const seg of segs) {
    if (!seg.length) continue;
    points += seg.length;
    if (start == null || seg[0][0] < start) start = seg[0][0];
    if (end == null || seg[seg.length - 1][0] > end) end = seg[seg.length - 1][0];
    duration += (seg[seg.length - 1][0] - seg[0][0]) / 1000;
    let j = 0;
    for (let i = 1; i < seg.length; i++) {
      const a = seg[i - 1], b = seg[i];
      const d = H(a[2], a[1], b[2], b[1]);
      const dt = (b[0] - a[0]) / 1000;
      distance += d;
      if (dt > 0 && dt <= MAX_GAP_S && d / dt * 3.6 >= MOVING_KMH) moving += dt;
      // Höchsttempo über mindestens 10 s gemittelt (GPS-Sprünge glätten)
      while (j < i && (b[0] - seg[j][0]) / 1000 > 30) j++;
      let k = j;
      while (k < i && (b[0] - seg[k + 1][0]) / 1000 >= 10) k++;
      const span = (b[0] - seg[k][0]) / 1000;
      if (span >= 10 && span <= 30) {
        let dd = 0;
        for (let m = k + 1; m <= i; m++) dd += H(seg[m - 1][2], seg[m - 1][1], seg[m][2], seg[m][1]);
        const v = dd / span * 3.6;
        if (v > maxSpeed && v < 250) maxSpeed = v;
      }
    }
    const elevs = seg.map(eleOf);
    for (const e of elevs) if (e != null) { minEle = Math.min(minEle, e); maxEle = Math.max(maxEle, e); }
    if (AD) { const r = AD(elevs); ascent += r.ascent || 0; descent += r.descent || 0; }
  }
  return {
    distance: Math.round(distance), duration: Math.round(duration), moving: Math.round(moving),
    elapsed: start != null ? Math.round((end - start) / 1000) : 0,
    ascent: Math.round(ascent), descent: Math.round(descent),
    minEle: isFinite(minEle) ? Math.round(minEle) : null, maxEle: isFinite(maxEle) ? Math.round(maxEle) : null,
    maxSpeed: Math.round(maxSpeed * 10) / 10,
    avgSpeed: moving > 0 ? Math.round(distance / moving * 3.6 * 10) / 10 : 0,
    start, end, points,
  };
}

/* alle Punkte als [lon, lat, ele] (für Karte, Höhenprofil, Planen) */
export function recCoords(segs) {
  const out = [];
  for (const seg of segs) for (const p of seg) out.push(eleOf(p) != null ? [p[1], p[2], eleOf(p)] : [p[1], p[2]]);
  return out;
}

export function recBbox(segs) {
  let w = 180, s = 90, e = -180, n = -90;
  for (const seg of segs) for (const p of seg) { w = Math.min(w, p[1]); e = Math.max(e, p[1]); s = Math.min(s, p[2]); n = Math.max(n, p[2]); }
  return w <= e ? [w, s, e, n] : null;
}

/* GPX 1.1 mit Zeiten, Höhe, Abschnitten je Pause */
export function recGpx(entry, segs) {
  const esc = s => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
  let x = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Andromeda-Explorer" xmlns="http://www.topografix.com/GPX/1/1">\n`;
  x += `  <metadata><name>${esc(entry.name)}</name>${entry.note ? `<desc>${esc(entry.note)}</desc>` : ""}${entry.start ? `<time>${iso(entry.start)}</time>` : ""}</metadata>\n`;
  x += `  <trk>\n    <name>${esc(entry.name)}</name>\n${entry.note ? `    <desc>${esc(entry.note)}</desc>\n` : ""}    <type>${esc(entry.activity || "")}</type>\n`;
  for (const seg of segs) {
    if (!seg.length) continue;
    x += `    <trkseg>\n`;
    for (const p of seg) {
      const e = eleOf(p);
      x += `      <trkpt lat="${p[2].toFixed(6)}" lon="${p[1].toFixed(6)}">${e != null ? `<ele>${Math.round(e * 10) / 10}</ele>` : ""}<time>${iso(p[0])}</time></trkpt>\n`;
    }
    x += `    </trkseg>\n`;
  }
  x += `  </trk>\n</gpx>\n`;
  return x;
}

/* Wo die Extremwerte liegen (für „antippen → zur Stelle“), aus den Punkten
 * berechnet wie in computeRecStats → { maxSpeed, maxEle, minEle } je [lon, lat] */
export function recExtremes(segs) {
  let vMax = 0, atV = null, eMax = -Infinity, atMax = null, eMin = Infinity, atMin = null;
  for (const seg of segs) {
    if (!seg.length) continue;
    let j = 0;
    for (let i = 0; i < seg.length; i++) {
      const e = eleOf(seg[i]);
      if (e != null) {
        if (e > eMax) { eMax = e; atMax = [seg[i][1], seg[i][2]]; }
        if (e < eMin) { eMin = e; atMin = [seg[i][1], seg[i][2]]; }
      }
      if (i === 0) continue;
      const b = seg[i];
      while (j < i && (b[0] - seg[j][0]) / 1000 > 30) j++;
      let k = j;
      while (k < i && (b[0] - seg[k + 1][0]) / 1000 >= 10) k++;
      const span = (b[0] - seg[k][0]) / 1000;
      if (span >= 10 && span <= 30) {
        let dd = 0;
        for (let m = k + 1; m <= i; m++) dd += H(seg[m - 1][2], seg[m - 1][1], seg[m][2], seg[m][1]);
        const v = dd / span * 3.6;
        if (v > vMax && v < 250) { vMax = v; const c = seg[Math.round((k + i) / 2)]; atV = [c[1], c[2]]; }
      }
    }
  }
  return { maxSpeed: atV, maxEle: atMax, minEle: atMin };
}

/* Tempo an jedem Punkt (±15 s geglättet, wie die Einfärbung der Karte) über der
 * Strecke → { d: [m], v: [km/h], ll: [[lon, lat]] }. Pausen zwischen den
 * Abschnitten bekommen Tempo 0. */
export function speedSeries(segs) {
  const d = [], v = [], ll = [];
  let dist = 0;
  for (const seg of segs) {
    if (seg.length < 2) continue;
    if (d.length) { d.push(dist); v.push(0); ll.push([seg[0][1], seg[0][2]]); }
    let j = 0, k = 0;
    for (let i = 0; i < seg.length; i++) {
      if (i > 0) dist += H(seg[i - 1][2], seg[i - 1][1], seg[i][2], seg[i][1]);
      const t = seg[i][0];
      while (j < i && t - seg[j][0] > 15000) j++;
      while (k < seg.length - 1 && seg[k + 1][0] - t <= 15000) k++;
      let dd = 0;
      for (let q = j; q < k; q++) dd += H(seg[q][2], seg[q][1], seg[q + 1][2], seg[q + 1][1]);
      const dt = (seg[k][0] - seg[j][0]) / 1000;
      const sp = dt > 0 ? dd / dt * 3.6 : 0;
      d.push(dist); v.push(sp < 250 ? sp : 0); ll.push([seg[i][1], seg[i][2]]);
    }
  }
  return { d, v, ll };
}
