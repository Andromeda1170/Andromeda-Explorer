/* Antippen auf der Karte: zeigt einen POI (Hütte, Gipfel, Trinkwasser …),
 * Routen (Name, Nummer, Markierung) und Wegeigenschaften (SAC-Skala,
 * Sichtbarkeit, Belag) an dieser Stelle. */
import { openSheet, closeSheet, escapeHtml, toast } from "../core/ui.js";
import { hitsDiscLine } from "./discmap.js";
import { ROUTE_LAYERS, TRAIL_LAYERS, POI_LAYERS, COLORS, setRouteFocus, setRouteFocusLines, isBikeOnly } from "../core/offlinemap.js";
import { routeLines, readPoiAt } from "../core/routechain.js";
import { poiInfo, POI_CATS, emojiForPlace, labelForPlace, badgesHtml } from "../core/poicats.js";
import { formatHours } from "../core/openinghours.js";
import { KIND_INFO, houseNumbers, addressItem } from "../core/search.js";
import { osmcDataUrl } from "../core/osmc.js";
import { saveSheet, editSheet, placeForSheet } from "./places.js";
import { getPlace } from "../core/placestore.js";
import { planAlongRoute } from "./routeplan.js";

const NET = { 4: "international", 3: "national", 2: "regional", 1: "lokal" };
const TYPE = { hike: "Wanderroute", bike: "Radroute", mtb: "Mountainbike-Route" };
const routeColor = (t, n) => (t === "mtb" ? COLORS.mtb : (COLORS[t] || COLORS.hike)[n] || COLORS[t][1]);
const SAC = {
  1: "T1: Wandern", 2: "T2: Bergwandern", 3: "T3: anspruchsvolles Bergwandern",
  4: "T4: Alpinwandern", 5: "T5: anspruchsvolles Alpinwandern", 6: "T6: schwieriges Alpinwandern",
};
const VIS = { 1: "sehr gut", 2: "gut", 3: "mittel", 4: "schlecht", 5: "sehr schlecht", 6: "kein Pfad erkennbar" };
const HW = {
  path: "Pfad", footway: "Fußweg", track: "Forst- oder Feldweg", steps: "Stufen", bridleway: "Reitweg",
  cycleway: "Radweg", via_ferrata: "Klettersteig", residential: "Wohnstraße", service: "Zufahrt",
  unclassified: "Nebenstraße", tertiary: "Landstraße", secondary: "Landstraße", pedestrian: "Fußgängerzone",
  living_street: "Wohnstraße",
};
const SURF = {
  asphalt: "Asphalt", paved: "befestigt", concrete: "Beton", paving_stones: "Pflaster", sett: "Pflaster",
  unpaved: "unbefestigt", gravel: "Schotter", fine_gravel: "Feinschotter", compacted: "verdichteter Schotter",
  dirt: "Erde", earth: "Erde", ground: "Naturboden", grass: "Gras", rock: "Fels", sand: "Sand",
  pebblestone: "Kies", wood: "Holz", mud: "Schlamm", stone: "Stein", scree: "Geröll",
};

export function initMapInfo(ctx) {
  const { map } = ctx;
  document.getElementById("routeChip").addEventListener("click", e => {
    if (e.target.closest(".x") || !focusRoute) clearWholeRoute(ctx);
    else showRouteSheet(ctx, focusRoute);
  });
  map.on("click", e => {
    if (ctx.picking) return;
    if (ctx.activeTab() !== "map" && ctx.activeTab() !== "nav") return;
    // gespeicherte Orte zuerst
    if (map.getLayer("saved-places") && map.getLayoutProperty("saved-places", "visibility") !== "none") {
      const pp = map.queryRenderedFeatures([[e.point.x - 14, e.point.y - 14], [e.point.x + 14, e.point.y + 14]], { layers: ["saved-places"] });
      const sp = pp.length && getPlace(pp[0].properties.id);
      if (sp) { showPlace(ctx, placeForSheet(sp)); return; }
    }
    const p = e.point, r = 12;
    // Hinweis bei Annäherung (Glocke, nur während der Navigation): ansehen und entfernen
    if (ctx.activeTab() === "nav" && ctx.nav && ctx.nav.hitsAlert && ctx.nav.hitsAlert(p)) return;
    // Touren aus „Entdecken auf der Karte“: erledigt screens/discmap.js
    if (hitsDiscLine(p)) return;
    // Suchtreffer (auch Wege aus der Suche): erledigt screens/search.js
    if (map.getLayer("search-results") && map.queryRenderedFeatures([[p.x - 14, p.y - 14], [p.x + 14, p.y + 14]], { layers: ["search-results"] })
      .some(f => f.properties && String(f.properties.icon || "").startsWith("sr:"))) return;
    // hervorgehobene Wege zählen auch, wenn ihre Ebene ausgeblendet ist (z. B. Radwege aus der Suche)
    const layers = [...POI_LAYERS, ...ROUTE_LAYERS, ...TRAIL_LAYERS, "route-focus"].filter(id =>
      map.getLayer(id) && map.getLayoutProperty(id, "visibility") !== "none");
    const feats = layers.length ? map.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers }) : [];
    // Symbole zuerst, dann Ortsnamen der Grundkarte, dann Wege und Routen
    if (!feats.some(f => f.properties && f.properties.cat)) {
      const pl = placeLabelAt(ctx, p);
      if (pl) { showPlace(ctx, pl); return; }
    }
    if (feats.length) show(ctx, feats, e.lngLat);
  });
}

