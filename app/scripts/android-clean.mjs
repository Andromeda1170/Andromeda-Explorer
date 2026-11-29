#!/usr/bin/env node
/*
 * Entfernt aus dem Capacitor-Android-Projekt die Google-Services-Einbindung
 * (für Push über Firebase gedacht, von der App nicht benutzt). F-Droid
 * lehnt Builds ab, die com.google.gms auch nur referenzieren.
 * Läuft bei `npm run sync` mit; mehrfach ausführen schadet nicht.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ANDROID = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "android");
const ROOT_GRADLE = path.join(ANDROID, "build.gradle");
const APP_GRADLE = path.join(ANDROID, "app", "build.gradle");

if (!fs.existsSync(ROOT_GRADLE) || !fs.existsSync(APP_GRADLE)) {
  console.log("android-clean: android/ fehlt, übersprungen.");
  process.exit(0);
}

function patch(file, fn) {
  const before = fs.readFileSync(file, "utf8");
  const after = fn(before);
  if (after !== before) fs.writeFileSync(file, after);
  return after;
}

// classpath 'com.google.gms:google-services:…'
const root = patch(ROOT_GRADLE, s => s.replace(/^[ \t]*classpath\s+['"]com\.google\.gms:google-services:[^'"]*['"][ \t]*\r?\n/m, ""));

// try { … apply plugin: 'com.google.gms.google-services' … } catch(…) { … }
const app = patch(APP_GRADLE, s =>
  s.replace(/^[ \t]*try\s*\{[^{}]*google-services\.json[^{}]*\{[^{}]*\}[^{}]*\}\s*catch\s*\([^)]*\)\s*\{[^{}]*\}[ \t]*\r?\n?/m, ""));

const left = [root, app].some(s => /com\.google\.gms|google-services/.test(s));
if (left) {
  console.error("android-clean: Google-Services-Reste in android/build.gradle oder android/app/build.gradle, bitte melden.");
  process.exit(1);
}
console.log("android-clean: keine Google-Services-Einbindung.");
