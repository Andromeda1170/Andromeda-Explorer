#!/usr/bin/env python3
"""
tours-admin — Verwaltung der Touren
===================================

(vorher tourpack-admin.py)

Nur für den Betreiber: Passwort + TOTP. Caddy leitet /admin/* hierher.

- Bestand: auflisten, herunterladen, löschen,
  eigenes TourPack direkt veröffentlichen.
- Uploads: Aufbereiten anstoßen (→ tours-sanitizer), Ergebnis im
  Viewer ansehen, veröffentlichen oder ablehnen.
- Räumt verwaiste Dateien im Eingang und in staging/ auf.
- Konten (über tours-account): auflisten, sperren, „etabliert“ setzen,
  Schlüssel ersetzen, Änderungen seit einem Zeitpunkt zurücknehmen.
- Uploads etablierter Konten werden automatisch aufbereitet und
  veröffentlicht.
- Nichts wird sofort endgültig gelöscht: gelöschte Touren liegen 30 Tage
  in tours/trash/, ersetzte Fassungen in tours/versions/, Touren
  gesperrter Konten in tours/suspended/.

Veröffentlichen heißt: den Ordner aus staging/ nach
published/.tmp-<id>/ KOPIEREN (mit sauberen Rechten, Gruppe
andromeda-tours, nur lesbar), dann umbenennen. tours-api erfährt davon
über published/.changed.

Einrichtung (als root):
    sudo -u andromeda-admin … tours-admin.py init-config
    (bzw. deploy/setup.sh erklärt es)

Sicherheit:
- Passwort PBKDF2-SHA256 (300 000 Iterationen), TOTP nach RFC 6238,
  ein Code gilt nur einmal.
- Session-Cookie HttpOnly, Secure, SameSite=Strict, 8 h.
- Rate-Limits auf Login und Code-Eingabe.
- CSRF: SameSite=Strict + Pflicht-Header X-Admin-Request + Origin-Prüfung.

Nur vom Server selbst erreichbar: /internal/* für tours-account
(Nutzer löscht Tour oder Konto).

Schreibt: Paths.published, Paths.jobs, Paths.staging, Paths.inbox,
          Paths.trash, Paths.versions, Paths.suspended.
Liest:    CONFIG_DIR/admin.json
"""

import argparse
import base64
import errno
import getpass
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import shutil
import struct
import sys
import threading
import time
import zipfile
from pathlib import Path, PurePosixPath
from urllib.parse import parse_qs, quote, urlparse

from andromeda_lib import (
    APP_DIR, CONFIG_DIR, DATA_DIR, IMAGE_PATH_RE, MAX_IMAGE_BYTES, MAX_METADATA_BYTES,
    MAX_TOURPACK_BYTES, ORIGIN, PORT_ACCOUNT, PORT_ADMIN, PORT_BROUTER_UPDATER, PORT_SITE_STATS, PORT_TOURS_API, ROOT_FILES,
    SAFE_FILENAME_RE, SAFE_ID_RE, BaseHandler, Paths, SlidingWindowLimiter,
    atomic_write_json, build_tourpack_zip, dir_size, http_request,
    inspect_tourpack, make_logger, read_json_file, read_tour_dir_info,
    run_forever, serve, signal_published_changed, write_version_file,
)

log = make_logger("tours-admin")

CONFIG_FILE = CONFIG_DIR / "admin.json"
ADMIN_HTML_FILE = APP_DIR / "admin.html"
OVERVIEW_FILE = APP_DIR / "overview.geojson"   # Ländergrenzen (Natural Earth 1:110m) für die Kachelkarte

SESSION_HOURS = 8
SESSION_COOKIE = "andromeda_admin_session"
TOTP_STEP_S = 30
TOTP_DIGITS = 6
TOTP_WINDOW = 1
CODE_EXPIRY_S = 300
CODE_MAX_ATTEMPTS = 3
PBKDF2_ITERATIONS = 300_000

LOGIN_LIMIT = SlidingWindowLimiter(5, 900, 900)
VERIFY_LIMIT = SlidingWindowLimiter(10, 900, 900)

# Aufräumen
ORPHAN_INBOX_AGE_S = 24 * 3600      # Upload ohne Auftragszettel
ORPHAN_STAGING_AGE_S = 24 * 3600    # aufbereiteter Ordner ohne Auftragszettel
ORPHAN_JOB_AGE_S = 24 * 3600        # Auftragszettel ohne Datei
TRASH_KEEP_S = 30 * 86400           # gelöschte Touren
VERSIONS_KEEP = 5                   # ersetzte Fassungen pro Tour

# Rechte im veröffentlichten Bereich (tours-api liest über die Gruppe)
PUBLISHED_DIR_MODE = 0o750
PUBLISHED_FILE_MODE = 0o640


# =============================================================================
# PASSWORT, TOTP, KONFIGURATION
# =============================================================================
def hash_password(password):
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password, stored):
    try:
        algo, iters, salt_hex, hash_hex = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"),
                                     bytes.fromhex(salt_hex), int(iters))
        return hmac.compare_digest(bytes.fromhex(hash_hex), actual)
    except (ValueError, AttributeError):
        return False


def generate_totp_secret():
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


def _totp_code(secret_b32, counter):
    s = secret_b32.upper().strip().replace(" ", "")
    key = base64.b32decode(s + "=" * ((-len(s)) % 8))
    h = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    o = h[-1] & 0x0F
    code = struct.unpack(">I", h[o:o + 4])[0] & 0x7FFFFFFF
    return f"{code % 10 ** TOTP_DIGITS:0{TOTP_DIGITS}d}"


_totp_lock = threading.Lock()
_totp_last_counter = 0


