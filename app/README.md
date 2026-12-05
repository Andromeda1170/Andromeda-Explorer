# Andromeda-Explorer App (Android)

The Android app of Andromeda-Explorer: offline maps, offline search, route
planning with BRouter on the phone, navigation, recordings and TourPacks.
The current version number is in `package.json`.

## Features

| Area | Description |
|---|---|
| **Map** | Offline vector map from the installed map packages (local names in Latin script, country and state borders), hillshading and contour lines from the elevation data, trails coloured by SAC scale, hiking, cycling and MTB routes with route numbers and waymark symbols, cliffs, huts, peaks, drinking water, barbecue sites, sights and all other categories of the nearby search as symbols (each type can be switched off), house numbers from zoom 17. Map rotation with two fingers, compass button for north up, layer menu with legend, optional online map as fallback, own position, place sheet on long press and on symbols. Tapping a route shows its name and path attributes; “Whole route” zooms to the route and highlights it. A notice with a download button appears where no offline map is installed. |
| **Search** | Offline search for places, peaks, huts, lakes, passes, streets, house numbers and all points of interest (search file in the map package, tolerant of umlauts; “street 12 town” or street → choose house number). Nearby search by category, waymarked hiking, cycling and MTB routes nearby by name or number, results on the map. Phrase queries in German and English such as “huts along the route”, “nearest pharmacy”, “campsite near Bad Aussee” or “peaks above 2000 m” (`core/query.js`). Online search via the server only on explicit request. A switch selects where categories and queries search: around the own position, within the map view, or along a planned or navigated route. |
| **Planning** | BRouter **on the phone** with four profiles (hiking, running, trekking bike, road bike) and optional custom `.brf` profiles. Points by long press (start, destination, via point with the smallest detour) or, with “Quick planning”, by a short tap; tapping the route inserts a via point; off-grid points as straight lines; “Back to start”. Parameters: personal pace factor, SAC limit and preference, route choice options; defaults under Settings → Default planning parameters. Results: distance, ascent and descent, duration, elevation profile coloured by gradient, paths and surface (tap to highlight sections), direction arrows. GPX import (as a line or re-planned), GPX export with turn instructions, saving, share link to the website, plan files with all settings. |
| **Planning along a waymarked route** | Tap a hiking or cycling route → “Plan route”: a wizard asks for the type of tour (whole route in one direction, section or loop), the start (current location, beginning or end, car park, stop or station, or a point on the map) and the destination. The course of the route is read offline from the trails layer (`core/routechain.js`); the planner receives start, via points along the route and destination and checks repeatedly whether the calculated route deviates from the waymarked one, adding via points only there (`core/routefollow.js`). |
| **Navigation** | Along a tour, a planned route or to a point (long press → “Navigate there”). Foreground service with GPS and notification; turn announcements, off-route and wrong-direction warnings and the display “next turn · x km” are computed by the native service itself (`NavGuidance.java`), so they stay on time with the screen locked. Voice announcements in German and English, warning tone, four configurable data fields per activity, jump filter for positions, “Back to the route” on the shortest way, detours to a point on top of the running navigation, optional recalculation on deviation, waypoint notices, “Notify when nearby” for places and search results (tone and announcement, checked in the native service), directions to the start with another app, map rotation by compass or direction of travel. |
| **Recordings** | Started from the red button on the map, during navigation or in the Recordings section; runs with the screen off (shared background service with navigation), pause and resume as a new segment, red track on the map. After stopping: name, activity, notes. Optionally every navigation is recorded automatically. Detail view with map, key figures (distance, total time, moving time, average and maximum speed or pace, ascent and descent, highest and lowest point), elevation profile, track coloured by speed, GPX export with times, re-planning, conversion into a TourPack; recovery after a crash. |
| **Tours** | Saved TourPacks: open from the file picker or via “Open with” from messengers, email or files; checked and sanitised before saving like on the server (allowed entries only, size limits, images re-encoded without metadata). Viewer with route, key figures, difficulty, elevation profile, paths and surface, description, waypoints with notes and photos, image gallery. Planned routes: saved plans. Discover: tour search on the tour host by name, place, activity, radius, loop and length, preview and download with all images; “On the map” shows all tours in the map view as simplified lines (`screens/discmap.js`). |
| **TourPack editor** | From the current plan, a saved route, a recording, a GPX file or a saved TourPack. Tracks without turn instructions are re-planned automatically. Title, activity (including road-bike suitability), duration, difficulty (overall, technique, fitness), assessment, tags, Markdown description, region (place offline, district, state and country online on request), waypoints with notes and photos, photos with captions and cover image (re-encoded without EXIF). The draft is saved continuously (`core/tpdraft.js`). Save under Tours, share as `.tourpack`, upload to a tour host. |
| **Account and upload** | More → Account: create an account with the tour host (generated name and secret key) or sign in with it, connect another device with a short code, list of own tours with status, sign out and delete (`screens/account.js`, `core/account.js`). Uploading from the TourPack editor replaces the existing version of an own tour; uploads go through the native `Tiles.upload`. |
| **Saved places** | Places with name, category and note, own categories with symbols, list with distance, map layer, sharing individually or per category as GPX. |
| **Offline maps** | Tile browser: world map with the available 5° tiles, size, download (routing, map, elevation data, trails layer and search in one package, resumable, with checksum), update, delete. Custom map segments (for example built with `services/map-local.py`, see [docs/MAP-LOCAL.md](../docs/MAP-LOCAL.md)) can be added under Settings → Advanced. |
| **Lists** | Tours, routes and recordings: search (all words, umlauts ignored), sort orders (newest, oldest, name, length, nearby), filter by activity, optional folders (`core/listtools.js`). |
| **Languages** | German and English, following the device language by default and selectable under Settings; translation via `www/scripts/i18n.js` with the tables in `src/lang/` and `www/scripts/lang/`. Help and legal notes in both languages (`screens/help.js`). |
| **Data transfer** | Settings → Transfer data: export tours, routes, recordings, places, profiles and settings into a ZIP file (parts selectable) and import it on another device; existing entries are skipped, the account is never included (`core/backup.js`, `screens/backup.js`). |
| **Settings** | Language, day or night display, location source (GPS only or GPS with Wi-Fi), online map fallback, update notices, hillshading, route colours (by significance or waymark colour), map symbols, quick planning, default planning parameters, compass calibration, automatic recording, folders, custom BRouter profiles, custom map segments, tour hosts, map catalogue URL. |

