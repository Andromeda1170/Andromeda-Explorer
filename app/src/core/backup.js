/* ============================================================
 * Sicherung: alles Gespeicherte in eine ZIP-Datei schreiben und auf einem
 * anderen Gerät wieder übernehmen.
 *
 * Aufbau der Datei (ZIP, unkomprimiert):
 *   backup.json            { format, v, created, app, parts: { teil: Anzahl } }
 *   tours.json             Index-Einträge der Touren, Dateien unter tours/<id>/…
 *   routes.json            geplante Routen
 *   recs.json              Aufnahmen, Punkte unter recs/<id>.json
 *   places.json            gespeicherte Orte mit Kategorien
 *   profiles.json          eigene BRouter-Profile
 *   settings.json          { settings, lists: Ordner und Sortierung }
 *   uploads.json           Zuordnung eigener TourPacks zu hochgeladenen Touren
 *                          (ohne Konto: Name und Schlüssel kommen nie in die Datei)
 *
 * Geschrieben wird stückweise in den Cache-Ordner (große Touren mit vielen
 * Fotos passen so auch ohne viel Arbeitsspeicher), gelesen wird die gewählte
 * Datei ebenfalls stückweise (File.slice).
 * Nicht enthalten: Offline-Karten und eigene Kartensegmente (groß, lassen sich
 * neu laden bzw. neu hinzufügen).
 * ============================================================ */
import { Filesystem, Directory } from "@capacitor/filesystem";
import { listTours, isOwnTour, hasTour, findBySource, tourFiles, writeTourFile, removeTourDir, addTourEntry, bytesToBase64 } from "./tourstore.js";
import { listRoutes, getRoute, addRoutes } from "./routestore.js";
import { listRecs, getRec, readSegsRaw, writeSegsRaw, addRecEntries } from "./recstore.js";
import { exportPlaces, importPlaces, listPlaces } from "./placestore.js";
import { listProfiles, importProfiles } from "./profiles.js";
import { exportUploads, importUploads } from "./account.js";
import { exportLists, importLists } from "./listtools.js";
import { getSettings, setSetting, importableSetting } from "./settings.js";
import { listHosts, normalizeUrl } from "./tourhosts.js";
import { isSafeId, safeText } from "./safe.js";
import { SAFE_ID_RE, IMAGE_PATH_RE } from "./tourpack.js";

export const FORMAT = "andromeda-explorer-backup";
const TOUR_FILES = new Set(["manifest.json", "route.json", "geometry.geojson", "description.md"]);
const REC_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_ENTRY = 128 * 1024 * 1024;     // größter Eintrag (entpackt)
const enc = new TextEncoder(), dec = new TextDecoder();

/* Teile in fester Reihenfolge; label = Text in der Liste */
export const PARTS = [
  { id: "toursOwn", label: "Eigene Touren", sub: "Im TourPack-Editor erstellt oder bearbeitet" },
  { id: "toursOther", label: "Heruntergeladene Touren", sub: "Vom Tourhoster oder aus TourPack-Dateien" },
  { id: "routes", label: "Geplante Routen" },
  { id: "recs", label: "Aufnahmen" },
  { id: "places", label: "Gespeicherte Orte" },
  { id: "profiles", label: "Eigene BRouter-Profile" },
  { id: "settings", label: "Einstellungen und Ordner" },
];

/* Was sich auf diesem Gerät exportieren lässt: { teil: Anzahl } */
export function localCounts() {
  const tours = listTours();
  return {
    toursOwn: tours.filter(isOwnTour).length,
    toursOther: tours.filter(t => !isOwnTour(t)).length,
    routes: listRoutes().length,
    recs: listRecs().length,
    places: listPlaces().length,
    profiles: listProfiles().length,
    settings: 1,
  };
}

