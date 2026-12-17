#!/usr/bin/env python3
"""
map-local — build Andromeda-Explorer map packages for any area yourself
========================================================================

For regions that andromeda-explorer.com does not offer yet (for example the
Americas or Asia). Builds the complete package of one or more 5° tiles on
your own computer, in the same format as the official packages:

    E15_N45.rd5              routing (BRouter segment, downloaded from brouter.de)
    E15_N45.map.pmtiles      base map (Planetiler, Protomaps schema)
    E15_N45.terrain.pmtiles  elevation data (Mapterhorn) for hillshading, contours, profiles
    E15_N45.trails.pmtiles   trails layer (SAC scale, routes, POIs, house numbers)
    E15_N45.search.tsv.gz    offline search
    E15_N45.addr.bin         house numbers for the search
    lookups.dat              BRouter tag table (the app includes it; only needed if brouter.de
                             changes to a newer version)

The OSM data comes from the smallest Geofabrik extracts that cover each tile.
Downloads are cached and reused for a week.

Usage:
    map-local.py pick                          choose tiles on a map in the browser
    map-local.py build W75_N40 W80_N40          tiles by name
    map-local.py build --at 40.71,-74.01        tile containing a point (lat,lon), repeatable
    map-local.py build --bbox -80,38,-70,45     all tiles touching a box (west,south,east,north)
    map-local.py list --bbox -80,38,-70,45      only show which tiles and downloads that would be

Options for pick/build:
    --out DIR        output folder (default: ./andromeda-tiles)
    --no-terrain     skip elevation data (no hillshading/contours, saves time and space)
    --yes            do not ask before downloading

Requirements: run deploy/install-builder.sh --tools-only once (Java 21, osmium,
pmtiles, BRouter, Planetiler). See docs/MAP-LOCAL.md.

Tile names: the lower left (south-west) corner in whole multiples of 5 degrees,
E/W for longitude, N/S for latitude. W75_N40 covers 75°W–70°W and 40°N–45°N
(New York); E100_N10 covers 100°E–105°E and 10°N–15°N (Bangkok).
"""

import argparse
import datetime
import email.utils
import importlib.util
import json
import math
import os
import re
import shutil
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOME = Path(os.environ.get("ANDROMEDA_BUILDER_HOME", Path.home() / "andromeda-builder")).expanduser()
BROUTER_ORIGIN = os.environ.get("ANDROMEDA_BROUTER_ORIGIN", "https://brouter.de/brouter")
CACHE_DAYS = 7

# map-packager reads its paths and tool locations from the environment: set them before loading it.
# Own data folder, so that this never touches the files of a map-builder installation.
os.environ.setdefault("ANDROMEDA_DATA", str(HOME / "local-data"))
for var, rel in (("ANDROMEDA_BROUTER_JAR", "lib/brouter.jar"),
                 ("ANDROMEDA_TRAILS_JAR", "lib/andromeda-trails.jar"),
                 ("ANDROMEDA_PLANETILER_JAR", "lib/protomaps-basemap.jar"),
                 ("ANDROMEDA_PMTILES", "bin/pmtiles")):
    os.environ.setdefault(var, str(HOME / rel))
os.environ.setdefault("ANDROMEDA_TRAILS_HEAP", "3g")
os.environ.setdefault("ANDROMEDA_SEARCH_HEAP", "4g")

sys.path.insert(0, str(Path(__file__).resolve().parent))
_spec = importlib.util.spec_from_file_location("map_packager", Path(__file__).resolve().parent / "map-packager.py")
mp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mp)
from andromeda_lib import Paths  # noqa: E402

OSM_CACHE = HOME / "osm-local"
WORK = HOME / "work-local"
LOGS = HOME / "logs"

# The build steps of map-packager log in German; show them in English.
_EN = [
    (r"Ausschnitt", "extract"), (r"Grundkarte mit Planetiler", "base map with Planetiler"),
    (r"Grundkarte", "base map"), (r"Protokoll", "log"), (r"Wege-Ebene", "trails layer"),
    (r"Suchdatei", "search file"), (r"Hausnummern", "house numbers"),
    (r"Routen für die Suche", "routes for the search"), (r"Felswände", "cliffs"), (r"Suche:", "search:"),
]


