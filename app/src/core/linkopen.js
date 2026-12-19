/* ============================================================
 * Links der Website öffnen (Mehr → Link öffnen)
 *
 *   …/routing.html?r=<base64url>         Routenplaner-Link (Format v1/v2 wie
 *                                         serializeRoute() in www/routing.html)
 *   …/tourpack/<id>/                      Tourseite
 *   …/tourpack-viewer.html?open=<id>      TourPack-Viewer
 *
 * Planer-Links enthalten nur Daten und werden von jeder https-Adresse
 * angenommen. Tour-Links laden Daten vom Server und werden nur von
 * bekannten Tourhostern angenommen.
 * ============================================================ */
import { ACTIVITIES } from "./routing.js";
import { SAFE_ID_RE } from "./tourpack.js";
import { listHosts } from "./tourhosts.js";
import { getSettings } from "./settings.js";

/* Feld-IDs der Website → Optionen der App (Umkehrung von core/share.js) */
const FOOT = {
  optHikingConsiderElevation: "consider_elevation", optHikingConsiderRiver: "consider_river",
  optHikingConsiderForest: "consider_forest", optHikingConsiderTown: "consider_town", optHikingIsWet: "iswet",
  optHikingConsiderNoise: "consider_noise", optHikingFastest: "shortest_way", optHikingPoorVisibility: "allow_poor_visibility",
  optSacLimit: "SAC_scale_limit", optSacPreferred: "SAC_scale_preferred",
  sacLimit: "SAC_scale_limit", sacPreferred: "SAC_scale_preferred",
};
const BIKE = {
  optStickToCycleroutes: "stick_to_cycleroutes", optAvoidUnsafe: "avoid_unsafe",
  optCyclingConsiderElevation: "consider_elevation", optCyclingConsiderTraffic: "consider_traffic",
  optCyclingConsiderRiver: "consider_river", optCyclingConsiderForest: "consider_forest",
  optCyclingConsiderTown: "consider_town", optCyclingConsiderNoise: "consider_noise", optCyclingFastest: "fastest_way",
};
const MAX_POINTS = 200;

/* erste Adresse aus einem eingefügten Text (Teilen-Texte enthalten oft mehr) */
export function extractUrl(text) {
  const m = String(text || "").match(/https?:\/\/[^\s<>"']+/i);
  if (!m) return null;
  try { return new URL(m[0].replace(/[).,;]+$/, "")); } catch { return null; }
}

function base64UrlDecode(s) {
  let b = s.replace(/-/g, "+").replace(/_/g, "/");
  while (b.length % 4) b += "=";
  const bin = atob(b);
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function activityFrom(a, p) {
  if (a === "running") return "running";
  if (a === "cycling") return p === "rennrad" ? "roadbike" : "trekking";
  return "hiking";
}

/* Routenplaner-Daten → Plan wie aus einer Plandatei (core/planfile.js) */
function planFromShare(obj) {
  if (!obj || (obj.v !== 1 && obj.v !== 2) || !Array.isArray(obj.w)) throw new Error("Der Link enthält keine gültige Route.");
  const points = obj.w
    .filter(p => p && isFinite(p.lat) && isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180)
    .slice(0, MAX_POINTS)
    .map(p => ({ lon: +(+p.lng).toFixed(6), lat: +(+p.lat).toFixed(6), sl: !!(p.sl || p.straightLine) }));
  if (points.length < 1) throw new Error("Der Link enthält keine Wegpunkte.");
  const activity = activityFrom(obj.a, obj.p);
  const map = ACTIVITIES[activity].kind === "bike" ? BIKE : FOOT;
  const options = {};
  if (obj.o && typeof obj.o === "object") {
    for (const [k, v] of Object.entries(obj.o)) {
      const key = map[k];
      if (!key) continue;
      if (key.startsWith("SAC_")) { const n = parseInt(v, 10); if (n >= 0 && n <= 6) options[key] = String(n); }
      else options[key] = !!v;
    }
  }
  const fitness = isFinite(parseFloat(obj.f)) ? parseFloat(obj.f) : null;
  // Sperrgebiete (kompakt, siehe core/share.js); geprüft wird beim Einlesen der Plandatei
  const nogos = Array.isArray(obj.ng) ? obj.ng.slice(0, 30).map(x => Array.isArray(x) && typeof x[0] === "number"
    ? { kind: "circle", c: [x[0], x[1]], r: x[2] } : { kind: "poly", pts: x }) : [];
  return { format: "andromeda-tourplan", version: 1, name: "", activity, options, fitness, points, ...(nogos.length ? { nogos } : {}) };
}

function knownHost(host) {
  const h = host.toLowerCase().replace(/^www\./, "");
  const own = new Set(listHosts().map(x => { try { return new URL(x.url).host.toLowerCase().replace(/^www\./, ""); } catch { return ""; } }));
  try { own.add(new URL(getSettings().manifestUrl).host.toLowerCase().replace(/^www\./, "")); } catch {}
  return own.has(h);
}

/* Text → { kind: "plan", text } (Inhalt einer Plandatei) | { kind: "tour", id, host } oder Fehler */
export function parseLink(input) {
  const u = extractUrl(input);
  if (!u) throw new Error("Im Text ist keine Adresse enthalten.");
  if (u.protocol !== "https:") throw new Error("Nur https-Adressen lassen sich öffnen.");
  const path = u.pathname.replace(/\/index\.html$/, "/");

  const r = u.searchParams.get("r");
  if (/\/routing\.html$/.test(path) || r) {
    if (!r) throw new Error("Der Link enthält keine Route.");
    let obj;
    try { obj = JSON.parse(base64UrlDecode(r)); } catch { throw new Error("Der Link enthält keine gültige Route."); }
    return { kind: "plan", text: JSON.stringify(planFromShare(obj)) };
  }

  let id = null;
  const m = path.match(/^\/tourpack\/([^/]+)\/?$/);
  if (m) id = decodeURIComponent(m[1]);
  else if (/\/tourpack-viewer\.html$/.test(path)) id = u.searchParams.get("open");
  if (id != null) {
    if (!SAFE_ID_RE.test(id)) throw new Error("Der Link enthält keine gültige Tour-ID.");
    if (!knownHost(u.host)) throw new Error(`Touren von ${u.host} lassen sich erst öffnen, wenn dieser Tourhoster unter Einstellungen → Tourhoster eingetragen ist.`);
    return { kind: "tour", id, host: u.host };
  }
  throw new Error("Dieser Link wird nicht unterstützt. Möglich sind Links des Routenplaners und von Touren.");
}
