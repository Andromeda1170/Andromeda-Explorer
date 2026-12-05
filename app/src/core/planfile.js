/* ============================================================
 * Plandatei (.tourplan): alles, was der Planer braucht, um eine Route
 * selbst zu berechnen – Name, Art, Optionen, Tempo, Punkte und bei
 * eigenen Profilen das Profil selbst. Zum Weitergeben (WhatsApp, Mail …)
 * und Öffnen in der App (Planer → Mehr → Plandatei öffnen oder „Öffnen mit“).
 * ============================================================ */
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { ACTIVITIES } from "./routing.js";
import { profileForActivity, listProfiles, saveProfile, activityId, checkBrf } from "./profiles.js";
import { tx } from "./tx.js";
import { sanitizeNogos } from "./nogo.js";

export const PLAN_FORMAT = "andromeda-tourplan";
const MAX_POINTS = 200;              // wie im Planer

export function buildPlanFile({ name, activity, options, fitness, points, sacFloor, nogos }) {
  const data = {
    format: PLAN_FORMAT, version: 1, name: name || "Route", created: new Date().toISOString(),
    activity, options: options || {}, fitness: fitness || null,
    ...(sacFloor ? { sacFloor } : {}),        // nachgeplanter Weg enthält diese SAC-Stufe
    // auto: automatisch gesetzter Zwischenpunkt (beim Empfänger je nach Einstellung ausgeblendet)
    points: points.map(p => ({ lon: +p.lngLat[0].toFixed(6), lat: +p.lngLat[1].toFixed(6), sl: !!p.sl, ...(p.auto ? { auto: true } : {}), ...(p.fx ? { f: true } : {}) })),
  };
  // Sperrgebiete: Kreis { kind: "circle", c: [lon, lat], r } oder Fläche { kind: "poly", pts }
  const ng = sanitizeNogos(nogos);
  if (ng.length) data.nogos = ng;
  const prof = profileForActivity(activity);
  if (prof) data.profile = { name: prof.name, emoji: prof.emoji, kind: prof.kind, note: prof.note || "", text: prof.text };
  return JSON.stringify(data, null, 1);
}

const fileName = name => (String(name || "route").replace(/[^a-zA-Z0-9_\-äöüÄÖÜß ]+/g, "_").trim() || "route").slice(0, 80);

export async function sharePlanFile(plan) {
  const text = buildPlanFile(plan);
  const w = await Filesystem.writeFile({ path: `${fileName(plan.name)}.tourplan`, data: text, directory: Directory.Cache, encoding: "utf8" });
  await Share.share({ title: plan.name || "Route", files: [w.uri], dialogTitle: tx("Plandatei teilen") });
}

/* Ist das eine Plandatei? (Bytes oder Text) */
export function looksLikePlanFile(bytes) {
  let i = 0;
  while (i < bytes.length && i < 8 && (bytes[i] === 0x20 || bytes[i] === 0x0a || bytes[i] === 0x0d || bytes[i] === 0x09 || bytes[i] === 0xef || bytes[i] === 0xbb || bytes[i] === 0xbf)) i++;
  if (bytes[i] !== 0x7b) return false;                          // „{“
  return new TextDecoder().decode(bytes.subarray(0, 400)).includes(PLAN_FORMAT);
}

/* Text → { name, activity, options, fitness, points: [{ ll, sl }], note, sacFloor, nogos } oder Fehler */
export function readPlanFile(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new Error("Die Datei ist keine gültige Plandatei."); }
  if (!d || d.format !== PLAN_FORMAT || !Array.isArray(d.points)) throw new Error("Die Datei ist keine gültige Plandatei.");
  const points = d.points.filter(p => p && isFinite(p.lon) && isFinite(p.lat) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180)
    .slice(0, MAX_POINTS).map(p => ({ ll: [+p.lon, +p.lat], sl: !!p.sl, auto: !!p.auto, f: !!p.f }));
  if (points.length < 1) throw new Error("Die Plandatei enthält keine Punkte.");
  let activity = typeof d.activity === "string" ? d.activity : "hiking";
  let note = "";
  if (activity.startsWith("c_") || !ACTIVITIES[activity]) {
    const p = d.profile;
    if (p && typeof p.text === "string" && p.name && !checkBrf(p.text)) {
      // eigenes Profil: vorhandenes gleicher Art und gleichen Inhalts verwenden, sonst anlegen
      const kind = p.kind === "bike" ? "bike" : "foot";
      let prof = listProfiles().find(x => x.text === p.text && x.kind === kind);
      if (!prof) { prof = saveProfile({ name: String(p.name).slice(0, 40), emoji: p.emoji || "🧩", kind, note: p.note || "", text: p.text }); note = `Profil „${prof.name}“ wurde angelegt.`; }
      activity = activityId(prof);
    } else {
      activity = d.profile && d.profile.kind === "bike" ? "trekking" : "hiking";
      note = "Das eigene Profil fehlt. Gerechnet wird mit dem Standardprofil.";
    }
  }
  const options = d.options && typeof d.options === "object" ? d.options : {};
  const fitness = d.fitness != null && isFinite(parseFloat(d.fitness)) ? parseFloat(d.fitness) : null;
  const sacFloor = Math.max(0, Math.min(6, Math.floor(+d.sacFloor || 0)));
  const nogos = sanitizeNogos(d.nogos);
  return { name: typeof d.name === "string" ? d.name.slice(0, 80) : "Route", activity, options, fitness, points, note, sacFloor, nogos };
}
