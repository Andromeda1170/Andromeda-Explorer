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

Build instructions and a description of the source modules are given in
[app/README.md](app/README.md).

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
SHA-256 and stored in the application's storage. Downloads can be resumed.
For regions not offered by a server, the same files can be produced on a
personal computer (see [docs/MAP-LOCAL.md](docs/MAP-LOCAL.md)) and added in the
application under *More → Settings → Advanced → Custom map segments*.

Outside installed tiles, the application shows a coarse overview map with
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
individual categories and layers can be configured. Places of worship carry the symbol of
their religion. A night mode inverts the
map by means of a colour filter, while symbols, waymarks and trail colours are
precompensated so that they retain their daytime appearance.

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
read on demand. Indexes are parsed incrementally so that the interface
remains responsive while large files are loaded. Besides names, the search
interprets structured queries in German and English, consisting of a
category, an optional place or reference and optional constraints, for
example *Hütten entlang der Route*, *nearest pharmacy*, *peaks above 2000 m
near Schladming* or *cemetery in the map view* (`app/src/core/query.js`).
Category searches refer either to the current position, to the visible map
area or to a corridor along the active route, whose width is configurable.
An online place search via Nominatim is performed only on explicit request.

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

In the hiking and running profiles, poorly visible paths (`trail_visibility`
bad, horrible, no) raise the estimated SAC grade to T4, T5 and T6 and are
therefore excluded at the default limit of T3. The option *Allow poorly visible
paths* (`allow_poor_visibility`, off by default, in the app and on the
website) leaves the grade unchanged and adds a surcharge instead (0.3, 0.6,
1.0 on the cost factor; informal paths 2.0 instead of 40). A tagged `sac_scale`
above the limit still excludes a path.

Points are set on the map, via points are inserted at the position of least
detour. No-go areas, defined as circles or polygons, exclude regions from
routing, for example a closed path. They are passed to BRouter as absolute
restrictions, stored with the plan and applied to recalculations during
navigation as well. A no-go area containing a point of the route is ignored
by BRouter, which the planner indicates. Recorded tracks (GPX) can be re-planned on the path network: the
planner places additional via points wherever the calculated route deviates
from the track. The same procedure is used for planning along waymarked
routes, whose course is read from the trails layer (`core/routechain.js`,
`core/routefollow.js`). Plans can be saved, exported as GPX with turn
instructions, shared as plan files including all parameters and no-go
areas, or shared as links to the website, which carry the no-go areas as
well. The route planner of the website edits no-go areas in the same format,
so plan files and links can be exchanged in both directions.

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

Navigation runs in an Android foreground service. Position filtering, turn
instructions, off-route and wrong-direction detection, waypoint notices and
proximity alerts are computed in the native part of the application
(`NavGuidance.java`), so that announcements are issued on time with the screen
switched off. Voice output uses the Android text-to-speech system in German or
English. On deviation, the route can be recalculated, the shortest way back to
the route can be planned, or a detour to a selected point can be inserted.

If the first accurate position is more than 50 m from the route, a dialog
offers navigation to the start, navigation to the nearest point of the route
(shown only if it saves at least 30 % or 500 m of approach, with the skipped
distance), or walking or riding to the route start without navigation. Both approaches are calculated in advance,
the selected one is previewed on the map, and the length of an approach that
runs along the route is stated. Navigation to the start is preselected up to
3 km (on foot) or 10 km (cycling) straight-line distance, the approach without
navigation beyond that. Above 30 km, no approach is calculated. A further button hands the
start point to another navigation app. Without navigation to the start, guidance
(including the native service) waits without warnings and starts after two
consecutive fixes within 30 m of the route at less than 25 km/h, so that
crossing the route by car does not start it. During an approach or a detour,
the route is not used for progress, waypoint notices or off-route warnings.
On arrival, progress is set to the start, the join point or the point where
the route was left.

On screen, the position marker and the map glide between GPS fixes: each fix
starts a linear movement from the displayed position to the new one, lasting
as long as the interval since the previous fix, and the map is moved with the
marker in every frame (at most about 30 per second, only while moving). When
cycling, the marker is placed on the route line within 15 m of the route and
points along it, which removes lateral GPS jitter, except within 40 m of a turn.
On foot, the marker always shows the measured position, so that the path
actually taken at a junction or an inconspicuous branch remains visible.
Heading and map rotation are smoothed. Jumps
of more than 150 m and the power-saving mode use the previous direct
positioning.

