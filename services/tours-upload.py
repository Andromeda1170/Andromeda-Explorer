#!/usr/bin/env python3
"""
tours-upload — öffentlicher TourPack-Upload
===========================================

(vorher tourpack-upload.py)

    POST /upload   Body: die .tourpack-Datei, Header X-Tourpack-Name,
                   optional X-Tour-Id (eigene Tour aktualisieren; ohne
                   Angabe gilt die ID in der Datei) oder X-Tour-New: 1

Nur mit Konto: Website über das Cookie andromeda_account, die App über
„Authorization: Bearer …“. tours-account prüft die Sitzung, vergibt die
Tour-ID (oder bestätigt, dass die Tour dem Konto gehört) und sagt, ob
die Tour ohne Prüfung veröffentlicht werden darf (etabliertes Konto).

Prüft nur die Struktur (ZIP, Whitelist, Größen, mimetype, manifest,
route) — kein Bild wird hier geöffnet. Gültige Uploads landen in
tours/inbox/<job>.tourpack mit einem Auftragszettel in tours/jobs/.
Erst wenn der Admin „Aufbereiten“ wählt, verarbeitet tours-sanitizer
die Datei.

Schutz: 20 Uploads pro Stunde und Konto, 30 pro Stunde und IP (/64),
max. 30 MB pro Datei, max. 1 GB im Eingang insgesamt, wartende Uploads
je Konto höchstens 100 MB (neue Konten 60 MB), höchstens 4 Uploads
gleichzeitig. Die Sitzung wird geprüft, bevor die Datei gelesen wird.

Schreibt nur: Paths.inbox, Paths.jobs.
"""

import json
import threading
import tourpack_rules
import time
import uuid
from pathlib import PurePosixPath
from urllib.parse import urlparse

from andromeda_lib import (
    ORIGIN, PORT_ACCOUNT, PORT_UPLOAD, SAFE_FILENAME_RE, SAFE_ID_RE, BaseHandler, Paths,
    SlidingWindowLimiter, atomic_write_bytes, atomic_write_json, http_request,
    inspect_tourpack, make_logger, serve,
)

log = make_logger("tours-upload")

MAX_FILE_BYTES = 30 * 1024 * 1024
MAX_INBOX_BYTES = 1024 * 1024 * 1024
MAX_ACCOUNT_PENDING = 100 * 1024 * 1024        # wartende Uploads je Konto (Fund 7)
MAX_ACCOUNT_PENDING_NEW = 60 * 1024 * 1024
MAX_PARALLEL = 4                               # gleichzeitige Uploads (Fund 6)
_parallel = threading.BoundedSemaphore(MAX_PARALLEL)
RATE = SlidingWindowLimiter(30, 3600, 3600)
ACCOUNT_RATE = SlidingWindowLimiter(20, 3600, 3600)
ACCOUNT_COOKIE = "andromeda_account"

_inbox_lock = threading.Lock()


def inbox_usage_bytes():
    total = 0
    for f in Paths.inbox.glob("*.tourpack"):
        try:
            total += f.stat().st_size
        except OSError:
            pass
    return total


