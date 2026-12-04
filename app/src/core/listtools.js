/* ============================================================
 * Listen ordnen: Suchen, Sortieren, nach Art filtern – und (Einstellung,
 * normalerweise aus) Ordner für Touren, Routen und Aufnahmen.
 *
 * Ordner gelten je Liste: ein Routen-Ordner enthält nur Routen usw.
 * Gespeichert in localStorage („ae.folders“), die Einträge selbst bleiben
 * unverändert (nur eine Zuordnung Eintrag → Ordner).
 *
 * Jede Liste beschreibt ihre Einträge mit acc(item) →
 *   { id, name, date (ms), dist (m), act, actLabel, actIcon, place, ll:[lon,lat] }
 * ============================================================ */
import { $, openSheet, closeSheet, escapeHtml, toast } from "./ui.js";
import { getSettings } from "./settings.js";
import { lastPosition } from "./location.js";

const FKEY = "ae.folders", SKEY = "ae.listSort";
export const LIST_LABEL = { tours: "Touren", routes: "Routen", recs: "Aufnahmen" };
const PLACEHOLDER = { tours: "Gespeicherte Touren suchen", routes: "Gespeicherte Routen suchen", recs: "Gespeicherte Aufnahmen suchen" };

/* ---------- Text vergleichen (Groß/klein, Umlaute, Akzente egal) ---------- */
export function fold(s) {
  return String(s || "").toLowerCase().replace(/ß/g, "ss").replace(/ä/g, "a").replace(/ö/g, "o").replace(/ü/g, "u")
    .normalize("NFD").replace(/[̀-ͯ]/g, "");
}
/* alle Wörter müssen irgendwo vorkommen */
export function matches(text, q) {
  const t = fold(text);
  return fold(q).split(/\s+/).filter(Boolean).every(w => t.includes(w));
}

/* ---------- Ordner ---------- */
function readF() { try { return JSON.parse(localStorage.getItem(FKEY) || "{}") || {}; } catch { return {}; } }
function writeF(f) { try { localStorage.setItem(FKEY, JSON.stringify(f)); } catch {} listeners.forEach(fn => { try { fn(); } catch {} }); }
function kindF(f, kind) { if (!f[kind]) f[kind] = { list: [], map: {} }; return f[kind]; }
const listeners = new Set();
export function onFoldersChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
window.addEventListener("ae-folders", () => listeners.forEach(fn => { try { fn(); } catch {} }));

