package com.andromedaexplorer.trails;

import btools.codec.DataBuffers;
import btools.codec.MicroCache;
import btools.expressions.BExpressionContextNode;
import btools.expressions.BExpressionContextWay;
import btools.expressions.BExpressionMetaData;
import btools.mapaccess.GeometryDecoder;
import btools.mapaccess.NodesCache;
import btools.mapaccess.OsmLink;
import btools.mapaccess.OsmNode;
import btools.mapaccess.OsmNodesMap;
import btools.mapaccess.OsmTransferNode;
import btools.mapaccess.PhysicalFile;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Wege-Ebene für die App: eine kleine Vektorkarte (PMTiles) je 5°-Kachel
 * mit zwei Ebenen:
 *
 *   trails  Wege mit SAC-Skala, MTB-Skala oder Klettersteig — aus dem
 *           BRouter-Segment (E15_N45.rd5), gelesen mit BRouters eigenen
 *           Klassen, also genau den Daten, mit denen geroutet wird.
 *   routes  Wander-, Rad- und MTB-Routen mit Name, Nummer und Markierung —
 *           aus OpenStreetMap-Auszügen (OPL-Dateien von osmium, --routes).
 *           Ohne diese Dateien nur nach Netz, aus den Segment-Merkmalen.
 *
 * Aufruf:
 *   java -cp brouter.jar:andromeda-trails.jar com.andromedaexplorer.trails.TrailTiler \
 *        --segments DIR --lookups lookups.dat --tile E15_N45 --out trails.pmtiles \
 *        [--routes-rels rels.opl.gz --routes-ways ways.opl.gz]
 *
 * trails (Zahlen, fehlend = 0):
 *   sac 1–6 (T1–T6), mtbs 1–7 (MTB-Skala + 1), vis 1–6 (Sichtbarkeit 1 sehr gut … 6 keine),
 *   tt 1–5 (tracktype), fer 1 (Klettersteig), hw / surf (highway / surface als Text),
 *   prv 1 (access=no|private, fehlt sonst in der Grundkarte; ab Zoom 13)
 * pois (mit --pois): Punkte der Umgebungssuche (Kategorien wie auf der Website)
 *   cat (Kategorie-ID), name, ele (Höhe in m), pr (Wichtigkeit, kleiner = wichtiger),
 *   mz (ab Zoom sichtbar)
 * addr (mit --addr, nur Zoom 14): Hausnummern als Punkte, hn = Nummer (Text)
 * routes:
 *   t (hike | bike | mtb), net 1–4 (lokal … international), ref, osmc (osmc:symbol),
 *   col (colour) der wichtigsten Route auf dem Abschnitt; info = JSON-Liste aller
 *   Routen dieser Art auf dem Abschnitt [{n, r, nm, o, id, bb}]
 *   (id = Relations-ID, bb = Ausdehnung der ganzen Route [w,s,e,n])
 */
public final class TrailTiler {

    static final int MIN_ZOOM = 7;
    static final int MAX_ZOOM = 14;
    static final int WORLD_SHIFT = 26;            // Weltkoordinaten bei Zoom 14: 2^14 * 4096
    static final int CHUNK = 128;                 // Punkte je Teilstück beim Kacheln

    // ------------------------------------------------------------------ Merkmale
    static final class Attr {
        int sac, hike, bike, mtb, mtbs, vis, tt, fer, acc, sm, bk, ow, prv;
        String hw = "", surf = "", access = "", foot = "", bicycle = "", oneway = "", onewayBike = "";
    }

    /** Merkmalsgruppe einer Linie: Ebene, Eigenschaften, ab welchem Zoom */
    static final class Feat {
        String layer;
        Object[] props;
        int minzoom;

        String key() {
            return layer + "|" + minzoom + "|" + Arrays.deepToString(props);
        }
    }

    static int routeMinzoom(int net) {
        return net >= 3 ? 7 : net == 2 ? 9 : 10;
    }

    static int level(String net) {
        switch (net) {
            case "iwn": case "icn": return 4;
            case "nwn": case "ncn": return 3;
            case "rwn": case "rcn": return 2;
            default: return 1;              // lwn, lcn, ohne Netz, radweit
        }
    }

