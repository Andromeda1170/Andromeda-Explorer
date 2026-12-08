#!/usr/bin/env python3
"""
map-packager — Offline-Kartenpakete für die App (Testbetrieb)
=============================================================

Erzeugt für jede BRouter-Kachel, die am Server registriert ist
(segments4/*.rd5), ein Kartenpaket zum Download:

    /var/lib/andromeda/maps/
      manifest.json            Verzeichnis aller Pakete
      map/E15_N45.pmtiles      Vektor-Grundkarte (Ausschnitt aus dem Protomaps-Build)
      terrain/E15_N45.pmtiles  Höhendaten (Ausschnitt aus Mapterhorn, Terrarium)
      trails/E15_N45.pmtiles   Wege-Ebene: SAC-Skala, Wander-/Rad-/MTB-Routen,
                               aus dem BRouter-Segment selbst erzeugt

Das Routing-Segment selbst wird nicht kopiert: Caddy liefert es unter
/maps/segments4/ direkt aus dem BRouter-Ordner aus.

Grundkarte und Höhendaten: Das Werkzeug `pmtiles extract` lädt per
HTTP-Range-Requests nur die Kacheln des 5°-Gebiets aus den großen
Weltdateien. Grundkarte: höchstens alle MAP_REFRESH_DAYS neu, Höhendaten
nur alle TERRAIN_REFRESH_DAYS (sie ändern sich kaum).

Wege-Ebene: wird lokal berechnet (Java, services/trails, übersetzt von
deploy/setup.sh) — immer dann, wenn sich das Segment oder die Routendaten
geändert haben:
  - Wege mit SAC-Skala aus dem BRouter-Segment (kein Download)
  - Wander-, Rad- und MTB-Routen mit Name, Nummer und Markierung aus
    OpenStreetMap: höchstens alle ROUTES_REFRESH_DAYS werden die
    Länderauszüge von Geofabrik geladen, die die Kacheln berühren, mit
    osmium auf die Routen gefiltert und sofort wieder gelöscht. Übrig
    bleibt maps/.routes/ (einige MB). Abschalten: ANDROMEDA_ROUTES=0.

Aufruf (der regelmäßige Bau läuft auf dem Kartenbau-Rechner, map-builder.py):
    map-packager.py run [--tile E15_N45] [--force]
    map-packager.py estimate          Größen abschätzen, nichts schreiben
    map-packager.py routes [--force]  nur die OSM-Routendaten aktualisieren
    map-packager.py build-osm --tile E15_N45 [--force]
                                      Kartenpaket selbst bauen (Probebetrieb):
                                      Grundkarte mit Planetiler aus Geofabrik-
                                      Auszügen, Wege/Routen/POIs dazu
    map-packager.py status            Stand anzeigen

Schreibt nur: Paths.maps.
"""

import argparse
import contextlib
import datetime
import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

from andromeda_lib import (
    ORIGIN, USER_AGENT, Paths, atomic_write_json, make_logger, read_json_file,
)

log = make_logger("map-packager")

# =============================================================================
# KONFIGURATION
# =============================================================================
PMTILES_BIN = os.environ.get("ANDROMEDA_PMTILES", "/opt/andromeda/bin/pmtiles")

PROTOMAPS_BUILD_URL = "https://build.protomaps.com/{date}.pmtiles"
PROTOMAPS_LOOKBACK_DAYS = 21          # so weit zurück nach dem neuesten Build suchen
MAP_MAXZOOM = int(os.environ.get("ANDROMEDA_MAP_MAXZOOM", "14"))   # 15 = volle Tiefe, ~doppelte Größe
MAP_REFRESH_DAYS = 30

TERRAIN_URL = "https://download.mapterhorn.com/planet.pmtiles"     # Zoom 0–12
TERRAIN_MAXZOOM = int(os.environ.get("ANDROMEDA_TERRAIN_MAXZOOM", "12"))
TERRAIN_REFRESH_DAYS = 180

DOWNLOAD_THREADS = 2                  # schonend für die Quellen
EXTRACT_TIMEOUT_S = 3 * 3600
MIN_FREE_BYTES = 5 * 1024 ** 3        # so viel muss nach einem Paket frei bleiben

JAVA_BIN = os.environ.get("ANDROMEDA_JAVA", "/usr/bin/java")
BROUTER_JAR = os.environ.get("ANDROMEDA_BROUTER_JAR", "/opt/andromeda/brouter/brouter.jar")
TRAILS_JAR = os.environ.get("ANDROMEDA_TRAILS_JAR", "/opt/andromeda/lib/andromeda-trails.jar")
TRAILS_HEAP = os.environ.get("ANDROMEDA_TRAILS_HEAP", "1g")      # mit Hausnummern etwas mehr
SEARCH_HEAP = os.environ.get("ANDROMEDA_SEARCH_HEAP", "1536m")   # Suchdatei mit Hausnummern
TRAILS_FORMAT = 8                     # erhöhen, wenn sich die Ausgabe ändert → alles neu
TRAILS_TIMEOUT_S = 3600

KINDS = ("map", "terrain", "trails", "search", "addr")
KIND_EXT = {"search": ".tsv.gz", "addr": ".addr.bin"}   # sonst .pmtiles


def kind_path(kind, name):
    return Paths.maps / kind / f"{name}{KIND_EXT.get(kind, '.pmtiles')}"

ROUTES_ENABLED = os.environ.get("ANDROMEDA_ROUTES", "1") != "0"
ROUTES_REFRESH_DAYS = int(os.environ.get("ANDROMEDA_ROUTES_REFRESH_DAYS", "90"))   # Routen ändern sich langsam
OSMIUM_BIN = os.environ.get("ANDROMEDA_OSMIUM") or shutil.which("osmium") or "/usr/bin/osmium"
GEOFABRIK_INDEX = "https://download.geofabrik.de/index-v1.json"
ROUTE_FILTER = "r/route=hiking,foot,bicycle,mtb"
OSMIUM_TIMEOUT_S = 3 * 3600

# --- eigener Kartenbau (build-osm) ---
PLANETILER_JAR = os.environ.get("ANDROMEDA_PLANETILER_JAR", "/opt/andromeda/lib/protomaps-basemap.jar")
def _default_heap():
    """Planetiler-Heap: etwa 65 % des freien Arbeitsspeichers, 2–8 GB
    (2 GB reichen für E15_N45, nicht aber für E10_N45 mit 2,2 GB Ausschnitt)."""
    try:
        for line in open("/proc/meminfo"):
            if line.startswith("MemAvailable:"):
                gb = int(line.split()[1]) / 1024 / 1024
                return f"{max(2, min(8, int(gb * 0.65)))}g"
    except OSError:
        pass
    return "2g"