def account_pending_bytes(account_id):
    """Größe der noch nicht erledigten Uploads eines Kontos im Eingang."""
    total = 0
    for jp in Paths.jobs.glob("*.json"):
        try:
            job = json.loads(jp.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(job, dict) and job.get("account_id") == account_id \
                and job.get("status") in ("waiting", "requested", "processing"):
            total += int(job.get("size") or 0)
    return total


def session_check(token):
    """Sitzung prüfen, ohne eine Tour anzulegen. None = nicht erreichbar."""
    try:
        status, _, body = http_request(
            f"http://127.0.0.1:{PORT_ACCOUNT}/internal/session-check",
            data=json.dumps({"token": token}).encode(),
            headers={"Content-Type": "application/json"}, method="POST", timeout=10)
        data = json.loads(body or b"{}")
        return data if status == 200 else None
    except (OSError, ValueError) as e:
        log(f"! tours-account nicht erreichbar: {e}")
        return None


def upload_begin(token, tour_id, title, size=0):
    """Fragt tours-account. Liefert dessen Antwort oder None (nicht erreichbar)."""
    try:
        status, _, body = http_request(
            f"http://127.0.0.1:{PORT_ACCOUNT}/internal/upload-begin",
            data=json.dumps({"token": token, "tour_id": tour_id, "title": title, "size": size}).encode(),
            headers={"Content-Type": "application/json"}, method="POST", timeout=10)
        data = json.loads(body or b"{}")
        return data if status == 200 else None
    except (OSError, ValueError) as e:
        log(f"! tours-account nicht erreichbar: {e}")
        return None


def tour_event(tour_id, event):
    try:
        http_request(f"http://127.0.0.1:{PORT_ACCOUNT}/internal/tour-event",
                     data=json.dumps({"tour_id": tour_id, "event": event}).encode(),
                     headers={"Content-Type": "application/json"}, method="POST", timeout=10)
    except OSError:
        pass


class Handler(BaseHandler):
    timeout = 60
    log = staticmethod(log)
    cors_methods = "POST, OPTIONS"
    cors_headers = "Content-Type, X-Tourpack-Name, X-Tour-Id, X-Tour-New, Authorization"
    cors_credentials = True

    def account_token(self):
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Bearer "):
            return auth[7:].strip()
        for part in self.headers.get("Cookie", "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == ACCOUNT_COOKIE:
                return v
        return None

    def do_GET(self):
        self.send_text(405, "Nur POST auf /upload erlaubt.")

    def do_POST(self):
        if urlparse(self.path).path != "/upload":
            return self.send_text(404, "Nicht gefunden.")
        origin = self.headers.get("Origin")
        if origin and origin != ORIGIN:
            self.rlog(f"BLOCK — falsche Origin: {origin[:80]}")
            return self.send_json(403, {"error": "Ungültige Origin"})
        token = self.account_token()
        if not token:
            return self.send_json(401, {"error": "Zum Hochladen anmelden.", "code": "login"})
        ok, wait = RATE.check(self.client_key())
        if not ok:
            return self.send_too_many(wait, "Uploads")

        name = tourpack_rules.clean_name(PurePosixPath(self.headers.get("X-Tourpack-Name", "").strip()
                                                       .replace("\\", "/")).name)
        if not name:
            return self.send_json(400, {"error": "Dateiname fehlt"})
        if not SAFE_FILENAME_RE.match(name):
            return self.send_json(400, {"error": "Ungültiger Dateiname"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_FILE_BYTES:
            return self.send_json(413, {"error": "Datei zu groß. Maximal 30 MB."})

        # Sitzung, Kontingent und Kontolimit prüfen, bevor 30 MB gelesen werden
        chk = session_check(token)
        if chk is None:
            return self.send_json(503, {"error": "Hochladen ist gerade nicht möglich. "
                                                 "Bitte später erneut versuchen."})
        if not chk.get("ok"):
            self.close_connection = True
            status = 403 if chk.get("code") == "blocked" else 401
            return self.send_json(status, {"error": chk.get("error") or "Zum Hochladen anmelden.",
                                           "code": chk.get("code") or "login"})
        ok, wait = ACCOUNT_RATE.check(chk["account_id"])
        if not ok:
            self.close_connection = True
            return self.send_too_many(wait, "Uploads")
        limit = MAX_ACCOUNT_PENDING if chk.get("established") else MAX_ACCOUNT_PENDING_NEW
        if account_pending_bytes(chk["account_id"]) + length > limit:
            self.close_connection = True
            return self.send_json(429, {"error": "Zu viele Uploads warten noch auf die Prüfung. "
                                                 "Bitte später erneut versuchen."})
        if not _parallel.acquire(blocking=False):
            self.close_connection = True
            return self.send_json(503, {"error": "Gerade laufen viele Uploads. Bitte gleich erneut versuchen."},
                                  {"Retry-After": "10"})
        try:
            data = self.read_body(MAX_FILE_BYTES)
        finally:
            _parallel.release()
        if data is None:
            return self.send_json(400, {"error": "Konnte Datei nicht lesen"})

        ok, info = inspect_tourpack(data)
        if not ok:
            self.rlog(f"Upload abgelehnt ({info})")
            return self.send_json(400, {"error": f"Ungültiges TourPack: {info}"})

        # Welche Tour? X-Tour-Id, sonst die ID in der Datei — gehört sie dem
        # Konto, wird es eine Änderung. X-Tour-New: 1 erzwingt eine neue Tour.
        want = self.headers.get("X-Tour-Id", "").strip() or info.get("id")
        if self.headers.get("X-Tour-New") == "1" or not (want and SAFE_ID_RE.match(want)):
            want = None
        acc = upload_begin(token, want, info.get("title") or "", len(data))
        if acc is None:
            return self.send_json(503, {"error": "Hochladen ist gerade nicht möglich. "
                                                 "Bitte später erneut versuchen."})
        if not acc.get("ok"):
            status = 403 if acc.get("code") == "blocked" else 401
            return self.send_json(status, {"error": acc.get("error") or "Zum Hochladen anmelden.",
                                           "code": acc.get("code") or "login"})
        account = acc["account"]

        job_id = uuid.uuid4().hex
        src = Paths.inbox / f"{job_id}.tourpack"
        with _inbox_lock:
            usage = inbox_usage_bytes()
            if usage + len(data) > MAX_INBOX_BYTES:
                tour_event(acc["tour_id"], "job-removed")
                self.rlog(f"Upload abgelehnt — Eingang voll ({usage >> 20} MB)")
                return self.send_json(503, {"error": "Der Upload-Bereich ist derzeit "
                                                     "voll. Bitte später erneut versuchen."})
            try:
                atomic_write_bytes(src, data)
                atomic_write_json(Paths.jobs / f"{job_id}.json", {
                    "id": job_id,
                    "original_name": name,
                    "uploaded_at": time.time(),
                    "status": "waiting",
                    "size": len(data),
                    "manifest_preview": info,
                    "tour_id": acc["tour_id"],
                    "mode": acc["mode"],
                    "auto": bool(acc.get("auto")),
                    "account_id": account["id"],
                    "account_name": account["name"],
                    "session_id": acc.get("session_id"),
                })
            except OSError as e:
                self.rlog(f"! Schreiben fehlgeschlagen: {e}")
                src.unlink(missing_ok=True)
                tour_event(acc["tour_id"], "job-removed")
                return self.send_json(500, {"error": "Serverfehler"})
        self.rlog(f"Upload ok: {job_id} ({len(data)} B, {name}) von {account['name']}, "
                  f"{acc['mode']} {acc['tour_id']}{' (direkt)' if acc.get('auto') else ''}")
        self.send_json(200, {"ok": True, "tour_id": acc["tour_id"], "mode": acc["mode"],
                             "direct": bool(acc.get("auto"))})


def main():
    for d in (Paths.inbox, Paths.jobs):
        if not d.is_dir():
            log(f"!! Ordner fehlt: {d} (deploy/setup.sh ausführen)")
    serve(Handler, PORT_UPLOAD, log=log, banner_lines=[
        f"Eingang: {Paths.inbox} (max. {MAX_INBOX_BYTES >> 30} GB, "
        f"{MAX_FILE_BYTES >> 20} MB pro Datei)",
        f"Limit:   {RATE.max} Uploads / {RATE.window // 60} min pro IP",
    ])


if __name__ == "__main__":
    main()