    /** null = Weg ist für die Ebene uninteressant */
    static Attr classify(List<String> kvs) {
        Attr a = new Attr();
        for (String kv : kvs) {
            int eq = kv.indexOf('=');
            if (eq < 0) continue;
            String k = kv.substring(0, eq), v = kv.substring(eq + 1);
            if (k.startsWith("route_")) {
                if (!v.equals("yes")) continue;      // "proposed" zählt nicht
                if (k.startsWith("route_hiking_") || k.startsWith("route_foot_")) {
                    a.hike = Math.max(a.hike, level(k.substring(k.lastIndexOf('_') + 1)));
                } else if (k.equals("route_bicycle_mtb") || k.startsWith("route_mtb_")) {
                    a.mtb = 1;
                } else if (k.startsWith("route_bicycle_")) {
                    a.bike = Math.max(a.bike, level(k.substring(k.lastIndexOf('_') + 1)));
                }
                continue;
            }
            switch (k) {
                case "sac_scale":
                    switch (v) {
                        case "hiking": case "yes": case "T1-hiking": a.sac = 1; break;
                        case "mountain_hiking": a.sac = 2; break;
                        case "demanding_mountain_hiking": a.sac = 3; break;
                        case "alpine_hiking": a.sac = 4; break;
                        case "demanding_alpine_hiking": a.sac = 5; break;
                        case "difficult_alpine_hiking": a.sac = 6; break;
                        default: break;
                    }
                    break;
                case "mtb:scale":
                    if (!v.isEmpty() && Character.isDigit(v.charAt(0))) a.mtbs = Math.min(7, (v.charAt(0) - '0') + 1);
                    break;
                case "trail_visibility":
                    switch (v) {
                        case "excellent": a.vis = 1; break;
                        case "good": a.vis = 2; break;
                        case "intermediate": a.vis = 3; break;
                        case "bad": case "poor": a.vis = 4; break;
                        case "horrible": case "very_bad": a.vis = 5; break;
                        case "no": a.vis = 6; break;
                        default: break;
                    }
                    break;
                case "tracktype":
                    if (v.startsWith("grade") && v.length() > 5 && Character.isDigit(v.charAt(5))) a.tt = v.charAt(5) - '0';
                    break;
                case "highway":
                    a.hw = v;
                    if (v.equals("via_ferrata")) a.fer = 1;
                    break;
                case "surface":
                    a.surf = v;
                    break;
                case "access":
                    a.access = v;
                    break;
                case "smoothness":
                    switch (v) {
                        case "very_bad": a.sm = 1; break;
                        case "horrible": case "terrible": a.sm = 2; break;
                        case "very_horrible": case "impassable": a.sm = 3; break;
                        default: break;
                    }
                    break;
                case "foot":
                    a.foot = v;
                    break;
                case "bicycle":
                    a.bicycle = v;
                    break;
                case "oneway":
                    a.oneway = v;
                    break;
                case "oneway:bicycle":
                    a.onewayBike = v;
                    break;
                default:
                    break;
            }
        }
        // Kein Zutritt zu Fuß: foot=no|private, oder bei Pfaden access=no|private ohne
        // Freigabe für Fußgänger. Forststraßen (track) mit access=no meinen in
        // Österreich meist nur den Fahrverkehr → dort zählt nur foot.
        boolean pathLike = a.hw.equals("path") || a.hw.equals("footway") || a.hw.equals("steps")
                || a.hw.equals("bridleway");
        boolean footNo = a.foot.equals("no") || a.foot.equals("private");
        boolean footOk = !a.foot.isEmpty() && !footNo;
        boolean accNo = a.access.equals("no") || a.access.equals("private");
        if (footNo || (pathLike && accNo && !footOk)) a.acc = 1;
        // zu Fuß gesperrt, mit dem Rad erlaubt → MTB-Strecke (mit Fahrtrichtung)
        if (a.acc == 1) {
            switch (a.bicycle) {
                case "yes": case "designated": case "permissive": case "official": case "allowed": case "mtb":
                    a.bk = 1;
                    String ow = a.onewayBike.isEmpty() ? a.oneway : a.onewayBike;
                    if (ow.equals("yes") || ow.equals("true") || ow.equals("1")) a.ow = 1;
                    else if (ow.equals("-1")) a.ow = 2;      // gegen die Wegrichtung
                    break;
                default:
                    break;
            }
        }
        boolean walkway = pathLike || a.hw.equals("track");
        // access=no|private: die Protomaps-Grundkarte enthält solche Wege erst ab Zoom 15,
        // unsere Grundkarte reicht aber nur bis 14 → sie fehlen ganz. Daher hier mitnehmen.
        if (accNo && !a.hw.isEmpty() && a.acc == 0 && !a.hw.equals("proposed")
                && !a.hw.equals("construction") && !a.hw.equals("platform")) a.prv = 1;
        if (a.sac == 0 && a.hike == 0 && a.bike == 0 && a.mtb == 0 && a.mtbs == 0 && a.fer == 0
                && !(a.acc == 1 && walkway) && !poorTrack(a) && a.prv == 0) return null;
        return a;
    }

    // ------------------------------------------------------------------ Rohdaten
    static final class Link {
        long a, b;          // Endknoten-IDs
        int[] lon, lat;     // ilon/ilat (BRouter: µ°, lon+180 / lat+90)
        int attr;
    }

    final List<Feat> feats = new ArrayList<>();
    final Map<String, Integer> featIdx = new HashMap<>();
    final List<Link> links = new ArrayList<>();
    long nodesSeen, linksSeen;
    boolean osmRoutes;        // Routen kommen aus OSM statt aus den Segment-Merkmalen

    int intern(Feat f) {
        String k = f.key();
        Integer i = featIdx.get(k);
        if (i == null) {
            i = feats.size();
            feats.add(f);
            featIdx.put(k, i);
        }
        return i;
    }

    /** Forstweg in schlechtem Zustand (grade4/5): die Karte zeichnet ihn zurückhaltender */
    static boolean poorTrack(Attr a) {
        return a.hw.equals("track") && (a.tt >= 4 || a.sm > 0);
    }

    /** Merkmalsgruppen eines Segment-Wegs: trails und (ohne OSM) routes */
    int[] featsFor(Attr a) {
        List<Integer> out = new ArrayList<>(2);
        if (a.sac > 0 || a.mtbs > 0 || a.fer > 0 || a.acc > 0 || poorTrack(a) || a.prv > 0) {
            Feat f = new Feat();
            f.layer = "trails";
            f.props = props(a);
            // nur privat: erst ab Zoom 13 (sehr viele Zufahrten, kleine Kacheln bleiben klein)
            f.minzoom = (a.sac > 0 || a.mtbs > 0 || a.fer > 0 || a.acc > 0 || poorTrack(a)) ? 11 : 13;
            out.add(intern(f));
        }
        if (!osmRoutes) {
            String[] types = { "hike", "bike", "mtb" };
            int[] lv = { a.hike, a.bike, a.mtb };
            for (int i = 0; i < 3; i++) {
                if (lv[i] <= 0) continue;
                Feat f = new Feat();
                f.layer = "routes";
                f.props = new Object[] { "t", types[i], "net", lv[i] };
                f.minzoom = routeMinzoom(lv[i]);
                out.add(intern(f));
            }
        }
        int[] r = new int[out.size()];
        for (int i = 0; i < r.length; i++) r[i] = out.get(i);
        return r;
    }

    // Beschreibung (Bytes) → Merkmalsgruppe bzw. -1; es gibt nur wenige tausend verschiedene
    static final int[] NONE = new int[0];
    final Map<java.nio.ByteBuffer, int[]> descCache = new HashMap<>();

