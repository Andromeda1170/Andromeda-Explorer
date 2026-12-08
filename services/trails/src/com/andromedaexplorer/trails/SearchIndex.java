package com.andromedaexplorer.trails;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.zip.GZIPOutputStream;

/**
 * Suchdatei für die Offline-Suche der App, je 5°-Kachel.
 *
 *   java -cp andromeda-trails.jar com.andromedaexplorer.trails.SearchIndex \
 *        --tile E15_N45 --places places.opl.gz --streets streets.opl.gz \
 *        --pois pois.opl.gz --out E15_N45.search.tsv.gz
 *
 * Eingaben: OPL-Dateien von osmium (add-locations-to-ways), siehe
 * map-packager.py build-osm.
 *
 * Ausgabe (gzip, UTF-8, Tabulator-getrennt), erste Zeile
 *   #andromeda-search/1 TAB Kachel
 * danach je Eintrag:
 *   Name TAB weitere Namen (|) TAB Art TAB Länge TAB Breite TAB Höhe TAB Ort TAB Rang [TAB Hausnummern]
 *
 * Name: der Name vor Ort, wenn er in lateinischer Schrift ist, sonst eine
 * lateinische Form (name:sr-Latn, int_name, name:en …); deutsche und andere
 * Namen stehen bei den weiteren Namen (Suche nach „Agram“ findet Zagreb).
 *
 * Hausnummern (optional, --addr/--addr-out): eigene Datei, je Straße bzw.
 * Ort (addr:place) ein gzip-Block mit Zeilen „Nummer TAB Länge TAB Breite“.
 * Die Spalte Hausnummern im Eintrag ist „Offset:Länge“ dieses Blocks; die
 * App liest ihn erst, wenn eine Straße gefunden wurde.
 *
 * Art: city, town, village, suburb, hamlet, locality, isolated_dwelling,
 *      lake, valley, glacier, saddle, pass, street oder eine POI-Kategorie
 *      (PoiCategories, z. B. alpine_hut, peak, drinking_water).
 * Rang: 0–99, kleiner = wichtiger. Ort: nächster größerer Ort (für
 *      Straßen, POIs und kleine Orte), sonst leer.
 * POIs ohne Namen stehen mit leerem Namen drin — für die Umgebungssuche.
 */
public final class SearchIndex {

    static final class Entry {
        String name, kind, ctx = "";
        Set<String> alt = new LinkedHashSet<>();
        double lon, lat;
        int ele = Integer.MIN_VALUE, rank;
        boolean needsCtx;
        String raw = "";                 // Name vor Ort (wie in addr:street)
        StringBuilder addr;              // Hausnummern: „Nummer TAB Länge TAB Breite“ je Zeile
        String addrRef = "";
    }

    static final String[] ALT_KEYS = { "name", "name:de", "alt_name", "official_name", "short_name", "loc_name", "int_name",
        "name:en", "name:sl", "name:hu", "name:hr", "name:cs", "name:sk", "name:pl", "name:it", "name:sr-Latn", "old_name" };
    // lateinische Formen für Namen in anderer Schrift, in dieser Reihenfolge
    static final String[] LATIN_KEYS = { "name:sr-Latn", "name:bs", "name:hr", "int_name", "name:en", "name:de" };

    static final Map<String, Integer> PLACE_RANK = new HashMap<>();
    static final Map<String, Double> PLACE_WEIGHT = new HashMap<>();
    static {
        PLACE_RANK.put("city", 1); PLACE_RANK.put("town", 5); PLACE_RANK.put("village", 15);
        PLACE_RANK.put("suburb", 20); PLACE_RANK.put("quarter", 24); PLACE_RANK.put("hamlet", 30);
        PLACE_RANK.put("neighbourhood", 34); PLACE_RANK.put("isolated_dwelling", 40); PLACE_RANK.put("locality", 38);
        PLACE_WEIGHT.put("city", 6.0); PLACE_WEIGHT.put("town", 3.0); PLACE_WEIGHT.put("village", 1.5);
        PLACE_WEIGHT.put("suburb", 1.2);
    }

    final List<Entry> entries = new ArrayList<>();
    final Map<String, List<Entry>> streetsByName = new HashMap<>();
    final Map<String, List<Entry>> placesByName = new HashMap<>();
    final List<Entry> contextPlaces = new ArrayList<>();   // city, town, village, suburb
    final Map<Long, List<Entry>> grid = new HashMap<>();
    double w, s, e, n;

