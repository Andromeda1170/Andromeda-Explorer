# BRouter (included source)

Routing engine [BRouter](https://github.com/abrensch/brouter) by Arndt
Brenschede and contributors, MIT licence (see `LICENSE`).

- **Version:** 1.7.9 (tag `v1.7.9`, commit `5f39887`)
- **Included:** only the Java sources of the required modules:
  `brouter-util`, `brouter-codec`, `brouter-expressions`, `brouter-mapaccess`,
  `brouter-core` (app and server) and `brouter-server` (server only).
  The map creator (`brouter-map-creator`) and BRouter's own Android app are
  not included.
- `misc/profiles2/lookups.dat`: the tag table that the routing segments need
  (lookup version 11). The application contains it as a fallback, so that
  self-built tiles work without downloading it.
- Taken over **unchanged**. Project-specific modifications are not made here.

Usage:

- **App:** the plugin `app/plugins/andromeda-native` compiles the five core
  modules directly (see its `build.gradle`).
- **Server and map-builder machine:** `services/build-brouter.sh` builds
  `brouter.jar` from these sources, `deploy/setup.sh` and
  `deploy/install-builder.sh` call it automatically.

Change of version: `./update.sh v1.7.10` (requires git and network access),
then adjust the version above, rebuild application and server and compare
test routes.