def verify_totp(secret_b32, code, consume=True):
    """Prüft den Code (±1 Zeitfenster). Mit consume gilt jeder Code nur
    einmal: ein Zeitfenster, das schon verwendet wurde, wird abgelehnt."""
    global _totp_last_counter
    if not isinstance(code, str) or not re.fullmatch(r"\d{6}", code):
        return False
    now = int(time.time() // TOTP_STEP_S)
    with _totp_lock:
        for counter in range(now - TOTP_WINDOW, now + TOTP_WINDOW + 1):
            try:
                expected = _totp_code(secret_b32, counter)
            except (ValueError, TypeError):
                return False
            if hmac.compare_digest(expected, code):
                if consume:
                    if counter <= _totp_last_counter:
                        return False
                    _totp_last_counter = counter
                return True
    return False


def make_otpauth_uri(secret, label="admin", issuer="AndromedaExplorer"):
    return (f"otpauth://totp/{quote(issuer)}:{quote(label)}?secret={secret}"
            f"&issuer={quote(issuer)}&algorithm=SHA1&digits={TOTP_DIGITS}"
            f"&period={TOTP_STEP_S}")


_config_cache = {"mtime": None, "data": None}


def load_config():
    try:
        mtime = CONFIG_FILE.stat().st_mtime
    except OSError:
        return None
    if _config_cache["mtime"] != mtime:
        data = read_json_file(CONFIG_FILE)
        _config_cache.update(mtime=mtime, data=data if isinstance(data, dict) else None)
    return _config_cache["data"]


def config_status():
    c = load_config()
    if not c:
        return {"configured": False, "reason": "config_missing"}
    missing = [k for k in ("admin_password_hash", "admin_totp_secret") if not c.get(k)]
    if missing:
        return {"configured": False, "reason": "missing:" + ",".join(missing)}
    return {"configured": True}


# =============================================================================
# SESSIONS UND 2FA-CHALLENGES (im Speicher; Neustart = neu anmelden)
# =============================================================================
_lock = threading.Lock()
_sessions = {}
_challenges = {}


def admin_csp(html):
    """Strenge CSP für admin.html: nur das eingebettete Skript (per Hash)
    und eigene Dateien. Fremde Texte in Tabellen (Titel, Referrer, Namen)
    können so auch bei einem Fehler im Escaping kein Skript ausführen."""
    hashes = []
    for m in re.finditer(rb"<script>(.*?)</script>", html, re.S):
        digest = base64.b64encode(hashlib.sha256(m.group(1)).digest()).decode()
        hashes.append(f"'sha256-{digest}'")
    return ("default-src 'self'; script-src " + (" ".join(hashes) or "'none'")
            + "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; "
            "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")


def create_session():
    token = secrets.token_urlsafe(32)
    with _lock:
        _sessions[token] = time.time() + SESSION_HOURS * 3600
    return token


def check_session(token):
    if not token:
        return False
    with _lock:
        exp = _sessions.get(token)
        if exp is None:
            return False
        if exp < time.time():
            del _sessions[token]
            return False
        return True


def create_challenge(password_ok):
    cid = secrets.token_urlsafe(24)
    with _lock:
        _challenges[cid] = {"expires": time.time() + CODE_EXPIRY_S, "attempts": 0,
                            "password_ok": password_ok}
    return cid


def cleanup_auth():
    now = time.time()
    with _lock:
        for d, key in ((_sessions, None), (_challenges, "expires")):
            for k in [k for k, v in d.items() if (v if key is None else v[key]) < now]:
                del d[k]


# =============================================================================
# BESTAND
# =============================================================================
def _flat_location(route):
    loc = route.get("location") if isinstance(route, dict) else None
    if not isinstance(loc, dict):
        return {}
    if isinstance(loc.get("start"), dict):
        loc = loc["start"]
    return {k: str(loc.get(k) or "")[:100]
            for k in ("country", "region", "county", "municipality", "place")}


def indexed_ids():
    """IDs, die tours-api kennt (lokale Abfrage). None = unbekannt."""
    try:
        status, _, body = http_request(f"http://127.0.0.1:{PORT_TOURS_API}/internal/ids",
                                       timeout=3)
        if status == 200:
            return set(json.loads(body))
    except (OSError, ValueError):
        pass
    return None


def list_tourpacks():
    known = indexed_ids()
    owners = account_owners()
    items = []
    for d in sorted(Paths.published.iterdir()) if Paths.published.is_dir() else []:
        if not d.is_dir() or d.name.startswith(".") or not SAFE_ID_RE.match(d.name):
            continue
        info = read_tour_dir_info(d) or {}
        route = read_json_file(d / "route.json", MAX_METADATA_BYTES)
        route = route if isinstance(route, dict) else {}
        tags = route.get("tags") if isinstance(route.get("tags"), list) else []
        try:
            mtime = d.stat().st_mtime
        except OSError:
            mtime = 0
        items.append({
            "id": d.name,
            "dir_name": d.name,
            "size": dir_size(d),
            "mtime": mtime,
            "title": info.get("title") or d.name,
            "activity": info.get("activity"),
            "location": _flat_location(route),
            "tags": [str(t)[:60] for t in tags[:30] if isinstance(t, (str, int, float))],
            "indexed": True if known is None else d.name in known,
            "owner": owners.get(d.name),
            "versions": len(list_versions(d.name)),
        })
    return items


def published_dir(tp_id):
    if not isinstance(tp_id, str) or not SAFE_ID_RE.match(tp_id):
        return None
    d = Paths.published / tp_id
    return d if d.is_dir() else None


def _normalize_published_tree(root):
    """Rechte so setzen, dass tours-api (Gruppe) lesen, aber nichts
    ändern kann. Symlinks gibt es hier nicht (wir schreiben selbst)."""
    for dirpath, dirnames, filenames in os.walk(root):
        os.chmod(dirpath, PUBLISHED_DIR_MODE)
        for f in filenames:
            os.chmod(os.path.join(dirpath, f), PUBLISHED_FILE_MODE)


def _copy_tour_tree(src, dst):
    """Kopiert nur erlaubte Dateien (Wurzeldateien + media/images/*)."""
    dst.mkdir()
    copied = 0
    for name in ROOT_FILES:
        p = src / name
        if p.is_file() and not p.is_symlink():
            shutil.copyfile(p, dst / name)
            copied += 1
    media = src / "media" / "images"
    if media.is_dir() and not media.is_symlink():
        for p in sorted(media.iterdir()):
            rel = f"media/images/{p.name}"
            if p.is_file() and not p.is_symlink() and IMAGE_PATH_RE.match(rel):
                (dst / "media" / "images").mkdir(parents=True, exist_ok=True)
                shutil.copyfile(p, dst / rel)
                copied += 1
    return copied


def _install_published(tmp_dir, tp_id, replace=False):
    """tmp_dir (in published/) wird zu published/<id>."""
    write_version_file(tmp_dir)
    _normalize_published_tree(tmp_dir)
    target = Paths.published / tp_id
    if target.exists():
        if not replace:
            raise FileExistsError(tp_id)
        keep_version(tp_id)
    tmp_dir.rename(target)
    signal_published_changed()


def _extract_upload(data, dst):
    """Admin-eigenes TourPack entpacken (bereits mit inspect_tourpack geprüft)."""
    dst.mkdir()
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        for info in zf.infolist():
            name = info.filename
            if info.is_dir() or name == "mimetype":
                continue
            if name in ROOT_FILES:
                limit = MAX_METADATA_BYTES
            elif IMAGE_PATH_RE.match(name):
                limit = MAX_IMAGE_BYTES
            else:
                continue
            if info.file_size > limit:
                raise ValueError(f"{name} zu groß")
            out = dst / name
            out.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as r:
                content = r.read(limit + 1)
            if len(content) > limit:
                raise ValueError(f"{name} zu groß")
            out.write_bytes(content)


# =============================================================================
# UPLOADS (Eingang, Aufträge, aufbereitet)
# =============================================================================
def _job_path(job_id):
    return Paths.jobs / f"{job_id}.json"


def load_job(job_id):
    job = read_json_file(_job_path(job_id))
    return job if isinstance(job, dict) else None


def list_quarantine():
    items = []
    for job_path in sorted(Paths.jobs.glob("*.json")):
        job = read_json_file(job_path)
        if not isinstance(job, dict) or not isinstance(job.get("id"), str):
            continue
        status = job.get("status") or "waiting"
        if status == "done":
            continue
        src = Paths.inbox / f"{job['id']}.tourpack"
        try:
            size = src.stat().st_size
        except OSError:
            size = None
        preview = job.get("manifest_preview") or {}
        items.append({
            "id": job["id"],
            "original_name": job.get("original_name") or "",
            "uploaded_at": job.get("uploaded_at"),
            "size": size,
            "status": status,
            "error": job.get("error"),
            "title": preview.get("title"),
            "activity": preview.get("activity"),
            "file_present": size is not None,
            "account_name": job.get("account_name"),
            "account_id": job.get("account_id"),
            "mode": job.get("mode"),
            "auto": bool(job.get("auto")),
            "tour_id": job.get("tour_id"),
        })
    return items


def list_pending():
    items = []
    for p in sorted(Paths.staging.iterdir()) if Paths.staging.is_dir() else []:
        if p.name.startswith(".") or not p.is_dir():
            continue
        info = read_tour_dir_info(p)
        if info is None:
            continue
        job = load_job(p.name) or {}
        try:
            mtime = p.stat().st_mtime
        except OSError:
            mtime = 0
        items.append({
            "id": p.name, "kind": "dir", "size": dir_size(p), "mtime": mtime,
            "title": info.get("title") or p.name, "activity": info.get("activity"),
            "original_name": job.get("original_name"),
            "account_name": job.get("account_name"),
            "account_id": job.get("account_id"),
            "mode": job.get("mode"),
            "auto": bool(job.get("auto")),
            "tour_id": job.get("tour_id") or info.get("id"),
            "uploaded_at": job.get("uploaded_at"),
        })
    return items


def remove_job(job_id):
    """Auftrag samt Upload und aufbereitetem Ordner entfernen."""
    (Paths.inbox / f"{job_id}.tourpack").unlink(missing_ok=True)
    shutil.rmtree(Paths.staging / job_id, ignore_errors=True)
    _job_path(job_id).unlink(missing_ok=True)


def cleanup_orphans():
    """Verwaiste Dateien entfernen (z. B. nach Abstürzen)."""
    now = time.time()

    def old(p, age):
        try:
            return now - p.stat().st_mtime > age
        except OSError:
            return False

    removed = 0
    jobs = {p.stem for p in Paths.jobs.glob("*.json")}
    for p in Paths.inbox.glob("*"):
        stem = p.name.split(".", 1)[0]
        if p.is_file() and stem not in jobs and old(p, ORPHAN_INBOX_AGE_S):
            p.unlink(missing_ok=True)
            removed += 1
    for p in Paths.staging.iterdir() if Paths.staging.is_dir() else []:
        stem = p.name[5:] if p.name.startswith(".tmp-") else p.name
        if p.is_dir() and stem not in jobs and old(p, ORPHAN_STAGING_AGE_S):
            shutil.rmtree(p, ignore_errors=True)
            removed += 1
    for job_id in jobs:
        job = load_job(job_id)
        if not job:
            continue
        has_file = (Paths.inbox / f"{job_id}.tourpack").exists() \
            or (Paths.staging / job_id).exists()
        if not has_file and job.get("status") in ("waiting", "done") \
                and old(_job_path(job_id), ORPHAN_JOB_AGE_S):
            _job_path(job_id).unlink(missing_ok=True)
            removed += 1
    cleanup_trash_versions()
    for p in Paths.published.glob(".tmp-*"):
        if old(p, 3600):
            shutil.rmtree(p, ignore_errors=True)
            removed += 1
    if removed:
        log(f"Aufgeräumt: {removed} verwaiste Einträge")


# =============================================================================
# KONTEN (tours-account, nur lokal)
# =============================================================================
def account_get(path):
    """(status, data). status 0 = nicht erreichbar."""
    try:
        status, _, body = http_request(f"http://127.0.0.1:{PORT_ACCOUNT}{path}", timeout=10)
        return status, json.loads(body or b"{}")
    except (OSError, ValueError) as e:
        log(f"! tours-account nicht erreichbar: {e}")
        return 0, {"error": "Kontodienst nicht erreichbar"}


def stats_get(path):
    """site-stats abfragen. (status, data); status 0 = nicht erreichbar."""
    try:
        status, _, body = http_request(f"http://127.0.0.1:{PORT_SITE_STATS}{path}", timeout=15)
        return status, json.loads(body or b"{}")
    except (OSError, ValueError) as e:
        log(f"! site-stats nicht erreichbar: {e}")
        return 0, {"error": "site-stats nicht erreichbar"}


def updater_call(path, payload=None):
    """brouter-updater (nur lokal). (status, data); status 0 = nicht erreichbar."""
    try:
        kw = {}
        if payload is not None:
            kw = {"data": json.dumps(payload).encode("utf-8"), "method": "POST",
                  "headers": {"Content-Type": "application/json"}}
        status, _, body = http_request(f"http://127.0.0.1:{PORT_BROUTER_UPDATER}{path}",
                                       timeout=40, **kw)
        return status, json.loads(body or b"{}")
    except (OSError, ValueError) as e:
        log(f"! brouter-updater nicht erreichbar: {e}")
        return 0, {"error": "brouter-updater nicht erreichbar"}


def segments_overview():
    """Für die Karte im Admin: je Kachel registriert / Kartenpaket / bei
    brouter.de verfügbar, dazu Größen und der Zustand des Updaters."""
    index = read_json_file(Paths.segments / "index.json") or {}
    _, avail = updater_call("/available")
    st_code, status = updater_call("/status")
    manifest = read_json_file(DATA_DIR / "maps" / "manifest.json") or {}
    packages = {}
    for name, t in (manifest.get("tiles") or {}).items():
        files = t.get("files") or {}
        packages[name] = {"size": sum(f.get("size", 0) for k, f in files.items() if k != "routing"),
                          "version": t.get("version", "")}
    try:
        du = shutil.disk_usage(Paths.segments)
        disk = {"free": du.free, "total": du.total}
    except OSError:
        disk = {}
    return {
        "disk": disk,
        "registered": index.get("tiles") or {},
        "available": (avail or {}).get("tiles") or {},
        "available_fetched": (avail or {}).get("fetched", 0),
        "packages": packages,
        "status": status if st_code == 200 else {"error": status.get("error")},
    }


def account_post(path, payload):
    try:
        status, _, body = http_request(
            f"http://127.0.0.1:{PORT_ACCOUNT}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST", timeout=30)
        return status, json.loads(body or b"{}")
    except (OSError, ValueError) as e:
        log(f"! tours-account nicht erreichbar: {e}")
        return 0, {"error": "Kontodienst nicht erreichbar"}


def account_owners():
    status, data = account_get("/internal/owners")
    return data.get("owners", {}) if status == 200 else {}


def tour_event(tour_id, event, title=None, **extra):
    """Meldung an tours-account (Status der Tour und Ereignisprotokoll).
    extra: mode, bytes, images, distance_m (nur Kennzahlen)."""
    if isinstance(tour_id, str) and tour_id:
        account_post("/internal/tour-event", {"tour_id": tour_id, "event": event,
                                              "title": title or "", **extra})


def tour_figures(dir_path):
    """Kennzahlen einer veröffentlichten Fassung für das Ereignisprotokoll."""
    size = images = 0
    for f in Path(dir_path).rglob("*"):
        if f.is_file():
            size += f.stat().st_size
            images += f.parent.name == "images"
    route = read_json_file(Path(dir_path) / "route.json") or {}
    stats = route.get("stats") if isinstance(route.get("stats"), dict) else {}
    dist = stats.get("distance_m")
    return {"bytes": size, "images": images,
            "distance_m": dist if isinstance(dist, (int, float)) and not isinstance(dist, bool) else 0}


# =============================================================================
# PAPIERKORB, VERSIONEN, GESPERRTE TOUREN
# =============================================================================
_files_lock = threading.RLock()


def _stamp():
    return f"{int(time.time())}-{secrets.token_hex(3)}"


def _move(src, dst):
    """Ordner verschieben. Zwischen zwei Mounts (systemd-Sandbox) geht
    rename nicht → kopieren und löschen."""
    try:
        os.rename(src, dst)
    except OSError as e:
        if e.errno != errno.EXDEV:
            raise
        shutil.copytree(src, dst, symlinks=False)
        shutil.rmtree(src)


def _install_dir(src_dir, tp_id):
    """Ordner (aus trash/versions/suspended) wird published/<id>."""
    (src_dir / ".meta.json").unlink(missing_ok=True)
    write_version_file(src_dir)
    _normalize_published_tree(src_dir)
    _move(src_dir, Paths.published / tp_id)
    signal_published_changed()


def list_versions(tp_id):
    """[(zeit, pfad)] älteste zuerst. zeit = wann diese Fassung ersetzt wurde."""
    d = Paths.versions / tp_id
    out = []
    if SAFE_ID_RE.match(tp_id or "") and d.is_dir():
        for v in d.iterdir():
            try:
                out.append((int(v.name.split("-", 1)[0]), v))
            except ValueError:
                pass
    return sorted(out)


def keep_version(tp_id):
    """published/<id> → versions/<id>/<zeit>/ (vor dem Ersetzen)."""
    with _files_lock:
        src = Paths.published / tp_id
        if not src.is_dir():
            return
        d = Paths.versions / tp_id
        d.mkdir(exist_ok=True)
        _move(src, d / _stamp())
        for _, old in list_versions(tp_id)[:-VERSIONS_KEEP]:
            shutil.rmtree(old, ignore_errors=True)


def move_to_trash(tp_id, reason, account_id=None, account_name=None):
    """Veröffentlichte oder gesperrte Tour in den Papierkorb. True, wenn es
    etwas zu verschieben gab."""
    with _files_lock:
        src = None
        for base in (Paths.published, Paths.suspended):
            if (base / tp_id).is_dir():
                src = base / tp_id
                break
        if src is None:
            return False
        info = read_tour_dir_info(src) or {}
        dst = Paths.trash / f"{tp_id}--{_stamp()}"
        _move(src, dst)
        atomic_write_json(dst / ".meta.json", {
            "id": tp_id, "title": info.get("title"), "deleted_at": time.time(),
            "reason": reason, "account_id": account_id, "account_name": account_name,
        })
        if src.parent == Paths.published:
            signal_published_changed()
        return True


def list_trash():
    items = []
    for d in sorted(Paths.trash.iterdir()) if Paths.trash.is_dir() else []:
        meta = read_json_file(d / ".meta.json")
        if not d.is_dir() or not isinstance(meta, dict):
            continue
        items.append({"name": d.name, "id": meta.get("id"), "title": meta.get("title"),
                      "deleted_at": meta.get("deleted_at"), "reason": meta.get("reason"),
                      "account_id": meta.get("account_id"),
                      "account_name": meta.get("account_name"), "size": dir_size(d)})
    items.sort(key=lambda x: -(x["deleted_at"] or 0))
    return items


def restore_from_trash(name):
    """(ok, Meldung oder id)."""
    if not isinstance(name, str) or "/" in name or name.startswith("."):
        return False, "Ungültiger Eintrag"
    with _files_lock:
        d = Paths.trash / name
        meta = read_json_file(d / ".meta.json")
        if not d.is_dir() or not isinstance(meta, dict):
            return False, "Nicht gefunden"
        tp_id = meta.get("id")
        if not isinstance(tp_id, str) or not SAFE_ID_RE.match(tp_id):
            return False, "Ungültige Tour"
        if (Paths.published / tp_id).exists():
            return False, "Eine Tour mit dieser ID ist bereits veröffentlicht."
        _install_dir(d, tp_id)
    if meta.get("account_name"):
        account_post("/internal/assign-tour", {"tour_id": tp_id, "name": meta["account_name"],
                                               "title": meta.get("title"), "published": True})
    return True, tp_id


def restore_version(tp_id, stamp_prefix):
    with _files_lock:
        match = [v for t, v in list_versions(tp_id) if v.name.startswith(str(stamp_prefix))]
        if not match:
            return False, "Fassung nicht gefunden"
        if (Paths.published / tp_id).exists():
            keep_version(tp_id)
        _install_dir(match[0], tp_id)
    return True, tp_id


def suspend_tours(ids):
    n = 0
    with _files_lock:
        for tp_id in ids:
            src = Paths.published / tp_id
            if SAFE_ID_RE.match(tp_id) and src.is_dir() and not (Paths.suspended / tp_id).exists():
                _move(src, Paths.suspended / tp_id)
                n += 1
    if n:
        signal_published_changed()
    return n


def unsuspend_tours(ids):
    n = 0
    with _files_lock:
        for tp_id in ids:
            src = Paths.suspended / tp_id
            if SAFE_ID_RE.match(tp_id) and src.is_dir() and not (Paths.published / tp_id).exists():
                _install_dir(src, tp_id)
                n += 1
    return n


def remove_jobs_where(pred):
    """Aufträge entfernen, für die pred(job) gilt. Liefert die Tour-IDs."""
    removed = []
    for job_path in Paths.jobs.glob("*.json"):
        job = read_json_file(job_path)
        if isinstance(job, dict) and isinstance(job.get("id"), str) and pred(job):
            if job.get("status") == "processing":
                continue
            remove_job(job["id"])
            removed.append(job.get("tour_id"))
    return removed


def cleanup_trash_versions():
    now = time.time()
    for d in Paths.trash.iterdir() if Paths.trash.is_dir() else []:
        meta = read_json_file(d / ".meta.json")
        when = meta.get("deleted_at") if isinstance(meta, dict) else None
        if not isinstance(when, (int, float)):
            try:
                when = d.stat().st_mtime
            except OSError:
                continue
        if now - when > TRASH_KEEP_S:
            shutil.rmtree(d, ignore_errors=True)
            log(f"Papierkorb: {d.name} endgültig gelöscht")
    for d in Paths.versions.iterdir() if Paths.versions.is_dir() else []:
        if d.is_dir() and not any(d.iterdir()):
            d.rmdir()


# =============================================================================
# VERÖFFENTLICHEN (von Hand und automatisch)
# =============================================================================
_publish_lock = threading.Lock()
_download_lock = threading.Lock()          # Massendownload: einer gleichzeitig


def publish_job(job_id):
    """(http_status, antwort)."""
    with _publish_lock:
        src = Paths.staging / job_id
        if not src.is_dir():
            return 404, {"error": "Nicht gefunden"}
        job = load_job(job_id) or {}
        info = read_tour_dir_info(src)
        tp_id = (info or {}).get("id")
        if not tp_id or not SAFE_ID_RE.match(tp_id):
            return 400, {"error": "Kein gültiges Manifest im Ordner."}
        if (Paths.suspended / tp_id).exists():
            return 409, {"error": "Das Konto dieser Tour ist gesperrt."}
        replace = job.get("mode") == "update"
        if (Paths.published / tp_id).exists() and not replace:
            return 409, {"error": f"Eine Tour mit der ID {tp_id} ist "
                                  "bereits veröffentlicht. Nicht überschrieben."}
        tmp = Paths.published / f".tmp-{tp_id}-{secrets.token_hex(4)}"
        try:
            _copy_tour_tree(src, tmp)
            _install_published(tmp, tp_id, replace=replace)
        except (OSError, FileExistsError) as e:
            shutil.rmtree(tmp, ignore_errors=True)
            return 500, {"error": f"Veröffentlichen fehlgeschlagen: {e}"}
        remove_job(job_id)
    try:
        figures = tour_figures(Paths.published / tp_id)
    except OSError:
        figures = {}
    tour_event(tp_id, "published", (info or {}).get("title"),
               mode="update" if replace else "new", **figures)
    return 200, {"ok": True, "id": tp_id}


def auto_publish():
    """Uploads etablierter Konten: aufbereiten lassen und veröffentlichen.
    Vor jedem Schritt fragt tours-account, ob das noch erlaubt ist (Konto
    nicht gesperrt, Gerät nicht in der Probezeit)."""
    for job_path in sorted(Paths.jobs.glob("*.json")):
        job = read_json_file(job_path)
        if not isinstance(job, dict) or not job.get("auto") or not isinstance(job.get("id"), str):
            continue
        status = job.get("status") or "waiting"
        if status not in ("waiting", "done", "error"):
            continue
        allowed = False
        if status != "error":
            code, data = account_post("/internal/may-auto-publish", {
                "account_id": job.get("account_id"), "session_id": job.get("session_id")})
            if code == 0:
                return                      # Kontodienst weg: später erneut
            allowed = bool(data.get("auto"))
        if not allowed:
            job["auto"] = False             # ab jetzt Freigabe von Hand
            atomic_write_json(job_path, job)
            continue
        if status == "waiting":
            job.update(status="requested", error=None)
            atomic_write_json(job_path, job)
            log(f"auto: {job['id']} → aufbereiten")
        elif status == "done" and (Paths.staging / job["id"]).is_dir():
            code, resp = publish_job(job["id"])
            if code == 200:
                log(f"auto: {job['id']} → published/{resp['id']} ({job.get('account_name')})")
            else:
                job["auto"] = False
                job["error"] = resp.get("error")
                atomic_write_json(job_path, job)
                log(f"auto: {job['id']} nicht veröffentlicht: {resp.get('error')}")


def rollback_account(account_id, since):
    """Alles, was ein Konto seit `since` geändert hat, zurücknehmen."""
    code, acc = account_get(f"/internal/account?id={int(account_id)}")
    if code != 200:
        return False, acc.get("error") or "Konto nicht gefunden"
    report = {"removed": 0, "restored_versions": 0, "restored_deleted": 0, "jobs": 0}
    gone = remove_jobs_where(
        lambda j: j.get("account_id") == account_id and (j.get("uploaded_at") or 0) > since)
    for t in gone:
        tour_event(t, "job-removed")
    report["jobs"] = len(gone)
    for t in acc.get("tour_list", []):
        tp_id = t["id"]
        first = t.get("first_published")
        if first and first > since:
            if move_to_trash(tp_id, "rollback", account_id, acc.get("name")):
                report["removed"] += 1
                tour_event(tp_id, "deleted")
            continue
        later = [(ts, v) for ts, v in list_versions(tp_id) if ts > since]
        if later:
            with _files_lock:
                if (Paths.published / tp_id).exists():
                    move_to_trash(tp_id, "rollback", account_id, acc.get("name"))
                _install_dir(later[0][1], tp_id)
            report["restored_versions"] += 1
    for item in list_trash():
        if item.get("account_id") == account_id and (item.get("deleted_at") or 0) > since \
                and item.get("reason") in ("user", "account"):
            ok, _ = restore_from_trash(item["name"])
            report["restored_deleted"] += 1 if ok else 0
    log(f"Rollback {acc.get('name')} seit {since}: {report}")
    return True, report


# =============================================================================
# HTTP
# =============================================================================
class Handler(BaseHandler):
    log = staticmethod(log)
    cors_headers = "Content-Type, X-Admin-Request, X-Tourpack-Name"
    cors_credentials = True

    # --- Auth-Helfer --------------------------------------------------------
    def session_token(self):
        for part in self.headers.get("Cookie", "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == SESSION_COOKIE:
                return v
        return None

    def authed(self):
        if not check_session(self.session_token()):
            self.send_json(401, {"error": "Nicht angemeldet"})
            return False
        if self.command == "POST" and self.headers.get("X-Admin-Request") != "1":
            self.rlog("BLOCK — fehlender X-Admin-Request-Header")
            self.send_json(403, {"error": "Ungültige Anfrage"})
            return False
        return True

    def body_id(self):
        body = self.read_json()
        tp_id = body.get("id") if body else None
        if not isinstance(tp_id, str) or not SAFE_ID_RE.match(tp_id):
            self.send_json(400, {"error": "Ungültige ID"})
            return None, body
        return tp_id, body

    # --- GET ----------------------------------------------------------------
    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith("/internal/"):
            return self.send_text(404, "Nicht gefunden.")
        if path in ("/admin", "/admin/", "/admin/index.html"):
            try:
                data = ADMIN_HTML_FILE.read_bytes()
            except OSError:
                return self.send_text(500, "admin.html fehlt")
            return self.send_bytes(200, data, "text/html; charset=utf-8",
                                   {"Cache-Control": "no-store",
                                    "Content-Security-Policy": admin_csp(data)})
        if path == "/admin/api/status":
            cs = config_status()
            return self.send_json(200, {"configured": cs["configured"],
                                        "reason": cs.get("reason"),
                                        "authenticated": check_session(self.session_token())})
        if not path.startswith("/admin/api/"):
            return self.send_text(404, "Nicht gefunden.")
        if not self.authed():
            return
        if path == "/admin/api/tourpacks":
            return self.send_json(200, {"tourpacks": list_tourpacks()})
        if path == "/admin/api/quarantine":
            return self.send_json(200, {"items": list_quarantine()})
        if path == "/admin/api/pending":
            return self.send_json(200, {"items": list_pending()})
        if path.startswith("/admin/api/pending/") and path.endswith("/raw"):
            job_id = path[len("/admin/api/pending/"):-len("/raw")].strip("/")
            d = Paths.staging / job_id
            if not SAFE_ID_RE.match(job_id) or not d.is_dir():
                return self.send_text(404, "Nicht gefunden.")
            return self.send_bytes(200, build_tourpack_zip(d), "application/zip", {
                "Content-Disposition": f'inline; filename="{job_id}.tourpack"',
                "Cache-Control": "no-store"})
        if path == "/admin/api/accounts":
            code, data = account_get("/internal/accounts")
            return self.send_json(code or 502, data)
        if path.startswith("/admin/api/accounts/"):
            try:
                aid = int(path[len("/admin/api/accounts/"):].strip("/"))
            except ValueError:
                return self.send_json(400, {"error": "Ungültige ID"})
            code, data = account_get(f"/internal/account?id={aid}")
            if code == 200:
                for t in data.get("tour_list", []):
                    t["where"] = ("published" if (Paths.published / t["id"]).is_dir()
                                  else "suspended" if (Paths.suspended / t["id"]).is_dir()
                                  else "none")
                    t["versions"] = len(list_versions(t["id"]))
                data["trash"] = [x for x in list_trash() if x.get("account_id") == aid]
            return self.send_json(code or 502, data)
        if path == "/admin/api/trash":
            return self.send_json(200, {"items": list_trash()})
        if path.startswith("/admin/api/versions/"):
            tp_id = path[len("/admin/api/versions/"):].strip("/")
            if not SAFE_ID_RE.match(tp_id):
                return self.send_json(400, {"error": "Ungültige ID"})
            return self.send_json(200, {"items": [
                {"replaced_at": ts, "stamp": v.name, "size": dir_size(v),
                 "title": (read_tour_dir_info(v) or {}).get("title")}
                for ts, v in reversed(list_versions(tp_id))]})
        if path == "/admin/api/stats":
            code, data = account_get("/internal/stats")
            if code == 200:
                for t in data.get("tours", []):
                    t["versions"] = len(list_versions(t["id"])) if SAFE_ID_RE.match(t.get("id") or "") else 0
                    t["online"] = (Paths.published / t["id"]).is_dir() if SAFE_ID_RE.match(t.get("id") or "") else False
            return self.send_json(code or 502, data)
        if path in ("/admin/api/site", "/admin/api/abuse", "/admin/api/alerts"):
            qs = parse_qs(urlparse(self.path).query)
            try:
                days = max(0, min(36500, int((qs.get("days") or ["30"])[0])))
            except ValueError:
                days = 30
            target = {"/admin/api/site": "summary", "/admin/api/abuse": "abuse",
                      "/admin/api/alerts": "alerts"}[path]
            code, data = stats_get(f"/internal/{target}?days={days}")
            if path == "/admin/api/alerts":
                if code != 200:
                    code, data = 200, {"count": 0, "nets": [], "stats_error": data.get("error")}
                # dazu: Konten mit vielen abgelehnten Uploads (tours-account)
                c2, st = account_get("/internal/stats")
                data["upload_alerts"] = [a for a in (st.get("upload_alerts") or [])
                                         if a.get("day", 0) >= time.time() - 2 * 86400] if c2 == 200 else []
            return self.send_json(code or 502, data)
        if path == "/admin/api/segments":
            return self.send_json(200, segments_overview())
        if path == "/admin/api/overview.geojson":
            try:
                return self.send_bytes(200, OVERVIEW_FILE.read_bytes(), "application/geo+json",
                                       {"Cache-Control": "private, max-age=86400"})
            except OSError:
                return self.send_text(404, "Nicht gefunden.")
        if path == "/admin/api/download-many":
            return self.handle_download_many(parse_qs(urlparse(self.path).query))
        if path.startswith("/admin/api/download/"):
            tp_id = path[len("/admin/api/download/"):].strip("/")
            d = published_dir(tp_id)
            if not d:
                return self.send_text(404, "Nicht gefunden.")
            data = build_tourpack_zip(d)
            self.rlog(f"download {tp_id} ({len(data)} B)")
            return self.send_bytes(200, data, "application/zip", {
                "Content-Disposition": f'attachment; filename="{tp_id}.tourpack"'})
        self.send_text(404, "Nicht gefunden.")

    def handle_download_many(self, params):
        """Mehrere veröffentlichte Touren als ein ZIP mit je einem .tourpack.
        Auswahl: ids=a,b,… | account=<id> | all=1. Nur der aktuelle Stand.
        Wird beim Senden erzeugt (kein Zwischenspeichern), nur einer gleichzeitig."""
        if (params.get("all") or [""])[0] == "1":
            ids = [d.name for d in sorted(Paths.published.iterdir())
                   if d.is_dir() and SAFE_ID_RE.match(d.name)]
            label = "alle"
        elif params.get("account"):
            try:
                aid = int(params["account"][0])
            except ValueError:
                return self.send_json(400, {"error": "Ungültige Konto-ID"})
            owners = account_owners()
            ids = [t for t, o in owners.items() if o.get("account_id") == aid]
            label = f"konto-{aid}"
        else:
            ids = [x for x in (params.get("ids") or [""])[0].split(",") if x]
            label = "auswahl"
        ids = [i for i in dict.fromkeys(ids) if SAFE_ID_RE.match(i) and published_dir(i)][:5000]
        if not ids:
            return self.send_json(404, {"error": "Keine veröffentlichten Touren in der Auswahl"})
        if not _download_lock.acquire(blocking=False):
            return self.send_json(429, {"error": "Es läuft schon ein Massendownload."})
        try:
            name = f"andromeda-touren-{label}-{time.strftime('%Y%m%d')}.zip"
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Disposition", f'attachment; filename="{name}"')
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            total = 0
            # TourPacks sind schon komprimiert (Bilder STORED): ohne erneute Kompression
            with zipfile.ZipFile(self.wfile, "w", zipfile.ZIP_STORED) as zf:
                for tp_id in ids:
                    d = published_dir(tp_id)
                    if not d:
                        continue
                    data = build_tourpack_zip(d)
                    total += len(data)
                    title = (read_tour_dir_info(d) or {}).get("title") or ""
                    slug = re.sub(r"[^\w-]+", "_", title)[:60].strip("_")
                    zf.writestr(f"{slug + '_' if slug else ''}{tp_id}.tourpack", data)
            self.rlog(f"download-many {label}: {len(ids)} Touren, {total} B")
        except (BrokenPipeError, ConnectionResetError, OSError) as e:
            self.rlog(f"download-many abgebrochen: {e}")
        finally:
            _download_lock.release()

    # --- POST ---------------------------------------------------------------
    def do_POST(self):
        path = urlparse(self.path).path
        if path.startswith("/internal/"):
            if not self.is_internal_caller():
                return self.send_text(404, "Nicht gefunden.")
            return self.internal_post(path)
        origin = self.headers.get("Origin")
        if origin and origin != ORIGIN:
            self.rlog(f"BLOCK — falsche Origin: {origin[:80]}")
            return self.send_json(403, {"error": "Ungültige Origin"})
        path = urlparse(self.path).path
        if path == "/admin/api/login":
            ok, wait = LOGIN_LIMIT.check(self.client_key())
            return self.handle_login() if ok else self.send_too_many(wait, "Versuche")
        if path == "/admin/api/verify":
            ok, wait = VERIFY_LIMIT.check(self.client_key())
            return self.handle_verify() if ok else self.send_too_many(wait, "Versuche")
        if path == "/admin/api/logout":
            with _lock:
                _sessions.pop(self.session_token() or "", None)
            return self.send_json(200, {"ok": True}, {"Set-Cookie":
                f"{SESSION_COOKIE}=; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0"})
        routes = {
            "/admin/api/upload": self.handle_upload,
            "/admin/api/delete": self.handle_delete,
            "/admin/api/quarantine/prepare": self.handle_prepare,
            "/admin/api/quarantine/delete": self.handle_quarantine_delete,
            "/admin/api/pending/publish": self.handle_publish,
            "/admin/api/pending/reject": self.handle_reject,
            "/admin/api/assign": self.handle_assign,
            "/admin/api/trash/restore": self.handle_trash_restore,
            "/admin/api/trash/purge": self.handle_trash_purge,
            "/admin/api/versions/restore": self.handle_version_restore,
            "/admin/api/accounts/status": self.handle_account_status,
            "/admin/api/accounts/note": self.handle_account_note,
            "/admin/api/accounts/reset-key": self.handle_account_reset_key,
            "/admin/api/accounts/revoke": self.handle_account_revoke,
            "/admin/api/accounts/delete": self.handle_account_delete,
            "/admin/api/accounts/rollback": self.handle_account_rollback,
            "/admin/api/accounts/confirm": self.handle_account_confirm,
            "/admin/api/segments/register": self.handle_segments,
            "/admin/api/segments/unregister": self.handle_segments,
        }
        fn = routes.get(path)
        if not fn:
            return self.send_text(404, "Nicht gefunden.")
        if self.authed():
            fn()

    def handle_segments(self):
        """Kacheln hinzufügen oder entfernen (brouter-updater erledigt es im
        Hintergrund, nur ein Auftrag gleichzeitig)."""
        body = self.read_json() or {}
        names = body.get("names")
        if not isinstance(names, list) or not names:
            return self.send_json(400, {"error": "Keine Kacheln gewählt."})
        what = urlparse(self.path).path.rsplit("/", 1)[1]
        code, data = updater_call(f"/{what}", {"names": [str(n)[:12] for n in names[:200]]})
        self.rlog(f"segments {what}: {len(names)} Kacheln → {code}")
        return self.send_json(code or 502, data)

    # --- Anmeldung ----------------------------------------------------------
    def handle_login(self):
        cfg = load_config()
        if not config_status()["configured"]:
            return self.send_json(503, {"error": "Admin nicht eingerichtet."})
        body = self.read_json()
        if not body or not isinstance(body.get("password"), str):
            return self.send_json(400, {"error": "Ungültige Anfrage"})
        ok = verify_password(body["password"], cfg["admin_password_hash"])
        self.rlog(f"login (pw_ok={ok})")
        # Antwort ist immer gleich; ob das Passwort stimmte, zeigt erst der Code.
        self.send_json(200, {"needs_code": True, "challenge_id": create_challenge(ok)})

    def handle_verify(self):
        body = self.read_json() or {}
        cid, code = body.get("challenge_id"), body.get("code")
        if not isinstance(cid, str) or not isinstance(code, str):
            return self.send_json(400, {"error": "Ungültige Anfrage"})
        code = code.strip()
        if not re.fullmatch(r"\d{6}", code):
            return self.send_json(400, {"error": "Ungültiger Code"})
        fail = {"error": "Code ungültig oder abgelaufen."}
        with _lock:
            ch = _challenges.get(cid)
            if not ch or ch["expires"] < time.time():
                _challenges.pop(cid, None)
                ch = None
            else:
                ch["attempts"] += 1
                if ch["attempts"] > CODE_MAX_ATTEMPTS or not ch["password_ok"]:
                    _challenges.pop(cid, None)
                    ch = None
        if not ch:
            self.rlog("verify: ungültige Challenge")
            return self.send_json(401, fail)
        secret = (load_config() or {}).get("admin_totp_secret")
        if not secret or not verify_totp(secret, code):
            self.rlog(f"verify: falscher Code ({ch['attempts']}/{CODE_MAX_ATTEMPTS})")
            return self.send_json(401, fail)
        with _lock:
            _challenges.pop(cid, None)
        token = create_session()
        self.rlog("verify: OK, Session angelegt")
        self.send_json(200, {"ok": True}, {"Set-Cookie":
            f"{SESSION_COOKIE}={token}; Path=/admin; HttpOnly; Secure; SameSite=Strict; "
            f"Max-Age={SESSION_HOURS * 3600}"})

    # --- Bestand ------------------------------------------------------------
    def handle_upload(self):
        name = PurePosixPath(self.headers.get("X-Tourpack-Name", "").strip()
                             .replace("\\", "/")).name
        if not SAFE_FILENAME_RE.match(name or ""):
            return self.send_json(400, {"error": "Ungültiger Dateiname (muss auf "
                                                 ".tourpack enden)"})
        data = self.read_body(MAX_TOURPACK_BYTES)
        if data is None:
            return self.send_json(413, {"error": "Datei größer als 100 MB oder leer"})
        ok, info = inspect_tourpack(data)
        if not ok:
            self.rlog(f"Upload abgelehnt: {info}")
            return self.send_json(400, {"error": f"Ungültiges TourPack: {info}"})
        tp_id = info["id"]
        tmp = Paths.published / f".tmp-{tp_id}-{secrets.token_hex(4)}"
        try:
            _extract_upload(data, tmp)
            _install_published(tmp, tp_id, replace=True)
        except (OSError, ValueError, zipfile.BadZipFile) as e:
            shutil.rmtree(tmp, ignore_errors=True)
            self.rlog(f"! Veröffentlichen fehlgeschlagen: {e}")
            return self.send_json(500, {"error": f"Entpacken fehlgeschlagen: {e}"})
        self.rlog(f"upload {name} → published/{tp_id} ({len(data)} B)")
        self.send_json(200, {"ok": True, "id": tp_id, "title": info.get("title")})

    def handle_delete(self):
        tp_id, _ = self.body_id()
        if not tp_id:
            return
        if not published_dir(tp_id):
            return self.send_json(404, {"error": "Nicht gefunden"})
        owner = account_owners().get(tp_id) or {}
        try:
            move_to_trash(tp_id, "admin", owner.get("account_id"), owner.get("name"))
        except OSError as e:
            self.rlog(f"! Löschen fehlgeschlagen: {e}")
            return self.send_json(500, {"error": "Konnte Ordner nicht löschen"})
        if owner:
            tour_event(tp_id, "deleted")
        self.rlog(f"delete {tp_id} → Papierkorb")
        self.send_json(200, {"ok": True})

    # --- Uploads ------------------------------------------------------------
    def handle_prepare(self):
        job_id, _ = self.body_id()
        if not job_id:
            return
        job = load_job(job_id)
        if job is None:
            return self.send_json(404, {"error": "Nicht gefunden"})
        if job.get("status") in ("requested", "processing"):
            return self.send_json(200, {"ok": True, "status": job["status"]})
        job.update(status="requested", error=None)
        try:
            atomic_write_json(_job_path(job_id), job)
        except OSError as e:
            return self.send_json(500, {"error": f"Konnte Status nicht setzen: {e}"})
        self.rlog(f"prepare: {job_id} → requested")
        self.send_json(200, {"ok": True})

    def handle_quarantine_delete(self):
        job_id, _ = self.body_id()
        if not job_id:
            return
        job = load_job(job_id) or {}
        remove_job(job_id)
        tour_event(job.get("tour_id"), "rejected",
                   reason="Prüfung: " + str(job.get("error") or "fehlgeschlagen")[:150])
        self.rlog(f"quarantine delete: {job_id}")
        self.send_json(200, {"ok": True})

    def handle_publish(self):
        job_id, _ = self.body_id()
        if not job_id:
            return
        status, resp = publish_job(job_id)
        if status == 200:
            self.rlog(f"publish: {job_id} → published/{resp['id']}")
        self.send_json(status, resp)

    def handle_reject(self):
        job_id, _ = self.body_id()
        if not job_id:
            return
        job = load_job(job_id) or {}
        remove_job(job_id)
        tour_event(job.get("tour_id"), "rejected", reason="vom Admin abgelehnt")
        self.rlog(f"reject: {job_id}")
        self.send_json(200, {"ok": True})

    # --- Konten -------------------------------------------------------------
    def account_body(self):
        body = self.read_json() or {}
        aid = body.get("account_id")
        if not isinstance(aid, int):
            self.send_json(400, {"error": "Ungültige Konto-ID"})
            return None
        return body

    def relay(self, path, payload):
        code, data = account_post(path, payload)
        self.send_json(code or 502, data)
        return code, data

    def handle_account_status(self):
        body = self.account_body()
        if body is None:
            return
        status = body.get("status")
        code, data = account_post("/internal/set-status", {"account_id": body["account_id"],
                                                            "status": status})
        if code == 200:
            ids = data.get("tour_ids") or []
            if status == "blocked":
                data["suspended"] = suspend_tours(ids)
                gone = remove_jobs_where(lambda j: j.get("account_id") == body["account_id"])
                for t in gone:
                    tour_event(t, "job-removed")
                data["jobs_removed"] = len(gone)
            elif data.get("previous") == "blocked":
                data["restored"] = unsuspend_tours(ids)
            self.rlog(f"Konto {body['account_id']}: Status {status}")
        self.send_json(code or 502, data)

    def handle_account_note(self):
        body = self.account_body()
        if body is not None:
            self.relay("/internal/set-note", body)

    def handle_account_reset_key(self):
        body = self.account_body()
        if body is not None:
            self.relay("/internal/reset-key", {"account_id": body["account_id"]})

    def handle_account_revoke(self):
        body = self.account_body()
        if body is not None:
            self.relay("/internal/revoke-sessions", {"account_id": body["account_id"]})

    def handle_account_delete(self):
        body = self.account_body()
        if body is not None:
            self.relay("/internal/delete-account", {"account_id": body["account_id"]})

    def handle_account_rollback(self):
        body = self.account_body()
        if body is None:
            return
        since = body.get("since")
        if not isinstance(since, (int, float)) or since <= 0:
            return self.send_json(400, {"error": "Ungültiger Zeitpunkt"})
        ok, result = rollback_account(body["account_id"], float(since))
        if not ok:
            return self.send_json(400, {"error": result})
        self.send_json(200, {"ok": True, "report": result})

    def handle_account_confirm(self):
        body = self.read_json() or {}
        self.relay("/internal/check-confirm", {"code": body.get("code")})

    def handle_assign(self):
        tp_id, body = self.body_id()
        if not tp_id:
            return
        d = published_dir(tp_id)
        if not d:
            return self.send_json(404, {"error": "Nicht gefunden"})
        info = read_tour_dir_info(d) or {}
        self.relay("/internal/assign-tour", {"tour_id": tp_id, "name": body.get("name") or "",
                                             "title": info.get("title"), "published": True})

    def handle_trash_restore(self):
        body = self.read_json() or {}
        ok, msg = restore_from_trash(body.get("name"))
        if not ok:
            return self.send_json(400, {"error": msg})
        self.rlog(f"Papierkorb → published/{msg}")
        self.send_json(200, {"ok": True, "id": msg})

    def handle_trash_purge(self):
        body = self.read_json() or {}
        name = body.get("name")
        if not isinstance(name, str) or "/" in name or name.startswith(".") \
                or not (Paths.trash / name).is_dir():
            return self.send_json(404, {"error": "Nicht gefunden"})
        shutil.rmtree(Paths.trash / name, ignore_errors=True)
        self.rlog(f"Papierkorb: {name} endgültig gelöscht")
        self.send_json(200, {"ok": True})

    def handle_version_restore(self):
        tp_id, body = self.body_id()
        if not tp_id:
            return
        ok, msg = restore_version(tp_id, str(body.get("stamp") or "x"))
        if not ok:
            return self.send_json(400, {"error": msg})
        self.rlog(f"Fassung wiederhergestellt: {tp_id}")
        self.send_json(200, {"ok": True})

    # --- intern (tours-account) ---------------------------------------------
    def internal_post(self, path):
        body = self.read_json() or {}
        aid, name = body.get("account_id"), body.get("account_name")
        if path == "/internal/user-delete":
            tp_id = body.get("tour_id")
            if not isinstance(tp_id, str) or not SAFE_ID_RE.match(tp_id):
                return self.send_json(400, {"error": "Ungültige Tour"})
            remove_jobs_where(lambda j: j.get("tour_id") == tp_id)
            moved = move_to_trash(tp_id, "user", aid, name)
            self.log(f"Nutzer {name} löscht {tp_id} ({'Papierkorb' if moved else 'nur Auftrag'})")
            return self.send_json(200, {"ok": True})
        if path == "/internal/account-deleted":
            ids = [t for t in body.get("tour_ids") or [] if isinstance(t, str)
                   and SAFE_ID_RE.match(t)]
            remove_jobs_where(lambda j: j.get("account_id") == aid)
            n = sum(1 for t in ids if move_to_trash(t, "account", aid, name))
            self.log(f"Konto {name} gelöscht: {n} Touren im Papierkorb")
            return self.send_json(200, {"ok": True, "trashed": n})
        self.send_text(404, "Nicht gefunden.")


# =============================================================================
# KOMMANDOZEILE
# =============================================================================
def _ask_password():
    p1 = getpass.getpass("Admin-Passwort (min. 12 Zeichen): ")
    p2 = getpass.getpass("Wiederholung: ")
    if p1 != p2:
        sys.exit("Passwörter stimmen nicht überein.")
    if len(p1) < 12:
        sys.exit("Passwort muss mindestens 12 Zeichen haben.")
    return p1


def _write_config(cfg):
    """admin.json schreiben: root:andromeda-admin 0640 (wenn als root)."""
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    tmp = CONFIG_FILE.with_name(".admin.json.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
    if os.geteuid() == 0:
        import grp
        try:
            os.chown(tmp, 0, grp.getgrnam("andromeda-admin").gr_gid)
            os.chmod(tmp, 0o640)
        except KeyError:
            print("Hinweis: Gruppe andromeda-admin fehlt — Datei bleibt 0600.")
    os.replace(tmp, CONFIG_FILE)


def cmd_init_config(force):
    if CONFIG_FILE.exists() and not force:
        sys.exit(f"{CONFIG_FILE} existiert schon. Neu anlegen mit --force.")
    print("Einrichtung des Admin-Bereichs\n" + "=" * 55)
    password = _ask_password()
    secret = generate_totp_secret()
    uri = make_otpauth_uri(secret)
    print("\nIn der Authenticator-App (Aegis, 2FAS, Google Authenticator …)")
    print("einen Eintrag anlegen — Secret manuell eingeben oder QR scannen.\n")
    print("Secret:  " + " ".join(secret[i:i + 4] for i in range(0, len(secret), 4)))
    print(f"URI:     {uri}\n")
    try:
        import qrcode
        qr = qrcode.QRCode(border=1)
        qr.add_data(uri)
        qr.make(fit=True)
        qr.print_ascii(invert=True)
    except ImportError:
        print("(QR-Code im Terminal: sudo apt install python3-qrcode)")
    for attempt in range(3):
        if verify_totp(secret, input("\nCode aus der App: ").strip(), consume=False):
            break
        if attempt == 2:
            sys.exit("Drei Fehlversuche — abgebrochen. Uhrzeit von Server und "
                     "Handy prüfen und neu starten.")
        print("Code stimmt nicht.")
    _write_config({"admin_password_hash": hash_password(password),
                   "admin_totp_secret": secret})
    print(f"\nGespeichert: {CONFIG_FILE}\nDanach: sudo systemctl restart tours-admin")


def cmd_set_password():
    cfg = read_json_file(CONFIG_FILE)
    if not isinstance(cfg, dict):
        sys.exit(f"{CONFIG_FILE} fehlt — zuerst init-config.")
    cfg["admin_password_hash"] = hash_password(_ask_password())
    _write_config(cfg)
    print("Passwort geändert.")


def main():
    parser = argparse.ArgumentParser(description="Tour-Verwaltung")
    sub = parser.add_subparsers(dest="cmd")
    p = sub.add_parser("init-config", help="Passwort + TOTP einrichten")
    p.add_argument("--force", action="store_true")
    sub.add_parser("set-password", help="nur das Passwort ändern")
    args = parser.parse_args()
    if args.cmd == "init-config":
        return cmd_init_config(args.force)
    if args.cmd == "set-password":
        return cmd_set_password()

    os.umask(0o007)
    run_forever(cleanup_auth, 60, log, "auth-cleanup")
    run_forever(cleanup_orphans, 3600, log, "orphan-cleanup")
    run_forever(auto_publish, 5, log, "auto-publish")
    for d in (Paths.trash, Paths.versions, Paths.suspended):
        if not d.is_dir():
            log(f"!! Ordner fehlt: {d} (deploy/setup.sh ausführen)")
    cs = config_status()
    serve(Handler, PORT_ADMIN, log=log, banner_lines=[
        f"Konfiguration: {CONFIG_FILE} "
        f"({'ok' if cs['configured'] else 'FEHLT: ' + str(cs.get('reason'))})",
        f"Veröffentlicht: {Paths.published}",
        f"Uploads: {Paths.inbox} → {Paths.staging}",
    ])


if __name__ == "__main__":
    main()
