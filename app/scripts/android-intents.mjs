#!/usr/bin/env node
/*
 * Trägt in android/app/src/main/AndroidManifest.xml ein, dass die App
 * TourPacks, Plandateien und GPX-Dateien öffnen kann („Öffnen mit“ aus
 * WhatsApp, Mail, Dateien, Browser).
 * Schaltet außerdem die Android-Sicherung ab (android:allowBackup="false").
 * Läuft bei `npm run sync` mit; mehrfach ausführen schadet nicht.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(here, "..", "android", "app", "src", "main", "AndroidManifest.xml");
const MARK_START = "<!-- andromeda:tourpack (scripts/android-intents.mjs) -->";
const MARK_END = "<!-- /andromeda:tourpack -->";

const filter = mimes => `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="content" />
                <data android:scheme="file" />
${mimes.map(m => `                <data android:mimeType="${m}" />`).join("\n")}
            </intent-filter>`;

const BLOCK = `            ${MARK_START}${filter(["application/vnd.andromedaexplorer+zip"])}
            <!-- WhatsApp und manche Mail-Apps geben TourPacks als ZIP oder ohne Typ weiter -->${filter(["application/zip", "application/x-zip-compressed", "application/octet-stream"])}
            <!-- Plandateien (.tourplan, JSON) -->${filter(["application/vnd.andromedaexplorer.tourplan+json", "application/json"])}
            <!-- GPX (je nach App mit unterschiedlichem Typ) -->${filter(["application/gpx+xml", "application/gpx", "application/x-gpx+xml", "application/xml", "text/xml"])}
            ${MARK_END}
`;

if (!fs.existsSync(FILE)) {
  console.log("android-intents: AndroidManifest.xml fehlt (noch kein `npx cap add android`) – übersprungen.");
  process.exit(0);
}
let xml = fs.readFileSync(FILE, "utf8");
// alte Fassung entfernen
const a = xml.indexOf(MARK_START);
if (a >= 0) {
  const b = xml.indexOf(MARK_END, a);
  const lineStart = xml.lastIndexOf("\n", a) + 1;
  const lineEnd = xml.indexOf("\n", b) + 1;
  xml = xml.slice(0, lineStart) + xml.slice(lineEnd);
}
// in die MainActivity einsetzen (vor ihr </activity>)
const m = /<activity[^>]*android:name="[^"]*MainActivity"[\s\S]*?<\/activity>/.exec(xml);
if (!m) {
  console.error("android-intents: MainActivity nicht gefunden – bitte melden.");
  process.exit(1);
}
const endTag = m.index + m[0].lastIndexOf("</activity>");
const lineStart = xml.lastIndexOf("\n", endTag) + 1;
xml = xml.slice(0, lineStart) + BLOCK + xml.slice(lineStart);
// Keine Android-Sicherung (Google-Konto, adb): App-Daten enthalten
// Aufnahmen, Orte und den Kontoschlüssel. Dafür gibt es Einstellungen → Daten übertragen.
xml = xml.replace(/android:allowBackup="true"/, 'android:allowBackup="false"');
if (!/android:allowBackup=/.test(xml)) xml = xml.replace(/<application\b/, '<application android:allowBackup="false"');
fs.writeFileSync(FILE, xml);
console.log("android-intents: Öffnen von TourPacks, Plandateien und GPX in AndroidManifest.xml eingetragen.");
