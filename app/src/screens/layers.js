/* Ebenen-Menü der Karte: Wege, Routen, Höhenlinien, Schummerung
 * ein- und ausschalten, mit kleiner Legende. */
import { $, openSheet, closeSheet, escapeHtml } from "../core/ui.js";
import { getSettings, setSetting } from "../core/settings.js";
import { COLORS, hiddenPois } from "../core/offlinemap.js";
import { POI_GROUPS, POI_CATS, POI_DEFAULT_OFF } from "../core/poicats.js";
import { installedNames, hasKind, getManifest } from "../core/packages.js";

const sw = (color, label, dashed = false) =>
  `<span><i class="line${dashed ? " dashed" : ""}" style="--c:${color}"></i>${escapeHtml(label)}</span>`;

const ITEMS = [
  {
    key: "trailsSac", label: "Wanderwege nach Schwierigkeit",
    hint: "Einfärbung nach der SAC-Skala wie auf den Wegweisern, ab Zoomstufe 11. Gestrichelte Linien kennzeichnen schlecht sichtbare Pfade, ein Antippen zeigt Details.",
    legend: [sw(COLORS.sac[1], "leicht (T1)"), sw(COLORS.sac[2], "mittel (T2 bis T3)"),
      sw(COLORS.sac[5], "schwierig (T4 bis T6)"), sw(COLORS.sac[6], "Klettersteig", true)],
  },
  {
    key: "routesHike", label: "Wanderrouten",
    hint: "Mit Wegnummer und Markierung ab Zoomstufe 12, ein Antippen zeigt den Namen.",
    legend: [sw(COLORS.hike[3], "national"), sw(COLORS.hike[2], "regional"), sw(COLORS.hike[1], "lokal")],
  },
  {
    key: "routesBike", label: "Radrouten",
    legend: [sw(COLORS.bike[3], "national"), sw(COLORS.bike[2], "regional"), sw(COLORS.bike[1], "lokal")],
  },
  { key: "routesMtb", label: "Mountainbike-Routen", legend: [sw(COLORS.mtb, "MTB-Route")] },
  {
    key: "pois", label: "Hütten, Gipfel & Einrichtungen",
    hint: "Dieselben Kategorien wie in der Umgebungssuche, etwa Trinkwasser, Hütten, Grillplätze und Gasthäuser. Ein Antippen zeigt Details.",
    picker: true,
  },
  { key: "houseNumbers", label: "Hausnummern", hint: "Erst bei starker Vergrößerung ab Zoomstufe 17." },
  { key: "savedPlaces", label: "Gespeicherte Orte", hint: "Orte aus Mehr → Gespeicherte Orte." },
  { key: "contours", label: "Höhenlinien", hint: "Ab Zoomstufe 11, berechnet aus den Höhendaten der Offline-Karte." },
  { key: "hillshade", label: "Höhenschraffur", hint: "Plastische Darstellung des Geländes." },
];

export function openLayersSheet(ctx) {
  const s = getSettings();
  // Pakete ohne Wege-Ebene (vor Version 0.2 geladen) → Hinweis
  const m = getManifest();
  const outdated = installedNames().filter(n => !hasKind(n, "trails") && m?.tiles?.[n]?.files?.trails);
  const html = `
    <div class="layers"><div class="set-group">
      ${ITEMS.map(it => `
        <label class="set-row">
          <span class="set-text">${escapeHtml(it.label)}
            ${it.hint ? `<small>${escapeHtml(it.hint)}</small>` : ""}
            ${it.legend ? `<span class="legend line-legend">${it.legend.join("")}</span>` : ""}
            ${it.picker ? `<button type="button" class="link" id="layersPoiPick">${escapeHtml(pickLabel())} ›</button>` : ""}
          </span>
          <input type="checkbox" class="switch" data-key="${it.key}" ${s[it.key] ? "checked" : ""}>
        </label>`).join("")}</div>
      ${outdated.length ? `
        <p class="note">Für ${outdated.map(escapeHtml).join(", ")} fehlt noch die Wege-Ebene.
        <button type="button" class="link" id="layersUpdate">Offline-Karten aktualisieren</button></p>` : ""}
    </div>`;
  openSheet({ title: "Kartenebenen", html });
  $("sheetBody").querySelectorAll("input[data-key]").forEach(el => {
    el.addEventListener("change", () => {
      setSetting(el.dataset.key, el.checked);
      ctx.applyMapSettings();
    });
  });
  $("layersPoiPick").addEventListener("click", e => { e.preventDefault(); openPoiPicker(ctx, () => openLayersSheet(ctx)); });
  const up = $("layersUpdate");
  if (up) up.addEventListener("click", () => { closeSheet(); ctx.openTiles(outdated[0]); });
}

