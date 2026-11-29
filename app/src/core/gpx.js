/* GPX-Export: Track + Abbiegehinweise als <rte> im OsmAnd-Format
 * (wie Website, turninstr.js) — Weitergabe über das Teilen-Menü. */
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { tx } from "./tx.js";

const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function buildGpx(route, name) {
  const T = window.AndromedaTurns;
  const creator = T ? T.OSMAND_CREATOR : "Andromeda-Explorer";
  let x = `<?xml version="1.0" encoding="UTF-8"?>\n`;
  x += `<gpx version="1.1" creator="${esc(creator)}" xmlns="http://www.topografix.com/GPX/1/1" xmlns:osmand="https://osmand.net">\n`;
  x += `  <metadata><name>${esc(name)}</name></metadata>\n`;
  for (const w of route.waypoints || []) {
    x += `  <wpt lat="${w.lat.toFixed(6)}" lon="${w.lon.toFixed(6)}"><name>${esc(w.name || "")}</name></wpt>\n`;
  }
  if (T && route.hints && route.hints.length) {
    x += T.gpxRte(route.coords, route.hints, { durationS: route.time });
  }
  x += `  <trk>\n    <name>${esc(name)}</name>\n    <trkseg>\n`;
  for (const c of route.coords) {
    x += `      <trkpt lat="${c[1].toFixed(6)}" lon="${c[0].toFixed(6)}">`;
    if (c.length > 2 && isFinite(c[2])) x += `<ele>${Math.round(c[2] * 10) / 10}</ele>`;
    x += `</trkpt>\n`;
  }
  x += `    </trkseg>\n  </trk>\n</gpx>\n`;
  return x;
}

export async function shareGpx(route, name) {
  const xml = buildGpx(route, name);
  const file = name.replace(/[^\wäöüÄÖÜß.-]+/g, "_") + ".gpx";
  if (!Capacitor.isNativePlatform()) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([xml], { type: "application/gpx+xml" }));
    a.download = file;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    return;
  }
  const w = await Filesystem.writeFile({ path: file, data: xml, directory: Directory.Cache, encoding: Encoding.UTF8 });
  await Share.share({ title: name, files: [w.uri], dialogTitle: tx("GPX teilen oder speichern") });
}
