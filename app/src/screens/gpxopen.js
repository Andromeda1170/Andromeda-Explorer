/* ============================================================
 * GPX-Dateien: direkt navigieren oder im Planer nachplanen
 *
 * Mehr → GPX-Datei navigieren: Navigation entlang des Tracks ohne
 * Nachplanen. Enthält die Datei Abbiegeanweisungen (<rte> im
 * OsmAnd-Format, etwa aus dem Routenplaner), werden diese verwendet,
 * sonst leitet die Navigation die Hinweise aus der Form des Tracks ab
 * (core/navengine.js).
 *
 * Von außen geöffnete GPX-Datei („Öffnen mit“): Auswahl zwischen
 * Nachplanen im Planer und direkter Navigation.
 * ============================================================ */
import { $, toast, openSheet, closeSheet, escapeHtml, fmtKm } from "../core/ui.js";
import { ACTIVITIES } from "../core/routing.js";
import { parseLink } from "../core/linkopen.js";
import { openRemote } from "./tourview.js";

let ctx = null;

const MAX_GAP_M = 1000;          // größere Lücken zwischen Trackpunkten: gerade Linie
const H = (a, b) => window.AndromedaUtils.haversineM(a[1], a[0], b[1], b[0]);
const GPX_ACT = { hiking: "hiking", cycling: "trekking", running: "running" };

/* Bytes einer Datei: GPX? (XML mit <gpx am Anfang) */
export function looksLikeGpx(bytes) {
  const head = new TextDecoder().decode(bytes.subarray(0, 2048)).replace(/^﻿/, "").trimStart();
  return head.startsWith("<") && /<gpx[\s>]/i.test(head);
}

function baseName(name) {
  return String(name || "").replace(/\.gpx$/i, "").replace(/[_]+/g, " ").trim();
}

/* Text → { coords, hints, waypoints, title, suggest, length, maxGap } oder null (mit Meldung) */
export function readGpx(text, fileName) {
  let p;
  try { p = window.AndromedaGpx.parse(text); } catch (e) {
    toast("GPX nicht lesbar: " + (e.message || e), "error");
    return null;
  }
  const coords = (p.coords || []).filter(c => isFinite(c[0]) && isFinite(c[1]));
  if (coords.length < 2) {
    toast(p.waypoints && p.waypoints.length ? "Die GPX-Datei enthält nur Wegpunkte und keinen Track." : "Die GPX-Datei enthält keine Track-Punkte.", "error");
    return null;
  }
  let length = 0, maxGap = 0;
  for (let i = 1; i < coords.length; i++) {
    const d = H(coords[i - 1], coords[i]);
    length += d;
    if (d > maxGap) maxGap = d;
  }
  return {
    coords, hints: p.turnInstructions || [], waypoints: p.waypoints || [],
    title: p.trackName || baseName(fileName) || "GPX-Track",
    suggest: GPX_ACT[p.activity] || "hiking", length, maxGap,
  };
}

/* Von außen geöffnet: nachplanen oder navigieren? */
export function openGpxText(text, fileName) {
  const g = readGpx(text, fileName);
  if (!g) return;
  openSheet({
    title: "GPX-Datei öffnen",
    html: `<p><b data-no-i18n>${escapeHtml(g.title)}</b></p><p class="muted">${escapeHtml(summary(g))}</p>
      <div class="menu-list">
        <button type="button" class="menu-item" data-go="plan"><span>🗺</span><span class="grow">Im Planer öffnen<small>Nachplanen auf dem Wegenetz oder Anzeige als Linie</small></span></button>
        <button type="button" class="menu-item" data-go="nav"><span>🧭</span><span class="grow">Direkt navigieren<small>Navigation entlang des Tracks ohne Nachplanen</small></span></button>
      </div>`,
    actions: [{ label: "Abbrechen", onClick: closeSheet }],
  });
  $("sheetBody").querySelectorAll("[data-go]").forEach(b => b.addEventListener("click", () => {
    closeSheet();
    if (b.dataset.go === "plan") toPlanner(g);
    else navSheet(g);
  }));
}

function toPlanner(g) {
  ctx.plan.importTrack(g.coords, g.title, g.suggest);
}

function summary(g) {
  const parts = [fmtKm(g.length), `${g.coords.length} Trackpunkte`];
  if (g.waypoints.length) parts.push(`${g.waypoints.length} ${g.waypoints.length === 1 ? "Wegpunkt" : "Wegpunkte"}`);
  parts.push(g.hints.length ? "mit Abbiegeanweisungen" : "ohne Abbiegeanweisungen");
  return parts.join(" · ");
}

