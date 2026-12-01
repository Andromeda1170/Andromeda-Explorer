# Building map tiles for your own area (map-local)

The app downloads its offline maps in tiles of 5 × 5 degrees from a server.
For areas that no server offers yet (for example the Americas, Africa or Asia),
`services/map-local.py` builds the same packages on your own computer. You
then copy the files to the phone and add them in the app.

One tile consists of up to six files:

| File | Content | Needed for |
|---|---|---|
| `W75_N40.rd5` | BRouter routing segment (downloaded from brouter.de) | planning, navigation |
| `W75_N40.map.pmtiles` | base map | map display |
| `W75_N40.terrain.pmtiles` | elevation data | hillshading, contour lines, elevation profiles |
| `W75_N40.trails.pmtiles` | trails layer: SAC scale, waymarked routes, points of interest | trails and symbols on the map |
| `W75_N40.search.tsv.gz` | search index | offline search |
| `W75_N40.addr.bin` | house numbers | address search |

The map data comes from [OpenStreetMap](https://www.openstreetmap.org/copyright)
via the extracts of [Geofabrik](https://download.geofabrik.de); the elevation
data from [Mapterhorn](https://mapterhorn.com). Both are free, but please
build only the tiles you need.

## Tile names

A tile is named after its south-west corner, in multiples of 5 degrees:
`E`/`W` for the longitude, `N`/`S` for the latitude.

| Tile | Covers | Example |
|---|---|---|
| `W75_N40` | 75°W–70°W, 40°N–45°N | New York, Boston |
| `W125_N45` | 125°W–120°W, 45°N–50°N | Seattle, Portland |
| `W75_S15` | 75°W–70°W, 15°S–10°S | Cusco, Machu Picchu |
| `E85_N25` | 85°E–90°E, 25°N–30°N | Kathmandu, Everest |
| `E135_N35` | 135°E–140°E, 35°N–40°N | Tokyo, Japanese Alps |

You do not have to work this out yourself: the script accepts coordinates
and has a map to click on.

## Requirements

- A Linux computer (Ubuntu or Debian; other distributions work if you install
  the packages listed below by hand). On Windows, WSL with Ubuntu works.
- 8 GB RAM at least, 16 GB recommended.
- Disk space: about three times the size of the largest Geofabrik extract
  involved, plus 2 GB per tile. A tile in a densely mapped area takes
  0.5 to 2 GB when finished.
- Internet access; the first build also downloads coastline and Natural Earth
  data for the base map (about 1 GB, once).
- Time: from about 15 minutes for a rural tile to a few hours for a tile with
  a big city or a large country extract.

## Setup (once)

```bash
git clone https://github.com/<owner>/Andromeda-Explorer.git
cd Andromeda-Explorer
./deploy/install-builder.sh --tools-only
```

Run it as a normal user, not with sudo. It asks once for the sudo password to
install `osmium-tool`, `openjdk-21-jdk-headless`, `maven`, `git`, `curl` and
`unzip`, and then builds BRouter, the trails tool, the Planetiler base-map
builder and `pmtiles` into `~/andromeda-builder/`. Nothing runs in the
background and no keys are created.

Run it again after updating the repository.

## Building tiles

From the repository folder:

```bash
# choose tiles on a map in the browser
python3 services/map-local.py pick

# tile containing a point (latitude,longitude); repeat --at for more tiles
python3 services/map-local.py build --at 40.71,-74.01 --at 42.36,-71.06

# tiles by name
python3 services/map-local.py build W75_N40 W80_N40

# all tiles touching a box (west,south,east,north)
python3 services/map-local.py build --bbox -80,38,-70,45

# only show which tiles and downloads it would be
python3 services/map-local.py list --bbox -80,38,-70,45
```

`pick` opens a page with a world map and a 5° grid. Click the tiles you want
(click again to deselect), then press *Build selected tiles* and continue in
the terminal.

Before downloading anything, the script lists the tiles, the Geofabrik
extracts it will use and the download size, and asks for confirmation.
Tiles without a BRouter segment (open sea) are skipped.

Options:

| Option | Meaning |
|---|---|
| `--out DIR` | output folder (default `./andromeda-tiles`) |
| `--no-terrain` | no elevation data: no hillshading, contours or elevation profiles, but faster and smaller |
| `--yes` | do not ask before downloading |

The result is one folder per tile:

```
andromeda-tiles/
  lookups.dat            BRouter tag table (usually not needed, see below)
  W75_N40/
    W75_N40.rd5
    W75_N40.map.pmtiles
    W75_N40.terrain.pmtiles
    W75_N40.trails.pmtiles
    W75_N40.search.tsv.gz
    W75_N40.addr.bin
```

If a tile fails, the others are still built; the logs are in
`~/andromeda-builder/logs/`.

Downloads are kept in `~/andromeda-builder/osm-local/` and reused for seven
days, so neighbouring tiles from the same extract are built without
downloading it again. To free the space afterwards:

```bash
rm -rf ~/andromeda-builder/osm-local ~/andromeda-builder/work-local ~/andromeda-builder/local-data
```

## Getting the files onto the phone

### 1. Copy the files

Any way that puts files on the phone works. The files keep their names; the
app recognises the tile and the type from the name.

- **USB cable:** connect the phone, choose *File transfer* in the USB
  notification, and copy the files into the `Download` folder of the phone.
- **adb** (with USB debugging enabled):
  `adb push andromeda-tiles/W75_N40/. /sdcard/Download/W75_N40/`
- **Sync or cloud apps** such as Syncthing or Nextcloud, or a network share.
  Messengers and email are usually not suitable because of the file sizes.

### 2. Add them in the app

1. Open **More → Settings → Advanced → Custom map segments**.
2. Tap **Add file …** and choose one of the files, for example
   `W75_N40.rd5`. The app copies it into its own storage.
3. Repeat for the other files of the tile. The list shows which parts of each
   tile are present.

Each part can be added on its own: the `.rd5` file alone is enough for
planning and navigation, the `.map.pmtiles` file for the map display.

No internet connection is needed: the app includes the BRouter table
`lookups.dat` that the routing files require. The output folder contains a
copy as well. Add it the same way only if planning fails with a message about
`lookups.dat` or the lookup version, which happens only when brouter.de
switches to a new segment format.

After adding, the tile behaves like a downloaded one: map, search, planning
and navigation work offline. The copied files in the `Download` folder can be
deleted.

### Updating and removing

- **Update:** build the tile again and add the new files; the app replaces
  the old ones.
- **Remove:** tap the tile in the list under *Custom map segments* and delete
  it.
- If a server later offers the same tile and you download it in the tile
  browser, the official files replace your own.

## Notes

- The BRouter segments on brouter.de are rebuilt weekly from OpenStreetMap;
  the Geofabrik extracts daily. Rebuilding a tile every few months is
  usually enough.
- Map data © OpenStreetMap contributors, licensed under the
  [ODbL](https://www.openstreetmap.org/copyright). If you share the files,
  keep this attribution.
- To provide tiles for many users, run your own server with the map-builder
  instead, see [MAP-BUILDER.md](MAP-BUILDER.md).
