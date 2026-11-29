/* ============================================================
 * Navigator — Umgebungssuche (POIs)
 * Teil von navigation.html. Alle Navigator-Dateien teilen sich
 * den globalen Gültigkeitsbereich und werden in fester
 * Reihenfolge geladen (siehe navigation.html).
 * ============================================================ */
"use strict";

/* ============================================================
 * Umgebungssuche (POIs)
 *
 * Fragt Overpass (über den geo-gateway) nach Dingen im Umkreis der
 * Kartenmitte. Die Kategorien stehen in constants.js (POI_CATEGORIES):
 * je Kategorie mehrere Tag-Kombinationen, gesucht in Punkten, Wegen
 * und Relationen. Angezeigt werden die nächsten POI_MAX_RESULTS
 * Treffer als runde Emoji-Marker; übereinanderliegende werden wie auf
 * der Startseite gestapelt und auf Klick aufgefächert
 * (scripts/markerstack.js).
 *
 * POIs sind flüchtig: sie werden nicht gespeichert. Klick auf einen
 * POI öffnet das Detail-Menü mit Navigation und „Markierung setzen“.
 * ============================================================ */
function buildPoiGrid() {
  const grid = $("poiGrid");
  if (!grid) return;
  grid.innerHTML = "";
  for (const group of POI_GROUPS) {
    const cats = POI_CATEGORIES.filter(c => c.group === group.id);
    if (!cats.length) continue;
    const head = document.createElement("div");
    head.className = "poi-group-head";
    head.textContent = group.label;
    grid.appendChild(head);
    const box = document.createElement("div");
    box.className = "poi-group-grid";
    for (const cat of cats) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "poi-cat-btn";
      btn.dataset.poiId = cat.id;
      btn.innerHTML = `
        <span class="poi-cat-emoji" style="background:${group.color}">${cat.emoji}</span>
        <span class="poi-cat-label">${escapeHtml(cat.label)}</span>
      `;
      btn.addEventListener("click", () => runPoiSearch(cat));
      box.appendChild(btn);
    }
    grid.appendChild(box);
  }
}

/* Suchmitte und Radius: Kartenmitte, Radius = halbe Diagonale des
 * sichtbaren Ausschnitts (begrenzt). Ohne Karte: eigene Position. */
function poiSearchArea(cat) {
  const maxR = Math.min(POI_MAX_RADIUS_M, (cat && cat.maxRadius) || POI_MAX_RADIUS_M);
  if (app.map) {
    const c = app.map.getCenter();
    let r = POI_MIN_RADIUS_M;
    try {
      const size = app.map.getSize();
      const corner = app.map.containerPointToLatLng(L.point(0, 0));
      const mid = app.map.containerPointToLatLng(L.point(size.x / 2, size.y / 2));
      r = mid.distanceTo(corner);
    } catch (e) {}
    return {
      lat: c.lat, lon: c.lng,
      radius: Math.round(Math.max(POI_MIN_RADIUS_M, Math.min(maxR, r))),
    };
  }
  if (app.userLastPos) {
    return { lat: app.userLastPos.lat, lon: app.userLastPos.lon, radius: maxR };
  }
  return null;
}

function fmtRadiusKm(m) {
  const km = m / 1000;
  return km >= 10 ? String(Math.round(km)) : String(Math.round(km * 10) / 10).replace(".", ",");
}

function openPoiModal() {
  buildPoiGrid();
  updatePoiClearBtn();
  const status = $("poiStatus");
  if (status) status.style.display = "none";
  const sub = $("poiModalSub");
  const area = poiSearchArea(null);
  if (sub && area) {
    sub.textContent = `Umkreis: bis ${fmtRadiusKm(area.radius)} km um die Kartenmitte`;
  }
  $("poiModal").classList.add("show");
}

function closePoiModal() {
  $("poiModal").classList.remove("show");
}

function updatePoiClearBtn() {
  const btn = $("poiClearBtn");
  if (!btn) return;
  btn.style.display = (app._poiMarkers.length > 0) ? "" : "none";
}