    int[] featsFor(BExpressionContextWay way, byte[] desc) {
        java.nio.ByteBuffer key = java.nio.ByteBuffer.wrap(desc);
        int[] c = descCache.get(key);
        if (c != null) return c;
        Attr a = classify(Arrays.asList(way.getKeyValueDescription(false, desc).trim().split("\\s+")));
        int[] r = a == null ? NONE : featsFor(a);
        if (descCache.size() < 500000) descCache.put(java.nio.ByteBuffer.wrap(desc.clone()), r);
        return r;
    }

    void readSegments(File segDir, File lookups, String tile) throws Exception {
        int lon0 = parseCoord(tile, 'E', 'W'), lat0 = parseCoord(tile, 'N', 'S');
        System.setProperty("disableDirectWeaving", "true");   // Knoten einzeln dekodieren

        BExpressionMetaData meta = new BExpressionMetaData();
        BExpressionContextWay way = new BExpressionContextWay(meta);
        new BExpressionContextNode(meta);
        meta.readMetaData(lookups);
        // Profil, das jeden Weg zulässt (sonst verwirft BRouter Wege beim Dekodieren)
        Path prof = Files.createTempFile("andromeda-trails", ".brf");
        try {
            Files.write(prof, ("---context:global\n"
                    + "---context:way\nassign turncost = 0\nassign initialcost = 0\nassign costfactor = 1\n"
                    + "---context:node\nassign initialcost = 0\n").getBytes(StandardCharsets.UTF_8));
            way.parseFile(prof.toFile(), "global");
        } finally {
            Files.deleteIfExists(prof);
        }
        way.setAllTagsUsed();     // alle Merkmale dekodieren, nicht nur die des Profils

        File rd5 = new File(segDir, tile + ".rd5");
        if (!rd5.isFile()) throw new IOException("Segment fehlt: " + rd5);
        PhysicalFile pf = new PhysicalFile(rd5, new DataBuffers(), meta.lookupVersion, meta.lookupMinorVersion);
        int divisor = pf.divisor > 0 ? pf.divisor : 32;
        int step = 1000000 / divisor;

        int ilon0 = (lon0 + 180) * 1000000, ilat0 = (lat0 + 90) * 1000000;
        GeometryDecoder gd = new GeometryDecoder();
        // je Breitengrad ein frischer Cache, damit der Speicher nicht wächst
        for (int deg = 0; deg < 5; deg++) {
            NodesCache nc = new NodesCache(segDir, way, false, 64L << 20, null, false);
            try {
                for (int ilat = ilat0 + deg * 1000000; ilat < ilat0 + (deg + 1) * 1000000; ilat += step) {
                    for (int ilon = ilon0; ilon < ilon0 + 5000000; ilon += step) {
                        MicroCache mc = nc.getSegmentFor(ilon, ilat);
                        if (mc == null || mc.getSize() == 0) continue;
                        nc.nodesMap = new OsmNodesMap();
                        int n = mc.getSize();
                        long[] ids = new long[n];
                        for (int i = 0; i < n; i++) ids[i] = mc.getIdForIndex(i);
                        for (long id : ids) readNode(nc, gd, way, id);
                    }
                }
            } finally {
                nc.close();
            }
        }
    }

    void readNode(NodesCache nc, GeometryDecoder gd, BExpressionContextWay way, long id) {
        OsmNode nd = nc.nodesMap.get((int) (id >> 32), (int) id);
        if (nd == null) {
            nd = new OsmNode(id);
            nd.setHollow();
            nc.nodesMap.put(nd);
        }
        if (!nc.obtainNonHollowNode(nd)) return;
        nodesSeen++;
        for (OsmLink l = nd.firstlink; l != null; l = l.getNext(nd)) {
            // Jede Verbindung steht genau einmal vorwärts (mit Merkmalen) im Segment
            if (l.descriptionBitmap == null || l.isReverse(nd)) continue;
            linksSeen++;
            int[] fs = featsFor(way, l.descriptionBitmap);
            if (fs.length == 0) continue;
            OsmNode t = l.getTarget(nd);
            int cnt = 2;
            OsmTransferNode first = l.geometry == null ? null : gd.decodeGeometry(l.geometry, nd, t, false);
            for (OsmTransferNode tn = first; tn != null; tn = tn.next) cnt++;
            Link k = new Link();
            k.lon = new int[cnt];
            k.lat = new int[cnt];
            int i = 0;
            k.lon[i] = nd.ilon; k.lat[i++] = nd.ilat;
            for (OsmTransferNode tn = first; tn != null; tn = tn.next) { k.lon[i] = tn.ilon; k.lat[i++] = tn.ilat; }
            k.lon[i] = t.ilon; k.lat[i] = t.ilat;
            k.a = nd.getIdFromPos();
            k.b = t.getIdFromPos();
            k.attr = fs[0];
            links.add(k);
            for (int j = 1; j < fs.length; j++) {        // gleiche Geometrie, weitere Ebene
                Link c = new Link();
                c.a = k.a; c.b = k.b; c.lon = k.lon; c.lat = k.lat; c.attr = fs[j];
                links.add(c);
            }
        }
    }

    // ------------------------------------------------------------------ POIs
    static final class Point {
        int x, y;            // Weltkoordinaten bei Zoom 14 (2^26)
        int minzoom;
        Object[] props;
    }

    final List<Point> points = new ArrayList<>();