/* ---------- ZIP stückweise schreiben ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(d) { let c = 0xffffffff; for (let i = 0; i < d.length; i++) c = CRC_TABLE[(c ^ d[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

class ZipOut {
  constructor(path) { this.path = path; this.central = []; this.off = 0; this.buf = []; this.bufLen = 0; this.started = false; this.count = 0; }
  async _push(bytes) {
    this.buf.push(bytes); this.bufLen += bytes.length;
    if (this.bufLen >= 2 * 1024 * 1024) await this._flush();
  }
  async _flush() {
    if (!this.bufLen) return;
    const all = new Uint8Array(this.bufLen);
    let o = 0;
    for (const b of this.buf) { all.set(b, o); o += b.length; }
    this.buf = []; this.bufLen = 0;
    const data = bytesToBase64(all);
    if (!this.started) { await Filesystem.writeFile({ path: this.path, data, directory: Directory.Cache }); this.started = true; }
    else await Filesystem.appendFile({ path: this.path, data, directory: Directory.Cache });
  }
  async add(name, data) {
    const nm = enc.encode(name);
    const bytes = typeof data === "string" ? enc.encode(data) : data;
    const crc = crc32(bytes);
    const d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
    lh.setUint16(10, time, true); lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, bytes.length, true); lh.setUint32(22, bytes.length, true);
    lh.setUint16(26, nm.length, true);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(12, time, true); ch.setUint16(14, date, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, bytes.length, true); ch.setUint32(24, bytes.length, true);
    ch.setUint16(28, nm.length, true); ch.setUint32(42, this.off, true);
    this.central.push(new Uint8Array(ch.buffer), nm);
    await this._push(new Uint8Array(lh.buffer)); await this._push(nm); await this._push(bytes);
    this.off += 30 + nm.length + bytes.length;
    this.count++;
  }
  async finish() {
    const cdSize = this.central.reduce((s, a) => s + a.length, 0);
    for (const c of this.central) await this._push(c);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, Math.min(this.count, 0xffff), true); end.setUint16(10, Math.min(this.count, 0xffff), true);
    end.setUint32(12, cdSize, true); end.setUint32(16, this.off, true);
    await this._push(new Uint8Array(end.buffer));
    await this._flush();
    const { uri } = await Filesystem.getUri({ path: this.path, directory: Directory.Cache });
    return { uri, size: this.off + cdSize + 22 };
  }
}

/* Sicherung schreiben. sel: Set der Teile; progress(text). → { uri, size, name } */
export async function writeBackup(sel, { version = "", progress = () => {}, fileName }) {
  const z = new ZipOut(fileName);
  const parts = {};
  // Touren
  const tours = listTours().filter(t => (isOwnTour(t) ? sel.has("toursOwn") : sel.has("toursOther")));
  const done = [];
  let i = 0;
  for (const t of tours) {
    progress(`Touren {0} / {1}`.replace("{0}", ++i).replace("{1}", tours.length));
    const files = await tourFiles(t.id);
    if (!files.some(f => f.name === "manifest.json")) continue;
    for (const f of files) await z.add(`tours/${t.id}/${f.name}`, f.data);
    done.push(t);
  }
  if (tours.length) {
    await z.add("tours.json", JSON.stringify(done));
    parts.toursOwn = done.filter(isOwnTour).length;
    parts.toursOther = done.length - parts.toursOwn;
    if (sel.has("toursOwn")) await z.add("uploads.json", JSON.stringify(exportUploads()));
  }
  if (sel.has("routes")) { const r = listRoutes(); await z.add("routes.json", JSON.stringify(r)); parts.routes = r.length; }
  if (sel.has("recs")) {
    const recs = listRecs(), ok = [];
    i = 0;
    for (const r of recs) {
      progress(`Aufnahmen {0} / {1}`.replace("{0}", ++i).replace("{1}", recs.length));
      try { await z.add(`recs/${r.id}.json`, await readSegsRaw(r.id)); ok.push(r); } catch {}
    }
    await z.add("recs.json", JSON.stringify(ok)); parts.recs = ok.length;
  }
  if (sel.has("places")) { const p = exportPlaces(); await z.add("places.json", JSON.stringify(p)); parts.places = p.items.length; }
  if (sel.has("profiles")) { const p = listProfiles(); await z.add("profiles.json", JSON.stringify(p)); parts.profiles = p.length; }
  if (sel.has("settings")) { await z.add("settings.json", JSON.stringify({ settings: getSettings(), lists: exportLists() })); parts.settings = 1; }
  await z.add("backup.json", JSON.stringify({ format: FORMAT, v: 1, created: Date.now(), app: version, parts }, null, 1));
  progress("Datei wird abgeschlossen …");
  return z.finish();
}

