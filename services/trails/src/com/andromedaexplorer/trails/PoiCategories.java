package com.andromedaexplorer.trails;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * POI-Kategorien — dieselben Regeln wie die Umgebungssuche der Website
 * (www/scripts/nav/constants.js, POI_CATEGORIES). Bei Änderungen beide
 * Stellen anpassen, dazu die Anzeige in app/src/core/poicats.js und den
 * osmium-Filter POI_FILTER in services/map-packager.py.
 *
 * match:   Liste von Tag-Kombinationen (ODER); in einer Kombination
 *          müssen alle Tags passen (UND); "a|b" = einer dieser Werte,
 *          "*" = Tag muss vorhanden sein, "~x" = Wert enthält x (ohne Groß/klein)
 * exclude: Tags, die ein Objekt ausschließen
 * minzoom: ab welcher Zoomstufe der Punkt in der Karte steht
 * merge:   Punkte dieser Art im Umkreis (Meter) zu einem zusammenfassen,
 *          wenn einer keinen Namen hat oder beide gleich heißen
 *          (mehrere Plätze eines Tennisvereins, Gebäude einer Schule)
 */
final class PoiCategories {

    static final class Cat {
        final String id;
        final int minzoom, priority;
        int mergeM = 0;
        final List<Map<String, String>> match = new ArrayList<>();
        final Map<String, String> exclude = new HashMap<>();

        Cat(String id, int minzoom, int priority) {
            this.id = id;
            this.minzoom = minzoom;
            this.priority = priority;
        }

        Cat m(String... kv) {
            Map<String, String> c = new HashMap<>();
            for (int i = 0; i + 1 < kv.length; i += 2) c.put(kv[i], kv[i + 1]);
            match.add(c);
            return this;
        }

        Cat x(String... kv) {
            for (int i = 0; i + 1 < kv.length; i += 2) exclude.put(kv[i], kv[i + 1]);
            return this;
        }

        Cat merge(int meters) {
            mergeM = meters;
            return this;
        }
    }

    static final String NOT_PUBLIC = "private|no";
    /** Skilifte (Linien): als Punkt an der Talstation, siehe OsmRoutes.readPois */
    static final String LIFTS = "chair_lift|drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet|mixed_lift";
    static final List<Cat> ALL = new ArrayList<>();

    private static Cat c(String id, int minzoom, int priority) {
        Cat cat = new Cat(id, minzoom, priority);
        ALL.add(cat);
        return cat;
    }

