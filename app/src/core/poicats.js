/* Auf der Karte standardmäßig aus (sehr viele Punkte oder selten gesucht);
 * in der Suche immer da */
export const POI_DEFAULT_OFF = ["bench", "playground", "wayside",
  "zoo", "theme_park", "sports_centre", "minigolf", "kindergarten", "townhall", "post_office", "fire_station", "theatre", "cinema"];

/* Kategorien, die mit einem App-Update dazugekommen sind: wer schon eine
 * eigene Auswahl gespeichert hat, bekommt die mit Standard „aus“ dazu
 * (siehe offlinemap.js, hiddenPois). Neue Kategorien hier anhängen. */
export const POI_ADDED = { 2: ["pool", "golf", "ski_lift", "zoo", "theme_park", "football", "tennis", "sports_centre", "minigolf",
  "cemetery", "school", "kindergarten", "university", "library", "townhall", "post_office", "fire_station", "theatre", "cinema"], 3: ["bicycle_parking"] };
export const POI_CATS_VERSION = 3;

/* POI-Kategorien zur Anzeige — gleiche IDs, Symbole und Gruppenfarben wie
 * die Umgebungssuche der Website (www/scripts/nav/constants.js); die App hat
 * zusätzlich Grillplatz, Bank, Sehenswertes u. a. (nur in der Wege-Ebene). Welche
 * OSM-Objekte dazugehören, entscheidet der Server
 * (services/trails/…/PoiCategories.java). */

export const POI_GROUPS = {
  water: { label: "Wasser", color: "#1f78b4" },
  food: { label: "Essen & Einkaufen", color: "#d35400" },
  sleep: { label: "Übernachten", color: "#7b4fa0" },
  outdoor: { label: "Unterwegs", color: "#2e8b57" },
  sights: { label: "Sehenswertes", color: "#8d5524" },
  health: { label: "Gesundheit & Notfall", color: "#c0392b" },
  transport: { label: "Verkehr & Service", color: "#455a64" },
  // ohne Kachel in der Suche („tiles: false“): nur Textsuche und Kartenebenen
  sport: { label: "Sport & Freizeit", color: "#00897b", tiles: false },
  public: { label: "Öffentliches", color: "#5c6bc0", tiles: false },
};

/* Symbole: Zeichen der Symbolschrift „AE Emoji“ (symbols/, deploy/build-symbols.py).
 * \uE001 … sind eigene Zeichnungen (symbols/own, Zuordnung in symbols/symbols.json). */
