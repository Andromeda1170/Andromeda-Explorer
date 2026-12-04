/* Gespeicherte Orte: Speichern aus jedem Ort-Blatt, Liste unter Mehr
 * (nach Kategorien), Kategorien anlegen/umbenennen/löschen, Teilen
 * (einzeln als Text mit Link, eine Kategorie als GPX), auf der Karte als
 * Ebene „Gespeicherte Orte“. */
import { Share } from "@capacitor/share";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { $, toast, openSheet, closeSheet, escapeHtml } from "../core/ui.js";
import {
  listCats, getCat, listPlaces, getPlace, addPlace, updatePlace, removePlace,
  addCat, updateCat, removeCat, onPlacesChange, placesGpx,
} from "../core/placestore.js";
import { getSettings, onSettingChange } from "../core/settings.js";
import { onMapReady } from "../core/offlinemap.js";
import { drawEmojiIcon, registerIconMaker } from "../core/poicats.js";
import { imageData } from "../core/osmc.js";
import { lastPosition } from "../core/location.js";
import { tx } from "../core/tx.js";

let ctx = null;
let showCat = null;          // Filter in der Liste (null = alle)
const COLOR = "#e8590c";
const EMOJIS = ["⭐", "❤️", "🏠", "🏕️", "⛰️", "💧", "🍽️", "🅿️", "📷", "🚲", "🥾", "📍"];

