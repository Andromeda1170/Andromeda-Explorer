/* ============================================================
 * AndromedaMarkerStack — übereinanderliegende Marker stapeln
 * und auffächern
 *
 * Marker, die sich auf der aktuellen Zoomstufe überdecken, werden
 * zu einem Stapel-Marker mit Anzahl zusammengefasst. Ein Klick auf
 * den Stapel fächert die Marker kreisförmig (bei vielen spiralig)
 * um die Stelle auf; dünne Linien zeigen, wo sie eigentlich liegen.
 * Ein Klick auf einen aufgefächerten Marker löst dessen eigenen
 * Klick-Handler aus. Klick in die Karte, auf den Mittelpunkt oder
 * außerhalb der Karte klappt den Fächer zu; beim Zoomen bleibt er
 * offen und wandert mit.
 *
 * Verwendung:
 *   const stack = AndromedaMarkerStack.create(map, {
 *     target: map | layerGroup,          // wohin die Marker kommen
 *     makeStackIcon: entries => L.divIcon(…),
 *     isMapLocked: () => false,          // optional (gesperrte Karte)
 *   });
 *   stack.setEntries([{ marker, latlng }, …]);   // ersetzt alle
 *   stack.clear();
 *
 * Genutzt von index.html (Touren) und dem Navigator (Umgebungssuche).
 * ============================================================ */
