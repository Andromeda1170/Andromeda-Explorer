#!/usr/bin/env python3
"""
map-builder — Kartenpakete auf einem eigenen Rechner bauen und hochladen
========================================================================

Läuft auf einem Rechner daheim (nicht am Server), ohne sudo, unbeaufsichtigt:

  1. hält eine OSM-Datei für die ganze Region aktuell (Europa: einmal
     ~33 GB von Geofabrik, danach nur die Änderungen mit pyosmium-up-to-date)
  2. schneidet daraus die 5°-Kacheln (mehrere pro Durchgang)
  3. baut je Kachel Grundkarte, Wege-Ebene, Suche, Hausnummern und
     (alle 180 Tage) Höhendaten — mit denselben Funktionen wie map-packager
  4. lädt jede fertige Kachel per rsync in den Eingang am Server
     (eigener SSH-Schlüssel, darf nur dorthin schreiben). Der Server prüft
     die Prüfsummen und schaltet die Kachel selbst frei (map-import.path).

Bereits hochgeladene Kacheln mit demselben Datenstand werden übersprungen:
nach einem Abbruch macht der nächste Lauf dort weiter.

Aufruf:
    map-builder.py run [--tile E15_N45] [--no-update] [--force]
    map-builder.py tiles     Kacheln der Region und ob der Server sie kennt
    map-builder.py status    Stand anzeigen

Einrichtung: docs/MAP-BUILDER.md und deploy/install-builder.sh.
Konfiguration: ~/andromeda-builder/builder.json (siehe unten DEFAULTS).
"""

import argparse
import datetime
import email.utils
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HOME = Path(os.environ.get("ANDROMEDA_BUILDER_HOME", Path.home() / "andromeda-builder")).expanduser()

DEFAULTS = {
    # Server: Pakete hochladen (SSH) und Segmente/lookups.dat holen (HTTPS)
    "server": "andromeda-explorer.com",
    "upload_user": "andromeda-mapup",
    "ssh_key": str(HOME / "keys" / "map-upload"),
    "origin": "https://andromeda-explorer.com",
    # Region: Geofabrik-Datei und Ausdehnung (west, süd, ost, nord) in Grad
    "region": "europe",
    "region_url": "https://download.geofabrik.de/europe-latest.osm.pbf",
    "region_bbox": [-25, 35, 45, 72],
    "tiles": [],                 # leer = alle Kacheln der Region, die am Server registriert sind
    "extra_refresh_days": 30,    # Nachbarauszüge (Kacheln am Rand der Region) so oft neu
    "batch": 6,                  # so viele Kacheln schneidet osmium in einem Durchgang
    "terrain_days": 180,         # Höhendaten so oft neu
    "planetiler_heap": "10g",
    "planetiler_threads": "6",
    "upload_bwlimit_kbps": 0,    # 0 = ungebremst
}

BUILD_FORMAT = 1                 # erhöhen, wenn sich der Bau ändert → alle Kacheln neu


def load_config():
    cfg = dict(DEFAULTS)
    f = HOME / "builder.json"
    if f.is_file():
        cfg.update(json.loads(f.read_text()))
    return cfg


CFG = load_config()

# map-packager benutzt Paths aus andromeda_lib (über ANDROMEDA_DATA) und
# Werkzeugpfade aus der Umgebung: vor dem Laden setzen.
os.environ.setdefault("ANDROMEDA_DATA", str(HOME / "data"))
os.environ.setdefault("ANDROMEDA_ORIGIN", CFG["origin"])
for var, rel in (("ANDROMEDA_BROUTER_JAR", "lib/brouter.jar"),
                 ("ANDROMEDA_TRAILS_JAR", "lib/andromeda-trails.jar"),
                 ("ANDROMEDA_PLANETILER_JAR", "lib/protomaps-basemap.jar"),
                 ("ANDROMEDA_PMTILES", "bin/pmtiles")):
    os.environ.setdefault(var, str(HOME / rel))
