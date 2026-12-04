/* Einstellungen → Standard-Planungsparameter: gelten für jede neue Planung.
 * Was im Planer unter „Parameter“ geändert wird, gilt nur für die jeweilige Planung. */
import { $, openSheet, closeSheet, escapeHtml, toast } from "../core/ui.js";
import { getSettings, setSetting } from "../core/settings.js";
import { ACTIVITIES, FOOT_OPTIONS, BIKE_OPTIONS, SAC_LEVELS, FITNESS, standardOptions, standardFitness } from "../core/routing.js";

const ARTS = () => Object.keys(ACTIVITIES).filter(k => !ACTIVITIES[k].custom);

export function planDefaultsSheet(onChange) {
  const draft = { fitness: standardFitness(), options: Object.fromEntries(ARTS().map(k => [k, standardOptions(k)])) };
  let art = ARTS()[0];

  const optsHtml = () => {
    const a = ACTIVITIES[art], o = draft.options[art];
    let h = "";
    if (a.kind === "foot") {
      const sel = (key, labelFn) => `<select data-key="${key}">${SAC_LEVELS.map(l =>
        `<option value="${l.v}"${o[key] === l.v ? " selected" : ""}>${escapeHtml(labelFn(l))}</option>`).join("")}</select>`;
      h += `<label class="field"><span>Maximale SAC-Schwierigkeit</span>${sel("SAC_scale_limit", l => l.label)}</label>`;
      h += `<label class="field"><span>Bevorzugte SAC-Schwierigkeit</span>${sel("SAC_scale_preferred", l => l.label.split(":")[0])}</label>`;
    }
    h += (a.kind === "bike" ? BIKE_OPTIONS : FOOT_OPTIONS).map(opt =>
      `<label class="check"><input type="checkbox" data-key="${opt.key}"${o[opt.key] ? " checked" : ""}><span>${escapeHtml(opt.label)}</span></label>`).join("");
    return h;
  };
  const readInputs = () => {
    const o = draft.options[art];
    document.querySelectorAll("#pdOpts [data-key]").forEach(el => { o[el.dataset.key] = el.type === "checkbox" ? el.checked : el.value; });
    if (o.SAC_scale_preferred != null && +o.SAC_scale_preferred > +o.SAC_scale_limit) o.SAC_scale_preferred = o.SAC_scale_limit;
    const f = $("pdFitness");
    if (f) draft.fitness = parseFloat(f.value) || draft.fitness;
  };
  const chips = () => ARTS().map(k => `<button type="button" data-art="${escapeHtml(k)}" class="${k === art ? "active" : ""}">${escapeHtml(ACTIVITIES[k].icon)} ${escapeHtml(ACTIVITIES[k].label)}</button>`).join("");

  openSheet({
    title: "Standard-Planungsparameter",
    html: `<p class="muted">Gelten für jede neue Planung. Änderungen im Planer unter „Parameter“ gelten nur für die jeweilige Planung. Nachgeplante Wege (GPX, Aufnahme, entlang eines Wegs) werden ohne SAC-Grenze gerechnet.</p>
      <label class="field"><span>Persönliche Einstellung</span><select id="pdFitness">${FITNESS.map(f =>
        `<option value="${f.v}"${f.v === draft.fitness ? " selected" : ""}>${escapeHtml(f.label)}</option>`).join("")}</select>
        <small class="muted">Die Zeitangabe wird mit diesem Faktor gerechnet.</small></label>
      <div class="seg-scroll disc-chips" id="pdArts">${chips()}</div>
      <div id="pdOpts">${optsHtml()}</div>`,
    actions: [
      { label: "Standard wiederherstellen", onClick: () => {
        setSetting("planDefaults", null);
        closeSheet(); toast("Standard-Planungsparameter zurückgesetzt"); onChange && onChange();
      } },
      { label: "Übernehmen", primary: true, onClick: () => {
        readInputs();
        setSetting("planDefaults", { fitness: draft.fitness, options: draft.options });
        closeSheet(); toast("Gilt ab der nächsten neuen Planung"); onChange && onChange();
      } },
    ],
  });
  $("pdArts").addEventListener("click", e => {
    const b = e.target.closest("[data-art]");
    if (!b || b.dataset.art === art) return;
    readInputs();
    art = b.dataset.art;
    $("pdArts").innerHTML = chips();
    $("pdOpts").innerHTML = optsHtml();
  });
}
