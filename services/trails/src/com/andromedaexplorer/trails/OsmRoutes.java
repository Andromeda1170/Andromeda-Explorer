package com.andromedaexplorer.trails;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPInputStream;

/**
 * Wander-, Rad- und MTB-Routen aus OpenStreetMap, im OPL-Textformat von
 * osmium (https://osmcode.org/opl-file-format/):
 *
 *   rels.opl   Routen-Relationen:  r123 v1 … Troute=hiking,ref=601,… Mw1@,w2@
 *   ways.opl   Wege mit Koordinaten (osmium add-locations-to-ways):
 *              w1 v1 … Thighway=path Nn5x15.1y47.2,n6x15.2y47.3
 *
 * Beide Dateien dürfen gzip-komprimiert sein (Endung .gz).
 */
final class OsmRoutes {

    static final class Route {
        String type;          // hike | bike | mtb
        int net;              // 4 international … 1 lokal
        String ref = "", name = "", osmc = "", colour = "";
        long id;
        // Ausdehnung aller Wege der Route (auch außerhalb des Gebiets)
        double minx = 999, miny = 999, maxx = -999, maxy = -999;
        double len;           // Länge aller Wege in Metern (für die Suche)
        boolean hasBox() { return maxx >= minx; }
    }

    static final class Way {
        long id;
        double[] lon, lat;
        List<Route> routes;
    }

    final Map<Long, List<Route>> byWay = new HashMap<>();
    int relations;

    /** Routen-Relationen lesen und ihren Wegen zuordnen */
    void readRelations(File f) throws IOException {
        try (BufferedReader r = open(f)) {
            String line;
            while ((line = r.readLine()) != null) {
                if (line.isEmpty() || line.charAt(0) != 'r') continue;
                Map<String, String> tags = null;
                String members = null;
                long id = 0;
                String[] parts = line.split(" ");
                id = parseLong(parts[0].substring(1));
                for (String p : parts) {
                    if (p.isEmpty()) continue;
                    if (p.charAt(0) == 'T') tags = parseTags(p.substring(1));
                    else if (p.charAt(0) == 'M') members = p.substring(1);
                }
                if (tags == null || members == null) continue;
                Route rt = classify(tags);
                if (rt == null) continue;
                rt.id = id;
                relations++;
                for (String m : members.split(",")) {
                    if (m.length() < 2 || m.charAt(0) != 'w') continue;
                    int at = m.indexOf('@');
                    long wid = parseLong(at < 0 ? m.substring(1) : m.substring(1, at));
                    byWay.computeIfAbsent(wid, k -> new ArrayList<>(2)).add(rt);
                }
            }
        }
    }

    static Route classify(Map<String, String> t) {
        if (!"route".equals(t.get("type"))) return null;
        String route = t.getOrDefault("route", "");
        if ("proposed".equals(t.get("state")) || t.containsKey("proposed")) return null;
        Route r = new Route();
        switch (route) {
            case "hiking": case "foot": r.type = "hike"; break;
            case "bicycle": r.type = "bike"; break;
            case "mtb": r.type = "mtb"; break;
            default: return null;
        }
        String net = t.getOrDefault("network", "");
        switch (net) {
            case "iwn": case "icn": r.net = 4; break;
            case "nwn": case "ncn": r.net = 3; break;
            case "rwn": case "rcn": r.net = 2; break;
            default: r.net = 1; break;
        }
        r.ref = clip(t.getOrDefault("ref", ""), 16);
        r.name = clip(SearchIndex.displayName(t), 80);   // Name vor Ort, lateinisch
        r.osmc = clip(t.getOrDefault("osmc:symbol", ""), 60);
        r.colour = clip(t.getOrDefault("colour", ""), 20);
        return r;
    }