os.environ.setdefault("ANDROMEDA_PLANETILER_HEAP", CFG["planetiler_heap"])
os.environ.setdefault("ANDROMEDA_PLANETILER_THREADS", str(CFG["planetiler_threads"]))
os.environ.setdefault("ANDROMEDA_TRAILS_HEAP", "3g")
os.environ.setdefault("ANDROMEDA_SEARCH_HEAP", "4g")

sys.path.insert(0, str(Path(__file__).resolve().parent))
_spec = importlib.util.spec_from_file_location("map_packager", Path(__file__).resolve().parent / "map-packager.py")
mp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mp)
from andromeda_lib import Paths, atomic_write_json, read_json_file  # noqa: E402

log = mp.make_logger("map-builder")
mp.log = log

OSM_DIR = HOME / "osm"
WORK = HOME / "work"
OUTBOX = HOME / "outbox"
STATE = HOME / "builder-state.json"
LOGS = HOME / "logs"


# =============================================================================
# HILFSFUNKTIONEN
# =============================================================================
def load_state():
    s = read_json_file(STATE)
    s = s if isinstance(s, dict) else {}
    s.setdefault("tiles", {})
    return s


def save_state(s):
    atomic_write_json(STATE, s)


def region_pbf():
    return OSM_DIR / f"{CFG['region']}.osm.pbf"