    void readPois(File f, String tile) throws IOException {
        int lon0 = parseCoord(tile, 'E', 'W'), lat0 = parseCoord(tile, 'N', 'S');
        OsmRoutes osm = new OsmRoutes();
        Map<String, Integer> perCat = new TreeMap<>();
        // Haltestellen sind oft je Richtung eingetragen: gleiche Art + Name im
        // Umkreis von ~150 m nur einmal
        Map<String, List<long[]>> stops = new HashMap<>();
        java.util.Set<String> STOP_CATS = new java.util.HashSet<>(Arrays.asList("tram_stop", "bus_stop", "subway", "railway_station"));
        int[] dupStops = { 0 };
        osm.readPois(f, lon0, lat0, lon0 + 5, lat0 + 5, p -> {
            PoiCategories.Cat c = PoiCategories.classify(p.tags);
            if (c == null) return;
            if (STOP_CATS.contains(c.id)) {
                String nm = SearchIndex.displayName(p.tags);
                if (nm != null && !nm.isEmpty()) {
                    long wx = Math.round(lonToX(p.lon) * (1 << WORLD_SHIFT)), wy = Math.round(latToY(p.lat) * (1 << WORLD_SHIFT));
                    List<long[]> l = stops.computeIfAbsent(c.id + "|" + nm, k -> new ArrayList<>());
                    for (long[] q : l) if (Math.abs(q[0] - wx) < 350 && Math.abs(q[1] - wy) < 350) { dupStops[0]++; return; }
                    l.add(new long[] { wx, wy });
                }
            }
            List<Object> pr = new ArrayList<>();
            pr.add("cat"); pr.add(c.id);
            String name = SearchIndex.displayName(p.tags);   // Name vor Ort, lateinisch
            if (!name.isEmpty()) { pr.add("name"); pr.add(OsmRoutes.clip(name, 80)); }
            String ele = p.tags.get("ele");
            if (ele != null) {
                try {
                    int m = (int) Math.round(Double.parseDouble(ele.replace(",", ".").replaceAll("[^0-9.\\-]", "")));
                    if (m > -500 && m < 9000) { pr.add("ele"); pr.add(m); }
                } catch (NumberFormatException e) {
                    // keine gültige Höhe
                }
            }
            pr.addAll(PoiCategories.extras(c, p.tags));
            int prio = c.priority, mz = c.minzoom;
            if (c.id.equals("peak")) {
                // höhere Gipfel zuerst: 3000 m → 8, 2000 m → 12, 1000 m → 16; ab 2500 m schon ab Zoom 11
                Object e = null;
                for (int i = 0; i + 1 < pr.size(); i += 2) if ("ele".equals(pr.get(i))) e = pr.get(i + 1);
                if (e instanceof Integer) {
                    int m = (Integer) e;
                    prio = Math.max(4, 20 - m / 250);
                    if (m >= 2500) mz = 11;
                }
            }
            pr.add("pr"); pr.add(prio);
            pr.add("mz"); pr.add(mz);
            Point pt = new Point();
            pt.x = (int) Math.round(lonToX(p.lon) * (1 << WORLD_SHIFT));
            pt.y = (int) Math.round(latToY(p.lat) * (1 << WORLD_SHIFT));
            pt.minzoom = mz;
            pt.props = pr.toArray();
            points.add(pt);
            perCat.merge(c.id, 1, Integer::sum);
        });
        System.err.printf("  POIs: %d %s (%d doppelte Haltestellen)%n", points.size(), perCat, dupStops[0]);
    }

    // ------------------------------------------------------------------ Hausnummern
    // Nur in Zoom 14 (die App zeigt sie ab Zoom 17 durch Überzoomen).
    // Kompakt gespeichert: Ostösterreich hat weit über eine Million Adressen.
    final IntBuf addrX = new IntBuf(), addrY = new IntBuf();
    final List<String> addrNum = new ArrayList<>();

