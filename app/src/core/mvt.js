/* ============================================================
 * Minimaler Encoder für Vektorkacheln (Mapbox Vector Tile 2.1)
 * Nur Linien, eine Ebene je Aufruf — genug für die Höhenlinien.
 * ============================================================ */

class Pbf {
  constructor() { this.buf = new Uint8Array(1024); this.pos = 0; }
  ensure(n) {
    if (this.pos + n <= this.buf.length) return;
    let len = this.buf.length * 2;
    while (len < this.pos + n) len *= 2;
    const b = new Uint8Array(len);
    b.set(this.buf.subarray(0, this.pos));
    this.buf = b;
  }
  varint(v) {                       // v ≥ 0, < 2^53
    this.ensure(10);
    while (v > 0x7f) {
      this.buf[this.pos++] = (v & 0x7f) | 0x80;
      v = Math.floor(v / 128);
    }
    this.buf[this.pos++] = v;
  }
  tag(field, wire) { this.varint(field * 8 + wire); }
  bytes(field, arr) {
    this.tag(field, 2);
    this.varint(arr.length);
    this.ensure(arr.length);
    this.buf.set(arr, this.pos);
    this.pos += arr.length;
  }
  string(field, s) { this.bytes(field, new TextEncoder().encode(s)); }
  packed(field, ints) {
    const p = new Pbf();
    for (const v of ints) p.varint(v);
    this.bytes(field, p.finish());
  }
  finish() { return this.buf.subarray(0, this.pos); }
}

const zigzag = v => (v << 1) ^ (v >> 31);

/**
 * features: [{ props: {k: number|string}, lines: [[x0,y0,x1,y1,…], …] }]
 * Koordinaten in Kacheleinheiten (0…extent, ganzzahlig).
 * Rückgabe: ArrayBuffer (unkomprimiert)
 */
export function encodeLines(layerName, features, extent = 4096) {
  const keys = new Map(), values = new Map();
  const layer = new Pbf();
  layer.tag(15, 0); layer.varint(2);              // version
  layer.string(1, layerName);
  for (const f of features) {
    const tags = [];
    for (const [k, v] of Object.entries(f.props)) {
      if (!keys.has(k)) keys.set(k, keys.size);
      const vk = typeof v + ":" + v;
      if (!values.has(vk)) values.set(vk, { idx: values.size, v });
      tags.push(keys.get(k), values.get(vk).idx);
    }
    const geom = [];
    let cx = 0, cy = 0;
    for (const l of f.lines) {
      const n = l.length / 2;
      if (n < 2) continue;
      geom.push(1 | (1 << 3), zigzag(l[0] - cx), zigzag(l[1] - cy));
      cx = l[0]; cy = l[1];
      geom.push(2 | ((n - 1) << 3));
      for (let i = 1; i < n; i++) {
        geom.push(zigzag(l[2 * i] - cx), zigzag(l[2 * i + 1] - cy));
        cx = l[2 * i]; cy = l[2 * i + 1];
      }
    }
    if (!geom.length) continue;
    const fp = new Pbf();
    fp.packed(2, tags);
    fp.tag(3, 0); fp.varint(2);                   // LINESTRING
    fp.packed(4, geom);
    layer.bytes(2, fp.finish());
  }
  for (const k of keys.keys()) layer.string(3, k);
  for (const { v } of values.values()) {
    const vp = new Pbf();
    if (typeof v === "string") vp.string(1, v);
    else if (Number.isInteger(v)) { vp.tag(6, 0); vp.varint(zigzag(v) >>> 0); }   // sint
    else { vp.tag(3, 1); vp.ensure(8); new DataView(vp.buf.buffer).setFloat64(vp.pos, v, true); vp.pos += 8; }
    layer.bytes(4, vp.finish());
  }
  layer.tag(5, 0); layer.varint(extent);
  const tile = new Pbf();
  tile.bytes(3, layer.finish());
  const out = tile.finish();
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}