PLANETILER_HEAP = os.environ.get("ANDROMEDA_PLANETILER_HEAP") or _default_heap()
PLANETILER_THREADS = os.environ.get("ANDROMEDA_PLANETILER_THREADS", "4")
PLANETILER_TIMEOUT_S = 6 * 3600
EMPTY_TILE_BYTES = 256 * 1024       # kleinerer Ausschnitt: (fast) nur Meer, kein Paket
OSM_REFRESH_DAYS = int(os.environ.get("ANDROMEDA_OSM_REFRESH_DAYS", "30"))
# osmium-Filter für die POI-Ebene — passend zu services/trails/…/PoiCategories.java
POI_FILTER = [
    "nwr/amenity=drinking_water,water_point,fountain,restaurant,pub,biergarten,bar,cafe,ice_cream,"
    "fast_food,shelter,toilets,pharmacy,doctors,clinic,hospital,bus_station,parking,bicycle_parking,"
    "bicycle_repair_station,charging_station,atm,bank,public_bath,bbq,bench,fuel,police,place_of_worship,"
    "school,kindergarten,university,college,library,townhall,post_office,fire_station,theatre,cinema,grave_yard",
    "nwr/man_made=water_tap,water_well,cross,tower",
    "nwr/natural=spring,peak,volcano,waterfall,cave_entrance",
    "nwr/waterway=waterfall",
    "nwr/shop=supermarket,convenience,general,bakery,pastry,farm,chemist,bicycle,ice_cream",
    "nwr/tourism=alpine_hut,wilderness_hut,camp_site,caravan_site,hotel,motel,guest_house,"
    "hostel,chalet,apartment,viewpoint,picnic_site,museum,attraction,zoo,theme_park",
    "nwr/leisure=picnic_table,firepit,swimming_area,bathing_place,beach_resort,playground,"
    "water_park,sports_centre,stadium,swimming_pool,golf_course,pitch,miniature_golf",
    "nwr/landuse=cemetery",
    "nwr/historic=castle,fort,ruins,wayside_cross,wayside_shrine",
    "nwr/healthcare=pharmacy,doctor,clinic,hospital",
    "nwr/emergency=defibrillator,phone",
    "nwr/railway=station,halt,tram_stop",
    "nwr/public_transport=station",
    "nwr/highway=bus_stop",
    "nwr/aerialway=station,chair_lift,drag_lift,t-bar,j-bar,platter,rope_tow,magic_carpet,mixed_lift",
]
# osmium-Filter für die Suchdatei (Orte, Gewässer, Täler, Pässe) — Gipfel kommen über die POIs
SEARCH_FILTER = [
    "nwr/place=city,town,village,suburb,quarter,hamlet,neighbourhood,isolated_dwelling,locality",
    "nwr/natural=water,valley,glacier,saddle",
    "nwr/mountain_pass=yes",
]

TILE_RE = re.compile(r"^([EW])(\d{1,3})_([NS])(\d{1,2})$")

ATTRIBUTION = {
    "routing": "BRouter-Segmente: brouter.de, Daten © OpenStreetMap-Mitwirkende (ODbL)",
    "map": "Grundkarte: Protomaps, Daten © OpenStreetMap-Mitwirkende (ODbL)",
    "terrain": "Höhendaten: © Mapterhorn (https://mapterhorn.com/attribution)",
    "trails": "Wege-Ebene: aus den BRouter-Segmenten und Geofabrik-Auszügen, Daten © OpenStreetMap-Mitwirkende (ODbL)",
    "search": "Suchdatei: © OpenStreetMap-Mitwirkende (ODbL)",
    "addr": "Hausnummern: © OpenStreetMap-Mitwirkende (ODbL)",
}


# =============================================================================
# HILFSFUNKTIONEN
# =============================================================================
def tile_bbox(name):
    """E15_N45 → (west, süd, ost, nord)"""
    m = TILE_RE.match(name)
    if not m:
        raise ValueError(f"ungültiger Kachelname: {name}")
    lon = int(m.group(2)) * (1 if m.group(1) == "E" else -1)
    lat = int(m.group(4)) * (1 if m.group(3) == "N" else -1)
    return lon, lat, lon + 5, lat + 5


def tile_label(name):
    w, s, e, n = tile_bbox(name)

    def lon(v):
        return f"{abs(v)}° {'O' if v >= 0 else 'W'}"

    def lat(v):
        return f"{abs(v)}° {'N' if v >= 0 else 'S'}"
    return {
        "de": f"{lon(w)}–{lon(e)}, {lat(s)}–{lat(n)}",
        "en": f"{lon(w).replace('O', 'E')}–{lon(e).replace('O', 'E')}, {lat(s)}–{lat(n)}",
    }


def registered_tiles():
    out = []
    for p in sorted(Paths.segments.glob("*.rd5")):
        if TILE_RE.match(p.stem):
            out.append(p.stem)
    return out


def head_ok(url):
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return 200 <= r.status < 300
    except (urllib.error.URLError, OSError):
        return False


def latest_protomaps_build():
    """(datum, url) des neuesten verfügbaren Tages-Builds."""
    today = datetime.date.today()
    for back in range(PROTOMAPS_LOOKBACK_DAYS + 1):
        d = (today - datetime.timedelta(days=back)).strftime("%Y%m%d")
        url = PROTOMAPS_BUILD_URL.format(date=d)
        if head_ok(url):
            return d, url
    raise RuntimeError("Kein Protomaps-Build der letzten "
                       f"{PROTOMAPS_LOOKBACK_DAYS} Tage erreichbar.")


def free_bytes(path):
    return shutil.disk_usage(path).free


def sha256_cached(path, cache):
    """SHA-256 einer Datei; zwischengespeichert nach Größe und Zeitstempel."""
    st = path.stat()
    key = f"{st.st_size}:{int(st.st_mtime)}"
    entry = cache.get(str(path))
    if entry and entry.get("key") == key:
        return entry["sha256"]
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    cache[str(path)] = {"key": key, "sha256": h.hexdigest()}
    return h.hexdigest()


def run_extract(src_url, dest, bbox, maxzoom, dry_run=False):
    """pmtiles extract … → dest (atomar). Gibt die Ausgabe zurück."""
    w, s, e, n = bbox
    tmp = dest.with_name(f".{dest.name}.tmp")
    cmd = [PMTILES_BIN, "extract", src_url, str(tmp),
           f"--bbox={w},{s},{e},{n}", f"--maxzoom={maxzoom}",
           f"--download-threads={DOWNLOAD_THREADS}"]
    if dry_run:
        cmd.append("--dry-run")
    tmp.unlink(missing_ok=True)
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=EXTRACT_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        tmp.unlink(missing_ok=True)
        raise RuntimeError("pmtiles extract: Zeitüberschreitung")
    out = (r.stdout + r.stderr).strip()
    if r.returncode != 0:
        tmp.unlink(missing_ok=True)
        raise RuntimeError(f"pmtiles extract fehlgeschlagen ({r.returncode}): {out[-500:]}")
    if not dry_run:
        if not tmp.is_file() or tmp.stat().st_size < 1024:
            tmp.unlink(missing_ok=True)
            raise RuntimeError("pmtiles extract hat keine gültige Datei erzeugt")
        os.chmod(tmp, 0o644)
        os.replace(tmp, dest)
    return out


