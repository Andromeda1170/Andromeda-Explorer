/* ============================================================
 * Öffnungszeiten aus OpenStreetMap (opening_hours) lesbar machen.
 *
 * Verstanden wird der übliche Teil der Schreibweise:
 *   Zeitraum   „Jun 1-Sep 30“, „May-Oct“, „Dec 24“, „Dec 24-26“
 *   Tage       „Mo-Fr“, „Sa,Su“, „PH“ (Feiertage), „SH“ (Schulferien)
 *   Zeiten     „08:00-12:00,14:00-18:00“, „10:00+“, „sunrise-sunset“
 *   Zusätze    „off“/„closed“, „24/7“, Kommentare in Anführungszeichen
 * Regeln getrennt durch „;“, „||“ oder „, “ vor einem neuen Tag/Monat.
 * Was nicht passt, erscheint als Text mit übersetzten Tagen und Monaten.
 * Keine Aussage „jetzt geöffnet“: dafür sind die Daten zu unsicher.
 *
 * formatHours(oh, en) → [{ head, rows: [[links, rechts]] }]
 * ============================================================ */
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MON_DE = ["Jänner", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const MON_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WD = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const WD_DE = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const WD_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const M_RE = MON.join("|");

const T = {
  de: { to: "bis", and: "und", daily: "täglich", open: "geöffnet", closed: "geschlossen", allday: "rund um die Uhr",
    from: "ab", always: "Ganzjährig", PH: "Feiertage", SH: "Schulferien", sunrise: "Sonnenaufgang", sunset: "Sonnenuntergang", dusk: "Abenddämmerung", dawn: "Morgendämmerung" },
  en: { to: "to", and: "and", daily: "daily", open: "open", closed: "closed", allday: "around the clock",
    from: "from", always: "All year", PH: "public holidays", SH: "school holidays", sunrise: "sunrise", sunset: "sunset", dusk: "dusk", dawn: "dawn" },
};

function list(parts, t) {
  if (parts.length < 2) return parts.join("");
  return parts.slice(0, -1).join(", ") + ` ${t.and} ` + parts[parts.length - 1];
}

/* Monatsangabe „Jun 1“ / „Jun“ */
function monthDay(m, d, en) {
  const name = (en ? MON_EN : MON_DE)[MON.indexOf(m)];
  if (!d) return name;
  return en ? `${+d} ${name}` : `${+d}. ${name}`;
}

/* Zeitraum am Anfang der Regel; gibt [Text, Rest] oder null */
function takeSeason(s, t, en) {
  const one = new RegExp(`^(?:\\d{4}\\s+)?(${M_RE})(?:\\s+(\\d{1,2}))?(?:\\s*-\\s*(?:(?:\\d{4}\\s+)?(${M_RE})\\s*)?(\\d{1,2})?)?(?![a-z])`);
  const parts = [];
  let rest = s;
  for (;;) {
    const m = rest.match(one);
    if (!m || !m[0].trim()) break;
    const [, m1, d1, m2, d2] = m;
    let txt;
    if (m2 || d2) {
      // „Dec 24-26“: gleicher Monat
      if (!m2 && d1) txt = en ? `${+d1} ${t.to} ${monthDay(m1, d2, en)}` : `${+d1}. ${t.to} ${monthDay(m1, d2, en)}`;
      else txt = `${monthDay(m1, d1, en)} ${t.to} ${monthDay(m2 || m1, d2, en)}`;
    } else txt = monthDay(m1, d1, en);
    parts.push(txt);
    rest = rest.slice(m[0].length);
    const c = rest.match(new RegExp(`^\\s*,\\s*(?=(?:\\d{4}\\s+)?(?:${M_RE})\\b)`));
    if (!c) break;
    rest = rest.slice(c[0].length);
  }
  if (!parts.length) return null;
  return [list(parts, t), rest.trim()];
}

/* Tage am Anfang der Regel; gibt [Text, Rest] oder null */
function takeDays(s, t, en) {
  const m = s.match(/^((?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)(?:\s*-\s*(?:Mo|Tu|We|Th|Fr|Sa|Su))?(?:\s*,\s*(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)(?:\s*-\s*(?:Mo|Tu|We|Th|Fr|Sa|Su))?)*)(?![\w[])/);
  if (!m) return null;
  const names = en ? WD_EN : WD_DE;
  const items = m[1].split(/\s*,\s*/).map(x => {
    if (x === "PH" || x === "SH") return t[x];
    const [a, b] = x.split(/\s*-\s*/);
    if (!b) return names[WD.indexOf(a)];
    if (a === "Mo" && b === "Su") return t.daily;
    // zwei aufeinanderfolgende Tage: „Fr und Sa“ statt „Fr bis Sa“
    const joint = WD.indexOf(b) === WD.indexOf(a) + 1 ? t.and : t.to;
    return `${names[WD.indexOf(a)]} ${joint} ${names[WD.indexOf(b)]}`;
  });
  return [list(items, t), s.slice(m[0].length).trim()];
}

/* Zeiten; gibt [Text, Rest] oder null */
function takeTimes(s, t) {
  const pt = "(?:\\d{1,2}:\\d{2}|sunrise|sunset|dusk|dawn)";
  const m = s.match(new RegExp(`^(${pt}(?:\\s*-\\s*${pt}|\\+)?(?:\\s*,\\s*${pt}(?:\\s*-\\s*${pt}|\\+)?)*)`));
  if (!m) return null;
  const word = x => (/^\d/.test(x) ? x.replace(/^0(\d):/, "$1:") : t[x]);
  const ranges = m[1].split(/\s*,\s*/).map(r => {
    if (r.endsWith("+")) return `${t.from} ${word(r.slice(0, -1))}`;
    const [a, b] = r.split(/\s*-\s*/);
    if (!b) return word(a);
    if (/^0?0:00$/.test(a) && b === "24:00") return t.allday;
    return `${word(a)} ${t.to} ${word(b)}`;
  });
  return [ranges.join(", "), s.slice(m[0].length).trim()];
}

/* Nicht verstandene Regel: nur Tage, Monate und Wörter übersetzen */
function rough(r, t, en) {
  return r.replace(/"([^"]*)"/g, "$1")
    .replace(new RegExp(`\\b(${M_RE}|Mo|Tu|We|Th|Fr|Sa|Su|PH|SH|off|closed|sunrise|sunset)\\b`, "g"), w => {
      if (MON.includes(w)) return (en ? MON_EN : MON_DE)[MON.indexOf(w)];
      if (WD.includes(w)) return (en ? WD_EN : WD_DE)[WD.indexOf(w)];
      if (w === "off" || w === "closed") return t.closed;
      return t[w] || w;
    });
}

function parseRule(r, t, en) {
  let s = r.trim();
  let comment = "";
  s = s.replace(/"([^"]*)"/g, (_, c) => { comment = c.trim(); return ""; }).trim();
  if (s === "24/7") return { season: "", days: t.daily, value: t.allday, comment };
  const out = { season: "", days: "", value: "", comment };
  const se = takeSeason(s, t, en);
  if (se) { out.season = se[0]; s = se[1]; }
  if (s.startsWith(":")) s = s.slice(1).trim();          // „Jun-Aug: Mo-Fr …“
  const da = takeDays(s, t, en);
  if (da) { out.days = da[0]; s = da[1]; }
  const ti = takeTimes(s, t);
  if (ti) { out.value = ti[0]; s = ti[1]; }
  const st = s.match(/^(off|closed|open|unknown)\b/);
  if (st) { if (st[1] === "off" || st[1] === "closed") out.value = t.closed; else if (!out.value) out.value = t.open; s = s.slice(st[0].length).trim(); }
  if (s || (!out.season && !out.days && !out.value)) return null;
  if (!out.value) out.value = comment ? "" : t.open;
  return out;
}