    /* Name vor Ort, wenn lateinisch; sonst die erste lateinische Form */
    static String displayName(Map<String, String> t) {
        String name = t.getOrDefault("name", "").trim();
        if (name.isEmpty()) return t.getOrDefault("name:de", "").trim();
        if (isLatin(name)) return name;
        for (String k : LATIN_KEYS) {
            String v = t.get(k);
            if (v != null && !v.isBlank() && isLatin(v)) return v.trim();
        }
        return name;
    }

    /* keine Buchstaben aus anderen Schriften (Kyrillisch, Griechisch …) */
    static boolean isLatin(String s) {
        for (int i = 0; i < s.length(); ) {
            int c = s.codePointAt(i);
            i += Character.charCount(c);
            if (Character.isLetter(c) && Character.UnicodeScript.of(c) != Character.UnicodeScript.LATIN) return false;
        }
        return true;
    }

    static Entry entry(Map<String, String> t, String kind, double lon, double lat) {
        Entry en = new Entry();
        en.name = OsmRoutes.clip(displayName(t), 100);
        en.raw = t.getOrDefault("name", en.name).trim();
        en.kind = kind;
        en.lon = lon;
        en.lat = lat;
        for (String k : ALT_KEYS) {
            String v = t.get(k);
            if (v == null) continue;
            for (String part : v.split(";")) {
                part = part.trim();
                if (!part.isEmpty() && !part.equals(en.name)) en.alt.add(OsmRoutes.clip(part, 100));
            }
        }
        String ele = t.get("ele");
        if (ele != null) {
            try {
                int m = (int) Math.round(Double.parseDouble(ele.replace(",", ".").replaceAll("[^0-9.\\-]", "")));
                if (m > -500 && m < 9000) en.ele = m;
            } catch (NumberFormatException ex) {
                // keine gültige Höhe
            }
        }
        return en;
    }

    boolean inside(double lon, double lat) {
        return lon >= w && lon < e && lat >= s && lat < n;
    }

    // ------------------------------------------------------------------ Orte, Gewässer, Täler, Pässe
    void readPlaces(File f) throws IOException {
        // Relationen (z. B. große Seen als Multipolygon): Mittelpunkt aus den Mitgliedswegen
        Map<Long, List<Long>> relWays = new HashMap<>();
        Map<Long, Map<String, String>> relTags = new HashMap<>();
        try (BufferedReader r = OsmRoutes.open(f)) {
            String line;
            while ((line = r.readLine()) != null) {
                if (line.isEmpty() || line.charAt(0) != 'r') continue;
                Map<String, String> tags = null;
                String mem = null;
                for (String p : line.split(" ")) {
                    if (p.isEmpty()) continue;
                    if (p.charAt(0) == 'T') tags = OsmRoutes.parseTags(p.substring(1));
                    else if (p.charAt(0) == 'M') mem = p.substring(1);
                }
                if (tags == null || mem == null || displayName(tags).isEmpty() || kindOf(tags) == null) continue;
                long id = OsmRoutes.parseLong(line.substring(1, line.indexOf(' ')));
                List<Long> ws = new ArrayList<>();
                for (String m : mem.split(",")) {
                    if (m.length() > 1 && m.charAt(0) == 'w' && !m.endsWith("@inner")) {
                        int at = m.indexOf('@');
                        ws.add(OsmRoutes.parseLong(at < 0 ? m.substring(1) : m.substring(1, at)));
                    }
                }
                relWays.put(id, ws);
                relTags.put(id, tags);
            }
        }
        Map<Long, double[]> wayCenter = new HashMap<>();   // für Relationen: Summe x, Summe y, Anzahl
        Set<Long> needed = new HashSet<>();
        for (List<Long> ws : relWays.values()) needed.addAll(ws);

        try (BufferedReader r = OsmRoutes.open(f)) {
            String line;
            while ((line = r.readLine()) != null) {
                if (line.isEmpty()) continue;
                char type = line.charAt(0);
                if (type != 'n' && type != 'w') continue;
                Map<String, String> tags = null;
                double x = Double.NaN, y = Double.NaN;
                String nodes = null;
                for (String p : line.split(" ")) {
                    if (p.isEmpty()) continue;
                    switch (p.charAt(0)) {
                        case 'T': tags = OsmRoutes.parseTags(p.substring(1)); break;
                        case 'x': x = OsmRoutes.parseDouble(p.substring(1)); break;
                        case 'y': y = OsmRoutes.parseDouble(p.substring(1)); break;
                        case 'N': nodes = p.substring(1); break;
                        default: break;
                    }
                }
                if (type == 'w') {
                    long id = OsmRoutes.parseLong(line.substring(1, line.indexOf(' ')));
                    double[] c = center(nodes);
                    if (c == null) continue;
                    if (needed.contains(id)) wayCenter.put(id, c);
                    if (tags == null || tags.isEmpty()) continue;
                    x = c[0] / c[2];
                    y = c[1] / c[2];
                }
                if (tags == null || Double.isNaN(x)) continue;
                addPlace(tags, x, y);
            }
        }
        for (Map.Entry<Long, List<Long>> rel : relWays.entrySet()) {
            double sx = 0, sy = 0, k = 0;
            for (long wid : rel.getValue()) {
                double[] c = wayCenter.get(wid);
                if (c == null) continue;
                sx += c[0]; sy += c[1]; k += c[2];
            }
            if (k > 0) addPlace(relTags.get(rel.getKey()), sx / k, sy / k);
        }
    }

