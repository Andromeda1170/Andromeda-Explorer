#!/usr/bin/env python3
"""
map-guard — schützt die Kartenpakete (/maps/*) vor Massen-Downloads
===================================================================

Caddy fragt vor jeder Anfrage auf /maps/* hier nach (forward_auth). Antwortet
map-guard mit 200, liefert Caddy die Datei aus; mit 429 bekommt der Client
„Zu viele Downloads“ und Retry-After.

Gezählt wird je Client (IPv4-Adresse, bei IPv6 das /64-Netz, weil ein Gerät
seine Adresse darin wechseln kann):

  * Datenmenge: angeforderte Bytes in den letzten 24 Stunden (Fortsetzen per
    Range zählt nur den Rest; HEAD und unveränderte Dateien zählen nicht).
    Standard 40 GB — mehr als ganz Österreich samt Nachbarn auf einmal.
  * Anfragen: höchstens 240 pro 10 Minuten (normale Installation einer
    Kachel: 5–7 Dateien).

Ein normaler Nutzer kommt nie an die Grenzen; wer die ganze Sammlung in
einer Schleife abzieht, wird gebremst. Der Zähler liegt nur im Speicher
(Neustart = frisch), es wird nichts gespeichert außer Log-Zeilen bei Sperren.

Umgebung (alle optional):
    ANDROMEDA_MAPGUARD_DAY_GB      Datenmenge je Client und 24 h   (40)
    ANDROMEDA_MAPGUARD_REQ_10MIN   Anfragen je Client und 10 min   (240)
    ANDROMEDA_MAPGUARD_ALLOW       Adressen ohne Grenze, durch Leerzeichen getrennt
"""

import ipaddress
import os
import posixpath
import threading
import time
from email.utils import parsedate_to_datetime
from urllib.parse import unquote

from andromeda_lib import PORT_MAP_GUARD, BaseHandler, DATA_DIR, Paths, make_logger, serve

DAY_BYTES = int(float(os.environ.get("ANDROMEDA_MAPGUARD_DAY_GB", "40")) * 1e9)
REQ_10MIN = int(os.environ.get("ANDROMEDA_MAPGUARD_REQ_10MIN", "240"))
ALLOW = set(os.environ.get("ANDROMEDA_MAPGUARD_ALLOW", "").split())
FREE_BYTES = 256 * 1024            # kleine Dateien (manifest.json, lookups.dat) zählen nicht

log = make_logger("map-guard")


def client_key(ip):
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return ip
    if a.version == 6:
        if a.ipv4_mapped:
            return str(a.ipv4_mapped)
        return str(ipaddress.ip_network(f"{a}/64", strict=False))
    return str(a)


def file_for(uri):
    """URI wie Caddy sie ausliefert → Datei (None = gibt es nicht/unzulässig)."""
    # So normalisiert, wie Caddy den Pfad auflöst (Prozentkodierung,
    # doppelte Schrägstriche, „.“), sonst ließe sich die Zählung umgehen.
    path = unquote(uri.split("?", 1)[0].split("#", 1)[0])
    if "\x00" in path:
        return None
    path = posixpath.normpath("/" + path.lstrip("/"))
    if path.startswith("/maps/segments4/"):
        base, rel = Paths.segments, path[len("/maps/segments4/"):]
    elif path.startswith("/maps/"):
        base, rel = DATA_DIR / "maps", path[len("/maps/"):]
    else:
        return None
    if not rel or ".." in rel.split("/") or rel.startswith("/"):
        return None
    f = (base / rel)
    try:
        return f if f.is_file() else None
    except OSError:
        return None


