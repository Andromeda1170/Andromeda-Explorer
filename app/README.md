# Andromeda-Explorer for Android

Source code of the Android application and a detailed description of how it
works. An overview of the whole project is given in the
[main README](../README.md). The current version number is set in
`package.json`.

## Contents

- [Overview](#overview)
- [Map packages](#map-packages)
- [Map display](#map-display)
- [Search](#search)
- [Route planning](#route-planning)
- [Navigation](#navigation)
- [Checking a tour](#checking-a-tour)
- [Recordings](#recordings)
- [Tours and tour hosts](#tours-and-tour-hosts)
- [Saved places](#saved-places)
- [Settings, data and privacy](#settings-data-and-privacy)
- [Structure](#structure)
- [Building](#building)
- [Release build](#release-build)
- [Testing](#testing)
- [Diagnosis](#diagnosis)
- [Testing BRouter without the application](#testing-brouter-without-the-application)

## Overview

The application is a Capacitor application. The user interface is written in
HTML, CSS and JavaScript (`src/`), built with Vite and shown in the Android
WebView. Everything that needs the Android system, such as reading large
files, downloads, BRouter, location in the background and speech output, is
contained in the native plugin `plugins/andromeda-native`.

The interface consists of five sections in the bottom bar: Map, Tours, Plan,
Recordings and More (`src/main.js`). Map and Plan share one MapLibre map, the
other sections are screens above it. The back button of Android closes sheets
and screens in the order in which they were opened.

All functions apart from downloads, tour exchange and the online place search
work without a network connection. Location is taken only from the satellite
receiver by default. The fused location provider of Android 12 and later (GPS
with Wi-Fi, mobile network and sensors) can be selected in the settings. The
application does not use Google Play services (`core/location.js`).

The interface is available in German and English (setting *Language*: device
language, German or English). German source strings are translated through
the phrase tables of the website (`www/scripts/i18n.js`) and the application's
own table (`src/lang/en-app.js`). Help and legal notes are written in both
languages (`screens/help.js`).

## Map packages

Map data is distributed in tiles of 5 × 5 degrees, named after their
south-west corner (`E15_N45` covers 15° to 20° E and 45° to 50° N). A
package consists of independent files:

| File | Content | Used for |
|---|---|---|
| `E15_N45.rd5` | BRouter routing segment | route planning, navigation |
| `E15_N45.map.pmtiles` | vector base map (Protomaps schema, up to zoom 14) | map display |
| `E15_N45.terrain.pmtiles` | elevation model (Terrarium encoding, up to zoom 12) | hillshading, contour lines, elevation profiles |
| `E15_N45.trails.pmtiles` | trails layer: paths with SAC scale and attributes, waymarked routes, points of interest | trail and route display, symbols |
| `E15_N45.search.tsv.gz` | search index | offline search |
| `E15_N45.addr.bin` | house numbers, grouped by street | address search |

In addition, `lookups.dat` is loaded once for BRouter. The map catalogue
(`manifest.json`) lists all packages with size, build date and SHA-256 checksum
(`core/packages.js`). *More → Offline maps* shows a world map with the grid of
available packages (`screens/tiles.js`). Selecting a tile shows size and build
date, a download fetches all files of the package. Downloads run in a
foreground service and continue while the application is minimised or the
screen is off (`core/awake.js`). Every file is verified against its checksum
before it is used. A notice on the map indicates when a newer base map is
available.

Files are stored in the application's storage:

```
brouter/segments4/<name>.rd5
brouter/profiles2/lookups.dat
maps/<name>.map.pmtiles, .terrain.pmtiles, .trails.pmtiles, .search.tsv.gz, .addr.bin
```

Packages for regions not offered by the map server can be built on a personal
computer (see [docs/MAP-LOCAL.md](../docs/MAP-LOCAL.md)) and added under
*More → Settings → Advanced → Custom map segments* (`core/segments.js`). They
are stored in the same place and used in the same way. The map source can be
replaced by another catalogue address in the advanced settings.

On first start without an installed package, the application determines the
tile of the current position and offers its download (`screens/firstrun.js`).
Outside installed tiles, only a coarse overview map with land areas, national
borders and country names is shown. It is shipped with the application
(`vendor/overview/`, derived from Natural Earth 1:110 million) and needs no
download.

## Map display

The map is rendered with [MapLibre GL JS](https://maplibre.org)
(`core/offlinemap.js`). Instead of one source per package, there is one
protocol per kind of data:

```
aemap://{z}/{x}/{y}      vector base map
aeterrain://{z}/{x}/{y}  elevation data, used for hillshading
aetrails://{z}/{x}/{y}   trails layer: "trails", "routes", "pois"
aecontour://{z}/{x}/{y}  contour lines, computed on the device
```

For every requested tile, the installed package covering it is looked up and
the tile is read from the PMTiles file through the native plugin. At low zoom
levels, a tile can extend over several packages. The vector tiles of all
packages involved are then merged into one (`core/mvtmerge.js`), so that no
edges appear at package borders.

**Base map.** The Protomaps style is used with adjusted colours for nature
areas and protected areas, own national and state borders and Latin names. The
points of interest of the base map are not shown. Fonts and sprites are part
of the application (`vendor/basemaps-assets`).

**Hillshading and contour lines.** Hillshading is computed by MapLibre from
the elevation data. Contour lines are computed on the device for zoom 11 to 14
(`core/contours.js`): a grid is sampled bilinearly from the elevation tiles
(above zoom 12 the tile of zoom 12 is enlarged), the lines are derived with
marching squares and encoded as vector tiles (`core/mvt.js`). Neighbouring
tiles sample the same points at their edges, so the lines join without gaps.
Index contours are labelled.

**Trails layer.** It is generated during the map build from the BRouter
segment and from OpenStreetMap route relations
(`services/trails/`). It contains:

- paths coloured by SAC scale (T1 to T6), via ferratas, poorly visible paths
  and poor tracks, from zoom 11 or 13 depending on importance,
- hiking, cycling and mountain bike routes with number, name and waymark
  symbol. Waymarks (`osmc:symbol`) are drawn on the device (`core/osmc.js`),
  for example red-white-red bars or a blue dot. Route lines are coloured by
  importance (international, national, regional, local) or by the colour of
  the waymark,
- points of interest in about seventy categories in groups (water, food and
  shopping, accommodation, outdoors, health, transport, sights, sport and
  others), with fee and maximum parking time for car parks and toilets,
  speciality of doctors and religion of places of worship (`core/poicats.js`).

The layer menu (`screens/layers.js`) switches hillshading, contour lines,
trails, the three kinds of routes, points of interest, house numbers (from
zoom 17) and saved places on and off. Every category of points of interest can
be hidden individually. Categories with very many points (for example benches)
are hidden by default.

**Symbols.** Map symbols of points of interest are drawn on the device: a
white circle with a ring in the colour of the category group and the symbol in
the middle, with small badges for fee, parking time and general practitioners.
Places of worship show the symbol of their religion. All symbols, also in
lists and texts, come from the font `ae-emoji.ttf` instead of the system emoji
font. It is built from Noto Emoji in the flat 2D style and from own symbols
(see [symbols/README.md](../symbols/README.md)), so the symbols look the same on
every device and do not change with Android updates.

**Information on the map.** Tapping the map shows the point of interest, the
routes and the path attributes at this place (`screens/mapinfo.js`): SAC scale,
visibility, surface, width and access, for routes number, name, network and
waymark. Opening hours from OpenStreetMap are shown in readable form
(`core/openinghours.js`). No statement about being currently open is made,
since the data are too uncertain. A long press on the map, a search result
or a saved place opens a sheet with *Route from here*, *Route to here* and
*Save*. During navigation, the sheet offers a detour to the place and a
proximity alert instead of planning.

**Position and orientation.** The position marker shows the GPS position with
accuracy circle and heading. A long press on the position button makes the map
follow the position, optionally rotated by the compass or, when moving, by the
direction of movement (`core/mapfollow.js`). Moving the map by hand ends this.
The compass can be calibrated in the settings (`core/compass.js`).

**Day and night.** The display mode is day, night or automatic
(`core/theme.js`). Night uses a dark interface and darkens the map by a colour
filter on the map area. Symbols, waymarks and trail colours are
precompensated, so that they keep their daytime appearance under the filter.
The automatic mode switches when the sun at the own position (otherwise the
map centre) is more than 4° below the horizon and checks this every minute.

## Search

The search index of each tile is a gzip-compressed text file with one line
per entry (`core/search.js`):

```
name TAB other names (|) TAB kind TAB longitude TAB latitude TAB elevation TAB place TAB rank [TAB extra]
```

It contains places, peaks, saddles, huts, lakes, valleys, glaciers, streets,
waymarked routes and all points of interest. The extra column holds fee and
parking time, the speciality of doctors, the religion of places of worship or
the location of the house numbers of a street. The index of a tile is loaded
at the first search, read incrementally so that the interface remains
responsive, and kept in memory column by column. Repeated texts such as
place names are stored once.

**Name search.** All words of the input have to occur as beginnings of words in
the name, other names or place. Umlauts and accents are folded. Results are
ordered by match quality, rank and distance. House numbers are stored per
street in `<tile>.addr.bin` as separate gzip blocks. Only the block of the
street found is read (`Tiles.readRange`), so an address such as *Hauptplatz 1
Hartberg* is found without loading all house numbers.

**Structured queries.** The search interprets queries in German and English,
consisting of a category, an optional reference and optional constraints
(`core/query.js`):

| German | English | Meaning |
|---|---|---|
| *Campingplatz in der Nähe von Hartberg* | *campsite near Hartberg* | category near a place, radius grows until results are found |
| *Arzt in Hartberg*, *Apotheke Oberwart* | *doctor in Hartberg*, *pharmacy Oberwart* | category in the place, otherwise the nearest |
| *nächste Apotheke*, *Trinkwasser in meiner Nähe* | *nearest pharmacy*, *drinking water near me* | category near the own position |
| *Hütten entlang der Route* | *huts along the route* | category along the active route |
| *Friedhof im Kartenausschnitt* | *cemetery in the map view* | category in the visible map area |
| *Gipfel über 1000 m bei Aspang* | *peaks above 1000 m near Aspang* | category with an elevation constraint |
| *Wasserfälle im Umkreis von 5 km* | *waterfalls within 5 km* | category within a fixed radius |
| *Spar in Gleisdorf* | *Spar in Gleisdorf* | name without category in or near a place |
| *Essen in Feldbach*, *Übernachten bei Mönichkirchen* | *food in Feldbach*, *accommodation near Mönichkirchen* | whole category groups |

Searches along the route refer to the part of the route still ahead and to a
corridor whose width is set in the settings (up to 1 km, default 400 m). The
nearby search offers the same categories as a list, also as a filter for the
visible map area. Results appear in a list with symbol, kind, distance and
place and as symbols on the map. In the list, fee and parking time, the
speciality of doctors and the kind of place of worship are shown.

**Online search.** An online place search via Nominatim (through the server's
geo gateway) is only performed when requested with a button.

## Route planning

BRouter 1.7.9 is compiled from source (`third_party/brouter`) into the
application and calculates routes on the device (`BRouterRunner.java`,
`core/routing.js`). The profiles are the same as on the server and the website:
hiking, running, trekking bike and road bike (`services/profiles/`). Parameters
of a plan overwrite the `assign` variables of the profile, the profile itself
stays unchanged:

- pace (time factor) for the time estimate,
- maximum and preferred SAC grade for hiking and running,
- preferences such as avoiding roads, preferring marked routes, avoiding
  unpaved paths or steep climbs for cycling,
- *Allow poorly visible paths*: by default, poorly visible paths
  (`trail_visibility` bad, horrible, no) raise the estimated SAC grade to T4,
  T5 or T6 and are therefore excluded at the default limit of T3. With this
  option, the grade is unchanged and a surcharge is added instead (0.3, 0.6
  and 1.0 on the cost factor, informal paths 2.0 instead of 40). A tagged
  `sac_scale` above the limit still excludes a path.

Parameters are set per plan. Defaults for new plans are set in the settings
(`screens/plandefaults.js`). Custom BRouter profiles (`.brf`) can be added with
name, symbol, note and kind (on foot or by bike) and appear next to the
standard profiles (`core/profiles.js`). Routes with a custom profile can be
saved and exported as GPX, but not shared as a website link, since the website
does not know the profile.

**Points.** Points are set by a long press on the map. With *Quick planning*,
a single tap is enough (default on devices with a mouse, off on phones).
Tapping the route inserts a via point at the position of least detour. Points
can be moved and removed, and the direction of the route can be reversed. A
point can be connected off the path network as a straight line, for example
across a meadow. Start and destination can also be set from the sheet of a
search result or a saved place.

**No-go areas.** Circles or polygons exclude regions from routing, for example
a closed path (`core/nogo.js`). They are drawn on the map, moved and edited,
passed to BRouter as absolute restrictions, stored with the plan and also
applied to recalculations during navigation. A no-go area containing a point of
the route is ignored by BRouter, which the planner indicates.

**Re-planning GPX tracks.** A GPX track is converted into a route on the path
network (`core/planhelpers.js`). Waypoints are derived from the track, the
route is calculated, and wherever it deviates from the track, additional via
points are placed on the track and the route is calculated again. A GPX file
can also be shown as an overlay without re-planning.

**Planning along waymarked routes.** The route assistant plans a tour along a
hiking or cycling route step by step (`screens/routeplan.js`): the whole route,
a section or a round trip, a start (own position, nearby, beginning or end, car
park, stop or station, point on the map) and a destination (end of the route,
a distance, a stop) or, for round trips, the distance and the way back. The
course of the route is assembled from the trails layer across tile borders,
small gaps and branches (`core/routechain.js`). After the calculation, via
points are added only where the calculated route leaves the waymarked route by
more than a few dozen metres (`core/routefollow.js`). Car parks in the picker
show fee and parking time.

**Evaluation.** Every route shows length, ascent, descent and estimated
duration, an elevation profile coloured by gradient and a breakdown of length
by path type, surface and SAC scale (`www/scripts/waystats.js`). Selecting a
category highlights the corresponding sections on the map. Routes with
sections above T3 carry a notice with the highest grade and its length, and
navigation of such a route asks for confirmation (`core/alpine.js`).

**Saving and sharing.** Plans are saved under *Tours → My routes*
(`core/routestore.js`). The calculated line is stored in simplified form. When
a saved route is opened, BRouter calculates it again, and if the new line
deviates clearly from the stored one over longer sections, the planner reports
this and shows the old line (`core/routecompare.js`). Plans can be:

- exported as GPX with turn instructions as `<rte>` in OsmAnd format
  (`core/gpx.js`),
- shared as plan files (`.tourplan`) with name, profile, parameters, points,
  no-go areas and, for custom profiles, the profile itself
  (`core/planfile.js`),
- shared as links to the route planner of the website (`routing.html?r=…`),
  which also carry the no-go areas (`core/share.js`). The website edits no-go
  areas in the same format, so plan files and links can be exchanged in both
  directions.

## Navigation

Navigation follows a tour, a planned route, a GPX track or leads to a single
point (`screens/nav.js`). It runs in an Android foreground service with a
notification showing the remaining distance (`NavService.java`). Location is
read from the system location manager every second, in power-saving mode
every three seconds.

**Guidance.** The line, the turns with their announcement texts and the
settings are passed to the native part (`NavGuidance.java`). Turn
announcements, warnings when leaving the route and the notification are
computed there, so that they are issued on time with the screen switched off,
while the application itself is slowed down by Android. Voice output uses the
Android text-to-speech system in German or English. Announcements are given
in advance and at the turn:

| Activity | advance notice | "now" |
|---|---|---|
| hiking | 100 m to 35 m before | 15 m |
| running | 120 m to 40 m before | 20 m |
| cycling | 300 m to 90 m before | 35 m |

The navigation logic is shared with the navigator of the website
(`core/navengine.js`, from `www/scripts/nav/`): the route is densified to
points every 10 m, turns are taken from the turn instructions of BRouter or
the TourPack, otherwise derived from the geometry, the position is projected
onto the route with direction filter and continuity, so that routes using a
path twice (out and back) are followed correctly. A position more than 30 m
from the route counts as off route, 25 m of net movement against the route
direction as wrong direction. Both are announced and signalled by a tone.

**On deviation** the route can be recalculated from the current position,
the shortest way back to the route can be planned, or a detour to a selected
point can be inserted. The way back and the detour run above the navigation
along the route: the route stays active in the background and takes over again
when it is reached.

**Approach.** If the first accurate position is more than 50 m from the
route, a dialog offers:

- navigation to the start,
- navigation to the nearest point of the route, shown only if it saves at
  least 30 % or 500 m of approach, with the skipped distance,
- walking or riding to the route start without navigation.

Both approaches are calculated in advance, the selected one is previewed on
the map, and the length of an approach that runs along the route is stated.
Navigation to the start is preselected up to 3 km (on foot) or 10 km (cycling)
straight-line distance, the approach without navigation beyond that. Above
30 km, no approach is calculated. A further button passes the start point to
another navigation app (`core/directions.js`). Without navigation to the start,
guidance (including the native service) waits without warnings and starts after
two consecutive fixes within 30 m of the route at less than 25 km/h, so that
crossing the route by car does not start it. During an approach or a detour,
the route is not used for progress, waypoint notices or off-route warnings. On
arrival, progress is set to the start, the join point or the point where the
route was left.

**Display.** The top of the screen shows the next instruction or the warning,
the bottom shows four data fields chosen per activity: remaining distance,
remaining time, arrival time, remaining ascent, speed, average speed, pace,
distance travelled, time elapsed, altitude, clock or next waypoint. Per
activity, voice output, warning tone, keeping the screen on, automatic
rerouting, map rotation and power saving can be set. The tour or plan can be
opened during navigation, a sign at the top leads back.

The position marker and the map glide between GPS fixes: each fix starts a
linear movement from the displayed position to the new one, lasting as long as
the interval since the previous fix, and the map is moved with the marker in
every frame (at most about 30 per second, only while moving). When cycling,
the marker is placed on the route line within 15 m of the route and points
along it, which removes lateral GPS jitter, except within 40 m of a turn. On
foot, the marker always shows the measured position, so that the path actually
taken at a junction or an inconspicuous branch remains visible. Heading and map
rotation are smoothed. Jumps of more than 150 m and the power-saving mode use
direct positioning.

**Waypoints and alerts.** Waypoints of a tour are announced when reached, but
not during an approach or a detour. During navigation, any place (search
result, saved place, point on the map) can be marked for a proximity alert,
which is announced when the position comes near.

**GPX navigation.** GPX tracks can be navigated without re-planning, in either
direction (`screens/gpxopen.js`). Turn instructions contained in the file (a
`<rte>` in OsmAnd format, as written by the GPX export of the planner) are used
directly. Otherwise turns are derived from the geometry of the track, which is
less reliable, since bends in a path may be reported as turns and junctions
without a bend are missed. Tracks with large gaps between consecutive points
are flagged, because the line between them does not follow any path.

**Opening from outside.** GPX files, TourPacks and plan files opened from other
applications through the Android sharing function are recognised by their
content. For GPX files, a choice between re-planning in the planner and direct
navigation is offered. Links of the website can be pasted under *More → Open
link* (`core/linkopen.js`): route planner links (`routing.html?r=…`) open the
route with profile, parameters, points and no-go areas in the planner, tour
links (`/tourpack/<id>/` or `tourpack-viewer.html?open=<id>`) open the tour,
provided it comes from a known tour host.

## Checking a tour

*Check if up to date* in the menu of an opened tour re-plans the tour with
BRouter on the installed offline map and compares the result with the original
(`core/tourcheck.js`). The check route uses waypoints derived from the track as
in GPX re-planning, allows all paths up to T6 including poorly visible ones and
disables all preferences. Sections drawn as straight lines in the original plan
are kept and not checked. Reported are:

- deviations of the course (more than 40 m on foot, 50 m by bike, over at least
  120 m), for example a path that no longer exists or is closed,
- closed, private, abandoned or planned ways and construction on the check
  route,
- changes of the SAC grade compared with the way attributes of the tour,
- differences in length (10 %, 500 m) and ascent (15 %, 100 m).

Findings are shown in a list, in the tour panel and as numbered markers and
lines on the map. Nothing is stored. The result is only as current as the
OpenStreetMap data of the installed map tiles, whose build date is displayed.
Before navigating a tour older than one year (date of the last change,
otherwise of creation), the check is offered. This can be turned off in the
settings.

## Recordings

Recordings share the foreground service with navigation and continue with the
screen switched off (`core/recorder.js`, `core/gpssession.js`). When both run,
the shorter interval applies. A recording can be started by hand or, if set,
together with every navigation. It can be paused and resumed as a new segment.
Points are appended continuously to a file (`recordings/active.jsonl`), so a
recording survives a crash or the termination of the application and can be
continued or saved after a restart.

A point consists of time, longitude, latitude, GPS altitude, accuracy and the
elevation from the elevation data (`core/recstore.js`). Evaluation comprises
distance, total and moving time, average and maximum speed, ascent and descent,
an elevation profile, a speed profile and a track coloured by speed
(`core/recstats.js`). Tapping maximum speed, highest or lowest point shows that
location on the map. A
speedometer view shows the current values during recording. Recordings are
saved with name, activity and notes. They can be exported as GPX, re-planned on
the path network or converted into a TourPack.

## Tours and tour hosts

**TourPacks.** Tours are exchanged as TourPacks (format described in the
[main README](../README.md#the-tourpack-format)). They are opened from files or
received through the Android sharing function. Before they are stored, they
are checked with the same rules as on the server (`core/tourpack.js`): only
permitted entries, limited sizes and counts, JSON parsed and written again,
Markdown only as UTF-8. Images are decoded and re-encoded through a canvas,
which removes metadata such as location and camera data. The longest edge is
limited to 1920 px, GIFs become PNG. Stored tours are kept as files under
`tours/<id>/` with a small index for the list (`core/tourstore.js`).

**Tour view.** The tour view shows the route with direction arrows, start and
destination and numbered waypoints, and a panel with key figures and the tabs
overview (difficulty, recommended season, elevation profile, paths and
surface, course, description), waypoints and images (`screens/tourview.js`).
From there a tour is navigated, checked, edited, shared or exported as GPX.

**Editor.** *More → Create and edit TourPacks* creates TourPacks from plans,
recordings, GPX files or stored tours (`screens/tpeditor.js`): title, activity,
duration, difficulty ratings, recommended months, description, region,
waypoints with notes and photos, and an image gallery with a preview image.
Tracks without turn instructions (recordings, GPX) are re-planned in the
planner automatically and only have to be reviewed. The draft is saved
continuously (`core/tpdraft.js`), so nothing is lost when the planner is
opened in between or Android terminates the application. A TourPack is saved
under Tours, shared as a file or uploaded to a tour host.

**Discover.** A tour host is a server that provides tour search and accepts
uploads (`core/tourhost.js`). *Tours → Discover* searches the selected tour
host by name, place and radius, activity, length, season and round trips. Tours
without information on the season are listed separately below. Results are
shown as a list or as lines in the map area, coloured by activity
(`screens/discmap.js`). A tour is shown as a preview and downloaded with all
images.

**Account and upload.** Uploading requires an account at the tour host, which
consists only of a name generated by the server and a secret key
(`core/account.js`). Creating an account requires a small computation in the
background against automated sign-ups (`core/pow.js`). An account can be
connected to further devices. Uploads are sent natively from a file, a tour
uploaded before is updated instead of created again. Further tour hosts with a
compatible interface can be added in the settings (`core/tourhosts.js`).

## Saved places

Every place sheet offers saving (`screens/places.js`, `core/placestore.js`).
Saved places are sorted into own categories, shown on the map and listed under
*More*. A place is shared as text with a link, a category as GPX. During
navigation, a saved place can be marked for a proximity alert.

## Settings, data and privacy

**Settings** (`core/settings.js`) include language, display mode, location
source, planning defaults, navigation per activity, the width of the corridor
for searches along the route, automatic recording, the age check of tours,
custom profiles and map segments, tour hosts and the map source. Lists of
tours, routes and recordings can be searched, sorted, filtered by activity and,
if enabled, organised in folders (`core/listtools.js`).

**Export and import.** *More → Settings → Export data* writes all stored data
into one ZIP file (`core/backup.js`): tours with images, routes, recordings,
saved places with categories, custom profiles, settings with folders, and the
assignment of own TourPacks to uploaded tours. The file is written and read
piece by piece, so large tours with many photos need little memory. Offline
maps and custom map segments are not included, since they can be downloaded or
added again. The account is never included. On import, entries already present
are skipped, and values from the file are cleaned before they are stored
(`core/safe.js`). The map source and the selected tour host remain as set on the
device, so that a foreign file cannot switch the application to another server
unnoticed.

**Application updates.** *More → Check for updates* requests
`downloads/app.json` from andromeda-explorer.com (`screens/update.js`), the
same file the download page reads. If it lists a newer version, a sheet shows
version, date, size and the release notes, with a link to the download page.
The new version is installed over the current one and keeps all data, since
both are signed with the same key. Every 30 days the application asks at
startup whether to check; this reminder can be turned off in the settings
(*App updates*). The application never checks on its own and never downloads
or installs an update itself.

**Privacy.** All data are stored only on the device. The application contains
no advertising, no analytics and no third-party libraries that transmit data.
Network connections are made only to the map catalogue, to the selected tour
host, to the server for explicitly requested place searches and for
explicitly requested update checks.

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
major × 1 000 000 + minor × 1 000 + patch, so 0.13.7 → 13007.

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

Release notes for the update check are kept in `app/release-notes.json`
(`version`, `de`, `en`, one note per line). `deploy/apk-release.sh` copies them
into `app.json` only if `version` matches the version of the APK.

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
