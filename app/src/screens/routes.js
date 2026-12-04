/* Touren → Meine Routen: gespeicherte Planungen öffnen, teilen,
 * umbenennen, löschen. */
import { uiLocale } from "../core/i18n-start.js";
import { $, openSheet, closeSheet, escapeHtml, fmtKm, fmtDuration, toast } from "../core/ui.js";
import { listRoutes, renameRoute, deleteRoute, onRoutesChange } from "../core/routestore.js";
import { ACTIVITIES, DEFAULT_FITNESS, defaultOptions } from "../core/routing.js";
import { sharePlanFile } from "../core/planfile.js";
import { viewList, renderTools, bindTools, folderRowsHtml, emptyRowHtml, moreBtn, folderTag, foldersOn, moveSheet } from "../core/listtools.js";

let ctx = null;

const ACT_LABEL = () => Object.fromEntries(Object.entries(ACTIVITIES).map(([k, a]) => [k, `${a.icon} ${a.label}`]));
const accRoute = r => {
  const a = ACTIVITIES[r.activity] || ACTIVITIES.hiking;
  const p0 = (r.points || [])[0];
  return { id: r.id, name: r.name || "", date: r.updated || r.created || 0, dist: r.stats ? r.stats.distance : null,
    act: r.activity, actLabel: a.label, ll: p0 ? p0.ll : null };
};

export function renderRoutes() { render(); }

function render() {
  const all = listRoutes();
  const data = viewList("routes", all, accRoute);
  renderTools("routes", $("routesTools"), data, ACT_LABEL());
  $("routesEmpty").hidden = all.length > 0;
  $("routesList").innerHTML = folderRowsHtml(data) + data.rows.map(row => {
    const r = row.item;
    const a = ACTIVITIES[r.activity] || ACTIVITIES.hiking;
    const st = r.stats || {};
    const sub = [a.label, st.distance ? fmtKm(st.distance) : "", st.ascent != null ? `↑ ${Math.round(st.ascent)} m` : ""].filter(Boolean).join(" · ") + folderTag(data, row);
    return `<li data-id="${escapeHtml(r.id)}"><span class="ri-icon">${escapeHtml(a.icon)}</span>
      <span class="grow"><b>${escapeHtml(r.name)}</b><small>${escapeHtml(sub)}</small></span>${moreBtn(data, r.id)}</li>`;
  }).join("") + emptyRowHtml("routes", data);
}

function menu(r) {
  const actions = [
    { label: "Öffnen", primary: true, wide: true, onClick: () => { closeSheet(); ctx.plan.openSaved(r); } },
      { label: "Plan teilen", onClick: async () => {
        closeSheet();
        try {
          await sharePlanFile({ name: r.name, activity: r.activity, options: r.options || defaultOptions(r.activity),
            fitness: r.fitness || DEFAULT_FITNESS, sacFloor: r.sacFloor || 0, points: (r.points || []).map(p => ({ lngLat: p.ll, sl: !!p.sl, auto: !!p.a, fx: !!p.f })) });
        } catch (e) { if (!/cancel/i.test(String(e && e.message))) toast("Teilen nicht möglich: " + (e.message || e), "error"); }
      } },
      { label: "Umbenennen", onClick: () => rename(r) },
      ...(foldersOn() ? [{ label: "In Ordner", onClick: () => moveSheet("routes", r.id, render) }] : []),
      { label: "Löschen", danger: true, onClick: () => confirmDelete(r) },
  ];
  // eine Zeile: Plan teilen, Umbenennen, Löschen (ganz rechts); Öffnen darüber
  const small = actions.filter(x => !x.wide);
  if (small.length === 3) small.forEach(x => { x.cls = "third"; });
  openSheet({
    title: r.name,
    html: `<p class="muted">Gespeichert am ${new Date(r.updated || r.created).toLocaleDateString(uiLocale())}</p>`,
    actions,
  });
}

function rename(r) {
  openSheet({
    title: "Umbenennen",
    html: `<label class="field"><span>Name</span><input type="text" id="renameInput" maxlength="80" value="${escapeHtml(r.name)}"></label>`,
    actions: [{ label: "Übernehmen", primary: true, onClick: () => {
      const v = ($("renameInput").value || "").trim();
      if (v) renameRoute(r.id, v);
      closeSheet();
    } }],
  });
  setTimeout(() => { const i = $("renameInput"); if (i) { i.focus(); i.select(); } }, 50);
}

function confirmDelete(r) {
  openSheet({
    title: "Route löschen?",
    html: `<p>„${escapeHtml(r.name)}“ wird gelöscht.</p>`,
    actions: [
      { label: "Abbrechen", onClick: () => menu(r) },
      { label: "Löschen", danger: true, onClick: () => { deleteRoute(r.id); closeSheet(); } },
    ],
  });
}

export function initRoutes(c) {
  ctx = c;
  $("routesList").addEventListener("click", e => {
    const li = e.target.closest("li[data-id]");
    if (!li) return;
    const r = listRoutes().find(x => x.id === li.dataset.id);
    if (r) menu(r);
  });
  bindTools("routes", $("routesTools"), $("routesList"), render);
  onRoutesChange(render);
  render();
}