def log(msg):
    for de, en in _EN:
        msg = re.sub(de, en, msg)
    print(f"[{datetime.datetime.now():%H:%M:%S}] {msg}", flush=True)


mp.log = log


# =============================================================================
# Tiles
# =============================================================================
def tile_name(lon, lat):
    x = math.floor(lon / 5) * 5
    y = math.floor(lat / 5) * 5
    return f"{'E' if x >= 0 else 'W'}{abs(x)}_{'N' if y >= 0 else 'S'}{abs(y)}"


def tiles_in_bbox(w, s, e, n):
    if not (-180 <= w < e <= 180 and -90 <= s < n <= 90):
        sys.exit("bbox must be west,south,east,north with west < east and south < north")
    out = []
    lat = math.floor(s / 5) * 5
    while lat < n:
        lon = math.floor(w / 5) * 5
        while lon < e:
            out.append(tile_name(lon, lat))
            lon += 5
        lat += 5
    return out


def normalize_tile(t):
    t = t.strip().upper()
    m = mp.TILE_RE.match(t)
    if not m or int(m.group(2)) % 5 or int(m.group(4)) % 5:
        sys.exit(f"invalid tile name: {t} (examples: W75_N40, E100_N10, E15_S35)")
    lon = int(m.group(2)) * (1 if m.group(1) == "E" else -1)
    lat = int(m.group(4)) * (1 if m.group(3) == "N" else -1)
    if not (-180 <= lon < 180 and -90 <= lat < 90):
        sys.exit(f"tile out of range: {t}")
    return tile_name(lon, lat)            # E0 instead of W0 etc.


def collect_tiles(args):
    tiles = [normalize_tile(t) for t in (args.tiles or [])]
    for p in args.at or []:
        try:
            lat, lon = (float(v) for v in p.split(","))
        except ValueError:
            sys.exit(f"--at expects lat,lon (for example 40.71,-74.01), got: {p}")
        tiles.append(tile_name(lon, lat))
    if args.bbox:
        try:
            w, s, e, n = (float(v) for v in args.bbox.split(","))
        except ValueError:
            sys.exit("--bbox expects west,south,east,north (for example -80,38,-70,45)")
        tiles += tiles_in_bbox(w, s, e, n)
    seen, out = set(), []
    for t in tiles:
        if t not in seen:
            seen.add(t)
            out.append(t)
    return out


# =============================================================================
# Downloads
# =============================================================================
def human(n):
    for unit in ("B", "kB", "MB", "GB"):
        if n < 1000 or unit == "GB":
            return f"{n:.0f} {unit}" if unit in ("B", "kB") else f"{n:.1f} {unit}"
        n /= 1000


def head_size(url):
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": mp.USER_AGENT + " map-local"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return int(r.headers.get("Content-Length") or 0)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def fetch(url, dest, max_age_days=None):
    """Download url to dest with progress; keeps a fresh copy. Returns False on 404."""
    if dest.is_file() and max_age_days is not None and mp.age_days(dest.stat().st_mtime) < max_age_days:
        return True
    dest.parent.mkdir(parents=True, exist_ok=True)
    headers = {"User-Agent": mp.USER_AGENT + " map-local"}
    if dest.is_file():
        headers["If-Modified-Since"] = email.utils.formatdate(dest.stat().st_mtime, usegmt=True)
    tmp = dest.with_name(dest.name + ".part")
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=120) as r:
            total = int(r.headers.get("Content-Length") or 0)
            got, last = 0, 0.0
            with open(tmp, "wb") as f:
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
                    got += len(chunk)
                    if time.monotonic() - last > 2:
                        last = time.monotonic()
                        pct = f" ({got * 100 // total} %)" if total else ""
                        print(f"\r  {dest.name}: {human(got)}{pct}   ", end="", flush=True)
            print(f"\r  {dest.name}: {human(got)}          ")
    except urllib.error.HTTPError as e:
        tmp.unlink(missing_ok=True)
        if e.code == 304:
            os.utime(dest)
            return True
        if e.code == 404:
            return False
        raise
    os.replace(tmp, dest)
    return True


