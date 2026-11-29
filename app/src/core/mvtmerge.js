/* Vektorkacheln (MVT) mehrerer Pakete zu einer zusammenfügen.
 *
 * Jedes Kartenpaket ist auf seine 5°-Kachel zugeschnitten. Eine Kachel
 * niedriger Zoomstufe reicht über mehrere Pakete; aus nur einem gelesen,
 * fehlt der Rest (scharfe Kante beim Herauszoomen). Hier werden die
 * gleichnamigen Ebenen aller beteiligten Pakete vereinigt: Schlüssel und
 * Werte zusammengelegt, die Tags der Objekte umnummeriert. Geometrien
 * bleiben unverändert (gleiche Kachel, gleiche Ausdehnung).
 *
 * Nur das Nötigste aus dem Protobuf-Format, ohne Abhängigkeiten. */

/* ---------- Lesen ---------- */
function reader(buf) {
  return { buf, pos: 0, end: buf.length };
}
function varint(r) {
  let v = 0, s = 1, b;
  do {
    b = r.buf[r.pos++];
    v += (b & 0x7f) * s;
    s *= 128;
  } while (b & 0x80);
  return v;
}
function skip(r, wire) {
  if (wire === 0) varint(r);
  else if (wire === 1) r.pos += 8;
  else if (wire === 2) { const n = varint(r); r.pos += n; }
  else if (wire === 5) r.pos += 4;
  else throw new Error("MVT: unbekannter Feldtyp " + wire);
}
function bytes(r) {
  const n = varint(r);
  const out = r.buf.subarray(r.pos, r.pos + n);
  r.pos += n;
  return out;
}
const dec = new TextDecoder();

function readFeature(buf) {
  const r = reader(buf);
  const f = { tags: [], rest: [] };       // rest: übrige Felder roh (id, type, geometry)
  while (r.pos < r.end) {
    const start = r.pos;
    const tag = varint(r), field = tag >> 3, wire = tag & 7;
    if (field === 2 && wire === 2) {
      const sub = reader(bytes(r));
      while (sub.pos < sub.end) f.tags.push(varint(sub));
    } else {
      skip(r, wire);
      f.rest.push(r.buf.subarray(start, r.pos));
    }
  }
  return f;
}

function readLayer(buf) {
  const r = reader(buf);
  const l = { name: "", version: 2, extent: 4096, keys: [], values: [], features: [] };
  while (r.pos < r.end) {
    const tag = varint(r), field = tag >> 3, wire = tag & 7;
    if (field === 1) l.name = dec.decode(bytes(r));
    else if (field === 2) l.features.push(readFeature(bytes(r)));
    else if (field === 3) l.keys.push(dec.decode(bytes(r)));
    else if (field === 4) l.values.push(bytes(r));
    else if (field === 5) l.extent = varint(r);
    else if (field === 15) l.version = varint(r);
    else skip(r, wire);
  }
  return l;
}

function readTile(buf) {
  const r = reader(buf);
  const layers = [];
  while (r.pos < r.end) {
    const tag = varint(r), field = tag >> 3, wire = tag & 7;
    if (field === 3 && wire === 2) layers.push(readLayer(bytes(r)));
    else skip(r, wire);
  }
  return layers;
}

/* ---------- Schreiben ---------- */
class Writer {
  constructor() { this.buf = new Uint8Array(1024); this.pos = 0; }
  grow(n) {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const b = new Uint8Array(size);
    b.set(this.buf.subarray(0, this.pos));
    this.buf = b;
  }
  varint(v) {
    this.grow(10);
    while (v >= 0x80) { this.buf[this.pos++] = (v % 128) | 0x80; v = Math.floor(v / 128); }
    this.buf[this.pos++] = v;
  }
  raw(b) { this.grow(b.length); this.buf.set(b, this.pos); this.pos += b.length; }
  field(no, wire) { this.varint(no * 8 + wire); }
  bytesField(no, b) { this.field(no, 2); this.varint(b.length); this.raw(b); }
  done() { return this.buf.subarray(0, this.pos); }
}
const enc = new TextEncoder();

function writeFeature(f) {
  const w = new Writer();
  for (const part of f.rest) w.raw(part);
  if (f.tags.length) {
    const t = new Writer();
    for (const v of f.tags) t.varint(v);
    w.bytesField(2, t.done());
  }
  return w.done();
}

function writeLayer(l) {
  const w = new Writer();
  w.field(15, 0); w.varint(l.version);
  w.bytesField(1, enc.encode(l.name));
  for (const f of l.features) w.bytesField(2, writeFeature(f));
  for (const k of l.keys) w.bytesField(3, enc.encode(k));
  for (const v of l.values) w.bytesField(4, v);
  w.field(5, 0); w.varint(l.extent);
  return w.done();
}

/* ---------- Zusammenfügen ---------- */
function valueKey(b) {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
}

/** buffers: ArrayBuffer[] (unkomprimierte MVT) → ArrayBuffer */
export function mergeTiles(buffers) {
  const tiles = buffers.filter(b => b && b.byteLength).map(b => readTile(new Uint8Array(b)));
  if (!tiles.length) return new ArrayBuffer(0);
  const byName = new Map();          // Reihenfolge der Ebenen wie im ersten Vorkommen
  for (const layers of tiles) {
    for (const l of layers) {
      let m = byName.get(l.name);
      if (!m) {
        m = { name: l.name, version: l.version, extent: l.extent, keys: [], values: [], features: [],
          keyIdx: new Map(), valIdx: new Map() };
        byName.set(l.name, m);
      }
      if (l.extent !== m.extent) continue;          // andere Auflösung: nicht mischen
      const kmap = l.keys.map(k => {
        let i = m.keyIdx.get(k);
        if (i === undefined) { i = m.keys.length; m.keys.push(k); m.keyIdx.set(k, i); }
        return i;
      });
      const vmap = l.values.map(v => {
        const key = valueKey(v);
        let i = m.valIdx.get(key);
        if (i === undefined) { i = m.values.length; m.values.push(v); m.valIdx.set(key, i); }
        return i;
      });
      for (const f of l.features) {
        const tags = new Array(f.tags.length);
        for (let i = 0; i + 1 < f.tags.length; i += 2) {
          tags[i] = kmap[f.tags[i]];
          tags[i + 1] = vmap[f.tags[i + 1]];
        }
        m.features.push({ rest: f.rest, tags });
      }
    }
  }
  const w = new Writer();
  for (const l of byName.values()) w.bytesField(3, writeLayer(l));
  const out = w.done();
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}