    static String kindOf(Map<String, String> t) {
        String place = t.get("place");
        if (place != null && PLACE_RANK.containsKey(place)) return place;
        String nat = t.getOrDefault("natural", "");
        switch (nat) {
            case "saddle": return "saddle";
            case "valley": return "valley";
            case "glacier": return "glacier";
            case "water": {
                String wt = t.getOrDefault("water", "");
                return (wt.isEmpty() || wt.equals("lake") || wt.equals("reservoir") || wt.equals("pond")) ? "lake" : null;
            }
            default: break;
        }
        if ("yes".equals(t.get("mountain_pass"))) return "pass";
        return null;
    }

    void addPlace(Map<String, String> t, double x, double y) {
        if (!inside(x, y)) return;
        String kind = kindOf(t);
        if (kind == null || displayName(t).isEmpty()) return;
        Entry en = entry(t, kind, x, y);
        Integer pr = PLACE_RANK.get(kind);
        if (pr != null) placesByName.computeIfAbsent(en.raw, z -> new ArrayList<>()).add(en);
        if (pr != null) {
            en.rank = pr;
            String pop = t.get("population");
            if (pop != null && pop.matches("\\d+")) {
                long p = Long.parseLong(pop);
                if (p > 100000) en.rank = Math.max(0, en.rank - 1);
                else if (p > 20000 && en.rank > 2) en.rank -= 1;
            }
            en.needsCtx = !kind.equals("city") && !kind.equals("town");
            if (PLACE_WEIGHT.containsKey(kind)) {
                contextPlaces.add(en);
                grid.computeIfAbsent(cell(x, y), z -> new ArrayList<>()).add(en);
            }
        } else {
            switch (kind) {
                case "lake": en.rank = 18; break;
                case "pass": en.rank = 18; break;
                case "glacier": en.rank = 22; break;
                case "saddle": en.rank = 28; break;
                default: en.rank = 30; break;   // valley
            }
            en.needsCtx = true;
        }
        entries.add(en);
    }

    static double[] center(String nodes) {
        if (nodes == null) return null;
        String[] refs = nodes.split(",");
        double sx = 0, sy = 0;
        int k = 0;
        for (int i = 0; i < refs.length; i++) {
            if (i == refs.length - 1 && refs.length > 2 && refs[i].equals(refs[0])) break;
            String ref = refs[i];
            int xi = ref.indexOf('x'), yi = ref.indexOf('y');
            if (xi < 0 || yi < xi + 1 || yi == ref.length() - 1) continue;
            double px = OsmRoutes.parseDouble(ref.substring(xi + 1, yi)), py = OsmRoutes.parseDouble(ref.substring(yi + 1));
            if (Double.isNaN(px) || Double.isNaN(py)) continue;
            sx += px; sy += py; k++;
        }
        return k == 0 ? null : new double[] { sx, sy, k };
    }

