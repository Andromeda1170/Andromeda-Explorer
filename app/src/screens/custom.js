/* ============================================================
 * Einstellungen → Eigene BRouter-Profile, Eigene Kartensegmente
 * ============================================================ */
import { uiLocale } from "../core/i18n-start.js";
import { Capacitor } from "@capacitor/core";
import { Tiles } from "andromeda-native";
import { $, toast, openSheet, closeSheet, escapeHtml } from "../core/ui.js";
import { listProfiles, getProfile, saveProfile, deleteProfile, checkBrf } from "../core/profiles.js";
import { customSegments, markCustomSegment, unmarkCustomSegment, isCustomKind, SEG_KINDS } from "../core/segments.js";
import { isInstalled, ensureLookups, pathFor, packagesChanged } from "../core/packages.js";

const fmtMB = b => (b >= 1e6 ? `${(b / 1e6).toFixed(b >= 1e8 ? 0 : 1).replace(".", ",")} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`);

/* ---------- Profile ---------- */
export function openProfiles() {
  const list = listProfiles();
  openSheet({
    title: "Eigene BRouter-Profile",
    html: `<p class="muted">Eigene Profile (.brf) erscheinen im Planer neben Wandern, Trekkingrad usw. Routen damit lassen sich speichern und als GPX weitergeben. Ein Link zur Website geht nicht, weil sie das Profil nicht kennt.</p>
      ${list.length ? `<div class="menu-list">${list.map(p => `<button type="button" class="menu-item" data-prof="${escapeHtml(p.id)}">
        <span class="grow">${escapeHtml(p.emoji || "🧩")} ${escapeHtml(p.name)}<small>${p.kind === "bike" ? "Rad" : "Zu Fuß"}${p.note ? ` · ${escapeHtml(p.note.slice(0, 80))}` : ""}</small></span></button>`).join("")}</div>`
        : `<p class="muted">Noch keine eigenen Profile.</p>`}`,
    actions: [
      { label: "Schließen", onClick: closeSheet },
      { label: "Neues Profil", primary: true, onClick: () => editProfile(null) },
    ],
  });
  $("sheetBody").querySelectorAll("[data-prof]").forEach(b => b.addEventListener("click", () => editProfile(b.dataset.prof)));
}

function editProfile(id) {
  const p = id ? getProfile(id) : null;
  let file = null;          // { name, text }
  openSheet({
    title: p ? "Profil bearbeiten" : "Neues Profil",
    html: `<label class="field"><span>Name</span><input type="text" id="prName" maxlength="40" value="${escapeHtml(p ? p.name : "")}" placeholder="z. B. Gravel, Kinderwagen, Hund"></label>
      <div class="pr-row">
        <label class="field pr-emoji"><span>Symbol</span><input type="text" id="prEmoji" maxlength="4" value="${escapeHtml(p ? p.emoji : "🧩")}"></label>
        <label class="field grow"><span>Art</span><select id="prKind">
          <option value="foot"${!p || p.kind !== "bike" ? " selected" : ""}>Zu Fuß (Gehzeit)</option>
          <option value="bike"${p && p.kind === "bike" ? " selected" : ""}>Rad (Fahrzeit)</option></select></label>
      </div>
      <label class="field"><span>Notiz (optional)</span><textarea id="prNote" rows="2" maxlength="500">${escapeHtml(p ? p.note : "")}</textarea></label>
      <div class="field"><span>Profildatei (.brf)</span>
        <button type="button" class="btn block" id="prPick">${p ? "Andere Datei wählen …" : "Datei wählen …"}</button>
        <small class="muted" id="prFile">${p ? `Aktuell: ${escapeHtml(p.fileName || "Profil")} (${fmtMB(p.text.length)})` : "Noch keine Datei gewählt."}</small>
        <input type="file" id="prInput" accept=".brf,text/plain,application/octet-stream" hidden></div>`,
    actions: [
      p ? { label: "Löschen", danger: true, onClick: () => confirmDeleteProfile(p) } : { label: "Abbrechen", onClick: openProfiles },
      { label: "Speichern", primary: true, onClick: () => {
        const name = $("prName").value.trim();
        if (!name) { toast("Bitte einen Namen eingeben.", "error"); return; }
        const text = file ? file.text : p && p.text;
        if (!text) { toast("Bitte eine Profildatei (.brf) wählen.", "error"); return; }
        try {
          saveProfile({ id: p && p.id, name, emoji: $("prEmoji").value.trim() || "🧩", kind: $("prKind").value,
            note: $("prNote").value.trim(), text, fileName: file ? file.name : p.fileName });
        } catch (e) { toast(e.message || String(e), "error"); return; }
        toast(p ? "Profil gespeichert" : "Profil angelegt, steht im Planer zur Auswahl");
        openProfiles();
      } },
    ],
  });
  $("prPick").addEventListener("click", () => $("prInput").click());
  $("prInput").addEventListener("change", async e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    let text = "";
    try { text = await f.text(); } catch { toast("Datei nicht lesbar.", "error"); return; }
    const err = checkBrf(text);
    if (err) { toast(err, "error"); $("prFile").textContent = err; return; }
    file = { name: f.name, text };
    $("prFile").textContent = `Gewählt: ${f.name} (${fmtMB(text.length)})`;
    if (!$("prName").value.trim()) $("prName").value = f.name.replace(/\.brf$/i, "");
  });
}

