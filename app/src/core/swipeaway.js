/* Hinweise oben auf der Karte seitlich wegwischen.
 *
 * Gilt für jedes Element in den angegebenen Behältern, das ein ✕ hat
 * (.x oder .banner-x). Wischen nach links oder rechts löst genau dasselbe
 * aus wie das Antippen des ✕; fragt die Aktion vorher nach (z. B. bei einer
 * gespeicherten Route) und wird abgebrochen, ist der Hinweis wieder da.
 */

const START = 8;          // px, ab hier gilt es als Wischen statt Antippen
const FLICK = 0.5;        // px/ms, schneller Wisch reicht auch kurz
const DIST = 0.35;        // Anteil der Breite, ab dem weggewischt wird

export function initSwipeAway(containers) {
  for (const box of containers) if (box) attach(box);
}

function closeButton(el) {
  return el.querySelector(".x, .banner-x");
}

function attach(box) {
  let el = null, id = null, x0 = 0, y0 = 0, t0 = 0, dx = 0, swiping = false, blockClick = false;

  const reset = (animate) => {
    if (!el) return;
    el.style.transition = animate ? "transform .18s ease, opacity .18s ease" : "none";
    el.style.transform = "";
    el.style.opacity = "";
  };

  box.addEventListener("pointerdown", e => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const target = e.target.closest(box.id === "mapBanner" ? "#mapBanner" : `#${box.id} > *`);
    if (!target || target.hidden || !closeButton(target)) return;
    el = target; id = e.pointerId;
    x0 = e.clientX; y0 = e.clientY; t0 = e.timeStamp; dx = 0; swiping = false;
  });

  box.addEventListener("pointermove", e => {
    if (!el || e.pointerId !== id) return;
    dx = e.clientX - x0;
    const dy = e.clientY - y0;
    if (!swiping) {
      if (Math.abs(dy) > START && Math.abs(dy) > Math.abs(dx)) { el = null; return; }
      if (Math.abs(dx) < START) return;
      swiping = true;
      try { el.setPointerCapture(id); } catch { /* egal */ }
    }
    const w = el.offsetWidth || 1;
    el.style.transition = "none";
    el.style.transform = `translateX(${dx}px)`;
    el.style.opacity = String(Math.max(0.2, 1 - Math.abs(dx) / w));
  });

  const end = e => {
    if (!el || e.pointerId !== id) return;
    const cur = el;
    if (!swiping) { el = null; return; }
    blockClick = true;             // das folgende click gehört zum Wischen
    setTimeout(() => { blockClick = false; }, 0);
    const w = cur.offsetWidth || 1;
    const speed = Math.abs(dx) / Math.max(1, e.timeStamp - t0);
    const away = e.type === "pointerup" && (Math.abs(dx) > w * DIST || (speed > FLICK && Math.abs(dx) > 30));
    if (!away) { reset(true); el = null; return; }
    const dir = dx < 0 ? -1 : 1;
    cur.style.transition = "transform .16s ease-out, opacity .16s ease-out";
    cur.style.transform = `translateX(${dir * (w + 40)}px)`;
    cur.style.opacity = "0";
    setTimeout(() => {
      const x = closeButton(cur);
      if (x) x.click();
      el = cur; reset(false); el = null;   // bleibt er sichtbar (Rückfrage), steht er wieder da
    }, 160);
  };
  box.addEventListener("pointerup", end);
  box.addEventListener("pointercancel", end);

  // Klick nach einem Wisch nicht als Antippen werten
  box.addEventListener("click", e => {
    if (blockClick) { e.stopPropagation(); e.preventDefault(); blockClick = false; }
  }, true);
}