def plan(tiles):
    """Segments and Geofabrik extracts needed for the tiles."""
    log("Reading the Geofabrik index …")
    with mp.http_get(mp.GEOFABRIK_INDEX) as r:
        index = json.load(r)
    per_tile = {t: mp.select_regions(index, [t]) for t in tiles}
    regions = {}
    for t, regs in per_tile.items():
        for reg in regs:
            regions.setdefault(reg["id"], reg)
    seg = {t: head_size(f"{BROUTER_ORIGIN}/segments4/{t}.rd5") for t in tiles}
    sizes = {}
    for rid, reg in regions.items():
        cached = OSM_CACHE / f"{rid.replace('/', '_')}.osm.pbf"
        fresh = cached.is_file() and mp.age_days(cached.stat().st_mtime) < CACHE_DAYS
        sizes[rid] = 0 if fresh else (head_size(reg["url"]) or 0)
    return per_tile, regions, seg, sizes


def show_plan(tiles, per_tile, seg, sizes):
    print()
    for t in tiles:
        w, s, e, n = mp.tile_bbox(t)
        regs = ", ".join(r["id"] for r in per_tile[t]) or "–"
        rd5 = f"segment {human(seg[t])}" if seg[t] else "NO BRouter segment (open sea?)"
        print(f"  {t:10s} {w}..{e}° lon, {s}..{n}° lat   {rd5}\n             OSM: {regs}")
    dl = sum(sizes.values()) + sum(v or 0 for v in seg.values())
    print(f"\n  To download: about {human(dl)} (Geofabrik extracts are cached for {CACHE_DAYS} days)")
    print("  The first build also downloads coastlines and Natural Earth data for Planetiler (~1 GB, once).")
    print(f"  Free space needed while building: roughly 3x the largest extract plus 2 GB per tile.\n")


# =============================================================================
# Build
# =============================================================================
APP_NAMES = {"routing": ".rd5", "map": ".map.pmtiles", "terrain": ".terrain.pmtiles",
             "trails": ".trails.pmtiles", "search": ".search.tsv.gz", "addr": ".addr.bin"}


def check_tools():
    missing = [p for p in (mp.OSMIUM_BIN, mp.PLANETILER_JAR, mp.TRAILS_JAR, mp.BROUTER_JAR, mp.PMTILES_BIN, mp.JAVA_BIN)
               if not os.path.exists(p)]
    if missing:
        sys.exit("Missing tools:\n  " + "\n  ".join(map(str, missing)) +
                 "\nRun once:  ./deploy/install-builder.sh --tools-only   (see docs/MAP-LOCAL.md)")