/* ---------- Karte ---------- */
function iconId(emoji) {
  const id = `sp:${emoji}`;
  if (!ctx.map.hasImage(id)) {
    ctx.map.addImage(id, imageData(drawEmojiIcon(emoji, COLOR, 44)), { pixelRatio: 2 });
    registerIconMaker("sp:", sid => drawEmojiIcon(sid.slice(3), COLOR, 44));
  }
  return id;
}
function updateLayer() {
  const map = ctx.map;
  if (!map.getSource("saved-places")) {
    map.addSource("saved-places", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({
      id: "saved-places", type: "symbol", source: "saved-places",
      layout: {
        "icon-image": ["get", "icon"], "icon-allow-overlap": true,
        "text-field": ["step", ["zoom"], "", 12, ["get", "name"]], "text-font": ["Noto Sans Medium"], "text-size": 11,
        "text-anchor": "top", "text-offset": [0, 1.2], "text-optional": true,
        visibility: getSettings().savedPlaces === false ? "none" : "visible",
      },
      paint: { "text-color": "#7a3000", "text-halo-color": "#ffffff", "text-halo-width": 1.4 },
    });
  }
  map.getSource("saved-places").setData({
    type: "FeatureCollection",
    features: listPlaces().map(p => ({
      type: "Feature", geometry: { type: "Point", coordinates: [p.lon, p.lat] },
      properties: { id: p.id, name: p.name, icon: iconId(getCat(p.cat).emoji) },
    })),
  });
}

/* Ort-Blatt für einen gespeicherten Ort (über mapinfo.showPlace) */
export function placeForSheet(p) {
  const c = getCat(p.cat);
  return { name: p.name, kind: !p.kind || p.kind === "point" ? "saved" : p.kind, lon: p.lon, lat: p.lat, ctx: `${c.emoji} ${c.name}${p.ctx ? " · " + p.ctx : ""}`,
    savedId: p.id, note: p.note || "" };
}

/* ---------- Speichern / Bearbeiten ---------- */
function catOptions(sel) {
  return listCats().map(c => `<option value="${escapeHtml(c.id)}"${c.id === sel ? " selected" : ""}>${escapeHtml(c.emoji)} ${escapeHtml(c.name)}</option>`).join("")
    + `<option value="__new">＋ Neue Kategorie …</option>`;
}

function formHtml(p) {
  return `<label class="field"><span>Name</span><input type="text" id="plName" maxlength="120" value="${escapeHtml(p.name || "")}"></label>
    <label class="field"><span>Kategorie</span><select id="plCat">${catOptions(p.cat || listCats()[0].id)}</select></label>
    <div id="plNewCat" class="field" hidden><span>Neue Kategorie</span>
      <div class="newcat-row"><select id="plNewEmoji">${EMOJIS.map(e => `<option>${e}</option>`).join("")}</select>
      <input type="text" id="plNewName" maxlength="60" placeholder="z. B. Quellen, Parkplätze"></div></div>
    <label class="field"><span>Notiz</span><textarea id="plNote" rows="2" maxlength="1000">${escapeHtml(p.note || "")}</textarea></label>
    <p class="muted">${(+p.lat).toFixed(5)}, ${(+p.lon).toFixed(5)}</p>`;
}
function bindNewCat() {
  $("plCat").addEventListener("change", () => { $("plNewCat").hidden = $("plCat").value !== "__new"; if (!$("plNewCat").hidden) $("plNewName").focus(); });
}
function readCat() {
  let cat = $("plCat").value;
  if (cat === "__new") {
    const n = ($("plNewName").value || "").trim();
    if (!n) { toast("Bitte einen Namen für die Kategorie eingeben."); return null; }
    cat = addCat(n, $("plNewEmoji").value).id;
  }
  return cat;
}

/* pl: { name, lat, lon, kind, ctx } aus Suche, Karte oder POI */
export function saveSheet(pl) {
  openSheet({
    title: "Ort speichern",
    html: formHtml({ name: pl.name || "", lat: pl.lat, lon: pl.lon, cat: showCat }),
    actions: [{ label: "Speichern", primary: true, onClick: () => {
      const cat = readCat();
      if (!cat) return;
      addPlace({ name: ($("plName").value || "").trim() || pl.name || "Ort", lat: pl.lat, lon: pl.lon, kind: pl.kind || "",
        ctx: pl.ctx || "", note: $("plNote").value, cat });
      closeSheet();
      toast("Gespeichert unter Mehr → Gespeicherte Orte.", "success");
    } }],
  });
  bindNewCat();
  setTimeout(() => { const i = $("plName"); if (i && !i.value) i.focus(); }, 60);
}

export function editSheet(id) {
  const p = getPlace(id);
  if (!p) return;
  openSheet({
    title: "Ort bearbeiten",
    html: formHtml(p),
    actions: [
      { label: "Löschen", danger: true, onClick: () => { removePlace(id); closeSheet(); toast("Ort gelöscht."); } },
      { label: "Teilen", onClick: () => sharePlace(p) },
      { label: "Speichern", primary: true, onClick: () => {
        const cat = readCat();
        if (!cat) return;
        updatePlace(id, { name: ($("plName").value || "").trim() || p.name, cat, note: $("plNote").value });
        closeSheet();
      } },
    ],
  });
  bindNewCat();
}

/* ---------- Teilen ---------- */
export async function sharePlace(p) {
  const url = `https://www.openstreetmap.org/?mlat=${p.lat.toFixed(6)}&mlon=${p.lon.toFixed(6)}#map=17/${p.lat.toFixed(6)}/${p.lon.toFixed(6)}`;
  const text = `${p.name}\n${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}\n${url}`;
  try { await Share.share({ title: p.name, text, dialogTitle: tx("Ort teilen") }); }
  catch (e) {
    if (/cancel/i.test(String(e && e.message))) return;
    try { await navigator.clipboard.writeText(text); toast("In die Zwischenablage kopiert."); } catch { toast("Teilen nicht möglich.", "error"); }
  }
}

async function shareList(items, title) {
  if (!items.length) { toast("Keine Orte zum Teilen."); return; }
  const gpx = placesGpx(items, title);
  const name = `${title.replace(/[^a-zA-Z0-9_\-äöüÄÖÜß ]+/g, "_").trim() || "Orte"}.gpx`;
  try {
    const w = await Filesystem.writeFile({ path: name, data: gpx, directory: Directory.Cache, encoding: Encoding.UTF8 });
    await Share.share({ title, files: [w.uri], dialogTitle: tx("Orte teilen (GPX)") });
  } catch (e) {
    if (/cancel/i.test(String(e && e.message))) return;
    // Browser: herunterladen
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([gpx], { type: "application/gpx+xml" }));
    a.download = name; a.click();
  }
}

/* ---------- Liste unter Mehr ---------- */
function distKm(p) {
  const me = lastPosition();
  if (!me) return null;
  return window.AndromedaUtils.haversineM(me.lat, me.lon, p.lat, p.lon) / 1000;
}
const fmtKm = d => (d == null ? "" : d < 10 ? `${d.toFixed(1).replace(".", ",")} km` : `${Math.round(d)} km`);

