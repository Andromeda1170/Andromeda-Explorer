package com.andromedaexplorer.trails;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPOutputStream;

/**
 * Eine Vektorkachel (Mapbox Vector Tile 2.1) mit einer Ebene aus Linien.
 * Protobuf wird von Hand geschrieben — es sind nur wenige Felder.
 */
final class MvtTile {
    static final int EXTENT = 4096;
    static final int BUFFER = 64;

    private final String layer;
    private final Map<String, Integer> keys = new LinkedHashMap<>();
    private final Map<Object, Integer> values = new LinkedHashMap<>();
    private final ByteArrayOutputStream features = new ByteArrayOutputStream();
    private int count;

    MvtTile(String layer) { this.layer = layer; }

    /** parts: Teilstücke [x0, y0, x1, y1, …]; props: Schlüssel, Wert, Schlüssel, Wert … */
    void addLine(List<int[]> parts, Object[] props) {
        Buf tags = new Buf();
        for (int i = 0; i + 1 < props.length; i += 2) {
            String k = (String) props[i];
            Object v = props[i + 1];
            tags.varint(keys.computeIfAbsent(k, z -> keys.size()));
            tags.varint(values.computeIfAbsent(v, z -> values.size()));
        }
        Buf geom = new Buf();
        int cx = 0, cy = 0;
        for (int[] p : parts) {
            int n = p.length / 2;
            geom.varint(command(1, 1));
            geom.varint(zigzag(p[0] - cx));
            geom.varint(zigzag(p[1] - cy));
            cx = p[0];
            cy = p[1];
            geom.varint(command(2, n - 1));
            for (int i = 1; i < n; i++) {
                geom.varint(zigzag(p[2 * i] - cx));
                geom.varint(zigzag(p[2 * i + 1] - cy));
                cx = p[2 * i];
                cy = p[2 * i + 1];
            }
        }
        Buf f = new Buf();
        f.bytesField(2, tags.toByteArray());   // tags (packed)
        f.varintField(3, 2);                    // type = LINESTRING
        f.bytesField(4, geom.toByteArray());   // geometry (packed)
        Buf wrap = new Buf();
        wrap.bytesField(2, f.toByteArray());   // Layer.features
        features.write(wrap.a, 0, wrap.n);
        count++;
    }

    /** Punkt in Kachelkoordinaten; props: Schlüssel, Wert, … */
    void addPoint(int x, int y, Object[] props) {
        Buf tags = new Buf();
        for (int i = 0; i + 1 < props.length; i += 2) {
            String k = (String) props[i];
            Object v = props[i + 1];
            tags.varint(keys.computeIfAbsent(k, z -> keys.size()));
            tags.varint(values.computeIfAbsent(v, z -> values.size()));
        }
        Buf geom = new Buf();
        geom.varint(command(1, 1));
        geom.varint(zigzag(x));
        geom.varint(zigzag(y));
        Buf f = new Buf();
        f.bytesField(2, tags.toByteArray());
        f.varintField(3, 1);                    // type = POINT
        f.bytesField(4, geom.toByteArray());
        Buf wrap = new Buf();
        wrap.bytesField(2, f.toByteArray());
        features.write(wrap.a, 0, wrap.n);
        count++;
    }

    /** Ebene als Teil einer Kachel (Tile.layers) oder null, wenn leer */
    byte[] layerBytes() {
        if (count == 0) return null;
        Buf l = new Buf();
        l.varintField(15, 2);                               // version
        l.bytesField(1, layer.getBytes(StandardCharsets.UTF_8));
        byte[] fb = features.toByteArray();
        l.raw(fb);
        for (String k : keys.keySet()) l.bytesField(3, k.getBytes(StandardCharsets.UTF_8));
        for (Object v : values.keySet()) {
            Buf vb = new Buf();
            if (v instanceof Integer) vb.varintField(5, (Integer) v);    // uint_value
            else vb.bytesField(1, v.toString().getBytes(StandardCharsets.UTF_8));
            l.bytesField(4, vb.toByteArray());
        }
        l.varintField(5, EXTENT);
        Buf t = new Buf();
        t.bytesField(3, l.toByteArray());
        return t.toByteArray();
    }

    /** mehrere Ebenen zu einer gzip-komprimierten Kachel; null, wenn alle leer */
    static byte[] encodeTile(Iterable<MvtTile> layers) throws IOException {
        ByteArrayOutputStream raw = new ByteArrayOutputStream();
        for (MvtTile t : layers) {
            byte[] b = t.layerBytes();
            if (b != null) raw.write(b);
        }
        if (raw.size() == 0) return null;
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        try (GZIPOutputStream gz = new GZIPOutputStream(bo)) {
            raw.writeTo(gz);
        }
        return bo.toByteArray();
    }

    static int command(int id, int count) { return (id & 7) | (count << 3); }

    static int zigzag(int v) { return (v << 1) ^ (v >> 31); }

    /** einfacher Protobuf-Puffer */
    static final class Buf {
        byte[] a = new byte[64];
        int n;

        void raw(byte[] b) {
            ensure(b.length);
            System.arraycopy(b, 0, a, n, b.length);
            n += b.length;
        }

        void varint(long v) {
            ensure(10);
            while ((v & ~0x7FL) != 0) {
                a[n++] = (byte) ((v & 0x7F) | 0x80);
                v >>>= 7;
            }
            a[n++] = (byte) v;
        }

        void varintField(int field, long v) {
            varint((long) field << 3);
            varint(v);
        }

        void bytesField(int field, byte[] b) {
            varint(((long) field << 3) | 2);
            varint(b.length);
            raw(b);
        }

        byte[] toByteArray() { return java.util.Arrays.copyOf(a, n); }

        private void ensure(int k) {
            if (n + k > a.length) a = java.util.Arrays.copyOf(a, Math.max(a.length * 2, n + k));
        }
    }

    static List<int[]> single(int[] p) {
        List<int[]> l = new ArrayList<>();
        l.add(p);
        return l;
    }
}
