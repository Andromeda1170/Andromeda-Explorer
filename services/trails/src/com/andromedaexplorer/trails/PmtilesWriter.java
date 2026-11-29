package com.andromedaexplorer.trails;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.GZIPOutputStream;

/**
 * Schreibt eine PMTiles-Datei (Version 3). Kacheln müssen in aufsteigender
 * Kachel-ID übergeben werden; die Daten liegen dann geordnet ("clustered").
 * Aufbau: Kopf | Wurzelverzeichnis | Metadaten | Blattverzeichnisse | Kacheln
 */
final class PmtilesWriter implements Closeable {
    private static final int HEADER = 127;
    private static final int ROOT_MAX = 16384 - HEADER;

    static final class Entry {
        long tileId, offset;
        int length, runLength;

        Entry(long tileId, long offset, int length, int runLength) {
            this.tileId = tileId;
            this.offset = offset;
            this.length = length;
            this.runLength = runLength;
        }
    }

    private final File out;
    private final File data;
    private final OutputStream dataOut;
    private final List<Entry> entries = new ArrayList<>();
    private long dataLen;
    private long lastId = -1;

    PmtilesWriter(File out) throws IOException {
        this.out = out;
        this.data = new File(out.getPath() + ".data");
        this.dataOut = new java.io.BufferedOutputStream(new FileOutputStream(data), 1 << 16);
    }

    void addTile(long tileId, byte[] bytes) throws IOException {
        if (tileId <= lastId) throw new IllegalStateException("Kachel-IDs nicht aufsteigend");
        lastId = tileId;
        entries.add(new Entry(tileId, dataLen, bytes.length, 1));
        dataOut.write(bytes);
        dataLen += bytes.length;
    }

    void finish(String metadataJson, int minZoom, int maxZoom, double w, double s, double e, double n) throws IOException {
        dataOut.close();
        byte[] meta = gzip(metadataJson.getBytes(StandardCharsets.UTF_8));
        byte[] root;
        byte[] leaves = new byte[0];
        byte[] all = gzip(serialize(entries));
        if (all.length <= ROOT_MAX) {
            root = all;
        } else {
            // Blattverzeichnisse, bis das Wurzelverzeichnis in die ersten 16 kB passt
            int leafSize = 4096;
            while (true) {
                List<Entry> rootEntries = new ArrayList<>();
                ByteArrayOutputStream lb = new ByteArrayOutputStream();
                for (int i = 0; i < entries.size(); i += leafSize) {
                    List<Entry> part = entries.subList(i, Math.min(entries.size(), i + leafSize));
                    byte[] leaf = gzip(serialize(part));
                    rootEntries.add(new Entry(part.get(0).tileId, lb.size(), leaf.length, 0));
                    lb.write(leaf);
                }
                root = gzip(serialize(rootEntries));
                if (root.length <= ROOT_MAX) {
                    leaves = lb.toByteArray();
                    break;
                }
                leafSize *= 2;
            }
        }
        long rootOff = HEADER, metaOff = rootOff + root.length, leafOff = metaOff + meta.length;
        long dataOff = leafOff + leaves.length;

        ByteBuffer h = ByteBuffer.allocate(HEADER).order(ByteOrder.LITTLE_ENDIAN);
        h.put("PMTiles".getBytes(StandardCharsets.US_ASCII));
        h.put((byte) 3);
        h.putLong(rootOff).putLong(root.length);
        h.putLong(metaOff).putLong(meta.length);
        h.putLong(leafOff).putLong(leaves.length);
        h.putLong(dataOff).putLong(dataLen);
        h.putLong(entries.size());           // adressierte Kacheln
        h.putLong(entries.size());           // Einträge
        h.putLong(entries.size());           // verschiedene Inhalte
        h.put((byte) 1);                     // clustered
        h.put((byte) 2);                     // interne Kompression: gzip
        h.put((byte) 2);                     // Kachel-Kompression: gzip
        h.put((byte) 1);                     // Kacheltyp: MVT
        h.put((byte) minZoom).put((byte) maxZoom);
        h.putInt(e7(w)).putInt(e7(s)).putInt(e7(e)).putInt(e7(n));
        h.put((byte) Math.min(maxZoom, Math.max(minZoom, 10)));
        h.putInt(e7((w + e) / 2)).putInt(e7((s + n) / 2));

        try (OutputStream o = new java.io.BufferedOutputStream(new FileOutputStream(out), 1 << 16);
             InputStream in = new FileInputStream(data)) {
            o.write(h.array());
            o.write(root);
            o.write(meta);
            o.write(leaves);
            in.transferTo(o);
        }
        data.delete();
    }

    @Override
    public void close() throws IOException {
        dataOut.close();
        data.delete();
    }

    static int e7(double v) { return (int) Math.round(v * 1e7); }

    static byte[] serialize(List<Entry> es) throws IOException {
        MvtTile.Buf b = new MvtTile.Buf();
        b.varint(es.size());
        long last = 0;
        for (Entry e : es) { b.varint(e.tileId - last); last = e.tileId; }
        for (Entry e : es) b.varint(e.runLength);
        for (Entry e : es) b.varint(e.length);
        for (int i = 0; i < es.size(); i++) {
            Entry e = es.get(i);
            if (i > 0 && e.offset == es.get(i - 1).offset + es.get(i - 1).length) b.varint(0);
            else b.varint(e.offset + 1);
        }
        return b.toByteArray();
    }

    static byte[] gzip(byte[] in) throws IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        try (GZIPOutputStream gz = new GZIPOutputStream(bo)) {
            gz.write(in);
        }
        return bo.toByteArray();
    }

    /** z/x/y → PMTiles-Kachel-ID (Hilbert-Kurve je Zoomstufe) */
    static long zxyToTileId(int z, long x, long y) {
        long acc = 0;
        for (int a = 0; a < z; a++) acc += (1L << a) * (1L << a);
        long n = 1L << z;
        long d = 0;
        long xx = x, yy = y;
        for (long s = n / 2; s > 0; s /= 2) {
            long rx = (xx & s) > 0 ? 1 : 0;
            long ry = (yy & s) > 0 ? 1 : 0;
            d += s * s * ((3 * rx) ^ ry);
            // drehen
            if (ry == 0) {
                if (rx == 1) {
                    xx = s - 1 - xx;
                    yy = s - 1 - yy;
                }
                long t = xx;
                xx = yy;
                yy = t;
            }
        }
        return acc + d;
    }
}