/* ---------- ZIP stückweise lesen (gewählte Datei) ---------- */
export async function openBackup(file) {
  const tailLen = Math.min(file.size, 65557);
  const tail = new Uint8Array(await file.slice(file.size - tailLen).arrayBuffer());
  let eo = -1;
  for (let k = tail.length - 22; k >= 0; k--) if (tail[k] === 0x50 && tail[k + 1] === 0x4b && tail[k + 2] === 5 && tail[k + 3] === 6) { eo = k; break; }
  if (eo < 0) throw new Error("Die Datei ist keine Sicherung des Andromeda-Explorers.");
  const ev = new DataView(tail.buffer, eo);
  const cdSize = ev.getUint32(12, true), cdOff = ev.getUint32(16, true);
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const entries = new Map();
  for (let p = 0; p + 46 <= cd.byteLength && cd.getUint32(p, true) === 0x02014b50;) {
    const method = cd.getUint16(p + 10, true), csize = cd.getUint32(p + 20, true), size = cd.getUint32(p + 24, true);
    const nl = cd.getUint16(p + 28, true), xl = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true), lo = cd.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl));
    if (!entries.has(name)) entries.set(name, { method, csize, size, lo });
    p += 46 + nl + xl + cl;
  }
  async function bytes(name) {
    const e = entries.get(name);
    if (!e) return null;
    if (e.size > MAX_ENTRY) throw new Error("Eintrag in der Sicherung ist zu groß.");
    const lh = new DataView(await file.slice(e.lo, e.lo + 30).arrayBuffer());
    const start = e.lo + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    const raw = new Uint8Array(await file.slice(start, start + e.csize).arrayBuffer());
    if (e.method === 0) return raw;
    if (e.method === 8 && typeof DecompressionStream !== "undefined") {
      // höchstens so viel entpacken wie angegeben (Schutz vor „ZIP-Bomben“)
      const rd = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const out = new Uint8Array(e.size);
      let n = 0;
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        if (n + value.length > e.size) { try { rd.cancel(); } catch {} throw new Error("Eintrag in der Sicherung ist beschädigt."); }
        out.set(value, n); n += value.length;
      }
      return out.subarray(0, n);
    }
    throw new Error("Nicht unterstütztes Format in der Sicherung.");
  }
  const json = async name => { const b = await bytes(name); return b ? JSON.parse(dec.decode(b)) : null; };
  const meta = await json("backup.json").catch(() => null);
  if (!meta || meta.format !== FORMAT) throw new Error("Die Datei ist keine Sicherung des Andromeda-Explorers.");
  return { meta, has: n => entries.has(n), bytes, json };
}

