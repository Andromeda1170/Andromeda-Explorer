/* ============================================================
 * Navigator — Konstanten und Schwellwerte
 * Teil von navigation.html. Alle Navigator-Dateien teilen sich
 * den globalen Gültigkeitsbereich und werden in fester
 * Reihenfolge geladen (siehe navigation.html).
 * ============================================================ */
"use strict";

const { $, $$, escapeHtml, escapeXml, fmtDistance, haversineM, bearing } = AndromedaUtils;
const {
  extractLineCoords, isRoundtripGeometry, computeStats, migrateRoute, fmtDurationHM,
  fmtRegionList, fmtPlaceSequence, renderMarkdown,
} = AndromedaTour;
const ACTIVITY_LABELS = { hiking: "Wanderung", cycling: "Radtour", running: "Lauf" };
const { IS_FIREFOX } = AndromedaUtils;

const UNLOCK_DISTANCE_M = 150;
const CACHE_WARN_THRESHOLD = 20000;
const WP_NOTIFIED_KEY_PREFIX = "tourpack_nav_wp_notified_";
const OVERPASS_RADIUS_M = 5;
const OVERPASS_ENDPOINT = Andromeda.OVERPASS_URL;
const DEDUP_QUERY_WINDOW_MS = 1200;
const DEDUP_QUERY_DISTANCE_M = 20;
const ARROW_SIZE = 26;

/* ============================================================
 * Umgebungssuche (POIs)
 *
 * Gesucht wird um die Kartenmitte (dort, wo man gerade hinschaut;
 * beim Mitführen der Karte ist das die eigene Position). Der Radius
 * richtet sich nach dem sichtbaren Ausschnitt, mindestens
 * POI_MIN_RADIUS_M, höchstens POI_MAX_RADIUS_M (bzw. `maxRadius` der
 * Kategorie bei sehr häufigen Dingen wie Haltestellen).
 * Angezeigt werden die POI_MAX_RESULTS nächsten Treffer.
 * ============================================================ */
const POI_MIN_RADIUS_M = 3000;
const POI_MAX_RADIUS_M = 15000;
const POI_MAX_RESULTS = 150;
const POI_OVERPASS_LIMIT = 600;     // Obergrenze pro Abfrage (Schutz für Overpass)

/* Gruppen: Überschrift im Auswahlfenster und Farbe der Marker. */
const POI_GROUPS = [
  { id: "water",     label: "Wasser",              color: "#1f78b4" },
  { id: "food",      label: "Essen & Einkaufen",   color: "#d35400" },
  { id: "sleep",     label: "Übernachten",         color: "#7b4fa0" },
  { id: "outdoor",   label: "Unterwegs",           color: "#2e8b57" },
  { id: "health",    label: "Gesundheit & Notfall", color: "#c0392b" },
  { id: "transport", label: "Verkehr & Service",   color: "#455a64" },
];

/* Kategorien.
 *
 * `match`    Liste von Tag-Kombinationen (ODER). Innerhalb eines
 *            Objekts müssen alle Tags passen (UND); ein Array als
 *            Wert bedeutet „einer dieser Werte“.
 * `exclude`  Tags, die ein Objekt ausschließen (z. B. private
 *            Parkplätze, Wartehäuschen an Bushaltestellen).
 * Gesucht wird immer nach Punkten, Linien/Flächen UND Relationen
 * (viele Campingplätze, Supermärkte oder Bahnhöfe sind als Fläche
 * oder Multipolygon eingetragen, nicht als Punkt).
 */
