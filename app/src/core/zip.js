/* Kleines ZIP-Lesen/-Schreiben ohne Fremdbibliothek.
 *
 * Lesen: zentrales Verzeichnis auswerten, Einträge „stored“ (0) oder
 * „deflate“ (8); Entpacken über DecompressionStream("deflate-raw").
 * Schreiben: nur „stored“ (TourPacks bestehen v. a. aus JPEGs, die sich
 * ohnehin nicht weiter komprimieren lassen), mit CRC-32.
 *
 * Grenzen werden vom Aufrufer geprüft (siehe tourpack.js); readZip prüft
 * nur, dass das Archiv in sich stimmig ist. */

export class ZipError extends Error {}

const u16 = (v, o) => v.getUint16(o, true);
const u32 = (v, o) => v.getUint32(o, true);

/* → { entries: [{ name, size, csize, method, offset }], read(entry) → Uint8Array } */
export function readZip(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Ende des zentralen Verzeichnisses (EOCD) von hinten suchen
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (u32(v, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipError("Kein gültiges ZIP");
  const count = u16(v, eocd + 10);
  const cdSize = u32(v, eocd + 12);
  const cdOff = u32(v, eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff) throw new ZipError("ZIP64 wird nicht unterstützt");
  if (cdOff + cdSize > eocd) throw new ZipError("ZIP beschädigt");

  const dec = new TextDecoder("utf-8", { fatal: false });
  const entries = [];
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || u32(v, p) !== 0x02014b50) throw new ZipError("ZIP beschädigt");
    const flags = u16(v, p + 8);
    const method = u16(v, p + 10);
    const csize = u32(v, p + 20);
    const size = u32(v, p + 24);
    const nlen = u16(v, p + 28), xlen = u16(v, p + 30), clen = u16(v, p + 32);
    const lho = u32(v, p + 42);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    if (flags & 1) throw new ZipError("Verschlüsselte ZIP-Einträge werden nicht unterstützt");
    entries.push({ name, size, csize, method, lho });
    p += 46 + nlen + xlen + clen;
  }

  async function read(e) {
    const o = e.lho;
    if (o + 30 > bytes.length || u32(v, o) !== 0x04034b50) throw new ZipError("ZIP beschädigt");
    const start = o + 30 + u16(v, o + 26) + u16(v, o + 28);
    if (start + e.csize > bytes.length) throw new ZipError("ZIP beschädigt");
    const raw = bytes.subarray(start, start + e.csize);
    let out;
    if (e.method === 0) out = raw.slice();
    else if (e.method === 8) out = await inflateRaw(raw, e.size);
    else throw new ZipError(`Kompressionsart ${e.method} wird nicht unterstützt`);
    if (out.length !== e.size) throw new ZipError(`${e.name}: Größe stimmt nicht`);
    return out;
  }
  return { entries, read };
}

/* Entpacken mit Obergrenze (Schutz vor „ZIP-Bomben“: liefert der Strom
 * mehr als angegeben, wird abgebrochen) */
async function inflateRaw(data, expected) {
  if (typeof DecompressionStream === "undefined") throw new ZipError("Entpacken wird von diesem Gerät nicht unterstützt");
  const ds = new DecompressionStream("deflate-raw");
  const reader = new Blob([data]).stream().pipeThrough(ds).getReader();
  const out = new Uint8Array(expected);
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > expected) { try { reader.cancel(); } catch {} throw new ZipError("Eintrag größer als angegeben"); }
    out.set(value, n);
    n += value.length;
  }
  return n === expected ? out : out.subarray(0, n);
}

/* ---------- Schreiben ---------- */
let CRC_TABLE = null;
function crc32(data) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[i] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/* files: [{ name, data: Uint8Array | string }] → Uint8Array (unkomprimiert) */
export function writeZip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let off = 0;
  // DOS-Zeit „jetzt“
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = typeof f.data === "string" ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true); lh.setUint16(10, time, true); lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true); ch.setUint16(12, time, true); ch.setUint16(14, date, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true); ch.setUint32(42, off, true);
    central.push(new Uint8Array(ch.buffer), name);
    off += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, a) => s + a.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, a) => s + a.length, 0));
  let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}
