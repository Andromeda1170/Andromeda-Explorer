/* ============================================================
 * Sperrgebiete (No-go-Bereiche) im Routenplaner der Website
 *
 * Gleiches Datenformat wie in der App (app/src/core/nogo.js):
 *   Kreis  { kind: "circle", c: [lon, lat], r }      (Radius in Metern)
 *   Fläche { kind: "poly", pts: [[lon, lat], …] }
 * Plandateien enthalten die Liste unverändert („nogos“), Links eine
 * kompakte Form („ng“: Kreis = [lon, lat, r], Fläche = [[lon, lat], …]).
 *
 * window.AndromedaNogo = { sanitize, pointsInside, brouterParams,
 *   toLink, fromLink, createEditor }
 * ============================================================ */
(function () {
  "use strict";

  const NOGO_MAX = 30, R_MIN = 20, R_MAX = 20000, POLY_MAX = 100;
  const R_EARTH = 6371008.8;
  const rad = d => d * Math.PI / 180;

  function distM(a, b) {
    const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  const num = (v, lo, hi) => { const n = +v; return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
  function cleanLL(p) {
    if (!Array.isArray(p)) return null;
    const lon = num(p[0], -180, 180), lat = num(p[1], -85, 85);
    return lon == null || lat == null ? null : [+lon.toFixed(6), +lat.toFixed(6)];
  }

  function sanitize(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const n of list) {
      if (out.length >= NOGO_MAX || !n || typeof n !== "object") continue;
      if (n.kind === "circle") {
        const c = cleanLL(n.c), r = num(n.r, R_MIN, R_MAX);
        if (c && r != null) out.push({ kind: "circle", c, r: Math.round(r) });
      } else if (n.kind === "poly" && Array.isArray(n.pts)) {
        const pts = n.pts.slice(0, POLY_MAX).map(cleanLL).filter(Boolean);
        if (pts.length >= 3) out.push({ kind: "poly", pts });
      }
    }
    return out;
  }

  function inPoly(pts, ll) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > ll[1]) !== (yj > ll[1]) && ll[0] < (xj - xi) * (ll[1] - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function contains(n, ll) {
    return n.kind === "circle" ? distM(n.c, ll) <= n.r : n.kind === "poly" ? inPoly(n.pts, ll) : false;
  }

  /* Gebiete, die einen Punkt der Route enthalten, gelten nicht (wie in der App) */
  function effective(list, lonlats) {
    return sanitize(list).filter(n => !lonlats.some(ll => contains(n, ll)));
  }
  function pointsInside(list, lonlats) {
    const out = [];
    lonlats.forEach((ll, i) => { if (sanitize(list).some(n => contains(n, ll))) out.push(i); });
    return out;
  }

  /* BRouter-Parameter: nogos=lon,lat,r|…  polygons=lon,lat,lon,lat,…|… */
  function brouterParams(list, lonlats) {
    const eff = effective(list, lonlats || []);
    const f = v => (+v).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
    const nogos = eff.filter(n => n.kind === "circle").map(n => `${f(n.c[0])},${f(n.c[1])},${n.r}`).join("|");
    const polygons = eff.filter(n => n.kind === "poly").map(n => n.pts.map(p => `${f(p[0])},${f(p[1])}`).join(",")).join("|");
    return { nogos, polygons, ignored: sanitize(list).length - eff.length };
  }

  /* Link: kompakt, 5 Nachkommastellen (≈ 1 m) */
  function toLink(list) {
    const r5 = v => Math.round(v * 1e5) / 1e5;
    return sanitize(list).map(n => n.kind === "circle" ? [r5(n.c[0]), r5(n.c[1]), n.r] : n.pts.map(p => [r5(p[0]), r5(p[1])]));
  }
  function fromLink(ng) {
    if (!Array.isArray(ng)) return [];
    return sanitize(ng.map(x => Array.isArray(x) && typeof x[0] === "number"
      ? { kind: "circle", c: [x[0], x[1]], r: x[2] }
      : { kind: "poly", pts: x }));
  }

  function circleRing(c, r, steps = 64) {
    const ring = [];
    const dLat = r / R_EARTH * 180 / Math.PI;
    const dLon = dLat / Math.max(0.01, Math.cos(rad(c[1])));
    for (let i = 0; i <= steps; i++) {
      const a = 2 * Math.PI * i / steps;
      ring.push([c[0] + dLon * Math.cos(a), c[1] + dLat * Math.sin(a)]);
    }
    return ring;
  }
  /* Punkt im Abstand r östlich der Mitte (Griff für den Radius) */
  function eastOf(c, r) {
    const dLon = r / R_EARTH * 180 / Math.PI / Math.max(0.01, Math.cos(rad(c[1])));
    return [c[0] + dLon, c[1]];
  }

  /* ------------------------------------------------------------
   * Darstellung und Bearbeitung auf der Karte (AndroMap/Leaflet-API)
   * opts: { getList, setList(list), onChange(), isEditing(), canEdit() }
   * ------------------------------------------------------------ */
  function createEditor(map, opts) {
    const layer = L.layerGroup().addTo(map);
    const STYLE = { color: "#c92a2a", weight: 2, fill: true, fillColor: "#e03131", fillOpacity: 0.18, dashArray: "6,4", interactive: false };
    const handle = (cls, size) => L.divIcon({ className: "nogo-handle " + cls, html: "", iconSize: [size, size], iconAnchor: [size / 2, size / 2] });

    function changed(list) {
      opts.setList(sanitize(list));
      render();
      opts.onChange();
    }

    function drag(marker, onMove, onEnd) {
      marker.on("dragstart", () => { map._nogoDragging = true; });
      marker.on("drag", ev => onMove(ev.latlng || marker.getLatLng()));
      marker.on("dragend", () => { setTimeout(() => { map._nogoDragging = false; }, 50); onEnd(); });
    }

    function render() {
      layer.clearLayers();
      const list = opts.getList();
      const edit = opts.isEditing() && opts.canEdit();
      list.forEach((n, idx) => {
        if (n.kind === "circle") {
          const circle = L.circle([n.c[1], n.c[0]], Object.assign({ radius: n.r }, STYLE)).addTo(layer);
          if (!edit) return;
          const mid = L.marker([n.c[1], n.c[0]], { icon: handle("center", 22), draggable: true, autoPan: false }).addTo(layer);
          const e = eastOf(n.c, n.r);
          const edge = L.marker([e[1], e[0]], { icon: handle("edge", 16), draggable: true, autoPan: false }).addTo(layer);
          drag(mid, ll => {
            circle.setLatLng(ll);
            const p = eastOf([ll.lng, ll.lat], n.r); edge.setLatLng([p[1], p[0]]);
          }, () => {
            const ll = mid.getLatLng();
            const list2 = opts.getList().slice(); list2[idx] = { ...n, c: [ll.lng, ll.lat] }; changed(list2);
          });
          drag(edge, ll => {
            const r = Math.max(R_MIN, Math.min(R_MAX, distM(n.c, [ll.lng, ll.lat])));
            circle.setRadius(r);
          }, () => {
            const ll = edge.getLatLng();
            const r = Math.round(Math.max(R_MIN, Math.min(R_MAX, distM(n.c, [ll.lng, ll.lat]))));
            const list2 = opts.getList().slice(); list2[idx] = { ...n, r }; changed(list2);
          });
        } else {
          const ring = () => n.pts.concat([n.pts[0]]).map(p => [p[1], p[0]]);
          const poly = L.polyline(ring(), STYLE).addTo(layer);
          if (!edit) return;
          const pts = n.pts.map(p => p.slice());
          const redraw = () => poly.setLatLngs(pts.concat([pts[0]]).map(p => [p[1], p[0]]));
          // Mitte: verschiebt die ganze Fläche
          const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
          const mid = L.marker([cy, cx], { icon: handle("center", 22), draggable: true, autoPan: false }).addTo(layer);
          drag(mid, ll => {
            const dx = ll.lng - cx, dy = ll.lat - cy;
            pts.forEach((p, i) => { p[0] = n.pts[i][0] + dx; p[1] = n.pts[i][1] + dy; });
            redraw();
          }, () => { const list2 = opts.getList().slice(); list2[idx] = { kind: "poly", pts }; changed(list2); });
          // Eckpunkte: ziehen verschiebt, antippen entfernt (mindestens drei bleiben)
          pts.forEach((p, i) => {
            const v = L.marker([p[1], p[0]], { icon: handle("vertex", 16), draggable: true, autoPan: false }).addTo(layer);
            drag(v, ll => { pts[i] = [ll.lng, ll.lat]; redraw(); },
              () => { const list2 = opts.getList().slice(); list2[idx] = { kind: "poly", pts }; changed(list2); });
            v.on("click", ev => {
              L.DomEvent.stopPropagation(ev);
              if (map._nogoDragging || pts.length <= 3) return;
              pts.splice(i, 1);
              const list2 = opts.getList().slice(); list2[idx] = { kind: "poly", pts }; changed(list2);
            });
          });
          // Kantenmitten: ziehen fügt einen Eckpunkt ein
          if (pts.length < POLY_MAX) pts.forEach((p, i) => {
            const q = pts[(i + 1) % pts.length];
            const m = L.marker([(p[1] + q[1]) / 2, (p[0] + q[0]) / 2], { icon: handle("insert", 12), draggable: true, autoPan: false }).addTo(layer);
            let added = false;
            drag(m, ll => {
              if (!added) { pts.splice(i + 1, 0, [ll.lng, ll.lat]); added = true; }
              else pts[i + 1] = [ll.lng, ll.lat];
              redraw();
            }, () => { const list2 = opts.getList().slice(); list2[idx] = { kind: "poly", pts }; changed(list2); });
          });
        }
      });
    }

    /* Neues Gebiet in der Kartenmitte */
    function add(kind) {
      const list = opts.getList();
      if (list.length >= NOGO_MAX) return false;
      let c = map.getCenter();
      const b = map.getBounds();
      // Größe: etwa ein Achtel der sichtbaren Breite
      const w = distM([b.getWest(), c.lat], [b.getEast(), c.lat]);
      const r = Math.round(Math.max(R_MIN, Math.min(R_MAX, w / 8)));
      // nicht genau auf ein vorhandenes Gebiet legen (Griffe überdecken sich sonst)
      const near = list.filter(n => distM(n.kind === "circle" ? n.c : n.pts[0], [c.lng, c.lat]) < 3 * r).length;
      if (near) {
        const dLon = 2.6 * r * near / R_EARTH * 180 / Math.PI / Math.max(0.01, Math.cos(rad(c.lat)));
        c = { lat: c.lat, lng: c.lng + dLon };
      }
      let n;
      if (kind === "circle") n = { kind: "circle", c: [c.lng, c.lat], r };
      else {
        const dLat = r / R_EARTH * 180 / Math.PI, dLon = dLat / Math.max(0.01, Math.cos(rad(c.lat)));
        n = { kind: "poly", pts: [[c.lng - dLon, c.lat - dLat], [c.lng + dLon, c.lat - dLat], [c.lng + dLon, c.lat + dLat], [c.lng - dLon, c.lat + dLat]] };
      }
      changed(list.concat([n]));
      return true;
    }
    function remove(idx) {
      const list = opts.getList().slice(); list.splice(idx, 1); changed(list);
    }
    function setRadius(idx, r) {
      const list = opts.getList().slice();
      if (!list[idx] || list[idx].kind !== "circle") return;
      list[idx] = { ...list[idx], r: Math.round(Math.max(R_MIN, Math.min(R_MAX, r))) };
      changed(list);
    }
    function bounds() {
      const all = [];
      for (const n of opts.getList()) (n.kind === "circle" ? circleRing(n.c, n.r, 16) : n.pts).forEach(p => all.push([p[1], p[0]]));
      return all;
    }
    return { render, add, remove, setRadius, bounds };
  }

  window.AndromedaNogo = { sanitize, pointsInside, brouterParams, toLink, fromLink, createEditor, NOGO_MAX, R_MIN, R_MAX };
})();