/* Was liegt an dieser Stelle (fürs Planen)? Suchtreffer, gespeicherter Ort,
 * Symbol (POI) oder Ortsname der Grundkarte → { name, kind, lon, lat, ele, ctx } */
export function placeAt(ctx, point) {
  const { map } = ctx;
  const box = r => [[point.x - r, point.y - r], [point.x + r, point.y + r]];
  const vis = id => map.getLayer(id) && map.getLayoutProperty(id, "visibility") !== "none";
  const coords = f => (f.geometry && f.geometry.type === "Point" ? f.geometry.coordinates : null);
  if (vis("search-results")) {
    const f = map.queryRenderedFeatures(box(14), { layers: ["search-results"] })[0];
    const c = f && coords(f);
    if (c) return { name: f.properties.name || "", kind: f.properties.kind || "point", lon: c[0], lat: c[1] };
  }
  if (vis("saved-places")) {
    const f = map.queryRenderedFeatures(box(14), { layers: ["saved-places"] })[0];
    const sp = f && getPlace(f.properties.id);
    if (sp) { const pl = placeForSheet(sp); delete pl.savedId; return pl; }
  }
  const poiLayers = POI_LAYERS.filter(vis);
  if (poiLayers.length) {
    const f = map.queryRenderedFeatures(box(12), { layers: poiLayers }).find(x => x.properties && x.properties.cat);
    const c = f && coords(f);
    if (c) return { name: f.properties.name || "", kind: f.properties.cat, lon: c[0], lat: c[1], ele: f.properties.ele ?? null, tile: true, ...poiExtras(f.properties) };
  }
  return placeLabelAt(ctx, point);
}

/* Ortsname der Grundkarte (Protomaps „places“) an dieser Stelle */
export function placeLabelAt(ctx, point) {
  const { map } = ctx;
  const box = r => [[point.x - r, point.y - r], [point.x + r, point.y + r]];
  const vis = id => map.getLayer(id) && map.getLayoutProperty(id, "visibility") !== "none";
  const coords = f => (f.geometry && f.geometry.type === "Point" ? f.geometry.coordinates : null);
  const style = map.getStyle && map.getStyle();
  const placeLayers = style && style.layers ? style.layers.filter(l => l["source-layer"] === "places" && l.type === "symbol").map(l => l.id).filter(vis) : [];
  if (placeLayers.length) {
    const f = map.queryRenderedFeatures(box(16), { layers: placeLayers }).find(x => x.properties && x.properties.name);
    const c = f && coords(f);
    if (c) {
      const pr = f.properties;
      const kd = pr.kind_detail || pr.kind;
      const name = pr.name || "";
      return { name, kind: KIND_INFO[kd] ? kd : (pr.kind === "locality" ? "village" : "point"), lon: c[0], lat: c[1] };
    }
  }
  return null;
}

function parseInfo(s) {
  try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}