function pickLabel() {
  const off = hiddenPois().filter(id => POI_CATS[id]).length;
  const all = Object.keys(POI_CATS).length;
  return off ? `${all - off} von ${all} Arten · auswählen` : "Alle Arten · auswählen";
}

/* Auswahl der auf der Karte dargestellten Kategorien (die Suche findet immer alle).
 * back: zurück zum vorigen Blatt (z. B. Ebenen-Menü) */
export function openPoiPicker(ctx, back) {
  const off = new Set(hiddenPois());
  const groups = Object.entries(POI_GROUPS).map(([gid, g]) => {
    const cats = Object.entries(POI_CATS).filter(([, c]) => c.group === gid);
    const anyOn = cats.some(([id]) => !off.has(id));
    return `<div class="poi-pick-group">
      <label class="poi-pick-head"><b>${escapeHtml(g.label)}</b>
        <input type="checkbox" class="switch" data-grp="${gid}"${anyOn ? " checked" : ""} aria-label="${escapeHtml(g.label)} ein/aus"></label>
      <div class="poi-pick">${cats.map(([id, c]) =>
        `<button type="button" class="poi-chip${off.has(id) ? "" : " on"}" data-cat="${id}" aria-pressed="${!off.has(id)}"><span>${c.emoji}</span>${escapeHtml(c.label)}</button>`).join("")}</div>
    </div>`;
  }).join("");
  openSheet({
    title: "Symbole auf der Karte",
    html: `<div id="poiPickWrap"><p class="muted">Ausgeblendete Arten findet die Suche trotzdem.</p>${groups}</div>`,
    actions: [
      { label: "Standard", onClick: () => { off.clear(); POI_DEFAULT_OFF.forEach(id => off.add(id)); paint(); save(); } },
      { label: "Fertig", primary: true, onClick: () => { closeSheet(); if (back) back(); } },
    ],
  });
  const body = $("poiPickWrap");   // jedes Mal neu: keine alten Ereignisse
  const save = () => {
    setSetting("poiOff", [...off]);
    if (!getSettings().pois && off.size < Object.keys(POI_CATS).length) setSetting("pois", true);
    ctx.applyMapSettings();
  };
  const paint = () => {
    body.querySelectorAll(".poi-chip").forEach(b => {
      const on = !off.has(b.dataset.cat);
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on);
    });
    body.querySelectorAll("input[data-grp]").forEach(sw => {
      sw.checked = Object.entries(POI_CATS).some(([id, c]) => c.group === sw.dataset.grp && !off.has(id));
    });
  };
  body.addEventListener("click", e => {
    const chip = e.target.closest(".poi-chip");
    if (chip) {
      const id = chip.dataset.cat;
      if (off.has(id)) off.delete(id); else off.add(id);
      paint(); save(); return;
    }
  });
  body.addEventListener("change", e => {
    const sw = e.target.closest("input[data-grp]");
    if (!sw) return;
    const ids = Object.entries(POI_CATS).filter(([, c]) => c.group === sw.dataset.grp).map(([id]) => id);
    ids.forEach(id => (sw.checked ? off.delete(id) : off.add(id)));
    paint(); save();
  });
}
