/* ============================================================
 * Teilen-Link: öffnet die Planung im Routenplaner der Website
 * (routing.html?r=…, Format v2 wie serializeRoute() dort). Wer die
 * App nicht hat, sieht die Route trotzdem.
 * ============================================================ */
import { Share } from "@capacitor/share";
import { ACTIVITIES } from "./routing.js";
import { getSettings } from "./settings.js";
import { tx } from "./tx.js";
import { sanitizeNogos } from "./nogo.js";

/* App-Optionen → Feld-IDs der Website */
const FOOT_IDS = {
  consider_elevation: "optHikingConsiderElevation", consider_river: "optHikingConsiderRiver",
  consider_forest: "optHikingConsiderForest", consider_town: "optHikingConsiderTown", iswet: "optHikingIsWet",
  consider_noise: "optHikingConsiderNoise", shortest_way: "optHikingFastest", allow_poor_visibility: "optHikingPoorVisibility",
  SAC_scale_limit: "optSacLimit", SAC_scale_preferred: "optSacPreferred",
};
const BIKE_IDS = {
  stick_to_cycleroutes: "optStickToCycleroutes",
  avoid_unsafe: "optAvoidUnsafe", consider_elevation: "optCyclingConsiderElevation",
  consider_traffic: "optCyclingConsiderTraffic", consider_river: "optCyclingConsiderRiver",
  consider_forest: "optCyclingConsiderForest", consider_town: "optCyclingConsiderTown",
  consider_noise: "optCyclingConsiderNoise", fastest_way: "optCyclingFastest",
};

function base64UrlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function siteOrigin() {
  try {
    const o = new URL(getSettings().manifestUrl).origin;
    if (o && o.startsWith("http")) return o;
  } catch {}
  return "https://andromeda-explorer.com";
}

export function buildShareUrl({ activity, options, fitness, points, nogos }) {
  const a = ACTIVITIES[activity];
  const ids = a.kind === "bike" ? BIKE_IDS : FOOT_IDS;
  const o = {};
  for (const [k, v] of Object.entries(options || {})) if (ids[k]) o[ids[k]] = v;
  const data = {
    v: 2,
    w: points.map(p => ({ lat: +p.lngLat[1].toFixed(6), lng: +p.lngLat[0].toFixed(6), sl: !!p.sl })),
    a: a.group,
    p: a.profile,
    f: fitness,
    o,
    c: "#2a6fbf", op: 0.9, arr: true,
  };
  // Sperrgebiete kompakt (wie www/scripts/nogo.js): Kreis [lon, lat, r], Fläche [[lon, lat], …]
  const r5 = v => Math.round(v * 1e5) / 1e5;
  const ng = sanitizeNogos(nogos).map(n => n.kind === "circle" ? [r5(n.c[0]), r5(n.c[1]), n.r] : n.pts.map(p => [r5(p[0]), r5(p[1])]));
  if (ng.length) data.ng = ng;
  return `${siteOrigin()}/routing.html?r=${base64UrlEncode(JSON.stringify(data))}`;
}

export async function shareLink(plan, title) {
  const url = buildShareUrl(plan);
  try {
    await Share.share({ title: title || "Route", text: title || "Route", url, dialogTitle: tx("Route teilen") });
  } catch (e) {
    if (/cancel/i.test(String(e && e.message))) return url;
    // Teilen nicht möglich (z. B. im Browser): Zwischenablage
    if (navigator.clipboard) await navigator.clipboard.writeText(url);
    else throw e;
  }
  return url;
}
