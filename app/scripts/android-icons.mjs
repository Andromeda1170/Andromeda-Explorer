#!/usr/bin/env node
/*
 * App-Symbol und Startbildschirm als Vektorgrafik (scharf in jeder Größe).
 *
 * capacitor-assets erzeugt nur PNGs: Ab Android 12 zeigt das System beim
 * Start das App-Symbol groß an und skaliert dafür das PNG hoch (unscharf),
 * und der Hintergrund des Symbols war eine Vollfarbe statt des
 * Farbverlaufs aus dem Logo. Dieses Skript schreibt deshalb nach
 * capacitor-assets:
 *
 *   drawable-v26/ae_ic_bg.xml        Hintergrund: Farbverlauf des Logos
 *   drawable-v26/ae_ic_fg.xml        Vordergrund: Logo-Motiv, Verlauf der
 *                                    Aussparung deckungsgleich mit dem Hintergrund
 *   mipmap-anydpi-v26/ic_launcher(_round).xml   adaptives Symbol daraus
 *   drawable(-v24)/ae_splash_icon.xml  ganzes Logo für den Startbildschirm
 *                                    (unter Android 7 ohne Verlauf)
 *   drawable/ae_launch.xml           Fensterhintergrund beim Start (Android < 12)
 *   values(-night)/ae_colors.xml     Hintergrundfarbe hell/dunkel
 *   values/styles.xml                Start-Thema darauf umgestellt
 *
 * Aufruf: node scripts/android-icons.mjs            (schreibt nach android/)
 *         node scripts/android-icons.mjs --preview DIR   (SVG-Vorschau)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const RES = path.join(here, "..", "android", "app", "src", "main", "res");

const C1 = "#2A6FBF", C2 = "#1E5A99", GOLD = "#C9A227";
const SPLASH_LIGHT = "#FFFFFF", SPLASH_DARK = "#111418";

/* ---------- Logo (Koordinaten wie public/logo.svg, viewBox 0 0 40 40) ---------- */
const BAND = "m 29.705078,7.6953125 a 5,5 0 0 0 -1.28125,0.2480469 5,5 0 0 0 -2.890625,2.5058596 c -1.487781,2.975562 -2.937956,4.760521 -3.652344,5.332031 -0.227458,0.181967 -0.157478,0.182014 -0.160156,0.226562 -2.97647,-1.134803 -6.612023,-0.715597 -9.289062,0.890626 -2.7175166,1.63051 -4.7531756,4.073049 -6.6679691,7.136718 a 5,5 0 0 0 1.5917969,6.890625 5,5 0 0 0 6.8886722,-1.589843 c 1.418539,-2.269664 2.716213,-3.493791 3.332031,-3.863282 0.298286,-0.178971 0.366491,-0.249539 0.392578,-0.259765 l 0.002,-0.002 h 0.002 0.002 v 0.002 h 0.002 0.002 l 0.002,0.002 c 0.0152,0.01229 0.03283,0.05923 0.167969,0.113281 3.267489,1.306995 7.361523,0.356875 9.980468,-1.738281 2.618946,-2.095157 4.502105,-4.976865 6.347656,-8.667969 A 5,5 0 0 0 32.240234,8.2128906 5,5 0 0 0 29.705078,7.6953125 Z";
// Ellipse (im SVG: rotate(45), cx 28.3496 cy 0.0312 rx 16.8834 ry 8.1963) als Pfad im gedrehten System
const E = { cx: 28.349604, cy: 0.031155687, rx: 16.883436, ry: 8.1963186 };
const ELLIPSE = `M${(E.cx - E.rx).toFixed(4)},${E.cy.toFixed(4)} A${E.rx},${E.ry} 0 1 0 ${(E.cx + E.rx).toFixed(4)},${E.cy.toFixed(4)} `
  + `A${E.rx},${E.ry} 0 1 0 ${(E.cx - E.rx).toFixed(4)},${E.cy.toFixed(4)} Z`;
const ROUTE = "M10,26.6875 Q15,18.6875 20,20.6875 Q25,22.6875 30,12.6875";
const circle = (cx, cy, r) => `M${cx - r},${cy} A${r},${r} 0 1 0 ${cx + r},${cy} A${r},${r} 0 1 0 ${cx - r},${cy} Z`;
const RECT = (() => { // abgerundetes Quadrat 2..38, rx 10
  const a = 2, b = 38, r = 10;
  return `M${a + r},${a} L${b - r},${a} A${r},${r} 0 0 1 ${b},${a + r} L${b},${b - r} A${r},${r} 0 0 1 ${b - r},${b} `
    + `L${a + r},${b} A${r},${r} 0 0 1 ${a},${b - r} L${a},${a + r} A${r},${r} 0 0 1 ${a + r},${a} Z`;
})();