    // ------------------------------------------------------------------ Straßen (je Ort zusammengefasst)
    void readStreets(File f) throws IOException {
        Map<String, Entry> byKey = new HashMap<>();
        try (BufferedReader r = OsmRoutes.open(f)) {
            String line;
            while ((line = r.readLine()) != null) {
                if (line.isEmpty() || line.charAt(0) != 'w') continue;
                Map<String, String> tags = null;
                String nodes = null;
                for (String p : line.split(" ")) {
                    if (p.isEmpty()) continue;
                    if (p.charAt(0) == 'T') tags = OsmRoutes.parseTags(p.substring(1));
                    else if (p.charAt(0) == 'N') nodes = p.substring(1);
                }
                if (tags == null || !tags.containsKey("highway")) continue;
                String name = displayName(tags);
                if (name.isEmpty()) continue;
                double[] c = center(nodes);
                if (c == null) continue;
                double x = c[0] / c[2], y = c[1] / c[2];
                if (!inside(x, y)) continue;
                Entry place = nearestPlace(x, y);
                String ctx = place == null ? "" : place.name;
                String key = name + "\u0000" + ctx;
                if (byKey.containsKey(key)) continue;       // erster Abschnitt reicht als Position
                Entry en = entry(tags, "street", x, y);
                en.rank = 50;
                en.ctx = ctx;
                byKey.put(key, en);
                entries.add(en);
                streetsByName.computeIfAbsent(en.raw, z -> new ArrayList<>()).add(en);
            }
        }
    }

    // ------------------------------------------------------------------ POIs (alle, auch ohne Namen)
    void readPois(File f) throws IOException {
        new OsmRoutes().readPois(f, w, s, e, n, p -> {
            PoiCategories.Cat c = PoiCategories.classify(p.tags);
            if (c == null) return;
            Entry en = entry(p.tags, c.id, p.lon, p.lat);
            if (c.id.equals("peak")) {
                en.rank = en.ele > 0 ? Math.max(4, 20 - en.ele / 250) : 22;
            } else {
                en.rank = Math.min(90, 10 + c.priority);
            }
            if (en.name.isEmpty()) en.rank = 95;
            String flag = PoiCategories.searchFlag(c, p.tags);      // Gebühr und Parkdauer (Trefferliste)
            if (flag != null) en.addrRef = flag;
            en.needsCtx = !en.name.isEmpty();
            entries.add(en);
        });
    }

    // ------------------------------------------------------------------ Hausnummern
    int addrCount, addrUnassigned;

    void readAddresses(File f) throws IOException {
        try (BufferedReader r = OsmRoutes.open(f)) {
            String line;
            while ((line = r.readLine()) != null) {
                if (line.isEmpty()) continue;
                char type = line.charAt(0);
                if (type != 'n' && type != 'w') continue;
                Map<String, String> tags = null;
                double x = Double.NaN, y = Double.NaN;
                String nodes = null;
                for (String p : line.split(" ")) {
                    if (p.isEmpty()) continue;
                    switch (p.charAt(0)) {
                        case 'T': tags = OsmRoutes.parseTags(p.substring(1)); break;
                        case 'x': x = OsmRoutes.parseDouble(p.substring(1)); break;
                        case 'y': y = OsmRoutes.parseDouble(p.substring(1)); break;
                        case 'N': nodes = p.substring(1); break;
                        default: break;
                    }
                }
                if (tags == null) continue;
                String num = tags.get("addr:housenumber");
                if (num == null || num.isBlank()) continue;
                if (type == 'w') {
                    double[] c = center(nodes);
                    if (c == null) continue;
                    x = c[0] / c[2];
                    y = c[1] / c[2];
                }
                if (Double.isNaN(x) || !inside(x, y)) continue;
                String street = tags.getOrDefault("addr:street", "").trim();
                String place = tags.getOrDefault("addr:place", "").trim();
                Entry target = null;
                if (!street.isEmpty()) target = nearestNamed(streetsByName.get(street), x, y, 5);
                if (target == null && !place.isEmpty()) {
                    target = nearestNamed(placesByName.get(place), x, y, 8);
                    if (target == null) target = nearestNamed(streetsByName.get(place), x, y, 5);
                }
                if (target == null) {
                    String nm = !street.isEmpty() ? street : place;
                    if (nm.isEmpty()) { addrUnassigned++; continue; }
                    // Straße nur aus Adressen bekannt (oder Weg ohne Namen): Eintrag anlegen
                    Map<String, String> t2 = new HashMap<>();
                    t2.put("name", nm);
                    Entry en = entry(t2, "street", x, y);
                    en.rank = 50;
                    Entry pl = nearestPlace(x, y);
                    en.ctx = pl == null ? "" : pl.name;
                    entries.add(en);
                    streetsByName.computeIfAbsent(nm, z -> new ArrayList<>()).add(en);
                    target = en;
                }
                for (String n1 : num.split(";")) {
                    String nn = clean(n1.trim());
                    if (nn.isEmpty() || nn.length() > 20) continue;
                    if (target.addr == null) target.addr = new StringBuilder(32);
                    target.addr.append(nn).append('\t').append(String.format(Locale.ROOT, "%.5f\t%.5f", x, y)).append('\n');
                    addrCount++;
                }
            }
        }
    }