GPX tracks can be navigated without re-planning, in either direction. Turn
instructions contained in the file (a `<rte>` in OsmAnd format, as written by
the planner's GPX export) are used directly. Otherwise turns are derived from
the geometry of the track, which is less reliable, since bends in a path may
be reported as turns and junctions without a bend are missed. Tracks with
large gaps between consecutive points are flagged, because the line between
them does not follow any path. GPX files, TourPacks and plan files opened
from other applications through the Android sharing function are recognised
by their content. For GPX files, a choice between re-planning in the planner
and direct navigation is offered. Links of the website can be pasted under
*More → Open link*: route planner links (`routing.html?r=…`) open the route
with profile, parameters and waypoints in the planner, tour links
(`/tourpack/<id>/` or `tourpack-viewer.html?open=<id>`) open the tour, provided
it comes from a known tour host.

*Check if up to date* in the menu of an opened tour re-plans the tour with
BRouter on the installed offline map and compares the result with the
original (`app/src/core/tourcheck.js`). The check route uses waypoints derived
from the track as in GPX re-planning, allows all paths up to T6 and disables
all preferences. Sections drawn as straight lines in the original plan are kept
and not checked. Reported are deviations of the course (more than 40 m on foot,
50 m by bike, over at least 120 m), closed, private, abandoned or planned ways
and construction on the check route, SAC grading changes compared with the
tour's way attributes, and differences in length (10 %, 500 m) and ascent
(15 %, 100 m). Findings are shown in a list, in the tour panel and as numbered
markers and lines on the map. Nothing is stored. The result is only as current
as the OpenStreetMap data of the installed map tiles, whose build date is
displayed. Before navigating a tour older than one year (date of last change,
otherwise creation), the check is offered. This can be turned off in the
settings.

### Recordings

Recordings share the background service with navigation and continue with
the screen switched off. A recording can be paused and resumed as a new
segment and is recovered after an interruption of the application. Evaluation
comprises distance, total and moving time, average and maximum speed, ascent
and descent, an elevation profile and a track coloured by speed. Recordings
can be exported as GPX, re-planned on the path network or converted into a
TourPack.

### Tours and tour hosts

TourPacks are opened from files or received through the Android sharing
function. Before they are stored, they are checked in the same way as on the
server: only permitted entries, limited sizes, images decoded and re-encoded
without metadata. The application contains an editor that creates TourPacks
from plans, routes, recordings or GPX files, including description,
difficulty ratings, waypoints and photos.

A tour host is a server that provides tour search and accepts uploads. The
application searches the selected tour host by name, place, radius, activity,
length and round trips, displays results as a list or as lines on the map and
downloads tours including all images. Uploading requires an account, which
consists only of a generated name and a secret key. Further tour hosts with a
compatible interface can be added in the settings.

### Local data and privacy

Tours, routes, recordings, saved places, profiles and settings are stored
exclusively on the device. They can be exported into a single file and imported
on another device, entries already present are skipped and the account is
never included. The application contains no advertising, no analytics and no
third-party libraries that transmit data. Network connections are made only to
the map catalogue, to the selected tour host and to the server for explicitly
requested place searches.

---

## Website

The website (`www/`) consists of static HTML, CSS and JavaScript without a
build step and is served together with a set of local services.

- **Tour library** (`index.html`): full-text search over title, region, place
  and tags, filters for activity, length, difficulty, region, round trips and
  road-bike suitability, search around the map centre or the current position.
  Every published tour additionally receives a static page (`/tourpack/<id>/`).
- **Tour viewer** (`tourpack-viewer.html`): route, key figures, difficulty
  ratings, description, waypoints and photos, path type and surface statistics
  linked to the map, elevation profile coloured by gradient, GPX and TourPack
  download, print view.
- **Route planner** (`routing.html`): the same activities and profiles as the
  application, parameters for pace, SAC grade and route preferences, GPX
  re-planning, GPX export with turn instructions in OsmAnd format and
  read-only share links.
- **Navigator** (`navigation.html`): an installable web application that
  follows the position along a route with turn notices, deviation warnings and
  rerouting, caching viewed map tiles for limited offline use.
- **TourPack editor, upload and account** (`tourpack-editor.html`,
  `upload.html`, `konto.html`).
- **Application page** (`app.html`): description of the Android application
  with screenshots, intended for the download of the installation file.

Raster maps are loaded by the browser directly from the respective providers.
The map engine (`www/scripts/andromap.js`) offers a Leaflet-compatible
interface with map rotation. German source strings are translated through
phrase tables (`www/scripts/i18n.js`, `www/scripts/lang/`), which the
application uses as well.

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
| `months` | recommended months 1 to 12 (optional, a recommendation only; missing means no information) |
| `waypoints` | name, position, elevation, note and images |
| `images` | general images with captions |
| `turn_instructions` | turn instructions referring to point indices of the geometry |

Missing fields are completed when a file is opened, so that files created by
earlier versions remain valid. The limits applied on upload are 100 MB per
TourPack, 150 MB uncompressed, 500 entries, 4 MB for the metadata and 25 MB per
image. Published TourPacks are licensed under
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