def tiles_in_region():
    if CFG["tiles"]:
        return list(CFG["tiles"])
    w, s, e, n = CFG["region_bbox"]
    out = []
    lat = (s // 5) * 5
    while lat < n:
        lon = (w // 5) * 5
        while lon < e:
            out.append(f"{'E' if lon >= 0 else 'W'}{abs(lon)}_{'N' if lat >= 0 else 'S'}{abs(lat)}")
            lon += 5
        lat += 5
    return out


def http_fetch(url, dest, only_if_newer=True):
    """Lädt url nach dest. True = neu geladen, False = unverändert,
    None = gibt es nicht (404)."""
    headers = {"User-Agent": mp.USER_AGENT + " map-builder"}
    if only_if_newer and dest.is_file():
        headers["If-Modified-Since"] = email.utils.formatdate(dest.stat().st_mtime, usegmt=True)
    req = urllib.request.Request(url, headers=headers)
    tmp = dest.with_name(dest.name + ".tmp")
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            with open(tmp, "wb") as f:
                shutil.copyfileobj(r, f, 1 << 20)
            lm = r.headers.get("Last-Modified")
    except urllib.error.HTTPError as e:
        tmp.unlink(missing_ok=True)
        if e.code == 304:
            return False
        if e.code == 404:
            return None
        raise
    os.replace(tmp, dest)
    if lm:
        try:
            ts = email.utils.parsedate_to_datetime(lm).timestamp()
            os.utime(dest, (ts, ts))
        except (TypeError, ValueError, OverflowError):
            pass
    return True


def osm_timestamp(pbf):
    """Datenstand der OSM-Datei (aus dem Dateikopf)."""
    r = subprocess.run([mp.OSMIUM_BIN, "fileinfo", "-g", "header.option.osmosis_replication_timestamp", str(pbf)],
                       capture_output=True, text=True, timeout=600)
    ts = r.stdout.strip()
    if r.returncode != 0 or not ts:
        r = subprocess.run([mp.OSMIUM_BIN, "fileinfo", "-g", "header.option.timestamp", str(pbf)],
                           capture_output=True, text=True, timeout=600)
        ts = r.stdout.strip()
    return ts or datetime.datetime.fromtimestamp(pbf.stat().st_mtime, datetime.timezone.utc).strftime(
        "%Y-%m-%dT%H:%M:%SZ")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


# =============================================================================
# SCHRITTE
# =============================================================================
def update_osm():
    """Regionsdatei holen (einmal) bzw. mit den Änderungen aktualisieren."""
    OSM_DIR.mkdir(parents=True, exist_ok=True)
    pbf = region_pbf()
    if not pbf.is_file():
        log(f"{CFG['region']}: erstmaliger Download von {CFG['region_url']} …")
        t0 = time.monotonic()
        tmp = pbf.with_name(pbf.name + ".tmp")
        r = subprocess.run(["curl", "-fL", "--retry", "5", "--retry-delay", "60", "-C", "-",
                            "-A", mp.USER_AGENT + " map-builder", "-o", str(tmp), CFG["region_url"]])
        if r.returncode != 0:
            raise RuntimeError(f"Download fehlgeschlagen ({r.returncode}); der nächste Lauf setzt fort")
        os.replace(tmp, pbf)
        log(f"{CFG['region']}: {pbf.stat().st_size / 1e9:.1f} GB ({(time.monotonic() - t0) / 60:.0f} min)")
        return
    up = shutil.which("pyosmium-up-to-date")
    if not up:
        raise RuntimeError("pyosmium-up-to-date fehlt (deploy/install-builder.sh)")
    log(f"{CFG['region']}: Änderungen einspielen (Stand bisher {osm_timestamp(pbf)}) …")
    t0 = time.monotonic()
    # --size: höchstens so viele MB Änderungen pro Durchgang; wiederholen, bis aktuell
    for _ in range(20):
        r = subprocess.run([up, "-v", "--size", "2000", str(pbf)], capture_output=True, text=True,
                           timeout=6 * 3600)
        out = (r.stdout + r.stderr).strip()
        if r.returncode == 0:                    # aktuell
            break
        if r.returncode == 1:                    # weitere Änderungen vorhanden
            continue
        raise RuntimeError(f"pyosmium-up-to-date fehlgeschlagen ({r.returncode}): {out[-400:]}")
    log(f"{CFG['region']}: Stand {osm_timestamp(pbf)} ({(time.monotonic() - t0) / 60:.0f} min)")


def fetch_common():
    """lookups.dat vom Server (passend zu dessen Segmenten)."""
    Paths.profiles.mkdir(parents=True, exist_ok=True)
    r = http_fetch(f"{CFG['origin']}/maps/common/lookups.dat", Paths.profiles / "lookups.dat")
    if r is None:
        raise RuntimeError("lookups.dat am Server nicht gefunden")


_SERVER_TILES = False   # noch nicht abgefragt


def server_tiles():
    """Registrierte Kacheln laut /maps/segments4/index.json (eine Anfrage
    statt einer je Kachel). None, wenn der Server die Liste nicht liefert."""
    global _SERVER_TILES
    if _SERVER_TILES is False:
        _SERVER_TILES = None
        req = urllib.request.Request(f"{CFG['origin']}/maps/segments4/index.json",
                                     headers={"User-Agent": mp.USER_AGENT + " map-builder"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                data = json.loads(r.read(4 * 1024 * 1024))
            if isinstance(data.get("tiles"), dict):
                _SERVER_TILES = set(data["tiles"])
        except (OSError, ValueError, AttributeError) as e:
            log(f"index.json nicht lesbar ({e}), prüfe Kacheln einzeln")
    return _SERVER_TILES


def fetch_segment(name):
    """BRouter-Segment der Kachel vom eigenen Server. None = dort nicht registriert."""
    Paths.segments.mkdir(parents=True, exist_ok=True)
    dest = Paths.segments / f"{name}.rd5"
    r = http_fetch(f"{CFG['origin']}/maps/segments4/{name}.rd5", dest)
    if r is None:
        dest.unlink(missing_ok=True)
        return None
    return dest


_INDEX = None


def geofabrik_index():
    global _INDEX
    if _INDEX is None:
        with mp.http_get(mp.GEOFABRIK_INDEX) as r:
            _INDEX = json.load(r)
    return _INDEX


def extra_sources(name):
    """Kacheln am Rand der Region (z. B. Mittelmeerküste, Grenze zu Asien)
    reichen in Gebiete, die nicht in der Regionsdatei sind. Dafür die
    passenden Geofabrik-Auszüge der Nachbarn dazunehmen (zwischengespeichert,
    höchstens alle extra_refresh_days neu geladen)."""
    idx = geofabrik_index()
    parent = {f["properties"]["id"]: f["properties"].get("parent")
              for f in idx.get("features", []) if f.get("properties", {}).get("id")}

    def in_region(i):
        seen = set()
        while i and i not in seen:
            if i == CFG["region"]:
                return True
            seen.add(i)
            i = parent.get(i)
        return False

    out = []
    d = OSM_DIR / "extra"
    d.mkdir(parents=True, exist_ok=True)
    for reg in mp.select_regions(idx, [name]):
        if in_region(reg["id"]):
            continue
        pbf = d / f"{reg['id'].replace('/', '_')}.osm.pbf"
        if not pbf.is_file() or mp.age_days(pbf.stat().st_mtime) >= CFG["extra_refresh_days"]:
            log(f"{name}: Nachbarauszug {reg['id']} …")
            if http_fetch(reg["url"], pbf, only_if_newer=False) is None:
                log(f"! {reg['id']}: nicht gefunden")
                continue
            os.utime(pbf)                      # Alter ab dem Laden zählen
        out.append(pbf)
    return out


def cut_tiles(names, ts):
    """Kacheln (mit Rand) in einem osmium-Durchgang aus der Regionsdatei schneiden."""
    cut = WORK / "cut"
    shutil.rmtree(cut, ignore_errors=True)
    cut.mkdir(parents=True)
    m = 0.05
    extracts = []
    for name in names:
        w, s, e, n = mp.tile_bbox(name)
        extracts.append({"output": f"{name}.osm.pbf", "bbox": [w - m, s - m, e + m, n + m]})
    conf = cut / "extracts.json"
    conf.write_text(json.dumps({"directory": str(cut), "extracts": extracts}))
    t0 = time.monotonic()
    mp.osmium("extract", "-c", conf, "-s", "complete_ways", "--set-bounds", region_pbf(), "--overwrite")
    log(f"{len(names)} Kacheln geschnitten ({time.monotonic() - t0:.0f} s): {', '.join(names)}")
    return {name: cut / f"{name}.osm.pbf" for name in names}


def build_one(name, pbf, st, ts):
    """Eine Kachel bauen; Ergebnis in outbox/<KACHEL>/ mit ready.json."""
    t_start = time.monotonic()
    work = WORK / name
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    LOGS.mkdir(parents=True, exist_ok=True)
    try:
        out = mp.build_tile(name, [pbf, *extra_sources(name)], work, LOGS, build_map=True, precut=True)
        if out is None:
            log(f"{name}: leer (Meer) — kein Paket")
            st["empty_ts"] = ts
            return False
        t = st.get("terrain_at", 0)
        if mp.age_days(t) >= CFG["terrain_days"]:
            log(f"{name}: Höhendaten …")
            tf = work / "terrain.pmtiles"
            mp.run_extract(mp.TERRAIN_URL, tf, mp.tile_bbox(name), mp.TERRAIN_MAXZOOM)
            out["terrain"] = tf
        box = OUTBOX / name
        shutil.rmtree(box, ignore_errors=True)
        box.mkdir(parents=True)
        files = {}
        for kind, src in out.items():
            dest = box / mp.UPLOAD_FILES[kind]
            shutil.move(str(src), str(dest))
            files[kind] = {"size": dest.stat().st_size, "sha256": sha256_file(dest)}
        ready = {
            "format": "andromeda-upload/1",
            "tile": name,
            "build": datetime.datetime.now().strftime("osm-%Y%m%d-%H%M"),
            "osm_timestamp": ts,
            "files": files,
        }
        atomic_write_json(OUTBOX / f"{name}.ready.json", ready)
        mb = sum(f["size"] for f in files.values()) / 1e6
        log(f"{name}: gebaut in {(time.monotonic() - t_start) / 60:.0f} min ({mb:.0f} MB)")
        return True
    finally:
        shutil.rmtree(work, ignore_errors=True)


def upload_one(name):
    """Dateien hochladen, ready.json zuletzt (erst dann schaltet der Server frei)."""
    ssh = (f"ssh -i {CFG['ssh_key']} -o BatchMode=yes -o IdentitiesOnly=yes "
           f"-o ServerAliveInterval=30 -o StrictHostKeyChecking=accept-new")
    dest = f"{CFG['upload_user']}@{CFG['server']}:"
    base = ["rsync", "-rtp", "--partial", "--chmod=D2775,F664", "-e", ssh, "--timeout=300"]
    if CFG.get("upload_bwlimit_kbps"):
        base.append(f"--bwlimit={int(CFG['upload_bwlimit_kbps'])}")
    t0 = time.monotonic()
    for args in ([f"{OUTBOX / name}/", f"{dest}{name}/"],
                 [str(OUTBOX / f"{name}.ready.json"), dest]):
        ok = False
        for attempt in range(1, 4):
            r = subprocess.run(base + args, capture_output=True, text=True)
            if r.returncode == 0:
                ok = True
                break
            log(f"! {name}: Upload Versuch {attempt}: {(r.stdout + r.stderr).strip()[-300:]}")
            time.sleep(60 * attempt)
        if not ok:
            raise RuntimeError("Upload fehlgeschlagen")
    log(f"{name}: hochgeladen ({time.monotonic() - t0:.0f} s)")


# =============================================================================
# BEFEHLE
# =============================================================================
_tools_stamp = None


def tools_stamp():
    """Prüfsumme der Klassen in andromeda-trails.jar (Wege-Ebene, Suche).
    Ändert sich der Code, werden alle Kacheln neu gebaut. Zeitstempel im
    Archiv zählen nicht, ein erneutes install-builder.sh allein also auch nicht."""
    global _tools_stamp
    if _tools_stamp is None:
        import hashlib
        import zipfile
        h = hashlib.sha256()
        try:
            with zipfile.ZipFile(os.environ["ANDROMEDA_TRAILS_JAR"]) as z:
                for name in sorted(z.namelist()):
                    if name.endswith(".class"):
                        h.update(name.encode())
                        h.update(z.read(name))
            _tools_stamp = h.hexdigest()[:12]
        except (KeyError, OSError, zipfile.BadZipFile):
            _tools_stamp = "-"
    return _tools_stamp


def cmd_run(only=None, no_update=False, force=False):
    for d in (WORK, OUTBOX, LOGS):
        d.mkdir(parents=True, exist_ok=True)
    mp.check_build_tools()
    mp.check_tools()                          # pmtiles (Höhendaten)
    if not no_update:
        update_osm()
    pbf = region_pbf()
    if not pbf.is_file():
        sys.exit(f"{pbf} fehlt")
    ts = osm_timestamp(pbf)
    fetch_common()
    state = load_state()
    names = [only] if only else tiles_in_region()

    todo, missing, skipped = [], [], 0
    for name in names:
        st = state["tiles"].setdefault(name, {})
        if not force and st.get("empty_ts") == ts:
            skipped += 1
            continue
        reg = server_tiles()
        seg = fetch_segment(name) if reg is None or name in reg else None
        if seg is None:
            (Paths.segments / f"{name}.rd5").unlink(missing_ok=True)
            missing.append(name)
            continue
        key = (f"{ts}|{seg.stat().st_size}:{int(seg.stat().st_mtime)}|{mp.TRAILS_FORMAT}|{BUILD_FORMAT}"
               f"|{tools_stamp()}")
        if not force and st.get("uploaded") == key:
            skipped += 1
            continue
        todo.append((name, key))
    save_state(state)
    log(f"Datenstand {ts}: {len(todo)} Kacheln zu bauen, {skipped} aktuell"
        + (f", {len(missing)} am Server nicht registriert (Liste: map-builder.py tiles)" if missing else ""))

    errors = uploaded = 0
    # zuerst fertig gebaute, aber noch nicht hochgeladene Kacheln
    # (nicht mit --force: dann wird wirklich neu gebaut)
    for name, key in todo:
        st = state["tiles"][name]
        if not force and st.get("built") == key and (OUTBOX / f"{name}.ready.json").is_file():
            try:
                upload_one(name)
                st["uploaded"] = key
                st["uploaded_at"] = time.time()
                uploaded += 1
                save_state(state)
            except Exception as e:  # noqa: BLE001
                errors += 1
                log(f"! {name}: {e}")
    todo = [(n, k) for n, k in todo if state["tiles"][n].get("uploaded") != k]

    batch = max(1, int(CFG["batch"]))
    for i in range(0, len(todo), batch):
        part = todo[i:i + batch]
        try:
            cut = cut_tiles([n for n, _ in part], ts)
        except Exception as e:  # noqa: BLE001
            errors += len(part)
            log(f"! Schneiden {', '.join(n for n, _ in part)}: {e}")
            continue
        for name, key in part:
            st = state["tiles"][name]
            try:
                if not build_one(name, cut[name], st, ts):
                    save_state(state)
                    continue
                st["built"] = key
                if (OUTBOX / name / "terrain.pmtiles").is_file():
                    st["terrain_at"] = time.time()
                st.pop("error", None)
                save_state(state)
                upload_one(name)
                st["uploaded"] = key
                st["uploaded_at"] = time.time()
                uploaded += 1
                save_state(state)
            except Exception as e:  # noqa: BLE001 — eine Kachel darf die anderen nicht aufhalten
                errors += 1
                st["error"] = str(e)[:300]
                save_state(state)
                log(f"! {name}: {e}")
            finally:
                cut[name].unlink(missing_ok=True)
        shutil.rmtree(WORK / "cut", ignore_errors=True)

    if missing and only:
        log(f"{only} ist am Server nicht registriert — dort einmal ausführen:")
        log(f"  python3 /opt/andromeda/app/services/brouter-updater.py register {only}")
    log(f"Fertig: {uploaded} Kacheln hochgeladen, {errors} Fehler")
    if errors:
        sys.exit(1)


def _head(url):
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": mp.USER_AGENT + " map-builder"})
    try:
        with urllib.request.urlopen(req, timeout=30):
            return True
    except (urllib.error.URLError, OSError):
        return False


def cmd_tiles():
    have, missing = [], []
    reg = server_tiles()
    for name in tiles_in_region():
        ok = (name in reg) if reg is not None else _head(f"{CFG['origin']}/maps/segments4/{name}.rd5")
        (have if ok else missing).append(name)
    print(f"Region {CFG['region']}: {len(have)} Kacheln am Server registriert: {' '.join(have)}")
    # Kacheln, die nur Meer sind, gibt es bei brouter.de nicht
    avail = [n for n in missing if _head(f"https://brouter.de/brouter/segments4/{n}.rd5")]
    if avail:
        print(f"\n{len(avail)} weitere mit Land. Am SERVER einmal ausführen:")
        print(f"  python3 /opt/andromeda/app/services/brouter-updater.py register {' '.join(avail)}")
    else:
        print("Alle Kacheln mit Land sind registriert.")


def cmd_status():
    state = load_state()
    pbf = region_pbf()
    print(f"Ordner: {HOME}")
    print(f"Region {CFG['region']}: " + (f"{pbf.stat().st_size / 1e9:.1f} GB, Stand {osm_timestamp(pbf)}"
                                         if pbf.is_file() else "noch nicht geladen"))
    for name, st in sorted(state["tiles"].items()):
        if st.get("empty_ts") or not (st.get("built") or st.get("error")):
            continue
        up = st.get("uploaded_at")
        when = datetime.datetime.fromtimestamp(up).strftime("%Y-%m-%d %H:%M") if up else "—"
        err = f"  FEHLER: {st['error']}" if st.get("error") else ""
        print(f"  {name}: hochgeladen {when}{err}")
    print(f"Frei: {shutil.disk_usage(HOME).free / 1e9:.0f} GB")


def main():
    ap = argparse.ArgumentParser(description="Kartenpakete bauen und zum Server hochladen")
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="aktualisieren, bauen, hochladen")
    r.add_argument("--tile", help="nur diese Kachel, z. B. E15_N45")
    r.add_argument("--no-update", action="store_true", help="OSM-Datei nicht aktualisieren")
    r.add_argument("--force", action="store_true", help="auch Kacheln bauen, die aktuell sind")
    sub.add_parser("tiles", help="Kacheln der Region und ob der Server sie kennt")
    sub.add_parser("status", help="Stand anzeigen")
    a = ap.parse_args()
    HOME.mkdir(parents=True, exist_ok=True)
    if a.cmd == "run":
        lock = open(HOME / ".lock", "a")
        import fcntl
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit("Es läuft schon ein Bau.")
        cmd_run(a.tile, a.no_update, a.force)
    elif a.cmd == "tiles":
        cmd_tiles()
    else:
        cmd_status()


if __name__ == "__main__":
    main()
