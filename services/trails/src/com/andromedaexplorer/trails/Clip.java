package com.andromedaexplorer.trails;

import java.util.ArrayList;
import java.util.List;

/** Linien auf eine Kachel (mit Rand) zuschneiden. */
final class Clip {
    private Clip() { }

    /**
     * Schneidet die Punkte s..e-1 auf die Kachel mit Ursprung (ox, oy) zu.
     * Ergebnis: Teilstücke in Kachelkoordinaten [x0, y0, x1, y1, …],
     * jedes mit mindestens zwei verschiedenen Punkten.
     */
    static List<int[]> polyline(long[] x, long[] y, int s, int e, long ox, long oy) {
        final double min = -MvtTile.BUFFER, max = MvtTile.EXTENT + MvtTile.BUFFER;
        List<int[]> out = new ArrayList<>();
        IntList cur = null;
        for (int i = s; i < e - 1; i++) {
            double x0 = x[i] - ox, y0 = y[i] - oy, x1 = x[i + 1] - ox, y1 = y[i + 1] - oy;
            double[] t = liangBarsky(x0, y0, x1, y1, min, max);
            if (t == null) {
                cur = flush(out, cur);
                continue;
            }
            double dx = x1 - x0, dy = y1 - y0;
            int ax = (int) Math.round(x0 + t[0] * dx), ay = (int) Math.round(y0 + t[0] * dy);
            int bx = (int) Math.round(x0 + t[1] * dx), by = (int) Math.round(y0 + t[1] * dy);
            if (cur == null || t[0] > 0) {
                cur = flush(out, cur);
                cur = new IntList();
                cur.add2(ax, ay);
            }
            cur.add2(bx, by);
            if (t[1] < 1) cur = flush(out, cur);
        }
        flush(out, cur);
        return out;
    }

    private static IntList flush(List<int[]> out, IntList cur) {
        if (cur != null) {
            int[] p = cur.dedupe();
            if (p.length >= 4) out.add(p);
        }
        return null;
    }

    /** Parameterbereich [t0, t1] des Abschnitts im Rechteck, sonst null. */
    static double[] liangBarsky(double x0, double y0, double x1, double y1, double min, double max) {
        double t0 = 0, t1 = 1, dx = x1 - x0, dy = y1 - y0;
        double[] p = { -dx, dx, -dy, dy };
        double[] q = { x0 - min, max - x0, y0 - min, max - y0 };
        for (int i = 0; i < 4; i++) {
            if (p[i] == 0) {
                if (q[i] < 0) return null;
            } else {
                double r = q[i] / p[i];
                if (p[i] < 0) {
                    if (r > t1) return null;
                    if (r > t0) t0 = r;
                } else {
                    if (r < t0) return null;
                    if (r < t1) t1 = r;
                }
            }
        }
        return new double[] { t0, t1 };
    }

    static final class IntList {
        int[] a = new int[32];
        int n;

        void add2(int x, int y) {
            if (n + 2 > a.length) a = java.util.Arrays.copyOf(a, a.length * 2);
            a[n++] = x;
            a[n++] = y;
        }

        int[] dedupe() {
            int[] o = new int[n];
            int k = 0;
            for (int i = 0; i < n; i += 2) {
                if (k >= 2 && o[k - 2] == a[i] && o[k - 1] == a[i + 1]) continue;
                o[k++] = a[i];
                o[k++] = a[i + 1];
            }
            return java.util.Arrays.copyOf(o, k);
        }
    }
}