    static {
        // --- Wasser ---
        c("drinking_water", 13, 30)
                .m("amenity", "drinking_water")
                .m("amenity", "water_point|fountain", "drinking_water", "yes|treated")
                .m("man_made", "water_tap|water_well", "drinking_water", "yes|treated")
                .m("natural", "spring", "drinking_water", "yes|treated")
                .x("access", NOT_PUBLIC, "drinking_water", "no");
        c("spring", 13, 35).m("natural", "spring").x("access", NOT_PUBLIC);
        // --- Essen & Einkaufen ---
        c("supermarket", 13, 40).m("shop", "supermarket|convenience|general");
        c("bakery", 14, 60).m("shop", "bakery|pastry");
        c("farm_shop", 14, 65).m("shop", "farm");
        // Heuriger/Buschenschank vor dem Gasthaus („~“ = Wert enthält)
        c("heuriger", 14, 50).m("amenity", "restaurant|pub|biergarten|bar", "cuisine", "~heurig|~buschen")
                .m("amenity", "restaurant|pub|biergarten|bar", "name", "~Heurig|~Buschensch");
        c("restaurant", 14, 50).m("amenity", "restaurant|pub|biergarten");
        c("ice_cream", 14, 62).m("amenity", "ice_cream").m("shop", "ice_cream");
        c("cafe", 14, 60).m("amenity", "cafe");
        c("fast_food", 14, 70).m("amenity", "fast_food");
        // --- Übernachten ---
        // Hütten gleichwertig mit mittelhohen Gipfeln (Gipfel: Rang nach Höhe, siehe TrailTiler)
        c("alpine_hut", 12, 22).m("tourism", "alpine_hut");     // Gipfel sind wichtiger (pr 4–16)
        c("wilderness_hut", 13, 25).m("tourism", "wilderness_hut").m("amenity", "shelter", "shelter_type", "basic_hut")
                .x("access", NOT_PUBLIC);
        c("camp_site", 12, 20).m("tourism", "camp_site|caravan_site").x("access", NOT_PUBLIC);
        c("hotel", 14, 55).m("tourism", "hotel|motel");
        c("guest_house", 14, 56).m("tourism", "guest_house|hostel|chalet");
        c("apartment", 14, 80).m("tourism", "apartment");
        // --- Unterwegs ---
        c("shelter", 13, 25).m("amenity", "shelter")
                .x("access", NOT_PUBLIC, "shelter_type", "public_transport|changing_rooms");
        // Aussichtsturm vor Aussichtspunkt (Türme sind oft auch tourism=viewpoint)
        c("tower", 13, 24).m("man_made", "tower", "tower:type", "observation")
                .m("tourism", "viewpoint", "man_made", "tower").x("access", NOT_PUBLIC);
        c("viewpoint", 13, 30).m("tourism", "viewpoint");
        c("peak", 12, 16).m("natural", "peak|volcano");
        c("bbq", 14, 55).m("amenity", "bbq").m("leisure", "firepit").x("access", NOT_PUBLIC);
        c("picnic", 14, 70).m("tourism", "picnic_site").m("leisure", "picnic_table").x("access", NOT_PUBLIC);
        c("bench", 14, 92).m("amenity", "bench").x("access", NOT_PUBLIC);
        c("playground", 14, 80).m("leisure", "playground").x("access", NOT_PUBLIC);
        c("waterfall", 13, 35).m("waterway", "waterfall").m("natural", "waterfall");
        c("cave", 13, 45).m("natural", "cave_entrance").x("access", NOT_PUBLIC);
        c("swimming", 13, 45).m("leisure", "swimming_area|bathing_place|beach_resort").m("amenity", "public_bath")
                .x("access", NOT_PUBLIC);
        c("toilets", 14, 60).m("amenity", "toilets").x("access", NOT_PUBLIC);
        // --- Sehenswertes ---
        c("castle", 13, 30).m("historic", "castle|fort|ruins");
        c("church", 14, 60).m("amenity", "place_of_worship");
        c("wayside", 14, 85).m("historic", "wayside_cross|wayside_shrine").m("man_made", "cross");
        c("museum", 14, 45).m("tourism", "museum");
        c("attraction", 14, 50).m("tourism", "attraction");
        // --- Gesundheit & Notfall ---
        c("pharmacy", 14, 50).m("amenity", "pharmacy").m("healthcare", "pharmacy");
        c("doctors", 14, 60).m("amenity", "doctors|clinic").m("healthcare", "doctor|clinic");
        c("hospital", 13, 40).m("amenity", "hospital").m("healthcare", "hospital");
        c("defibrillator", 14, 65).m("emergency", "defibrillator").x("access", NOT_PUBLIC);
        c("chemist", 14, 75).m("shop", "chemist");
        c("police", 14, 70).m("amenity", "police");
        c("emergency_phone", 14, 60).m("emergency", "phone");
        // --- Verkehr & Service ---
        c("railway_station", 12, 15).m("railway", "station|halt").m("public_transport", "station", "train", "yes")
                .x("station", "subway|funicular", "usage", "industrial");
        c("subway", 13, 25).m("railway", "station|halt", "station", "subway").m("public_transport", "station", "subway", "yes");
        c("tram_stop", 14, 60).m("railway", "tram_stop");
        c("bus_stop", 14, 70).m("highway", "bus_stop").m("amenity", "bus_station");
        c("aerialway", 12, 20).m("aerialway", "station").m("railway", "station", "station", "funicular");
        c("parking", 14, 70).m("amenity", "parking").x("access", "private|no|customers|permit|delivery");
        c("bicycle_parking", 14, 85).m("amenity", "bicycle_parking").x("access", "private|no|customers|permit|delivery");
        c("bicycle", 14, 60).m("shop", "bicycle").m("amenity", "bicycle_repair_station");
        c("charging", 14, 70).m("amenity", "charging_station", "bicycle", "yes").x("access", NOT_PUBLIC);
        c("atm", 14, 75).m("amenity", "atm").m("amenity", "bank", "atm", "yes");
        c("fuel", 14, 65).m("amenity", "fuel");
        // --- Sport & Freizeit (nicht in der Website-Umgebungssuche) ---
        // Schwimmbad: benannte Becken, Bäder und Sportanlagen mit Schwimmen;
        // unbenannte swimming_pool sind fast immer private Gartenpools
        c("pool", 14, 45).m("leisure", "water_park").m("leisure", "sports_centre", "sport", "~swimming")
                .m("leisure", "swimming_pool", "name", "*").x("access", "private|no|customers").merge(200);
        c("golf", 13, 40).m("leisure", "golf_course").x("access", NOT_PUBLIC).merge(300);
        c("ski_lift", 13, 35).m("aerialway", LIFTS);
        c("zoo", 13, 40).m("tourism", "zoo");
        c("theme_park", 13, 40).m("tourism", "theme_park");
        c("football", 14, 65).m("leisure", "pitch", "sport", "soccer|~soccer;|~;soccer").x("access", NOT_PUBLIC).merge(150);
        c("tennis", 14, 70).m("leisure", "pitch", "sport", "tennis").x("access", NOT_PUBLIC).merge(150);
        c("sports_centre", 14, 60).m("leisure", "sports_centre|stadium").x("access", NOT_PUBLIC).merge(150);
        c("minigolf", 14, 70).m("leisure", "miniature_golf").x("access", NOT_PUBLIC);
        // --- Öffentliches ---
        c("cemetery", 14, 55).m("landuse", "cemetery").m("amenity", "grave_yard").merge(150);
        c("school", 14, 55).m("amenity", "school").merge(150);
        c("kindergarten", 14, 70).m("amenity", "kindergarten").merge(100);
        c("university", 13, 45).m("amenity", "university|college").merge(300);
        c("library", 14, 60).m("amenity", "library");
        c("townhall", 14, 55).m("amenity", "townhall");
        c("post_office", 14, 65).m("amenity", "post_office");
        c("fire_station", 14, 70).m("amenity", "fire_station");
        c("theatre", 14, 55).m("amenity", "theatre");
        c("cinema", 14, 55).m("amenity", "cinema");
    }