function renderList() {
  const cats = listCats();
  if (showCat && !cats.some(c => c.id === showCat)) showCat = null;
  $("placesCats").innerHTML = `<button type="button" data-cat="" class="${showCat ? "" : "active"}">Alle</button>`
    + cats.map(c => `<button type="button" data-cat="${escapeHtml(c.id)}" class="${showCat === c.id ? "active" : ""}">${escapeHtml(c.emoji)} ${escapeHtml(c.name)}</button>`).join("")
    + `<button type="button" data-manage="1">⚙ Kategorien</button>`;
  const items = listPlaces(showCat);
  $("placesEmpty").hidden = items.length > 0;
  $("placesList").innerHTML = items.map(p => {
    const c = getCat(p.cat);
    const sub = [showCat ? "" : c.name, p.ctx, fmtKm(distKm(p))].filter(Boolean).join(" · ");
    return `<li data-id="${escapeHtml(p.id)}"><span class="pl-ico">${escapeHtml(c.emoji)}</span><span class="grow"><b>${escapeHtml(p.name)}</b><small>${escapeHtml(sub)}</small></span>
      <button type="button" class="pl-more" data-edit="${escapeHtml(p.id)}" aria-label="Bearbeiten">⋯</button></li>`;
  }).join("");
}

function manageCats() {
  const cats = listCats();
  openSheet({
    title: "Kategorien",
    html: `<ul class="cat-list">${cats.map(c => `<li data-cid="${c.id}"><select data-emoji>${EMOJIS.concat(EMOJIS.includes(c.emoji) ? [] : [c.emoji]).map(e => `<option${e === c.emoji ? " selected" : ""}>${e}</option>`).join("")}</select>
        <input type="text" value="${escapeHtml(c.name)}" maxlength="60" data-name>
        ${cats.length > 1 ? `<button type="button" class="no-x" data-del aria-label="Löschen">✕</button>` : ""}</li>`).join("")}</ul>
      <div class="newcat-row"><select id="catNewEmoji">${EMOJIS.map(e => `<option>${e}</option>`).join("")}</select>
        <input type="text" id="catNewName" maxlength="60" placeholder="Neue Kategorie"><button type="button" class="btn" id="catAdd">＋</button></div>
      <p class="muted">Beim Löschen kommen die Orte in die erste Kategorie.</p>`,
    actions: [{ label: "Fertig", primary: true, onClick: closeSheet }],
  });
  const body = $("sheetBody");
  body.querySelectorAll("li[data-cid]").forEach(li => {
    const id = li.dataset.cid;
    li.querySelector("[data-name]").addEventListener("change", e => updateCat(id, { name: e.target.value.trim() || "Kategorie" }));
    li.querySelector("[data-emoji]").addEventListener("change", e => updateCat(id, { emoji: e.target.value }));
    const d = li.querySelector("[data-del]");
    if (d) d.addEventListener("click", () => { removeCat(id); manageCats(); });
  });
  $("catAdd").addEventListener("click", () => {
    const n = ($("catNewName").value || "").trim();
    if (!n) return;
    addCat(n, $("catNewEmoji").value);
    manageCats();
  });
}

function showOnMap(p) {
  ctx.showTab("map");
  ctx.map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(ctx.map.getZoom(), 15), duration: 700 });
  setTimeout(() => ctx.showPlace(placeForSheet(p)), 750);
}

export function initPlaces(c) {
  ctx = c;
  onMapReady(ctx.map, updateLayer);
  onPlacesChange(() => { onMapReady(ctx.map, updateLayer); if (!$("sub-places").hidden) renderList(); });
  onSettingChange((k, v) => {
    if (k === "savedPlaces" && ctx.map.getLayer("saved-places")) ctx.map.setLayoutProperty("saved-places", "visibility", v === false ? "none" : "visible");
  });
  $("placesCats").addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.manage) { manageCats(); return; }
    showCat = b.dataset.cat || null;
    renderList();
  });
  $("placesList").addEventListener("click", e => {
    const ed = e.target.closest("[data-edit]");
    if (ed) { editSheet(ed.dataset.edit); return; }
    const li = e.target.closest("li[data-id]");
    const p = li && getPlace(li.dataset.id);
    if (p) showOnMap(p);
  });
  $("placesShare").addEventListener("click", () => {
    const items = listPlaces(showCat);
    shareList(items, showCat ? getCat(showCat).name : "Gespeicherte Orte");
  });
}

export function onPlacesShown() { renderList(); }
