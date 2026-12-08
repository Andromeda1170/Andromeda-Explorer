/* ============================================================
 * Suchfragen verstehen (offline, ohne Server):
 *
 *   „Campingplatz in der Nähe von Bad Aussee“   Kategorie + Ort, Umkreis wächst
 *   „Arzt in Bad Aussee“ / „Apotheke Liezen“  im Ort (sonst das Nächste daneben)
 *   „Supermarkt bei Gröbming“, „Hütten um Mariazell“, „Grillplatz nahe Ramsau“
 *   „nächste Apotheke“, „Trinkwasser in meiner Nähe“, „Bankomat hier“
 *   „Trinkwasser entlang der Route“, „Hütten auf der Tour“
 *   „Gipfel über 2000 m bei Schladming“, „Seen im Umkreis von 10 km“
 *   „Billa in Liezen“ (ohne Kategorie: Name in der Nähe des Orts)
 *   „Essen in Liezen“, „Übernachten bei Mariazell“ (ganze Gruppen)
 *
 * parseQuery(text) → null (normale Namenssuche) oder
 *   { cats, label, emoji, anchor, mode, radius, eleMin, eleMax, name }
 *   anchor: { type: "place", text } | { type: "me" } | { type: "route" } | { type: "center" } | { type: "view" }
 *   mode:   "in" (im Ort) | "near" (Umgebung, Umkreis wächst) | "fixed" (radius km)
 * ============================================================ */
import { fold } from "./search.js";
import { POI_CATS, POI_GROUPS } from "./poicats.js";

const G = gid => Object.keys(POI_CATS).filter(id => POI_CATS[id].group === gid);

/* Wörter (gefaltet: klein, ohne Umlaute) → Kategorien. Mehrzahl findet
 * singular() meist selbst (Apotheken, Hütten, Campingplätze …). */
