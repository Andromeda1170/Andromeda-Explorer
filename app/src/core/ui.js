/* Kleine UI-Helfer: Toast, Bottom-Sheet, Formatierung. */

export const $ = id => document.getElementById(id);

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

let toastTimer = null;
/* Bei offenem Fenster steht der Toast über dessen Oberkante, nicht darauf */
function placeToast() {
  const el = $("toast"), sheet = $("sheet");
  if (!el || !sheet) return;
  el.style.bottom = sheet.classList.contains("show") ? `${sheet.offsetHeight + 12}px` : "";
}
export function toast(msg, type = "") {
  const el = $("toast");
  el.textContent = msg;
  placeToast();
  el.className = "show " + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ""; }, 3200);
}

/* einfache Symbole für Knöpfe (actions: { icon: "pause" }) */
const ICONS = {
  pause: '<rect x="6.5" y="5" width="3.8" height="14" rx="1"/><rect x="13.7" y="5" width="3.8" height="14" rx="1"/>',
  play: '<path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.3-6.8a.8.8 0 0 0 0-1.4L9.2 4.5A.8.8 0 0 0 8 5.2z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
};

/* Bottom-Sheet: openSheet({ title, html, actions: [{label, primary, danger, wide, icon, cls, onClick}] }) */
export function openSheet({ title = "", html = "", actions = [], onClose = null } = {}) {
  const sheet = $("sheet");
  $("sheetTitle").textContent = title;
  $("sheetBody").innerHTML = html;
  const foot = $("sheetActions");
  foot.innerHTML = "";
  for (const a of actions) {
    const b = document.createElement("button");
    b.className = "btn" + (a.primary ? " primary" : "") + (a.danger ? " danger" : "") + (a.wide ? " wide" : "") + (a.cls ? " " + a.cls : "");
    if (a.icon) b.innerHTML = `<svg class="bi" viewBox="0 0 24 24" aria-hidden="true">${ICONS[a.icon] || ""}</svg><span></span>`, b.lastChild.textContent = a.label;
    else b.textContent = a.label;
    if (a.disabled) b.disabled = true;
    b.addEventListener("click", () => a.onClick && a.onClick(b));
    foot.appendChild(b);
  }
  foot.style.display = actions.length ? "" : "none";
  sheet._onClose = onClose;
  sheet.classList.add("show");
  $("sheetBackdrop").classList.add("show");
  requestAnimationFrame(placeToast);
  return sheet;
}

export function closeSheet() {
  const sheet = $("sheet");
  if (!sheet.classList.contains("show")) return;
  sheet.classList.remove("show");
  $("sheetBackdrop").classList.remove("show");
  placeToast();
  const fn = sheet._onClose;
  sheet._onClose = null;
  if (fn) fn();
}

export function fmtKm(m) {
  if (m == null || !isFinite(m)) return "?";
  return m >= 10000 ? `${Math.round(m / 1000)} km` : `${(m / 1000).toFixed(1).replace(".", ",")} km`;
}

export function fmtBytes(b) {
  if (!(b > 0)) return "?";
  if (b >= 1e9) return `${(b / 1e9).toFixed(1).replace(".", ",")} GB`;
  if (b < 1e6) return `${Math.max(1, Math.round(b / 1e3))} kB`;
  return `${Math.round(b / 1e6)} MB`;
}

export function fmtDuration(s) {
  if (!(s > 0)) return "?";
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h ? `${h} h ${String(m).padStart(2, "0")} min` : `${m} min`;
}

export function comingSoon(what) {
  toast(`${what} kommt in einer der nächsten Versionen.`);
}

/* Bottom-Sheet mit dem Finger nach unten wischen → schließen.
 * Greift am Griff und am Titel, im Inhalt nur wenn der ganz oben steht. */
(function initSheetDrag() {
  const sheet = document.getElementById("sheet");
  if (!sheet) return;
  let d = null;
  sheet.addEventListener("pointerdown", e => {
    if (e.button > 0 || !sheet.classList.contains("show")) return;
    const onHead = e.target.closest(".sheet-grab, #sheetTitle");
    if (!onHead && (sheet.scrollTop > 0 || e.target.closest("button, input, select, textarea, canvas"))) return;
    d = { id: e.pointerId, y: e.clientY, moved: false, head: !!onHead };
  });
  sheet.addEventListener("pointermove", e => {
    if (!d || e.pointerId !== d.id) return;
    const dy = e.clientY - d.y;
    if (!d.moved) {
      if (dy < 10) { if (dy < -6) d = null; return; }
      d.moved = true;
      try { sheet.setPointerCapture(e.pointerId); } catch {}
      sheet.style.transition = "none";
    }
    sheet.style.transform = `translateY(${Math.max(0, dy)}px)`;
  });
  const end = e => {
    if (!d || e.pointerId !== d.id) return;
    const dy = e.clientY - d.y, moved = d.moved;
    d = null;
    if (!moved) return;
    sheet.style.transition = "";
    sheet.style.transform = "";
    if (dy > Math.min(120, sheet.offsetHeight * 0.3)) closeSheet();
  };
  sheet.addEventListener("pointerup", end);
  sheet.addEventListener("pointercancel", end);
})();

/* Element auf einen Winkel drehen, ohne beim Sprung 359° → 1° (bzw. −179° → 179°)
 * per CSS-Übergang einmal ganz herumzulaufen: der Winkel wird fortgezählt. */
export function spinTo(el, deg) {
  if (!el) return;
  const prev = el._aeDeg;
  let next = deg;
  if (prev != null) {
    let d = ((deg - prev) % 360 + 540) % 360 - 180;   // kürzester Weg, −180 … 180
    next = prev + d;
  }
  el._aeDeg = next;
  el.style.transform = `rotate(${next}deg)`;
}
