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
 */
final class PoiCategories {

    static final class Cat {
        final String id;
        final int minzoom, priority;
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
    }

    static final String NOT_PUBLIC = "private|no";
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
        c("bicycle", 14, 60).m("shop", "bicycle").m("amenity", "bicycle_repair_station");
        c("charging", 14, 70).m("amenity", "charging_station", "bicycle", "yes").x("access", NOT_PUBLIC);
        c("atm", 14, 75).m("amenity", "atm").m("amenity", "bank", "atm", "yes");
        c("fuel", 14, 65).m("amenity", "fuel");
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