export const foldersOn = () => !!getSettings().folders;
export function getFolders(kind) { return (readF()[kind] || { list: [] }).list.slice().sort((a, b) => a.name.localeCompare(b.name, "de")); }
export function folderOf(kind, id) {
  const k = readF()[kind];
  const fid = k && k.map[id];
  return fid && k.list.some(x => x.id === fid) ? fid : null;
}
export function folderName(kind, fid) { const f = getFolders(kind).find(x => x.id === fid); return f ? f.name : ""; }
export function createFolder(kind, name) {
  const f = readF(), k = kindF(f, kind);
  name = String(name || "").trim().slice(0, 60);
  if (!name) throw new Error("Bitte einen Namen eingeben.");
  if (k.list.some(x => fold(x.name) === fold(name))) throw new Error("Diesen Ordner gibt es schon.");
  const it = { id: "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name };
  k.list.push(it);
  writeF(f);
  return it;
}
export function renameFolder(kind, fid, name) {
  const f = readF(), k = kindF(f, kind);
  const it = k.list.find(x => x.id === fid);
  name = String(name || "").trim().slice(0, 60);
  if (it && name) { it.name = name; writeF(f); }
}
export function deleteFolder(kind, fid) {
  const f = readF(), k = kindF(f, kind);
  k.list = k.list.filter(x => x.id !== fid);
  for (const id of Object.keys(k.map)) if (k.map[id] === fid) delete k.map[id];
  writeF(f);
}
export function moveTo(kind, id, fid) {
  const f = readF(), k = kindF(f, kind);
  if (fid) k.map[id] = fid; else delete k.map[id];
  writeF(f);
}

/* ---------- Zustand je Liste (Suche nur im Speicher, Sortierung bleibt) ---------- */
const view = { tours: { q: "", act: "", folder: null, own: false }, routes: { q: "", act: "", folder: null }, recs: { q: "", act: "", folder: null } };
function sortOf(kind) { try { return (JSON.parse(localStorage.getItem(SKEY) || "{}") || {})[kind] || "new"; } catch { return "new"; } }
function setSort(kind, v) {
  let all = {};
  try { all = JSON.parse(localStorage.getItem(SKEY) || "{}") || {}; } catch {}
  all[kind] = v;
  try { localStorage.setItem(SKEY, JSON.stringify(all)); } catch {}
}
export const SORTS = {
  new: "Neueste zuerst", old: "Älteste zuerst", name: "Name A bis Z",
  short: "Kürzeste zuerst", long: "Längste zuerst", near: "In der Nähe zuerst",
};

const H = (a, b) => {
  const R = 6371000, t = Math.PI / 180;
  const s = Math.sin((b[1] - a[1]) * t / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin((b[0] - a[0]) * t / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
};

/* Einträge filtern und sortieren → { folders, rows: [{ item, a, folder }], cur, total, filtered } */
export function viewList(kind, items, acc) {
  const v = view[kind];
  const on = foldersOn();
  const folders = on ? getFolders(kind) : [];
  if (v.folder && !folders.some(f => f.id === v.folder)) v.folder = null;
  const fmap = new Map(folders.map(f => [f.id, f.name]));
  let rows = items.map(item => {
    const a = acc(item);
    const fid = on ? folderOf(kind, a.id) : null;
    return { item, a, folder: fid ? fmap.get(fid) : "", fid };
  });
  const total = rows.length;
  const acts = [...new Set(rows.map(r => r.a.act).filter(Boolean))];
  const hasOwn = rows.some(r => r.a.own);
  if (!hasOwn) v.own = false;
  if (v.own) rows = rows.filter(r => r.a.own);
  if (v.act && !acts.includes(v.act)) v.act = "";
  if (on && v.folder) rows = rows.filter(r => r.fid === v.folder);
  else if (on && !v.q) rows = rows.filter(r => !r.fid);          // oben: nur Einträge ohne Ordner (Ordner darüber)
  if (v.act) rows = rows.filter(r => r.a.act === v.act);
  if (v.q) rows = rows.filter(r => matches(`${r.a.name} ${r.a.place || ""} ${r.a.actLabel || ""} ${r.folder || ""} ${r.a.extra || ""}`, v.q));
  const sort = sortOf(kind);
  const me = sort === "near" ? lastPosition() : null;
  const cmp = {
    new: (x, y) => (y.a.date || 0) - (x.a.date || 0),
    old: (x, y) => (x.a.date || 0) - (y.a.date || 0),
    name: (x, y) => x.a.name.localeCompare(y.a.name, "de", { numeric: true }),
    short: (x, y) => (x.a.dist ?? 1e12) - (y.a.dist ?? 1e12),
    long: (x, y) => (y.a.dist ?? -1) - (x.a.dist ?? -1),
    near: (x, y) => (me && x.a.ll ? H([me.lon, me.lat], x.a.ll) : 1e12) - (me && y.a.ll ? H([me.lon, me.lat], y.a.ll) : 1e12),
  }[sort] || ((x, y) => (y.a.date || 0) - (x.a.date || 0));
  rows.sort(cmp);
  const showFolders = on && !v.folder ? folders.filter(f => !v.q || matches(f.name, v.q))
    .map(f => ({ ...f, count: items.filter(it => folderOf(kind, acc(it).id) === f.id).length })) : [];
  return { folders: showFolders, rows, cur: v.folder ? folders.find(f => f.id === v.folder) : null, total, acts, sort,
    filtered: !!(v.q || v.act || v.own), q: v.q, act: v.act, own: !!v.own, hasOwn, on, nearMissing: sort === "near" && !me };
}

/* ---------- Leiste über der Liste ---------- */
/* tools: Container; data: viewList-Ergebnis; actLabels: { id: "🥾 Wandern" } */
export function renderTools(kind, el, data, actLabels = {}) {
  const v = view[kind];
  const show = data.total >= 1 || data.on;
  el.hidden = !show;
  if (!show) return;
  // Eingabefeld nicht neu bauen, solange getippt wird (Fokus bleibt)
  if (!el.querySelector(".lt-q")) {
    el.innerHTML = `<div class="lt-row"><input type="search" class="lt-q" placeholder="${PLACEHOLDER[kind]}" enterkeyhint="search" autocomplete="off">
      <button type="button" class="btn ico lt-sort" aria-label="Reihenfolge ändern" title="Reihenfolge ändern"><svg viewBox="0 0 24 24"><path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3"/></svg></button></div>
      <div class="lt-acts seg-scroll"></div><div class="lt-folder"></div>`;
  }
  const q = el.querySelector(".lt-q");
  if (document.activeElement !== q) q.value = v.q;
  el.querySelector(".lt-sort").classList.toggle("on", data.sort !== "new");
  const acts = el.querySelector(".lt-acts");
  const showActs = data.acts.length >= 2;
  acts.hidden = !showActs && !data.hasOwn;
  acts.innerHTML = (showActs || data.hasOwn ? `<button type="button" data-lact="" class="${!v.act && !v.own ? "active" : ""}">Alle</button>` : "")
    + (data.hasOwn ? `<button type="button" data-lown class="${v.own ? "active" : ""}">✎ Eigene</button>` : "")
    + (showActs ? data.acts.map(a => `<button type="button" data-lact="${escapeHtml(a)}" class="${v.act === a ? "active" : ""}">${escapeHtml(actLabels[a] || a)}</button>`).join("") : "");
  const fo = el.querySelector(".lt-folder");
  fo.hidden = !data.on;
  fo.innerHTML = !data.on ? "" : data.cur
    ? `<button type="button" class="lt-up" data-lup>‹ Alle ${LIST_LABEL[kind]}</button><b class="lt-fname">📁 ${escapeHtml(data.cur.name)}</b>
       <button type="button" class="btn ico lt-fmenu" data-lfmenu aria-label="Ordner bearbeiten">⋯</button>`
    : `<span class="lt-fhint">${data.folders.length ? "" : "Noch keine Ordner"}</span><button type="button" class="btn lt-new" data-lnew>+ Ordner</button>`;
}

/* Zeilen für Ordner (oben in der Liste) */
export function folderRowsHtml(data) {
  return data.folders.map(f => `<li class="folder-row" data-folder="${escapeHtml(f.id)}"><span class="fo-ico">📁</span>
    <span class="grow"><b>${escapeHtml(f.name)}</b><small>${f.count} ${f.count === 1 ? "Eintrag" : "Einträge"}</small></span><span class="chev">›</span></li>`).join("");
}
/* Hinweis, wenn nichts übrig bleibt */
export function emptyRowHtml(kind, data) {
  if (data.rows.length || data.folders.length) return "";
  if (data.filtered) return `<li class="list-none">Keine Treffer${data.q ? ` für „${escapeHtml(data.q)}“` : ""}.</li>`;
  if (data.cur) return `<li class="list-none">Dieser Ordner ist leer. Einträge über ⋮ hierher verschieben.</li>`;
  if (data.on && data.total) return `<li class="list-none">Alle ${LIST_LABEL[kind]} liegen in Ordnern.</li>`;
  return "";
}
/* ⋮ an jeder Zeile (nur mit Ordnern) */
export const moreBtn = (data, id) => (data.on ? `<button type="button" class="li-more" data-move="${escapeHtml(id)}" aria-label="In Ordner verschieben">⋮</button>` : "");
/* Ordnername unter dem Eintrag (bei der Suche über alle Ordner) */
export const folderTag = (data, row) => (data.on && !data.cur && row.folder ? ` · 📁 ${row.folder}` : "");

/* Ereignisse für Leiste und Liste; rerender() zeichnet die Liste neu */
export function bindTools(kind, toolsEl, listEl, rerender) {
  const v = view[kind];
  let t = null;
  toolsEl.addEventListener("input", e => {
    if (!e.target.classList.contains("lt-q")) return;
    clearTimeout(t);
    t = setTimeout(() => { v.q = e.target.value.trim(); rerender(); }, 150);
  });
  toolsEl.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.classList.contains("lt-sort")) return sortSheet(kind, rerender);
    if (b.dataset.lact != null) { v.act = b.dataset.lact; if (!v.act) v.own = false; rerender(); return; }
    if (b.dataset.lown != null) { v.own = !v.own; rerender(); return; }
    if (b.dataset.lup != null) { v.folder = null; rerender(); return; }
    if (b.dataset.lnew != null) return newFolderSheet(kind, null, rerender);
    if (b.dataset.lfmenu != null) return folderMenu(kind, v.folder, rerender);
  });
  // vor den Klicks der Liste selbst (Öffnen eines Eintrags)
  listEl.addEventListener("click", e => {
    const mv = e.target.closest("[data-move]");
    if (mv) { e.stopPropagation(); e.preventDefault(); moveSheet(kind, mv.dataset.move, rerender); return; }
    const fo = e.target.closest("[data-folder]");
    if (fo) { e.stopPropagation(); v.folder = fo.dataset.folder; v.q = ""; const q = toolsEl.querySelector(".lt-q"); if (q) q.value = ""; rerender(); }
  }, true);
  onFoldersChange(rerender);
}