const NOT_PUBLIC = { access: ["private", "no"] };
const POI_CATEGORIES = [
  // --- Wasser ---
  { id: "drinking_water", group: "water", emoji: "🚰", label: "Trinkwasser",
    match: [
      { amenity: "drinking_water" },
      { amenity: ["water_point", "fountain"], drinking_water: ["yes", "treated"] },
      { man_made: ["water_tap", "water_well"], drinking_water: ["yes", "treated"] },
      { natural: "spring", drinking_water: ["yes", "treated"] },
    ],
    exclude: { access: ["private", "no"], drinking_water: "no" } },
  { id: "spring", group: "water", emoji: "💧", label: "Quelle",
    match: [{ natural: "spring" }], exclude: NOT_PUBLIC },

  // --- Essen & Einkaufen ---
  { id: "supermarket", group: "food", emoji: "🛒", label: "Supermarkt",
    match: [{ shop: ["supermarket", "convenience", "general"] }] },
  { id: "bakery", group: "food", emoji: "🥖", label: "Bäckerei",
    match: [{ shop: ["bakery", "pastry"] }] },
  { id: "farm_shop", group: "food", emoji: "🥦", label: "Hofladen",
    match: [{ shop: "farm" }] },
  { id: "restaurant", group: "food", emoji: "🍽️", label: "Gasthaus",
    match: [{ amenity: ["restaurant", "pub", "biergarten"] }] },
  { id: "cafe", group: "food", emoji: "☕", label: "Café",
    match: [{ amenity: ["cafe", "ice_cream"] }] },
  { id: "fast_food", group: "food", emoji: "🍔", label: "Imbiss",
    match: [{ amenity: "fast_food" }] },

  // --- Übernachten ---
  { id: "alpine_hut", group: "sleep", emoji: "\uE001", label: "Berghütte",
    match: [{ tourism: "alpine_hut" }] },
  { id: "wilderness_hut", group: "sleep", emoji: "🛖", label: "Schutzhütte",
    match: [{ tourism: "wilderness_hut" }, { amenity: "shelter", shelter_type: "basic_hut" }],
    exclude: NOT_PUBLIC },
  { id: "camp_site", group: "sleep", emoji: "🏕️", label: "Campingplatz",
    match: [{ tourism: ["camp_site", "caravan_site"] }], exclude: NOT_PUBLIC },
  { id: "hotel", group: "sleep", emoji: "🏨", label: "Hotel",
    match: [{ tourism: ["hotel", "motel"] }] },
  { id: "guest_house", group: "sleep", emoji: "🛏️", label: "Pension",
    match: [{ tourism: ["guest_house", "hostel", "chalet"] }] },
  { id: "apartment", group: "sleep", emoji: "\uE002", label: "Ferienwohnung",
    match: [{ tourism: "apartment" }] },

  // --- Unterwegs ---
  { id: "shelter", group: "outdoor", emoji: "⛺", label: "Unterstand",
    match: [{ amenity: "shelter" }],
    exclude: { access: ["private", "no"], shelter_type: ["public_transport", "changing_rooms"] } },
  { id: "tower", group: "outdoor", emoji: "🗼", label: "Aussichtsturm",
    match: [{ man_made: "tower", "tower:type": "observation" }, { tourism: "viewpoint", man_made: "tower" }] },
  { id: "viewpoint", group: "outdoor", emoji: "🔭", label: "Aussichtspunkt",
    match: [{ tourism: "viewpoint" }] },
  { id: "peak", group: "outdoor", emoji: "⛰️", label: "Gipfel",
    match: [{ natural: ["peak", "volcano"] }], maxRadius: 10000 },
  { id: "picnic", group: "outdoor", emoji: "🧺", label: "Rastplatz",
    match: [{ tourism: "picnic_site" }, { leisure: ["picnic_table", "firepit"] }],
    exclude: NOT_PUBLIC, maxRadius: 8000 },
  { id: "swimming", group: "outdoor", emoji: "🏊", label: "Badeplatz",
    match: [{ leisure: ["swimming_area", "bathing_place", "beach_resort"] },
            { amenity: "public_bath" }],
    exclude: NOT_PUBLIC },
  { id: "toilets", group: "outdoor", emoji: "🚻", label: "Toiletten",
    match: [{ amenity: "toilets" }], exclude: NOT_PUBLIC, maxRadius: 8000 },

  // --- Gesundheit & Notfall ---
  { id: "pharmacy", group: "health", emoji: "💊", label: "Apotheke",
    match: [{ amenity: "pharmacy" }, { healthcare: "pharmacy" }] },
  { id: "doctors", group: "health", emoji: "🩺", label: "Arzt",
    match: [{ amenity: ["doctors", "clinic"] }, { healthcare: ["doctor", "clinic"] }] },
  { id: "hospital", group: "health", emoji: "🏥", label: "Krankenhaus",
    match: [{ amenity: "hospital" }, { healthcare: "hospital" }] },
  { id: "defibrillator", group: "health", emoji: "⚡", label: "Defibrillator",
    match: [{ emergency: "defibrillator" }], exclude: NOT_PUBLIC },
  { id: "chemist", group: "health", emoji: "🧴", label: "Drogerie",
    match: [{ shop: "chemist" }] },

  // --- Verkehr & Service ---
  { id: "railway_station", group: "transport", emoji: "🚉", label: "Bahnhof",
    match: [{ railway: ["station", "halt"] },
            { public_transport: "station", train: "yes" }],
    exclude: { station: ["subway", "funicular"], usage: "industrial" } },
  { id: "bus_stop", group: "transport", emoji: "🚏", label: "Bushaltestelle",
    match: [{ highway: "bus_stop" }, { amenity: "bus_station" }],
    maxRadius: 5000 },
  { id: "aerialway", group: "transport", emoji: "🚡", label: "Seilbahn",
    match: [{ aerialway: "station" }, { railway: "station", station: "funicular" }] },
  { id: "parking", group: "transport", emoji: "🅿️", label: "Parkplatz",
    match: [{ amenity: "parking" }],
    exclude: { access: ["private", "no", "customers", "permit", "delivery"] },
    maxRadius: 8000 },
  { id: "bicycle", group: "transport", emoji: "\uE004", label: "Radservice",
    match: [{ shop: "bicycle" }, { amenity: "bicycle_repair_station" }] },
  { id: "charging", group: "transport", emoji: "🔌", label: "E-Bike laden",
    match: [{ amenity: "charging_station", bicycle: "yes" }],
    exclude: NOT_PUBLIC },
  { id: "atm", group: "transport", emoji: "🏧", label: "Bankomat",
    match: [{ amenity: "atm" }, { amenity: "bank", atm: "yes" }] },
];

