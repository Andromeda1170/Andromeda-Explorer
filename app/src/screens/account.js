/* Mehr → Konto: Konto beim Tourhoster (nur zum Hochladen eigener Touren).
 * Anlegen, anmelden, mit einem anderen Gerät verbinden, eigene Touren,
 * Geräte, Schlüssel. Daten und Server-Aufrufe: core/account.js. */
import { uiLocale } from "../core/i18n-start.js";
import { $, toast, escapeHtml, openSheet, closeSheet } from "../core/ui.js";
import { listHosts, selectedHost, hostOf } from "../core/tourhosts.js";
import * as A from "../core/account.js";
import { Share } from "@capacitor/share";
import { Capacitor } from "@capacitor/core";
import { tx } from "../core/tx.js";

let host = null;
let me = null;
let linkTimer = null;
let busy = false;

const body = () => $("accountBody");
const fmtDate = (ts, time) => {
  if (!ts) return "?";
  const d = new Date(ts * 1000);
  return time ? d.toLocaleString(uiLocale(), { dateStyle: "short", timeStyle: "short" }) : d.toLocaleDateString(uiLocale());
};

export function initAccount() {
  body().addEventListener("click", onClick);
  body().addEventListener("submit", onSubmit);
  body().addEventListener("change", ev => {
    if (ev.target.id === "accHost") { host = listHosts().find(h => h.id === ev.target.value) || host; load(); }
  });
}

/* beim Öffnen der Unterseite */
export function onAccountShown(hostId) {
  const hosts = listHosts();
  host = hosts.find(h => h.id === hostId) || selectedHost();
  load();
}

function hostPicker() {
  const hosts = listHosts();
  if (hosts.length < 2) return "";
  return `<label class="field"><span>Tourhoster</span><select id="accHost">${hosts.map(h =>
    `<option value="${escapeHtml(h.id)}"${h.id === host.id ? " selected" : ""}>${escapeHtml(h.name)} (${escapeHtml(hostOf(h.url))})</option>`).join("")}</select></label>`;
}

async function load() {
  clearInterval(linkTimer);
  body().innerHTML = `${hostPicker()}<p class="muted acc-pad">Lade …</p>`;
  me = await A.fetchMe(host);
  render();
}

function render() {
  clearInterval(linkTimer);
  const stored = A.storedAccount(host);
  if (me && me.logged_in) return renderIn();
  if (stored && me && me.offline) {
    body().innerHTML = `${hostPicker()}
      <div class="acc-card"><div class="acc-name">${escapeHtml(stored.name)}</div>
      <p class="muted">Keine Verbindung zum Tourhoster.</p>
      <button class="btn" data-act="reload" type="button">Erneut versuchen</button></div>`;
    return;
  }
  renderOut(me && me.blocked);
}

/* ---------------- nicht angemeldet ---------------- */
function renderOut(blocked) {
  body().innerHTML = `${hostPicker()}
    <p class="muted acc-pad">Ein Konto braucht es nur zum Hochladen eigener Touren. Es besteht aus einem vergebenen Namen und einem geheimen Schlüssel, ohne E-Mail-Adresse und ohne Passwort.</p>
    ${blocked ? '<p class="warn acc-pad">Dieses Konto ist gesperrt.</p>' : ""}
    <h2 class="set-h">Anmelden</h2>
    <form class="acc-card" id="accLogin" autocomplete="on">
      <label class="field"><span>Name</span><input id="accName" name="username" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="z. B. QuietMarmot-42" class="mono"></label>
      <label class="field"><span>Schlüssel</span><input id="accKey" name="password" type="password" autocomplete="current-password" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX" class="mono"></label>
      <p class="warn" id="accLoginErr" hidden></p>
      <button class="btn primary" type="submit">Anmelden</button>
    </form>
    <h2 class="set-h">Mit einem anderen Gerät verbinden</h2>
    <form class="acc-card" id="accLink">
      <p class="muted">Auf einem Gerät, das schon angemeldet ist (z. B. auf der Website unter „Konto“), „Gerät verbinden“ wählen und den Code hier eingeben.</p>
      <label class="field"><span>Code</span><input id="accCode" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX" class="mono"></label>
      <p class="warn" id="accLinkErr" hidden></p>
      <button class="btn primary" type="submit">Verbinden</button>
    </form>
    <h2 class="set-h">Neues Konto</h2>
    <div class="acc-card">
      <p class="muted">Name und Schlüssel werden automatisch vergeben und in der App gespeichert. Ohne Schlüssel und ohne angemeldetes Gerät ist das Konto nicht mehr zugänglich.</p>
      <p class="warn" id="accRegErr" hidden></p>
      <button class="btn primary" data-act="register" type="button" id="accRegBtn">Konto erstellen</button>
    </div>`;
}

