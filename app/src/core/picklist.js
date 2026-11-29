/* Auswahl aus einer der Listen (Touren, Geplante Routen, Aufnahmen) in
 * genau derselben Darstellung: die Listen-Elemente werden für die Dauer der
 * Auswahl in eine eigene Vollbild-Seite verschoben (Suche, Sortierung,
 * Ordner und Filter arbeiten wie gewohnt), ein Tipp auf einen Eintrag wählt ihn. */
import { $ } from "./ui.js";

let cur = null;

function screen() {
  let el = $("pickScreen");
  if (el) return el;
  el = document.createElement("section");
  el.id = "pickScreen";
  el.className = "pick-screen";
  el.hidden = true;
  el.innerHTML = `<header class="screen-head"><button class="back" id="pickBack" type="button" aria-label="Zurück">‹</button><h1 id="pickTitle"></h1></header>
    <div id="pickBody" class="pick-body"></div>`;
  document.body.appendChild(el);
  $("pickBack").addEventListener("click", () => closePick(true));
  // vor den Klicks der Listen selbst: Eintrag wählen statt öffnen
  $("pickBody").addEventListener("click", e => {
    if (!cur) return;
    if (e.target.closest("button, input, a")) return;          // Ordner-Menü, ⋮, Suche
    const li = e.target.closest(cur.itemSel);
    if (!li || !$("pickBody").contains(li)) return;
    e.stopPropagation(); e.preventDefault();
    const id = li.getAttribute(cur.idAttr);
    const fn = cur.onPick;
    closePick(false);
    fn(id);
  }, true);
  return el;
}

/* opts: { title, ids: [Element-IDs], render(), itemSel, idAttr, onPick(id), onBack(), pushBack } */
export function pickFromScreen(opts) {
  if (cur) closePick(false);
  const el = screen();
  const body = $("pickBody");
  const moved = opts.ids.map(id => {
    const node = $(id);
    const mark = document.createComment("pick:" + id);
    node.parentNode.insertBefore(mark, node);
    body.appendChild(node);
    return { node, mark };
  });
  $("pickTitle").textContent = opts.title;
  cur = { ...opts, moved, unBack: opts.pushBack ? opts.pushBack(() => closePick(true)) : null };
  el.hidden = false;
  el.scrollTop = 0;
  document.body.classList.add("picking");
  opts.render();
}

export function closePick(back) {
  if (!cur) return;
  const c = cur;
  cur = null;
  if (c.unBack) c.unBack();
  for (const { node, mark } of c.moved) { mark.parentNode.insertBefore(node, mark); mark.remove(); }
  $("pickScreen").hidden = true;
  document.body.classList.remove("picking");
  c.render();
  if (back && c.onBack) c.onBack();
}