function confirmDeleteProfile(p) {
  openSheet({
    title: "Profil löschen?",
    html: `<p class="muted">„${escapeHtml(p.name)}“ verschwindet aus dem Planer. Gespeicherte Routen bleiben, werden beim Öffnen aber mit „Wandern“ berechnet.</p>`,
    actions: [
      { label: "Abbrechen", onClick: () => editProfile(p.id) },
      { label: "Löschen", danger: true, onClick: () => { deleteProfile(p.id); toast("Profil gelöscht"); openProfiles(); } },
    ],
  });
}

/* ---------- Eigene Kartensegmente ---------- */
const kindList = v => Object.keys(v.kinds || {}).map(k => (SEG_KINDS[k] || { label: k }).label).join(", ");

export function openSegments() {
  const list = customSegments();
  openSheet({
    title: "Eigene Kartensegmente",
    html: `<p class="muted">Selbst gebaute Kartensegmente im Format von andromeda-explorer.com, z. B. für Gebiete, die es dort noch nicht gibt. Jede Datei gehört zu einem 5°-Feld und trägt dessen Namen:</p>
      <ul class="seg-files">${Object.values(SEG_KINDS).map(k => `<li><b>E15_N45${k.suffix}</b>: ${k.label}</li>`).join("")}</ul>
      <p class="muted">Teile lassen sich einzeln hinzufügen, für das Routing genügt die .rd5-Datei. Die Datei lookups.dat ist nur nötig, wenn die Segmente eine neuere Fassung verlangen als die in der App enthaltene.</p>
      ${list.length ? `<div class="menu-list">${list.map(s => `<button type="button" class="menu-item" data-seg="${escapeHtml(s.name)}">
        <span class="grow">${escapeHtml(s.name)}<small>${escapeHtml(kindList(s))} · ${fmtMB(s.size || 0)} · hinzugefügt am ${new Date(s.added).toLocaleDateString(uiLocale())}</small></span></button>`).join("")}</div>`
        : `<p class="muted">Noch keine eigenen Kartensegmente.</p>`}`,
    actions: [
      { label: "Schließen", onClick: closeSheet },
      { label: "Datei hinzufügen …", primary: true, onClick: importSegment },
    ],
  });
  $("sheetBody").querySelectorAll("[data-seg]").forEach(b => b.addEventListener("click", () => segmentSheet(b.dataset.seg)));
}