    // ------------------------------------------------------------------ Zusatzangaben
    // Nur das Wichtigste und nur, wo es etwas bringt (die Karten sollen klein bleiben):
    // oh = Öffnungszeiten, ph = Telefon, web = Website, fee = gebührenpflichtig (1/0)
    static final java.util.Set<String> OH_PH_WEB = new java.util.HashSet<>(Arrays.asList(
            "restaurant", "heuriger", "cafe", "ice_cream", "fast_food", "alpine_hut", "camp_site",
            "supermarket", "bakery", "farm_shop", "bicycle", "chemist", "pharmacy", "doctors",
            "museum", "zoo", "theme_park", "attraction", "castle", "pool", "minigolf", "aerialway"));
    static final java.util.Set<String> PH_WEB = new java.util.HashSet<>(Arrays.asList(
            "hotel", "guest_house", "apartment", "hospital"));
    static final java.util.Set<String> OH = new java.util.HashSet<>(Arrays.asList(
            "fuel", "post_office", "library", "tower"));
    static final java.util.Set<String> FEE = new java.util.HashSet<>(Arrays.asList("parking", "toilets"));

    /** Zusatzangaben als Schlüssel/Wert-Folge für die Kachel (leer, wenn nichts da ist) */
    static List<Object> extras(Cat c, Map<String, String> t) {
        List<Object> out = new ArrayList<>();
        boolean all = OH_PH_WEB.contains(c.id), pw = all || PH_WEB.contains(c.id), oh = all || OH.contains(c.id);
        if (oh) {
            String v = clean(t.get("opening_hours"), 160);
            if (v != null) { out.add("oh"); out.add(v); }
        }
        if (pw) {
            // bis zu drei Nummern (phone, contact:phone, contact:mobile, je auch mit „;“)
            java.util.LinkedHashMap<String, String> nums = new java.util.LinkedHashMap<>();
            for (String k : new String[] { "phone", "contact:phone", "contact:mobile", "mobile" }) {
                String v = t.get(k);
                if (v == null) continue;
                for (String n : v.split(";")) {
                    n = n.trim();
                    String digits = n.replaceAll("[^0-9]", "");
                    if (digits.length() >= 5 && n.length() <= 30 && nums.size() < 3) nums.putIfAbsent(digits, n);
                }
            }
            if (!nums.isEmpty()) { out.add("ph"); out.add(String.join(";", nums.values())); }
            String web = first(t.get("website"), t.get("contact:website"), t.get("url"));
            if (web != null) {
                web = web.split(";")[0].trim();
                if (!web.matches("(?i)https?://.*")) web = "https://" + web;
                if (web.length() <= 200 && !web.contains(" ")) { out.add("web"); out.add(web); }
            }
        }
        if (FEE.contains(c.id)) {
            String f = first(t.get("fee"), t.get("parking:fee"));
            if (f != null) {
                f = f.trim().toLowerCase(java.util.Locale.ROOT);
                if (f.equals("no")) { out.add("fee"); out.add(0); }
                else if (!f.equals("unknown") && !f.isEmpty()) { out.add("fee"); out.add(1); }   // yes, Zeiten, Beträge
            }
        }
        // ms = Höchstparkdauer wie eingetragen („2 hours“, „30“), „no“ = unbegrenzt
        if (c.id.equals("parking")) {
            String m = clean(first(t.get("maxstay"), t.get("parking:maxstay")), 40);
            if (m != null && !m.equalsIgnoreCase("unknown")) {
                String l = m.toLowerCase(java.util.Locale.ROOT);
                out.add("ms"); out.add(l.equals("no") || l.equals("none") || l.equals("unlimited") ? "no" : m);
            }
        }
        // sp = Fachrichtung (healthcare:speciality, mehrere mit „;“)
        if (c.id.equals("doctors")) {
            String sp = clean(first(t.get("healthcare:speciality"), t.get("doctors")), 80);
            if (sp != null) { out.add("sp"); out.add(sp); }
        }
        // rel = Religion bei Gotteshäusern (Symbol und Bezeichnung), „none“ ohne Angabe
        if (c.id.equals("church")) { out.add("rel"); out.add(religion(t)); }
        return out;
    }