export const POI_CATS = {
  drinking_water: { group: "water", emoji: "🚰", label: "Trinkwasser" },
  spring: { group: "water", emoji: "💧", label: "Quelle" },
  supermarket: { group: "food", emoji: "🛒", label: "Supermarkt" },
  bakery: { group: "food", emoji: "🥖", label: "Bäckerei" },
  farm_shop: { group: "food", emoji: "🥦", label: "Hofladen" },
  restaurant: { group: "food", emoji: "🍽️", label: "Gasthaus" },
  heuriger: { group: "food", emoji: "🍷", label: "Heuriger" },
  cafe: { group: "food", emoji: "☕", label: "Café" },
  ice_cream: { group: "food", emoji: "🍦", label: "Eis" },
  fast_food: { group: "food", emoji: "🍔", label: "Imbiss" },
  alpine_hut: { group: "sleep", emoji: "\uE001", label: "Berghütte" },
  wilderness_hut: { group: "sleep", emoji: "🛖", label: "Schutzhütte" },
  camp_site: { group: "sleep", emoji: "🏕️", label: "Campingplatz" },
  hotel: { group: "sleep", emoji: "🏨", label: "Hotel" },
  guest_house: { group: "sleep", emoji: "🛏️", label: "Pension" },
  apartment: { group: "sleep", emoji: "\uE002", label: "Ferienwohnung" },
  shelter: { group: "outdoor", emoji: "⛺", label: "Unterstand" },
  tower: { group: "outdoor", emoji: "🗼", label: "Aussichtsturm" },
  viewpoint: { group: "outdoor", emoji: "🔭", label: "Aussichtspunkt" },
  peak: { group: "outdoor", emoji: "⛰️", label: "Gipfel" },
  picnic: { group: "outdoor", emoji: "🧺", label: "Rastplatz" },
  bbq: { group: "outdoor", emoji: "🔥", label: "Grillplatz" },
  bench: { group: "outdoor", emoji: "\uE003", label: "Bank" },
  playground: { group: "outdoor", emoji: "🎠", label: "Spielplatz" },
  waterfall: { group: "outdoor", emoji: "\uE008", label: "Wasserfall" },
  cave: { group: "outdoor", emoji: "🕳️", label: "Höhle" },
  swimming: { group: "outdoor", emoji: "🏊", label: "Badeplatz" },
  toilets: { group: "outdoor", emoji: "🚻", label: "Toiletten" },
  castle: { group: "sights", emoji: "🏰", label: "Burg & Ruine" },
  church: { group: "sights", emoji: "⛪", label: "Gotteshaus" },
  wayside: { group: "sights", emoji: "✝️", label: "Wegkreuz" },
  museum: { group: "sights", emoji: "🏛️", label: "Museum" },
  attraction: { group: "sights", emoji: "📸", label: "Sehenswürdigkeit" },
  pharmacy: { group: "health", emoji: "💊", label: "Apotheke" },
  doctors: { group: "health", emoji: "🩺", label: "Arzt" },
  hospital: { group: "health", emoji: "🏥", label: "Krankenhaus" },
  defibrillator: { group: "health", emoji: "⚡", label: "Defibrillator" },
  chemist: { group: "health", emoji: "🧴", label: "Drogerie" },
  police: { group: "health", emoji: "👮", label: "Polizei" },
  emergency_phone: { group: "health", emoji: "🆘", label: "Notruftelefon" },
  railway_station: { group: "transport", emoji: "🚉", label: "Bahnhof" },
  subway: { group: "transport", emoji: "🚇", label: "U-Bahn" },
  tram_stop: { group: "transport", emoji: "\uE007", label: "Straßenbahn" },
  bus_stop: { group: "transport", emoji: "🚏", label: "Bushaltestelle" },
  aerialway: { group: "transport", emoji: "🚡", label: "Seilbahn" },
  parking: { group: "transport", emoji: "🅿️", label: "Parkplatz" },
  bicycle_parking: { group: "transport", emoji: "\uE005", label: "Fahrradparkplatz" },
  bicycle: { group: "transport", emoji: "\uE004", label: "Radservice" },
  charging: { group: "transport", emoji: "🔌", label: "E-Bike laden" },
  atm: { group: "transport", emoji: "🏧", label: "Bankomat" },
  fuel: { group: "transport", emoji: "⛽", label: "Tankstelle" },
  pool: { group: "sport", emoji: "\uE006", label: "Schwimmbad" },
  golf: { group: "sport", emoji: "⛳", label: "Golfplatz" },
  ski_lift: { group: "sport", emoji: "🎿", label: "Skilift" },
  football: { group: "sport", emoji: "⚽", label: "Fußballplatz" },
  tennis: { group: "sport", emoji: "🎾", label: "Tennisplatz" },
  sports_centre: { group: "sport", emoji: "🏟️", label: "Sportanlage" },
  minigolf: { group: "sport", emoji: "🏌️", label: "Minigolf" },
  zoo: { group: "sport", emoji: "🦁", label: "Zoo & Tierpark" },
  theme_park: { group: "sport", emoji: "🎢", label: "Freizeitpark" },
  cemetery: { group: "public", emoji: "🪦", label: "Friedhof" },
  school: { group: "public", emoji: "🏫", label: "Schule" },
  kindergarten: { group: "public", emoji: "🧸", label: "Kindergarten" },
  university: { group: "public", emoji: "🎓", label: "Uni & Hochschule" },
  library: { group: "public", emoji: "📚", label: "Bibliothek" },
  townhall: { group: "public", emoji: "🏢", label: "Gemeindeamt" },
  post_office: { group: "public", emoji: "📮", label: "Post" },
  fire_station: { group: "public", emoji: "🚒", label: "Feuerwehr" },
  theatre: { group: "public", emoji: "🎭", label: "Theater" },
  cinema: { group: "public", emoji: "🎬", label: "Kino" },
};

