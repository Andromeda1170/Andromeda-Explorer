/* Nach dem Laden aller Wörterbücher: App-Besonderheiten einschalten und
 * die schon vorhandene Seite einmal übersetzen (danach hält der
 * MutationObserver in i18n.js alles aktuell). */
const I = window.AndromedaI18n;
I.swapNumbers = true;          // 3,5 km → 3.5 km im Englischen
I.translate(document);

/* Sprache für Datumsangaben: de-AT oder en-GB */
export const uiLocale = () => I.locale();
export const uiLang = () => I.lang();
