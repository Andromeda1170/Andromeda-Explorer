/* Sprache der Oberfläche festlegen, bevor die gemeinsamen Website-Module
 * (i18n.js) geladen werden: Einstellung „lang“ (auto | de | en), bei
 * „auto“ die Gerätesprache (Deutsch → Deutsch, sonst Englisch). */
export function deviceLang() {
  const langs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || "de"];
  for (const l of langs) {
    const c = String(l || "").toLowerCase().slice(0, 2);
    if (c === "de") return "de";
    if (c === "en") return "en";
  }
  return "en";
}
export function chosenLang() {
  let pref = "auto";
  try { pref = (JSON.parse(localStorage.getItem("ae.settings") || "{}").lang) || "auto"; } catch {}
  return pref === "de" || pref === "en" ? pref : deviceLang();
}
try { localStorage.setItem("andromeda_lang_v1", chosenLang()); } catch {}
