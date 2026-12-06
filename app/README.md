# Andromeda-Explorer for Android

Source code of the Android application. Its functions are described in the
[main README](../README.md#android-application). The current version number is
set in `package.json`.

## Structure

```
app/
  index.html, src/          user interface (HTML, CSS, JavaScript, built with Vite)
    main.js                 sections, back navigation
    core/                   map packages, offline map, search, routing, GPX, position, stores
    screens/                map, planning, tours, recordings, offline maps, more
    lang/                   English phrase table
  plugins/andromeda-native/ Capacitor plugin (Java)
    android/…/BRouterRunner.java   BRouter invocation, independent of Android and testable on a PC
    android/…/BRouterPlugin.java   route calculation for the interface
    android/…/TilesPlugin.java     downloads, uploads, reading of map files
    android/…/NavPlugin.java       navigation: location service, speech output, warning tone
    android/…/NavService.java      foreground service with location and notification
    android/…/NavGuidance.java     turn announcements, deviation detection, proximity alerts
    android/build.gradle           also compiles BRouter from third_party/brouter
    web.js                  substitute for development in the browser
  scripts/                  asset preparation, version transfer to Android, cleanup
  vendor/basemaps-assets/   fonts and map sprites (Protomaps)
  vendor/overview/          overview map shown outside installed tiles (Natural Earth 1:110 million)
  android/                  Android project, generated once by Capacitor and kept in the repository
```

The Android project is part of the repository so that the application can be
built directly from source. Project-specific native code resides in the
plugin, `npm run sync` patches manifest and version in `android/` on every
run. Code shared with the website (`www/scripts/utils.js`, `turninstr.js`,
`i18n.js`) is included directly.

## Building

Requirements: Node.js 20 or newer, Android Studio with the SDK for API 35,
and the environment variables `ANDROID_HOME` and
`CAPACITOR_ANDROID_STUDIO_PATH`.

```bash
npm ci          # dependencies as recorded in package-lock.json
npm run sync    # assets, web build, copy into android/, version and file associations
npm run open    # opens the project in Android Studio
```

After every change, `npm run sync` is repeated before building in Android
Studio. Changes to Java files additionally require *Build → Clean Project*.
`npm run android` builds and installs without the Android Studio interface.

Apart from the npm and Gradle dependencies, the build requires no network
access: BRouter is compiled from `third_party/brouter`, fonts and sprites are
contained in `vendor/basemaps-assets`, the overview map in `vendor/overview`.
The overview map is regenerated with
`node scripts/build-overview.mjs ne_110m_admin_0_countries.geojson` from the
Natural Earth GeoJSON file (land, national borders as shared edges, country
names in German and English, coordinates rounded to 0.01°).

The version is maintained in `package.json` and in `APP_VERSION` in
`src/screens/more.js`. The `versionCode` is derived as
major × 1 000 000 + minor × 1 000 + patch, so 0.12.3 → 12003.

## Release build

Installation files for distribution are built in Android Studio with
*Build → Generate Signed App Bundle or APK → APK*, variant `release`. The
signing key (`.jks`) is kept outside the repository and backed up
separately. Android installs updates only if they are signed with the same
key, so every published version has to use this key. Losing it means that
users can only switch to a new key by uninstalling, which deletes all data
stored in the application.

The SHA-256 fingerprint of the signing certificate is printed by
`keytool -list -v -keystore <file>.jks` and can be published together with
the checksum of the APK (`sha256sum`), so that downloads can be verified.

## Testing

- **Emulator:** a device with system image API 35 (x86_64) and at least 8 GB
  internal storage, since map packages occupy 1 to 2 GB. A position is
  simulated under *Extended controls → Location*. On Linux, hardware
  acceleration requires membership in the group `kvm`.
- **Phone:** with USB debugging enabled, the device appears in `adb devices`
  and in Android Studio.
- **Browser:** `npm run dev` serves the interface at `http://localhost:5173`.
  The native plugin is absent there: map files are read from the server and
  routes are calculated by the server (proxy in `vite.config.js`). This mode is
  suitable for work on the interface, not for offline tests.

## Diagnosis

- **Interface log:** `chrome://inspect` in Chrome on the PC, entry
  *WebView in com.andromedaexplorer.app* (available in debug builds).
- **Native log** (BRouter, downloads, navigation): *Logcat* in Android Studio
  with the filter `package:com.andromedaexplorer.app`.
- **"… plugin is not implemented on android":** `npm run sync` was omitted or
  the plugin was not installed.
- **Map without labels:** `vendor/basemaps-assets` is incomplete, `npm run
  assets:fetch` followed by `npm run sync` restores it.
- **Gradle reports a Java error:** the Gradle JDK in Android Studio has to be
  set to the bundled JetBrains Runtime 21.
- **Damaged Android project:** restore `android/` from git and run `npm run
  sync`. A complete regeneration (`npx cap add android`, `npm run icons`,
  `npm run sync`) requires a review of the resulting diff.

## Testing BRouter without the application

The routing class can be executed directly with Java, for example with a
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