/* Regeln trennen: „;“, „||“ und „, “ vor einem neuen Tag oder Monat */
function splitRules(oh) {
  return oh.split(/\s*(?:;|\|\|)\s*|,\s+(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b)/)
    .map(x => x.trim()).filter(Boolean);
}

export function formatHours(oh, en = false) {
  const t = en ? T.en : T.de;
  const groups = [];
  let cur = null;
  for (const r of splitRules(String(oh || ""))) {
    const p = parseRule(r, t, en);
    if (!p) { groups.push({ head: "", rows: [["", rough(r, t, en)]] }); cur = null; continue; }
    const right = p.comment ? (p.value ? `${p.value}, ${p.comment}` : p.comment) : p.value;
    // Zeitraum ohne Tage: eine Zeile; mit Tagen: Zeitraum als Überschrift
    if (p.season && !p.days) { groups.push({ head: "", rows: [[p.season, right]] }); cur = null; continue; }
    // nach einem Zeitraum gehört eine Regel ohne Zeitraum nicht mehr dazu
    const head = p.season || (groups.some(g => g.head) ? t.always : "");
    if (!cur || cur.head !== head) { cur = { head, rows: [] }; groups.push(cur); }
    const d = p.days || t.daily;
    cur.rows.push([d.charAt(0).toUpperCase() + d.slice(1), right]);
  }
  return groups;
}
