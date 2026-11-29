package com.andromedaexplorer.trails;

import java.util.ArrayDeque;
import java.util.Arrays;

/** Linien vereinfachen (Douglas-Peucker, ohne Rekursion). */
final class Simplify {
    private Simplify() { }

    /** Indizes der Punkte, die bleiben; doppelte Nachbarpunkte fallen weg. */
    static int[] douglasPeucker(long[] x, long[] y, double tol) {
        int n = x.length;
        // zuerst identische Nachbarn entfernen
        int[] idx = new int[n];
        int m = 0;
        for (int i = 0; i < n; i++) {
            if (m > 0 && x[idx[m - 1]] == x[i] && y[idx[m - 1]] == y[i]) continue;
            idx[m++] = i;
        }
        if (m <= 2) return Arrays.copyOf(idx, m);
        boolean[] keep = new boolean[m];
        keep[0] = keep[m - 1] = true;
        double tol2 = tol * tol;
        ArrayDeque<int[]> stack = new ArrayDeque<>();
        stack.push(new int[] { 0, m - 1 });
        while (!stack.isEmpty()) {
            int[] r = stack.pop();
            int a = r[0], b = r[1];
            if (b - a < 2) continue;
            double ax = x[idx[a]], ay = y[idx[a]], bx = x[idx[b]], by = y[idx[b]];
            double dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
            double best = -1;
            int bi = -1;
            for (int i = a + 1; i < b; i++) {
                double px = x[idx[i]], py = y[idx[i]], d2;
                if (len2 == 0) {
                    d2 = (px - ax) * (px - ax) + (py - ay) * (py - ay);
                } else {
                    double t = ((px - ax) * dx + (py - ay) * dy) / len2;
                    t = Math.max(0, Math.min(1, t));
                    double qx = ax + t * dx - px, qy = ay + t * dy - py;
                    d2 = qx * qx + qy * qy;
                }
                if (d2 > best) { best = d2; bi = i; }
            }
            if (best > tol2) {
                keep[bi] = true;
                stack.push(new int[] { a, bi });
                stack.push(new int[] { bi, b });
            }
        }
        int k = 0;
        int[] out = new int[m];
        for (int i = 0; i < m; i++) if (keep[i]) out[k++] = idx[i];
        return Arrays.copyOf(out, k);
    }
}