/* Name des Wegs aus der Grundkarte (Protomaps „roads“) – die Wege-Ebene kennt keine Namen */
function wayNameAt(ctx, lngLat) {
  const map = ctx.map;
  const style = map.getStyle && map.getStyle();
  if (!style) return "";
  const layers = style.layers.filter(l => l["source-layer"] === "roads" && l.type === "line"
    && map.getLayoutProperty(l.id, "visibility") !== "none").map(l => l.id);
  if (!layers.length) return "";
  const p = map.project(lngLat), r = 12;
  const feats = map.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers });
  // Pfade und Wege vor Straßen
  const rank = f => (/path|track|footway|steps/.test(`${f.properties.kind_detail || ""} ${f.properties.kind || ""}`) ? 0 : 1);
  const named = feats.filter(f => f.properties && (f.properties["name:de"] || f.properties.name)).sort((a, b) => rank(a) - rank(b));
  return named.length ? named[0].properties["name:de"] || named[0].properties.name : "";
}

function show(ctx, feats, lngLat) {
  // POI: der nächstgelegene (zuerst gezeichnete) gewinnt
  const poiF = feats.find(f => f.properties && f.properties.cat);
  if (poiF) {
    const p = poiF.properties;
    const g = poiF.geometry && poiF.geometry.type === "Point" ? poiF.geometry.coordinates : [lngLat.lng, lngLat.lat];
    showPlace(ctx, { name: p.name || "", kind: p.cat, lon: g[0], lat: g[1], ele: p.ele || null, tile: true, ...poiExtras(p) });
    return;
  }

  // Routen sammeln (ohne Doppelte)
  const routes = [], seen = new Set();
  for (const f of feats) {
    const p = f.properties || {};
    if (!p.t) continue;
    const info = parseInfo(p.info);
    const list = info.length ? info : [{ n: p.net, r: p.ref, o: p.osmc }];
    for (const r of list) {
      const key = `${p.t}|${r.r || ""}|${r.nm || ""}|${r.n}`;
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push({ t: p.t, ...r });
    }
  }
  routes.sort((a, b) => (b.n || 0) - (a.n || 0));
  const trail = feats.find(f => f.properties && f.properties.acc)?.properties
    || feats.find(f => f.properties && f.properties.sac)?.properties
    || feats.find(f => f.properties && f.properties.fer)?.properties;

  if (routes.length && !trail) { showRoutesSheet(ctx, routes, [lngLat.lng, lngLat.lat]); return; }
  let html = routes.length ? routeListHtml(ctx, routes) : "";
  const wayName = trail ? wayNameAt(ctx, lngLat) : "";
  if (trail) {
    const rows = [];
    if (wayName) rows.push(["Name", wayName]);
    if (isBikeOnly(trail)) rows.push(["Zutritt", "Nur mit dem Rad, zu Fuß nicht erlaubt"]);
    else if (trail.acc) rows.push(["Zutritt", "Gesperrt, nicht begehen"]);
    if (trail.ow) rows.push(["Richtung", "Einbahn, nur in Pfeilrichtung"]);
    if (trail.fer) rows.push(["Weg", "Klettersteig"]);
    else if (trail.hw) rows.push(["Weg", HW[trail.hw] || trail.hw]);
    if (trail.sac) rows.push(["Schwierigkeit", SAC[trail.sac]]);
    if (trail.vis) rows.push(["Sichtbarkeit", VIS[trail.vis]]);
    if (trail.surf) rows.push(["Belag", SURF[trail.surf] || trail.surf.replace(/_/g, " ")]);
    if (trail.mtbs) rows.push(["MTB-Skala", `S${trail.mtbs - 1}`]);
    html += `<table class="kv">${rows.map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`).join("")}</table>`;
  }
  if (!html) return;
  const sheet = openSheet({
    title: routes.length ? (routes.length === 1 ? "Route" : `${routes.length} Routen`) : "Weg",
    html,
    actions: [{ label: "Schließen", onClick: closeSheet }],
  });
  bindRouteButtons(ctx, sheet, routes, [lngLat.lng, lngLat.lat]);
}

const canPlan = ctx => !(ctx.nav && ctx.nav.isActive());

function routeListHtml(ctx, routes) {
  return `<ul class="route-list">${routes.map((r, i) => {
    const icon = r.o
      ? `<img class="osmc" alt="" src="${osmcDataUrl(r.o, 40)}">`
      : `<span class="ref-badge" style="background:${routeColor(r.t, r.n)}">${escapeHtml(r.r || "")}</span>`;
    const title = r.nm || (r.r ? `${TYPE[r.t]} ${r.r}` : TYPE[r.t]);
    const sub = [TYPE[r.t], NET[r.n] || "", r.o && r.r ? `Nr. ${r.r}` : ""].filter(Boolean).join(" · ");
    const ok = r.id && Array.isArray(r.bb);
    const btns = ok ? `<div class="route-btns">
        <button type="button" class="chip-btn whole" data-route="${i}">Auf der Karte anzeigen</button>
        ${canPlan(ctx) ? `<button type="button" class="chip-btn plan-along" data-along="${i}">Route planen</button>` : ""}
      </div>` : "";
    return `<li>${icon}<span class="grow"><b>${escapeHtml(title)}</b><small>${escapeHtml(sub)}</small>${btns}</span></li>`;
  }).join("")}</ul>`;
}

function bindRouteButtons(ctx, sheet, routes, ll) {
  sheet.querySelectorAll("[data-route]").forEach(b => b.addEventListener("click", () => {
    closeSheet();
    showWholeRoute(ctx, routes[+b.dataset.route]);
  }));
  sheet.querySelectorAll("[data-along]").forEach(b => b.addEventListener("click", () => {
    planAlongRoute(ctx, routes[+b.dataset.along], ll);
  }));
}

/* Blatt wie beim Antippen eines Weges auf der Karte: Routen mit „Auf der
 * Karte anzeigen“ / „Route planen“, unten nur „Schließen“ */
export function showRoutesSheet(ctx, routes, ll) {
  routes = routes.slice().sort((a, b) => (b.n || 0) - (a.n || 0));
  const sheet = openSheet({
    title: routes.length === 1 ? "Route" : `${routes.length} Routen`,
    html: routeListHtml(ctx, routes),
    actions: [{ label: "Schließen", onClick: closeSheet }],
  });
  bindRouteButtons(ctx, sheet, routes, ll);
}

/* Blatt für eine einzelne Route (Schild oben antippen, Suchtreffer) */
export function showRouteSheet(ctx, r) {
  const sheet = openSheet({
    title: "Route",
    html: routeListHtml(ctx, [r]),
    actions: [{ label: "Schließen", onClick: closeSheet }],
  });
  const [w, s, e, n] = r.bb || [0, 0, 0, 0];
  bindRouteButtons(ctx, sheet, [r], [(w + e) / 2, (s + n) / 2]);
}

/* Ganze Route: auf ihre Ausdehnung zoomen und überall hervorheben,
 * bis man das Schild oben antippt (oder eine andere Route wählt). */
let focusRoute = null;
function fitRouteBox(ctx, r) {
  const [w, s, e, n] = r.bb;
  ctx.map.fitBounds([[w, s], [e, n]], { padding: { top: 90, bottom: 60, left: 40, right: 40 }, maxZoom: 15, duration: 600 });
}
export function showWholeRoute(ctx, r) {
  const { map } = ctx;
  focusRoute = r;
  setRouteFocus(map, r.id, routeColor(r.t, r.n), "top");
  setRouteFocusLines(map, null);
  routeLines(r).then(lines => { if (focusRoute === r) setRouteFocusLines(map, lines, routeColor(r.t, r.n)); }).catch(() => {});
  fitRouteBox(ctx, r);
  const chip = document.getElementById("routeChip");
  const name = r.nm || (r.r ? `${TYPE[r.t]} ${r.r}` : TYPE[r.t]);
  chip.innerHTML = `<span class="sw" style="background:${routeColor(r.t, r.n)}"></span>${escapeHtml(name)} <span class="x">✕</span>`;
  chip.hidden = false;
}

export function clearWholeRoute(ctx) {
  focusRoute = null;
  setRouteFocus(ctx.map, null, null, "top");   // Treffer der Suche bleiben hervorgehoben
  setRouteFocusLines(ctx.map, null);
  const chip = document.getElementById("routeChip");
  if (chip) chip.hidden = true;
}

/* Infoblatt für einen Ort (POI, Suchtreffer): Symbol, Name, Art, Höhe, Ort */
export function placeInfo(kind, pl) {
  if (POI_CATS[kind]) {
    // mit Ort: Gotteshäuser nach Religion (Symbol und Bezeichnung)
    const i = poiInfo(kind);
    return pl ? { ...i, emoji: emojiForPlace(kind, pl, i.emoji), label: labelForPlace(kind, pl, i.label) } : i;
  }
  if (kind === "saved") return { emoji: "⭐", label: "Gespeicherter Ort", color: "#e8590c" };
  if (kind === "point") return { emoji: "📍", label: "Ort auf der Karte", color: "#455a64" };
  const k = KIND_INFO[kind];
  if (k) return { ...k, color: "#455a64" };
  return { emoji: "📍", label: kind === "online" ? "Suchergebnis" : "Ort", color: "#455a64" };
}

/* Knöpfe unter einem Ort. Außerhalb der Navigation: Route von hier /
 * Speichern / Route hierher; in der Navigation: Speichern / Abstecher.
 * pl.savedId: schon gespeichert → „Bearbeiten“ statt „Speichern“. */
export function goActions(ctx, lonlat, name, pl = {}) {
  const save = pl.savedId
    ? { label: "✎ Bearbeiten", onClick: () => editSheet(pl.savedId) }
    : { label: "⭐ Speichern", onClick: () => saveSheet({ ...pl, name: pl.name || name, lon: lonlat[0], lat: lonlat[1] }) };
  if (ctx.nav && ctx.nav.isActive()) {
    const on = ctx.nav.hasAlert && ctx.nav.hasAlert(lonlat);
    const alert = { label: on ? "🔕 Hinweis entfernen" : "🔔 Bei Annäherung melden", onClick: () => {
      closeSheet();
      const now = ctx.nav.toggleAlert(lonlat, pl.name || name, placeInfo(pl.kind).label);
      toast(now ? "Hinweis bei Annäherung gesetzt" : "Hinweis entfernt");
    } };
    return [save, alert, { label: "Dorthin navigieren (Abstecher)", primary: true, onClick: () => { closeSheet(); ctx.nav.detourTo(lonlat, name); } }];
  }
  // in den Planer wechseln, dort „Zur Route hinzufügen“ für diesen Punkt
  const going = ctx.plan.hasRoute();
  return [
    save,
    { label: going ? "Routenplanung fortsetzen" : "Routenplanung starten", primary: true,
      onClick: () => { closeSheet(); ctx.plan.planPointFromMap(lonlat, pl && (pl.name || name) ? { ...pl, name: pl.name || name } : null); } },
  ];
}

/* ---------- Zusatzangaben aus der Karte (Öffnungszeiten, Telefon, Website, Gebühr) ---------- */
function poiExtras(p) {
  const x = {};
  if (p.oh) x.oh = String(p.oh);
  if (p.ph) x.ph = String(p.ph);
  if (p.web && /^https?:\/\//i.test(p.web)) x.web = String(p.web);
  if (p.fee === 0 || p.fee === 1) x.fee = p.fee;
  if (p.ms) x.ms = String(p.ms);
  if (p.sp) x.sp = String(p.sp);
  if (p.rel) x.rel = String(p.rel);
  return x;
}
// Parkplätze und Toiletten zeigen Gebühr (und Parkdauer) immer, notfalls als unbekannt
const FEE_KINDS = { parking: true, toilets: true };
const hasExtras = pl => !!(pl.oh || pl.ph || pl.web || pl.fee != null || (pl.ms && pl.ms !== "?") || pl.sp || FEE_KINDS[pl.kind]);
// sp allein (aus der Suchdatei) reicht nicht: Öffnungszeiten usw. stehen nur in der Kachel
const needsLookup = pl => !pl.tile && POI_CATS[pl.kind] && !(pl.oh || pl.ph || pl.web || (pl.ms && pl.ms !== "?") || (pl.fee != null && !pl.ms));

/* Suchtreffer, gespeicherte Orte: Angaben aus der Kachel an dieser Stelle holen
 * (gleiche Art, gleicher Name, höchstens 40 m entfernt) */
function lookupExtras(ctx, pl) {
  const map = ctx.map;
  if (!POI_CATS[pl.kind] || !map.querySourceFeatures || !map.getSource || !map.getSource("trails")) return null;
  let feats = [];
  try { feats = map.querySourceFeatures("trails", { sourceLayer: "pois", filter: ["==", ["get", "cat"], pl.kind] }); } catch { return null; }
  const cos = Math.cos(pl.lat * Math.PI / 180);
  let best = null, bd = 40;
  for (const f of feats) {
    const g = f.geometry && f.geometry.type === "Point" ? f.geometry.coordinates : null;
    if (!g || (pl.name && f.properties.name && f.properties.name !== pl.name)) continue;
    const d = Math.hypot((g[0] - pl.lon) * cos, g[1] - pl.lat) * 111320;
    if (d < bd) { bd = d; best = f; }
  }
  return best ? poiExtras(best.properties) : null;
}

/* Fachrichtungen (healthcare:speciality), sonst der OSM-Wert lesbar */
const SPEC = {
  general: ["Allgemeinmedizin", "General practice"], ophthalmology: ["Augenheilkunde", "Ophthalmology"],
  paediatrics: ["Kinderheilkunde", "Paediatrics"], gynaecology: ["Frauenheilkunde", "Gynaecology"],
  orthopaedics: ["Orthopädie", "Orthopaedics"], dermatology: ["Hautheilkunde", "Dermatology"],
  otolaryngology: ["Hals-Nasen-Ohren", "Ear, nose and throat"], internal: ["Innere Medizin", "Internal medicine"],
  cardiology: ["Kardiologie", "Cardiology"], neurology: ["Neurologie", "Neurology"], psychiatry: ["Psychiatrie", "Psychiatry"],
  urology: ["Urologie", "Urology"], radiology: ["Radiologie", "Radiology"], surgery: ["Chirurgie", "Surgery"],
  trauma: ["Unfallchirurgie", "Trauma surgery"], pulmonology: ["Lungenheilkunde", "Pulmonology"],
  gastroenterology: ["Gastroenterologie", "Gastroenterology"], endocrinology: ["Endokrinologie", "Endocrinology"],
  rheumatology: ["Rheumatologie", "Rheumatology"], nephrology: ["Nephrologie", "Nephrology"], oncology: ["Onkologie", "Oncology"],
  allergology: ["Allergologie", "Allergology"], anaesthetics: ["Anästhesie", "Anaesthetics"], dentistry: ["Zahnmedizin", "Dentistry"],
  orthodontics: ["Kieferorthopädie", "Orthodontics"], physiotherapy: ["Physiotherapie", "Physiotherapy"],
  psychotherapist: ["Psychotherapie", "Psychotherapy"], psychotherapy: ["Psychotherapie", "Psychotherapy"],
  emergency: ["Notfallmedizin", "Emergency medicine"], occupational: ["Arbeitsmedizin", "Occupational medicine"],
  geriatrics: ["Altersmedizin", "Geriatrics"], vascular_surgery: ["Gefäßchirurgie", "Vascular surgery"],
  plastic_surgery: ["Plastische Chirurgie", "Plastic surgery"], neurosurgery: ["Neurochirurgie", "Neurosurgery"],
  paediatric_surgery: ["Kinderchirurgie", "Paediatric surgery"], sports: ["Sportmedizin", "Sports medicine"],
  nuclear: ["Nuklearmedizin", "Nuclear medicine"], haematology: ["Hämatologie", "Haematology"],
  infectious_diseases: ["Infektiologie", "Infectious diseases"], pathology: ["Pathologie", "Pathology"],
  biology: ["Labormedizin", "Laboratory medicine"], dialysis: ["Dialyse", "Dialysis"], acupuncture: ["Akupunktur", "Acupuncture"],
  homeopathy: ["Homöopathie", "Homeopathy"], osteopathy: ["Osteopathie", "Osteopathy"], podiatry: ["Fußpflege", "Podiatry"],
  family_medicine: ["Allgemeinmedizin", "General practice"], diagnostic_radiology: ["Radiologie", "Radiology"],
  maxillofacial_surgery: ["Kieferchirurgie", "Maxillofacial surgery"], dental_oral_maxillo_facial_surgery: ["Kieferchirurgie", "Maxillofacial surgery"],
  ear_nose_throat: ["Hals-Nasen-Ohren", "Ear, nose and throat"], obstetrics: ["Geburtshilfe", "Obstetrics"],
  child_psychiatry: ["Kinderpsychiatrie", "Child psychiatry"], neonatology: ["Neonatologie", "Neonatology"],
};
export function specText(sp, en) {
  const seen = new Set();
  return sp.split(";").map(x => x.trim().toLowerCase()).filter(Boolean).map(x => {
    const v = SPEC[x];
    const t = v ? v[en ? 1 : 0] : x.replace(/_/g, " ");
    return t.charAt(0).toUpperCase() + t.slice(1);
  }).filter(t => !seen.has(t) && seen.add(t)).join(", ");
}

/* Höchstparkdauer: „30“, „2 hours“, „90 min“, „1:30“, „1 day“ */
function stayText(ms, en) {
  if (ms === "no") return en ? "unlimited" : "unbegrenzt";
  const v = ms.trim().toLowerCase().replace(",", ".");
  let min = null, m;
  if ((m = /^(\d+(?:\.\d+)?)\s*(minutes?|mins?|m)?$/.exec(v))) min = +m[1];
  else if ((m = /^(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|std\.?|stunden?)$/.exec(v))) min = +m[1] * 60;
  else if ((m = /^(\d+(?:\.\d+)?)\s*(days?|d|tage?)$/.exec(v))) min = +m[1] * 1440;
  else if ((m = /^(\d{1,2}):(\d{2})$/.exec(v))) min = +m[1] * 60 + +m[2];
  if (min == null) return (en ? "max. " : "höchstens ") + ms;
  const num = x => (Math.round(x * 10) / 10).toString().replace(".", en ? "." : ",");
  let d;
  if (min % 1440 === 0 && min >= 1440) d = `${num(min / 1440)} ${en ? (min === 1440 ? "day" : "days") : (min === 1440 ? "Tag" : "Tage")}`;
  else if (min >= 60 && (min % 30 === 0)) d = `${num(min / 60)} ${en ? (min === 60 ? "hour" : "hours") : (min === 60 ? "Stunde" : "Stunden")}`;
  else d = `${num(min)} ${en ? (min === 1 ? "minute" : "minutes") : (min === 1 ? "Minute" : "Minuten")}`;
  return (en ? "max. " : "höchstens ") + d;
}

function extrasHtml(pl) {
  if (!hasExtras(pl)) return "";
  const en = !!(window.AndromedaI18n && window.AndromedaI18n.lang() === "en");
  // Bezeichnung oben, Inhalt darunter: alles gleich eingerückt
  const item = (label, val, raw = false) => `<div class="px-item"><span class="px-l">${label}</span><div class="px-v"${raw ? "" : " data-no-i18n"}>${val}</div></div>`;
  let h = "";
  if (pl.sp) h += item("Fachrichtung", escapeHtml(specText(pl.sp, en)));
  if (pl.oh) {
    const groups = formatHours(pl.oh, en);
    h += item("Öffnungszeiten", `<div class="oh">${groups.map(g =>
      (g.head ? `<div class="oh-head">${escapeHtml(g.head)}</div>` : "")
      + g.rows.map(([l, r]) => l ? `<span>${escapeHtml(l)}</span><span>${escapeHtml(r)}</span>` : `<span class="oh-all">${escapeHtml(r)}</span>`).join("")).join("")}</div>`);
  }
  if (pl.ph) {
    const nums = pl.ph.split(";").map(x => x.trim()).filter(Boolean).slice(0, 3);
    h += item("Telefon", nums.map(n => `<a href="tel:${escapeHtml(n.replace(/[^0-9+]/g, ""))}">${escapeHtml(n)}</a>`).join("<br>"));
  }
  if (pl.web) {
    let host = pl.web;
    try { host = new URL(pl.web).hostname.replace(/^www\./, ""); } catch {}
    h += item("Website", `<a href="#" class="px-web">${escapeHtml(host)}</a>`);
  }
  if (FEE_KINDS[pl.kind] || pl.fee != null) h += item("Gebühr", pl.fee === 1 ? "ja" : pl.fee === 0 ? "keine" : "unbekannt", true);
  if (pl.kind === "parking") h += item("Parkdauer", pl.ms && pl.ms !== "?" ? escapeHtml(stayText(pl.ms, en)) : en ? "unknown" : "unbekannt");
  return `<div class="place-extra">${h}</div>
    <p class="px-note">Angaben aus OpenStreetMap, Stand der Offline-Karte. Sie können sich inzwischen geändert haben.</p>`;
}

/* Kopfsymbol: Münze und Uhr wie auf der Karte */
function headBadges(pl) {
  return badgesHtml(pl, pl.kind);
}

function bindExtras(box, pl) {
  const w = box.querySelector(".px-web");
  if (w) w.addEventListener("click", e => { e.preventDefault(); if (/^https?:\/\//i.test(String(pl.web || ""))) window.open(pl.web, "_blank"); });
}

export function showPlace(ctx, pl) {
  if (needsLookup(pl)) {
    const x = lookupExtras(ctx, pl);
    if (x) pl = { ...pl, ...x, tile: true };
  }
  const info = placeInfo(pl.kind, pl);
  // Art steht schon als Titel oben: im Untertitel nur Höhe und Lage
  const sub = [pl.ele != null ? `▲ ${pl.ele} m` : "", pl.ctx || ""].filter(Boolean).join(" · ");
  openSheet({
    title: info.label,
    html: `<div class="poi-head"><span class="poi-ico" id="placeIco" style="border-color:${info.color}">${emojiForPlace(pl.kind, pl, info.emoji)}${headBadges(pl)}</span>
      <span><b>${escapeHtml(pl.name || info.label)}</b>${sub ? `<small>${escapeHtml(sub)}</small>` : ""}</span></div>
      <p class="muted">${pl.lat.toFixed(5)}, ${pl.lon.toFixed(5)}</p>
      ${pl.note ? `<p class="place-note">${escapeHtml(pl.note)}</p>` : ""}
      <div id="placeExtra">${extrasHtml(pl)}</div>
      ${pl.addr ? `<button type="button" class="btn block" id="placeHouses">🏠 Hausnummer wählen</button>` : ""}`,
    actions: goActions(ctx, [pl.lon, pl.lat], pl.name || "", pl),
  });
  const hb = document.getElementById("placeHouses");
  if (hb) hb.addEventListener("click", () => houseSheet(ctx, pl));
  const box = document.getElementById("placeExtra");
  bindExtras(box, pl);
  // Suchtreffer: die Kachel ist oft erst nach dem Hinfliegen geladen
  if (needsLookup(pl) && ctx.map.once) {
    const late = () => {
      if (!box.isConnected || pl.tile) return;
      const x = lookupExtras(ctx, pl);
      if (!x) return;
      Object.assign(pl, x, { tile: true });
      box.innerHTML = extrasHtml(pl);
      bindExtras(box, pl);
      const ico = document.getElementById("placeIco");
      if (ico) ico.innerHTML = `${placeInfo(pl.kind, pl).emoji}${headBadges(pl)}`;
    };
    ctx.map.once("idle", late);
    setTimeout(late, 1500);
    // herausgezoomt enthalten die geladenen Kacheln keine Punkte: direkt aus Zoom 14 lesen
    readPoiAt(pl.lon, pl.lat, pl.kind, pl.name).then(props => {
      if (!props || !box.isConnected || pl.tile) return;
      const x = poiExtras(props);
      Object.assign(pl, x, { tile: true });
      box.innerHTML = extrasHtml(pl);
      bindExtras(box, pl);
      const ico = document.getElementById("placeIco");
      if (ico) ico.innerHTML = `${placeInfo(pl.kind, pl).emoji}${headBadges(pl)}`;
    }).catch(() => {});
  }
}

/* Hausnummern einer Straße (offline, aus der Hausnummern-Datei) */
async function houseSheet(ctx, pl) {
  openSheet({ title: pl.name, html: `<p class="muted"><span class="spinner"></span> Hausnummern …</p>` });
  let list = [];
  try { list = await houseNumbers(pl); } catch (e) { console.warn(e); }
  if (!list.length) { openSheet({ title: pl.name, html: `<p class="muted">Keine Hausnummern gespeichert.</p>` }); return; }
  openSheet({
    title: `${pl.name}${pl.ctx ? ` · ${pl.ctx}` : ""}`,
    html: `<p class="muted">${list.length} Hausnummern</p><div class="house-grid">${list.map((h, i) =>
      `<button type="button" data-h="${i}">${escapeHtml(h.num)}</button>`).join("")}</div>`,
  });
  document.querySelector("#sheetBody .house-grid").addEventListener("click", e => {
    const b = e.target.closest("[data-h]");
    if (!b) return;
    const it = addressItem(pl, list[+b.dataset.h], null);
    closeSheet();
    ctx.map.flyTo({ center: [it.lon, it.lat], zoom: Math.max(ctx.map.getZoom(), 17), duration: 600 });
    setTimeout(() => showPlace(ctx, it), 650);
  });
}
