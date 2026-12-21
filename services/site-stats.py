#!/usr/bin/env python3
"""
site-stats — Aufrufstatistik und Auffälligkeiten ohne IP-Adressen
================================================================

Caddy schickt jede Anfrage als JSON-Zeile an 127.0.0.1:8091 (Log-Ausgabe
„net“, siehe deploy/Caddyfile). Der Dienst wertet die Zeile im
Arbeitsspeicher aus und speichert nur Zähler:

- Statistik (Tageszähler, unbegrenzt aufbewahrt): Seitenaufrufe je Seite,
  eindeutige Besucher, Herkunft (nur Domain), Gerätetyp, Downloads (APK,
  Kartenpakete), Nutzung der Dienste (Anzahl, Antwortzeit, Fehler,
  Sperren), Abrufe je Tour.
  Eindeutige Besucher: SHA-256 aus einem zufälligen Tageswert, IP-Adresse
  und User-Agent. Der Tageswert liegt nur im Arbeitsspeicher und wird um
  Mitternacht (UTC) verworfen; gespeichert wird nur die Anzahl.

- Auffälligkeiten (14 Tage): Zähler je 10 Minuten, Art und gekürztem Netz
  (IPv4 /24, IPv6 /48). Danach bleiben nur Tagessummen je Art.

HTTP-API (nur 127.0.0.1, gemeinsames Geheimnis):
    GET /internal/summary?days=30|365|0    Statistik (0 = alles)
    GET /internal/abuse?days=7             Auffälligkeiten und Hinweise
    GET /internal/alerts                   Hinweise der letzten 24 Stunden

Schwellwerte: /etc/andromeda/site-stats.json (optional), sonst THRESHOLDS.
"""
import hashlib
import json
import re
import secrets
import socketserver
import sqlite3
import threading
import time
from urllib.parse import parse_qs, urlparse

from andromeda_lib import (
    CONFIG_DIR, LISTEN_HOST, PORT_SITE_STATS, PORT_SITE_STATS_LOG, BaseHandler, Paths,
    make_logger, masked_net, read_json_file, run_forever, serve,
)

log = make_logger("site-stats")

DB_FILE = Paths.site_stats / "site-stats.db"
FLUSH_S = 60
ABUSE_KEEP_S = 14 * 86400
BUCKET_S = 600                      # Auffälligkeiten: 10-Minuten-Fenster
MAX_LINE = 64 * 1024
MAX_KEYS_PER_DAY = 20000            # Schutz gegen beliebig viele Schlüssel (Referer, Pfade)
MAX_VISITORS_PER_DAY = 300000       # Prüfsummen im Arbeitsspeicher (~30 MB), darüber nur noch geschätzt

# Schwellwerte für Hinweise (je gekürztem Netz). Fenster: "hour" | "bucket" (10 min)
THRESHOLDS = {
    "limit":     {"n": 20, "window": "hour",   "label": "Sperren durch Limits"},
    "login":     {"n": 1,  "window": "hour",   "label": "Anmeldesperre"},
    "notfound":  {"n": 30, "window": "bucket", "label": "404-Antworten"},
    "maplimit":  {"n": 1,  "window": "hour",   "label": "Kartendownload-Limit erreicht"},
    "overpass":  {"n": 0,  "window": "hour",   "label": "Abgelehnte Overpass-Abfragen (nur gezählt)"},
    "attack":    {"n": 0,  "window": "hour",   "label": "Angriffspfade (nur gezählt)"},
}

BOT_RE = re.compile(r"bot|crawl|spider|slurp|curl|wget|python|httpclient|java/|go-http|"
                    r"headless|scrapy|monitor|uptime|preview|facebookexternalhit|feedfetcher",
                    re.IGNORECASE)