export function poiInfo(cat) {
  const c = POI_CATS[cat] || { group: "outdoor", emoji: "📍", label: "Ort" };
  return { ...c, color: (POI_GROUPS[c.group] || POI_GROUPS.outdoor).color };
}

function canvas(w, h) {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  return Object.assign(document.createElement("canvas"), { width: w, height: h });
}

/** Kartensymbol: weißer Kreis mit Ring in der Gruppenfarbe, Emoji darin.
 *  Zusätze nach „~“: f1 = gebührenpflichtig (Münze mit €), f0 = kostenlos
 *  (grüne Münze, durchgestrichen), t = Höchstparkdauer (Uhr), z. B. „parking~f0~t“. */
export function drawPoiIcon(cat, S = 44) {
  const [base, ...marks] = cat.split("~");
  const { emoji, color } = poiInfo(base);
  return addBadges(drawEmojiIcon(specEmoji(marks) || emoji, color, S), marks, S);
}

/* Ärzte: Allgemeinmedizin (healthcare:speciality) wird hervorgehoben,
 * auf der Karte und in Listen mit einem roten Kreuz. Alle Ärzte behalten
 * das Stethoskop. „=x“: ganzer Wert innerhalb der Liste („general;internal“). */
const GP_KEYS = ["general", "family_medicine", "general_practice", "general_practitioner"];

/* „gp“ bei Allgemeinmedizin, sonst "" */
export function doctorSpec(sp) {
  if (!sp) return "";
  const parts = String(sp).toLowerCase().split(";").map(x => x.trim());
  return parts.some(p => GP_KEYS.includes(p)) ? "gp" : "";
}
/* Gotteshäuser nach Religion (OSM religion, in Kacheln „rel“, in der Suchdatei „r:“).
 * Ohne Angabe in neuen Kacheln „none“ → Gotteshaus; alte Kacheln ohne „rel“ → Kirche. */
