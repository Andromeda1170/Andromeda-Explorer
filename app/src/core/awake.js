/* Vordergrunddienst (Benachrichtigung): solange etwas geladen oder
 * hochgeladen wird, läuft die App auch minimiert oder bei dunklem Bildschirm
 * weiter. Mehrere gleichzeitig: der Dienst endet erst, wenn alle fertig sind. */
import { Tiles } from "andromeda-native";
import { tx } from "./tx.js";

const holders = new Map();

export function acquireAwake(key, title, text = "") {
  holders.set(key, { title, text });
  Tiles.keepAwake({ title: tx(title), text: tx(text) }).catch(() => {});
}

export function awakeProgress(key, text, percent = -1) {
  const h = holders.get(key);
  if (!h) return;
  h.text = text;
  Tiles.awakeProgress({ title: tx(h.title), text: tx(text), percent }).catch(() => {});
}

export function releaseAwake(key) {
  if (!holders.delete(key)) return;
  if (!holders.size) { Tiles.release().catch(() => {}); return; }
  const [, h] = [...holders].pop();
  Tiles.awakeProgress({ title: tx(h.title), text: tx(h.text), percent: -1 }).catch(() => {});
}