function sortSheet(kind, rerender) {
  const cur = sortOf(kind);
  openSheet({
    title: "Reihenfolge",
    html: `<div class="menu-list">${Object.entries(SORTS).map(([k, l]) => `<button type="button" class="menu-item" data-s="${k}"><span>${k === cur ? "✓" : ""}</span>${l}</button>`).join("")}</div>`,
  });
  $("sheetBody").querySelectorAll("[data-s]").forEach(b => b.addEventListener("click", () => {
    setSort(kind, b.dataset.s); closeSheet(); rerender();
    if (b.dataset.s === "near" && !lastPosition()) toast("Noch keine Position. Sobald es eine gibt, stimmt die Reihenfolge.");
  }));
}

function newFolderSheet(kind, thenMoveId, rerender) {
  openSheet({
    title: "Neuer Ordner",
    html: `<label class="field"><span>Name</span><input type="text" id="ltFName" maxlength="60" placeholder="z. B. Tirol, Mit Kindern, 2026"></label>`,
    actions: [
      { label: "Abbrechen", onClick: closeSheet },
      { label: "Anlegen", primary: true, onClick: () => {
        try {
          const f = createFolder(kind, $("ltFName").value);
          if (thenMoveId) moveTo(kind, thenMoveId, f.id);
          closeSheet(); rerender();
          toast(thenMoveId ? `In „${f.name}“ verschoben` : `Ordner „${f.name}“ angelegt`);
        } catch (e) { toast(e.message, "error"); }
      } },
    ],
  });
  setTimeout(() => { const i = $("ltFName"); if (i) i.focus(); }, 60);
}

