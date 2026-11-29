/* Eigene Position – nur GPS, nie aus dem Funknetz.
 * Am Handy über das Nav-Plugin (LocationManager, GPS jede Sekunde, solange
 * die App sichtbar ist); läuft Navigation oder Aufnahme, kommen die
 * Positionen von deren Hintergrunddienst (gleiches Ereignis „location“).
 * Im Browser (Entwicklung) über navigator.geolocation. Bewusst ohne
 * @capacitor/geolocation: dessen Android-Teil bindet Googles Play-Services ein. */
import maplibregl from "maplibre-gl";
import { Capacitor } from "@capacitor/core";
import { Nav } from "andromeda-native";
import { toast } from "./ui.js";
import { getSettings, onSettingChange } from "./settings.js";

const NATIVE = Capacitor.isNativePlatform();
let navListening = false;
function listenNative() {
  if (navListening) return;
  navListening = true;
  Nav.addListener("location", p => {
    if (p && isFinite(p.lat) && isFinite(p.lon)) update({ coords: { longitude: p.lon, latitude: p.lat, accuracy: p.acc, speed: p.speed, heading: p.bearing } });
  }).catch(() => { navListening = false; });
}

let watchId = null;
let last = null;               // { lon, lat, acc, speed (m/s), bearing (°) }
const markers = new Set();     // je Karte ein Punkt
const listeners = new Set();

export function lastPosition() { return last; }
export function onPosition(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function makeDot() {
  const el = document.createElement("div");
  el.className = "me-dot";
  el.innerHTML = `<i class="me-cone"></i>`;
  return el;
}

/* Folgen/Tacho: Pfeil wie in der Navigation statt des Punkts */
const NAV_SVG = `<svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="17" fill="#1a73e8" stroke="#fff" stroke-width="3"/><path d="M20 9 L28 29 L20 24.5 L12 29 Z" fill="#fff"/></svg>`;
export function setDotNav(on) {
  for (const { m } of markers) {
    const el = m.getElement();
    if (el.classList.contains("me-nav") === !!on) continue;
    el.classList.toggle("me-nav", !!on);
    el.innerHTML = on ? NAV_SVG : `<i class="me-cone"></i>`;
    if (on) el.classList.add("no-heading");
    else { el.classList.remove("no-heading", "has-heading"); m.setRotation(0); }
  }
}

/* Blickrichtung am eigenen Punkt (Kompass beim Folgen); null = keine */
export function setDotHeading(h) {
  for (const { m } of markers) {
    const el = m.getElement();
    el.classList.toggle("has-heading", h != null);
    el.classList.toggle("no-heading", h == null);
    if (h != null) { m.setRotationAlignment("map"); m.setRotation(h); }
    else m.setRotation(0);
  }
}

export function attachTo(map) {
  const m = new maplibregl.Marker({ element: makeDot() });
  markers.add({ map, m, added: false });
}

function update(pos) {
  const c = pos.coords;
  last = { lon: c.longitude, lat: c.latitude, acc: c.accuracy,
    speed: c.speed != null && isFinite(c.speed) ? c.speed : null, bearing: c.heading != null && isFinite(c.heading) ? c.heading : null };
  for (const entry of markers) {
    entry.m.setLngLat([last.lon, last.lat]);
    if (!entry.added) { entry.m.addTo(entry.map); entry.added = true; }
  }
  listeners.forEach(fn => fn(last));
}

/* Positionen aus der Navigation (Hintergrund-GPS) mitbenutzen */
export function feedPosition(p) {
  update({ coords: { longitude: p.lon, latitude: p.lat, accuracy: p.acc, speed: p.speed, heading: p.bearing ?? p.heading } });
}

/* Sparen: kein eigenes GPS, solange die Navigation läuft (die liefert die
 * Positionen über feedPosition) oder die App im Hintergrund ist */
let wanted = false, navPaused = false;

async function stopWatch() {
  if (watchId == null) return;
  const id = watchId;
  watchId = null;
  if (NATIVE) { try { await Nav.watchStop(); } catch {} return; }
  try { navigator.geolocation.clearWatch(id); } catch {}
}

function needWatch() { return wanted && !navPaused && document.visibilityState !== "hidden"; }

async function syncWatch() {
  if (needWatch()) await startWatch();
  else await stopWatch();
}

export function pauseLocation(on) {
  navPaused = !!on;
  syncWatch();
}

document.addEventListener("visibilitychange", () => { syncWatch(); });
onSettingChange(k => {
  if (k !== "locSource" || watchId == null) return;
  stopWatch().then(syncWatch);
});

export async function startLocation() {
  wanted = true;
  if (!needWatch()) return true;
  return startWatch();
}

async function startWatch() {
  if (watchId != null) return true;
  if (NATIVE) {
    listenNative();
    try {
      watchId = "gps";
      const r = await Nav.watchStart({ interval: 1000, fused: getSettings().locSource === "fused" });
      if (r && r.enabled === false) toast("GPS ist ausgeschaltet. Bitte in den Schnelleinstellungen „Standort“ einschalten.");
      if (!needWatch()) await stopWatch();            // inzwischen pausiert
      return true;
    } catch (e) {
      watchId = null;
      console.warn("GPS", e);
      return false;
    }
  }
  if (!navigator.geolocation) return false;
  try {
    // der Browser fragt beim ersten Aufruf selbst nach der Erlaubnis
    watchId = navigator.geolocation.watchPosition(
      pos => update(pos),
      err => console.warn("GPS", err),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );
    return true;
  } catch (e) {
    console.warn("GPS", e);
    return false;
  }
}

export async function locate(map) {
  const ok = await startLocation();
  if (!ok) { toast("Kein Zugriff auf die Position. Bitte in den Android-Einstellungen erlauben."); return; }
  if (last) {
    map.easeTo({ center: [last.lon, last.lat], zoom: Math.max(map.getZoom(), 14) });
  } else {
    toast("Suche Position …");
    const off = onPosition(p => { off(); map.easeTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 14) }); });
  }
}