function setPoiButtonsLoading(on) {
  document.querySelectorAll(".poi-cat-btn").forEach(b => b.classList.toggle("loading", on));
}

async function runPoiSearch(cat) {
  if (!navigator.onLine) {
    showPoiStatus("Für die Umgebungssuche wird eine Internetverbindung benötigt.", true);
    return;
  }
  const area = poiSearchArea(cat);
  if (!area) {
    showPoiStatus("Keine Position verfügbar.", true);
    return;
  }
  const km = fmtRadiusKm(area.radius);

  setPoiButtonsLoading(true);
  showPoiStatus(`Suche ${cat.label} im Umkreis von ${km} km …`, false);

  let result;
  try {
    result = await overpassQueryPoi(cat, area, attempt => {
      showPoiStatus(`Suche ${cat.label} im Umkreis von ${km} km … (Versuch ${attempt} von 3)`, false);
    });
  } catch (e) {
    setPoiButtonsLoading(false);
    showPoiStatus("Suche fehlgeschlagen: " + e.message, true);
    console.error("POI-Suche:", e);
    return;
  }
  setPoiButtonsLoading(false);

  const { elements, truncated } = result;
  if (!elements.length) {
    showPoiStatus(`Kein Ergebnis für „${cat.label}“ im Umkreis von ${km} km.`, false);
    return;
  }

  // Nur die nächsten anzeigen
  for (const el of elements) el.dist = haversineM(area.lat, area.lon, el.lat, el.lon);
  elements.sort((a, b) => a.dist - b.dist);
  const shown = elements.slice(0, POI_MAX_RESULTS);
  const cut = truncated || elements.length > shown.length;

  renderPoiMarkers(shown, cat);
  updatePoiClearBtn();

  if (app.map) {
    try {
      const bounds = L.latLngBounds(shown.map(e => [e.lat, e.lon]));
      bounds.extend([area.lat, area.lon]);
      app.map.fitBounds(bounds.pad(0.08), { animate: true, maxZoom: 16 });
    } catch (e) {}
  }

  // Fenster und Menü schließen, damit man die Karte sieht
  closePoiModal();
  closePanel();
  toast(cut
    ? `${cat.label}: die ${shown.length} nächsten Treffer angezeigt`
    : `${cat.label}: ${shown.length} gefunden`, "success");
}

function showPoiStatus(msg, isError) {
  const el = $("poiStatus");
  if (!el) return;
  el.style.display = "block";
  el.style.background = isError ? "#fce8e6" : "var(--primary-soft)";
  el.style.color = isError ? "var(--danger)" : "var(--primary-dark)";
  el.textContent = msg;
}