MOBILE_RE = re.compile(r"mobile|android|iphone|ipad|ipod", re.IGNORECASE)
ATTACK_RE = re.compile(r"(^|/)(wp-admin|wp-login|wp-content|wp-includes|wordpress|xmlrpc\.php|\.env|\.git|"
                       r"\.aws|\.ssh|\.DS_Store|\.vscode|\.idea|phpmyadmin|pma|cgi-bin|vendor/phpunit|"
                       r"actuator|admin\.php|config\.php|config\.json|configuration\.php|server-status|"
                       r"boaform|HNAP1|@vite|redfish|telescope|_ignition|solr|druid|owa|ecp|autodiscover|"
                       r"geoserver|containers/json|v1\.\d+/|api/v1/pods|\.php\d?$|\.asp|\.aspx|\.jsp|"
                       r"backup|\.sql|\.bak|\.old|\.zip$|\.tar|sftp-config|credentials|id_rsa)", re.IGNORECASE)
PAGE_NAMES = {
    "/": "Startseite", "/index.html": "Startseite", "/routing.html": "Routenplaner",
    "/navigation.html": "Navigation", "/tourpack-viewer.html": "Tour-Betrachter",
    "/tourpack-editor.html": "TourPack-Editor", "/upload.html": "Upload", "/konto.html": "Konto",
    "/app.html": "App", "/hilfe.html": "Hilfe", "/rechtliches.html": "Rechtliches",
    "/impressum.html": "Impressum", "/touren": "Tourliste", "/touren/": "Tourliste",
}
TOUR_PAGE_RE = re.compile(r"^/tourpack/([A-Za-z0-9_-]{1,64})/(index\.html)?$")
TOUR_LOAD_RE = re.compile(r"^/tourpack/([A-Za-z0-9_-]{1,64})/route\.json$")
APK_RE = re.compile(r"^/downloads/andromeda-explorer-([0-9][0-9A-Za-z.-]{0,30})\.apk$")
MAP_RE = re.compile(r"^/maps/(map|terrain|trails|segments4)/([A-Za-z0-9_.-]{1,80})$")
PROFILE_NAMES = {"wandern": "Wandern", "trekking": "Trekkingrad", "rennrad": "Rennrad", "laufen": "Laufen"}


# =============================================================================
# SPEICHER
# =============================================================================
_db = None
_db_lock = threading.Lock()


def db():
    global _db
    if _db is None:
        Paths.site_stats.mkdir(parents=True, exist_ok=True)
        _db = sqlite3.connect(DB_FILE, check_same_thread=False, isolation_level=None)
        _db.execute("PRAGMA journal_mode = WAL")
        _db.executescript("""
            CREATE TABLE IF NOT EXISTS daily (
                day TEXT NOT NULL, key TEXT NOT NULL, value INTEGER NOT NULL,
                PRIMARY KEY (day, key));
            CREATE TABLE IF NOT EXISTS abuse (
                bucket INTEGER NOT NULL, net TEXT NOT NULL, kind TEXT NOT NULL,
                n INTEGER NOT NULL, sample TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (bucket, net, kind));
            CREATE TABLE IF NOT EXISTS abuse_daily (
                day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL,
                PRIMARY KEY (day, kind));
        """)
    return _db


def thresholds():
    cfg = read_json_file(CONFIG_DIR / "site-stats.json")
    out = {k: dict(v) for k, v in THRESHOLDS.items()}
    if isinstance(cfg, dict):
        for k, v in cfg.items():
            if k in out and isinstance(v, dict) and isinstance(v.get("n"), int) and v["n"] >= 0:
                out[k]["n"] = v["n"]
    return out