const WORDS = {
  // Wasser
  trinkwasser: ["drinking_water"], wasserstelle: ["drinking_water"], brunnen: ["drinking_water"],
  trinkbrunnen: ["drinking_water"], wasserhahn: ["drinking_water"], quelle: ["spring"],
  wasser: G("water"),
  // Essen & Einkaufen
  supermarkt: ["supermarket"], lebensmittel: ["supermarket"], greissler: ["supermarket"], greisler: ["supermarket"],
  nahversorger: ["supermarket"], geschaft: ["supermarket"], markt: null,     // „Markt Piesting“ ist ein Ort!
  einkaufen: ["supermarket", "bakery", "farm_shop"], einkauf: ["supermarket", "bakery", "farm_shop"],
  backer: ["bakery"], backerei: ["bakery"], konditorei: ["bakery", "cafe"], brot: ["bakery"],
  hofladen: ["farm_shop"], bauernladen: ["farm_shop"], direktvermarkter: ["farm_shop"], ab_hof: ["farm_shop"],
  gasthaus: ["restaurant", "heuriger"], gasthof: ["restaurant", "guest_house"], wirtshaus: ["restaurant"],
  restaurant: ["restaurant"], beisl: ["restaurant"], wirt: ["restaurant"], lokal: ["restaurant", "cafe", "heuriger"],
  pizzeria: ["restaurant", "fast_food"], gaststatte: ["restaurant"], einkehr: ["restaurant", "heuriger", "alpine_hut", "cafe"],
  essen: ["restaurant", "heuriger", "fast_food", "cafe"], mittagessen: ["restaurant", "heuriger", "fast_food"],
  heuriger: ["heuriger"], heurigen: ["heuriger"], buschenschank: ["heuriger"], buschenschenke: ["heuriger"],
  weinschenke: ["heuriger"], wein: ["heuriger"],
  cafe: ["cafe"], kaffee: ["cafe"], kaffeehaus: ["cafe"],
  eis: ["ice_cream"], eisdiele: ["ice_cream"], eissalon: ["ice_cream"], eisgeschaft: ["ice_cream"], gelato: ["ice_cream"],
  imbiss: ["fast_food"], kebab: ["fast_food"], kebap: ["fast_food"], burger: ["fast_food"], wurstelstand: ["fast_food"],
  snack: ["fast_food"], pizza: ["fast_food", "restaurant"],
  // Übernachten
  hutte: ["alpine_hut", "wilderness_hut"], berghutte: ["alpine_hut"], almhutte: ["alpine_hut"], schutzhaus: ["alpine_hut"],
  alpenvereinshutte: ["alpine_hut"], schutzhutte: ["wilderness_hut"], biwak: ["wilderness_hut"], winterraum: ["wilderness_hut"],
  notunterkunft: ["wilderness_hut"], selbstversorgerhutte: ["wilderness_hut"],
  camping: ["camp_site"], campingplatz: ["camp_site"], campen: ["camp_site"], zeltplatz: ["camp_site"], zelten: ["camp_site"],
  wohnmobil: ["camp_site"], wohnmobilstellplatz: ["camp_site"], stellplatz: ["camp_site"], womo: ["camp_site"],
  hotel: ["hotel"], motel: ["hotel"], pension: ["guest_house"], herberge: ["guest_house"], hostel: ["guest_house"],
  jugendherberge: ["guest_house"], privatzimmer: ["guest_house"], zimmer: ["guest_house", "hotel"],
  ferienwohnung: ["apartment"], apartment: ["apartment"], appartement: ["apartment"], fewo: ["apartment"],
  ubernachten: G("sleep"), ubernachtung: G("sleep"), unterkunft: G("sleep"), schlafen: G("sleep"), schlafplatz: G("sleep"),
  // Unterwegs
  unterstand: ["shelter"], wetterschutz: ["shelter"], regenschutz: ["shelter"],
  aussicht: ["viewpoint"], aussichtspunkt: ["viewpoint"], ausblick: ["viewpoint"], panorama: ["viewpoint"],
  aussichtsturm: ["tower", "viewpoint"], turm: ["tower"], aussichtsturme: ["tower"], gipfel: ["peak"], berg: ["peak"], rastplatz: ["picnic", "bench"],
  picknick: ["picnic", "bbq"], picknickplatz: ["picnic"], jause: ["picnic", "restaurant", "heuriger"], pause: ["picnic", "bench", "shelter"],
  grill: ["bbq"], grillplatz: ["bbq"], grillen: ["bbq"], grillstelle: ["bbq"], feuerstelle: ["bbq"], lagerfeuer: ["bbq"],
  feuer: ["bbq"], bank: ["bench", "atm"], bankerl: ["bench"], sitzbank: ["bench"], rastbank: ["bench"], parkbank: ["bench"],
  spielplatz: ["playground"], kinderspielplatz: ["playground"], wasserfall: ["waterfall"], hohle: ["cave"], tropfsteinhohle: ["cave"],
  badeplatz: ["swimming"], baden: ["swimming"], badesee: ["swimming"], schwimmen: ["swimming", "pool"], freibad: ["pool", "swimming"],
  strandbad: ["swimming"], schwimmbad: ["pool", "swimming"], hallenbad: ["pool"], therme: ["pool"], erlebnisbad: ["pool"],
  badeanstalt: ["pool", "swimming"],
  wc: ["toilets"], klo: ["toilets"], toilette: ["toilets"], toiletten: ["toilets"],
  // Sehenswertes
  burg: ["castle"], schloss: ["castle"], ruine: ["castle"], burgruine: ["castle"], festung: ["castle"],
  kirche: ["church"], kapelle: ["church"], dom: ["church"], kloster: ["church"], stift: ["church"], wallfahrtskirche: ["church"],
  wegkreuz: ["wayside"], marterl: ["wayside"], bildstock: ["wayside"], gipfelkreuz: ["wayside"], kreuz: ["wayside"],
  museum: ["museum"], museen: ["museum"], ausstellung: ["museum"],
  sehenswurdigkeit: ["attraction", "castle", "museum", "viewpoint"], attraktion: ["attraction"],
  ausflugsziel: ["attraction", "castle", "viewpoint", "museum"], sehenswertes: G("sights"),
  // Gesundheit & Notfall
  apotheke: ["pharmacy"], arzt: ["doctors"], arztin: ["doctors"], doktor: ["doctors"], doktorin: ["doctors"],
  hausarzt: ["doctors"], praxis: ["doctors"], ordination: ["doctors"], allgemeinmediziner: ["doctors"], ambulanz: ["doctors", "hospital"],
  krankenhaus: ["hospital"], spital: ["hospital"], klinik: ["hospital", "doctors"], klinikum: ["hospital"], lkh: ["hospital"],
  notaufnahme: ["hospital"], defi: ["defibrillator"], defibrillator: ["defibrillator"], aed: ["defibrillator"],
  drogerie: ["chemist"], polizei: ["police"], polizeiinspektion: ["police"], notruf: ["emergency_phone"],
  notruftelefon: ["emergency_phone"], notrufsaule: ["emergency_phone"],
  notfall: ["hospital", "doctors", "pharmacy", "defibrillator", "police", "emergency_phone"], gesundheit: G("health"),
  // Verkehr & Service
  bahnhof: ["railway_station"], zug: ["railway_station"], bahn: ["railway_station"], obb: ["railway_station"],
  haltestelle: ["bus_stop", "tram_stop", "subway", "railway_station"], station: ["subway", "railway_station", "tram_stop"],
  ubahn: ["subway"], strassenbahn: ["tram_stop"], bim: ["tram_stop"], tram: ["tram_stop"], strassenbahnhaltestelle: ["tram_stop"], bushaltestelle: ["bus_stop"], bus: ["bus_stop"], postbus: ["bus_stop"],
  busbahnhof: ["bus_stop"], offis: ["bus_stop", "tram_stop", "subway", "railway_station"], offentliche: ["bus_stop", "tram_stop", "subway", "railway_station"],
  seilbahn: ["aerialway"], gondel: ["aerialway"], sessellift: ["ski_lift", "aerialway"], lift: ["ski_lift", "aerialway"], bergbahn: ["aerialway"],
  parkplatz: ["parking"], parken: ["parking"], parkhaus: ["parking"],
  fahrradparkplatz: ["bicycle_parking"], radparkplatz: ["bicycle_parking"], fahrradstander: ["bicycle_parking"],
  radstander: ["bicycle_parking"], radabstellplatz: ["bicycle_parking"], fahrradabstellplatz: ["bicycle_parking"],
  radbugel: ["bicycle_parking"], fahrradbugel: ["bicycle_parking"], fahrradgarage: ["bicycle_parking"], radgarage: ["bicycle_parking"],
  radgeschaft: ["bicycle"], radservice: ["bicycle"], fahrradladen: ["bicycle"], radreparatur: ["bicycle"],
  radwerkstatt: ["bicycle"], fahrradwerkstatt: ["bicycle"], reparaturstation: ["bicycle"], bikeshop: ["bicycle"],
  ladestation: ["charging"], akku: ["charging"], strom: ["charging"],
  bankomat: ["atm"], geldautomat: ["atm"], atm: ["atm"], geld: ["atm"], bargeld: ["atm"],
  tankstelle: ["fuel"], tanken: ["fuel"], benzin: ["fuel"], diesel: ["fuel"], sprit: ["fuel"],
};
/* Markierte Wege (Wege-Ebene): Wanderwege, Radwege, MTB-Strecken */
const ROUTE_WORDS = {
  wanderweg: "hike", wanderwege: "hike", wanderroute: "hike", wanderrouten: "hike", rundwanderweg: "hike", rundwanderwege: "hike",
  weitwanderweg: "hike", weitwanderwege: "hike", themenweg: "hike", themenwege: "hike", lehrpfad: "hike", lehrpfade: "hike",
  wanderpfad: "hike", wanderpfade: "hike", wanderung: "hike", wanderungen: "hike", wandern: "hike", wandertour: "hike",
  wandertouren: "hike", pilgerweg: "hike", pilgerwege: "hike", spazierweg: "hike", spazierwege: "hike", wanderstrecke: "hike",
  radweg: "bike", radwege: "bike", fahrradweg: "bike", fahrradwege: "bike", radroute: "bike", radrouten: "bike",
  radwanderweg: "bike", radwanderwege: "bike", radtour: "bike", radtouren: "bike", fahrradtour: "bike", fahrradtouren: "bike",
  radfahren: "bike", fahrradfahren: "bike", radstrecke: "bike", radstrecken: "bike", radler: "bike", radeln: "bike",
  mtb: "mtb", mountainbike: "mtb", mountainbiken: "mtb", mtbstrecke: "mtb", mtbstrecken: "mtb", mountainbikestrecke: "mtb",
  mountainbikestrecken: "mtb", trail: "mtb", trails: "mtb", singletrail: "mtb", singletrails: "mtb", biken: "mtb", bikestrecke: "mtb",
};
const ROUTE_PAIRS = { "mtb strecke": "mtb", "mtb strecken": "mtb", "mtb route": "mtb", "mtb routen": "mtb", "mtb trail": "mtb",
  "mountainbike strecke": "mtb", "mountainbike strecken": "mtb", "rad weg": "bike", "rad wege": "bike", "wander weg": "hike", "wander wege": "hike" };