(function (global) {
  "use strict";

  const DEFAULTS = {
    stackPx: 24,          // Abstand (px), ab dem sich 34-px-Bubbles überdecken
    circleMax: 9,         // bis zu so vielen im Kreis, sonst Spirale
    zoomFirstOver: 12,    // größere Stapel: zuerst hineinzoomen, falls möglich
    spacing: 40,          // Abstand der aufgefächerten Bubbles (px)
    legColor: "#555",
    isMapLocked: null,
    makeStackIcon: null,
    target: null,
  };

  function create(map, options) {
    const o = Object.assign({}, DEFAULTS, options || {});
    const target = o.target || map;
    let entries = [];
    let stackMarkers = [];
    let spider = null;

    function show(marker, visible) {
      const on = target.hasLayer(marker);
      if (visible && !on) target.addLayer(marker);
      else if (!visible && on) target.removeLayer(marker);
    }

    function removeStacks() {
      for (const m of stackMarkers) {
        try { target.removeLayer(m); } catch (e) {}
      }
      stackMarkers = [];
    }

    /* Marker je nach Zoomstufe einzeln oder als Stapel zeigen. */
    function layout() {
      removeStacks();
      const inSpider = new Set(spider ? spider.entries : []);
      const groups = [];
      for (const e of entries) {
        if (inSpider.has(e)) continue;
        const p = map.latLngToContainerPoint(e.latlng);
        const g = groups.find(g => g.p.distanceTo(p) < o.stackPx);
        if (g) g.entries.push(e);
        else groups.push({ p, entries: [e] });
      }
      for (const g of groups) {
        if (g.entries.length === 1) {
          show(g.entries[0].marker, true);
          continue;
        }
        for (const e of g.entries) show(e.marker, false);
        let lat = 0, lng = 0;
        for (const e of g.entries) { lat += e.latlng.lat; lng += e.latlng.lng; }
        const center = L.latLng(lat / g.entries.length, lng / g.entries.length);
        const stack = L.marker(center, {
          icon: o.makeStackIcon(g.entries), keyboard: false, zIndexOffset: 750,
        });
        stack.on("click", () => openStack(g.entries, center));
        target.addLayer(stack);
        stackMarkers.push(stack);
      }
    }

    function openStack(group, center) {
      // Viele Marker, die sich nur wegen der Zoomstufe überdecken:
      // erst hineinzoomen, dann zerfällt der Stapel von selbst.
      if (group.length > o.zoomFirstOver && map.getZoom() < map.getMaxZoom() - 1) {
        const b = L.latLngBounds(group.map(e => e.latlng));
        if (b.getSouthWest().distanceTo(b.getNorthEast()) > 50) {
          map.fitBounds(b.pad(0.3), { animate: true, maxZoom: map.getMaxZoom() });
          return;
        }
      }
      spiderfy(group, center);
    }

    function spiderfy(group, center) {
      collapse({ relayout: false });
      const hubIcon = L.divIcon({
        html: '<div class="mstack-hub"></div>', className: "mstack-hub-icon",
        iconSize: [12, 12], iconAnchor: [6, 6],
      });
      spider = {
        entries: group, center, legs: [],
        hub: L.marker(center, { icon: hubIcon, keyboard: false, zIndexOffset: 0 }),
      };
      spider.hub.on("click", () => collapse());
      target.addLayer(spider.hub);
      for (const e of group) {
        const leg = L.polyline([center, center], {
          color: o.legColor, weight: 1.5, opacity: 0.7, interactive: false,
        });
        target.addLayer(leg);
        spider.legs.push(leg);
        e.zBase = e.marker.options.zIndexOffset || 0;
        e.marker.setZIndexOffset(e.zBase + 1000);
        show(e.marker, true);
      }
      position();
      layout();
    }

    /* Offsets in Bildschirm-Pixeln: Kreis oder archimedische Spirale. */
    function offsets(n) {
      const out = [];
      if (n <= o.circleMax) {
        const r = Math.max(44, (o.spacing * n) / (2 * Math.PI));
        for (let i = 0; i < n; i++) {
          const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
          out.push([r * Math.cos(a), r * Math.sin(a)]);
        }
        return out;
      }
      const r0 = 38, b = o.spacing / (2 * Math.PI);
      let theta = 0, r = r0;
      for (let i = 0; i < n; i++) {
        out.push([r * Math.cos(theta - Math.PI / 2), r * Math.sin(theta - Math.PI / 2)]);
        theta += o.spacing / r;
        r = r0 + b * theta;
      }
      return out;
    }

    function position() {
      if (!spider) return;
      const c = map.latLngToContainerPoint(spider.center);
      const offs = offsets(spider.entries.length);
      spider.entries.forEach((e, i) => {
        const ll = map.containerPointToLatLng(L.point(c.x + offs[i][0], c.y + offs[i][1]));
        e.marker.setLatLng(ll);
        spider.legs[i].setLatLngs([spider.center, ll]);
      });
    }

    function collapse(opts) {
      const sp = spider;
      if (!sp) return;
      spider = null;
      for (const l of sp.legs) {
        try { target.removeLayer(l); } catch (e) {}
      }
      try { target.removeLayer(sp.hub); } catch (e) {}
      for (const e of sp.entries) {
        e.marker.setLatLng(e.latlng);
        e.marker.setZIndexOffset(e.zBase || 0);
      }
      if (!opts || opts.relayout !== false) layout();
    }

    function clear() {
      collapse({ relayout: false });
      removeStacks();
      for (const e of entries) {
        try { target.removeLayer(e.marker); } catch (err) {}
      }
      entries = [];
    }

    function setEntries(list) {
      clear();
      entries = (list || []).map(e => Object.assign({}, e, { latlng: L.latLng(e.latlng) }));
      layout();
    }

    // Karten-Ereignisse: Stapel neu bilden, Fächer mitführen bzw. schließen
    map.on("zoom", position);
    map.on("zoomend", layout);
    map.on("click", () => collapse());
    // Eine gesperrte Karte bekommt keine Klicks: dann schließt jeder
    // Klick außerhalb der Marker und Popups den Fächer.
    document.addEventListener("click", ev => {
      if (!spider) return;
      const t = ev.target;
      if (!t || !t.closest) return;
      if (t.closest(".leaflet-marker-pane, .leaflet-popup-pane, .leaflet-control-container")) return;
      const locked = typeof o.isMapLocked === "function" && o.isMapLocked();
      if (t.closest(".leaflet-container") && !locked) return;   // erledigt map.on("click")
      collapse();
    });

    return {
      setEntries,
      clear,
      relayout: layout,
      collapse: () => collapse(),
      get entries() { return entries; },
      get isOpen() { return !!spider; },
    };
  }

  global.AndromedaMarkerStack = { create };
})(window);