def build(tiles, out_dir, terrain=True, assume_yes=False):
    check_tools()
    if not tiles:
        sys.exit("No tiles given.")
    per_tile, regions, seg, sizes = plan(tiles)
    show_plan(tiles, per_tile, seg, sizes)
    todo = [t for t in tiles if seg[t]]
    if not todo:
        sys.exit("None of these tiles has a BRouter segment, nothing to build.")
    if not assume_yes:
        if input("Start? [y/N] ").strip().lower() not in ("y", "yes", "j", "ja"):
            sys.exit("Cancelled.")

    # lookups.dat must match the BRouter segments (both from brouter.de)
    Paths.profiles.mkdir(parents=True, exist_ok=True)
    if not fetch(f"{BROUTER_ORIGIN}/profiles2/lookups.dat", Paths.profiles / "lookups.dat", max_age_days=1):
        sys.exit("lookups.dat not found on brouter.de")
    out_dir.mkdir(parents=True, exist_ok=True)
    LOGS.mkdir(parents=True, exist_ok=True)
    # the app ships a lookups.dat; this copy is only needed if brouter.de switches to a newer version
    shutil.copy2(Paths.profiles / "lookups.dat", out_dir / "lookups.dat")
    done, failed = [], []
    for i, t in enumerate(todo, 1):
        t0 = time.monotonic()
        log(f"=== {t} ({i}/{len(todo)}) ===")
        try:
            rd5 = Paths.segments / f"{t}.rd5"
            log(f"{t}: BRouter segment …")
            if not fetch(f"{BROUTER_ORIGIN}/segments4/{t}.rd5", rd5, max_age_days=1):
                raise RuntimeError("no BRouter segment")
            pbfs = []
            for reg in per_tile[t]:
                pbf = OSM_CACHE / f"{reg['id'].replace('/', '_')}.osm.pbf"
                log(f"{t}: OSM extract {reg['id']} …")
                if not fetch(reg["url"], pbf, max_age_days=CACHE_DAYS):
                    log(f"! {reg['id']}: not found on Geofabrik, skipped")
                    continue
                pbfs.append(pbf)
            if not pbfs:
                raise RuntimeError("no OSM data for this tile")
            work = WORK / t
            shutil.rmtree(work, ignore_errors=True)
            work.mkdir(parents=True)
            res = mp.build_tile(t, pbfs, work, LOGS, build_map=True)
            if res is None:
                log(f"{t}: almost no OSM data here (sea?), skipped")
                shutil.rmtree(work, ignore_errors=True)
                continue
            if terrain:
                log(f"{t}: elevation data …")
                tf = work / "terrain.pmtiles"
                mp.run_extract(mp.TERRAIN_URL, tf, mp.tile_bbox(t), mp.TERRAIN_MAXZOOM)
                res["terrain"] = tf
            dest = out_dir / t
            dest.mkdir(parents=True, exist_ok=True)
            shutil.copy2(rd5, dest / f"{t}{APP_NAMES['routing']}")
            for kind, src in res.items():
                shutil.move(str(src), str(dest / f"{t}{APP_NAMES[kind]}"))
            shutil.rmtree(work, ignore_errors=True)
            total = sum(p.stat().st_size for p in dest.iterdir())
            log(f"{t}: done in {(time.monotonic() - t0) / 60:.0f} min, {human(total)} in {dest}")
            done.append(t)
        except Exception as e:                       # one failed tile must not stop the others
            log(f"! {t}: FAILED: {e}")
            failed.append(t)
    print()
    if done:
        print(f"Built: {', '.join(done)}  →  {out_dir.resolve()}")
        print("Copy the files to the phone and add them in the app: More → Settings → Advanced → Custom map segments")
        print("(details: docs/MAP-LOCAL.md, section 'Getting the files onto the phone').")
    if failed:
        print(f"Failed: {', '.join(failed)}  (logs in {LOGS})")
        sys.exit(1)