export const ROUTE_TYPES = {
  hike: { label: "Wanderwege", emoji: "🥾" }, bike: { label: "Radwege", emoji: "🚲" }, mtb: { label: "MTB-Strecken", emoji: "🚵" },
};

// weitere Wörter (Mundart, Mehrzahl, Umschreibungen)
Object.assign(WORDS, {
  wasserspender: ["drinking_water"], trinkwasserbrunnen: ["drinking_water"], trinkwasserstelle: ["drinking_water"],
  jausenstation: ["restaurant", "heuriger"], jausenstationen: ["restaurant", "heuriger"], almwirtschaft: ["alpine_hut", "restaurant"],
  alm: ["alpine_hut"], almen: ["alpine_hut"], schutzhauser: ["alpine_hut"], buffet: ["restaurant", "fast_food"],
  bar: ["cafe", "restaurant"], pub: ["restaurant"], beisel: ["restaurant"], wirtshauser: ["restaurant"], gasthauser: ["restaurant"],
  frühstück: ["cafe", "bakery"], fruhstuck: ["cafe", "bakery"], kuchen: ["cafe", "bakery"], torte: ["cafe", "bakery"],
  aussichtswarte: ["tower", "viewpoint"], warte: ["tower", "viewpoint"], aussichtsplattform: ["viewpoint"], fernblick: ["viewpoint"],
  badestelle: ["swimming"], badeteich: ["swimming"], badeplatze: ["swimming"], baden_gehen: ["swimming"],
  zahnarzt: ["doctors"], arzte: ["doctors"], notarzt: ["hospital", "doctors"], erste_hilfe: ["defibrillator", "hospital"],
  sbahn: ["railway_station"], regionalbahn: ["railway_station"], zuge: ["railway_station"], busse: ["bus_stop"],
  ladesaule: ["charging"], etankstelle: ["charging"], ladepunkt: ["charging"], stromtankstelle: ["charging"],
  geldautomaten: ["atm"], bankomaten: ["atm"], bankomatkarte: ["atm"],
  rastplatze: ["picnic", "bench"], sitzgelegenheit: ["bench"], bankerln: ["bench"],
  gipfelkreuze: ["wayside"], kreuze: ["wayside"], marterln: ["wayside"], kapellen: ["church"], kirchen: ["church"],
  schlosser: ["castle"], burgen: ["castle"], ruinen: ["castle"], hohlen: ["cave"], wasserfalle: ["waterfall"],
  klos: ["toilets"], wcs: ["toilets"], offentliche_toilette: ["toilets"],
});
// Sport & Freizeit, Öffentliches (ohne Kachel in der Suche)
Object.assign(WORDS, {
  golf: ["golf"], golfplatz: ["golf"], golfclub: ["golf"], golfanlage: ["golf"],
  skilift: ["ski_lift"], schlepplift: ["ski_lift"], tellerlift: ["ski_lift"], ankerlift: ["ski_lift"], skigebiet: ["ski_lift"],
  sesselbahn: ["ski_lift"], kinderlift: ["ski_lift"], ubungslift: ["ski_lift"],
  fussballplatz: ["football"], fussball: ["football"], fussballfeld: ["football"], sportplatz: ["football", "sports_centre"],
  tennisplatz: ["tennis"], tennis: ["tennis"], tennisclub: ["tennis"], tennisanlage: ["tennis"],
  sportanlage: ["sports_centre"], sportzentrum: ["sports_centre"], stadion: ["sports_centre"], sporthalle: ["sports_centre"],
  turnhalle: ["sports_centre"], minigolf: ["minigolf"], minigolfplatz: ["minigolf"],
  zoo: ["zoo"], tierpark: ["zoo"], tiergarten: ["zoo"], wildpark: ["zoo"], streichelzoo: ["zoo"],
  freizeitpark: ["theme_park"], erlebnispark: ["theme_park"], vergnugungspark: ["theme_park"],
  sport: G("sport"), freizeit: G("sport"),
  friedhof: ["cemetery"], friedhofe: ["cemetery"], gottesacker: ["cemetery"], waldfriedhof: ["cemetery"],
  schule: ["school"], volksschule: ["school"], mittelschule: ["school"], gymnasium: ["school"], hauptschule: ["school"],
  berufsschule: ["school"], ahs: ["school"], bhs: ["school"], htl: ["school"], hak: ["school"],
  kindergarten: ["kindergarten"], kindergarte: ["kindergarten"], kiga: ["kindergarten"], krippe: ["kindergarten"],
  uni: ["university"], universitat: ["university"], hochschule: ["university"], fachhochschule: ["university"], fh: ["university"],
  bibliothek: ["library"], bucherei: ["library"], stadtbibliothek: ["library"],
  gemeindeamt: ["townhall"], rathaus: ["townhall"], magistrat: ["townhall"], stadtamt: ["townhall"], marktgemeindeamt: ["townhall"],
  postamt: ["post_office"], postfiliale: ["post_office"], postpartner: ["post_office"],
  feuerwehr: ["fire_station"], feuerwehrhaus: ["fire_station"], rusthaus: ["fire_station"],
  theater: ["theatre"], kino: ["cinema"], kinos: ["cinema"],
});
// zwei Wörter
const PAIRS = {
  "ab hof": ["farm_shop"], "u bahn": ["subway"], "u bahn station": ["subway"], "e bike laden": ["charging"], "e bike": ["charging", "bicycle"], "rad laden": ["charging"],
  "wasser nachfullen": ["drinking_water"], "wasser auffullen": ["drinking_water"],
  "erste hilfe": ["defibrillator", "hospital"], "s bahn": ["railway_station"], "e tankstelle": ["charging"],
  "offentliche toilette": ["toilets"], "offentliches wc": ["toilets"], "baden gehen": ["swimming"],
};
// werden ignoriert („wo ist die nächste …“, „zeig mir alle …“)
const STOP = new Set(("ein eine einen einer der die das den dem des gibt es gibts wo ist sind finde finden suche suchen such zeig zeige "
  + "zeigen mir alle welche irgendwo ich brauche brauch will mochte mochten bitte mal gute guten schone schonen offen geoffnet jetzt "
  + "heute kostenlos gratis offentlich offentliche oder und mit fur fuer was etwas noch irgendein irgendeine").split(" "));