const RELIGIONS = {
  christian: { emoji: "⛪", label: "Kirche", mark: "" },
  muslim: { emoji: "🕌", label: "Moschee", mark: "rm" },
  jewish: { emoji: "🕍", label: "Synagoge", mark: "rj" },
  hindu: { emoji: "🛕", label: "Tempel", mark: "rt" },
  buddhist: { emoji: "🛕", label: "Tempel", mark: "rt" },
};
const REL_OTHER = { emoji: "🛐", label: "Gotteshaus", mark: "ro" };
const MARK_EMOJI = { rm: "🕌", rj: "🕍", rt: "🛕", ro: "🛐" };
export function religionInfo(rel) {
  if (!rel) return null;
  return RELIGIONS[String(rel).toLowerCase().split(";")[0].trim()] || REL_OTHER;
}
/* Zeichen aus den Zusätzen eines Kartensymbols („church~rm“) */
export function specEmoji(marks = []) {
  for (const m of marks) if (MARK_EMOJI[m]) return MARK_EMOJI[m];
  return "";
}
/* Symbol eines Orts: Gotteshäuser nach Religion, sonst das der Kategorie */
export function emojiForPlace(kind, it, fallback) {
  const r = kind === "church" && it ? religionInfo(it.rel) : null;
  return r ? r.emoji : fallback;
}
/* Bezeichnung eines Orts: Gotteshäuser nach Religion, sonst die der Kategorie */
export function labelForPlace(kind, it, fallback) {
  const r = kind === "church" && it ? religionInfo(it.rel) : null;
  return r ? r.label : fallback;
}
/* Zusatz für Kartensymbole von Suchtreffern: Gebühr, Parkdauer, Allgemeinmedizin, Religion */
export function markSuffix(kind, it = {}) {
  const r = kind === "church" ? religionInfo(it.rel) : null;
  return badgeSuffix(it.fee, it.ms) + (kind === "doctors" && doctorSpec(it.sp) === "gp" ? "~gp" : "") +
    (r && r.mark ? "~" + r.mark : "");
}
/* Ausdruck für die Kartenebene: „~gp“ bei Allgemeinmedizin, „~rm“ usw. bei Gotteshäusern */
export function specExpression() {
  const list = ["concat", ";", ["downcase", ["coalesce", ["get", "sp"], ""]], ";"];
  const rel = ["downcase", ["coalesce", ["get", "rel"], ""]];
  return ["case",
    ["==", ["get", "cat"], "doctors"],
    ["case", ["any", ...GP_KEYS.map(k => ["any", ["in", `;${k};`, list], ["in", `; ${k};`, list]])], "~gp", ""],
    ["==", ["get", "cat"], "church"],
    ["match", rel, ["", "christian"], "", "muslim", "~rm", "jewish", "~rj", ["hindu", "buddhist"], "~rt", "~ro"],
    ""];
}
/* Kleine Zeichen in Listen (wie auf der Karte): Münze, Uhr, Allgemeinmedizin */
export function badgesHtml(it = {}, kind = "") {
  let b = "";
  if (it.fee === 1) b += `<i class="pb f1">€</i>`;
  if (it.fee === 0) b += `<i class="pb f0">€</i>`;
  if (it.ms && it.ms !== "no") b += `<i class="pb t"></i>`;
  if (kind === "doctors" && doctorSpec(it.sp) === "gp") b += `<i class="pb gp">+</i>`;
  return b;
}

/** Zusätze für Gebühr und Parkdauer (für Kartensymbole und Suchtreffer) */
export function badgeSuffix(fee, ms) {
  return (fee === 1 ? "~f1" : fee === 0 ? "~f0" : "") + (ms && ms !== "no" ? "~t" : "");
}

export function addBadges(cv, marks, S = 44) {
  marks = (marks || []).filter(m => !m.startsWith("s:"));
  if (!marks.length) return cv;
  const b = canvas(S, S);
  const g = b.getContext("2d");
  const r = S * 0.2;
  const disc = (x, y, fill) => {
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = fill; g.fill();
    g.lineWidth = S * 0.045; g.strokeStyle = "#ffffff"; g.stroke();
  };
  const euro = (x, y, col) => {
    g.fillStyle = col;
    g.font = `bold ${Math.round(S * 0.27)}px sans-serif`;
    g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("€", x, y + S * 0.01);
  };
  const fx = S - r - 1, y = S - r - 1, tx = r + 1;
  if (marks.includes("f1")) { disc(fx, y, "#f2b705"); euro(fx, y, "#4a3600"); }
  if (marks.includes("f0")) {
    disc(fx, y, "#2f9e44"); euro(fx, y, "#ffffff");
    g.beginPath(); g.moveTo(fx - r * 0.62, y + r * 0.62); g.lineTo(fx + r * 0.62, y - r * 0.62);
    g.lineWidth = S * 0.05; g.strokeStyle = "#ffffff"; g.lineCap = "round"; g.stroke();
  }
  if (marks.includes("gp")) {
    // Allgemeinmedizin: rotes Kreuz oben rechts
    const gx = S - r - 1, gy = r + 1;
    disc(gx, gy, "#e03131");
    g.strokeStyle = "#ffffff"; g.lineWidth = S * 0.06; g.lineCap = "butt";
    g.beginPath(); g.moveTo(gx - r * 0.55, gy); g.lineTo(gx + r * 0.55, gy); g.moveTo(gx, gy - r * 0.55); g.lineTo(gx, gy + r * 0.55); g.stroke();
  }
  if (marks.includes("t")) {
    disc(tx, y, "#1c7ed6");
    g.beginPath(); g.arc(tx, y, r * 0.58, 0, Math.PI * 2);
    g.lineWidth = S * 0.04; g.strokeStyle = "#ffffff"; g.stroke();
    g.beginPath(); g.moveTo(tx, y - r * 0.4); g.lineTo(tx, y); g.lineTo(tx + r * 0.32, y + r * 0.12);
    g.lineCap = "round"; g.lineJoin = "round"; g.stroke();
  }
  if (isNightMap()) precompensate(g, S, S);
  cv.getContext("2d").drawImage(b, 0, 0);
  return cv;
}

