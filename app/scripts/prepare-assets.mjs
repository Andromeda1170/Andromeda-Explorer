#!/usr/bin/env node
/* ============================================================
 * prepare-assets — legt Dateien nach public/, die die App offline braucht
 *
 *  1. BRouter-Profilvorlagen aus ../services/profiles (wie am Server)
 *  2. Schriften (Glyphen) für die Kartenbeschriftung
 *  3. Kartensymbole (Sprites) für den Protomaps-Kartenstil
 *  4. grobe Übersichtskarte (vendor/overview, siehe build-overview.mjs)
 *
 * Schriften und Sprites liegen im Repo unter vendor/basemaps-assets und
 * werden beim Bauen nur kopiert, ohne Internet (wichtig für F-Droid).
 * Herkunft: protomaps.github.io/basemaps-assets (Noto Sans: SIL Open Font
 * License; Sprites: siehe dort).
 *
 *   npm run build / sync   kopiert Profile, Schriften, Sprites nach public/
 *   npm run assets:fetch   füllt vendor/basemaps-assets neu (braucht Internet)
 * ============================================================ */
import { mkdir, writeFile, readdir, copyFile, stat, cp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = join(ROOT, "public");
const VENDOR = join(ROOT, "vendor", "basemaps-assets");
const ASSETS = "https://protomaps.github.io/basemaps-assets";

const FONTS = ["Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic"];
// Glyphen-Bereiche à 256 Zeichen: Latein, Griechisch, Kyrillisch, Satzzeichen
const MAX_CODEPOINT = 0x2fff;
const SPRITES = ["light", "dark"];

async function exists(p) {
  try { await stat(p); return true; } catch { return false; }
}

async function fetchTo(url, dest, optional = false) {
  if (await exists(dest)) return "skip";
  const res = await fetch(url);
  if (!res.ok) {
    if (optional && res.status === 404) return "missing";
    throw new Error(`${res.status} ${url}`);
  }
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, Buffer.from(await res.arrayBuffer()));
  return "ok";
}

async function copyProfiles() {
  const src = join(ROOT, "..", "services", "profiles");
  const dst = join(PUBLIC, "profiles");
  await mkdir(dst, { recursive: true });
  const files = (await readdir(src)).filter(f => f.endsWith(".brf"));
  for (const f of files) await copyFile(join(src, f), join(dst, f));
  console.log(`Profile: ${files.join(", ")}`);
}

// Schriften und Sprites aus vendor/ nach public/ kopieren
async function copyVendor() {
  if (!(await exists(join(VENDOR, "fonts"))) || !(await exists(join(VENDOR, "sprites")))) {
    throw new Error("vendor/basemaps-assets fehlt: einmal `npm run assets:fetch` ausführen und einchecken.");
  }
  await cp(join(VENDOR, "fonts"), join(PUBLIC, "fonts"), { recursive: true });
  await cp(join(VENDOR, "sprites"), join(PUBLIC, "sprites"), { recursive: true });
  console.log("Schriften und Sprites kopiert");
}

// Übersichtskarte (Länder, Grenzen, Namen) für Gebiete ohne Offline-Karte
async function copyOverview() {
  const src = join(ROOT, "vendor", "overview", "overview.geojson");
  if (!(await exists(src))) {
    throw new Error("vendor/overview/overview.geojson fehlt: mit scripts/build-overview.mjs erzeugen und einchecken.");
  }
  await mkdir(PUBLIC, { recursive: true });
  await copyFile(src, join(PUBLIC, "overview.geojson"));
  console.log("Übersichtskarte kopiert");
}

// Schon geladene Dateien aus public/ übernehmen, statt sie neu zu laden
async function adoptFromPublic() {
  for (const dir of ["fonts", "sprites"]) {
    if (await exists(join(PUBLIC, dir)) && !(await exists(join(VENDOR, dir)))) {
      await mkdir(VENDOR, { recursive: true });
      await cp(join(PUBLIC, dir), join(VENDOR, dir), { recursive: true });
      console.log(`${dir}: aus public/ übernommen`);
    }
  }
}

async function fetchFonts() {
  let n = 0;
  for (const font of FONTS) {
    const tasks = [];
    for (let start = 0; start <= MAX_CODEPOINT; start += 256) {
      const range = `${start}-${start + 255}`;
      const url = `${ASSETS}/fonts/${encodeURIComponent(font)}/${range}.pbf`;
      tasks.push(fetchTo(url, join(VENDOR, "fonts", font, `${range}.pbf`), true));
    }
    const res = await Promise.all(tasks);
    n += res.filter(r => r === "ok").length;
  }
  console.log(`Schriften: ${n} Dateien neu geladen`);
}

async function fetchSprites() {
  for (const name of SPRITES) {
    for (const suffix of [".json", ".png", "@2x.json", "@2x.png"]) {
      await fetchTo(`${ASSETS}/sprites/v4/${name}${suffix}`,
                    join(VENDOR, "sprites", "v4", `${name}${suffix}`));
    }
  }
  console.log(`Sprites: ${SPRITES.join(", ")}`);
}

await copyProfiles();
if (process.argv.includes("--fetch")) {
  await adoptFromPublic();
  await fetchFonts();
  await fetchSprites();
}
await copyVendor();
await copyOverview();
console.log("Fertig.");