const NEAREST = new Set(["nachste", "nachster", "nachstes", "nachsten", "nachst", "nahste", "nahster", "nahe gelegene", "nahegelegene",
  "nachstgelegene", "nachstgelegener", "nachstgelegenes", "nachstgelegenen"]);

/* Verbindungswörter zwischen Kategorie und Ort; längere zuerst */
const LINK_NEAR = ["in der nahe von", "in der nahe", "in nahe von", "in der umgebung von", "in der umgebung", "umgebung von", "rund um",
  "ausgehend von", "nahe bei", "nah bei", "nahe von", "nahe", "nah", "bei", "beim", "um", "neben", "rund", "richtung", "ab"];
const LINK_IN = ["in", "im", "innerhalb von", "innerhalb", "zu", "von"];
/* Ortsangaben, die auch Teil eines Namens sein können („Gasthaus am See“):
 * gibt es keinen solchen Ort, wird mit dem ganzen Text als Name gesucht */
const LINK_SOFT = ["auf dem", "auf der", "auf den", "auf", "an dem", "an der", "am", "an", "zum", "zur", "vom",
  "unterhalb von", "unterhalb", "oberhalb von", "oberhalb", "unter dem", "unter der", "hinter dem", "hinter der"];
const ME = ["in meiner nahe", "in meiner umgebung", "bei mir", "um mich", "hier", "in der nahe", "in der umgebung",
  "nahe", "rund um mich", "meiner nahe", "um mich herum", "ganz in der nahe"];