function showErr(id, msg) {
  const el = $(id);
  if (!el) return toast(msg, "error");
  el.textContent = msg || "";
  el.hidden = !msg;
}

/* ---------------- Schlüssel anzeigen ---------------- */
function renderKey({ title, fresh }) {
  const acc = A.storedAccount(host);
  if (!acc) return load();
  body().innerHTML = `
    <h2 class="set-h">${escapeHtml(title)}</h2>
    <div class="acc-card">
      <div class="acc-kv"><span>Name</span>
        <div class="acc-nameline"><b class="mono" id="accKName">${escapeHtml(acc.name)}</b>
        ${fresh ? '<button class="btn small" data-act="rename" type="button" id="accRename">↻ Anderer Name</button>' : ""}</div></div>
      <div class="acc-kv"><span>Schlüssel</span><b class="mono acc-key">${escapeHtml(acc.key || "?")}</b></div>
      <p class="muted">Name und Schlüssel sind in der App gespeichert und hier jederzeit abrufbar. Für ein neues Handy oder die Website zusätzlich sicher aufbewahren, etwa im Passwort-Manager.</p>
      <div class="acc-btns">
        <button class="btn" data-act="copy" type="button">Kopieren</button>
        <button class="btn" data-act="share" type="button">Teilen</button>
      </div>
    </div>
    <div class="acc-pad"><button class="btn primary" data-act="done" type="button">Weiter</button></div>`;
}

/* ---------------- angemeldet ---------------- */
function renderIn() {
  const acc = A.storedAccount(host);
  let state;
  if (me.direct_publish) state = "Hochgeladene Touren und Änderungen erscheinen sofort.";
  else if (me.status === "established") state = `Dieses Gerät ist bis ${fmtDate(me.trusted_from)} in der Probezeit, weil es nur mit dem Schlüssel angemeldet wurde. Bis dahin werden Uploads vor der Veröffentlichung geprüft.`;
  else state = "Hochgeladene Touren werden vor der Veröffentlichung geprüft.";

  const tours = me.tours.length ? me.tours.map(t => {
    const st = t.pending && t.published ? '<i class="acc-chip wait">Änderung wird geprüft</i>'
      : t.pending ? '<i class="acc-chip wait">wird geprüft</i>'
      : t.published ? '<i class="acc-chip ok">veröffentlicht</i>'
      : t.rejected ? '<i class="acc-chip bad">abgelehnt</i>' : "";
    return `<div class="acc-row"><div class="acc-rowtext"><b>${escapeHtml(t.title || "Ohne Titel")}</b><small>${st} zuletzt geändert ${fmtDate(t.updated)}</small></div>
      <button class="btn small danger" data-act="deltour" data-id="${escapeHtml(t.id)}" type="button">Löschen</button></div>`;
  }).join("") : '<p class="muted">Noch keine Touren hochgeladen.</p>';

  const devices = me.devices.map(d => `<div class="acc-row"><div class="acc-rowtext"><b>${escapeHtml(d.label)}${d.current ? ' <i class="acc-chip">dieses Gerät</i>' : ""}</b>
      <small>seit ${fmtDate(d.created)} · zuletzt ${fmtDate(d.last_seen, true)}${d.trusted ? "" : ` · Probezeit bis ${fmtDate(d.trusted_from)}`}</small></div>
      <button class="btn small" data-act="revoke" data-id="${escapeHtml(d.id)}" data-current="${d.current ? 1 : 0}" type="button">Abmelden</button></div>`).join("");

  body().innerHTML = `${hostPicker()}
    <div class="acc-card">
      <div class="acc-name mono">${escapeHtml(me.name)}</div>
      <p>${state}</p>
      <div class="acc-btns">
        ${acc && acc.key ? '<button class="btn" data-act="showkey" type="button">Schlüssel anzeigen</button>' : ""}
        <button class="btn" data-act="logout" type="button">Abmelden</button>
      </div>
      ${acc && acc.key ? "" : '<p class="muted small-note">Der Schlüssel ist auf diesem Gerät nicht gespeichert, weil es über ein anderes Gerät verbunden wurde.</p>'}
    </div>

    <h2 class="set-h">Eigene Touren</h2>
    <div class="acc-card acc-list">${tours}</div>

    <h2 class="set-h">Geräte</h2>
    <div class="acc-card acc-list">${devices}
      <div class="acc-btns"><button class="btn" data-act="link" type="button">Gerät verbinden</button></div>
      <div id="accLinkBox" hidden>
        <p class="muted">Diesen Code auf dem neuen Gerät unter „Konto → Mit einem anderen Gerät verbinden“ eingeben:</p>
        <b class="mono acc-code" id="accLinkCode"></b>
        <p class="muted" id="accLinkCount"></p>
      </div>
    </div>

    <h2 class="set-h">Schlüssel</h2>
    <div class="acc-card">
      <p class="muted">${me.trusted ? "Ein neuer Schlüssel ersetzt den alten. Alle anderen Geräte werden dabei abgemeldet."
        : `Ab ${fmtDate(me.trusted_from)} kann auf diesem Gerät ein neuer Schlüssel erzeugt werden (nach der Probezeit).`}</p>
      <button class="btn" data-act="rotate" type="button"${me.trusted ? "" : " disabled"}>Neuen Schlüssel erzeugen</button>
    </div>

    <h2 class="set-h">Bestätigungscode</h2>
    <div class="acc-card">
      <p class="muted">Damit lässt sich gegenüber dem Betreiber nachweisen, dass dieses Gerät zum Konto gehört, etwa wenn der Schlüssel in falsche Hände geraten ist. Der Code gilt 24 Stunden.</p>
      <b class="mono acc-code" id="accConfirmOut" hidden></b>
      <button class="btn" data-act="confirm" type="button">Code erzeugen</button>
    </div>

    <h2 class="set-h">Konto löschen</h2>
    <div class="acc-card">
      <p class="muted">Löscht das Konto und alle damit hochgeladenen Touren.</p>
      <button class="btn danger" data-act="delete" type="button">Konto löschen</button>
    </div>`;
}