/* Overpass-Filter aus einer Tag-Vorgabe: ["k"="v"], ["k"~"^(a|b)$"], ["k"] */
function poiOverpassFilter(k, want, negate) {
  const key = JSON.stringify(k);
  if (want === true) return negate ? `[!${key}]` : `[${key}]`;
  if (Array.isArray(want)) {
    const re = "^(" + want.map(v => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")$";
    return `[${key}${negate ? "!~" : "~"}${JSON.stringify(re)}]`;
  }
  return `[${key}${negate ? "!=" : "="}${JSON.stringify(want)}]`;
}

function buildPoiQuery(cat, area) {
  const around = `(around:${area.radius},${area.lat.toFixed(5)},${area.lon.toFixed(5)})`;
  const excl = Object.entries(cat.exclude || {})
    .map(([k, v]) => poiOverpassFilter(k, v, true)).join("");
  const parts = cat.match.map(combo =>
    "nwr" + around +
    Object.entries(combo).map(([k, v]) => poiOverpassFilter(k, v, false)).join("") +
    excl + ";"
  );
  return `[out:json][timeout:25];(${parts.join("")});out center tags ${POI_OVERPASS_LIMIT};`;
}

/* Fragt Overpass ab. Bis zu drei Versuche bei Überlastung.
 * onAttempt(n) wird vor dem 2. und 3. Versuch aufgerufen, damit die
 * Anzeige wieder „Suche …“ zeigt statt der Wartemeldung. */
async function overpassQueryPoi(cat, area, onAttempt) {
  const query = buildPoiQuery(cat, area);

  async function tryFetchOnce() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 50000);
    try {
      const res = await fetch(OVERPASS_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(query),
        signal: controller.signal,
      });
      if (res.status === 429) {
        // Kurzes Retry-After = zu schnell hintereinander, langes = Tageslimit
        const ra = parseInt(res.headers.get("Retry-After") || "", 10);
        const err = new Error(ra > 60 ? "Overpass-Tageslimit erreicht." : "Zu viele Anfragen.");
        err.retryable = !(ra > 60);
        err.waitMs = ra > 0 && ra <= 60 ? ra * 1000 : null;
        throw err;
      }
      if (res.status >= 500) {
        const err = new Error("Overpass HTTP " + res.status);
        err.retryable = true;
        throw err;
      }
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      // Bei Zeitüberschreitung liefert Overpass HTTP 200 mit unvollständigen
      // Daten und einer Bemerkung — das ist kein gültiges Ergebnis.
      if (data && typeof data.remark === "string" && /runtime error|timed out|out of memory/i.test(data.remark)) {
        const err = new Error("Overpass ist gerade überlastet.");
        err.retryable = true;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  const waits = [0, 2000, 5000];
  let lastErr = null;
  let data = null;
  for (let i = 0; i < waits.length; i++) {
    if (i > 0) {
      const wait = (lastErr && lastErr.waitMs) || waits[i];
      showPoiStatus(`Overpass ist gerade ausgelastet — neuer Versuch in ${Math.round(wait / 1000)} s …`, false);
      await new Promise(res => setTimeout(res, wait));
      if (onAttempt) onAttempt(i + 1);
    }
    try {
      data = await tryFetchOnce();
      break;
    } catch (e) {
      lastErr = e;
      const retryable = e.retryable || e.name === "AbortError" || e.name === "TypeError";
      if (!retryable) throw e;
    }
  }
  if (!data) {
    if (lastErr && (lastErr.retryable || lastErr.name === "AbortError")) {
      throw new Error("Overpass ist gerade überlastet. Bitte in ein paar Minuten erneut versuchen.");
    }
    throw lastErr || new Error("Overpass nicht erreichbar.");
  }

  const raw = (data && data.elements) || [];
  const seen = new Set();
  const out = [];
  for (const el of raw) {
    if (!el.tags || !poiTagsMatch(cat, el.tags)) continue;
    const elLat = el.lat != null ? el.lat : (el.center && el.center.lat);
    const elLon = el.lon != null ? el.lon : (el.center && el.center.lon);
    if (elLat == null || elLon == null) continue;
    const id = el.type + "/" + el.id;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, lat: elLat, lon: elLon, tags: el.tags });
  }
  return { elements: dedupePoi(out), truncated: raw.length >= POI_OVERPASS_LIMIT };
}

/* Dasselbe Ding ist oft doppelt eingetragen (Punkt + Gebäudefläche,
 * Haltestelle je Richtung). Gleicher Name innerhalb von 60 m → einer. */
function dedupePoi(list) {
  const out = [];
  for (const p of list) {
    const name = osmName(p.tags);
    const dup = name && out.find(q =>
      osmName(q.tags) === name && haversineM(p.lat, p.lon, q.lat, q.lon) < 60
    );
    if (dup) {
      // Punkt mit mehr Angaben behalten
      if (Object.keys(p.tags).length > Object.keys(dup.tags).length) Object.assign(dup, p);
      continue;
    }
    out.push(p);
  }
  return out;
}

function makePoiIcon(cat, count) {
  const g = poiGroup(cat);
  const badge = count ? `<span class="mstack-count">${count}</span>` : "";
  const title = count ? `${count} × ${cat.label}` : "";
  return L.divIcon({
    html: `<div class="map-bubble${count ? " stack" : ""}" style="background:${g.color}"${title ? ` title="${escapeHtml(title)}"` : ""}>${cat.emoji}${badge}</div>`,
    className: "map-bubble-icon",
    iconSize: [34, 34],
    iconAnchor: [17, 17],
  });
}

