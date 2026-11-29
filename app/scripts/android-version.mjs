#!/usr/bin/env node
/*
 * Schreibt die Version aus package.json als versionName und versionCode in
 * android/app/build.gradle. Läuft bei `npm run sync` mit.
 *
 * versionCode = Haupt × 1 000 000 + Neben × 1 000 + Patch
 *   0.11.74 → 11074,  1.2.3 → 1002003
 * Steht als feste Zahl in build.gradle, damit F-Droid sie lesen kann.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, "..");
const FILE = path.join(ROOT, "android", "app", "build.gradle");

const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
if (!m) {
  console.error(`android-version: Version „${version}“ hat nicht die Form X.Y.Z.`);
  process.exit(1);
}
const [maj, min, pat] = m.slice(1).map(Number);
if (min > 999 || pat > 999) {
  console.error("android-version: Neben- und Patchnummer dürfen höchstens 999 sein.");
  process.exit(1);
}
const code = maj * 1000000 + min * 1000 + pat;

if (!fs.existsSync(FILE)) {
  console.log("android-version: android/app/build.gradle fehlt (noch kein `npx cap add android`), übersprungen.");
  process.exit(0);
}
let g = fs.readFileSync(FILE, "utf8");
const before = g;
g = g.replace(/(\bversionCode\s+)\d+/, `$1${code}`)
     .replace(/(\bversionName\s+)(["'])[^"']*\2/, `$1"${version}"`);
if (!/\bversionCode\s+\d+/.test(g) || !/\bversionName\s+"/.test(g)) {
  console.error("android-version: versionCode/versionName in build.gradle nicht gefunden, bitte melden.");
  process.exit(1);
}
if (g !== before) fs.writeFileSync(FILE, g);
console.log(`android-version: ${version} (versionCode ${code})`);