    /** Wege lesen, die zu einer Route gehören und das Gebiet berühren */
    void readWays(File f, double w, double s, double e, double n, java.util.function.Consumer<Way> out) throws IOException {
        try (BufferedReader r = open(f)) {
            String line;
            while ((line = r.readLine()) != null) {
                if (line.isEmpty() || line.charAt(0) != 'w') continue;
                int sp = line.indexOf(' ');
                long id = parseLong(sp < 0 ? line.substring(1) : line.substring(1, sp));
                List<Route> routes = byWay.get(id);
                if (routes == null) continue;
                int ni = line.indexOf(" N");
                if (ni < 0) continue;
                int end = line.indexOf(' ', ni + 2);
                String nodes = end < 0 ? line.substring(ni + 2) : line.substring(ni + 2, end);
                String[] refs = nodes.split(",");
                double[] lon = new double[refs.length], lat = new double[refs.length];
                int k = 0;
                double minx = 999, maxx = -999, miny = 999, maxy = -999;
                for (String ref : refs) {
                    int xi = ref.indexOf('x'), yi = ref.indexOf('y');
                    if (xi < 0 || yi < xi + 1 || yi == ref.length() - 1) continue;   // Knoten ohne Ort
                    try {
                        double x = Double.parseDouble(ref.substring(xi + 1, yi));
                        double y = Double.parseDouble(ref.substring(yi + 1));
                        lon[k] = x;
                        lat[k++] = y;
                        minx = Math.min(minx, x); maxx = Math.max(maxx, x);
                        miny = Math.min(miny, y); maxy = Math.max(maxy, y);
                    } catch (NumberFormatException ex) {
                        // ungültige Koordinate überspringen
                    }
                }
                double wl = 0;
                for (int i = 1; i < k; i++) {
                    double dLat = Math.toRadians(lat[i] - lat[i - 1]), dLon = Math.toRadians(lon[i] - lon[i - 1]);
                    double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                            + Math.cos(Math.toRadians(lat[i - 1])) * Math.cos(Math.toRadians(lat[i])) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
                    wl += 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)));
                }
                if (k >= 2) for (Route rt : routes) {
                    rt.len += wl;
                    rt.minx = Math.min(rt.minx, minx); rt.maxx = Math.max(rt.maxx, maxx);
                    rt.miny = Math.min(rt.miny, miny); rt.maxy = Math.max(rt.maxy, maxy);
                }
                if (k < 2 || maxx < w || minx > e || maxy < s || miny > n) continue;
                Way wy = new Way();
                wy.id = id;
                wy.lon = java.util.Arrays.copyOf(lon, k);
                wy.lat = java.util.Arrays.copyOf(lat, k);
                wy.routes = routes;
                out.accept(wy);
            }
        }
    }

    /** Alle Wege einer OPL-Datei mit Koordinaten (z. B. Felswände, natural=cliff) */
    static void readLines(File f, double w, double s, double e, double n, java.util.function.Consumer<Way> out) throws IOException {
        try (BufferedReader r = open(f)) {
            String line;
            while ((line = r.readLine()) != null) {
                if (line.isEmpty() || line.charAt(0) != 'w') continue;
                int sp = line.indexOf(' ');
                long id = parseLong(sp < 0 ? line.substring(1) : line.substring(1, sp));
                int ni = line.indexOf(" N");
                if (ni < 0) continue;
                int end = line.indexOf(' ', ni + 2);
                String nodes = end < 0 ? line.substring(ni + 2) : line.substring(ni + 2, end);
                String[] refs = nodes.split(",");
                double[] lon = new double[refs.length], lat = new double[refs.length];
                int k = 0;
                double minx = 999, maxx = -999, miny = 999, maxy = -999;
                for (String ref : refs) {
                    int xi = ref.indexOf('x'), yi = ref.indexOf('y');
                    if (xi < 0 || yi < xi + 1 || yi == ref.length() - 1) continue;
                    try {
                        double x = Double.parseDouble(ref.substring(xi + 1, yi));
                        double y = Double.parseDouble(ref.substring(yi + 1));
                        lon[k] = x;
                        lat[k++] = y;
                        minx = Math.min(minx, x); maxx = Math.max(maxx, x);
                        miny = Math.min(miny, y); maxy = Math.max(maxy, y);
                    } catch (NumberFormatException ex) {
                        // ungültige Koordinate überspringen
                    }
                }
                if (k < 2 || maxx < w || minx > e || maxy < s || miny > n) continue;
                Way wy = new Way();
                wy.id = id;
                wy.lon = java.util.Arrays.copyOf(lon, k);
                wy.lat = java.util.Arrays.copyOf(lat, k);
                out.accept(wy);
            }
        }
    }

    // ------------------------------------------------------------------ POIs
    static final class Poi {
        double lon, lat;
        Map<String, String> tags;
    }

    /**
     * POIs aus einer OPL-Datei (osmium add-locations-to-ways): Knoten mit
     * Tags als Punkt, Wege (Flächen) mit ihrem Mittelpunkt, Multipolygone
     * (Relationen) mit dem Mittel ihrer Wege. Skilifte (Linien) stehen an
     * der Talstation: Lifte werden in OSM bergauf gezeichnet, also erster Punkt.
     * Danach werden Punkte derselben Art zusammengefasst, wo die Kategorie
     * das verlangt (mehrere Tennisplätze eines Vereins → einer).
     */
    void readPois(File f, double w, double s, double e, double n, java.util.function.Consumer<Poi> out) throws IOException {
        List<Poi> all = new ArrayList<>();
        Map<Long, double[]> wayCenter = new HashMap<>();     // für Relationen
        try (BufferedReader r = open(f)) {
            String line;
            while ((line = r.readLine()) != null) {
                if (line.isEmpty()) continue;
                char type = line.charAt(0);
                if (type != 'n' && type != 'w' && type != 'r') continue;
                Map<String, String> tags = null;
                double x = Double.NaN, y = Double.NaN;
                String nodes = null, members = null;
                long id = -1;
                for (String p : line.split(" ")) {
                    if (p.isEmpty()) continue;
                    switch (p.charAt(0)) {
                        case 'n': case 'w': case 'r': if (id < 0) id = parseLong(p.substring(1)); break;
                        case 'T': tags = parseTags(p.substring(1)); break;
                        case 'x': if (type == 'n') x = parseDouble(p.substring(1)); break;
                        case 'y': if (type == 'n') y = parseDouble(p.substring(1)); break;
                        case 'N': nodes = p.substring(1); break;
                        case 'M': members = p.substring(1); break;
                        default: break;
                    }
                }
                if (type == 'w') {
                    if (nodes == null) continue;
                    double sx = 0, sy = 0, fx = Double.NaN, fy = Double.NaN;
                    int k = 0;
                    String[] refs = nodes.split(",");
                    for (int i = 0; i < refs.length; i++) {
                        if (i == refs.length - 1 && refs.length > 2 && refs[i].equals(refs[0])) break;  // Ring nicht doppelt
                        String ref = refs[i];
                        int xi = ref.indexOf('x'), yi = ref.indexOf('y');
                        if (xi < 0 || yi < xi + 1 || yi == ref.length() - 1) continue;
                        double px = parseDouble(ref.substring(xi + 1, yi)), py = parseDouble(ref.substring(yi + 1));
                        if (Double.isNaN(px) || Double.isNaN(py)) continue;
                        if (k == 0) { fx = px; fy = py; }
                        sx += px;
                        sy += py;
                        k++;
                    }
                    if (k == 0) continue;
                    x = sx / k;
                    y = sy / k;
                    if (id >= 0) wayCenter.put(id, new double[] { x, y });
                    if (tags != null && PoiCategories.isLift(tags)) { x = fx; y = fy; }
                } else if (type == 'r') {
                    if (members == null || tags == null || tags.isEmpty()) continue;
                    double sx = 0, sy = 0;
                    int k = 0;
                    for (String m : members.split(",")) {
                        if (!m.startsWith("w")) continue;
                        int at = m.indexOf('@');
                        String role = at < 0 ? "" : m.substring(at + 1);
                        if (role.equals("inner")) continue;
                        double[] c = wayCenter.get(parseLong(at < 0 ? m.substring(1) : m.substring(1, at)));
                        if (c == null) continue;
                        sx += c[0];
                        sy += c[1];
                        k++;
                    }
                    if (k == 0) continue;
                    x = sx / k;
                    y = sy / k;
                }
                if (tags == null || tags.isEmpty()) continue;
                if (Double.isNaN(x) || Double.isNaN(y) || x < w || x > e || y < s || y > n) continue;
                Poi p = new Poi();
                p.lon = x;
                p.lat = y;
                p.tags = tags;
                all.add(p);
            }
        }
        for (Poi p : PoiCategories.mergeNearby(all)) out.accept(p);
    }

    static double parseDouble(String s) {
        try {
            return Double.parseDouble(s);
        } catch (NumberFormatException e) {
            return Double.NaN;
        }
    }

    // ------------------------------------------------------------------ OPL-Hilfen
    static BufferedReader open(File f) throws IOException {
        InputStream in = new FileInputStream(f);
        if (f.getName().endsWith(".gz")) in = new GZIPInputStream(in, 1 << 16);
        return new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8), 1 << 16);
    }

    static long parseLong(String s) {
        try {
            return Long.parseLong(s);
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    static Map<String, String> parseTags(String s) {
        Map<String, String> m = new HashMap<>();
        if (s.isEmpty()) return m;
        for (String kv : s.split(",")) {
            int eq = kv.indexOf('=');
            if (eq < 0) continue;
            m.put(unescape(kv.substring(0, eq)), unescape(kv.substring(eq + 1)));
        }
        return m;
    }

    /** OPL: Sonderzeichen stehen als %HEX% (Unicode-Codepunkt) */
    static String unescape(String s) {
        if (s.indexOf('%') < 0) return s;
        StringBuilder b = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '%') {
                int j = s.indexOf('%', i + 1);
                if (j > i + 1) {
                    try {
                        b.appendCodePoint(Integer.parseInt(s.substring(i + 1, j), 16));
                        i = j;
                        continue;
                    } catch (IllegalArgumentException e) {
                        // kein gültiger Codepunkt: Zeichen übernehmen
                    }
                }
            }
            b.append(c);
        }
        return b.toString();
    }

    static String clip(String s, int max) {
        return s.length() <= max ? s : s.substring(0, max);
    }
}