Not yet included: photos attached to recordings.

Note on the trails layer: SAC scale and path attributes come from the BRouter
segments, routes with names, numbers and waymarks from OpenStreetMap
(Geofabrik extracts). Older packages show “Update”; only the small trails
layer is downloaded again.

## Structure

```
app/
  index.html, src/          user interface (HTML/CSS/JS, built with Vite)
    main.js                 sections, back button
    core/                   map packages, offline map, routing, GPX, position, stores
    screens/                map, planning, tours, recordings, offline maps, more
    lang/                   English phrase table for the app
  plugins/andromeda-native/ own Capacitor plugin (Java)
    android/…/BRouterRunner.java   BRouter call (without Android, testable on a PC)
    android/…/BRouterPlugin.java   route() for the app
    android/…/TilesPlugin.java     downloads, uploads, reading map files
    android/…/NavPlugin.java       navigation: GPS service, speech, warning tone, screen on
    android/…/NavService.java      foreground service with GPS and notification
    android/…/NavGuidance.java     turn announcements and off-route detection
    android/build.gradle           also compiles BRouter 1.7.9 from third_party/brouter in the repo root (MIT)
    web.js                  stand-in for development in the browser
  scripts/prepare-assets.mjs  profiles, fonts and map sprites into public/
  scripts/android-version.mjs versionName and versionCode from package.json
  scripts/android-clean.mjs   removes the unused Google services hook from android/
  vendor/basemaps-assets/     fonts and map sprites (Protomaps, checked in)
  android/                    Android project (generated once by Capacitor, checked in)
  capacitor.config.json, vite.config.js, package.json
```

The `android/` folder was generated by Capacitor and is checked in, so the app
can be built straight from the repository (F-Droid). Most project-specific
code lives in the plugin; `npm run sync` patches the manifest and the version
in `android/` on every run. Code shared with the website
(`../www/scripts/utils.js`, `turninstr.js`, `i18n.js`) is included directly.

---

## One-time setup (Ubuntu)

1. **Node.js 20 or newer**

   ```bash
   node --version          # v20 or higher? Then continue.
   ```

   Ubuntu 24.04 only ships Node 18 via apt, which is too old. The easiest way is `nvm`:

   ```bash
   curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/master/install.sh | bash
   # open a new terminal
   nvm install --lts
   ```

