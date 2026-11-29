/* Andromeda-Explorer: natives Plugin (Android) mit Web-Ersatz für die
 * Entwicklung im Browser (npm run dev). */
import { registerPlugin } from "@capacitor/core";

export const Tiles = registerPlugin("Tiles", {
  web: () => import("./web.js").then(m => new m.TilesWeb()),
});

export const BRouter = registerPlugin("BRouter", {
  web: () => import("./web.js").then(m => new m.BRouterWeb()),
});

/* Navigation: GPS im Hintergrund, Benachrichtigung, Sprachausgabe, Warnton */
export const Nav = registerPlugin("Nav", {
  web: () => import("./web.js").then(m => new m.NavWeb()),
});