    static Entry nearestNamed(List<Entry> list, double x, double y, double maxKm) {
        if (list == null) return null;
        double cos = Math.cos(Math.toRadians(y));
        Entry best = null;
        double bd = maxKm;
        for (Entry en : list) {
            double dx = (en.lon - x) * cos, dy = en.lat - y;
            double km = Math.sqrt(dx * dx + dy * dy) * 111.3;
            if (km < bd) { bd = km; best = en; }
        }
        return best;
    }

    /* Hausnummern-Datei schreiben: je Eintrag ein gzip-Block, natürlich sortiert */
    void writeAddresses(File out) throws IOException {
        File tmp = new File(out.getPath() + ".tmp");
        long off = 0;
        int blocks = 0;
        try (FileOutputStream fo = new FileOutputStream(tmp)) {
            for (Entry en : entries) {
                if (en.addr == null) continue;
                String[] all = en.addr.toString().split("\n");
                java.util.Arrays.sort(all, SearchIndex::compareHouse);
                // gleiche Nummer mehrfach (Knoten und Gebäude): die erste behalten
                List<String> keep = new ArrayList<>();
                String prev = null;
                for (String l : all) {
                    String num = l.substring(0, l.indexOf('\t')).toLowerCase(Locale.ROOT);
                    if (num.equals(prev)) { addrCount--; continue; }
                    prev = num;
                    keep.add(l);
                }
                String[] lines = keep.toArray(new String[0]);
                java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
                try (GZIPOutputStream gz = new GZIPOutputStream(bo)) {
                    gz.write(String.join("\n", lines).getBytes(StandardCharsets.UTF_8));
                }
                byte[] b = bo.toByteArray();
                fo.write(b);
                en.addrRef = off + ":" + b.length;
                off += b.length;
                en.addr = null;
                blocks++;
            }
        }
        Files.move(tmp.toPath(), out.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        System.err.printf("  Suche: %d Hausnummern in %d Straßen/Orten (%.1f MB), %d ohne Straße%n",
                addrCount, blocks, off / 1e6, addrUnassigned);
    }

    /* 2 < 10 < 10a < 11 */
    static int compareHouse(String a, String b) {
        int na = leadingInt(a), nb = leadingInt(b);
        if (na != nb) return Integer.compare(na, nb);
        return a.compareToIgnoreCase(b);
    }
    static int leadingInt(String s) {
        int v = 0, i = 0;
        while (i < s.length() && i < 9 && Character.isDigit(s.charAt(i))) v = v * 10 + (s.charAt(i++) - '0');
        return i == 0 ? Integer.MAX_VALUE : v;
    }

    // ------------------------------------------------------------------ Ortsbezug
    static long cell(double x, double y) {
        return ((long) Math.floor(x * 20) << 32) | ((long) Math.floor(y * 20) & 0xffffffffL);
    }

    Entry nearestPlace(double x, double y) {
        long cx = (long) Math.floor(x * 20), cy = (long) Math.floor(y * 20);
        double cos = Math.cos(Math.toRadians(y));
        Entry best = null;
        double bestScore = Double.MAX_VALUE;
        for (long dx = -3; dx <= 3; dx++) {
            for (long dy = -3; dy <= 3; dy++) {
                List<Entry> l = grid.get(((cx + dx) << 32) | ((cy + dy) & 0xffffffffL));
                if (l == null) continue;
                for (Entry p : l) {
                    double ddx = (p.lon - x) * cos, ddy = p.lat - y;
                    double km = Math.sqrt(ddx * ddx + ddy * ddy) * 111.3;
                    double wgt = PLACE_WEIGHT.getOrDefault(p.kind, 1.0);
                    if (km > 4 * wgt) continue;              // zu weit für diesen Ortstyp
                    double score = km / wgt;
                    if (score < bestScore) { bestScore = score; best = p; }
                }
            }
        }
        return best;
    }

    void assignContext() {
        for (Entry en : entries) {
            if (!en.needsCtx || !en.ctx.isEmpty()) continue;
            Entry p = nearestPlace(en.lon, en.lat);
            if (p != null && p != en && !p.name.equals(en.name)) en.ctx = p.name;
        }
    }

    // ------------------------------------------------------------------ Schreiben
    static String clean(String s) {
        return s.replace('\t', ' ').replace('\n', ' ').replace('\r', ' ').replace('|', '/');
    }

    void write(File out, String tile) throws IOException {
        File tmp = new File(out.getPath() + ".tmp");
        Map<String, Integer> perKind = new TreeMap<>();
        try (Writer wr = new OutputStreamWriter(new GZIPOutputStream(new FileOutputStream(tmp), 1 << 16), StandardCharsets.UTF_8)) {
            wr.write("#andromeda-search/1\t" + tile + "\n");
            StringBuilder b = new StringBuilder(200);
            for (Entry en : entries) {
                b.setLength(0);
                b.append(clean(en.name)).append('\t');
                boolean first = true;
                for (String a : en.alt) {
                    if (!first) b.append('|');
                    b.append(clean(a));
                    first = false;
                }
                b.append('\t').append(en.kind).append('\t')
                        .append(String.format(Locale.ROOT, "%.5f\t%.5f", en.lon, en.lat)).append('\t');
                if (en.ele != Integer.MIN_VALUE) b.append(en.ele);
                b.append('\t').append(clean(en.ctx)).append('\t').append(en.rank);
                if (!en.addrRef.isEmpty()) b.append('\t').append(en.addrRef);
                b.append('\n');
                wr.write(b.toString());
                perKind.merge(en.kind, 1, Integer::sum);
            }
            if (extra != null) {
                for (String line : Files.readAllLines(extra.toPath(), StandardCharsets.UTF_8)) {
                    if (line.isEmpty()) continue;
                    wr.write(line);
                    wr.write('\n');
                    String[] f = line.split("\t", 4);
                    if (f.length > 2) perKind.merge(f[2], 1, Integer::sum);
                }
            }
        }
        Files.move(tmp.toPath(), out.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        System.err.printf("  Suche: %d Einträge %s%n", entries.size(), perKind);
    }

    public static void main(String[] args) throws Exception {
        String tile = null, places = null, streets = null, pois = null, out = null, addr = null, addrOut = null, extra = null;
        for (int i = 0; i + 1 < args.length; i += 2) {
            switch (args[i]) {
                case "--tile": tile = args[i + 1]; break;
                case "--places": places = args[i + 1]; break;
                case "--streets": streets = args[i + 1]; break;
                case "--pois": pois = args[i + 1]; break;
                case "--out": out = args[i + 1]; break;
                case "--addr": addr = args[i + 1]; break;
                case "--addr-out": addrOut = args[i + 1]; break;
                case "--extra": extra = args[i + 1]; break;
                default: break;
            }
        }
        if (tile == null || out == null || !tile.matches("[EW]\\d{1,3}_[NS]\\d{1,2}")) {
            System.err.println("Aufruf: SearchIndex --tile E15_N45 --places p.opl.gz --streets s.opl.gz --pois x.opl.gz --out datei.tsv.gz");
            System.exit(2);
        }
        SearchIndex si = new SearchIndex();
        si.w = TrailTiler.parseCoord(tile, 'E', 'W');
        si.s = TrailTiler.parseCoord(tile, 'N', 'S');
        si.e = si.w + 5;
        si.n = si.s + 5;
        if (places != null) si.readPlaces(new File(places));        // zuerst: Orte für den Ortsbezug
        if (streets != null) si.readStreets(new File(streets));
        if (pois != null) si.readPois(new File(pois));
        si.assignContext();
        if (addr != null && addrOut != null) {
            si.readAddresses(new File(addr));
            si.writeAddresses(new File(addrOut));     // vorher: die Einträge brauchen den Offset
        }
        si.extra = extra != null && new File(extra).isFile() ? new File(extra) : null;
        si.write(new File(out), tile);
    }

    File extra = null;      // fertige Zeilen (z. B. Routen aus dem TrailTiler), unverändert angehängt
}