/* Motiv als Liste neutraler Elemente; grad = [x1,y1,x2,y2] in Logo-Koordinaten */
function motif(grad, withRect) {
  const els = [];
  if (withRect) els.push({ d: RECT, grad: [2, 2, 38, 38] });
  els.push({ d: ELLIPSE, fill: "#F7F7F7", rotate: 45 });
  els.push({ d: BAND, grad });
  els.push({ d: ROUTE, stroke: "#FFFFFF", sw: 2.5, alpha: 0.9 });
  els.push({ d: circle(10, 26.6875, 3), fill: "#FFFFFF" });
  els.push({ d: circle(30, 12.6875, 3), fill: GOLD, stroke: "#FFFFFF", sw: 1.6 });
  return els;
}

/* ---------- Ausgabe als Android-VectorDrawable ---------- */
const hex8 = (c, a = 1) => "#" + Math.round(a * 255).toString(16).padStart(2, "0").toUpperCase() + c.slice(1).toUpperCase();
let SOLID = false;   // true: Verläufe als Vollfarbe (Android 6 kennt keine Verläufe in Vektoren)
function vdPath(e) {
  const at = [`android:pathData="${e.d}"`];
  if (e.fill) at.push(`android:fillColor="${hex8(e.fill)}"`);
  if (e.stroke) at.push(`android:strokeColor="${hex8(e.stroke, e.alpha ?? 1)}"`, `android:strokeWidth="${e.sw}"`,
    `android:strokeLineCap="round"`, `android:strokeLineJoin="round"`);
  if (e.grad && SOLID) at.push(`android:fillColor="${hex8(C1)}"`);
  if (!e.grad || SOLID) return `<path ${at.join(" ")}/>`;
  const [x1, y1, x2, y2] = e.grad;
  return `<path ${at.join(" ")}>
      <aapt:attr name="android:fillColor">
        <gradient android:type="linear" android:startX="${x1}" android:startY="${y1}" android:endX="${x2}" android:endY="${y2}">
          <item android:offset="0" android:color="${hex8(C1)}"/>
          <item android:offset="1" android:color="${hex8(C2)}"/>
        </gradient>
      </aapt:attr>
    </path>`;
}
function vector(size, els, { scale, tx, ty }) {
  const body = els.map(e => e.rotate
    ? `<group android:rotation="${e.rotate}" android:pivotX="0" android:pivotY="0">\n      ${vdPath(e)}\n    </group>`
    : vdPath(e)).join("\n    ");
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- erzeugt von scripts/android-icons.mjs, nicht von Hand ändern -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:aapt="http://schemas.android.com/aapt"
    android:width="${size}dp" android:height="${size}dp"
    android:viewportWidth="${size}" android:viewportHeight="${size}">
  <group android:translateX="${tx}" android:translateY="${ty}" android:scaleX="${scale}" android:scaleY="${scale}">
    <!-- wie im Logo: alles auf das abgerundete Quadrat beschnitten -->
    <clip-path android:pathData="${RECT}"/>
    ${body}
  </group>
</vector>
`;
}

/* ---------- Ausgabe als SVG (Vorschau) ---------- */
function svg(size, els, { scale, tx, ty }, bg) {
  let defs = "", n = 0;
  const p = e => {
    let fill = e.fill || "none";
    if (e.grad) {
      const id = "g" + n++;
      const [x1, y1, x2, y2] = e.grad;
      defs += `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${C1}"/><stop offset="1" stop-color="${C2}"/></linearGradient>`;
      fill = `url(#${id})`;
    }
    const st = e.stroke ? ` stroke="${e.stroke}" stroke-width="${e.sw}" stroke-linecap="round" stroke-opacity="${e.alpha ?? 1}"` : "";
    const el = `<path d="${e.d}" fill="${fill}"${st}/>`;
    return e.rotate ? `<g transform="rotate(${e.rotate})">${el}</g>` : el;
  };
  const body = els.map(p).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size * 4}" height="${size * 4}" viewBox="0 0 ${size} ${size}">${bg || ""}<defs>${defs}</defs><g transform="translate(${tx} ${ty}) scale(${scale})"><clipPath id="clip"><path d="${RECT}"/></clipPath><g clip-path="url(#clip)">${body}</g></g></svg>`;
}

/* ---------- Maße ---------- */
// Adaptives Symbol: 108×108, sichtbar mindestens der Kreis mit 66 dp.
// Motiv-Mitte (20,20) → (54,54); Ellipse/Band reichen ~17.6 Einheiten weit.
const FG = { scale: 1.8, tx: 54 - 20 * 1.8, ty: 54 - 20 * 1.8 };
// Verlauf der Aussparung = Verlauf des Hintergrunds (0,0)→(108,108), in Logo-Koordinaten
const FG_GRAD = [(0 - FG.tx) / FG.scale, (0 - FG.ty) / FG.scale, (108 - FG.tx) / FG.scale, (108 - FG.ty) / FG.scale];
// Startbildschirm (Android 12+): Symbol ohne Hintergrund 288 dp, Inhalt im Kreis von 192 dp.
// Abgerundetes Quadrat mit 150 dp Kantenlänge passt hinein (Eckpunkt ≈ 0,59 · 150 = 89 dp vom Mittelpunkt).
const SP_SCALE = 150 / 36;
const SP = { scale: SP_SCALE, tx: 144 - 20 * SP_SCALE, ty: 144 - 20 * SP_SCALE };