// sichtbarer Kartenausschnitt („Friedhof auf der Karte“)
const VIEW = ["im sichtbaren kartenausschnitt", "im kartenausschnitt", "im sichtbaren bereich", "im ausschnitt", "auf der karte",
  "im kartenbereich", "am bildschirm", "auf dem bildschirm"];
const ROUTE = ["entlang der route", "an der route", "auf der route", "entlang der strecke", "auf der strecke", "an der strecke",
  "entlang der tour", "auf der tour", "an der tour", "unterwegs", "auf dem weg", "am weg", "entlang des weges", "entlang", "route", "tour"];


/* ---------- Englisch: dieselben Kategorien und Satzteile ---------- */
Object.assign(WORDS, {
  water: G("water"), drinking: ["drinking_water"], fountain: ["drinking_water"], tap: ["drinking_water"], spring: ["spring"],
  supermarket: ["supermarket"], grocery: ["supermarket"], groceries: ["supermarket"], shop: ["supermarket"], store: ["supermarket"],
  shopping: ["supermarket", "bakery", "farm_shop"], bakery: ["bakery"], bread: ["bakery"], farmshop: ["farm_shop"],
  inn: ["restaurant", "guest_house"], tavern: ["restaurant", "heuriger"], eat: ["restaurant", "heuriger", "fast_food", "cafe"],
  food: ["restaurant", "heuriger", "fast_food", "cafe"], lunch: ["restaurant", "heuriger", "fast_food"], dinner: ["restaurant"],
  coffee: ["cafe"], icecream: ["ice_cream"], takeaway: ["fast_food"], fastfood: ["fast_food"], kebab: ["fast_food"],
  hut: ["alpine_hut", "wilderness_hut"], huts: ["alpine_hut", "wilderness_hut"], inns: ["restaurant", "guest_house"], cafes: ["cafe"], shops: ["supermarket"], atms: ["atm"], refuge: ["alpine_hut"], bivouac: ["wilderness_hut"], bothy: ["wilderness_hut"],
  campsite: ["camp_site"], campground: ["camp_site"], camp: ["camp_site"], tent: ["camp_site"], motorhome: ["camp_site"],
  guesthouse: ["guest_house"], hostel: ["guest_house"], room: ["guest_house", "hotel"], accommodation: G("sleep"),
  sleep: G("sleep"), stay: G("sleep"), overnight: G("sleep"),
  shelter: ["shelter"], viewpoint: ["viewpoint"], view: ["viewpoint"], lookout: ["viewpoint", "tower"], tower: ["tower"],
  peak: ["peak"], summit: ["peak"], mountain: ["peak"], picnic: ["picnic", "bbq"], barbecu: ["bbq"], bbq: ["bbq"], fireplace: ["bbq"],
  bench: ["bench"], rest: ["picnic", "bench", "shelter"], playground: ["playground"], waterfall: ["waterfall"], cave: ["cave"],
  swimming: ["swimming", "pool"], swim: ["swimming", "pool"], bathing: ["swimming"], pool: ["pool", "swimming"],
  golf: ["golf"], skilift: ["ski_lift"], football: ["football"], soccer: ["football"], tennis: ["tennis"], stadium: ["sports_centre"],
  minigolf: ["minigolf"], zoo: ["zoo"], cemetery: ["cemetery"], graveyard: ["cemetery"], school: ["school"], schools: ["school"],
  kindergarten: ["kindergarten"], nursery: ["kindergarten"], university: ["university"], college: ["university"], library: ["library"],
  townhall: ["townhall"], fire: ["fire_station"], theatre: ["theatre"], theater: ["theatre"],
  cinema: ["cinema"], movies: ["cinema"],
  toilet: ["toilets"], toilets: ["toilets"], restroom: ["toilets"], loo: ["toilets"],
  castle: ["castle"], ruin: ["castle"], fortress: ["castle"], church: ["church"], chapel: ["church"], monastery: ["church"],
  cross: ["wayside"], shrine: ["wayside"], museum: ["museum"], exhibition: ["museum"],
  sights: G("sights"), sight: ["attraction", "castle", "museum", "viewpoint"], attraction: ["attraction"],
  pharmacy: ["pharmacy"], chemist: ["chemist", "pharmacy"], doctor: ["doctors"], doctors: ["doctors"], gp: ["doctors"],
  hospital: ["hospital"], clinic: ["hospital", "doctors"], defibrillator: ["defibrillator"], aed: ["defibrillator"],
  police: ["police"], emergency: ["hospital", "doctors", "pharmacy", "defibrillator", "police", "emergency_phone"], health: G("health"),
  train: ["railway_station"], railway: ["railway_station"], stop: ["bus_stop", "tram_stop", "subway", "railway_station"],
  bus: ["bus_stop"], tram: ["tram_stop"], subway: ["subway"], underground: ["subway"], metro: ["subway"],
  gondola: ["aerialway"], chairlift: ["aerialway"], cablecar: ["aerialway"], parking: ["parking"], carpark: ["parking"],
  bicycle: ["bicycle"], charging: ["charging"], charger: ["charging"], atm: ["atm"], cash: ["atm"], cashpoint: ["atm"],
  ful: ["fuel"], petrol: ["fuel"], gas: ["fuel"],
});
Object.assign(PAIRS, {
  "drinking water": ["drinking_water"], "water tap": ["drinking_water"], "water fountain": ["drinking_water"],
  "ice cream": ["ice_cream"], "fast food": ["fast_food"], "farm shop": ["farm_shop"], "mountain hut": ["alpine_hut"],
  "alpine hut": ["alpine_hut"], "camp site": ["camp_site"], "camping site": ["camp_site"], "guest house": ["guest_house"],
  "car park": ["parking"], "parking lot": ["parking"],
  "bike parking": ["bicycle_parking"], "bicycle parking": ["bicycle_parking"], "bike rack": ["bicycle_parking"],
  "bicycle rack": ["bicycle_parking"], "bike stand": ["bicycle_parking"], "cycle parking": ["bicycle_parking"],
  "fahrrad parkplatz": ["bicycle_parking"], "rad parkplatz": ["bicycle_parking"], "bus stop": ["bus_stop"], "tram stop": ["tram_stop"],
  "train station": ["railway_station"], "railway station": ["railway_station"], "cable car": ["aerialway"], "ski lift": ["ski_lift", "aerialway"],
  "golf course": ["golf"], "football pitch": ["football"], "soccer field": ["football"], "tennis court": ["tennis"],
  "sports centre": ["sports_centre"], "sports center": ["sports_centre"], "theme park": ["theme_park"], "amusement park": ["theme_park"],
  "town hall": ["townhall"], "city hall": ["townhall"], "post office": ["post_office"], "fire station": ["fire_station"],
  "swimming pool": ["pool"], "mini golf": ["minigolf"],
  "first aid": ["defibrillator", "hospital"], "petrol station": ["fuel"], "gas station": ["fuel"], "charging station": ["charging"],
  "bike shop": ["bicycle"], "bike repair": ["bicycle"], "view point": ["viewpoint"], "picnic site": ["picnic"],
  "public toilet": ["toilets"], "public toilets": ["toilets"], "public transport": ["bus_stop", "tram_stop", "subway", "railway_station"],
});
Object.assign(ROUTE_WORDS, {
  hiking: "hike", hike: "hike", hikes: "hike", walking: "hike", walks: "hike", footpaths: "hike",
  cycling: "bike", cycleway: "bike", cycleways: "bike", biking: "bike",
});
Object.assign(ROUTE_PAIRS, {
  "hiking trail": "hike", "hiking trails": "hike", "hiking route": "hike", "hiking routes": "hike", "walking routes": "hike",
  "cycle route": "bike", "cycle routes": "bike", "bike route": "bike", "bike routes": "bike", "cycling routes": "bike",
  "mtb trails": "mtb", "mountain bike trails": "mtb", "mountain bike": "mtb",
});
for (const w of ("a the is are where find show me all any some i need want please good nice open now today free public or and with for what something there is are can get "
  + "looking look").split(" ")) STOP.add(w);