/* Sicherung übernehmen. sel: Set der Teile. → { teil: { added, skipped, failed } } */
export async function importBackup(bk, sel, { progress = () => {} } = {}) {
  const res = {};
  const r = id => (res[id] = res[id] || { added: 0, skipped: 0, failed: 0 });
  // Touren
  if (sel.has("toursOwn") || sel.has("toursOther")) {
    const list = (await bk.json("tours.json")) || [];
    let i = 0;
    for (const e of list) {
      const part = isOwnTour(e) ? "toursOwn" : "toursOther";
      progress(`Touren {0} / {1}`.replace("{0}", ++i).replace("{1}", list.length));
      if (!sel.has(part) || !e || typeof e.id !== "string" || !SAFE_ID_RE.test(e.id)) continue;
      if (hasTour(e.id) || (e.source && e.source.host && e.source.id && findBySource(e.source.host, e.source.id))) { r(part).skipped++; continue; }
      try {
        const images = (Array.isArray(e.images) ? e.images : []).filter(p => typeof p === "string" && IMAGE_PATH_RE.test(p));
        const names = [...TOUR_FILES, ...images].filter(n => bk.has(`tours/${e.id}/${n}`));
        if (!names.includes("manifest.json") || !names.includes("route.json")) throw new Error("unvollständig");
        for (const n of names) await writeTourFile(e.id, n, await bk.bytes(`tours/${e.id}/${n}`));
        for (const n of ["manifest.json", "route.json"]) {
          const o = JSON.parse(dec.decode(await bk.bytes(`tours/${e.id}/${n}`)));
          if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("unlesbar");
        }
        addTourEntry({ ...e, title: safeText(e.title, 200), images: images.filter(p => names.includes(p)),
          thumb: typeof e.thumb === "string" && IMAGE_PATH_RE.test(e.thumb) && names.includes(e.thumb) ? e.thumb : null });
        r(part).added++;
      } catch {
        await removeTourDir(e.id).catch(() => {});
        r(part).failed++;
      }
    }
    if (sel.has("toursOwn")) { const u = await bk.json("uploads.json").catch(() => null); if (u) importUploads(u); }
  }
  if (sel.has("routes")) {
    const list = (await bk.json("routes.json")) || [];
    const have = listRoutes();
    const sig = x => JSON.stringify([x.name, (x.points || []).map(p => p.ll)]);
    const sigs = new Set(have.map(sig));
    const add = [];
    for (const e of list) {
      if (!e || !e.id) continue;
      if (getRoute(e.id) || sigs.has(sig(e))) { r("routes").skipped++; continue; }
      add.push(e); r("routes").added++;
    }
    addRoutes(add);
  }
  if (sel.has("recs")) {
    const list = (await bk.json("recs.json")) || [];
    const starts = new Set(listRecs().map(x => x.start));
    const add = [];
    let i = 0;
    for (const e of list) {
      progress(`Aufnahmen {0} / {1}`.replace("{0}", ++i).replace("{1}", list.length));
      if (!e || typeof e.id !== "string" || !REC_ID_RE.test(e.id)) continue;
      if (getRec(e.id) || (e.start && starts.has(e.start))) { r("recs").skipped++; continue; }
      try {
        const b = await bk.bytes(`recs/${e.id}.json`);
        if (!b) throw new Error("fehlt");
        await writeSegsRaw(e.id, dec.decode(b));
        add.push(e); r("recs").added++;
      } catch { r("recs").failed++; }
    }
    addRecEntries(add);
  }
  if (sel.has("places")) { const p = await bk.json("places.json"); if (p) res.places = { ...importPlaces(p), failed: 0 }; }
  if (sel.has("profiles")) { const p = await bk.json("profiles.json"); if (p) res.profiles = { ...importProfiles(p), failed: 0 }; }
  if (sel.has("settings")) {
    const s = await bk.json("settings.json");
    if (s && s.settings) {
      for (const [k, v] of Object.entries(s.settings)) if (importableSetting(k, v)) setSetting(k, v);
      // eigene Tourhoster dazunehmen (nur https, ohne Konto; die Auswahl bleibt)
      if (Array.isArray(s.settings.tourHosts)) {
        const own = listHosts().filter(h => !h.builtin);
        for (const h of s.settings.tourHosts) {
          try {
            if (!h || !isSafeId(h.id)) continue;
            const url = normalizeUrl(h.url);
            if (listHosts().some(x => x.url === url || x.id === h.id) || own.some(x => x.url === url || x.id === h.id)) continue;
            own.push({ id: h.id, name: safeText(h.name, 60) || new URL(url).host, url });
          } catch {}
        }
        setSetting("tourHosts", own);
      }
      if (s.lists) importLists(s.lists);
      res.settings = { added: 1, skipped: 0, failed: 0 };
    }
  }
  return res;
}