const bgVector = `<?xml version="1.0" encoding="utf-8"?>
<!-- erzeugt von scripts/android-icons.mjs, nicht von Hand ändern -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:aapt="http://schemas.android.com/aapt"
    android:width="108dp" android:height="108dp"
    android:viewportWidth="108" android:viewportHeight="108">
  <path android:pathData="M0,0h108v108h-108z">
    <aapt:attr name="android:fillColor">
      <gradient android:type="linear" android:startX="0" android:startY="0" android:endX="108" android:endY="108">
        <item android:offset="0" android:color="${hex8(C1)}"/>
        <item android:offset="1" android:color="${hex8(C2)}"/>
      </gradient>
    </aapt:attr>
  </path>
</vector>
`;

const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<!-- erzeugt von scripts/android-icons.mjs -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@drawable/ae_ic_bg"/>
  <foreground android:drawable="@drawable/ae_ic_fg"/>
</adaptive-icon>
`;

const launch = `<?xml version="1.0" encoding="utf-8"?>
<!-- erzeugt von scripts/android-icons.mjs: Fensterhintergrund beim Start -->
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:drawable="@color/ae_splash_bg"/>
  <item android:drawable="@drawable/ae_splash_icon" android:gravity="center" android:width="288dp" android:height="288dp"/>
</layer-list>
`;

const colors = c => `<?xml version="1.0" encoding="utf-8"?>
<!-- erzeugt von scripts/android-icons.mjs -->
<resources>
  <color name="ae_splash_bg">${c}</color>
</resources>
`;

const LAUNCH_STYLE = `<style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <!-- angepasst von scripts/android-icons.mjs -->
        <item name="windowSplashScreenBackground">@color/ae_splash_bg</item>
        <item name="windowSplashScreenAnimatedIcon">@drawable/ae_splash_icon</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
        <item name="android:background">@drawable/ae_launch</item>
    </style>`;

function write(rel, text) {
  const f = path.join(RES, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  console.log("  " + rel);
}

const args = process.argv.slice(2);
if (args[0] === "--preview") {
  const dir = args[1] || "icon-preview";
  fs.mkdirSync(dir, { recursive: true });
  const bgRect = `<defs><linearGradient id="bg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="108" y2="108"><stop offset="0" stop-color="${C1}"/><stop offset="1" stop-color="${C2}"/></linearGradient></defs><rect width="108" height="108" fill="url(#bg)"/>`;
  fs.writeFileSync(path.join(dir, "adaptive.svg"), svg(108, motif(FG_GRAD, false), FG, bgRect));
  fs.writeFileSync(path.join(dir, "splash.svg"), svg(288, motif([2, 2, 38, 38], true), SP, `<rect width="288" height="288" fill="${SPLASH_LIGHT}"/>`));
  fs.writeFileSync(path.join(dir, "splash-dark.svg"), svg(288, motif([2, 2, 38, 38], true), SP, `<rect width="288" height="288" fill="${SPLASH_DARK}"/>`));
  console.log("Vorschau in " + dir);
  process.exit(0);
}

if (!fs.existsSync(RES)) {
  console.error("android/app/src/main/res fehlt – zuerst `npx cap add android` ausführen.");
  process.exit(1);
}
console.log("Vektor-Symbole:");
// Adaptive Symbole gibt es erst ab Android 8 → nur in drawable-v26
write("drawable-v26/ae_ic_bg.xml", bgVector);
write("drawable-v26/ae_ic_fg.xml", vector(108, motif(FG_GRAD, false), FG));
// Start-Logo: mit Verlauf ab Android 7, darunter in Vollfarbe
write("drawable-v24/ae_splash_icon.xml", vector(288, motif([2, 2, 38, 38], true), SP));
SOLID = true;
write("drawable/ae_splash_icon.xml", vector(288, motif([2, 2, 38, 38], true), SP));
SOLID = false;
write("drawable/ae_launch.xml", launch);
write("mipmap-anydpi-v26/ic_launcher.xml", adaptive);
write("mipmap-anydpi-v26/ic_launcher_round.xml", adaptive);
write("values/ae_colors.xml", colors(SPLASH_LIGHT));
write("values-night/ae_colors.xml", colors(SPLASH_DARK));

const stylesFile = path.join(RES, "values", "styles.xml");
let styles = fs.readFileSync(stylesFile, "utf8");
const re = /<style name="AppTheme\.NoActionBarLaunch"[\s\S]*?<\/style>/;
if (!re.test(styles)) {
  console.error("  values/styles.xml: Stil AppTheme.NoActionBarLaunch nicht gefunden – bitte melden.");
  process.exit(1);
}
styles = styles.replace(re, LAUNCH_STYLE);
fs.writeFileSync(stylesFile, styles);
console.log("  values/styles.xml (Start-Thema)");
