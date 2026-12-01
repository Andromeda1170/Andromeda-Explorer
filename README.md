# Andromeda-Explorer

Tour library, route planner and navigation for hiking, cycling and running,
as a website and as an offline app for Android. Public instance:
[andromeda-explorer.com](https://andromeda-explorer.com).

Andromeda-Explorer is a self-hosted platform built on
[OpenStreetMap](https://www.openstreetmap.org) and [BRouter](https://brouter.de).
The project consists of three parts:

1. **Website** (`www/`): tour library, route planner, navigator, TourPack
   editor and upload, all in plain HTML/CSS/JavaScript without a build step.
2. **Android app** (`app/`): offline vector maps, offline search, route
   planning with BRouter on the phone, navigation with voice announcements,
   recordings, TourPacks and tour discovery. Built with Capacitor and MapLibre.
3. **Server** (`services/`, `deploy/`): several Python services
   (standard library plus Pillow), a local BRouter instance and Caddy, plus the
   tooling that builds and distributes the offline map packages.

Tours are exchanged in an open single-file format, the **TourPack**
(`.tourpack`). The user interfaces are available in German and English; tours
stay in the language they were written in.

---

## Contents

- [Website](#website)
- [Android app](#android-app)
- [The TourPack format](#the-tourpack-format)
- [Offline map packages](#offline-map-packages)
- [Accounts](#accounts)
- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Services](#services)
- [How an uploaded tour gets published](#how-an-uploaded-tour-gets-published)
- [Security model](#security-model)
- [Use of OpenStreetMap services](#use-of-openstreetmap-services)
- [Running it yourself](#running-it-yourself)
- [Local development](#local-development)
- [Configuration](#configuration)
- [License and credits](#license-and-credits)

---

## Website

### Tour search (`index.html`)
- Full-text search over title, region, place and tags; filters for activity,
  length, difficulty, region, round trips and road-bike suitability.
- Search around the map centre or the current location.
- Results as cards and as markers on the map; overlapping tours are grouped
  and fanned out on tap.
- Tours can be bookmarked locally in the browser.
- Static, crawlable pages for every tour (`/tourpack/<id>/`), a tour list
  (`/touren/`) and a sitemap.

### Tour viewer (`tourpack-viewer.html`)
- Route with distance, ascent and descent, duration, difficulty ratings,
  region, Markdown description, waypoints with notes and photos.
- Way-type and surface statistics that highlight the matching sections on the
  map; elevation profile coloured by gradient.
- Directions to the start, GPX and TourPack download, print view.

### Route planner (`routing.html`)
- Activities hiking, running, trekking bike and road bike, each with its own
  BRouter profile (`services/profiles/*.brf`).
- Start, via and off-grid points; parameters for pace, maximum and preferred
  SAC grade and route preferences.
- GPX re-planning: a recorded track is snapped to the path network, with
  additional via points wherever the calculated route still deviates.
- GPX export with turn instructions in OsmAnd format; read-only share links.

### Navigator (`navigation.html`)
- Installable web app that follows the GPS position along a route, with turn
  notices, off-route and wrong-direction warnings and rerouting to the track.
- Viewed map tiles are cached for offline use.

### TourPack editor (`tourpack-editor.html`), upload and account
- Create or edit TourPacks: GPX import, basic data, region detection,
  difficulty ratings, tags, Markdown description, waypoints and photos.
- Uploading requires an account (`konto.html`, `upload.html`), see
  [Accounts](#accounts).

### Implementation
- **AndroMap** (`www/scripts/andromap.js`): a small map engine with a
  Leaflet-compatible API, map rotation and offline tile fallback.
- Raster tiles are loaded by the browser directly from the providers.
- i18n with German source strings and English phrase tables
  (`www/scripts/i18n.js`, `www/scripts/lang/`); dark mode.

---

## Android app

The app works without a network connection once the offline map for an area
is installed. Details, build instructions and the module overview are in
**[app/README.md](app/README.md)**.

- **Map:** offline vector map (Protomaps schema), hillshading and contour
  lines, hiking trails coloured by SAC scale, hiking, cycling and MTB routes
  with waymarks, points of interest, saved places.
- **Search:** places, peaks, huts, streets, addresses and points of interest
  from the offline search index; phrase queries in German and English such as
  “huts along the route” or “peaks above 2000 m near Schladming”. Online
  search via Nominatim only on explicit request.
- **Planning:** BRouter runs on the phone with the same profiles as the
  server; custom `.brf` profiles; planning along waymarked trails with a
  wizard; GPX import and re-planning; share links and plan files.
- **Navigation:** foreground service with GPS, turn and waypoint
  announcements (German and English), off-route warning, recalculation,
  detours; continues with the screen off.
- **Recordings:** background recording with statistics, speed-coloured track,
  GPX export and conversion into a TourPack.
- **Tours:** saved TourPacks, planned routes, and “Discover” for tours on a
  tour host, as a list or as lines on the map.
- **TourPack editor:** TourPacks from plans, routes, recordings or GPX files,
  with photos (re-encoded without metadata), waypoints and upload.
- **Data transfer:** export of tours, routes, recordings, places and settings
  into one file and import on another device, skipping existing entries.
- **Languages:** German and English, following the device language or chosen
  in the settings; integrated help and legal notes in both languages.

---

## The TourPack format

A `.tourpack` is a ZIP file with a fixed structure:

```
mimetype            application/vnd.andromedaexplorer+zip (first entry, stored)
manifest.json       id, title, creation date, format ("andromedaexplorer"), version
route.json          structured tour data: activity, stats, difficulty, location,
                    tags, waypoints, images, turn instructions, …
geometry.geojson    the route as GeoJSON (LineString / MultiLineString, with elevation)
description.md      Markdown description
media/images/…      photos (JPEG, PNG, WebP, GIF)
```

Only these entries are allowed; anything else is rejected on upload. Missing
fields are filled in when a file is opened, so older files stay valid.

---

## Offline map packages

The app downloads its maps in tiles of 5 × 5 degrees. One tile consists of:

| File | Content |
|---|---|
| `E15_N45.rd5` | BRouter routing segment |
| `E15_N45.map.pmtiles` | base map (Protomaps schema, built with Planetiler) |
| `E15_N45.terrain.pmtiles` | elevation data for hillshading, contours and profiles |
| `E15_N45.trails.pmtiles` | trails layer: SAC scale and path attributes, waymarked routes, points of interest |
| `E15_N45.search.tsv.gz`, `E15_N45.addr.bin` | offline search index and addresses |

For a server, the packages are built on a separate machine with
`services/map-builder.py` from Geofabrik extracts and uploaded via a
restricted rsync account; the server checks size and SHA-256 and publishes
them together with a manifest. See [docs/MAP-BUILDER.md](docs/MAP-BUILDER.md).

For areas that no server offers, `services/map-local.py` builds the packages
of selected tiles on your own computer (tiles chosen by name, coordinates or
on a map); the files are then added in the app under
*More → Settings → Advanced → Custom map segments*. See [docs/MAP-LOCAL.md](docs/MAP-LOCAL.md).

---

## Accounts

Uploading tours requires an account. An account consists only of a generated
name (for example `brave-otter-12`) and a secret key; there is no email
address, no password and no display name.

- The key has 16 characters including a check character and is stored only as
  an scrypt hash.
- Registration is protected by a proof-of-work challenge, a honeypot field and
  a limit of three new accounts per IP and day.
- Sessions use an `HttpOnly`, `Secure`, `SameSite=Strict` cookie on the
  website and a bearer token in the app. Further devices are connected with a
  short-lived eight-character code.
- A device signed in with the key alone is in a seven-day probation period.
- Tours of new accounts are reviewed before publication; accounts with five
  published tours publish directly. Admins can suspend accounts and roll back
  tours.

---

## Architecture

```
                   ┌──────────────────────────── one Linux server ────────────────────────────┐
                   │                                                                          │
 Browser / App ──▶ │ Caddy :443 ─┬─ /                        static website  /opt/andromeda/www  │
      HTTPS        │             │                                                            │
                   │             ├─ /brouter /profile/*  ─▶ geo-gateway :8080 ─▶ BRouter :17777  │
                   │             │  /nominatim/* /overpass │                 └─▶ Nominatim /      │
                   │             │                         │                     Overpass (cached)│
                   │             ├─ /search /lines         ─▶ tours-api :8081                     │
                   │             │  /thumbnail/* /tourpack/*    reads tours/published            │
                   │             │  /touren/ /sitemap.xml                                        │
                   │             ├─ /account/api/*         ─▶ tours-account :8086 (SQLite)        │
                   │             ├─ /upload                ─▶ tours-upload :8083 ─▶ tours/inbox   │
                   │             │                               tours-sanitizer (no network)    │
                   │             ├─ /admin*                ─▶ tours-admin :8082                   │
                   │             └─ /maps/*   (forward_auth: map-guard :8085)  offline packages   │
                   │                                                                          │
                   │  brouter-updater :8084 keeps the routing segments current                │
                   │  map-import / map-manifest publish uploaded map packages                 │
                   └──────────────────────────────────────────────────────────────────────────┘
```

- All services listen on `127.0.0.1` only; Caddy is the only component
  reachable from the internet and handles TLS.
- Services communicate through the file system where possible; for example,
  `tours-admin` touches `tours/published/.changed` and `tours-api` re-indexes.
  Internal account checks (`/internal/*`) are accepted only from local callers.

---

## Repository layout

```
www/                      static website (served as-is by Caddy)
  index.html              tour search
  routing.html            route planner
  navigation.html         navigator (PWA, service worker: tourpack-nav-sw.js)
  tourpack-viewer.html    tour viewer
  tourpack-editor.html    TourPack editor
  upload.html, konto.html upload and account
  hilfe.html              help (German/English)
  rechtliches.html        legal notes
  impressum.example.html  imprint template (the real impressum.html is not in the repo)
  scripts/                AndroMap, i18n, GPX, turn instructions, navigator modules …

app/                      Android app (Capacitor + MapLibre, offline BRouter), see app/README.md
  src/                    user interface (core/ and screens/)
  plugins/andromeda-native/  own Capacitor plugin (Java): BRouter, tiles, navigation service

services/                 server-side Python services (stdlib + Pillow)
  andromeda_lib.py        shared building blocks: paths, HTTP helpers, rate limits, validation
  geo-gateway.py          BRouter proxy with fair queue, custom profiles, Nominatim/Overpass proxy
  brouter-updater.py      weekly update of BRouter segment files
  tours-api.py            search index, tour files, thumbnails, preview lines, static pages
  tours-account.py        accounts, sessions, device linking
  tours-upload.py         upload endpoint (account required)
  tours-sanitizer.py      rewrites uploaded TourPacks (no network access)
  tours-admin.py          admin backend (password + TOTP), admin.html
  map-builder.py          builds offline map packages on a separate machine and uploads them
  map-local.py            builds map packages for chosen tiles locally (no server needed)
  map-packager.py         imports packages, writes the manifest
  map-guard.py            protects /maps/* against bulk downloads
  trails/                 Java tool for the trails layer
  profiles/               BRouter profiles (wandern, laufen, trekking, rennrad)

deploy/                   setup.sh, admin-init.sh, Caddyfile, systemd units, env template
docs/                     SERVER-SETUP.md, MAP-BUILDER.md, MAP-LOCAL.md
```

---

## Services

| Service | Port | Purpose |
|---|---|---|
| **geo-gateway** | 8080 | Forwards route requests to the local BRouter through a fair queue (never more concurrent requests than BRouter threads, one slot reserved for short routes, abandoned requests dropped). `POST /profile/prepare` creates a temporary profile copy with validated parameters. Proxies Nominatim (`/search`, `/reverse`) and Overpass with per-IP limits, global pacing, daily quotas and an SQLite cache. |
| **brouter-updater** | 8084 | Checks the installed `.rd5` files weekly with `If-Modified-Since`, downloads only changed ones, swaps them atomically while BRouter is idle and triggers a restart. Local only. |
| **tours-api** | 8081 | Indexes the published tours, answers searches, serves tour files and thumbnails, simplified preview lines for map views (`/lines`), static tour pages, the tour list and the sitemap. Read-only access to published tours. |
| **tours-account** | 8086 | Accounts, sessions and device linking (see [Accounts](#accounts)); SQLite database. |
| **tours-upload** | 8083 | Upload for signed-in accounts. Checks only the structure (ZIP, whitelist, sizes, mimetype, manifest, route), never opens an image; 30 MB per file, 1 GB inbox. Assigns the tour ID or confirms ownership for an update. |
| **tours-sanitizer** | – | Runs without network access. Re-serialises every JSON file, checks Markdown, decodes, rotates, scales and re-encodes every image without metadata. |
| **tours-admin** | 8082 | Admin backend: review, publish, reject, suspend, roll back (five versions), trash with 30-day retention, account management, automatic publication for established accounts. |
| **BRouter** | 17777 | Routing engine (Java), bound to `127.0.0.1`. |
| **map-packager** | – | `map-import` checks and publishes uploaded map packages, `map-manifest` rewrites the manifest when routing segments change. |
| **map-guard** | 8085 | Caddy `forward_auth` for `/maps/*`: per client at most 40 GB per 24 h and 240 requests per 10 minutes. |

---

## How an uploaded tour gets published

1. **tours-upload** asks **tours-account** whether the session is valid and
   whether the tour belongs to the account, then stores the file in
   `tours/inbox/` with a job file.
2. **tours-sanitizer** rewrites everything into `tours/staging/<job>/` and
   deletes the original upload.
3. Tours of new accounts wait for review in the admin interface; tours of
   established accounts are published automatically.
4. **tours-admin** copies the tour into `tours/published/<id>/` with read-only
   permissions, keeps the previous version and signals the change.
5. **tours-api** re-indexes; the tour appears in the search, gets a static page
   and is listed in the sitemap.

---

## Security model

The design assumes that the code is public and known to attackers.

- **One system user per service.** Each service can write only its own
  directories, enforced by file permissions and by systemd `ReadWritePaths`
  with `ProtectSystem=strict`.

  | Service | User | May write | Network |
  |---|---|---|---|
  | geo-gateway | andromeda-geo | `geo-cache/`, `brouter/profiles2/` | internet (OSM services) |
  | brouter-updater, BRouter | brouter | `brouter/` (updater only) | brouter.de / localhost |
  | tours-api | andromeda-tours | `tours-api/` | localhost |
  | tours-account | andromeda-account | `accounts/` | localhost |
  | tours-upload | andromeda-upload | `tours/inbox/`, `tours/jobs/` | localhost |
  | tours-sanitizer | andromeda-sanitizer | `tours/inbox/`, `jobs/`, `staging/` | none (`PrivateNetwork`) |
  | tours-admin | andromeda-admin | `tours/*` | localhost |
  | map-import / map-guard | andromeda-maps / andromeda-guard | `maps/` / own state | localhost |

- **systemd hardening** on every unit: `NoNewPrivileges`, empty capability
  set, `PrivateTmp`, `PrivateDevices`, `ProtectHome`, kernel and cgroup
  protection, `RestrictNamespaces`, `SystemCallFilter=@system-service`,
  `MemoryDenyWriteExecute` (except Java), IP allow-lists.
- **Untrusted images are only decoded by the sanitizer**, which has no
  network, cannot see published tours and runs with memory and CPU limits.
- **No secrets in the repository.** Admin credentials live in
  `/etc/andromeda/admin.json`, all data under `/var/lib/andromeda`; the
  imprint with personal data (`www/impressum.html`) is excluded as well.
- **Admin login:** PBKDF2-SHA256 plus TOTP, single-use codes, rate limits,
  strict session cookie, CSRF protection via required header and origin check.
- **Input validation:** strict whitelists for TourPack entries, IDs, file
  names, BRouter parameters and profile values; no path traversal by
  construction.
- **Rate limits** per client IP, taken from the last `X-Forwarded-For` entry
  set by Caddy.

---

## Use of OpenStreetMap services

The project relies on free community services and follows their usage
policies:

- [Nominatim](https://operations.osmfoundation.org/policies/nominatim/): at
  most one request per second in total, identifying `User-Agent`, 30-day
  cache, only `/search` and `/reverse`. The app queries it only on explicit
  request.
- [Overpass API](https://wiki.openstreetmap.org/wiki/Overpass_API): pacing,
  per-IP and global daily limits, 7-day cache; no bulk queries.
- Map data for the offline packages comes from
  [Geofabrik](https://download.geofabrik.de) extracts, updated incrementally.
- Website raster tiles are loaded by the browser directly from the providers.

If you deploy your own instance, set your own contact address
(`ANDROMEDA_CONTACT`, see [Configuration](#configuration)).

---

## Running it yourself

See **[docs/SERVER-SETUP.md](docs/SERVER-SETUP.md)** for a step-by-step guide
(Ubuntu 24.04), **[docs/MAP-BUILDER.md](docs/MAP-BUILDER.md)** for building
the offline map packages for a server and **[docs/MAP-LOCAL.md](docs/MAP-LOCAL.md)**
for building single tiles for your own phone.

Short version:

```bash
sudo git clone https://github.com/<you>/Andromeda-Explorer.git /opt/andromeda/app
sudo /opt/andromeda/app/deploy/setup.sh
# copy the BRouter standard profiles to profiles2 (see guide), then:
sudo /opt/andromeda/app/deploy/setup.sh
sudo /opt/andromeda/app/deploy/admin-init.sh
sudo cp /opt/andromeda/app/deploy/Caddyfile /etc/caddy/Caddyfile   # adjust domain
sudo rsync -a /opt/andromeda/app/www/ /opt/andromeda/www/
sudo systemctl enable --now brouter brouter-restart.path geo-gateway brouter-updater \
     tours-api tours-account tours-upload tours-sanitizer tours-admin map-guard
```

**Requirements:** Ubuntu 24.04 or another systemd distribution with
Python ≥ 3.10, Pillow and OpenJDK 21; about 4 GB RAM for BRouter with
three threads; disk space for routing segments and map packages; a domain.

The Android app is built with Node.js, Capacitor and Android Studio; see
[app/README.md](app/README.md).

---

## Local development

The website detects `localhost` / `file://` and then talks to the services
directly:

```bash
# website
cd www && python3 -m http.server 8000

# services (separate terminals), data in a temporary directory
export ANDROMEDA_DATA=/tmp/andromeda-data ANDROMEDA_ORIGIN=http://localhost:8000
python3 services/tours-api.py
python3 services/tours-account.py
python3 services/geo-gateway.py      # needs a BRouter on 127.0.0.1:17777 for routing
```

After changes to the navigator or viewer, bump `CACHE_NAME` in
`www/tourpack-nav-sw.js` so installed clients pick up the new files.

---

## Configuration

Optional settings live in `/etc/andromeda/andromeda.env`
(template: [`deploy/andromeda.env.example`](deploy/andromeda.env.example)):

| Variable | Default | Meaning |
|---|---|---|
| `ANDROMEDA_ORIGIN` | `https://andromeda-explorer.com` | public URL (CORS, links in generated pages, sitemap) |
| `ANDROMEDA_CONTACT` | project address | contact in the `User-Agent` for Nominatim/Overpass; **change this for your own instance** |
| `ANDROMEDA_DATA` | `/var/lib/andromeda` | data directory |
| `ANDROMEDA_CONFIG_DIR` | `/etc/andromeda` | directory of `admin.json` |
| `ANDROMEDA_TRUST_PROXY` | `1` | take the client IP from `X-Forwarded-For` (behind Caddy) |
| `ANDROMEDA_BROUTER_THREADS` | `3` | concurrent BRouter calculations; must match `brouter.service` |
| `ANDROMEDA_MAPGUARD_DAY_GB`, `ANDROMEDA_MAPGUARD_REQ_10MIN` | `40`, `240` | download limits for offline maps |

---

## License and credits

Andromeda-Explorer is free software under the
**GNU General Public License v3.0**; see [LICENSE](LICENSE). Published
TourPacks are licensed under CC BY-SA 4.0.

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL), extracts from [Geofabrik](https://www.geofabrik.de)
- Routing: [BRouter](https://github.com/abrensch/brouter) by Arndt Brenschede and contributors (MIT), v1.7.9 included as source in `third_party/brouter/`
- Base map schema and style: [Protomaps](https://protomaps.com), built with [Planetiler](https://github.com/onthegomap/planetiler)
- Elevation data: [Mapterhorn](https://mapterhorn.com) and its sources
- Map display in the app: [MapLibre GL JS](https://maplibre.org) (BSD-3-Clause), [PMTiles](https://github.com/protomaps/PMTiles)
- App framework: [Capacitor](https://capacitorjs.com) (MIT)
- Geocoding: [Nominatim](https://nominatim.org); POI search on the website: [Overpass API](https://overpass-api.de)
- Website raster maps: OpenStreetMap, [OpenTopoMap](https://opentopomap.org), [CyclOSM](https://www.cyclosm.org); route overlays: [Waymarked Trails](https://waymarkedtrails.org), each under their own terms