def trails_available():
    return all(os.path.isfile(p) for p in (TRAILS_JAR, BROUTER_JAR)) and os.access(JAVA_BIN, os.X_OK)


def routes_files():
    d = Paths.maps / ".routes"
    rels, ways = d / "rels.opl.gz", d / "ways.opl.gz"
    return (rels, ways) if rels.is_file() and ways.is_file() else None


def run_java_tool(main_class, args, timeout=TRAILS_TIMEOUT_S, heap=None):
    """Hilfsprogramm aus andromeda-trails.jar ausführen; gibt die Ausgabe zurück."""
    cmd = [JAVA_BIN, f"-Xmx{heap or TRAILS_HEAP}", "-XX:+UseSerialGC", "-Dfile.encoding=UTF-8",
           "-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8",
           "-cp", f"{BROUTER_JAR}:{TRAILS_JAR}", main_class, *map(str, args)]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"{main_class}: Zeitüberschreitung")
    out = (r.stdout + r.stderr).strip()
    if r.returncode != 0:
        raise RuntimeError(f"{main_class} fehlgeschlagen ({r.returncode}): {out[-500:]}")
    return out


def build_trails(name, dest, rels=None, ways=None, pois=None, addr=None, routes_out=None, cliffs=None):
    """Wege-Ebene aus dem Segment (und den OSM-Routen/POIs) berechnen; schreibt dest atomar."""
    cmd = [JAVA_BIN, f"-Xmx{TRAILS_HEAP}", "-XX:+UseSerialGC", "-Dfile.encoding=UTF-8",
           "-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8",
           "-cp", f"{BROUTER_JAR}:{TRAILS_JAR}", "com.andromedaexplorer.trails.TrailTiler",
           "--segments", str(Paths.segments), "--lookups", str(Paths.profiles / "lookups.dat"),
           "--tile", name, "--out", str(dest)]
    rf = (rels, ways) if rels and ways else routes_files()
    if rf:
        cmd += ["--routes-rels", str(rf[0]), "--routes-ways", str(rf[1])]
    if pois:
        cmd += ["--pois", str(pois)]
    if addr:
        cmd += ["--addr", str(addr)]
    if routes_out:
        cmd += ["--routes-out", str(routes_out)]
    if cliffs:
        cmd += ["--cliffs", str(cliffs)]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=TRAILS_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise RuntimeError("Wege-Ebene: Zeitüberschreitung")
    out = (r.stdout + r.stderr).strip()
    if r.returncode != 0 or not dest.is_file():
        raise RuntimeError(f"Wege-Ebene fehlgeschlagen ({r.returncode}): {out[-500:]}")
    os.chmod(dest, 0o644)
    return out


# =============================================================================
# OSM-ROUTEN (Geofabrik-Auszüge → osmium → maps/.routes/)
# =============================================================================
def http_get(url, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    return urllib.request.urlopen(req, timeout=timeout)


def geom_boxes(geom):
    """Umgebende Rechtecke je Teilfläche. Je Fläche statt gesamt, weil
    Gebiete über die Datumsgrenze (z. B. Alaska) sonst die ganze Welt
    überspannen würden."""
    boxes = []
    g = geom or {}
    polys = g.get("coordinates") or []
    if g.get("type") == "Polygon":
        polys = [polys]
    for poly in polys:
        ring = poly[0] if poly else []
        if not ring:
            continue
        xs = [pt[0] for pt in ring]
        ys = [pt[1] for pt in ring]
        # Geofabrik-Grenzen sind um ca. 0,1° gepuffert; ohne den Puffer
        # zählt z. B. Bornholm nicht mehr als „berührt“ für 55° N
        w, s, e, n = min(xs) + GEOFABRIK_BUFFER, min(ys) + GEOFABRIK_BUFFER, \
            max(xs) - GEOFABRIK_BUFFER, max(ys) - GEOFABRIK_BUFFER
        if w < e and s < n:
            boxes.append((w, s, e, n))
    return boxes


GEOFABRIK_BUFFER = 0.1


def box_inside(a, b, tol=0.25):
    return a[0] >= b[0] - tol and a[1] >= b[1] - tol and a[2] <= b[2] + tol and a[3] <= b[3] + tol


def boxes_intersect(a, b):
    return a[0] < b[2] and a[2] > b[0] and a[1] < b[3] and a[3] > b[1]


def select_regions(index, tiles):
    """Kleinste Auszüge, die die Kacheln berühren.
    Verwendet werden Länder (mit ISO-Code) und deren Unterregionen;
    Kontinente und Sammelgebiete wie "alps" oder "dach" (ohne ISO-Code,
    überschneiden sich mit den Ländern) werden ausgelassen. Hat ein Gebiet
    Unterregionen, werden nur diese genommen."""
    allf = {}
    for f in index.get("features", []):
        p = f.get("properties", {})
        if p.get("id"):
            allf[p["id"]] = f
    # Länder mit ISO-Code und alles darunter
    keep = {i for i, f in allf.items()
            if f["properties"].get("iso3166-1:alpha2") or f["properties"].get("iso3166-2")}
    changed = True
    while changed:
        changed = False
        for i, f in allf.items():
            if i not in keep and f["properties"].get("parent") in keep:
                keep.add(i)
                changed = True
    has_child = {allf[i]["properties"].get("parent") for i in keep}
    tboxes = [tile_bbox(t) for t in tiles]
    cand = []
    for i in sorted(keep):
        if i in has_child:
            continue                      # feinere Auszüge vorhanden
        p = allf[i]["properties"]
        url = (p.get("urls") or {}).get("pbf")
        boxes = geom_boxes(allf[i].get("geometry"))
        hits = [b for b in boxes if any(boxes_intersect(b, t) for t in tboxes)]
        if url and hits:
            cand.append({"id": i, "url": url, "hits": hits, "boxes": boxes})
    # Gebiete weglassen, deren berührte Teile schon ganz in einem anderen
    # (eigenen) Auszug liegen — z. B. Russlands Nordwest-Bezirk, der nur
    # über die Exklave Kaliningrad hereinragt, die es auch einzeln gibt
    def area(c):
        return sum((b[2] - b[0]) * (b[3] - b[1]) for b in c["boxes"])
    out = []
    for c in cand:
        smaller = [o for o in cand if o is not c and area(o) < area(c)]
        if smaller and all(any(box_inside(h, ob) for o in smaller for ob in o["boxes"]) for h in c["hits"]):
            continue
        out.append({"id": c["id"], "url": c["url"]})
    return out


def osmium(*args):
    cmd = [OSMIUM_BIN, *map(str, args)]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=OSMIUM_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"osmium {args[0]}: Zeitüberschreitung")
    if r.returncode != 0:
        raise RuntimeError(f"osmium {args[0]} fehlgeschlagen: {(r.stdout + r.stderr).strip()[-400:]}")


def download(url, dest):
    tmp = dest.with_name(dest.name + ".part")
    with http_get(url, timeout=120) as r, open(tmp, "wb") as f:
        shutil.copyfileobj(r, f, 1 << 20)
    os.replace(tmp, dest)