for (const w of ["nearest", "closest", "next"]) NEAREST.add(w);
LINK_NEAR.push("close to", "near to", "near", "around", "next to", "by", "from", "towards");
LINK_IN.push("inside", "of");
LINK_SOFT.push("on the", "on", "at the", "at", "below", "above", "behind");
ME.unshift("near me", "close to me", "around me", "nearby", "near here", "around here", "close by", "here");
VIEW.unshift("in the map view", "in map view", "in the current view", "in the visible area", "on the map", "on screen", "in view");
ROUTE.unshift("along the route", "on the route", "along my route", "along the way", "on the way", "along the tour", "on the tour", "along");

const PLACE_KINDS = new Set(["city", "town", "village", "suburb", "quarter", "neighbourhood", "hamlet", "isolated_dwelling", "locality"]);
export function isPlaceKind(k) { return PLACE_KINDS.has(k); }

function singular(t) {
  const out = [t];
  for (const suf of ["en", "n", "e", "s", "er", "eien", "n", "es"]) if (t.length > suf.length + 3 && t.endsWith(suf)) out.push(t.slice(0, -suf.length));
  if (t.endsWith("eien")) out.push(t.slice(0, -2));        // Bäckereien → backerei
  if (t.endsWith("ies") && t.length > 5) out.push(t.slice(0, -3) + "y");   // englisch: facilities → facility
  return out;
}