/* Navigation einrichten: Fortbewegungsart und Richtung */
function navSheet(g) {
  const order = Object.keys(ACTIVITIES).sort((a, b) => (b === g.suggest) - (a === g.suggest));
  const acts = order.map(id => { const a = ACTIVITIES[id];
    return `<button type="button" class="menu-item" data-act="${escapeHtml(id)}"><span>${escapeHtml(a.icon)}</span><span class="grow">${escapeHtml(a.label)}</span></button>`; }).join("");
  const sparse = g.maxGap > MAX_GAP_M;
  openSheet({
    title: "GPX-Track navigieren",
    html: `<p><b data-no-i18n>${escapeHtml(g.title)}</b></p><p class="muted">${escapeHtml(summary(g))}</p>
      ${g.hints.length ? "" : `<p class="note">Ohne Abbiegeanweisungen werden die Hinweise aus der Form des Tracks abgeleitet und sind daher ungenauer.</p>`}
      ${sparse ? `<p class="note warn">Zwischen einzelnen Trackpunkten liegen bis zu ${escapeHtml(fmtKm(g.maxGap))}. Dort verläuft die Linie gerade und folgt keinem Weg. Nachplanen im Planer ist in diesem Fall zweckmäßiger.</p>` : ""}
      <div class="set-group"><label class="set-row"><span class="set-text">Richtung umkehren<small>Vom Ende zum Anfang des Tracks. Abbiegeanweisungen der Datei entfallen dabei.</small></span><input type="checkbox" class="switch" id="gpxRev"></label></div>
      <h3 class="sheet-h">Fortbewegungsart</h3>
      <div class="menu-list">${acts}</div>`,
    actions: [
      ...(sparse ? [{ label: "Im Planer öffnen", onClick: () => { closeSheet(); toPlanner(g); } }] : []),
      { label: "Abbrechen", onClick: closeSheet },
    ],
  });
  $("sheetBody").querySelectorAll("[data-act]").forEach(b => b.addEventListener("click", () => {
    const rev = $("gpxRev").checked;
    closeSheet();
    startGpxNav(g, b.dataset.act, rev);
  }));
}

function startGpxNav(g, act, reverse) {
  const a = ACTIVITIES[act] || ACTIVITIES.hiking;
  const coords = reverse ? g.coords.slice().reverse() : g.coords;
  ctx.nav.startNav({
    kind: "gpx", title: g.title, group: a.group, planAct: act,
    coords, hints: reverse ? [] : g.hints, totalTime: null,
    waypoints: g.waypoints.map(w => ({ name: w.name || "", lat: w.lat, lon: w.lon, note: w.note || "" })),
    gpxInfo: `${g.coords.length} Trackpunkte${reverse ? ", umgekehrte Richtung" : ""}`,
  });
}

/* Mehr → Link öffnen: Routenplaner-Link → Planer, Tour-Link → Tour-Ansicht */
function linkSheet() {
  openSheet({
    title: "Link öffnen",
    html: `<p class="muted">Link aus dem Routenplaner der Website oder Link zu einer Tour.</p>
      <label class="field"><span>Link</span><input type="url" id="openLinkInput" placeholder="https://…" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <p class="note warn" id="openLinkErr" hidden></p>`,
    actions: [
      { label: "Abbrechen", onClick: closeSheet },
      { label: "Öffnen", primary: true, onClick: openLink },
    ],
  });
  const inp = $("openLinkInput");
  inp.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); openLink(); } });
  setTimeout(() => inp.focus(), 50);
}
async function openLink() {
  const inp = $("openLinkInput"), err = $("openLinkErr");
  if (!inp) return;
  let r;
  try { r = parseLink(inp.value); } catch (e) {
    err.textContent = e.message || String(e);
    err.hidden = false;
    return;
  }
  closeSheet();
  if (r.kind === "plan") await ctx.plan.openPlanFile(r.text);
  else await openRemote({ id: r.id, host: r.host, version: null });
}

export function initGpxOpen(c) {
  ctx = c;
  $("moreOpenLink").addEventListener("click", linkSheet);
  const input = $("gpxNavFile");
  $("moreGpxNav").addEventListener("click", () => input.click());
  input.addEventListener("change", async () => {
    const f = input.files && input.files[0];
    input.value = "";
    if (!f) return;
    const g = readGpx(await f.text(), f.name);
    if (g) navSheet(g);
  });
}
