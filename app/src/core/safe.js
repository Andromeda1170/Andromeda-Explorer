/* Werte aus fremden Quellen (Sicherungen, Plandateien, ältere Speicherstände)
 * vor dem Speichern bereinigen. Die Anzeige escaped zusätzlich; hier geht es
 * darum, dass IDs, Symbole und Namen gar nicht erst Markup enthalten. */

export const SAFE_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const isSafeId = v => typeof v === "string" && SAFE_KEY_RE.test(v);

/* gültige ID behalten, sonst eine neue vergeben */
export function safeId(v, prefix = "x") {
  return isSafeId(v) ? v : prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/* Text ohne Steuerzeichen, gekürzt */
export function safeText(v, max = 200) {
  return String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, max);
}

/* Symbol (Emoji): höchstens ein paar Zeichen, keine Zeichen für Markup */
export function safeEmoji(v, fallback = "📍") {
  const s = String(v ?? "").replace(/[<>&"'`\\=\u0000-\u001f\u007f]/g, "").trim();
  return [...s].slice(0, 8).join("") || fallback;
}