function poiGroup(cat) {
  return POI_GROUPS.find(g => g.id === cat.group) || POI_GROUPS[0];
}

/* Passt ein Tag-Wert auf die Vorgabe? true = Tag muss vorhanden sein. */
function poiValueMatches(want, have) {
  if (have == null) return false;
  if (want === true) return true;
  if (Array.isArray(want)) return want.includes(have);
  return have === want;
}

/* Gehört ein OSM-Objekt (Tags) zu dieser Kategorie? */
function poiTagsMatch(cat, tags) {
  if (!tags) return false;
  const ex = cat.exclude || {};
  for (const k of Object.keys(ex)) {
    if (poiValueMatches(ex[k], tags[k])) return false;
  }
  return cat.match.some(combo =>
    Object.keys(combo).every(k => poiValueMatches(combo[k], tags[k]))
  );
}

/* Liefert das Emoji für die POI-Kategorie, die zu den OSM-Tags passt.
 * Gibt null zurück, wenn kein Match. */
function findPoiEmojiForTags(tags) {
  if (!tags) return null;
  for (const cat of POI_CATEGORIES) {
    if (poiTagsMatch(cat, tags)) return cat.emoji;
  }
  return null;
}

const OFF_ROUTE_THRESHOLD_M = 30;
const ROUTE_INTERPOLATION_INTERVAL_M = 10;

const APPROACH_THRESHOLD_M = 50;
const APPROACH_ARRIVAL_M = 50;
const APPROACH_ARRIVAL_START_M = 20;
const APPROACH_ARRIVAL_POINT_M = 25;
const APPROACH_COLOR = "#e67e22";

const TURN_WINDOW_M = 20;
const TURN_MIN_ANGLE_DEG = 25;
const TURN_MIN_SPACING_M = 12;
const TURN_MAX_ANGLE_DEG = 160;
const TURN_LOCAL_MAX_IDX = 2;

// Nachlaufdistanz: Ein Turn bleibt so lange sichtbar, nachdem man ihn
// passiert hat. Kurz halten (5 m), damit zügig auf den nächsten
// umgeschaltet wird.
const TURN_HOLD_M = 5;

// Ab welcher Entfernung (Meter entlang der Route) ein Abbiegehinweis
// erscheint. Danach wird die echte Restdistanz bei jedem GPS-Fix
// metergenau angezeigt.
const TURN_SHOW_DISTANCE_M = { hiking: 200, running: 200, cycling: 1000 };
const TURN_SHOW_DISTANCE_DEFAULT_M = 200;

// Unterhalb dieser Restdistanz (und nach dem Abbiegepunkt) steht nur
// noch die Anweisung, ohne Distanz.
const TURN_NOW_M = 5;

// GPS-Rauschen: Beim Annähern springt die angezeigte Distanz nicht um
// weniger als diesen Wert nach oben. Wer wirklich zurückgeht (mehr
// als das), sieht die größere Zahl sofort.
const TURN_JITTER_M = 8;

// Umdrehen auf der Route: Knick ≥ UTURN_MIN_ANGLE_DEG, und die Route
// läuft danach auf dem Hinweg zurück (Punkte UTURN_CHECK_M vor und
// nach dem Knick liegen höchstens UTURN_RETRACE_M auseinander).
// Serpentinen (zwei getrennte Wege) gelten damit nicht als Umdrehen.
const UTURN_MIN_ANGLE_DEG = 150;
const UTURN_CHECK_M = [20, 40];
const UTURN_RETRACE_M = 4;

// Projektion der GPS-Position auf die Route:
// Segmente bis PROJECTION_TOLERANCE_M weiter weg als das nächste zählen
// als Kandidaten (z. B. Hin- und Rückweg auf derselben Straße).
const PROJECTION_TOLERANCE_M = 20;

// Falsche Richtung: so viele Meter netto entgegen der Route, dann
// erscheint „Umdrehen“.
const WRONG_WAY_M = 25;