def requested_bytes(headers, f):
    """Wie viele Bytes diese Anfrage voraussichtlich überträgt."""
    try:
        st = f.stat()
    except OSError:
        return 0
    ims = headers.get("If-Modified-Since")
    # If-None-Match hat Vorrang vor If-Modified-Since: passt das ETag nicht,
    # liefert Caddy trotz Datum die ganze Datei. Daher nur ohne If-None-Match.
    if ims and not headers.get("If-None-Match"):
        try:
            if parsedate_to_datetime(ims).timestamp() >= int(st.st_mtime):
                return 0                     # 304, unverändert
        except (TypeError, ValueError):
            pass
    size = st.st_size
    rng = (headers.get("Range") or "").strip()
    # Mit If-Range kann statt des Bereichs die ganze Datei kommen
    if rng.startswith("bytes=") and "," not in rng and not headers.get("If-Range"):
        a, _, b = rng[6:].partition("-")
        try:
            if a and b:
                return max(0, min(int(b), size - 1) - int(a) + 1)
            if a:
                return max(0, size - int(a))
            if b:
                return min(int(b), size)
        except ValueError:
            pass
    return size


class Ledger:
    """Je Client: Bytes in Stunden-Töpfen (24 h) und Anfragezeiten (10 min)."""

    def __init__(self):
        self.lock = threading.Lock()
        self.data = {}          # key → {"hours": {hour: bytes}, "reqs": [ts...], "seen": ts}
        self.last_cleanup = time.time()

    def check(self, key, nbytes):
        now = time.time()
        hour = int(now // 3600)
        with self.lock:
            d = self.data.setdefault(key, {"hours": {}, "reqs": [], "seen": now})
            d["seen"] = now
            d["hours"] = {h: b for h, b in d["hours"].items() if h > hour - 24}
            d["reqs"] = [t for t in d["reqs"] if t > now - 600]
            if len(d["reqs"]) >= REQ_10MIN:
                return False, 600 - (now - d["reqs"][0]), "Anfragen"
            used = sum(d["hours"].values())
            if nbytes > 0 and used + nbytes > DAY_BYTES and used > 0:
                # warten, bis genug alte Stunden herausfallen
                need, wait = used + nbytes - DAY_BYTES, 3600
                for h in sorted(d["hours"]):
                    need -= d["hours"][h]
                    wait = (h + 24) * 3600 - now
                    if need <= 0:
                        break
                return False, max(60, wait), "Downloads"
            d["reqs"].append(now)
            if nbytes > 0:
                d["hours"][hour] = d["hours"].get(hour, 0) + nbytes
            if now - self.last_cleanup > 3600:
                self.last_cleanup = now
                for k in [k for k, v in self.data.items() if v["seen"] < now - 86400]:
                    del self.data[k]
            return True, 0, ""


LEDGER = Ledger()


class Handler(BaseHandler):
    log = staticmethod(log)
    cors_origin = "*"

    def do_GET(self):
        if not self.is_from_caddy():
            return self.send_text(403, "Nur über Caddy.")
        ip = self.client_ip()
        uri = self.headers.get("X-Forwarded-Uri", "")
        method = self.headers.get("X-Forwarded-Method", "GET").upper()
        if ip in ALLOW or method in ("HEAD", "OPTIONS"):
            return self.send_text(200, "ok")
        f = file_for(uri)
        n = requested_bytes(self.headers, f) if f else 0
        if n < FREE_BYTES:
            n = 0
        ok, wait, what = LEDGER.check(client_key(ip), n)
        if ok:
            return self.send_text(200, "ok")
        wait = max(1, int(wait + 0.999))
        self.rlog(f"GESPERRT ({what}) {uri[:80]} — {wait // 60} min")
        mins = max(1, wait // 60)
        self.send_text(429, f"Zu viele {what} von dieser Adresse. Bitte in etwa {mins} Minuten erneut versuchen.",
                       {"Retry-After": str(wait)})

    def is_from_caddy(self):
        return self.client_address[0] in ("127.0.0.1", "::1")


def main():
    serve(Handler, PORT_MAP_GUARD, log=log, banner_lines=[
        f"Grenzen je Client: {DAY_BYTES / 1e9:.0f} GB / 24 h, {REQ_10MIN} Anfragen / 10 min"
        + (f", ohne Grenze: {' '.join(sorted(ALLOW))}" if ALLOW else ""),
    ])


if __name__ == "__main__":
    main()