    /** Kennzeichen für die Trefferliste (Suchdatei Spalte 9): „f:“ + Gebühr 1/0/- + „t“ bei Höchstparkdauer,
     *  bei Ärzten „s:“ + Fachrichtung, bei Gotteshäusern „r:“ + Religion, null ohne Angaben */
    /** Religion klein geschrieben (erster Wert), „none“ ohne Angabe */
    static String religion(Map<String, String> t) {
        String r = clean(t.get("religion"), 30);
        if (r == null) return "none";
        r = r.split(";")[0].trim().toLowerCase(java.util.Locale.ROOT).replaceAll("[^a-z_]", "");
        return r.isEmpty() ? "none" : r;
    }

    static String searchFlag(Cat c, Map<String, String> t) {
        // Gotteshäuser: „r:“ + Religion (Symbol und Bezeichnung in der Trefferliste)
        if (c.id.equals("church")) return "r:" + religion(t);
        // Ärzte: „s:“ + Fachrichtung (Symbol und Hervorhebung der Allgemeinmedizin in der Trefferliste)
        if (c.id.equals("doctors")) {
            String sp = clean(first(t.get("healthcare:speciality"), t.get("doctors")), 80);
            if (sp == null) return null;
            sp = sp.toLowerCase(java.util.Locale.ROOT).replaceAll("[\\t\\n\\r|]", " ").trim();
            return sp.isEmpty() ? null : "s:" + sp;
        }
        if (!FEE.contains(c.id)) return null;
        List<Object> x = extras(c, t);
        int i = x.indexOf("fee"), j = x.indexOf("ms");
        String fee = i < 0 ? "-" : String.valueOf(x.get(i + 1));
        boolean lim = j >= 0 && !"no".equals(x.get(j + 1));
        if (i < 0 && !lim) return null;
        return "f:" + fee + (lim ? "t" : "");
    }