2. **Android Studio** (includes the Android SDK and a suitable Java):
   download from [developer.android.com/studio](https://developer.android.com/studio),
   unpack, start `android-studio/bin/studio.sh` and follow the setup wizard
   (standard installation). Then check under *More Actions → SDK Manager*
   that **Android 15 (API 35)** is installed.

3. **For the emulator on Linux** (hardware acceleration):

   ```bash
   sudo apt install -y qemu-kvm
   sudo usermod -aG kvm $USER     # then log out and back in
   ```

4. **Environment variables** (so that `npx cap` finds Android Studio), e.g. in `~/.bashrc`:

   ```bash
   export CAPACITOR_ANDROID_STUDIO_PATH="$HOME/android-studio/bin/studio.sh"
   export ANDROID_HOME="$HOME/Android/Sdk"
   export PATH="$PATH:$ANDROID_HOME/platform-tools"
   ```

## Building

In the `app/` folder:

```bash
npm ci                 # dependencies exactly as in package-lock.json
npm run sync           # copy profiles, fonts and sprites, build the web part,
                       # copy it into android/, register file handling,
                       # set versionName/versionCode from package.json
npm run open           # open Android Studio
```

In Android Studio, select the device (emulator or phone) at the top and click
▶ **Run**. After every code change run `npm run sync` again and ▶ in Android
Studio. After changes to Java files, use *Build → Clean Project* first.

The build needs no internet apart from npm and Gradle dependencies: BRouter is
compiled from `third_party/brouter`, fonts and map sprites are in
`vendor/basemaps-assets`, and the Android project `android/` is part of the
repository. After a dependency change use `npm install` and commit
`package-lock.json`.

The version is only set in `package.json` (plus `APP_VERSION` in
`src/screens/more.js`). `versionCode` follows from it:
major × 1 000 000 + minor × 1 000 + patch, so 0.11.107 → 11107.

Without the Android Studio interface: `npm run android` (asks for the device).

## Testing on a PC

### a) In the Android emulator (recommended)

1. Android Studio → *Device Manager* → **+** → e.g. *Pixel 7*, system image
   **API 35, x86_64** → *Advanced Settings*: set **Internal Storage to 8 GB**
   (map packages are 1 to 2 GB) → finish.
2. Start the emulator and install the app with ▶.
3. **Simulate a position**: in the emulator `⋯` (Extended controls) →
   *Location* → choose a point on the map → *Set Location*.
4. In the app: *More → Offline maps* → tap a tile → *Download*. Then *Plan* →
   set two points inside the tile.

### b) On a phone

1. On the phone, tap *Settings → About phone → Build number* 7 times
   (developer options), then enable *Developer options → USB debugging*.
2. Connect via USB and confirm “Allow USB debugging” on the phone.
3. `adb devices` lists the device; select it in Android Studio and click ▶ Run.

### c) Quickly in the browser (interface only)

```bash
npm run dev            # → http://localhost:5173
```

Switch the browser's developer tools to a phone-sized viewport. There is no
native plugin here: “Download” only remembers the address, the map is read
directly from the server and BRouter calculates via the server (proxy in
`vite.config.js`). Useful for trying out the interface, not for offline tests.

## Troubleshooting

- **App log**: Chrome on the PC → `chrome://inspect` → under the device
  “WebView in com.andromedaexplorer.app” → *inspect*. The console works like
  for a website (automatically available in debug builds).
- **Log of the native part** (BRouter, downloads, navigation): Android Studio →
  *Logcat*, filter `package:com.andromedaexplorer.app`.
- **“… plugin is not implemented on android”**: `npm run sync` was forgotten
  or the plugin was not found → `npm install`, `npm run sync`, rebuild.
- **Catalogue without `lookups.dat`**: the server runs an old version of the
  map packager → update it and run it once.
- **Map without labels**: `vendor/basemaps-assets` is incomplete → `npm run assets:fetch`, then `npm run sync`.
- **Gradle errors about Java**: Android Studio → *Settings → Build, Execution,
  Deployment → Build Tools → Gradle → Gradle JDK* → “jbr-21” (bundled Java).
- **Broken Android project**: restore `android/` from git, then `npm run sync`.
  If it has to be regenerated (`rm -rf android && npx cap add android &&
  npm run icons && npm run sync`), check the diff before committing.

## Testing BRouter on a PC (without the app)

The routing class can be tested directly with Java, e.g. with a downloaded
segment and a profile:

```bash
cd plugins/andromeda-native/android
mkdir -p /tmp/brt/seg /tmp/brt/prof
cp ../../../../services/profiles/wandern.brf /tmp/brt/prof/
curl -o /tmp/brt/prof/lookups.dat https://andromeda-explorer.com/maps/common/lookups.dat
curl -o /tmp/brt/seg/E15_N45.rd5 https://andromeda-explorer.com/maps/segments4/E15_N45.rd5
../../../../services/build-brouter.sh /tmp/brt/brouter.jar
javac -d /tmp/brt/cls -cp /tmp/brt/brouter.jar src/main/java/com/andromedaexplorer/nativeplugin/BRouterRunner.java
java -cp /tmp/brt/cls:/tmp/brt/brouter.jar com.andromedaexplorer.nativeplugin.BRouterRunner \
     /tmp/brt/seg /tmp/brt/prof/wandern.brf 15.90,47.30 15.95,47.35 | head -c 400
```