function renderPoiMarkers(elements, cat) {
  clearPoi();
  app._poiActiveCategory = cat.id;
  if (!app.poiStack) {
    app.poiStack = AndromedaMarkerStack.create(app.map, {
      target: app.poiLayer,
      makeStackIcon: entries => makePoiIcon(entries[0].cat, entries.length),
    });
  }
  const entries = [];
  for (const poi of elements) {
    const m = L.marker([poi.lat, poi.lon], {
      icon: makePoiIcon(cat, 0), interactive: true, zIndexOffset: 700, keyboard: false,
    });
    m.on("click", () => showPoiDetail(poi, cat));
    m.bindTooltip(
      escapeHtml(osmName(poi.tags) || cat.label),
      { direction: "top", offset: [0, -18] }
    );
    app._poiMarkers.push(m);
    entries.push({ marker: m, latlng: [poi.lat, poi.lon], cat });
  }
  app.poiStack.setEntries(entries);
}

function showPoiDetail(poi, cat) {
  if (!poi || !poi.tags || !Object.keys(poi.tags).length) return;
  app.activeMarkerId = null;
  app.placeDetailLat = poi.lat;
  app.placeDetailLon = poi.lon;
  setPlaceDetailTitle(getObjectTitle(poi.tags), getObjectSubtitle(poi.tags, poi.lat, poi.lon));
  setPlaceDetailBody(renderTagsHtml(poi.tags));

  const entry = {
    id: "poi_" + poi.id,
    lat: poi.lat,
    lon: poi.lon,
    tags: poi.tags,
    color: "#3a7ca5",
    marker: null,
  };

  setPlaceDetailFooter([
    { label: "Auf Karte zentrieren", primary: true, onClick: () => centerPlaceDetail() },
    { label: "Zu diesem Ort navigieren", primary: true, onClick: () => startCustomNavigationFromMarker(entry) },
    { label: "Von diesem Ort navigieren", primary: true, onClick: () => setCustomStartFromMarker(entry) },
    { label: "Markierung hier setzen", primary: true, onClick: () => pinPoiAsMarker(poi) },
  ]);
  $("placeDetail").classList.add("show");
}

/* Übernimmt einen POI als normale Markierung (mit Emoji im Pin).
 * Der POI selbst bleibt auf dem POI-Layer sichtbar; die Markierung
 * wird in app.markers gespeichert und überlebt weitere POI-Suchen. */
function pinPoiAsMarker(poi) {
  if (!poi || poi.lat == null || poi.lon == null) return;
  const exists = app.markers.some(m =>
    haversineM(m.lat, m.lon, poi.lat, poi.lon) < 2
  );
  if (exists) {
    toast("Hier ist bereits eine Markierung.", "warn");
    return;
  }
  const emoji = findPoiEmojiForTags(poi.tags);
  addMarker({ lat: poi.lat, lon: poi.lon, tags: poi.tags, emoji });
  closePlaceDetail();
  toast("Markierung gesetzt.", "success");
}

function clearPoi() {
  if (app.poiStack) app.poiStack.clear();
  if (app.poiLayer) {
    try { app.poiLayer.clearLayers(); } catch (e) {}
  }
  app._poiMarkers = [];
  app._poiActiveCategory = null;
  updatePoiClearBtn();
}

function bindPoiModal() {
  const openBtn = $("poiSearchBtn");
  if (openBtn) openBtn.addEventListener("click", openPoiModal);
  const closeBtn = $("poiModalClose");
  if (closeBtn) closeBtn.addEventListener("click", closePoiModal);
  const clearBtn = $("poiClearBtn");
  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      clearPoi();
      showPoiStatus("Gefundene Orte von der Karte entfernt.", false);
    });
  }
  const backdrop = $("poiModal");
  if (backdrop) {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closePoiModal();
    });
  }
}
