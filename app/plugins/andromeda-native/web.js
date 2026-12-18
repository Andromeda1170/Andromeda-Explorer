/* Web-Ersatz für das native Plugin — nur für die Entwicklung im Browser.
 *
 * Tiles: lädt nichts herunter, sondern merkt sich die URL und liest die
 *        Dateien später per HTTP-Range direkt vom Server (/maps/ erlaubt CORS).
 * BRouter: rechnet über den geo-gateway des Servers (im Dev-Server über
 *        den Vite-Proxy /dev-geo, weil der Server nur seine eigene Origin erlaubt).
 */
import { WebPlugin } from "@capacitor/core";

const KEY = "ae.web.files";
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; } };
const save = m => { try { localStorage.setItem(KEY, JSON.stringify(m)); } catch {} };

function toBase64(buf) {
  let s = "";
  const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}

export class TilesWeb extends WebPlugin {
  async pickSegment() { throw new Error("Nur in der App am Handy"); }
  async keepAwake() {}
  async awakeProgress() {}
  async release() {}
  async finishSegment() { return { size: 0 }; }
  async discardSegment() {}
  async getInfo() { return { root: "web", freeBytes: -1 }; }

  async download({ id, url, path, size }) {
    const files = load();
    files[path] = { url, size: size || 0 };
    save(files);
    this.notifyListeners("downloadProgress", { id, received: size || 1, total: size || 1 });
    return { path, size: size || 0 };
  }

  async cancel() {}

  async stat({ path }) {
    const f = load()[path];
    return { exists: !!f, size: f ? f.size : 0 };
  }

  async remove({ path }) {
    const files = load();
    delete files[path];
    save(files);
  }

  async readRange({ path, offset, length }) {
    const f = load()[path];
    if (!f) throw new Error("Datei nicht vorhanden: " + path);
    const res = await fetch(f.url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return { data: toBase64(await res.arrayBuffer()) };
  }
}

export class BRouterWeb extends WebPlugin {
  async route({ lonlats, profileName, params, timode, nogos }) {
    const base = "/dev-geo";
    const prep = await fetch(`${base}/profile/prepare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile: profileName, changes: params || {} }),
    });
    const pj = await prep.json();
    if (!prep.ok) throw new Error(pj.error || "Profil-Fehler");
    const q = new URLSearchParams({
      lonlats: lonlats.map(p => `${p[0]},${p[1]}`).join("|"),
      profile: pj.profile_name, format: "geojson", timode: String(timode ?? 3),
    });
    // Sperrgebiete im BRouter-Format (der Server muss sie durchlassen)
    if (nogos && nogos.circles && nogos.circles.length) q.set("nogos", nogos.circles.map(c => c.join(",")).join("|"));
    if (nogos && nogos.polygons && nogos.polygons.length) q.set("polygons", nogos.polygons.map(p => p.map(v => v.join(",")).join(",")).join("|"));
    const res = await fetch(`${base}/brouter?${q}`);
    const text = await res.text();
    if (!res.ok) throw new Error(text.slice(0, 200) || "HTTP " + res.status);
    return { geojson: text, millis: 0 };
  }
}

/* Navigation im Browser: Position über navigator.geolocation, Sprache über
 * speechSynthesis. In Tests speist window.__navFeed(pos) Positionen ein. */
export class NavWeb extends WebPlugin {
  async renderRecovered() { return { recovered: false }; }
  // Browser: Position kommt über navigator.geolocation (core/location.js)
  async watchStart() { return { enabled: true }; }
  async watchStop() {}
  async start() {
    this.running = true;
    window.__navFeed = p => this.notifyListeners("location", { acc: 5, speed: null, bearing: null, alt: null, time: Date.now(), ...p });
    if (navigator.geolocation && !window.__navNoGeo) {
      this.watch = navigator.geolocation.watchPosition(pos => {
        const c = pos.coords;
        this.notifyListeners("location", { lat: c.latitude, lon: c.longitude, acc: c.accuracy, alt: c.altitude,
          speed: c.speed, bearing: c.heading, time: pos.timestamp });
      }, () => {}, { enableHighAccuracy: true });
    }
  }
  async stop() {
    this.running = false;
    if (this.watch != null) navigator.geolocation.clearWatch(this.watch);
    this.watch = null;
  }
  async isRunning() { return { running: !!this.running }; }
  async update(o) { (window.__navNotif = window.__navNotif || []).push(o); }
  async recNotice() {}
  async setGuidance() { throw new Error("Führung nur in der App"); }
  async speak({ text }) {
    (window.__spoken = window.__spoken || []).push(text);
    try { const u = new SpeechSynthesisUtterance(text); u.lang = "de-AT"; speechSynthesis.speak(u); } catch {}
  }
  async beep() {
    window.__beeps = (window.__beeps || 0) + 1;
    try {
      const ac = new AudioContext(), o = ac.createOscillator();
      o.frequency.value = 880; o.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.3);
    } catch {}
  }
  async keepAwake({ on }) {
    window.__awake = !!on;
    try { if (on && navigator.wakeLock) this.lock = await navigator.wakeLock.request("screen"); else if (this.lock) { this.lock.release(); this.lock = null; } } catch {}
  }
}

/* Kompass im Browser: deviceorientationabsolute (Chrome); in Tests window.__compass(h) */
NavWeb.prototype.startCompass = async function () {
  if (this._comp) return;
  this._comp = e => {
    if (e.alpha == null) return;
    const angle = (screen.orientation && screen.orientation.angle) || 0;
    this.notifyListeners("heading", { heading: (360 - e.alpha + angle) % 360, accuracy: 2 });
  };
  window.addEventListener("deviceorientationabsolute", this._comp);
  window.__compass = h => this.notifyListeners("heading", { heading: h, accuracy: 3 });
};
NavWeb.prototype.stopCompass = async function () {
  if (this._comp) window.removeEventListener("deviceorientationabsolute", this._comp);
  this._comp = null;
};
