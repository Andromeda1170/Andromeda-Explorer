/* Auf der Karte standardmäßig aus (sehr viele Punkte); in der Suche immer da */
export const POI_DEFAULT_OFF = ["bench", "playground", "wayside"];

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
};

export const POI_CATS = {
  drinking_water: { group: "water", emoji: "🚰", label: "Trinkwasser" },
  spring: { group: "water", emoji: "💧", label: "Quelle" },
  supermarket: { group: "food", emoji: "🛒", label: "Supermarkt" },
  bakery: { group: "food", emoji: "🥖", label: "Bäckerei" },
  farm_shop: { group: "food", emoji: "🥕", label: "Hofladen" },
  restaurant: { group: "food", emoji: "🍽️", label: "Gasthaus" },
  heuriger: { group: "food", emoji: "🍷", label: "Heuriger" },
  cafe: { group: "food", emoji: "☕", label: "Café" },
  ice_cream: { group: "food", emoji: "🍦", label: "Eis" },
  fast_food: { group: "food", emoji: "🍔", label: "Imbiss" },
  alpine_hut: { group: "sleep", emoji: "🛖", label: "Berghütte" },
  wilderness_hut: { group: "sleep", emoji: "🏚️", label: "Schutzhütte" },
  camp_site: { group: "sleep", emoji: "🏕️", label: "Campingplatz" },
  hotel: { group: "sleep", emoji: "🏨", label: "Hotel" },
  guest_house: { group: "sleep", emoji: "🛏️", label: "Pension" },
  apartment: { group: "sleep", emoji: "🏢", label: "Ferienwohnung" },
  shelter: { group: "outdoor", emoji: "⛺", label: "Unterstand" },
  tower: { group: "outdoor", emoji: "🗼", label: "Aussichtsturm" },
  viewpoint: { group: "outdoor", emoji: "🔭", label: "Aussichtspunkt" },
  peak: { group: "outdoor", emoji: "⛰️", label: "Gipfel" },
  picnic: { group: "outdoor", emoji: "🧺", label: "Rastplatz" },
  bbq: { group: "outdoor", emoji: "🔥", label: "Grillplatz" },
  bench: { group: "outdoor", emoji: "🪑", label: "Bank" },
  playground: { group: "outdoor", emoji: "🎠", label: "Spielplatz" },
  waterfall: { group: "outdoor", emoji: "💦", label: "Wasserfall" },
  cave: { group: "outdoor", emoji: "🕳️", label: "Höhle" },
  swimming: { group: "outdoor", emoji: "🏊", label: "Badeplatz" },
  toilets: { group: "outdoor", emoji: "🚻", label: "Toiletten" },
  castle: { group: "sights", emoji: "🏰", label: "Burg & Ruine" },
  church: { group: "sights", emoji: "⛪", label: "Kirche" },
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
  tram_stop: { group: "transport", emoji: "🚊", label: "Straßenbahn" },
  bus_stop: { group: "transport", emoji: "🚏", label: "Bushaltestelle" },
  aerialway: { group: "transport", emoji: "🚡", label: "Seilbahn" },
  parking: { group: "transport", emoji: "🅿️", label: "Parkplatz" },
  bicycle: { group: "transport", emoji: "🔧", label: "Radservice" },
  charging: { group: "transport", emoji: "🔌", label: "E-Bike laden" },
  atm: { group: "transport", emoji: "🏧", label: "Bankomat" },
  fuel: { group: "transport", emoji: "⛽", label: "Tankstelle" },
};

export function poiInfo(cat) {
  const c = POI_CATS[cat] || { group: "outdoor", emoji: "📍", label: "Ort" };
  return { ...c, color: (POI_GROUPS[c.group] || POI_GROUPS.outdoor).color };
}

function canvas(w, h) {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  return Object.assign(document.createElement("canvas"), { width: w, height: h });
}

/** Kartensymbol: weißer Kreis mit Ring in der Gruppenfarbe, Emoji darin */
export function drawPoiIcon(cat, S = 44) {
  const { emoji, color } = poiInfo(cat);
  return drawEmojiIcon(emoji, color, S);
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
  g.font = `${Math.round(S * 0.5)}px "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(emoji, S / 2, S / 2 + S * 0.03);
  return cv;
}