def update_routes(state, tiles, force=False):
    """OSM-Routendaten erneuern, wenn älter als ROUTES_REFRESH_DAYS.
    Gibt True zurück, wenn neue Daten geschrieben wurden."""
    if not ROUTES_ENABLED:
        return False
    if not os.access(OSMIUM_BIN, os.X_OK):
        log(f"! OSM-Routen übersprungen: {OSMIUM_BIN} fehlt (deploy/setup.sh installiert osmium-tool)")
        return False
    r = state.setdefault("routes", {})
    covered = set(r.get("tiles", []))
    if (not force and routes_files() and age_days(r.get("at")) < ROUTES_REFRESH_DAYS
            and set(tiles) <= covered):
        return False
    dest = Paths.maps / ".routes"
    work = dest / "work"
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    try:
        with http_get(GEOFABRIK_INDEX) as resp:
            index = json.load(resp)
        regions = select_regions(index, tiles)
        log(f"OSM-Routen: {len(regions)} Geofabrik-Auszüge ({', '.join(f['id'] for f in regions)})")
        parts = []
        total = 0
        for i, reg in enumerate(regions, 1):
            if free_bytes(Paths.maps) < MIN_FREE_BYTES:
                raise RuntimeError("zu wenig freier Speicher für die Geofabrik-Auszüge")
            pbf = work / f"{reg['id'].replace('/', '_')}.osm.pbf"
            t0 = time.monotonic()
            download(reg["url"], pbf)
            size = pbf.stat().st_size
            total += size
            part = pbf.with_name(pbf.name.replace(".osm.pbf", ".routes.pbf"))
            osmium("tags-filter", pbf, ROUTE_FILTER, "-o", part, "--overwrite")
            pbf.unlink()
            parts.append(part)
            log(f"  [{i}/{len(regions)}] {reg['id']}: {size / 1e6:.0f} MB geladen, "
                f"Routen {part.stat().st_size / 1e6:.1f} MB ({time.monotonic() - t0:.0f} s)")
        merged = work / "routes.pbf"
        osmium("merge", *parts, "-o", merged, "--overwrite")
        for p in parts:
            p.unlink()
        rels_pbf = work / "rels.pbf"
        osmium("tags-filter", merged, "r/route", "-R", "-o", rels_pbf, "--overwrite")
        osmium("cat", rels_pbf, "-t", "relation", "-o", work / "rels.opl.gz", "--overwrite")
        # schreibt Wege mit Koordinaten je Knoten (n12x15.1y47.2); Knoten ohne Tags entfallen
        osmium("add-locations-to-ways", merged, "-o", work / "ways.opl.gz", "--overwrite")
        for n in ("rels.opl.gz", "ways.opl.gz"):
            os.chmod(work / n, 0o644)
            os.replace(work / n, dest / n)
        r.update(at=time.time(), regions=[f["id"] for f in regions], downloaded=total,
                 tiles=sorted(tiles))
        log(f"OSM-Routen fertig: {total / 1e9:.1f} GB geladen, behalten "
            f"{sum((dest / n).stat().st_size for n in ('rels.opl.gz', 'ways.opl.gz')) / 1e6:.0f} MB")
        return True
    finally:
        shutil.rmtree(work, ignore_errors=True)


def check_tools():
    if not os.access(PMTILES_BIN, os.X_OK):
        sys.exit(f"pmtiles fehlt: {PMTILES_BIN} (deploy/setup.sh installiert es)")


# =============================================================================
# ZUSTAND UND MANIFEST
# =============================================================================
def load_state():
    s = read_json_file(Paths.maps_state)
    s = s if isinstance(s, dict) else {}
    s.setdefault("tiles", {})
    s.setdefault("hashes", {})
    return s


def publish_lookups(state):
    """lookups.dat (passend zu den Segmenten am Server) für die App
    veröffentlichen. Der Dienst darf profiles2 über die Gruppe brouter lesen."""
    src = Paths.profiles / "lookups.dat"
    dst = Paths.maps / "common" / "lookups.dat"
    try:
        data = src.read_bytes()
    except OSError as e:
        log(f"! lookups.dat nicht lesbar ({e}) — App kann ohne sie nicht routen")
        return None
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not dst.is_file() or dst.read_bytes() != data:
        tmp = dst.with_name(".lookups.dat.tmp")
        tmp.write_bytes(data)
        os.chmod(tmp, 0o644)
        os.replace(tmp, dst)
        log("lookups.dat veröffentlicht")
    return {
        "url": "common/lookups.dat",
        "size": dst.stat().st_size,
        "sha256": sha256_cached(dst, state["hashes"]),
    }


def write_manifest(state):
    common = {}
    lk = publish_lookups(state)
    if lk:
        common["lookups"] = lk
    tiles = {}
    for name in registered_tiles():
        t = state["tiles"].get(name, {})
        files = {}
        rd5 = Paths.segments / f"{name}.rd5"
        files["routing"] = {
            "url": f"segments4/{name}.rd5",
            "size": rd5.stat().st_size,
            "sha256": sha256_cached(rd5, state["hashes"]),
        }
        for kind in KINDS:
            p = kind_path(kind, name)
            if p.is_file():
                files[kind] = {
                    "url": f"{kind}/{p.name}",
                    "size": p.stat().st_size,
                    "sha256": sha256_cached(p, state["hashes"]),
                }
        if "map" not in files:
            continue          # ohne Karte kein Paket
        tiles[name] = {
            "label": tile_label(name),
            "bbox": list(tile_bbox(name)),
            "version": t.get("map_build", ""),
            "files": files,
        }
    manifest = {
        "format": "andromeda-tiles/1",
        "name": "Andromeda-Explorer",
        "origin": ORIGIN,
        "updated": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "status": "test",
        "attribution": ATTRIBUTION,
        "terrain_encoding": "terrarium",
        "map_maxzoom": MAP_MAXZOOM,
        "terrain_maxzoom": TERRAIN_MAXZOOM,
        "common": common,
        "tiles": tiles,
    }
    atomic_write_json(Paths.maps / "manifest.json", manifest)
    os.chmod(Paths.maps / "manifest.json", 0o644)
    log(f"manifest.json: {len(tiles)} Pakete")


def remove_unregistered(state):
    reg = set(registered_tiles())
    for kind in KINDS:
        d = Paths.maps / kind
        if not d.is_dir():
            continue
        for p in d.glob("*" + KIND_EXT.get(kind, ".pmtiles")):
            if p.name.split(".")[0] not in reg:
                p.unlink(missing_ok=True)
                state["hashes"].pop(str(p), None)
                log(f"entfernt (Kachel nicht mehr registriert): {kind}/{p.name}")
    for name in list(state["tiles"]):
        if name not in reg:
            del state["tiles"][name]


