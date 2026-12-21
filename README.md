# Andromeda-Explorer

Andromeda-Explorer is a system for planning, navigating and documenting hiking,
cycling and running tours on the basis of [OpenStreetMap](https://www.openstreetmap.org)
data. It comprises an Android application that operates without a network
connection, a website with a tour library and a route planner, and an open
file format for the exchange of tours, the TourPack. Routing is performed by
[BRouter](https://brouter.de) in all components. A public instance is
operated at [andromeda-explorer.com](https://andromeda-explorer.com).

All user interfaces are available in German and English. Tours retain the
language in which they were written.

## Contents

- [Android application](#android-application)
- [Website](#website)
- [The TourPack format](#the-tourpack-format)
- [Repository layout](#repository-layout)
- [Further documentation](#further-documentation)
- [License and credits](#license-and-credits)

---

## Android application

The application performs map display, search, route planning, navigation
and recording entirely on the device. Once the map data for a region has
been installed, these functions require no network connection. Network
access is used only for the download of map data, for the exchange of tours
with a tour host and for functions that are explicitly requested, such as the
online place search.

A detailed description of the functions and of the source code, as well as
build and test instructions, is given in [app/README.md](app/README.md).

### Map data

Map data is distributed in tiles of 5 × 5 degrees, named after their
south-west corner (`E15_N45` covers 15° to 20° E and 45° to 50° N). Each tile
consists of independent files, so that individual components can be
installed, updated or omitted separately:

| File | Content | Used for |
|---|---|---|
| `E15_N45.rd5` | BRouter routing segment | route planning, navigation |
| `E15_N45.map.pmtiles` | vector base map (Protomaps schema) | map display |
| `E15_N45.terrain.pmtiles` | elevation model (Terrarium encoding) | hillshading, contour lines, elevation profiles |
| `E15_N45.trails.pmtiles` | trails layer: SAC scale and path attributes, waymarked routes, points of interest | trail and route display, symbols |
| `E15_N45.search.tsv.gz` | search index | offline search |
| `E15_N45.addr.bin` | house numbers, grouped by street | address search |

The files are obtained from a map catalogue (`manifest.json`), verified by
SHA-256 and stored in the application's storage.
For regions not offered by the map server, the same files can be produced on a
personal computer (see [docs/MAP-LOCAL.md](docs/MAP-LOCAL.md)) and added in the
application under *More → Settings → Advanced → Custom map segments*.

Outside installed tiles, the application only shows a coarse overview map with
countries, national borders and country names. It is shipped with the
application (`app/vendor/overview/`, derived from Natural Earth 1:110 million,
public domain) and needs no download.

### Map display

The map is rendered with [MapLibre GL JS](https://maplibre.org) directly from
the PMTiles archives. Hillshading and contour lines are computed on the device
from the elevation model. The trails layer is generated during the map build
from the BRouter segment and from OpenStreetMap route relations. It contains
paths classified by SAC scale (T1 to T6), via ferratas, hiking, cycling and
mountain bike routes with number and waymark symbol (`osmc:symbol`), as well
as points of interest in about seventy categories. The visibility of
individual categories and layers can be configured. A night mode is also available.

Symbols in the application and on the website come from the font
`ae-emoji.ttf` instead of the system emoji font, so they look the same on every
device and do not change with system updates. The font is built from Noto Emoji
in the flat 2D style and from own symbols with `deploy/build-symbols.py`, see
[symbols/README.md](symbols/README.md).

| <img src="www/images/app/sac-scale.jpg" width="220" alt="Paths coloured by SAC scale"> | <img src="www/images/app/waymarked-routes.jpg" width="220" alt="Waymarked routes with symbols"> | <img src="www/images/app/night-mode.jpg" width="220" alt="Night mode"> |
| :---: | :---: | :---: |
| Paths coloured by SAC scale | Waymarked routes with symbols | Night mode |

### Search

The search index of each tile contains places, peaks, huts, lakes, passes,
streets and all points of interest, house numbers are stored separately and
read on demand. Besides names, the search
interprets structured queries in German and English, consisting of a
category, an optional place or reference and optional constraints, for
example *Hütten entlang der Route*, *nearest pharmacy*, *peaks above 2000 m
near Gloggnitz* or *cemetery in the map view* (`app/src/core/query.js`).
Category searches refer either to the current position, to the visible map
area or to a corridor along the active route, whose width is configurable.
An online place search via Nominatim is available but only performed on explicit request.

| <img src="www/images/app/search-along-route.jpg" width="220" alt="Category search along the route"> | <img src="www/images/app/search-along-route-map.jpg" width="220" alt="Results on the map"> |
| :---: | :---: |
| Category search along the route | Results on the map |

### Route planning

BRouter 1.7.9 is compiled from source (`third_party/brouter`) into the
application and calculates routes on the device with the same profiles as the
server: hiking, running, trekking bike and road bike (`services/profiles/`).
Custom BRouter profiles (`.brf`) can be added. Profile parameters such as
pace, maximum and preferred SAC grade and route preferences are set per plan
or as defaults.

Waypoints are set on the map, via points are inserted at the position of least
detour. No-go areas, defined as circles or polygons, exclude regions from
routing, for example a closed path. Recorded tracks (GPX) can be re-planned to match the OpenStreetMap path network.
Plans can be saved, exported as GPX with turn
instructions, shared as plan files including all parameters and no-go
areas, or shared as links to the Andromeda-Explorer website.

Every route is evaluated by an elevation profile coloured by gradient and by
a breakdown of length by path type, surface and SAC scale. Selecting a
category highlights the corresponding sections on the map.

| <img src="www/images/app/plan-hiking.jpg" width="220" alt="Planned hike"> | <img src="www/images/app/parameters-hiking.jpg" width="220" alt="Parameters for hiking"> | <img src="www/images/app/parameters-cycling.jpg" width="220" alt="Parameters for cycling"> |
| :---: | :---: | :---: |
| Planned hike | Parameters for hiking | Parameters for cycling |

| <img src="www/images/app/elevation-profile.jpg" width="220" alt="Elevation profile"> | <img src="www/images/app/paths-surface.jpg" width="220" alt="Paths, surfaces and SAC scale"> |
| :---: | :---: |
| Elevation profile | Paths, surfaces and SAC scale |

### Navigation

Navigation runs in an Android foreground service and gives turn instructions,
off-route and wrong-direction warnings, waypoint notices and proximity alerts
by voice in German or English, also with the screen switched off. On
deviation, the route can be recalculated or the way back to the route can be
planned. A detour to a selected point can be inserted.

If the route is not reached at the start, the application offers navigation
to the start, navigation to the nearest point of the route, or walking or
riding to the route start without navigation. Without navigation, guidance
begins as soon as the route is reached. The start point of a tour can also be
passed to another navigation app such as OsmAnd or Google Maps.

GPX tracks can be navigated directly in either direction. Turn instructions
contained in the file are used, otherwise they are calculated from the course of
the track. GPX files, TourPacks, plan files and links of the website can be
opened from other applications or pasted under *More → Open link*.

*Check if up to date* in the menu of an opened tour re-plans the tour on the
installed offline map and reports deviations of the course, closed or private
ways, changed SAC grades and differences in length and ascent. Before
navigating a tour older than one year, the check is offered.

### Recordings

Recording of activities is available. Evaluation comprises distance, time, speed,
ascent and descent and an elevation profile. Recordings can be exported as
GPX, re-planned on the OpenStreetMap path network or converted into a TourPack.

### Tours and tour hosts

TourPacks are opened from files or received through the Android sharing
function and are checked in the same way as on the server before they are
stored. The application contains an editor that creates TourPacks from plans,
recordings or GPX files, with description, difficulty ratings, waypoints and
photos.

A tour host is a server that provides tour search and accepts uploads. The
application searches the selected tour host by name, place, activity and
length, shows results as a list or on the map and downloads tours including
all images. Uploading requires an account, which consists only of a generated
name and a secret key. Further tour hosts with a compatible interface can be
added in the settings.

### Local data and privacy

Tours, routes, recordings, saved places, profiles and settings are stored
only on the device. They can be exported into a single file and imported on
another device. The application contains no
advertising, no analytics and no third-party libraries that transmit data.
Network connections are made only to the map catalogue, to the selected tour
host and to the server for explicitly requested place searches and update
checks. The application never checks for updates on its own; it offers a check
every 30 days, which can be turned off.

---

## Website

The website (`www/`) consists of static HTML, CSS and JavaScript without a
build step.

- **Tour library** (`index.html`): search over title, region, place and tags,
  filters for activity, length, difficulty, season and round trips. Every
  published tour also has a static page (`/tourpack/<id>/`).
- **Tour viewer** (`tourpack-viewer.html`): route, key figures, description,
  waypoints, photos, elevation profile, GPX and TourPack download, print view.
- **Route planner** (`routing.html`): the same profiles and parameters as the
  application, no-go areas, GPX re-planning and export, share links.
- **Navigator** (`navigation.html`): an installable web application with turn
  notices and deviation warnings.
- **TourPack editor, upload and account** (`tourpack-editor.html`,
  `upload.html`, `konto.html`).
- **Application page** (`app.html`): description and download of the Android
  application.

---

## The TourPack format

A TourPack (`.tourpack`, media type `application/vnd.andromedaexplorer+zip`)
is a ZIP archive with a fixed set of entries:

```
mimetype            application/vnd.andromedaexplorer+zip (first entry, stored uncompressed)
manifest.json       format, version, id, title, creation and modification date, generator
route.json          structured tour data (see below)
geometry.geojson    route geometry
description.md      description in Markdown (optional)
media/images/…      photos: JPEG, PNG, WebP or GIF
```

Entries outside this set are rejected. Coordinates in arrays follow the
GeoJSON convention `[longitude, latitude, elevation]`, both in
`geometry.geojson` (a `LineString` or `MultiLineString` with elevation) and in
`route.json` (`center_coord`). Waypoints are stored as objects with named
fields `lat` and `lon`.

`route.json` contains, among others:

| Field | Content |
|---|---|
| `type` | activity: `hiking`, `cycling` or `running` |
| `title`, `tags` | title and keywords |
| `stats` | `distance_m`, `ascent_m`, `descent_m`, `duration_h`, `duration_min` |
| `difficulty` | free text and ratings from 1 to 5 for `overall`, `technique` and `condition` |
| `location` | `start`, `center` and `end`, each with country, region, district, municipality and place |
| `roadbike` | road-bike suitability of cycling tours |
| `months` | recommended months 1 to 12 (optional, a recommendation only, missing means no information) |
| `waypoints` | name, position, elevation, note and images |
| `images` | general images with captions |
| `turn_instructions` | turn instructions referring to point indices of the geometry |

Missing fields are completed when a file is opened, so that files created by
earlier versions remain valid. Published TourPacks on the Andromeda-Explorer website are licensed under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

---

## Repository layout

```
app/          Android application (Capacitor, MapLibre, BRouter), see app/README.md
www/          website (static files)
services/     server services in Python, map build tools, BRouter profiles,
              Java tool for the trails layer (services/trails/)
deploy/       installation scripts, systemd units, Caddy configuration,
              build script for the symbol font
symbols/      symbols (Noto Emoji and own symbols) for the font ae-emoji.ttf
docs/         documentation for operating a server and building map data
third_party/  BRouter source code (MIT)
```

---

## Further documentation

| Document | Subject |
|---|---|
| [app/README.md](app/README.md) | building and testing the Android application |
| [docs/MAP-LOCAL.md](docs/MAP-LOCAL.md) | building map tiles on a personal computer and installing them on a phone |
| [docs/SERVER-SETUP.md](docs/SERVER-SETUP.md) | operating an own tour host: architecture, services, security model, installation |
| [docs/MAP-BUILDER.md](docs/MAP-BUILDER.md) | building the map packages for a server on a separate machine |

---

## License and credits

Andromeda-Explorer is free software under the GNU General Public License
v3.0, see [LICENSE](LICENSE).

The GPL covers the source code. It does not cover the use of the server
infrastructure at andromeda-explorer.com (map packages, routing, tours,
accounts). These services may be used by the official application and by
non-commercial projects and forks. Any other use, in particular commercial
distribution of the application or of a fork that relies on these services,
requires prior permission. Operating an own server is described in
[docs/SERVER-SETUP.md](docs/SERVER-SETUP.md) and
[docs/MAP-BUILDER.md](docs/MAP-BUILDER.md).

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL), extracts from [Geofabrik](https://www.geofabrik.de)
- Routing: [BRouter](https://github.com/abrensch/brouter) by Arndt Brenschede and contributors (MIT), version 1.7.9 included as source in `third_party/brouter/`
- Base map schema and style: [Protomaps](https://protomaps.com), built with [Planetiler](https://github.com/onthegomap/planetiler)
- Elevation data: [Mapterhorn](https://mapterhorn.com) and its sources
- Overview map in the application: [Natural Earth](https://www.naturalearthdata.com) (public domain)
- Map display: [MapLibre GL JS](https://maplibre.org) (BSD-3-Clause), [PMTiles](https://github.com/protomaps/PMTiles)
- Application framework: [Capacitor](https://capacitorjs.com) (MIT)
- Symbols: [Noto Emoji](https://github.com/googlefonts/noto-emoji) by Google (Apache License 2.0) and own symbols (Apache License 2.0), combined into the font `ae-emoji.ttf`, see [symbols/README.md](symbols/README.md)
- Geocoding: [Nominatim](https://nominatim.org), points of interest on the website: [Overpass API](https://overpass-api.de)
- Raster maps on the website: OpenStreetMap, [OpenTopoMap](https://opentopomap.org), [CyclOSM](https://www.cyclosm.org), route overlays: [Waymarked Trails](https://waymarkedtrails.org), each under their own terms