/* ---------- Nachtmodus ----------
 * Die Karte wird nachts per CSS-Filter umgekehrt (styles.css:
 * invert(.9) hue-rotate(180deg) brightness(.95) contrast(.92) saturate(.85)).
 * Der weiße Kreis soll dabei dunkel werden, das Emoji aber aussehen wie
 * sonst. Darum wird nur das Emoji vorab mit der Umkehrung dieses Filters
 * gezeichnet; der Filter macht daraus wieder die ursprünglichen Farben
 * (so weit der Filter sie erreichen kann). */
const NIGHT_FILTER = (() => {
  const mul = (A, B) => A.map((row, i) => [0, 1, 2].map(j => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
  const mv = (A, v) => A.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
  const I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const sc = k => I.map(r => r.map(x => x * k));
  // Schritte als affine Abbildungen c → A·c + b, in der Reihenfolge des Filters
  const hue = deg => { const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180); return [
    [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928],
    [0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283],
    [0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072]]; };
  const sat = s => [
    [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
    [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
    [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]];
  const steps = [
    [sc(1 - 2 * 0.9), [0.9, 0.9, 0.9]],               // invert(.9)
    [hue(180), [0, 0, 0]],                            // hue-rotate(180deg)
    [sc(0.95), [0, 0, 0]],                            // brightness(.95)
    [sc(0.92), [0.04, 0.04, 0.04]],                   // contrast(.92): (c - .5)·.92 + .5
    [sat(0.85), [0, 0, 0]],                           // saturate(.85)
  ];
  let A = I, b = [0, 0, 0];
  for (const [M, t] of steps) { b = mv(M, b).map((x, i) => x + t[i]); A = mul(M, A); }
  // Umkehrung von A (3×3)
  const [[a, bb, c], [d, e, f], [g, h, k]] = A;
  const det = a * (e * k - f * h) - bb * (d * k - f * g) + c * (d * h - e * g);
  const inv = [
    [(e * k - f * h) / det, (c * h - bb * k) / det, (bb * f - c * e) / det],
    [(f * g - d * k) / det, (a * k - c * g) / det, (c * d - a * f) / det],
    [(d * h - e * g) / det, (bb * g - a * h) / det, (a * e - bb * d) / det]];
  return { inv, b, A };
})();

/* Eine Farbe so umrechnen, dass sie nach dem Nachtfilter wie angegeben
 * erscheint (so weit der Filter sie erreichen kann) */
export function nightCompensate(hex) {
  const v = parseInt(hex.slice(1), 16);
  const o = compensateRgb((v >> 16) & 255, (v >> 8) & 255, v & 255);
  return "#" + o.map(x => x.toString(16).padStart(2, "0")).join("");
}

const isNightMap = () => typeof document !== "undefined" && !!document.body && document.body.classList.contains("night");

/* Eingabefarbe, die nach dem Nachtfilter als Zielfarbe erscheint. Der Filter
 * erreicht nicht jede Farbe (kräftiges Dunkelrot etwa nicht). Dann wird in der
 * Eingabe die Abweichung vom Grau verkleinert (Farbton bleibt) und die
 * Helligkeit so gewählt, dass möglichst viel Farbe bei möglichst ähnlicher
 * Helligkeit übrig bleibt: Weiß bleibt hell, Rot wird eher hellrot als braun. */
const compCache = new Map();
function compensateRgb(r, g, bl) {
  const key = (r << 16) | (g << 8) | bl;
  const hit = compCache.get(key);
  if (hit) return hit;
  const { inv, b, A } = NIGHT_FILTER;
  const t = [r / 255, g / 255, bl / 255];
  const d0 = t.map((x, i) => x - b[i]);
  const x = inv.map(row => row[0] * d0[0] + row[1] * d0[1] + row[2] * d0[2]);
  let out = x;
  if (x.some(v => v < 0 || v > 1)) {
    const mx = (x[0] + x[1] + x[2]) / 3, dev = x.map(v => v - mx);
    const lumT = 0.2126 * t[0] + 0.7152 * t[1] + 0.0722 * t[2];
    const rowSum = A[0][0] + A[0][1] + A[0][2];          // Grau bleibt Grau: m → b + rowSum·m
    let best = null, bestScore = -Infinity;
    for (let s = 0; s <= 40; s++) {
      const m = s / 40;
      let k = 1;                                          // größte Farbstärke, die in den Würfel passt
      for (const dv of dev) {
        if (dv > 1e-9) k = Math.min(k, (1 - m) / dv);
        else if (dv < -1e-9) k = Math.min(k, (0 - m) / dv);
      }
      if (k < 0) continue;
      const score = k - 1.2 * Math.abs(b[0] + rowSum * m - lumT);
      if (score > bestScore) { bestScore = score; best = dev.map(dv => m + k * dv); }
    }
    out = best || x.map(v => Math.max(0, Math.min(1, v)));
  }
  const res = out.map(v => Math.max(0, Math.min(255, Math.round(v * 255))));
  if (compCache.size > 20000) compCache.clear();
  compCache.set(key, res);
  return res;
}

/* Pixel so umrechnen, dass sie nach dem Nachtfilter wieder stimmen */
function precompensate(g, w, h) {
  const img = g.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const o = compensateRgb(d[i], d[i + 1], d[i + 2]);
    d[i] = o[0]; d[i + 1] = o[1]; d[i + 2] = o[2];
  }
  g.putImageData(img, 0, 0);
}

/* Ganzes Kartenbild nachts vorab umrechnen (Wegzeichen, Nummernschilder):
 * Farben wie am Tag, Weiß bleibt weiß */
export function nightCanvas(cv) {
  if (isNightMap()) precompensate(cv.getContext("2d"), cv.width, cv.height);
  return cv;
}

export function drawEmojiIcon(emoji, color, S = 44) {
  const cv = canvas(S, S);
  const g = cv.getContext("2d");
  const r = S / 2 - 2;
  g.beginPath();
  g.arc(S / 2, S / 2, r, 0, Math.PI * 2);
  g.fillStyle = "#ffffff";
  g.fill();
  g.lineWidth = S * 0.08;
  g.strokeStyle = color;
  g.stroke();
  // Emoji auf eigener Fläche, nachts vorab umgerechnet (siehe oben)
  const ev = canvas(S, S);
  const eg = ev.getContext("2d");
  eg.font = `${Math.round(S * 0.5)}px "AE Emoji", "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", sans-serif`;
  eg.textAlign = "center";
  eg.textBaseline = "middle";
  eg.fillText(emoji, S / 2, S / 2 + S * 0.03);
  if (isNightMap()) precompensate(eg, S, S);
  g.drawImage(ev, 0, 0);
  return cv;
}

/* Emoji-Symbole auf der Karte (Präfix → Zeichenfunktion), damit sie beim
 * Wechsel zwischen Tag und Nacht neu gezeichnet werden können */
export const ICON_MAKERS = new Map([["poi:", id => drawPoiIcon(id.slice(4), 44)]]);
export function registerIconMaker(prefix, fn) { ICON_MAKERS.set(prefix, fn); }
