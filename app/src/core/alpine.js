/* ============================================================
 * Warnung bei alpinen Routen (über T3 der SAC-Skala)
 *
 * alpineInfo(tagSegments)  → { sac, km, poorVis } oder null (bis T3)
 * alpineLabel(info)        → Text für den Hinweis über der Karte
 * alpineSheet(info, opts)  → Erklärung; mit opts.onNavigate als
 *                            Rückfrage vor dem Start der Navigation
 * ============================================================ */
import { openSheet, closeSheet } from "./ui.js";

const SAC_NUM = { hiking: 1, mountain_hiking: 2, demanding_mountain_hiking: 3, alpine_hiking: 4, demanding_alpine_hiking: 5, difficult_alpine_hiking: 6 };
const POOR_VIS = new Set(["bad", "horrible", "no"]);

function segLen(t) {
  if (+t.length_m > 0) return +t.length_m;
  const c = Array.isArray(t.coords) ? t.coords : [];
  let m = 0;
  for (let i = 1; i < c.length; i++) {
    const a = c[i - 1], b = c[i];
    if (!Array.isArray(a) || !Array.isArray(b)) continue;
    const dy = (b[1] - a[1]) * 111195, dx = (b[0] - a[0]) * 111195 * Math.cos(a[1] * Math.PI / 180);
    if (isFinite(dx) && isFinite(dy)) m += Math.hypot(dx, dy);
  }
  return m;
}

export function alpineInfo(tagSegments) {
  let sac = 0, m = 0, poorVis = false;
  for (const t of Array.isArray(tagSegments) ? tagSegments : []) {
    if (!t || typeof t !== "object") continue;
    const wt = t.properties && t.properties.wayTags;
    const tags = typeof wt === "string" ? wt : "";
    const s = /(?:^|\s)sac_scale=([a-z_]+)/.exec(tags);
    const n = s ? SAC_NUM[s[1]] || 0 : 0;
    if (n > sac) sac = n;
    if (n >= 4) {
      m += segLen(t);
      const v = /(?:^|\s)trail_visibility=([a-z_]+)/.exec(tags);
      if (v && POOR_VIS.has(v[1])) poorVis = true;
    }
  }
  return sac >= 4 ? { sac, km: m / 1000, poorVis } : null;
}

export function alpineLabel(info) {
  return `Alpine Route · bis T${info.sac}`;
}

const fmtKm = km => (km >= 10 ? Math.round(km) : Math.round(km * 10) / 10).toString().replace(".", ",");

export function alpineSheet(info, { onNavigate = null } = {}) {
  // einzelne Sätze in eigenen Elementen (Übersetzung je Textknoten)
  const html = `<p>Die Route führt über alpines Gelände bis T${info.sac} der SAC-Skala.</p>
    ${info.km >= 0.1 ? `<p>Davon ${fmtKm(info.km)} km über T3.</p>` : ""}
    ${info.poorVis ? `<p>Teile davon sind schlecht sichtbar.</p>` : ""}
    <ul class="alpine-list">
      <li>Die Gehzeit ist nur eine grobe Schätzung und kann in diesem Gelände völlig falsch sein.</li>
      <li>Erforderlich sind Erfahrung im alpinen Gelände, Trittsicherheit, Schwindelfreiheit und passende Ausrüstung.</li>
      <li>Wetter, Verhältnisse am Berg und die eigene Tagesverfassung müssen passen. Eine Umkehrzeit vorab festlegen.</li>
      <li>Die Wegdaten stammen aus OpenStreetMap und können fehlen, falsch oder veraltet sein.</li>
    </ul>`;
  openSheet({
    title: "Alpine Route",
    html,
    actions: onNavigate
      ? [{ label: "Abbrechen", onClick: closeSheet }, { label: "Navigieren", primary: true, onClick: () => { closeSheet(); onNavigate(); } }]
      : [{ label: "Schließen", onClick: closeSheet }],
  });
}