function folderMenu(kind, fid, rerender) {
  const name = folderName(kind, fid);
  openSheet({
    title: `📁 ${name}`,
    html: `<label class="field"><span>Name</span><input type="text" id="ltFName" maxlength="60" value="${escapeHtml(name)}"></label>`,
    actions: [
      { label: "Ordner löschen", danger: true, onClick: () => {
        openSheet({
          title: "Ordner löschen?",
          html: `<p>Der Ordner „${escapeHtml(name)}“ wird gelöscht. Was darin liegt, bleibt erhalten und steht dann wieder unter „Alle“.</p>`,
          actions: [
            { label: "Abbrechen", onClick: closeSheet },
            { label: "Löschen", danger: true, onClick: () => { deleteFolder(kind, fid); view[kind].folder = null; closeSheet(); rerender(); } },
          ],
        });
      } },
      { label: "Umbenennen", primary: true, onClick: () => { renameFolder(kind, fid, $("ltFName").value); closeSheet(); rerender(); } },
    ],
  });
}

export function moveSheet(kind, id, rerender = () => {}) {
  const cur = folderOf(kind, id);
  const fs = getFolders(kind);
  openSheet({
    title: "In Ordner verschieben",
    html: `<div class="menu-list">
      ${fs.map(f => `<button type="button" class="menu-item" data-to="${escapeHtml(f.id)}"><span>${f.id === cur ? "✓" : "📁"}</span>${escapeHtml(f.name)}</button>`).join("")}
      <button type="button" class="menu-item" data-to=""><span>${!cur ? "✓" : "↩"}</span>Kein Ordner</button>
      <button type="button" class="menu-item" data-new><span>＋</span>Neuer Ordner …</button></div>`,
  });
  $("sheetBody").querySelectorAll("[data-to]").forEach(b => b.addEventListener("click", () => {
    moveTo(kind, id, b.dataset.to || null); closeSheet(); rerender();
  }));
  $("sheetBody").querySelector("[data-new]").addEventListener("click", () => newFolderSheet(kind, id, rerender));
}

/* ---------- Auswahl mit Suche (z. B. im TourPack-Editor) ----------
 * items: [{ id, icon, title, sub, text, act, own, fid }] – text = alles Durchsuchbare
 * kind: "tours" | "routes" | "recs" → Ordner (wenn eingeschaltet) zum Hineintippen
 * filters: [{ id, label, test(item) }] – Filterknöpfe über der Liste (einer aktiv) */