/* ---------------- Ereignisse ---------------- */
async function onSubmit(ev) {
  ev.preventDefault();
  if (busy) return;
  const f = ev.target;
  busy = true;
  try {
    if (f.id === "accLogin") {
      showErr("accLoginErr", "");
      const r = await A.login(host, $("accName").value.trim(), $("accKey").value.trim());
      if (!r.ok) return showErr("accLoginErr", r.status === 401 ? "Name oder Schlüssel stimmt nicht." : r.error);
      await load();
    } else if (f.id === "accLink") {
      showErr("accLinkErr", "");
      const r = await A.redeemLink(host, $("accCode").value.trim());
      if (!r.ok) return showErr("accLinkErr", r.error);
      await load();
    }
  } finally { busy = false; }
}

async function onClick(ev) {
  const b = ev.target.closest("[data-act]");
  if (!b || busy) return;
  const act = b.dataset.act;
  busy = true;
  try { await action(act, b); } finally { busy = false; }
}

async function action(act, b) {
  const acc = A.storedAccount(host);
  if (act === "reload") return load();
  if (act === "register") {
    showErr("accRegErr", "");
    b.disabled = true;
    b.textContent = "Konto wird angelegt …";
    const r = await A.register(host);
    b.disabled = false;
    b.textContent = "Konto erstellen";
    if (!r.ok) return showErr("accRegErr", r.error || "Anlegen fehlgeschlagen.");
    me = null;
    return renderKey({ title: "Konto erstellt", fresh: true });
  }
  if (act === "rename") {
    const r = await A.rename(host);
    if (!r.ok) { toast(r.error, "error"); if (r.status === 403 || r.status === 429) b.remove(); return; }
    $("accKName").textContent = r.data.name;
    return;
  }
  if (act === "copy") {
    const text = `Andromeda-Explorer (${hostOf(host.url)})\nName: ${acc.name}\nSchlüssel: ${acc.key}`;
    try { await navigator.clipboard.writeText(tx(text)); toast("Kopiert."); } catch { toast("Kopieren nicht möglich.", "error"); }
    return;
  }
  if (act === "share") {
    const text = `Andromeda-Explorer: Konto\n${host.url}/konto.html\nName: ${acc.name}\nSchlüssel: ${acc.key}`;
    try {
      if (Capacitor.isNativePlatform()) await Share.share({ title: tx("Andromeda-Explorer: Konto"), text: tx(text), dialogTitle: tx("Schlüssel sichern") });
      else await navigator.clipboard.writeText(tx(text));
    } catch {}
    return;
  }
  if (act === "done") return load();
  if (act === "showkey") return renderKey({ title: "Schlüssel", fresh: false });
  if (act === "logout") {
    return confirmSheet("Abmelden?", acc && acc.key
      ? "Name und Schlüssel werden aus der App entfernt. Zum erneuten Anmelden werden sie wieder gebraucht."
      : "Die App wird von diesem Konto abgemeldet.", "Abmelden", async () => { await A.logout(host); me = null; load(); });
  }
  if (act === "deltour") {
    const t = me.tours.find(x => x.id === b.dataset.id);
    return confirmSheet("Tour löschen?", `„${t ? t.title || "Ohne Titel" : ""}“ wird gelöscht.`, "Löschen", async () => {
      const r = await A.deleteTour(host, b.dataset.id);
      if (!r.ok) return toast(r.error, "error");
      load();
    }, true);
  }
  if (act === "revoke") {
    if (b.dataset.current === "1") return action("logout", b);
    const r = await A.revokeDevice(host, +b.dataset.id);
    if (!r.ok) return toast(r.error, "error");
    return load();
  }
  if (act === "link") {
    const r = await A.createLink(host);
    if (!r.ok) return toast(r.error, "error");
    $("accLinkCode").textContent = r.data.code;
    $("accLinkCode").style.opacity = 1;
    $("accLinkBox").hidden = false;
    const end = Date.now() + r.data.expires_in * 1000;
    clearInterval(linkTimer);
    const tick = () => {
      const el = $("accLinkCount");
      if (!el) return clearInterval(linkTimer);
      const s = Math.max(0, Math.round((end - Date.now()) / 1000));
      el.textContent = s ? `Gültig noch ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} Minuten.` : "Abgelaufen.";
      if (!s) { clearInterval(linkTimer); $("accLinkCode").style.opacity = .35; }
    };
    tick();
    linkTimer = setInterval(tick, 1000);
    return;
  }
  if (act === "rotate") {
    return confirmSheet("Neuen Schlüssel erzeugen?", "Der alte Schlüssel gilt danach nicht mehr, alle anderen Geräte werden abgemeldet.", "Erzeugen", async () => {
      const r = await A.rotateKey(host);
      if (!r.ok) return toast(r.error, "error");
      renderKey({ title: "Neuer Schlüssel", fresh: false });
    });
  }
  if (act === "confirm") {
    const r = await A.createConfirm(host);
    if (!r.ok) return toast(r.error, "error");
    const out = $("accConfirmOut");
    out.textContent = r.data.code;
    out.hidden = false;
    return;
  }
  if (act === "delete") return deleteSheet();
}

function confirmSheet(title, text, label, fn, danger = false) {
  openSheet({
    title,
    html: `<p>${escapeHtml(text)}</p>`,
    actions: [
      { label: "Abbrechen", onClick: closeSheet },
      { label, primary: !danger, danger, onClick: async () => { closeSheet(); await fn(); } },
    ],
  });
}

function deleteSheet() {
  openSheet({
    title: "Konto löschen",
    html: `<p>Das Konto und alle damit hochgeladenen Touren werden gelöscht.</p>
      <label class="field"><span>Zur Bestätigung den Namen eingeben</span><input id="accDelName" class="mono" autocapitalize="off" spellcheck="false"></label>
      <p class="warn" id="accDelErr" hidden></p>`,
    actions: [
      { label: "Abbrechen", onClick: closeSheet },
      { label: "Löschen", danger: true, onClick: async () => {
        const typed = $("accDelName").value.trim();
        if (typed.toLowerCase() !== String(me.name).toLowerCase()) return showErr("accDelErr", "Der Name stimmt nicht.");
        const r = await A.deleteAccount(host, me.name);
        if (!r.ok) return showErr("accDelErr", r.error);
        closeSheet();
        me = null;
        toast("Konto gelöscht.");
        load();
      } },
    ],
  });
}