@contextlib.contextmanager
def maps_lock():
    """Nur ein Lauf auf einmal schreibt Pakete, Zustand und Manifest
    (run, build-osm, import). Ein zweiter wartet."""
    Paths.maps.mkdir(parents=True, exist_ok=True)
    with open(Paths.maps / ".lock", "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


# =============================================================================
# IMPORT (fertige Kacheln vom Kartenbau-Rechner, siehe map-builder.py)
# =============================================================================
UPLOAD_FILES = {"map": "map.pmtiles", "trails": "trails.pmtiles", "search": "search.tsv.gz",
                "addr": "addr.bin", "terrain": "terrain.pmtiles"}
INBOX_STALE_DAYS = 3


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def import_one(state, ready):
    """Eine hochgeladene Kachel prüfen und freischalten. ready:
    map-inbox/<KACHEL>.ready.json, Dateien in map-inbox/<KACHEL>/."""
    info = read_json_file(ready)
    if not isinstance(info, dict) or info.get("format") != "andromeda-upload/1":
        raise RuntimeError("ready.json unlesbar oder falsches Format")
    name = info.get("tile", "")
    if not TILE_RE.match(name) or ready.name != f"{name}.ready.json":
        raise RuntimeError(f"ungültiger Kachelname: {name!r}")
    if name not in registered_tiles():
        raise RuntimeError(f"{name} ist am Server nicht registriert (segments4) — "
                           f"zuerst: brouter-updater.py register {name}")
    build = str(info.get("build", ""))
    if not re.match(r"^osm-\d{8}-\d{4}$", build):
        raise RuntimeError(f"ungültiger Stand: {build!r}")
    files = info.get("files") or {}
    if not files or set(files) - set(UPLOAD_FILES):
        raise RuntimeError(f"unbekannte Dateien: {sorted(set(files) - set(UPLOAD_FILES))}")
    if "map" not in files and not kind_path("map", name).is_file():
        raise RuntimeError("Grundkarte fehlt")
    folder = Paths.map_inbox / name
    paths, sums = {}, {}
    for kind, f in files.items():
        p = folder / UPLOAD_FILES[kind]
        if not p.is_file() or p.is_symlink():
            raise RuntimeError(f"{p.name} fehlt")
        if p.stat().st_size != int(f.get("size", -1)):
            raise RuntimeError(f"{p.name}: Größe stimmt nicht (Upload unvollständig?)")
        if sha256_file(p) != f.get("sha256"):
            raise RuntimeError(f"{p.name}: Prüfsumme stimmt nicht")
        paths[kind], sums[kind] = p, f["sha256"]
    publish_tile(state, name, paths, build, sums=sums)
    shutil.rmtree(folder, ignore_errors=True)
    ready.unlink(missing_ok=True)
    mb = sum(kind_path(k, name).stat().st_size for k in paths) / 1e6
    log(f"{name}: freigeschaltet — Stand {state['tiles'][name]['map_build']}, "
        f"{', '.join(sorted(paths))} ({mb:.0f} MB)")


def cmd_manifest():
    """Nur das Manifest neu schreiben (nach einem Segment-Update von
    brouter-updater: neue Größen und Prüfsummen der .rd5). Baut nichts,
    lädt nichts. Läuft automatisch über map-manifest.path."""
    with maps_lock():
        state = load_state()
        remove_unregistered(state)
        write_manifest(state)
        atomic_write_json(Paths.maps_state, state)


def cmd_import():
    inbox = Paths.map_inbox
    if not inbox.is_dir():
        log(f"{inbox} fehlt — deploy/setup.sh legt den Ordner an")
        return
    errors = 0
    with maps_lock():
        state = load_state()
        for ready in sorted(inbox.glob("*.ready.json")):
            try:
                import_one(state, ready)
            except Exception as e:  # noqa: BLE001 — eine Kachel darf die anderen nicht aufhalten
                errors += 1
                log(f"! {ready.name}: {e}")
                # nicht noch einmal versuchen (sonst startet die .path-Unit immer wieder);
                # der Kartenbau-Rechner lädt beim nächsten Lauf neu hoch
                failed = ready.with_name(ready.name.replace(".ready.json", ".failed.json"))
                try:
                    data = read_json_file(ready) or {}
                    data = data if isinstance(data, dict) else {}
                    data["error"] = str(e)[:500]
                    data["at"] = time.time()
                    atomic_write_json(failed, data)
                except OSError:
                    pass
                ready.unlink(missing_ok=True)
        # Reste abgebrochener Uploads aufräumen
        for p in inbox.iterdir():
            try:
                if age_days(p.stat().st_mtime) < INBOX_STALE_DAYS or p.name.endswith(".ready.json"):
                    continue
                shutil.rmtree(p) if p.is_dir() else p.unlink()
                log(f"alter Upload entfernt: {p.name}")
            except OSError as e:
                log(f"! {p.name}: {e}")
    if errors:
        sys.exit(1)


# =============================================================================
# BEFEHLE
# =============================================================================
def age_days(ts):
    return (time.time() - ts) / 86400 if ts else 1e9


def cmd_run(only_tile=None, force=False):
    check_tools()
    for kind in KINDS:
        (Paths.maps / kind).mkdir(parents=True, exist_ok=True)
    if not trails_available():
        log(f"! Wege-Ebene übersprungen: {TRAILS_JAR} fehlt (deploy/setup.sh übersetzt sie)")
    state = load_state()
    tiles = registered_tiles()
    if only_tile:
        if only_tile not in tiles:
            sys.exit(f"{only_tile} ist am Server nicht registriert (segments4).")
        tiles = [only_tile]
    if not tiles:
        log("Keine BRouter-Kacheln registriert — nichts zu tun.")
        return

    errors = 0
    try:
        # mit --tile nur die Auszüge für diese Kachel; ein späterer voller Lauf
        # merkt, dass Kacheln fehlen, und lädt dann alles
        rt = [x for x in tiles if state["tiles"].get(x, {}).get("map_src") != "osm"]
        if rt:                                  # selbst gebaute Kacheln haben eigene Routen
            update_routes(state, rt, force=False)
    except Exception as e:  # noqa: BLE001 — ohne neue Routen weiter mit den alten (oder ohne)
        errors += 1
        log(f"! OSM-Routen: {e}")
    atomic_write_json(Paths.maps_state, state)
    routes_at = f"{state.get('routes', {}).get('at', 0):.3f}" if routes_files() else 0

    build = None
    for name in tiles:
        bbox = tile_bbox(name)
        t = state["tiles"].setdefault(name, {})
        map_file = Paths.maps / "map" / f"{name}.pmtiles"
        terrain_file = Paths.maps / "terrain" / f"{name}.pmtiles"
        try:
            if t.get("map_src") == "osm":
                # selbst gebaut (build-osm): Grundkarte und Wege-Ebene nicht anrühren
                atomic_write_json(Paths.maps_state, state)
                continue
            # --- Grundkarte ---
            if force or not map_file.is_file() or age_days(t.get("map_at")) >= MAP_REFRESH_DAYS:
                if build is None:
                    build = latest_protomaps_build()
                    log(f"Protomaps-Build {build[0]}")
                if build[0] != t.get("map_build") or force or not map_file.is_file():
                    need = max(MIN_FREE_BYTES, 2 * (map_file.stat().st_size if map_file.is_file() else 0))
                    if free_bytes(Paths.maps) < need:
                        raise RuntimeError("zu wenig freier Speicher")
                    log(f"{name}: Grundkarte (bis Zoom {MAP_MAXZOOM}) …")
                    t0 = time.monotonic()
                    run_extract(build[1], map_file, bbox, MAP_MAXZOOM)
                    t.update(map_build=build[0], map_at=time.time())
                    log(f"{name}: Grundkarte {map_file.stat().st_size / 1e6:.0f} MB "
                        f"({time.monotonic() - t0:.0f} s)")
                else:
                    t["map_at"] = time.time()
            # --- Höhendaten ---
            if force or not terrain_file.is_file() or age_days(t.get("terrain_at")) >= TERRAIN_REFRESH_DAYS:
                if free_bytes(Paths.maps) < MIN_FREE_BYTES:
                    raise RuntimeError("zu wenig freier Speicher")
                log(f"{name}: Höhendaten (bis Zoom {TERRAIN_MAXZOOM}) …")
                t0 = time.monotonic()
                run_extract(TERRAIN_URL, terrain_file, bbox, TERRAIN_MAXZOOM)
                t["terrain_at"] = time.time()
                log(f"{name}: Höhendaten {terrain_file.stat().st_size / 1e6:.0f} MB "
                    f"({time.monotonic() - t0:.0f} s)")
            # --- Wege-Ebene (aus dem Segment, nur wenn es sich geändert hat) ---
            trails_file = Paths.maps / "trails" / f"{name}.pmtiles"
            rd5 = Paths.segments / f"{name}.rd5"
            st = rd5.stat()
            src_key = f"{st.st_size}:{int(st.st_mtime)}:{TRAILS_FORMAT}:{routes_at}"
            if trails_available() and (force or not trails_file.is_file() or t.get("trails_src") != src_key):
                log(f"{name}: Wege-Ebene …")
                t0 = time.monotonic()
                build_trails(name, trails_file)
                t["trails_src"] = src_key
                log(f"{name}: Wege-Ebene {trails_file.stat().st_size / 1e6:.1f} MB "
                    f"({time.monotonic() - t0:.0f} s)")
            t.pop("error", None)
        except Exception as e:  # noqa: BLE001 — eine Kachel darf die anderen nicht aufhalten
            errors += 1
            t["error"] = str(e)[:300]
            log(f"! {name}: {e}")
        atomic_write_json(Paths.maps_state, state)

    if not only_tile:
        remove_unregistered(state)
    write_manifest(state)
    atomic_write_json(Paths.maps_state, state)
    if errors:
        sys.exit(1)


def cmd_estimate():
    check_tools()
    date, url = latest_protomaps_build()
    print(f"Protomaps-Build {date}, Grundkarte bis Zoom {MAP_MAXZOOM}, "
          f"Höhendaten bis Zoom {TERRAIN_MAXZOOM}\n")
    Paths.maps.mkdir(parents=True, exist_ok=True)
    for name in registered_tiles():
        bbox = tile_bbox(name)
        for kind, src, z in (("map", url, MAP_MAXZOOM), ("terrain", TERRAIN_URL, TERRAIN_MAXZOOM)):
            out = run_extract(src, Paths.maps / f".estimate-{kind}.pmtiles", bbox, z, dry_run=True)
            line = next((l for l in reversed(out.splitlines())
                         if "archive size" in l or "transfer" in l.lower()), out[-200:])
            print(f"{name} {kind:8s} {line.strip()}")
    print(f"\nFrei auf {Paths.maps}: {free_bytes(Paths.maps) / 1e9:.1f} GB")


def cmd_routes(force, only_list, only_tile=None):
    tiles = registered_tiles()
    if only_tile:
        if only_tile not in tiles:
            sys.exit(f"{only_tile} ist am Server nicht registriert (segments4).")
        tiles = [only_tile]
    if only_list:
        with http_get(GEOFABRIK_INDEX) as resp:
            regions = select_regions(json.load(resp), tiles)
        for f in regions:
            print(f"{f['id']:30s} {f['url']}")
        print(f"\n{len(regions)} Auszüge für {len(tiles)} Kacheln")
        return
    state = load_state()
    update_routes(state, tiles, force=force)
    atomic_write_json(Paths.maps_state, state)


def run_logged(cmd, log_file, timeout, cwd=None):
    """Befehl ausführen, Ausgabe in log_file; bei Fehler die letzten Zeilen melden."""
    with open(log_file, "w") as lf:
        lf.write("$ " + " ".join(map(str, cmd)) + "\n\n")
        lf.flush()
        try:
            r = subprocess.run([str(c) for c in cmd], stdout=lf, stderr=subprocess.STDOUT,
                               timeout=timeout, cwd=cwd)
        except subprocess.TimeoutExpired:
            raise RuntimeError(f"{cmd[0]}: Zeitüberschreitung (Protokoll: {log_file})")
    if r.returncode != 0:
        lines = open(log_file, errors="replace").read().splitlines()
        # die eigentliche Ursache steht bei Java-Fehlern oben, nicht im Stacktrace am Ende
        causes = [l for l in lines if ("Exception" in l or "Error" in l) and not l.lstrip().startswith("at ")][:8]
        tail = "\n".join(causes + ["…"] + lines[-12:])
        raise RuntimeError(f"fehlgeschlagen ({r.returncode}), Protokoll {log_file}:\n{tail}")


def check_build_tools():
    for path, hint in ((OSMIUM_BIN, "osmium-tool (deploy/setup.sh)"),
                       (PLANETILER_JAR, "deploy/install-basemap-builder.sh"),
                       (TRAILS_JAR, "deploy/setup.sh"),
                       (BROUTER_JAR, "deploy/setup.sh")):
        if not os.path.exists(path):
            sys.exit(f"Fehlt: {path} — installieren mit {hint}")


def build_tile(name, src_pbfs, work, logs, build_map=True, precut=False):
    """Baut aus OSM-Daten (eine oder mehrere .osm.pbf, die die Kachel
    abdecken) die Paketdateien einer Kachel in den Ordner work.
    Gibt {art: Pfad} zurück (map nur mit build_map). Braucht das
    BRouter-Segment der Kachel in Paths.segments (für die Wege-Ebene).
    Gibt None zurück, wenn in der Kachel (fast) nichts liegt (Meer)."""
    w, s, e, n = tile_bbox(name)
    # 1. Ausschnitt der Kachel (mit etwas Rand)
    t0 = time.monotonic()
    m = 0.05
    parts = []
    if precut:                                   # erste Datei schon auf die Kachel (mit Rand) zugeschnitten
        os.replace(src_pbfs[0], work / "precut.osm.pbf")
        parts.append(work / "precut.osm.pbf")
        src_pbfs = src_pbfs[1:]
    for i, f in enumerate(src_pbfs):
        part = work / f"part{i}.osm.pbf"
        osmium("extract", "-b", f"{w - m},{s - m},{e + m},{n + m}", "-s", "complete_ways",
               f, "-o", part, "--overwrite")
        parts.append(part)
    tile_pbf = work / "tile.osm.pbf"
    if len(parts) == 1:
        os.replace(parts[0], tile_pbf)
    else:
        # Auszüge verschiedener Tage überlappen an den Grenzen: dieselben
        # Knoten/Wege kommen dann in zwei Versionen vor (merge behält beide,
        # Planetiler bricht mit „Nodes must be sorted ascending by ID“ ab).
        # time-filter lässt je Objekt nur die neueste Version übrig.
        merged = work / "merged.osm.pbf"
        osmium("merge", *parts, "-o", merged, "--overwrite")
        for p in parts:
            p.unlink()
        osmium("time-filter", merged, "-o", tile_pbf, "--overwrite")
        merged.unlink()
    size = tile_pbf.stat().st_size
    log(f"{name}: Ausschnitt {size / 1e6:.0f} MB ({time.monotonic() - t0:.0f} s)")
    if size < EMPTY_TILE_BYTES:
        return None
    out = {}

    # 2. Grundkarte mit Planetiler (Protomaps-Profil)
    if build_map:
        t0 = time.monotonic()
        pl_dir = Paths.maps / ".planetiler"        # Zusatzdaten (Küsten, Natural Earth …) bleiben hier
        pl_dir.mkdir(parents=True, exist_ok=True)
        map_tmp = work / "map.pmtiles"
        plog = logs / f"{name}-planetiler.log"
        log(f"{name}: Grundkarte mit Planetiler … (Protokoll: {plog})")
        run_logged([JAVA_BIN, f"-Xmx{PLANETILER_HEAP}", "-jar", PLANETILER_JAR,
                    f"--osm_path={tile_pbf}", f"--output={map_tmp}", "--force", "--download",
                    f"--bounds={w},{s},{e},{n}", f"--maxzoom={MAP_MAXZOOM}",
                    f"--threads={PLANETILER_THREADS}",
                    "--nodemap-type=sparsearray", "--nodemap-storage=mmap", "--storage=mmap",
                    f"--tmpdir={work / 'tmp'}"],
                   plog, PLANETILER_TIMEOUT_S, cwd=pl_dir)
        if not map_tmp.is_file() or map_tmp.stat().st_size < 1024:
            raise RuntimeError("Planetiler hat keine Karte erzeugt")
        shutil.rmtree(work / "tmp", ignore_errors=True)
        log(f"{name}: Grundkarte {map_tmp.stat().st_size / 1e6:.0f} MB ({time.monotonic() - t0:.0f} s)")
        out["map"] = map_tmp

    # 3. Wege, Routen und POIs
    t0 = time.monotonic()
    routes = work / "routes.pbf"
    osmium("tags-filter", tile_pbf, ROUTE_FILTER, "-o", routes, "--overwrite")
    osmium("tags-filter", routes, "r/route", "-R", "-o", work / "rels.pbf", "--overwrite")
    osmium("cat", work / "rels.pbf", "-t", "relation", "-o", work / "rels.opl.gz", "--overwrite")
    osmium("add-locations-to-ways", routes, "-o", work / "ways.opl.gz", "--overwrite")
    osmium("tags-filter", tile_pbf, *POI_FILTER, "-o", work / "pois.pbf", "--overwrite")
    osmium("add-locations-to-ways", work / "pois.pbf", "-o", work / "pois.opl.gz", "--overwrite")
    # Hausnummern (Knoten und Gebäude mit addr:housenumber): für die Karte und die Suche
    osmium("tags-filter", tile_pbf, "nw/addr:housenumber", "-o", work / "addr.pbf", "--overwrite")
    osmium("add-locations-to-ways", work / "addr.pbf", "-o", work / "addr.opl.gz", "--overwrite")
    (work / "addr.pbf").unlink()
    # Felswände (natural=cliff) als Linien für die Wege-Ebene
    osmium("tags-filter", tile_pbf, "w/natural=cliff", "-o", work / "cliffs.pbf", "--overwrite")
    osmium("add-locations-to-ways", work / "cliffs.pbf", "-o", work / "cliffs.opl.gz", "--overwrite")
    (work / "cliffs.pbf").unlink()
    trails_tmp = work / "trails.pmtiles"
    txt = build_trails(name, trails_tmp, work / "rels.opl.gz", work / "ways.opl.gz", work / "pois.opl.gz",
                       work / "addr.opl.gz", work / "routes.tsv", work / "cliffs.opl.gz")
    for line in txt.splitlines():
        if line.strip().startswith(("OSM:", "POIs:", "Hausnummern:", "Routen für die Suche:", "Felswände:")):
            log(f"  {line.strip()}")
    log(f"{name}: Wege-Ebene {trails_tmp.stat().st_size / 1e6:.1f} MB ({time.monotonic() - t0:.0f} s)")
    out["trails"] = trails_tmp

    # 4. Suchdatei: Orte, Gewässer, Pässe, Straßen, POIs
    t0 = time.monotonic()
    osmium("tags-filter", tile_pbf, *SEARCH_FILTER, "-o", work / "places.pbf", "--overwrite")
    osmium("add-locations-to-ways", work / "places.pbf", "-o", work / "places.opl.gz", "--overwrite")
    osmium("tags-filter", tile_pbf, "w/highway", "-o", work / "hw.pbf", "--overwrite")
    osmium("tags-filter", work / "hw.pbf", "w/name", "-o", work / "streets.pbf", "--overwrite")
    (work / "hw.pbf").unlink()
    osmium("add-locations-to-ways", work / "streets.pbf", "-o", work / "streets.opl.gz", "--overwrite")
    search_tmp = work / "search.tsv.gz"
    addr_tmp = work / "addr.bin"
    txt = run_java_tool("com.andromedaexplorer.trails.SearchIndex",
                        ["--tile", name, "--places", work / "places.opl.gz", "--streets", work / "streets.opl.gz",
                         "--pois", work / "pois.opl.gz", "--addr", work / "addr.opl.gz", "--addr-out", addr_tmp,
                         "--extra", work / "routes.tsv", "--out", search_tmp], heap=SEARCH_HEAP)
    for line in txt.splitlines():
        if line.strip().startswith("Suche:"):
            log(f"  {line.strip()[:300]}")
    log(f"{name}: Suchdatei {search_tmp.stat().st_size / 1e6:.1f} MB, Hausnummern "
        f"{addr_tmp.stat().st_size / 1e6:.1f} MB ({time.monotonic() - t0:.0f} s)")
    out["search"] = search_tmp
    out["addr"] = addr_tmp
    # Zwischendateien weg, nur die Ergebnisse bleiben
    keep = {p.name for p in out.values()}
    for p in work.iterdir():
        if p.name not in keep:
            shutil.rmtree(p) if p.is_dir() else p.unlink()
    return out


def cmd_build_osm(name, force=False, keep_map=False):
    """Probebau am Server: Kartenpaket einer Kachel aus Geofabrik-Auszügen."""
    if name not in registered_tiles():
        sys.exit(f"{name} ist am Server nicht registriert (segments4).")
    check_build_tools()
    state = load_state()
    t = state["tiles"].setdefault(name, {})
    t_start = time.monotonic()

    # 1. Geofabrik-Auszüge (bleiben liegen, für spätere Läufe und Änderungsdateien)
    osm_dir = Paths.maps / ".osm"
    osm_dir.mkdir(parents=True, exist_ok=True)
    known = state.setdefault("osm", {})
    with http_get(GEOFABRIK_INDEX) as resp:
        regions = select_regions(json.load(resp), [name])
    log(f"{name}: {len(regions)} Geofabrik-Auszüge")
    files = []
    for i, reg in enumerate(regions, 1):
        pbf = osm_dir / f"{reg['id'].replace('/', '_')}.osm.pbf"
        k = known.get(reg["id"], {})
        if force or not pbf.is_file() or age_days(k.get("at")) >= OSM_REFRESH_DAYS:
            if free_bytes(Paths.maps) < MIN_FREE_BYTES:
                raise RuntimeError("zu wenig freier Speicher")
            t0 = time.monotonic()
            download(reg["url"], pbf)
            os.chmod(pbf, 0o644)
            known[reg["id"]] = {"at": time.time(), "size": pbf.stat().st_size}
            atomic_write_json(Paths.maps_state, state)
            log(f"  [{i}/{len(regions)}] {reg['id']}: {pbf.stat().st_size / 1e6:.0f} MB geladen "
                f"({time.monotonic() - t0:.0f} s)")
        else:
            log(f"  [{i}/{len(regions)}] {reg['id']}: vorhanden")
        files.append(pbf)

    work = Paths.maps / ".build" / name
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    logs = Paths.maps / ".build"
    try:
        reuse = keep_map and t.get("map_src") == "osm" and kind_path("map", name).is_file()
        if reuse:
            log(f"{name}: Grundkarte bleibt (--keep-map)")
        out = build_tile(name, files, work, logs, build_map=not reuse)
        if out is None:
            raise RuntimeError("Kachel ist leer")
        build = datetime.datetime.now().strftime("osm-%Y%m%d-%H%M")
        publish_tile(state, name, out, build, keep_map=reuse)
        log(f"{name}: fertig in {(time.monotonic() - t_start) / 60:.0f} min — Stand {t['map_build']}")
    finally:
        shutil.rmtree(work, ignore_errors=True)


def publish_tile(state, name, files, build, keep_map=False, sums=None):
    """Fertige Dateien einer Kachel an ihren Platz (atomar je Datei) und
    Manifest neu schreiben. files: {art: Pfad}; build: Stand, z. B. osm-20261121-0300."""
    t = state["tiles"].setdefault(name, {})
    for kind, src in files.items():
        dest = kind_path(kind, name)
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(f".{dest.name}.tmp")
        shutil.move(str(src), str(tmp))
        os.chmod(tmp, 0o644)
        os.replace(tmp, dest)
        state["hashes"].pop(str(dest), None)
        if sums and kind in sums:                  # Prüfsumme schon bekannt: nicht noch einmal rechnen
            st = dest.stat()
            state["hashes"][str(dest)] = {"key": f"{st.st_size}:{int(st.st_mtime)}", "sha256": sums[kind]}
    if "terrain" in files:
        t["terrain_at"] = time.time()
    if keep_map:
        t["trails_src"] = build
        build = t.get("map_build", build).split("+")[0] + "+" + build[4:]   # Version ändert sich → App sieht das Update
        t["map_build"] = build
    else:
        t.update(map_src="osm", map_build=build, map_at=time.time(), trails_src=build)
    t.pop("error", None)
    atomic_write_json(Paths.maps_state, state)
    write_manifest(state)


def cmd_status():
    state = load_state()
    man = read_json_file(Paths.maps / "manifest.json") or {}
    print(f"Manifest: {man.get('updated', '—')}, {len(man.get('tiles', {}))} Pakete")
    for name in registered_tiles():
        t = state["tiles"].get(name, {})
        sizes = []
        for kind in KINDS:
            p = kind_path(kind, name)
            sizes.append(f"{kind} {p.stat().st_size / 1e6:.0f} MB" if p.is_file() else f"{kind} —")
        err = f"  FEHLER: {t['error']}" if t.get("error") else ""
        src = "eigener Bau" if t.get("map_src") == "osm" else "Protomaps"
        print(f"  {name}: {', '.join(sizes)}, {src} {t.get('map_build', '—')}{err}")
    r = state.get("routes", {})
    if r.get("at"):
        print(f"OSM-Routen: Stand {datetime.datetime.fromtimestamp(r['at']):%Y-%m-%d}, "
              f"{len(r.get('regions', []))} Auszüge ({r.get('downloaded', 0) / 1e9:.1f} GB geladen), "
              f"für {len(r.get('tiles', []))} Kacheln")
    else:
        print("OSM-Routen: noch nicht geladen")
    print(f"Frei: {free_bytes(Paths.maps if Paths.maps.exists() else Paths.brouter) / 1e9:.1f} GB")


def main():
    ap = argparse.ArgumentParser(description="Offline-Kartenpakete erzeugen")
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="Pakete erzeugen bzw. aktualisieren")
    r.add_argument("--tile", help="nur diese Kachel, z. B. E15_N45")
    r.add_argument("--force", action="store_true", help="auch wenn aktuell")
    sub.add_parser("import", help="vom Kartenbau-Rechner hochgeladene Kacheln prüfen und freischalten")
    sub.add_parser("manifest", help="nur manifest.json neu schreiben (z. B. nach neuen Segmenten)")
    sub.add_parser("estimate", help="Größen abschätzen (lädt nichts)")
    sub.add_parser("status", help="Stand anzeigen")
    ro = sub.add_parser("routes", help="nur die OSM-Routendaten aktualisieren (danach run)")
    ro.add_argument("--force", action="store_true", help="auch wenn aktuell")
    ro.add_argument("--list", action="store_true", help="nur anzeigen, welche Auszüge geladen würden")
    ro.add_argument("--tile", help="nur für diese Kachel, z. B. E15_N45")
    bo = sub.add_parser("build-osm", help="Kartenpaket einer Kachel selbst bauen (Probebetrieb)")
    bo.add_argument("--tile", required=True, help="z. B. E15_N45")
    bo.add_argument("--force", action="store_true", help="Geofabrik-Auszüge neu laden")
    bo.add_argument("--keep-map", action="store_true", help="vorhandene selbst gebaute Grundkarte behalten (nur Wege-Ebene und Suche neu)")
    a = ap.parse_args()
    os.umask(0o022)
    if a.cmd == "run":
        with maps_lock():
            cmd_run(a.tile, a.force)
    elif a.cmd == "build-osm":
        with maps_lock():
            cmd_build_osm(a.tile, a.force, a.keep_map)
    elif a.cmd == "import":
        cmd_import()
    elif a.cmd == "manifest":
        cmd_manifest()
    elif a.cmd == "routes":
        cmd_routes(a.force, a.list, a.tile)
    elif a.cmd == "estimate":
        cmd_estimate()
    else:
        cmd_status()


if __name__ == "__main__":
    main()