function lookup(t) {
  if (Object.prototype.hasOwnProperty.call(WORDS, t)) return WORDS[t];
  for (const s of singular(t)) if (WORDS[s]) return WORDS[s];
  return undefined;
}

/* Satz → Liste von Wörtern; Zahlen mit Komma bleiben eine Zahl („2,5 km“) */
function tokenize(text) {
  const t = String(text || "").replace(/(\d)[,.](\d)/g, "$1d$2").replace(/(\d)\s*(km|m)\b/gi, "$1 $2");
  return fold(t).split(" ").filter(Boolean);
}
const num = s => parseFloat(String(s).replace("d", "."));

/* Folge von Wörtern an Stelle i? → Länge, sonst 0 */
function phraseAt(tokens, i, phrase) {
  const p = phrase.split(" ");
  for (let k = 0; k < p.length; k++) if (tokens[i + k] !== p[k]) return 0;
  return p.length;
}

export function parseQuery(text) {
  let tok = tokenize(text);
  if (!tok.length) return null;
  const out = { cats: [], words: [], anchor: null, mode: null, radius: null, eleMin: null, eleMax: null, nearest: false, name: "" };

  // 1. Zahlen: Umkreis („5 km“, „im Umkreis von 500 m“) und Höhe („über 2000 m“)
  const keep = [];
  for (let i = 0; i < tok.length; i++) {
    const t = tok[i];
    if (/^\d+(d\d+)?$/.test(t)) {
      const v = num(t), unit = tok[i + 1];
      const prev = tok[i - 1], prev2 = tok[i - 2];
      const cmpUp = ["uber", "ab", "hoher", "mindestens", "min", "above", "over"].includes(prev) || (prev === "als" && prev2 === "hoher")
        || (prev === "than" && prev2 === "higher") || (prev === "least" && prev2 === "at");
      const cmpDown = ["unter", "bis", "niedriger", "hochstens", "max", "below", "under"].includes(prev) || (prev === "als" && prev2 === "niedriger")
        || (prev === "than" && prev2 === "lower") || (prev === "most" && prev2 === "at");
      const isKm = /^(km|kilometer|kilometers|kilometres)$/.test(unit || ""), isM = /^(m|meter|meters|metres|hm)$/.test(unit || "");
      if (isKm) { out.radius = v; out.mode = "fixed"; i++; continue; }
      if ((cmpUp || cmpDown) && (isM || !isKm && v >= 300)) {
        if (cmpUp) out.eleMin = v; else out.eleMax = v;
        if (isM) i++;
        if (keep.length && ["uber", "ab", "hoher", "mindestens", "min", "unter", "bis", "niedriger", "hochstens", "max", "above", "over", "below", "under"].includes(keep[keep.length - 1])) keep.pop();
        if (keep.length && (keep[keep.length - 1] === "als" || keep[keep.length - 1] === "than")) { keep.pop(); keep.pop(); }
        if (keep.length && (keep[keep.length - 1] === "least" || keep[keep.length - 1] === "most") && keep[keep.length - 2] === "at") { keep.pop(); keep.pop(); }
        continue;
      }
      if (isM && unit !== "hm") { out.radius = v / 1000; out.mode = "fixed"; i++; continue; }
    }
    keep.push(t);
  }
  tok = keep;
  // „im Umkreis von“, „innerhalb von“ nur Füllwörter, wenn ein Umkreis da ist
  if (out.radius != null) {
    tok = tok.filter((t, i) => !(t === "umkreis" || (t === "von" && tok[i - 1] === "umkreis") || (["im", "in", "innerhalb"].includes(t) && tok[i + 1] === "umkreis")));
    const a = tok.join(" ").replace(/\b(im umkreis|innerhalb|umkreis|within a radius of|within|radius of|radius)\b/g, " ").trim();
    tok = a ? a.split(" ").filter(Boolean) : [];
  }

  // 2. Wo: Route, ich, oder Verbindungswort + Ort
  const s = tok.join(" ");
  for (const p of ROUTE) {
    const re = new RegExp(`(^| )${p}( |$)`);
    if (re.test(s) && (p !== "route" && p !== "tour" || tok.length > 1)) {
      out.anchor = { type: "route" };
      tok = s.replace(re, " ").trim().split(" ").filter(t => t && t !== "der" && t !== "die" && t !== "meiner" && t !== "meine");
      break;
    }
  }
  if (!out.anchor) {
    for (const p of VIEW) {
      const re = new RegExp(`(^| )${p}$`);      // am Ende: „Friedhof im Kartenausschnitt“
      if (re.test(s)) { out.anchor = { type: "view" }; tok = s.replace(re, "").trim().split(" ").filter(Boolean); break; }
    }
  }
  if (!out.anchor) {
    for (const p of ME) {
      const re = new RegExp(`(^| )${p}$`);      // am Ende: „Apotheke in meiner Nähe“
      if (re.test(s)) { out.anchor = { type: "me" }; tok = s.replace(re, "").trim().split(" ").filter(Boolean); break; }
    }
  }
  let placeTok = null, softPrep = null;
  if (!out.anchor) {
    // erstes Verbindungswort nach mindestens einem Wort: davor Kategorie, danach Ort.
    // „am“, „auf dem“ … nur, wenn es kein eindeutiges Verbindungswort gibt
    // („Gasthaus zur Post in Liezen“ → in Liezen)
    const passes = [[[LINK_NEAR, "near"], [LINK_IN, "in"]], [[LINK_SOFT, "near"]]];
    outer: for (const lists of passes) {
      for (let i = 1; i < tok.length; i++) {
        for (const [list, mode] of lists) {
          for (const p of list) {
            const n = phraseAt(tok, i, p);
            if (n && i + n < tok.length) {
              placeTok = tok.slice(i + n);
              tok = tok.slice(0, i);
              if (!out.mode) out.mode = mode;
              if (list === LINK_SOFT) softPrep = p;
              break outer;
            }
          }
        }
      }
    }
  }

  // 3. Kategorien
  const rest = [];
  for (let i = 0; i < tok.length; i++) {
    const t = tok[i];
    const pair = tok[i + 1] != null ? PAIRS[`${t} ${tok[i + 1]}`] : null;
    const tri = tok[i + 2] != null ? PAIRS[`${t} ${tok[i + 1]} ${tok[i + 2]}`] : null;
    const rpair = tok[i + 1] != null ? ROUTE_PAIRS[`${t} ${tok[i + 1]}`] : null;
    if (rpair) { out.rtype = rpair; i++; continue; }
    if (ROUTE_WORDS[t]) { out.rtype = ROUTE_WORDS[t]; continue; }
    if (tri) { out.cats.push(...tri); i += 2; continue; }
    if (pair) { out.cats.push(...pair); i++; continue; }
    if (NEAREST.has(t)) { out.nearest = true; continue; }
    if (STOP.has(t)) continue;
    const c = lookup(t);
    if (c) { out.cats.push(...c); out.words.push(t); continue; }
    rest.push(t);
  }
  out.cats = [...new Set(out.cats)].filter(id => POI_CATS[id]);

  // Wanderwege, Radwege, MTB-Strecken (um einen Ort, mich oder die Kartenmitte)
  if (out.rtype) {
    out.cats = [];
    if (placeTok) out.anchor = { type: "place", text: placeTok.join(" ") };
    else if (!out.anchor && rest.length) out.anchor = { type: "place", text: rest.join(" ") };
    if (!out.anchor || out.anchor.type === "route") out.anchor = { type: out.nearest || out.mode === "near" ? "me" : "center" };
    out.mode = out.radius != null ? "fixed" : "near";
    out.label = ROUTE_TYPES[out.rtype].label; out.emoji = ROUTE_TYPES[out.rtype].emoji;
    return out;
  }

  // ohne Kategorie: nur „Name + Verbindungswort + Ort“ (z. B. „Billa in Liezen“)
  if (!out.cats.length) {
    if (!placeTok || !rest.length || softPrep) return null;     // „Haus am See“ ist ein Name
    out.name = rest.join(" ");
    out.anchor = { type: "place", text: placeTok.join(" ") };
    out.mode = out.mode === "in" ? "in" : (out.mode || "near");
    if (out.radius != null) out.mode = "fixed";
    return finish(out, text);
  }

  if (placeTok) out.anchor = { type: "place", text: placeTok.join(" "), ...(softPrep ? { soft: true, prep: softPrep } : {}) };
  else if (!out.anchor && rest.length) {
    // „Apotheke Liezen“: übrige Wörter sind Ort oder Name (wird beim Suchen entschieden)
    out.anchor = { type: "place", text: rest.join(" "), guess: true };
    out.mode = out.mode || "in";
  }
  if (!out.anchor) out.anchor = { type: out.nearest || out.mode === "near" ? "me" : "center" };
  if (out.anchor.type === "place" && !out.anchor.guess && rest.length) out.name = rest.join(" ");
  if (out.radius != null) out.mode = "fixed";
  if (!out.mode) out.mode = "near";
  return finish(out, text);
}

function finish(out, text = "") {
  if (out.cats.length === 1) {
    const c = POI_CATS[out.cats[0]];
    out.label = c.label; out.emoji = c.emoji;
  } else if (out.cats.length && out.words.length === 1) {
    // ein Wort für mehrere Arten („Essen“, „Übernachten“, „Notfall“): so wie getippt
    const w = String(text).split(/\s+/).find(x => fold(x) === out.words[0]) || out.words[0];
    out.label = w.charAt(0).toUpperCase() + w.slice(1);
    out.emoji = POI_CATS[out.cats[0]].emoji;
  } else if (out.cats.length) {
    const groups = [...new Set(out.cats.map(id => POI_CATS[id].group))];
    const g = groups.length === 1 && G(groups[0]).every(id => out.cats.includes(id)) ? POI_GROUPS[groups[0]] : null;
    out.label = g ? g.label : out.cats.slice(0, 3).map(id => POI_CATS[id].label).join(", ") + (out.cats.length > 3 ? " …" : "");
    out.emoji = POI_CATS[out.cats[0]].emoji;
  } else {
    out.label = out.name; out.emoji = "🔎";
  }
  return out;
}