export function pickFromList({ title, items, placeholder = "Suchen …", onPick, back = null, kind = null, filters = [] }) {
  const on = kind && foldersOn();
  const folders = on ? getFolders(kind) : [];
  if (on) for (const it of items) it.fid = folderOf(kind, it.id);
  const st = { q: "", f: "", folder: null };
  const usable = filters.filter(f => items.some(f.test));
  const draw = () => {
    let list = items;
    const flt = usable.find(f => f.id === st.f);
    if (flt) list = list.filter(flt.test);
    if (st.folder) list = list.filter(it => it.fid === st.folder);
    else if (on && !st.q) list = list.filter(it => !it.fid);
    if (st.q) list = list.filter(it => matches(`${it.title} ${it.sub} ${it.text || ""}`, st.q));
    const cur = st.folder ? folders.find(f => f.id === st.folder) : null;
    const fRows = on && !st.folder ? folders.filter(f => !st.q || matches(f.name, st.q)).map(f => {
      const n = items.filter(it => it.fid === f.id && (!flt || flt.test(it))).length;
      return n ? `<button type="button" class="menu-item" data-pf="${escapeHtml(f.id)}"><span>📁</span><span class="grow">${escapeHtml(f.name)}<small>${n} ${n === 1 ? "Eintrag" : "Einträge"}</small></span><span class="chev">›</span></button>` : "";
    }).join("") : "";
    const up = cur ? `<button type="button" class="menu-item" data-pup><span>‹</span><span class="grow"><b>📁 ${escapeHtml(cur.name)}</b><small>Zurück zu allen</small></span></button>` : "";
    $("ltPickList").innerHTML = up + fRows + (list.length
      ? list.slice(0, 200).map(it => `<button type="button" class="menu-item" data-pid="${escapeHtml(it.id)}">${it.icon ? `<span>${escapeHtml(it.icon)}</span>` : ""}<span class="grow">${escapeHtml(it.title)}<small>${escapeHtml(it.sub || "")}</small></span></button>`).join("")
      : fRows ? "" : `<p class="muted">Nichts gefunden.</p>`);
    const fe = $("ltPickF");
    if (fe) fe.querySelectorAll("[data-pflt]").forEach(b => b.classList.toggle("active", b.dataset.pflt === st.f));
  };
  openSheet({
    title,
    html: `${items.length > 5 || folders.length ? `<input type="search" id="ltPickQ" class="lt-q block" placeholder="${escapeHtml(placeholder)}" autocomplete="off">` : ""}
      ${usable.length ? `<div class="seg-scroll disc-chips" id="ltPickF"><button type="button" data-pflt="">Alle</button>${usable.map(f => `<button type="button" data-pflt="${escapeHtml(f.id)}">${escapeHtml(f.label)}</button>`).join("")}</div>` : ""}
      <div class="menu-list lt-pick" id="ltPickList"></div>`,
    actions: back ? [{ label: "Zurück", onClick: back }] : [],
  });
  draw();
  const q = $("ltPickQ");
  if (q) q.addEventListener("input", () => { st.q = q.value.trim(); draw(); });
  const fe = $("ltPickF");
  if (fe) fe.addEventListener("click", e => { const b = e.target.closest("[data-pflt]"); if (b) { st.f = b.dataset.pflt; draw(); } });
  $("ltPickList").addEventListener("click", e => {
    const f = e.target.closest("[data-pf]");
    if (f) { st.folder = f.dataset.pf; st.q = ""; if (q) q.value = ""; draw(); return; }
    if (e.target.closest("[data-pup]")) { st.folder = null; draw(); return; }
    const b = e.target.closest("[data-pid]");
    if (b) { closeSheet(); onPick(b.dataset.pid); }
  });
}

/* Sicherung: Ordner und Sortierung */
export function exportLists() {
  let sort = {};
  try { sort = JSON.parse(localStorage.getItem(SKEY) || "{}") || {}; } catch {}
  return { folders: readF(), sort };
}
/* Ordner zusammenführen (gleiche ID oder gleicher Name), Zuordnungen nur für
 * Einträge ohne Ordner übernehmen */
export function importLists(src) {
  const f = readF();
  for (const [kind, k] of Object.entries((src && src.folders) || {})) {
    if (!k || !Array.isArray(k.list)) continue;
    const dst = kindF(f, kind), idMap = new Map();
    for (const it of k.list) {
      const same = dst.list.find(x => x.id === it.id) || dst.list.find(x => fold(x.name) === fold(it.name));
      if (same) idMap.set(it.id, same.id);
      else { dst.list.push({ id: it.id, name: String(it.name || "").slice(0, 60) }); idMap.set(it.id, it.id); }
    }
    for (const [id, fid] of Object.entries(k.map || {})) if (!dst.map[id] && idMap.has(fid)) dst.map[id] = idMap.get(fid);
  }
  writeF(f);
  if (src && src.sort) {
    let all = {};
    try { all = JSON.parse(localStorage.getItem(SKEY) || "{}") || {}; } catch {}
    try { localStorage.setItem(SKEY, JSON.stringify({ ...src.sort, ...all })); } catch {}
  }
}