    void readAddresses(File f, String tile) throws IOException {
        int lon0 = parseCoord(tile, 'E', 'W'), lat0 = parseCoord(tile, 'N', 'S');
        java.util.HashSet<String> seen = new java.util.HashSet<>();
        Map<String, String> internNum = new HashMap<>();
        int dup = 0;
        try (java.io.BufferedReader r = OsmRoutes.open(f)) {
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
                    double[] c = SearchIndex.center(nodes);
                    if (c == null) continue;
                    x = c[0] / c[2];
                    y = c[1] / c[2];
                }
                if (Double.isNaN(x) || Double.isNaN(y) || x < lon0 || x >= lon0 + 5 || y < lat0 || y >= lat0 + 5) continue;
                // „12;14“ → „12, 14“; sehr lange Angaben kürzen
                String label = num.trim().replace(";", ", ");
                if (label.length() > 12) label = label.substring(0, 11) + "…";
                int wx = (int) Math.round(lonToX(x) * (1 << WORLD_SHIFT));
                int wy = (int) Math.round(latToY(y) * (1 << WORLD_SHIFT));
                // dieselbe Nummer als Knoten im Gebäude und am Gebäude selbst: nur einmal (Raster ~20 m)
                String key = label + "|" + (wx >> 7) + "|" + (wy >> 7);
                if (!seen.add(key)) { dup++; continue; }
                String in = internNum.get(label);
                if (in == null) { internNum.put(label, label); in = label; }
                addrX.add(wx);
                addrY.add(wy);
                addrNum.add(in);
            }
        }
        System.err.printf("  Hausnummern: %d (%d doppelt)%n", addrNum.size(), dup);
    }

    // ------------------------------------------------------------------ OSM-Routen
    void readOsmRoutes(File rels, File ways, String tile) throws IOException {
        int lon0 = parseCoord(tile, 'E', 'W'), lat0 = parseCoord(tile, 'N', 'S');
        OsmRoutes osm = new OsmRoutes();
        osm.readRelations(rels);
        final int[] count = { 0 };
        final List<Object[]> pending = new ArrayList<>();
        double m = 0.02;   // etwas Rand, damit Linien an der Kachelgrenze nicht abreißen
        final Map<Long, double[]> repr = new HashMap<>();    // je Route ein Punkt im Gebiet (für die Suche)
        osm.readWays(ways, lon0 - m, lat0 - m, lon0 + 5 + m, lat0 + 5 + m, w -> {
            count[0]++;
            int n = w.lon.length;
            double mlon = w.lon[n / 2], mlat = w.lat[n / 2];
            if (mlon >= lon0 && mlon < lon0 + 5 && mlat >= lat0 && mlat < lat0 + 5) {
                for (OsmRoutes.Route r : w.routes) repr.putIfAbsent(r.id, new double[] { mlon, mlat });
            }
            int[] ilon = new int[n], ilat = new int[n];
            for (int i = 0; i < n; i++) {
                ilon[i] = (int) Math.round((w.lon[i] + 180.0) * 1e6);
                ilat[i] = (int) Math.round((w.lat[i] + 90.0) * 1e6);
            }
            for (String type : new String[] { "hike", "bike", "mtb" }) {
                List<OsmRoutes.Route> rs = new ArrayList<>();
                for (OsmRoutes.Route r : w.routes) if (r.type.equals(type)) rs.add(r);
                if (rs.isEmpty()) continue;
                // wichtigste Route zuerst: höheres Netz, dann mit Nummer, dann Relations-ID
                rs.sort((x, y) -> x.net != y.net ? y.net - x.net
                        : x.ref.isEmpty() != y.ref.isEmpty() ? (x.ref.isEmpty() ? 1 : -1)
                        : Long.compare(x.id, y.id));
                Link k = new Link();
                k.lon = ilon;
                k.lat = ilat;
                // Endpunkte über die Position verbinden (gleiches Format wie BRouter-IDs)
                k.a = ((long) ilon[0] << 32) | (ilat[0] & 0xffffffffL);
                k.b = ((long) ilon[n - 1] << 32) | (ilat[n - 1] & 0xffffffffL);
                pending.add(new Object[] { k, type, rs });
            }
        });
        // Merkmale erst jetzt: die Ausdehnung jeder Route steht erst nach
        // dem Lesen aller Wege fest
        for (Object[] pd : pending) {
            Link k = (Link) pd[0];
            String type = (String) pd[1];
            @SuppressWarnings("unchecked") List<OsmRoutes.Route> rs = (List<OsmRoutes.Route>) pd[2];
            OsmRoutes.Route p = rs.get(0);
            List<Object> pr = new ArrayList<>();
            pr.add("t"); pr.add(type);
            pr.add("net"); pr.add(p.net);
            if (!p.ref.isEmpty()) { pr.add("ref"); pr.add(p.ref); }
            if (!p.osmc.isEmpty()) { pr.add("osmc"); pr.add(p.osmc); }
            if (!p.colour.isEmpty()) { pr.add("col"); pr.add(p.colour); }
            pr.add("info"); pr.add(infoJson(rs));
            Feat f = new Feat();
            f.layer = "routes";
            f.props = pr.toArray();
            f.minzoom = routeMinzoom(p.net);
            k.attr = intern(f);
            links.add(k);
        }
        System.err.printf("  OSM: %d Routen, %d Wege im Gebiet%n", osm.relations, count[0]);
        if (routesOut != null) writeRouteSearch(pending, repr);
    }

    /* Felswände (natural=cliff) als eigene Linien-Ebene „cliffs“ (ab Zoom 13).
     * OSM: die tiefere Seite liegt rechts der Wegrichtung. */
    int cliffCount = 0;
    void readCliffs(File f, String tile) throws IOException {
        int lon0 = parseCoord(tile, 'E', 'W'), lat0 = parseCoord(tile, 'N', 'S');
        Feat ft = new Feat();
        ft.layer = "cliffs";
        ft.props = new Object[0];
        ft.minzoom = 13;
        final int attr = intern(ft);
        double m = 0.02;
        OsmRoutes.readLines(f, lon0 - m, lat0 - m, lon0 + 5 + m, lat0 + 5 + m, w -> {
            int n = w.lon.length;
            int[] ilon = new int[n], ilat = new int[n];
            for (int i = 0; i < n; i++) {
                ilon[i] = (int) Math.round((w.lon[i] + 180.0) * 1e6);
                ilat[i] = (int) Math.round((w.lat[i] + 90.0) * 1e6);
            }
            Link k = new Link();
            k.lon = ilon;
            k.lat = ilat;
            // eigene Endpunkt-IDs: Felswände nicht mit anderen Linien verbinden
            k.a = (w.id << 1);
            k.b = (w.id << 1) | 1;
            k.attr = attr;
            links.add(k);
            cliffCount++;
        });
        System.err.printf("  Felswände: %d%n", cliffCount);
    }

    /* Regionale, nationale und internationale Routen für die Suche der App:
     * Zeilen im Format der Suchdatei, 9. Spalte „r:{json}“ (ID, Ausdehnung …) */
    File routesOut = null;

    void writeRouteSearch(List<Object[]> pending, Map<Long, double[]> repr) throws IOException {
        Map<Long, OsmRoutes.Route> all = new java.util.LinkedHashMap<>();
        for (Object[] pd : pending) {
            @SuppressWarnings("unchecked") List<OsmRoutes.Route> rs = (List<OsmRoutes.Route>) pd[2];
            for (OsmRoutes.Route r : rs) all.putIfAbsent(r.id, r);
        }
        int n = 0;
        try (java.io.Writer wr = new java.io.OutputStreamWriter(new java.io.FileOutputStream(routesOut), java.nio.charset.StandardCharsets.UTF_8)) {
            for (OsmRoutes.Route r : all.values()) {
                double[] p = repr.get(r.id);
                // auch lokale Wege (Stadtwanderwege, lokale Radwege) – mit Namen oder Nummer
                if (p == null || !r.hasBox()) continue;
                if (r.net < 2 && r.name.isEmpty()) continue;     // lokal nur mit Namen (sonst viele „Wanderweg 3“)
                String label = r.type.equals("bike") ? "Radweg" : r.type.equals("mtb") ? "MTB-Strecke" : "Wanderweg";
                String name = !r.name.isEmpty() ? r.name : !r.ref.isEmpty() ? label + " " + r.ref : "";
                if (name.isEmpty()) continue;
                String alt = !r.name.isEmpty() && !r.ref.isEmpty() ? r.ref : "";
                int rank = r.net >= 4 ? 6 : r.net == 3 ? 9 : r.net == 2 ? 14 : 18;
                StringBuilder j = new StringBuilder("{\"id\":").append(r.id).append(',')
                        .append(String.format(java.util.Locale.ROOT, "\"bb\":[%.4f,%.4f,%.4f,%.4f]", r.minx, r.miny, r.maxx, r.maxy))
                        .append(",\"n\":").append(r.net).append(",\"t\":").append(json(r.type));
                if (r.len > 0) j.append(",\"l\":").append(Math.round(r.len / 100.0) / 10.0);   // km
                if (!r.ref.isEmpty()) j.append(",\"r\":").append(json(r.ref));
                if (!r.name.isEmpty()) j.append(",\"nm\":").append(json(r.name));
                if (!r.osmc.isEmpty()) j.append(",\"o\":").append(json(r.osmc));
                j.append('}');
                String clean = name.replace('\t', ' ').replace('\n', ' ').replace('|', '/');
                wr.write(clean + "\t" + alt.replace('\t', ' ').replace('|', '/') + "\troute_" + r.type + "\t"
                        + String.format(java.util.Locale.ROOT, "%.5f\t%.5f", p[0], p[1]) + "\t\t\t" + rank + "\tr:"
                        + j.toString().replace('\t', ' ') + "\n");
                n++;
            }
        }
        System.err.printf("  Routen für die Suche: %d%n", n);
    }

    static String infoJson(List<OsmRoutes.Route> rs) {
        StringBuilder b = new StringBuilder("[");
        for (int i = 0; i < rs.size() && i < 6; i++) {
            OsmRoutes.Route r = rs.get(i);
            if (i > 0) b.append(',');
            b.append("{\"n\":").append(r.net);
            if (!r.ref.isEmpty()) b.append(",\"r\":").append(json(r.ref));
            if (!r.name.isEmpty()) b.append(",\"nm\":").append(json(r.name));
            if (!r.osmc.isEmpty()) b.append(",\"o\":").append(json(r.osmc));
            // Relations-ID und Ausdehnung → „Ganze Route anzeigen“ in der App.
            // Nach der ID folgt immer ein Komma (App sucht nach "id":123,)
            if (r.hasBox()) b.append(String.format(java.util.Locale.ROOT,
                    ",\"id\":%d,\"bb\":[%.4f,%.4f,%.4f,%.4f]", r.id, r.minx, r.miny, r.maxx, r.maxy));
            b.append('}');
        }
        return b.append(']').toString();
    }

    static String json(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') b.append('\\').append(c);
            else if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
            else b.append(c);
        }
        return b.append('"').toString();
    }

    static int parseCoord(String tile, char pos, char neg) {
        // E15_N45 → 15 bzw. 45
        for (String part : tile.split("_")) {
            if (part.isEmpty()) continue;
            char c = part.charAt(0);
            if (c == pos) return Integer.parseInt(part.substring(1));
            if (c == neg) return -Integer.parseInt(part.substring(1));
        }
        throw new IllegalArgumentException("ungültiger Kachelname: " + tile);
    }

    // ------------------------------------------------------------------ Linien zusammenfügen
    static final class Line {
        int attr;
        int[] x, y;     // Weltkoordinaten bei Zoom 14 (2^26 Einheiten)
    }

    final List<Line> lines = new ArrayList<>();

    void mergeLinks() {
        // je Merkmalsgruppe: Knoten → Verbindungen
        Map<Integer, List<Integer>> byAttr = new HashMap<>();
        for (int i = 0; i < links.size(); i++) byAttr.computeIfAbsent(links.get(i).attr, k -> new ArrayList<>()).add(i);
        boolean[] used = new boolean[links.size()];
        for (Map.Entry<Integer, List<Integer>> g : byAttr.entrySet()) {
            Map<Long, List<Integer>> adj = new HashMap<>();
            for (int li : g.getValue()) {
                Link k = links.get(li);
                adj.computeIfAbsent(k.a, z -> new ArrayList<>(2)).add(li);
                adj.computeIfAbsent(k.b, z -> new ArrayList<>(2)).add(li);
            }
            // zuerst von Enden und Verzweigungen aus, danach übrige Ringe
            for (int pass = 0; pass < 2; pass++) {
                for (int li : g.getValue()) {
                    if (used[li]) continue;
                    Link k = links.get(li);
                    long start;
                    if (adj.get(k.a).size() != 2) start = k.a;
                    else if (adj.get(k.b).size() != 2) start = k.b;
                    else if (pass == 1) start = k.a;
                    else continue;
                    walk(li, start, adj, used, g.getKey(), directed(g.getKey()));
                }
            }
        }
        links.clear();
    }

    /** Einbahn: die Linie muss in Wegrichtung bleiben */
    boolean directed(int attr) {
        for (Object o : feats.get(attr).props) if ("ow".equals(o)) return true;
        return false;
    }

    void walk(int li, long start, Map<Long, List<Integer>> adj, boolean[] used, int attr, boolean directed) {
        IntBuf lon = new IntBuf(), lat = new IntBuf();
        long cur = start;
        int curLink = li;
        boolean dir0 = links.get(li).a == start;
        while (true) {
            Link k = links.get(curLink);
            boolean fwd = k.a == cur;
            if (directed && fwd != dir0) break;     // Richtung wechselt: eigene Linie
            used[curLink] = true;
            int n = k.lon.length;
            for (int j = 0; j < n; j++) {
                int idx = fwd ? j : n - 1 - j;
                if (j == 0 && lon.size > 0) continue;   // gemeinsamer Knoten
                lon.add(k.lon[idx]);
                lat.add(k.lat[idx]);
            }
            cur = fwd ? k.b : k.a;
            List<Integer> nb = adj.get(cur);
            if (nb == null || nb.size() != 2) break;
            int next = nb.get(0) == curLink ? nb.get(1) : nb.get(0);
            if (used[next]) break;
            curLink = next;
        }
        if (directed && !dir0) {                    // gegen die Wegrichtung gesammelt → umdrehen
            for (int i = 0, j = lon.size - 1; i < j; i++, j--) {
                int t = lon.a[i]; lon.a[i] = lon.a[j]; lon.a[j] = t;
                t = lat.a[i]; lat.a[i] = lat.a[j]; lat.a[j] = t;
            }
        }
        Line ln = new Line();
        ln.attr = attr;
        ln.x = new int[lon.size];
        ln.y = new int[lat.size];
        for (int i = 0; i < lon.size; i++) {
            double dlon = lon.a[i] / 1e6 - 180.0, dlat = lat.a[i] / 1e6 - 90.0;
            ln.x[i] = (int) Math.round(lonToX(dlon) * (1 << WORLD_SHIFT));
            ln.y[i] = (int) Math.round(latToY(dlat) * (1 << WORLD_SHIFT));
        }
        lines.add(ln);
    }

    static double lonToX(double lon) { return (lon + 180.0) / 360.0; }

    static double latToY(double lat) {
        double s = Math.sin(Math.toRadians(Math.max(-85.0511, Math.min(85.0511, lat))));
        return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
    }

    // ------------------------------------------------------------------ Kacheln
    void writeTiles(String tile, File out) throws IOException {
        int lon0 = parseCoord(tile, 'E', 'W'), lat0 = parseCoord(tile, 'N', 'S');
        File tmp = new File(out.getParentFile(), "." + out.getName() + ".tmp");
        try (PmtilesWriter w = new PmtilesWriter(tmp)) {
            for (int z = MIN_ZOOM; z <= MAX_ZOOM; z++) {
                TreeMap<Long, Map<String, MvtTile>> tiles = new TreeMap<>();   // nach PMTiles-ID sortiert
                int shift = MAX_ZOOM - z;                        // Welt (Zoom 14) → Zoom z, Einheiten 1/4096 Kachel
                double tol = z >= MAX_ZOOM ? 1.0 : 3.0;
                for (Line ln : lines) {
                    Feat a = feats.get(ln.attr);
                    if (z < a.minzoom) continue;
                    long[] xs = new long[ln.x.length], ys = new long[ln.y.length];
                    for (int i = 0; i < xs.length; i++) {
                        xs[i] = ln.x[i] >> shift;
                        ys[i] = ln.y[i] >> shift;
                    }
                    int[] keep = Simplify.douglasPeucker(xs, ys, tol);
                    if (keep.length < 2) continue;
                    long[] sx = new long[keep.length], sy = new long[keep.length];
                    for (int i = 0; i < keep.length; i++) { sx[i] = xs[keep[i]]; sy[i] = ys[keep[i]]; }
                    for (int s = 0; s < sx.length - 1; s += CHUNK - 1) {
                        int e = Math.min(sx.length, s + CHUNK);
                        addChunk(tiles, z, a, sx, sy, s, e);
                    }
                }
                for (Point p : points) {
                    if (z < p.minzoom) continue;
                    long wx = p.x >> shift, wy = p.y >> shift;
                    long tx = wx >> 12, ty = wy >> 12;
                    long id = PmtilesWriter.zxyToTileId(z, tx, ty);
                    tiles.computeIfAbsent(id, k -> new TreeMap<>()).computeIfAbsent("pois", MvtTile::new)
                            .addPoint((int) (wx - (tx << 12)), (int) (wy - (ty << 12)), p.props);
                }
                if (z == MAX_ZOOM) {
                    for (int i = 0; i < addrNum.size(); i++) {
                        long wx = addrX.a[i], wy = addrY.a[i];
                        long tx = wx >> 12, ty = wy >> 12;
                        long id = PmtilesWriter.zxyToTileId(z, tx, ty);
                        tiles.computeIfAbsent(id, k -> new TreeMap<>()).computeIfAbsent("addr", MvtTile::new)
                                .addPoint((int) (wx - (tx << 12)), (int) (wy - (ty << 12)), new Object[] { "hn", addrNum.get(i) });
                    }
                }
                for (Map.Entry<Long, Map<String, MvtTile>> t : tiles.entrySet()) {
                    byte[] data = MvtTile.encodeTile(t.getValue().values());
                    if (data != null) w.addTile(t.getKey(), data);
                }
                System.err.printf("  Zoom %d: %d Kacheln%n", z, tiles.size());
            }
            String meta = "{\"name\":\"andromeda-trails\",\"description\":\"Wege (SAC-Skala) aus BRouter-Segment "
                    + tile + ", Routen aus " + (osmRoutes ? "OpenStreetMap" : "BRouter-Segment")
                    + "\",\"attribution\":\"© OpenStreetMap-Mitwirkende\",\"type\":\"overlay\",\"format\":\"pbf\","
                    + "\"vector_layers\":[{\"id\":\"trails\",\"minzoom\":11,\"maxzoom\":" + MAX_ZOOM + ",\"fields\":{"
                    + "\"sac\":\"Number\",\"mtbs\":\"Number\",\"vis\":\"Number\",\"tt\":\"Number\",\"fer\":\"Number\","
                    + "\"acc\":\"Number\",\"bk\":\"Number\",\"ow\":\"Number\",\"sm\":\"Number\","
                    + "\"hw\":\"String\",\"surf\":\"String\"}},"
                    + "{\"id\":\"routes\",\"minzoom\":" + MIN_ZOOM + ",\"maxzoom\":" + MAX_ZOOM + ",\"fields\":{"
                    + "\"t\":\"String\",\"net\":\"Number\",\"ref\":\"String\",\"osmc\":\"String\",\"col\":\"String\","
                    + "\"info\":\"String\"}},"
                    + "{\"id\":\"pois\",\"minzoom\":11,\"maxzoom\":" + MAX_ZOOM + ",\"fields\":{"
                    + "\"cat\":\"String\",\"name\":\"String\",\"ele\":\"Number\",\"pr\":\"Number\",\"mz\":\"Number\","
                    + "\"oh\":\"String\",\"ph\":\"String\",\"web\":\"String\",\"fee\":\"Number\",\"ms\":\"String\",\"sp\":\"String\"}}"
                    + (cliffCount == 0 ? "" : ",{\"id\":\"cliffs\",\"minzoom\":13,\"maxzoom\":" + MAX_ZOOM + ",\"fields\":{}}")
                    + (addrNum.isEmpty() ? "" : ",{\"id\":\"addr\",\"minzoom\":" + MAX_ZOOM + ",\"maxzoom\":" + MAX_ZOOM
                        + ",\"fields\":{\"hn\":\"String\"}}")
                    + "]}";
            w.finish(meta, MIN_ZOOM, MAX_ZOOM, lon0, lat0, lon0 + 5, lat0 + 5);
        }
        Files.move(tmp.toPath(), out.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    void addChunk(TreeMap<Long, Map<String, MvtTile>> tiles, int z, Feat a, long[] x, long[] y, int s, int e) {
        long minx = Long.MAX_VALUE, miny = Long.MAX_VALUE, maxx = Long.MIN_VALUE, maxy = Long.MIN_VALUE;
        for (int i = s; i < e; i++) {
            minx = Math.min(minx, x[i]); maxx = Math.max(maxx, x[i]);
            miny = Math.min(miny, y[i]); maxy = Math.max(maxy, y[i]);
        }
        int max = (1 << z) - 1;
        int tx0 = (int) Math.max(0, (minx - MvtTile.BUFFER) >> 12), tx1 = (int) Math.min(max, (maxx + MvtTile.BUFFER) >> 12);
        int ty0 = (int) Math.max(0, (miny - MvtTile.BUFFER) >> 12), ty1 = (int) Math.min(max, (maxy + MvtTile.BUFFER) >> 12);
        for (int tx = tx0; tx <= tx1; tx++) {
            for (int ty = ty0; ty <= ty1; ty++) {
                List<int[]> parts = Clip.polyline(x, y, s, e, (long) tx << 12, (long) ty << 12);
                if (parts.isEmpty()) continue;
                long id = PmtilesWriter.zxyToTileId(z, tx, ty);
                MvtTile t = tiles.computeIfAbsent(id, k -> new TreeMap<>())
                        .computeIfAbsent(a.layer, MvtTile::new);
                t.addLine(parts, a.props);
            }
        }
    }

    static Object[] props(Attr a) {
        List<Object> p = new ArrayList<>();
        if (a.sac > 0) { p.add("sac"); p.add(a.sac); }
        if (a.mtbs > 0) { p.add("mtbs"); p.add(a.mtbs); }
        if (a.vis > 0) { p.add("vis"); p.add(a.vis); }
        if (a.tt > 0) { p.add("tt"); p.add(a.tt); }
        if (a.fer > 0) { p.add("fer"); p.add(a.fer); }
        if (a.acc > 0) { p.add("acc"); p.add(a.acc); p.add("bk"); p.add(a.bk); }
        if (a.ow != 0) { p.add("ow"); p.add(a.ow); }
        if (a.prv > 0) { p.add("prv"); p.add(a.prv); }
        // Belag-Zustand nur bei Forstwegen (Pfade mit smoothness=impassable sind oft gute Steige)
        if (a.sm > 0 && a.hw.equals("track")) { p.add("sm"); p.add(a.sm); }
        if (!a.hw.isEmpty()) { p.add("hw"); p.add(a.hw); }
        if (!a.surf.isEmpty()) { p.add("surf"); p.add(a.surf); }
        return p.toArray();
    }

    // ------------------------------------------------------------------ Hilfen
    static final class IntBuf {
        int[] a = new int[64];
        int size;

        void add(int v) {
            if (size == a.length) a = Arrays.copyOf(a, size * 2);
            a[size++] = v;
        }
    }

    public static void main(String[] args) throws Exception {
        String seg = null, lookups = null, tile = null, out = null, rels = null, ways = null, pois = null, addr = null, routesOutArg = null, cliffs = null;
        for (int i = 0; i + 1 < args.length; i += 2) {
            switch (args[i]) {
                case "--segments": seg = args[i + 1]; break;
                case "--lookups": lookups = args[i + 1]; break;
                case "--tile": tile = args[i + 1]; break;
                case "--out": out = args[i + 1]; break;
                case "--routes-rels": rels = args[i + 1]; break;
                case "--routes-ways": ways = args[i + 1]; break;
                case "--pois": pois = args[i + 1]; break;
                case "--addr": addr = args[i + 1]; break;
                case "--routes-out": routesOutArg = args[i + 1]; break;
                case "--cliffs": cliffs = args[i + 1]; break;
                default: break;
            }
        }
        if (seg == null || lookups == null || tile == null || out == null || !tile.matches("[EW]\\d{1,3}_[NS]\\d{1,2}")) {
            System.err.println("Aufruf: TrailTiler --segments DIR --lookups lookups.dat --tile E15_N45 --out datei.pmtiles");
            System.exit(2);
        }
        long t0 = System.currentTimeMillis();
        TrailTiler tt = new TrailTiler();
        if (routesOutArg != null) tt.routesOut = new File(routesOutArg);
        tt.osmRoutes = rels != null && ways != null && new File(rels).isFile() && new File(ways).isFile();
        tt.readSegments(new File(seg), new File(lookups), tile);
        System.err.printf("%s: %d Knoten, %d Verbindungen gelesen, %d für die Wege-Ebene%n",
                tile, tt.nodesSeen, tt.linksSeen, tt.links.size());
        if (tt.osmRoutes) tt.readOsmRoutes(new File(rels), new File(ways), tile);
        if (pois != null && new File(pois).isFile()) tt.readPois(new File(pois), tile);
        if (addr != null && new File(addr).isFile()) tt.readAddresses(new File(addr), tile);
        if (cliffs != null && new File(cliffs).isFile()) tt.readCliffs(new File(cliffs), tile);
        tt.mergeLinks();
        System.err.printf("  zu %d Linien zusammengefügt (%d Merkmalsgruppen)%n", tt.lines.size(), tt.feats.size());
        tt.writeTiles(tile, new File(out));
        System.err.printf("fertig in %d s: %s (%d kB)%n", (System.currentTimeMillis() - t0) / 1000,
                out, new File(out).length() / 1024);
    }
}
