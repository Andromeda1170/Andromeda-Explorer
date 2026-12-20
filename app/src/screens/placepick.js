/* Ganzseitige Ortssuche (wie die Kartensuche, aber nur Orte, Gipfel,
 * Hütten u. Ä. aus den Offline-Karten) – danach den Umkreis wählen.
 * pickPlace(ctx, { title, onPick({ name, lat, lon }, radiusKm), radii, radius }) */
import { $, escapeHtml, openSheet, closeSheet } from "../core/ui.js";
import { searchOffline, preloadSearch, searchTiles } from "../core/search.js";
import { isPlaceKind } from "../core/query.js";
import { lastPosition } from "../core/location.js";
import { placeInfo } from "./mapinfo.js";
import { installedNames } from "../core/packages.js";

const OK_KINDS = new Set(["lake", "valley", "glacier", "saddle", "pass", "peak", "volcano", "alpine_hut", "wilderness_hut", "viewpoint"]);
const okKind = k => isPlaceKind(k) || OK_KINDS.has(k);

let cur = null, seq = 0, timer = null, hits = [];

function screen() {
  let el = $("placePick");
  if (el) return el;
  el = document.createElement("section");
  el.id = "placePick";
  el.className = "search-screen place-pick";
  el.hidden = true;
  el.innerHTML = `<div class="search-head">
      <button id="ppBack" class="icon-btn" type="button" aria-label="Zurück"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button>
      <input id="ppInput" type="search" placeholder="Ort, Gipfel oder Hütte" autocomplete="off" enterkeyhint="search">
      <button id="ppClear" class="icon-btn" type="button" aria-label="Leeren" hidden><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>
    <div id="ppBody" class="search-body"></div>`;
  document.body.appendChild(el);
  $("ppBack").addEventListener("click", close);
  $("ppClear").addEventListener("click", () => { $("ppInput").value = ""; render(); $("ppInput").focus(); });
  $("ppInput").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(render, 220); });
  $("ppInput").addEventListener("keydown", e => { if (e.key === "Enter") { clearTimeout(timer); render(); $("ppInput").blur(); } });
  $("ppBody").addEventListener("click", e => {
    const li = e.target.closest("li[data-idx]");
    if (li && hits[+li.dataset.idx]) choose(hits[+li.dataset.idx]);
  });
  return el;
}

const fmtDist = km => (km == null ? "" : km < 1 ? `${Math.round(km * 1000)} m` : `${km < 10 ? km.toFixed(1).replace(".", ",") : Math.round(km)} km`);

function row(it, i) {
  const info = placeInfo(it.kind, it);
  const sub = [info.label, it.ele != null ? `▲ ${it.ele} m` : "", it.ctx, it.dist != null ? `↔ ${fmtDist(it.dist)}` : ""].filter(Boolean).join(" · ");
  return `<li data-idx="${i}"><span class="poi-ico sm" style="border-color:${info.color}">${info.emoji}</span>
    <span><b>${escapeHtml(it.name || info.label)}</b><small>${escapeHtml(sub)}</small></span></li>`;
}

function hint() {
  if (searchTiles().length) return `<p class="muted">Orte, Gipfel und Hütten aus den Offline-Karten.</p>`;
  return `<p class="note">${installedNames().length
    ? "Für die Ortssuche fehlt in den Offline-Karten noch die Suchdatei (Mehr → Offline-Karten aktualisieren)."
    : "Für die Ortssuche zuerst eine Offline-Karte laden (Mehr → Offline-Karten)."}</p>`;
}

async function render() {
  const q = $("ppInput").value.trim();
  $("ppClear").hidden = !q;
  const my = ++seq;
  if (q.length < 2) { hits = []; $("ppBody").innerHTML = hint(); return; }
  $("ppBody").innerHTML = `<p class="muted"><span class="spinner"></span> Wird gesucht …</p>`;
  const me = lastPosition();
  let list = [];
  try { list = await searchOffline(q, me ? [me.lon, me.lat] : null, 200); } catch (e) { console.warn("Ortssuche", e); }
  if (my !== seq) return;
  hits = list.filter(it => okKind(it.kind) && !it.route && isFinite(it.lat) && isFinite(it.lon)).slice(0, 40);
  $("ppBody").innerHTML = hits.length ? `<ul class="result-list">${hits.map(row).join("")}</ul>` : `<p class="muted">Offline nichts gefunden.</p>`;
}

function choose(it) {
  const c = cur;
  const place = { name: it.name || placeInfo(it.kind).label, lat: it.lat, lon: it.lon };
  $("ppInput").blur();
  openSheet({
    title: `Umkreis um ${place.name}`,
    html: `<div class="menu-list">${c.radii.map(r => `<button type="button" class="menu-item" data-r="${r}"><span>${r === c.radius ? "✓" : ""}</span>${r} km</button>`).join("")}</div>`,
  });
  $("sheetBody").querySelectorAll("[data-r]").forEach(b => b.addEventListener("click", () => {
    closeSheet();
    close();
    c.onPick(place, +b.dataset.r);
  }));
}

export function pickPlace(ctx, opts) {
  cur = { radii: [10, 25, 50, 100], radius: 25, ...opts };
  screen().hidden = false;
  cur.unBack = ctx.pushBack(close);
  preloadSearch();
  $("ppInput").value = "";
  render();
  setTimeout(() => $("ppInput").focus(), 50);
}

function close() {
  if (!cur) return;
  $("placePick").hidden = true;
  $("ppInput").blur();
  if (cur.unBack) cur.unBack();
  cur = null;
}
