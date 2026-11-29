/* Karte dem Standort folgen lassen (ohne Navigation): Standort-Knopf lang
 * drücken, oder die Tacho-Ansicht einer Aufnahme. Optional nach dem Kompass
 * bzw. beim Fahren nach der Bewegungsrichtung gedreht.
 * Verschieben der Karte mit dem Finger beendet das Folgen. */
import { onPosition, lastPosition, startLocation, setDotHeading, setDotNav } from "./location.js";
import { onCompass } from "./compass.js";
import { $ } from "./ui.js";

let ctx = null;
const F = { on: false, rotate: false, course: false, padBottom: 0, unPos: null, unComp: null, compass: null, camAt: null, compAt: 0, onStop: null };
const H = (a, b, c, d) => {
  const R = 6371000, r = Math.PI / 180, dLa = (c - a) * r, dLo = (d - b) * r;
  const x = Math.sin(dLa / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};

export function initMapFollow(c) {
  ctx = c;
  ctx.map.on("dragstart", e => { if (F.on && e.originalEvent) setFollow(false); });
}

export function isFollowing() { return F.on; }
export function followState() { return { on: F.on, rotate: F.rotate }; }

function heading() {
  const p = lastPosition();
  // beim Fahren (über ~7 km/h) die Bewegungsrichtung, sonst der Kompass
  if (F.course && p && p.speed != null && p.speed > 2 && p.bearing != null) return p.bearing;
  return F.compass;
}

/* Pfeil am eigenen Standort: Bewegungsrichtung bzw. Kompass */
function pointArrow() { setDotHeading(heading()); }

/* eigener Standort weiter unten (wie in der Navigation): mehr Sicht nach vorne */
function pad() {
  const h = ctx.map.getContainer ? ctx.map.getContainer().clientHeight : 700;
  return { top: Math.round(h * 0.3), left: 0, right: 0, bottom: F.padBottom };
}

function camera(duration) {
  const p = lastPosition();
  if (!F.on || !p || !ctx || ctx.activeTab() !== "map") return;
  const o = { center: [p.lon, p.lat], duration, easing: t => t, padding: pad() };
  if (F.rotate) { const hd = heading(); if (hd != null) o.bearing = hd; }
  ctx.map.easeTo(o);
}

function step() {
  const p = lastPosition();
  if (!p) return;
  const hd = F.rotate ? heading() : null;
  const last = F.camAt;
  if (last) {
    let turn = hd != null && last.hd != null ? Math.abs(hd - last.hd) % 360 : 0;
    if (turn > 180) turn = 360 - turn;
    if (H(last.lat, last.lon, p.lat, p.lon) < 2 && turn < 4) return;
  }
  F.camAt = { lat: p.lat, lon: p.lon, hd };
  pointArrow();
  camera(400);
}

function syncCompass() {
  const want = F.on;                        // beim Folgen immer mit Kompass (Blickrichtung am Punkt)
  if (want && !F.unComp) {
    F.unComp = onCompass(h => {
      F.compass = h.heading;
      pointArrow();
      if (!F.rotate) return;
      const now = Date.now();
      if (now - F.compAt < 250) return;
      F.compAt = now;
      let d = Math.abs(ctx.map.getBearing() - (heading() ?? 0)) % 360;
      if (d > 180) d = 360 - d;
      if (d > 4) camera(250);
    });
  } else if (!want && F.unComp) { F.unComp(); F.unComp = null; F.compass = null; }
}

/* on: folgen ja/nein; opts: { rotate, course (Bewegungsrichtung), padBottom, onStop } */
export function setFollow(on, opts = {}) {
  const was = F.on;
  if ("rotate" in opts) F.rotate = !!opts.rotate;
  if ("course" in opts) F.course = !!opts.course;
  if ("padBottom" in opts) F.padBottom = opts.padBottom || 0;
  if ("onStop" in opts) F.onStop = opts.onStop;
  F.on = !!on;
  F.camAt = null;
  if (F.on && !F.unPos) { startLocation(); F.unPos = onPosition(step); }
  if (!F.on && F.unPos) { F.unPos(); F.unPos = null; }
  syncCompass();
  const b = $("btnLocate");
  if (b) b.classList.toggle("following", F.on);
  setDotNav(F.on);
  if (F.on) {
    const p = lastPosition();
    if (p) ctx.map.easeTo({ center: [p.lon, p.lat], zoom: Math.max(ctx.map.getZoom(), 15), duration: 400, padding: pad() });
  } else {
    if (F.rotate || ctx.map.getBearing()) ctx.map.easeTo({ bearing: 0, padding: { top: 0, left: 0, right: 0, bottom: 0 }, duration: 400 });
    if (was && F.onStop) { const fn = F.onStop; F.onStop = null; fn(); }
  }
}