    private static String first(String... v) {
        for (String s : v) if (s != null && !s.trim().isEmpty()) return s;
        return null;
    }

    private static String clean(String v, int max) {
        if (v == null) return null;
        v = v.trim().replaceAll("\\s+", " ");
        return v.isEmpty() || v.length() > max ? null : v;
    }

    static boolean isLift(Map<String, String> tags) {
        return valueMatches(LIFTS, tags.get("aerialway"));
    }

    /** Einzelnes Becken (auch mit Name wie „Sportbecken“): gehört meist zu einem Bad daneben */
    static boolean isPart(Map<String, String> tags) {
        return "swimming_pool".equals(tags.get("leisure"));
    }

    /** Punkte derselben Art nahe beieinander zusammenfassen (Kategorien mit merge).
     *  Benannte zuerst, damit der Name bleibt; ein weiterer mit anderem Namen bleibt eigenständig. */
    static List<OsmRoutes.Poi> mergeNearby(List<OsmRoutes.Poi> in) {
        List<OsmRoutes.Poi> out = new ArrayList<>(in.size());
        Map<String, List<double[]>> kept = new HashMap<>();      // Kategorie → [lon, lat, Namens-Hash]
        // Reihenfolge: benannte Anlagen, dann benannte Becken in Bädern, dann unbenannte
        List<OsmRoutes.Poi> weak = new ArrayList<>(), later = new ArrayList<>();
        for (int pass = 0; pass < 3; pass++) {
            for (OsmRoutes.Poi p : pass == 0 ? in : pass == 1 ? weak : later) {
                Cat c = classify(p.tags);
                if (c == null || c.mergeM <= 0) { if (pass == 0) out.add(p); continue; }
                String name = p.tags.getOrDefault("name", "");
                if (pass == 0 && name.isEmpty()) { later.add(p); continue; }
                if (pass == 0 && isPart(p.tags)) { weak.add(p); continue; }
                List<double[]> l = kept.computeIfAbsent(c.id, k -> new ArrayList<>());
                double cos = Math.cos(Math.toRadians(p.lat)), r = c.mergeM / 111320.0;
                boolean any = name.isEmpty() || pass == 1;     // Teil einer Anlage: jeder Nachbar zählt
                boolean dup = false;
                for (double[] q : l) {
                    double dx = (q[0] - p.lon) * cos, dy = q[1] - p.lat;
                    if (dx * dx + dy * dy < r * r && (any || q[2] == name.hashCode())) { dup = true; break; }
                }
                if (dup) continue;
                l.add(new double[] { p.lon, p.lat, name.hashCode() });
                out.add(p);
            }
        }
        return out;
    }

    static boolean valueMatches(String want, String have) {
        if (have == null) return false;
        if ("*".equals(want)) return true;
        if (want.indexOf('|') < 0 && want.indexOf('~') < 0) return want.equals(have);
        String lower = null;
        for (String alt : want.split("\\|")) {
            if (alt.startsWith("~")) {
                if (lower == null) lower = have.toLowerCase(java.util.Locale.ROOT);
                if (lower.contains(alt.substring(1).toLowerCase(java.util.Locale.ROOT))) return true;
            } else if (alt.equals(have)) return true;
        }
        return false;
    }

    static boolean matches(Cat c, Map<String, String> tags) {
        for (Map.Entry<String, String> e : c.exclude.entrySet()) {
            if (valueMatches(e.getValue(), tags.get(e.getKey()))) return false;
        }
        for (Map<String, String> combo : c.match) {
            boolean ok = true;
            for (Map.Entry<String, String> e : combo.entrySet()) {
                if (!valueMatches(e.getValue(), tags.get(e.getKey()))) { ok = false; break; }
            }
            if (ok) return true;
        }
        return false;
    }

    /** erste passende Kategorie (Reihenfolge wie auf der Website) oder null */
    static Cat classify(Map<String, String> tags) {
        for (Cat c : ALL) if (matches(c, tags)) return c;
        return null;
    }
}
