/* 5°-Kacheln (wie BRouter-Segmente): Name = Südwest-Ecke, z. B. E15_N45. */

export function tileNameFor(lon, lat) {
  const x = Math.floor(lon / 5) * 5;
  const y = Math.floor(lat / 5) * 5;
  return `${x < 0 ? "W" : "E"}${Math.abs(x)}_${y < 0 ? "S" : "N"}${Math.abs(y)}`;
}

export function tileBounds(name) {
  const m = /^([EW])(\d{1,3})_([NS])(\d{1,2})$/.exec(name);
  if (!m) return null;
  const w = parseInt(m[2], 10) * (m[1] === "E" ? 1 : -1);
  const s = parseInt(m[4], 10) * (m[3] === "N" ? 1 : -1);
  return [w, s, w + 5, s + 5];
}

/* Alle 5°-Kacheln, die ein Rechteck berührt */
export function tilesForBbox(w, s, e, n) {
  const out = [];
  for (let x = Math.floor(w / 5) * 5; x < e; x += 5) {
    for (let y = Math.floor(s / 5) * 5; y < n; y += 5) out.push(tileNameFor(x, y));
  }
  return out;
}

/* Kacheln entlang einer Linie aus [lon, lat]-Punkten (alle ~2 km geprüft) */
export function tilesAlongLine(points) {
  const set = new Set();
  for (let i = 0; i < points.length; i++) {
    set.add(tileNameFor(points[i][0], points[i][1]));
    if (i === 0) continue;
    const [lon0, lat0] = points[i - 1], [lon1, lat1] = points[i];
    const steps = Math.ceil(Math.hypot(lon1 - lon0, lat1 - lat0) / 0.02);
    for (let k = 1; k < steps; k++) {
      const t = k / steps;
      set.add(tileNameFor(lon0 + (lon1 - lon0) * t, lat0 + (lat1 - lat0) * t));
    }
  }
  return [...set];
}

/* Slippy-Map-Kachel (z/x/y) → [west, süd, ost, nord] */
export function xyzBounds(z, x, y) {
  const n = 2 ** z;
  const lon = v => (v / n) * 360 - 180;
  const lat = v => (Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / n))) * 180) / Math.PI;
  return [lon(x), lat(y + 1), lon(x + 1), lat(y)];
}

export function boundsIntersect(a, b) {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}