# =============================================================================
# ZÄHLER IM ARBEITSSPEICHER
# =============================================================================
class Counters:
    def __init__(self):
        self.lock = threading.Lock()
        self.daily = {}          # (day, key) → n
        self.abuse = {}          # (bucket, net, kind) → [n, sample]
        self.salt_day = None
        self.salt = b""
        self.visitors = set()    # Tagesprüfsummen, nur im Arbeitsspeicher
        self.visitors_base = 0   # Besucher dieses Tages vor dem letzten Start
        self.keys_today = 0
        self.visitors_over = 0   # über MAX_VISITORS_PER_DAY hinaus (Obergrenze, keine Prüfsumme)
        self.closed_days = []    # (Tag, Besucher) abgeschlossener Tage, beim nächsten Flush gespeichert

    def visitor_count(self):
        return self.visitors_base + len(self.visitors) + self.visitors_over

    def _roll(self, day):
        """Tageswechsel: Zufallswert und Prüfsummen verwerfen. Aufruf mit self.lock."""
        if day == self.salt_day:
            return
        if self.salt_day and day < self.salt_day:
            return               # verspätete Zeile vom Vortag: dem laufenden Tag zurechnen
        if self.salt_day:
            self.closed_days.append((self.salt_day, self.visitor_count()))
        self.salt_day = day
        self.salt = secrets.token_bytes(32)
        self.visitors = set()
        self.visitors_over = 0
        self.keys_today = 0
        with _db_lock:
            row = db().execute("SELECT value FROM daily WHERE day = ? AND key = 'visitors'",
                               (day,)).fetchone()
        self.visitors_base = row[0] if row else 0

    def add(self, day, key, n=1):
        k = (day, key)
        if k not in self.daily:
            if self.keys_today >= MAX_KEYS_PER_DAY and not key.startswith(("views", "svc:", "dl:")):
                return
            self.keys_today += 1
        self.daily[k] = self.daily.get(k, 0) + n

    def visitor(self, ip, ua):
        h = hashlib.sha256(self.salt + ip.encode() + b"\0" + ua.encode("utf-8", "ignore")).digest()[:12]
        if len(self.visitors) < MAX_VISITORS_PER_DAY:
            self.visitors.add(h)
        elif h not in self.visitors:
            self.visitors_over += 1

    def flag(self, ts, ip, kind, sample=""):
        b = int(ts // BUCKET_S) * BUCKET_S
        k = (b, masked_net(ip), kind)
        e = self.abuse.setdefault(k, [0, sample[:120]])
        e[0] += 1

    def flush(self):
        with self.lock:
            daily, self.daily = self.daily, {}
            abuse, self.abuse = self.abuse, {}
            vdays = self.closed_days + ([(self.salt_day, self.visitor_count())] if self.salt_day else [])
            self.closed_days = []
        with _db_lock:
            c = db()
            c.execute("BEGIN")
            for (day, key), n in daily.items():
                c.execute("INSERT INTO daily (day, key, value) VALUES (?,?,?)"
                          " ON CONFLICT(day, key) DO UPDATE SET value = value + excluded.value",
                          (day, key, n))
            for vday, vcount in vdays:
                c.execute("INSERT INTO daily (day, key, value) VALUES (?, 'visitors', ?)"
                          " ON CONFLICT(day, key) DO UPDATE SET value = MAX(value, excluded.value)",
                          (vday, vcount))
            for (b, net, kind), (n, sample) in abuse.items():
                c.execute("INSERT INTO abuse (bucket, net, kind, n, sample) VALUES (?,?,?,?,?)"
                          " ON CONFLICT(bucket, net, kind) DO UPDATE SET n = n + excluded.n",
                          (b, net, kind, n, sample))
            c.execute("COMMIT")

    def cleanup(self):
        """Auffälligkeiten älter als 14 Tage: nur Tagessummen je Art behalten."""
        cut = int(time.time() - ABUSE_KEEP_S)
        with _db_lock:
            c = db()
            c.execute("BEGIN")
            for b, kind, n in c.execute("SELECT bucket, kind, SUM(n) FROM abuse WHERE bucket < ?"
                                        " GROUP BY bucket, kind", (cut,)).fetchall():
                day = time.strftime("%Y-%m-%d", time.gmtime(b))
                c.execute("INSERT INTO abuse_daily (day, kind, n) VALUES (?,?,?)"
                          " ON CONFLICT(day, kind) DO UPDATE SET n = n + excluded.n", (day, kind, n))
            c.execute("DELETE FROM abuse WHERE bucket < ?", (cut,))
            c.execute("COMMIT")


C = Counters()


# =============================================================================
# AUSWERTUNG EINER LOGZEILE
# =============================================================================
def _hdr(req, name):
    v = (req.get("headers") or {}).get(name)
    return v[0] if isinstance(v, list) and v and isinstance(v[0], str) else ""


def _resp_hdr(e, name):
    h = e.get("resp_headers") or {}
    for k, v in h.items() if isinstance(h, dict) else ():
        if k.lower() == name.lower() and isinstance(v, list) and v:
            return str(v[0])
    return ""


def handle_entry(e):
    req = e.get("request")
    if not isinstance(req, dict):
        return
    ts = time.time()           # Zeit des Empfangs (Caddy schickt sofort), nicht vom Inhalt abhängig
    day = time.strftime("%Y-%m-%d", time.gmtime(ts))
    ip = req.get("client_ip") or req.get("remote_ip") or ""
    method = req.get("method") or ""
    uri = req.get("uri") or "/"
    path = urlparse(uri).path or "/"
    status = e.get("status") if isinstance(e.get("status"), int) else 0
    dur_ms = int(float(e.get("duration") or 0) * 1000)
    size = e.get("size") if isinstance(e.get("size"), int) else 0
    ua = _hdr(req, "User-Agent")
    bot = not ua or bool(BOT_RE.search(ua))

    with C.lock:
        C._roll(day)
        day = C.salt_day
        # --- Auffälligkeiten (auch Bots) ----------------------------------
        if ATTACK_RE.search(path):
            C.flag(ts, ip, "attack", path)
        elif status == 404:
            C.flag(ts, ip, "notfound", path)
        if status == 400 and _resp_hdr(e, "X-Andromeda-Event") == "overpass":
            C.flag(ts, ip, "overpass", path)
        if status == 429:
            kind = _resp_hdr(e, "X-Andromeda-Event")
            if path.startswith("/maps/"):
                C.flag(ts, ip, "maplimit", path)
            elif kind == "login":
                C.flag(ts, ip, "login", path)
            else:
                C.flag(ts, ip, "limit", path)

        # --- Dienste (App und Website, auch ohne Browser) ------------------
        svc = service_of(method, path, uri)
        if svc:
            for k in svc:
                C.add(day, f"svc:{k}:n")
                C.add(day, f"svc:{k}:ms", dur_ms)
                if status >= 500:
                    C.add(day, f"svc:{k}:err")
                if status == 429:
                    C.add(day, f"svc:{k}:limited")
        m = MAP_RE.match(path)
        # Kartenbau-Rechner (map-builder.py) holt bei jedem Neubau Segmente und
        # lookups.dat vom Server: kein Download durch Nutzer
        if m and "map-builder" in ua:
            m = None
        if m and status in (200, 206) and method == "GET" and not m.group(2).endswith(".json"):
            C.add(day, f"dl:map:{m.group(1)}")
            C.add(day, "bytes:map", size)
            tile = re.match(r"([EW]\d{1,3}_[NS]\d{1,2})", m.group(2))
            if tile:
                C.add(day, f"maptile:{tile.group(1)}")
        # App: ganzer Download (200) oder Bereichsanfrage ab Byte 0 (Download-Manager);
        # Fortsetzungen und Bots zählen nicht als Download
        if path.startswith("/downloads/") and path.endswith(".apk") and method == "GET" and (
                status == 200 or (status == 206 and _hdr(req, "Range").replace(" ", "").startswith("bytes=0-"))):
            if bot:
                C.add(day, "dl:apkbot")
            else:
                C.add(day, "dl:apk")
                v = APK_RE.match(path)
                C.add(day, "apkver:" + (v.group(1) if v else "andere"))
                C.add(day, "apkdev:" + ("mobil" if MOBILE_RE.search(ua) else "desktop"))
        t = TOUR_LOAD_RE.match(path)
        if t and status in (200, 304):
            C.add(day, f"tour:{t.group(1)}:load")

        # --- Seitenaufrufe (nur Browser, keine Bots) -----------------------
        if bot or method != "GET" or status not in (200, 304):
            return
        tp = TOUR_PAGE_RE.match(path)
        page = PAGE_NAMES.get(path) or ("Tourseite" if tp else None)
        if not page:
            return
        C.add(day, "views")
        C.add(day, f"page:{page}")
        if tp:
            C.add(day, f"tour:{tp.group(1)}:page")
        C.add(day, "dev:" + ("mobil" if MOBILE_RE.search(ua) else "desktop"))
        ref = _hdr(req, "Referer")
        host = (req.get("host") or "").lower()
        if ref:
            rh = (urlparse(ref).hostname or "").lower()
            if rh and rh != host and not rh.endswith("." + host):
                C.add(day, "ref:" + rh[:80])
        C.visitor(ip, ua)


def service_of(method, path, uri):
    if path == "/brouter":
        prof = (parse_qs(urlparse(uri).query).get("profile") or [""])[0]
        if prof.startswith("tourpack_"):
            # tourpack_<profil>_<prüfsumme> (vorbereitetes Standardprofil mit
            # Einstellungen der Website); ältere Namen ohne Profil: angepasst
            rest = prof[len("tourpack_"):]
            base = rest.rsplit("_", 1)[0] if "_" in rest else ""
            name = PROFILE_NAMES.get(base) or "angepasst"
        else:
            name = PROFILE_NAMES.get(prof) or "andere"
        return ["routing", f"routing:{name}"]
    if path.startswith("/nominatim/"):
        return ["ortssuche"]
    if path == "/overpass":
        return ["poi"]
    if path == "/search":
        return ["toursuche"]
    if path == "/upload" and method == "POST":
        return ["upload"]
    if path.startswith("/profile/"):
        return ["profil"]
    if path.startswith("/account/api/"):
        return ["konto"]
    if TOUR_LOAD_RE.match(path):
        return ["tourabruf"]
    return None


# =============================================================================
# EMPFANG DER LOGZEILEN (TCP)
# =============================================================================
class LogHandler(socketserver.StreamRequestHandler):
    def handle(self):
        if self.client_address[0] not in ("127.0.0.1", "::1"):
            return
        while True:
            line = self.rfile.readline(MAX_LINE + 1)
            if not line:
                return
            if len(line) > MAX_LINE:
                continue
            try:
                e = json.loads(line)
                if isinstance(e, dict):
                    handle_entry(e)
            except (ValueError, TypeError, KeyError):
                continue
            except Exception as ex:  # noqa: BLE001 — eine Zeile darf den Empfang nie beenden
                log(f"! Zeile: {type(ex).__name__}: {ex}")


class LogServer(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True


# =============================================================================
# ABFRAGEN
# =============================================================================
def summary(days):
    since = time.strftime("%Y-%m-%d", time.gmtime(time.time() - days * 86400)) if days else "0000"
    with _db_lock:
        rows = db().execute("SELECT day, key, value FROM daily WHERE day >= ? ORDER BY day",
                            (since,)).fetchall()
    series, totals = {}, {}
    for day, key, v in rows:
        if key in ("views", "visitors", "dl:apk", "bytes:map") or key.startswith(("svc:", "dl:map:")):
            series.setdefault(day, {})[key] = v
        totals[key] = totals.get(key, 0) + v

    def top(prefix, n=30):
        items = [(k[len(prefix):], v) for k, v in totals.items() if k.startswith(prefix)]
        return sorted(items, key=lambda x: -x[1])[:n]

    tours = {}
    for k, v in totals.items():
        if k.startswith("tour:"):
            _, tid, what = k.split(":", 2)
            tours.setdefault(tid, {"page": 0, "load": 0})[what] = v
    services = {}
    for k, v in totals.items():
        if k.startswith("svc:"):
            name, what = k[4:].rsplit(":", 1)
            services.setdefault(name, {"n": 0, "ms": 0, "err": 0, "limited": 0})[what] = v
    for s in services.values():
        s["avg_ms"] = round(s["ms"] / s["n"]) if s["n"] else 0
        del s["ms"]
    return {
        "days": [{"day": d, **v} for d, v in sorted(series.items())],
        "totals": {k: totals.get(k, 0) for k in ("views", "visitors", "dl:apk", "dl:apkbot", "bytes:map")},
        "pages": top("page:"), "referrers": top("ref:"), "devices": top("dev:"),
        "maps": top("dl:map:"), "maptiles": top("maptile:", 50),
        "apkversions": top("apkver:"), "apkdevices": top("apkdev:"),
        "services": services, "tours": tours,
    }


def abuse(days):
    cut = int(time.time() - days * 86400)
    th = thresholds()
    with _db_lock:
        rows = db().execute("SELECT bucket, net, kind, n, sample FROM abuse WHERE bucket >= ?",
                            (cut,)).fetchall()
        older = db().execute("SELECT day, kind, n FROM abuse_daily ORDER BY day DESC LIMIT 400").fetchall()
    per_day, nets, hourly = {}, {}, {}
    hits = {k: 0 for k in th}          # wie oft jede Schwelle angeschlagen hat
    for b, net, kind, n, sample in rows:
        day = time.strftime("%Y-%m-%d", time.gmtime(b))
        per_day.setdefault(day, {}).setdefault(kind, 0)
        per_day[day][kind] += n
        e = nets.setdefault(net, {"net": net, "kinds": {}, "first": b, "last": b, "sample": sample, "alerts": 0})
        e["kinds"][kind] = e["kinds"].get(kind, 0) + n
        e["first"], e["last"] = min(e["first"], b), max(e["last"], b + BUCKET_S)
        hourly.setdefault((net, kind, b // 3600), 0)
        hourly[(net, kind, b // 3600)] += n
        t = th.get(kind)
        if t and t["n"] and t["window"] == "bucket" and n >= t["n"]:
            e["alerts"] += 1
            hits[kind] += 1
    for (net, kind, _h), n in hourly.items():
        t = th.get(kind)
        if t and t["n"] and t["window"] == "hour" and n >= t["n"]:
            nets[net]["alerts"] += 1
            hits[kind] += 1
    ranked = sorted(nets.values(), key=lambda x: (-x["alerts"], -sum(x["kinds"].values())))[:100]
    return {"days": [{"day": d, **k} for d, k in sorted(per_day.items())],
            "nets": ranked, "thresholds": th, "hits": hits,
            "older": [{"day": d, "kind": k, "n": n} for d, k, n in older]}


def alerts_24h():
    a = abuse(1)
    return {"count": sum(1 for n in a["nets"] if n["alerts"]),
            "nets": [n for n in a["nets"] if n["alerts"]][:20]}


# =============================================================================
# HTTP
# =============================================================================
class Handler(BaseHandler):
    log = staticmethod(log)
    cors_origin = None

    def do_GET(self):
        if not self.is_internal_caller():
            return self.send_text(404, "Nicht gefunden.")
        u = urlparse(self.path)
        q = parse_qs(u.query)
        try:
            days = max(0, min(36500, int((q.get("days") or ["30"])[0])))
        except ValueError:
            days = 30
        C.flush()
        if u.path == "/internal/summary":
            return self.send_json(200, summary(days))
        if u.path == "/internal/abuse":
            return self.send_json(200, abuse(days or 7))
        if u.path == "/internal/alerts":
            return self.send_json(200, alerts_24h())
        self.send_text(404, "Nicht gefunden.")


def main():
    db()
    with C.lock:
        C._roll(time.strftime("%Y-%m-%d", time.gmtime()))
    logsrv = LogServer((LISTEN_HOST, PORT_SITE_STATS_LOG), LogHandler)
    threading.Thread(target=logsrv.serve_forever, daemon=True, name="logs").start()
    log(f"Zugriffslog: tcp://{LISTEN_HOST}:{PORT_SITE_STATS_LOG}")
    run_forever(C.flush, FLUSH_S, log, "flush")
    run_forever(C.cleanup, 3600, log, "cleanup")
    serve(Handler, PORT_SITE_STATS, log=log, on_stop=C.flush,
          banner_lines=["site-stats — Zähler ohne IP-Adressen"])


if __name__ == "__main__":
    main()