# =============================================================================
# Picking tiles on a map
# =============================================================================
PICK_HTML = r"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Choose map tiles</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>
 html,body{margin:0;height:100%;font:14px system-ui,sans-serif}
 #map{position:absolute;inset:0 0 56px 0}
 #bar{position:absolute;left:0;right:0;bottom:0;height:56px;display:flex;align-items:center;gap:12px;padding:0 14px;background:#fff;border-top:1px solid #ccc}
 #sel{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:#333}
 button{font:inherit;padding:8px 16px;border-radius:6px;border:1px solid #2668b5;background:#2668b5;color:#fff;cursor:pointer}
 button.sec{background:#fff;color:#2668b5}
 .lbl{font:11px system-ui;color:#234;text-shadow:0 0 3px #fff,0 0 3px #fff;white-space:nowrap}
</style></head><body>
<div id="map"></div>
<div id="bar"><span id="sel">Click 5° tiles to select them (click again to deselect).</span>
<button class="sec" id="clear">Clear</button><button id="go">Build selected tiles</button></div>
<script>
const map = L.map("map", { worldCopyJump: true }).setView([30, 0], 3);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 9, minZoom: 2,
  attribution: "&copy; OpenStreetMap contributors" }).addTo(map);
const sel = new Map();
const name = (lon, lat) => (lon >= 0 ? "E" : "W") + Math.abs(lon) + "_" + (lat >= 0 ? "N" : "S") + Math.abs(lat);
const grid = L.layerGroup().addTo(map);
function drawGrid() {
  grid.clearLayers();
  const b = map.getBounds(), z = map.getZoom();
  if (z < 3) return;
  const w = Math.max(-180, Math.floor(b.getWest() / 5) * 5), e = Math.min(180, Math.ceil(b.getEast() / 5) * 5);
  const s = Math.max(-85, Math.floor(b.getSouth() / 5) * 5), n = Math.min(85, Math.ceil(b.getNorth() / 5) * 5);
  for (let lon = w; lon < e; lon += 5) for (let lat = s; lat < n; lat += 5) {
    const id = name(lon, lat), on = sel.has(id);
    L.rectangle([[lat, lon], [lat + 5, lon + 5]], { weight: on ? 2 : 1, color: on ? "#d9480f" : "#2668b5",
      fillOpacity: on ? 0.35 : 0.04, fillColor: on ? "#ff922b" : "#2668b5" }).addTo(grid)
      .on("click", () => { on ? sel.delete(id) : sel.set(id, 1); drawGrid(); upd(); });
    if (z >= 4) L.marker([lat + 2.5, lon + 2.5], { interactive: false,
      icon: L.divIcon({ className: "lbl", html: id, iconSize: [60, 14], iconAnchor: [30, 7] }) }).addTo(grid);
  }
}
function upd() {
  document.getElementById("sel").textContent = sel.size ? sel.size + " selected: " + [...sel.keys()].join(", ")
    : "Click 5° tiles to select them (click again to deselect).";
}
map.on("moveend", drawGrid); drawGrid();
document.getElementById("clear").onclick = () => { sel.clear(); drawGrid(); upd(); };
document.getElementById("go").onclick = async () => {
  if (!sel.size) { alert("No tiles selected."); return; }
  await fetch("/select", { method: "POST", body: JSON.stringify([...sel.keys()]) });
  document.body.innerHTML = "<p style='padding:20px'>Selection sent: " + [...sel.keys()].join(", ") +
    "<br>Continue in the terminal. This tab can be closed.</p>";
};
</script></body></html>"""


def pick():
    chosen = {}
    done = threading.Event()

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            body = PICK_HTML.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            if self.path != "/select":
                self.send_error(404)
                return
            n = min(int(self.headers.get("Content-Length") or 0), 100000)
            try:
                chosen["tiles"] = [normalize_tile(t) for t in json.loads(self.rfile.read(n))]
            except (ValueError, SystemExit):
                self.send_error(400)
                return
            self.send_response(204)
            self.end_headers()
            done.set()

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    url = f"http://127.0.0.1:{srv.server_address[1]}/"
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    print(f"Opening the tile picker: {url}\n(If no browser opens, open this address yourself. Ctrl+C cancels.)")
    webbrowser.open(url)
    try:
        while not done.wait(0.5):
            pass
    except KeyboardInterrupt:
        sys.exit("\nCancelled.")
    finally:
        srv.shutdown()
    print("Selected:", ", ".join(chosen["tiles"]))
    return chosen["tiles"]


# =============================================================================
def main():
    ap = argparse.ArgumentParser(description="Build Andromeda-Explorer map packages for any 5° tile.",
                                 formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__.split("Usage:")[1])
    sub = ap.add_subparsers(dest="cmd", required=True)

    def common(p, with_tiles=True):
        if with_tiles:
            p.add_argument("tiles", nargs="*", help="tile names such as W75_N40")
            p.add_argument("--at", action="append", metavar="LAT,LON", help="tile containing this point (repeatable)")
            p.add_argument("--bbox", metavar="W,S,E,N", help="all tiles touching this box")
        p.add_argument("--out", default="andromeda-tiles", help="output folder (default: ./andromeda-tiles)")
        p.add_argument("--no-terrain", action="store_true", help="skip elevation data")
        p.add_argument("--yes", action="store_true", help="do not ask before downloading")

    common(sub.add_parser("build", help="build tiles given on the command line"))
    common(sub.add_parser("pick", help="choose tiles on a map in the browser"), with_tiles=False)
    pl = sub.add_parser("list", help="show tiles and downloads without building")
    pl.add_argument("tiles", nargs="*")
    pl.add_argument("--at", action="append", metavar="LAT,LON")
    pl.add_argument("--bbox", metavar="W,S,E,N")
    a = ap.parse_args()

    if a.cmd == "list":
        tiles = collect_tiles(a)
        if not tiles:
            sys.exit("No tiles given.")
        per_tile, regions, seg, sizes = plan(tiles)
        show_plan(tiles, per_tile, seg, sizes)
        return
    tiles = pick() if a.cmd == "pick" else collect_tiles(a)
    build(tiles, Path(a.out).expanduser(), terrain=not a.no_terrain, assume_yes=a.yes)


if __name__ == "__main__":
    main()
