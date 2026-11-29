/* Anfahrt zum Start mit Google Maps oder einer anderen Navi-App */
import { $, openSheet, closeSheet, escapeHtml } from "./ui.js";

/* auch für den Planer: Startpunkt [lon, lat] als Ziel in einer Navi-App */
export function openDirections(lon, lat, title, what = "der Tour") {
  const dest = `${lat.toFixed(6)},${lon.toFixed(6)}`;
  const name = encodeURIComponent(`Start: ${title || ""}`.slice(0, 80));
  const link = (href, icon, label, sub) => `<a class="menu-item" href="${escapeHtml(href)}" target="_blank" rel="noopener"><span>${icon}</span><span class="grow">${label}<small>${sub}</small></span></a>`;
  openSheet({
    title: "Anfahrt zum Start",
    html: `<p class="muted">Öffnet eine andere App mit dem Startpunkt ${what} als Ziel.</p><div class="menu-list">
      ${link(`https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=driving`, "🚗", "Google Maps", "mit dem Auto")}
      ${link(`https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=transit`, "🚌", "Google Maps", "mit Öffis")}
      ${link(`geo:${dest}?q=${dest}(${name})`, "🧭", "Andere Navi-App", "z. B. OsmAnd, Waze, Organic Maps")}
    </div>`,
  });
  $("sheetBody").querySelectorAll("a").forEach(a => a.addEventListener("click", () => setTimeout(closeSheet, 300)));
}