async function importSegment() {
  if (!Capacitor.isNativePlatform()) { toast("Geht nur in der App am Handy."); return; }
  closeSheet();
  toast("Datei wählen …");
  let off = null;
  try {
    off = await Tiles.addListener("importProgress", e => toast(`Kopieren … ${fmtMB(e.received || 0)}`));
    const r = await Tiles.pickSegment();
    if (off) off.remove();
    if (!r.name || !r.kind) {
      await Tiles.discardSegment();
      toast(`„${r.fileName || "Datei"}“: Der Name muss wie ein Feld lauten, z. B. E15_N45.rd5 oder E15_N45.map.pmtiles, oder lookups.dat sein.`, "error");
      return;
    }
    if (r.size < 1000) { await Tiles.discardSegment(); toast("Die Datei ist zu klein.", "error"); return; }
    if (r.kind === "lookups") {                 // BRouter-Tabelle, gilt für alle Felder
      await Tiles.finishSegment({ name: "lookups", kind: "lookups" });
      try { localStorage.removeItem("ae.lookups"); } catch {}
      toast("lookups.dat übernommen");
      openSegments();
      return;
    }
    const label = (SEG_KINDS[r.kind] || { label: r.kind }).label;
    const finish = async () => {
      closeSheet();
      try {
        const f = await Tiles.finishSegment({ name: r.name, kind: r.kind });
        markCustomSegment(r.name, f.size || r.size, r.kind);
        if (r.kind === "routing") { try { await ensureLookups(); } catch { /* offline: die App bringt lookups.dat selbst mit */ } }
        packagesChanged();
        toast(`${label} für ${r.name} hinzugefügt`);
        openSegments();
      } catch (e) { toast("Übernehmen fehlgeschlagen: " + (e.message || e), "error"); }
    };
    if (r.exists && !isCustomKind(r.name, r.kind)) {
      openSheet({
        title: `${label} ${r.name} ersetzen?`,
        html: `<p class="muted">Für dieses Feld ist diese Datei schon von andromeda-explorer.com installiert. Die eigene Datei ersetzt sie bis zur nächsten Aktualisierung des Pakets.</p>`,
        actions: [
          { label: "Abbrechen", onClick: async () => { closeSheet(); await Tiles.discardSegment(); } },
          { label: "Ersetzen", primary: true, onClick: finish },
        ],
      });
      return;
    }
    await finish();
  } catch (e) {
    if (off) off.remove();
    if (e && e.code === "CANCELLED") return;
    toast("Import fehlgeschlagen: " + (e.message || e), "error");
  }
}

function segmentSheet(name) {
  const seg = customSegments().find(x => x.name === name);
  if (!seg) { openSegments(); return; }
  openSheet({
    title: `Kartensegment ${name}`,
    html: `<div class="menu-list">${Object.entries(seg.kinds).map(([k, size]) => `<button type="button" class="menu-item" data-rm="${escapeHtml(k)}">
      <span class="grow">${escapeHtml((SEG_KINDS[k] || { label: k }).label)}<small>${escapeHtml(name)}${(SEG_KINDS[k] || { suffix: "" }).suffix} · ${fmtMB(size || 0)}</small></span><span class="danger">Entfernen</span></button>`).join("")}</div>
      <p class="muted">${isInstalled(name) ? "Ohne die eigene Datei fehlt dieser Teil bis zur nächsten Aktualisierung des Pakets unter Offline-Karten." : ""}</p>`,
    actions: [{ label: "Zurück", onClick: openSegments }],
  });
  $("sheetBody").querySelectorAll("[data-rm]").forEach(b => b.addEventListener("click", async () => {
    const k = b.dataset.rm;
    try { await Tiles.remove({ path: pathFor(name, k) }); } catch {}
    unmarkCustomSegment(name, k);
    packagesChanged();
    toast(`${(SEG_KINDS[k] || { label: k }).label} für ${name} entfernt`);
    segmentSheet(name);
  }));
}
