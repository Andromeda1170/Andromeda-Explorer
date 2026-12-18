#!/usr/bin/env python3
"""
tours-account — Konten für den Tour-Upload
==========================================

Ein Konto besteht nur aus einem vom Server vergebenen Namen
(z. B. „QuietMarmot-42“) und einem geheimen Schlüssel
(z. B. „7Q4K-9XMP-2HDT-W8RN“). Keine E-Mail, kein Passwort, kein
Anzeigename. Wofür ein Konto gut ist: Touren hochladen, eigene Touren
löschen, Geräte verwalten.

Öffentlich (Caddy leitet /account/api/* hierher):

    GET  /account/api/challenge       Rechenaufgabe gegen Bots
    POST /account/api/register        Konto anlegen
    POST /account/api/login           Name + Schlüssel → Sitzung
    POST /account/api/logout
    GET  /account/api/me              Konto, Geräte, eigene Touren
    POST /account/api/tours/delete    eigene Tour löschen (Papierkorb)
    POST /account/api/devices/revoke  ein Gerät abmelden
    POST /account/api/key/rotate      neuer Schlüssel, andere Geräte abgemeldet
    POST /account/api/link/create     Verbindungscode für ein neues Gerät
    POST /account/api/link/redeem     Verbindungscode einlösen
    POST /account/api/confirm/create  Bestätigungscode für den Admin
    POST /account/api/delete          Konto samt Touren löschen
    POST /account/api/rename          anderer Name (nur kurz nach dem Anlegen)

Nur vom Server selbst (nicht über Caddy) erreichbar: /internal/* für
tours-upload (Sitzung prüfen, Tour-ID vergeben) und tours-admin
(Kontoverwaltung, Ereignisse).

Sitzungen: Website über das Cookie andromeda_account (HttpOnly, Secure,
SameSite=Strict), die App später über „Authorization: Bearer …“.
Gespeichert werden nur Hashes von Schlüsseln, Sitzungen und Codes.

Probezeit: Ein Gerät, das sich nur mit dem Schlüssel angemeldet hat,
gilt PROBATION_DAYS Tage lang nicht als vertrauenswürdig. Über ein
vertrauenswürdiges Gerät verbundene Geräte erben dessen Vertrauen.

Schreibt nur: Paths.accounts.
"""

import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import threading
import time
from urllib.parse import parse_qs, urlparse

from andromeda_lib import (
    ORIGIN, PORT_ACCOUNT, PORT_ADMIN, SAFE_ID_RE, BaseHandler, DailyQuota, Paths,
    SlidingWindowLimiter, http_request, make_logger, run_forever, serve,
)

log = make_logger("tours-account")

DB_FILE = Paths.accounts / "accounts.db"
SECRET_FILE = Paths.accounts / "pow-secret"

COOKIE = "andromeda_account"
# Herkunft der App-Webansicht (Capacitor); fremde Websites können sie nicht vortäuschen
APP_ORIGINS = {"https://localhost", "capacitor://localhost"}
PROBATION_DAYS = 7
ESTABLISHED_AFTER = 5              # freigegebene Touren bis „etabliert“
PERSISTENT_SESSION_DAYS = 365
SHORT_SESSION_HOURS = 24
LINK_CODE_MINUTES = 5
CONFIRM_CODE_HOURS = 24
INACTIVE_DELETE_DAYS = 90          # Konten ohne Tour, so lange unbenutzt
MAX_SESSIONS = 20
RENAME_WINDOW_S = 3600             # Name neu würfeln: so lange nach dem Anlegen
RENAME_MAX = 100                   # … und höchstens so oft

POW_BITS = 18                      # ≈ 260 000 Hashes, 1–3 s im Browser
POW_TTL_S = 600

REGISTER_QUOTA = DailyQuota(3)                       # neue Konten pro IP und Tag
LOGIN_LIMIT = SlidingWindowLimiter(10, 900, 900)     # pro IP
LOGIN_NAME_LIMIT = SlidingWindowLimiter(10, 900, 900)  # pro Kontoname und /64-Netz
LOGIN_NAME_GLOBAL = SlidingWindowLimiter(200, 900, 900) # pro Kontoname insgesamt (Fund 5:
                                                        # fremde Konten nicht sperrbar)
LINK_LIMIT = SlidingWindowLimiter(10, 900, 900)
CHALLENGE_LIMIT = SlidingWindowLimiter(30, 3600, 3600)
ACTION_LIMIT = SlidingWindowLimiter(60, 600, 600)    # sonstige POSTs pro IP

KEY_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"     # ohne 0/O/1/I
KEY_LEN = 16                                         # 15 Zufallszeichen + Prüfzeichen
SCRYPT = dict(n=2 ** 14, r=8, p=1, dklen=32)

# --- Namen: handverlesen, nur freundliche Wörter ---------------------------
ADJECTIVES = """
Agile Alpine Amber Azure Bold Brave Breezy Bright Brisk Calm Careful Cheerful
Clever Cloudy Cosmic Cozy Crisp Curious Daring Dapper Eager Early Easy Elegant
Epic Fair Fearless Fluffy Foggy Free Fresh Friendly Frosty Gentle Gifted Glad
Golden Graceful Grand Happy Hardy Hidden Honest Humble Icy Jolly Joyful Keen Kind
Lively Lofty Lucky Lunar Merry Mighty Mellow Misty Modest Mossy Nimble Noble
Northern Patient Peaceful Playful Polar Proud Quick Quiet Radiant Rapid Rocky
Rosy Rustic Sandy Serene Sharp Shiny Silent Silver Sleepy Smooth Snowy Solar
Sparkling Spry Starry Steady Stormy Sturdy Sunny Swift Tall Tidy Tiny Tranquil
Trusty Velvet Vivid Wandering Warm Wild Windy Wise Witty Woody Young Zesty
Dreamy Gleaming Hearty Jaunty Placid Plucky Sunlit Twinkling Upbeat Valiant
""".split()

NOUNS = """
Alder Aspen Badger Bear Beaver Bee Beech Birch Bison Boulder Brook Buzzard Cairn
Canyon Cedar Chamois Cliff Cloud Clover Comet Condor Crane Creek Crest Crow Deer
Dipper Dragonfly Eagle Edelweiss Elk Falcon Fern Finch Fir Fjord Fox Gentian
Glacier Glade Gorge Grouse Hare Hawk Hazel Heather Hedgehog Heron Hill Ibex
Juniper Kestrel Lake Larch Lark Lichen Lynx Maple Marmot Marten Meadow Moose
Moss Newt Oak Orchid Osprey Otter Owl Peak Pebble Pine Plover Pond Puffin Rabbit
Raven Ridge River Robin Rowan Salamander Sparrow Spruce Squirrel Stag Stoat
Stone Stream Summit Swallow Tarn Thistle Thrush Torrent Trail Trout Valley Vole
Wagtail Walnut Warbler Waterfall Weasel Willow Wolf Woodpecker Wren Yew
Butterfly Chipmunk Firefly Kingfisher Lantern Meteor Nightjar Pinecone Starling
""".split()

NAME_RE = re.compile(r"^[A-Za-z]{2,40}-\d{2}$")

_db_lock = threading.RLock()
_db = None
_used_challenges = {}
_renames = {}                      # account_id → Anzahl neu gewürfelter Namen
_pow_secret = b""


# =============================================================================
# DATENBANK
# =============================================================================
SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    key_hash   TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'new',     -- new | established | blocked
    no_auto    INTEGER NOT NULL DEFAULT 0,      -- 1: nie automatisch „etabliert“
    created    REAL NOT NULL,
    last_seen  REAL NOT NULL,
    note       TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS sessions (
    id           INTEGER PRIMARY KEY,
    account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    token_hash   TEXT NOT NULL UNIQUE,
    label        TEXT NOT NULL,
    via          TEXT NOT NULL,                 -- register | key | link | admin
    created      REAL NOT NULL,
    last_seen    REAL NOT NULL,
    trusted_from REAL NOT NULL,
    expires      REAL NOT NULL,
    persistent   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS link_codes (
    code_hash    TEXT PRIMARY KEY,
    account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    trusted_from REAL NOT NULL,
    expires      REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS confirm_codes (
    code_hash    TEXT PRIMARY KEY,
    account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    session_id   INTEGER NOT NULL,
    session_created REAL NOT NULL,
    label        TEXT NOT NULL,
    expires      REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS tours (
    id              TEXT PRIMARY KEY,
    account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    title           TEXT NOT NULL DEFAULT '',
    published       INTEGER NOT NULL DEFAULT 0,
    first_published REAL,
    pending         INTEGER NOT NULL DEFAULT 0,  -- wartende Uploads
    rejected        INTEGER NOT NULL DEFAULT 0,  -- letzter Upload abgelehnt
    created         REAL NOT NULL,
    updated         REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_account ON sessions(account_id);
CREATE INDEX IF NOT EXISTS tours_account ON tours(account_id);
-- Verlauf je Tour (bleibt nach dem Löschen der Tour, fällt mit dem Konto)
CREATE TABLE IF NOT EXISTS tour_events (
    id          INTEGER PRIMARY KEY,
    at          REAL NOT NULL,
    tour_id     TEXT NOT NULL,
    account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    event       TEXT NOT NULL,                  -- upload | published | rejected | removed | deleted
    mode        TEXT NOT NULL DEFAULT '',       -- new | update (upload, published)
    bytes       INTEGER NOT NULL DEFAULT 0,     -- Größe des Uploads bzw. der Fassung
    images      INTEGER NOT NULL DEFAULT 0,
    distance_m  REAL NOT NULL DEFAULT 0,
    title       TEXT NOT NULL DEFAULT '',
    reason      TEXT NOT NULL DEFAULT ''        -- Grund (rejected), kurz
);
CREATE INDEX IF NOT EXISTS tour_events_account ON tour_events(account_id, at);
CREATE INDEX IF NOT EXISTS tour_events_tour ON tour_events(tour_id, at);
CREATE INDEX IF NOT EXISTS tour_events_at ON tour_events(at);
"""
SCHEMA_VERSION = 3          # 2: tour_events (mit Übernahme der bestehenden Touren), 3: reason


def db():
    global _db
    if _db is None:
        _db = sqlite3.connect(DB_FILE, check_same_thread=False, isolation_level=None)
        _db.row_factory = sqlite3.Row
        _db.execute("PRAGMA foreign_keys = ON")
        _db.execute("PRAGMA journal_mode = WAL")
        _db.executescript(SCHEMA)
        version = _db.execute("PRAGMA user_version").fetchone()[0]
        if version < 2:
            _backfill_events(_db)
        if version < 3:
            cols = {r["name"] for r in _db.execute("PRAGMA table_info(tour_events)")}
            if "reason" not in cols:
                _db.execute("ALTER TABLE tour_events ADD COLUMN reason TEXT NOT NULL DEFAULT ''")
        if version < SCHEMA_VERSION:
            _db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
    return _db


def _backfill_events(conn):
    """Bestehende Touren bekommen einmalig ein Upload- und ein
    Veröffentlichungs-Ereignis, damit die Verläufe nicht leer beginnen."""
    if conn.execute("SELECT 1 FROM tour_events LIMIT 1").fetchone():
        return
    conn.execute("BEGIN")
    for t in conn.execute("SELECT * FROM tours").fetchall():
        conn.execute("INSERT INTO tour_events (at, tour_id, account_id, event, mode, title)"
                     " VALUES (?,?,?,?,?,?)", (t["created"], t["id"], t["account_id"], "upload", "new", t["title"]))
        if t["first_published"]:
            conn.execute("INSERT INTO tour_events (at, tour_id, account_id, event, mode, title)"
                         " VALUES (?,?,?,?,?,?)", (t["first_published"], t["id"], t["account_id"],
                                                   "published", "new", t["title"]))
    conn.execute("COMMIT")


def _int(v, lo=0, hi=10**12):
    try:
        return max(lo, min(hi, int(v)))
    except (TypeError, ValueError):
        return 0


def log_event(conn, tour_id, account_id, event, mode="", bytes_=0, images=0, distance_m=0.0, title="",
              reason=""):
    conn.execute("INSERT INTO tour_events (at, tour_id, account_id, event, mode, bytes, images,"
                 " distance_m, title, reason) VALUES (?,?,?,?,?,?,?,?,?,?)",
                 (time.time(), tour_id, account_id, event, mode if mode in ("new", "update") else "",
                  _int(bytes_), _int(images, 0, 10000),
                  float(distance_m) if isinstance(distance_m, (int, float)) and 0 <= distance_m < 1e8 else 0.0,
                  str(title or "")[:200], str(reason or "")[:200]))


def q(sql, args=()):
    with _db_lock:
        return db().execute(sql, args).fetchall()


def q1(sql, args=()):
    rows = q(sql, args)
    return rows[0] if rows else None


def tx(fn):
    """fn(conn) in einer Transaktion."""
    with _db_lock:
        conn = db()
        conn.execute("BEGIN IMMEDIATE")
        try:
            result = fn(conn)
            conn.execute("COMMIT")
            return result
        except BaseException:
            conn.execute("ROLLBACK")
            raise


# =============================================================================
# SCHLÜSSEL, NAMEN, CODES
# =============================================================================
def sha256_hex(s):
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def _key_check_char(body):
    total = sum((i + 1) * KEY_ALPHABET.index(c) for i, c in enumerate(body))
    return KEY_ALPHABET[total % len(KEY_ALPHABET)]


def new_key():
    body = "".join(secrets.choice(KEY_ALPHABET) for _ in range(KEY_LEN - 1))
    raw = body + _key_check_char(body)
    return "-".join(raw[i:i + 4] for i in range(0, KEY_LEN, 4))


def normalize_key(key):
    """Kanonische Form ohne Bindestriche oder None (falsche Zeichen,
    falsche Länge, Prüfzeichen stimmt nicht)."""
    if not isinstance(key, str):
        return None
    raw = re.sub(r"[\s\-]", "", key).upper()
    if len(raw) != KEY_LEN or any(c not in KEY_ALPHABET for c in raw):
        return None
    if _key_check_char(raw[:-1]) != raw[-1]:
        return None
    return raw


def hash_key(raw):
    salt = secrets.token_bytes(16)
    d = hashlib.scrypt(raw.encode("ascii"), salt=salt, **SCRYPT)
    return f"scrypt${salt.hex()}${d.hex()}"


def verify_key(raw, stored):
    try:
        algo, salt_hex, hash_hex = stored.split("$")
        if algo != "scrypt":
            return False
        d = hashlib.scrypt(raw.encode("ascii"), salt=bytes.fromhex(salt_hex), **SCRYPT)
        return hmac.compare_digest(d, bytes.fromhex(hash_hex))
    except (ValueError, AttributeError):
        return False


_DUMMY_HASH = None


def dummy_verify(raw):
    """Gleiche Rechenzeit, wenn es den Namen nicht gibt."""
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = hash_key("2" * KEY_LEN)
    verify_key(raw or "2" * KEY_LEN, _DUMMY_HASH)


def normalize_name(name):
    if not isinstance(name, str):
        return None
    n = re.sub(r"\s+", "", name.strip())
    return n if NAME_RE.match(n) else None


def generate_name(conn):
    for _ in range(200):
        n = (f"{secrets.choice(ADJECTIVES)}{secrets.choice(NOUNS)}-"
             f"{secrets.randbelow(100):02d}")
        if not conn.execute("SELECT 1 FROM accounts WHERE name = ?", (n,)).fetchone():
            return n
    raise RuntimeError("kein freier Name gefunden")


def new_code(groups=2):
    raw = "".join(secrets.choice(KEY_ALPHABET) for _ in range(4 * groups))
    return "-".join(raw[i:i + 4] for i in range(0, len(raw), 4))


def normalize_code(code, groups=2):
    if not isinstance(code, str):
        return None
    raw = re.sub(r"[\s\-]", "", code).upper()
    if len(raw) != 4 * groups or any(c not in KEY_ALPHABET for c in raw):
        return None
    return raw


def device_label(ua):
    ua = ua or ""
    if "AndromedaExplorerApp" in ua or "AndromedaExplorer-App" in ua:
        return "App (Android)"
    browser = ("Edge" if "Edg/" in ua else "Opera" if "OPR/" in ua
               else "Firefox" if "Firefox/" in ua else "Chrome" if "Chrome/" in ua
               else "Safari" if "Safari/" in ua else "Browser")
    system = ("Android" if "Android" in ua else "iOS" if ("iPhone" in ua or "iPad" in ua)
              else "Windows" if "Windows" in ua else "macOS" if "Mac OS X" in ua
              else "Linux" if "Linux" in ua else "")
    return f"{browser}, {system}" if system else browser


# =============================================================================
# RECHENAUFGABE (PROOF OF WORK)
# =============================================================================
def make_challenge():
    ts = int(time.time())
    rnd = secrets.token_hex(12)
    body = f"{ts}.{rnd}.{POW_BITS}"
    sig = hmac.new(_pow_secret, body.encode(), hashlib.sha256).hexdigest()[:32]
    return {"challenge": f"{body}.{sig}", "bits": POW_BITS}


def leading_zero_bits(digest):
    bits = 0
    for b in digest:
        if b == 0:
            bits += 8
            continue
        bits += 8 - b.bit_length()
        break
    return bits


def check_pow(challenge, nonce):
    if not isinstance(challenge, str) or not isinstance(nonce, (str, int)):
        return False
    nonce = str(nonce)
    if not re.fullmatch(r"\d{1,12}", nonce):
        return False
    parts = challenge.split(".")
    if len(parts) != 4:
        return False
    ts, rnd, bits, sig = parts
    body = f"{ts}.{rnd}.{bits}"
    want = hmac.new(_pow_secret, body.encode(), hashlib.sha256).hexdigest()[:32]
    if not hmac.compare_digest(want, sig):
        return False
    try:
        ts, bits = int(ts), int(bits)
    except ValueError:
        return False
    now = time.time()
    if now - ts > POW_TTL_S or ts > now + 60:
        return False
    digest = hashlib.sha256(f"{challenge}:{nonce}".encode()).digest()
    if leading_zero_bits(digest) < bits:
        return False
    with _db_lock:
        if challenge in _used_challenges:
            return False
        _used_challenges[challenge] = ts
    return True


# =============================================================================
# SITZUNGEN
# =============================================================================
def create_session(conn, account_id, label, via, trusted_from, persistent):
    now = time.time()
    token = secrets.token_urlsafe(32)
    expires = now + (PERSISTENT_SESSION_DAYS * 86400 if persistent
                     else SHORT_SESSION_HOURS * 3600)
    conn.execute(
        "INSERT INTO sessions (account_id, token_hash, label, via, created, last_seen,"
        " trusted_from, expires, persistent) VALUES (?,?,?,?,?,?,?,?,?)",
        (account_id, sha256_hex(token), label[:80], via, now, now, trusted_from,
         expires, 1 if persistent else 0))
    # Älteste Sitzungen verwerfen, wenn es zu viele werden
    conn.execute(
        "DELETE FROM sessions WHERE account_id = ? AND id NOT IN (SELECT id FROM sessions"
        " WHERE account_id = ? ORDER BY last_seen DESC LIMIT ?)",
        (account_id, account_id, MAX_SESSIONS))
    return token, expires


def session_for_token(token):
    """(session, account) oder (None, None). Aktualisiert last_seen."""
    if not isinstance(token, str) or not (20 <= len(token) <= 100):
        return None, None
    now = time.time()
    s = q1("SELECT * FROM sessions WHERE token_hash = ?", (sha256_hex(token),))
    if not s:
        return None, None
    if s["expires"] < now:
        q("DELETE FROM sessions WHERE id = ?", (s["id"],))
        return None, None
    a = q1("SELECT * FROM accounts WHERE id = ?", (s["account_id"],))
    if not a:
        return None, None
    if now - s["last_seen"] > 300:
        # Kurze Sitzungen laufen ab Inaktivität ab, lange gleiten mit
        new_exp = s["expires"] if s["persistent"] else now + SHORT_SESSION_HOURS * 3600
        q("UPDATE sessions SET last_seen = ?, expires = ? WHERE id = ?",
          (now, new_exp, s["id"]))
        q("UPDATE accounts SET last_seen = ? WHERE id = ?", (now, a["id"]))
    return s, a


def is_trusted(session):
    return session is not None and time.time() >= session["trusted_from"]


def may_publish_directly(account, session):
    return account["status"] == "established" and is_trusted(session)


def cookie_header(token, expires, persistent):
    attrs = "Path=/; HttpOnly; Secure; SameSite=Strict"
    if persistent:
        attrs += f"; Max-Age={max(0, int(expires - time.time()))}"
    return f"{COOKIE}={token}; {attrs}"


CLEAR_COOKIE = f"{COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0"


# =============================================================================
# KONTO-DATEN FÜR ANTWORTEN
# =============================================================================
def tour_rows(account_id):
    rows = q("SELECT * FROM tours WHERE account_id = ? ORDER BY updated DESC", (account_id,))
    return [{
        "id": r["id"], "title": r["title"], "published": bool(r["published"]),
        "pending": r["pending"] > 0, "rejected": bool(r["rejected"]),
        "created": r["created"], "updated": r["updated"],
    } for r in rows]


def session_rows(account_id, current_id=None):
    rows = q("SELECT * FROM sessions WHERE account_id = ? ORDER BY last_seen DESC",
             (account_id,))
    now = time.time()
    return [{
        "id": r["id"], "label": r["label"], "via": r["via"], "created": r["created"],
        "last_seen": r["last_seen"], "trusted": now >= r["trusted_from"],
        "trusted_from": r["trusted_from"], "current": r["id"] == current_id,
    } for r in rows]


def me_payload(account, session):
    return {
        "name": account["name"],
        "status": account["status"],
        "created": account["created"],
        "trusted": is_trusted(session),
        "trusted_from": session["trusted_from"],
        "direct_publish": may_publish_directly(account, session),
        "tours": tour_rows(account["id"]),
        "devices": session_rows(account["id"], session["id"]),
    }


REJECTED_ALERT_PER_DAY = 5   # Hinweis im Admin ab so vielen Ablehnungen je Konto und Tag


def tour_stats():
    """Kennzahlen für den Admin: Wochenverlauf, je Tour, je Konto."""
    weeks = {}
    for r in q("SELECT event, CAST((at + 3*86400) / 604800 AS INTEGER) AS w, COUNT(*) AS n"
               " FROM tour_events GROUP BY event, w"):
        weeks.setdefault(r["w"], {})[r["event"]] = r["n"]
    weekly = [{"week_start": w * 604800 - 3 * 86400, **v} for w, v in sorted(weeks.items())]
    tours = [dict(r) for r in q(
        "SELECT e.tour_id AS id, MAX(e.title) AS title, a.name AS account, a.id AS account_id,"
        " MIN(CASE WHEN e.event = 'upload' THEN e.at END) AS first_upload,"
        " MAX(CASE WHEN e.event IN ('upload','published') THEN e.at END) AS last_change,"
        " SUM(e.event = 'upload') AS uploads, SUM(e.event = 'published') AS publications,"
        " SUM(e.event = 'rejected') AS rejections, MAX(e.event = 'deleted') AS deleted,"
        " t.published AS published, t.pending AS pending, t.rejected AS rejected"
        " FROM tour_events e JOIN accounts a ON a.id = e.account_id"
        " LEFT JOIN tours t ON t.id = e.tour_id"
        " GROUP BY e.tour_id ORDER BY last_change DESC")]
    accounts = [dict(r) for r in q(
        "SELECT a.id, a.name, a.status, a.created, a.last_seen,"
        " (SELECT COUNT(*) FROM tours t WHERE t.account_id = a.id AND t.published = 1) AS published,"
        " (SELECT COUNT(*) FROM tours t WHERE t.account_id = a.id AND t.pending > 0) AS pending,"
        " (SELECT COUNT(*) FROM tours t WHERE t.account_id = a.id AND t.rejected = 1) AS rejected,"
        " (SELECT COUNT(*) FROM tour_events e WHERE e.account_id = a.id AND e.event = 'upload') AS uploads,"
        " (SELECT COALESCE(SUM(bytes), 0) FROM tour_events e WHERE e.account_id = a.id"
        "  AND e.event = 'upload') AS upload_bytes,"
        " (SELECT MAX(at) FROM tour_events e WHERE e.account_id = a.id AND e.event = 'upload') AS last_upload"
        " FROM accounts a ORDER BY a.last_seen DESC")]
    # Auffälligkeit: viele abgelehnte Uploads eines Kontos an einem Tag (14 Tage)
    since = time.time() - 14 * 86400
    upload_alerts = [dict(r) for r in q(
        "SELECT e.account_id, a.name, CAST(e.at / 86400 AS INTEGER) * 86400 AS day, COUNT(*) AS n"
        " FROM tour_events e JOIN accounts a ON a.id = e.account_id"
        " WHERE e.event = 'rejected' AND e.at >= ? GROUP BY e.account_id, day"
        " HAVING n >= ? ORDER BY day DESC", (since, REJECTED_ALERT_PER_DAY))]
    return {"weekly": weekly, "tours": tours, "accounts": accounts,
            "upload_alerts": upload_alerts, "upload_alert_threshold": REJECTED_ALERT_PER_DAY}


def admin_account_row(a):
    stats = q1("SELECT COUNT(*) AS n, SUM(published) AS pub, SUM(pending > 0) AS pend"
               " FROM tours WHERE account_id = ?", (a["id"],))
    sess = q1("SELECT COUNT(*) AS n FROM sessions WHERE account_id = ?", (a["id"],))
    return {
        "id": a["id"], "name": a["name"], "status": a["status"],
        "no_auto": bool(a["no_auto"]), "created": a["created"], "last_seen": a["last_seen"],
        "note": a["note"], "tours": stats["n"] or 0, "published": stats["pub"] or 0,
        "pending": stats["pend"] or 0, "devices": sess["n"] or 0,
    }


def maybe_establish(conn, account_id):
    a = conn.execute("SELECT status, no_auto FROM accounts WHERE id = ?",
                     (account_id,)).fetchone()
    if not a or a["status"] != "new" or a["no_auto"]:
        return
    n = conn.execute("SELECT COUNT(*) FROM tours WHERE account_id = ? AND"
                     " first_published IS NOT NULL", (account_id,)).fetchone()[0]
    if n >= ESTABLISHED_AFTER:
        conn.execute("UPDATE accounts SET status = 'established' WHERE id = ?",
                     (account_id,))
        log(f"Konto {account_id} ist jetzt etabliert ({n} Touren)")


def tell_admin(path, payload):
    """tours-account → tours-admin (nur lokal). (ok, Antwort)"""
    try:
        status, _, body = http_request(
            f"http://127.0.0.1:{PORT_ADMIN}/internal/{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST", timeout=20)
        data = json.loads(body or b"{}")
        return status == 200 and data.get("ok"), data
    except (OSError, ValueError) as e:
        log(f"! tours-admin nicht erreichbar ({path}): {e}")
        return False, {"error": "Verwaltung nicht erreichbar"}


# =============================================================================
# PFLEGE
# =============================================================================
def maintenance():
    now = time.time()
    q("DELETE FROM sessions WHERE expires < ?", (now,))
    q("DELETE FROM link_codes WHERE expires < ?", (now,))
    q("DELETE FROM confirm_codes WHERE expires < ?", (now,))
    old = q("SELECT id, name FROM accounts WHERE last_seen < ? AND status != 'blocked'"
            " AND NOT EXISTS (SELECT 1 FROM tours WHERE tours.account_id = accounts.id)",
            (now - INACTIVE_DELETE_DAYS * 86400,))
    for a in old:
        q("DELETE FROM accounts WHERE id = ?", (a["id"],))
        log(f"Unbenutztes Konto entfernt: {a['name']}")
    with _db_lock:
        for c in [c for c, ts in _used_challenges.items() if ts < now - POW_TTL_S - 60]:
            del _used_challenges[c]


# =============================================================================
# HTTP
# =============================================================================
class Handler(BaseHandler):
    log = staticmethod(log)
    cors_headers = "Content-Type, Authorization, X-Account-Request"
    cors_credentials = True

    # --- Helfer -------------------------------------------------------------
    def token(self):
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Bearer "):
            return auth[7:].strip()
        for part in self.headers.get("Cookie", "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == COOKIE:
                return v
        return None

    def uses_bearer(self):
        return self.headers.get("Authorization", "").startswith("Bearer ")

    def auth(self):
        s, a = session_for_token(self.token())
        if not s:
            self.send_json(401, {"error": "Nicht angemeldet", "code": "login"})
            return None, None
        if a["status"] == "blocked":
            self.send_json(403, {"error": "Dieses Konto ist gesperrt.", "code": "blocked"})
            return None, None
        return s, a

    def current_session(self):
        """Gültige Sitzung, die dieser Browser / diese App schon mitschickt."""
        t = self.token()
        s, a = session_for_token(t) if t else (None, None)
        return (s, a, t) if s else (None, None, None)

    def drop_current_session(self):
        t = self.token()
        if t:
            q("DELETE FROM sessions WHERE token_hash = ?", (sha256_hex(t),))

    def wants_token(self, body):
        return body.get("client") == "app"

    def session_reply(self, body, payload, token, expires, persistent):
        if self.wants_token(body):
            payload["token"] = token
            return self.send_json(200, payload)
        return self.send_json(200, payload,
                              {"Set-Cookie": cookie_header(token, expires, persistent)})

    # --- GET ----------------------------------------------------------------
    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        if path.startswith("/internal/"):
            if not self.is_internal_caller():
                return self.send_text(404, "Nicht gefunden.")
            return self.internal_get(path, parse_qs(parsed.query))
        if path == "/account/api/challenge":
            ok, wait = CHALLENGE_LIMIT.check(self.client_key())
            if not ok:
                return self.send_too_many(wait)
            return self.send_json(200, make_challenge(), {"Cache-Control": "no-store"})
        if path == "/account/api/me":
            s, a = session_for_token(self.token())
            if not s:
                return self.send_json(200, {"logged_in": False},
                                      {"Cache-Control": "no-store"})
            if a["status"] == "blocked":
                return self.send_json(200, {"logged_in": False, "blocked": True},
                                      {"Cache-Control": "no-store"})
            data = me_payload(a, s)
            data["logged_in"] = True
            return self.send_json(200, data, {"Cache-Control": "no-store"})
        self.send_text(404, "Nicht gefunden.")

    # --- POST ---------------------------------------------------------------
    def do_POST(self):
        path = urlparse(self.path).path
        if path.startswith("/internal/"):
            if not self.is_internal_caller():
                return self.send_text(404, "Nicht gefunden.")
            body = self.read_json(256 * 1024)
            if body is None:
                return self.send_json(400, {"error": "Ungültige Anfrage"})
            return self.internal_post(path, body)

        origin = self.headers.get("Origin")
        if origin and origin != ORIGIN and origin not in APP_ORIGINS:
            self.rlog(f"BLOCK — falsche Origin: {origin[:80]}")
            return self.send_json(403, {"error": "Ungültige Origin"})
        if not self.uses_bearer() and self.headers.get("X-Account-Request") != "1":
            return self.send_json(403, {"error": "Ungültige Anfrage"})
        body = self.read_json()
        if body is None:
            body = {}
        routes = {
            "/account/api/register": self.handle_register,
            "/account/api/login": self.handle_login,
            "/account/api/logout": self.handle_logout,
            "/account/api/tours/delete": self.handle_tour_delete,
            "/account/api/devices/revoke": self.handle_revoke,
            "/account/api/key/rotate": self.handle_rotate,
            "/account/api/link/create": self.handle_link_create,
            "/account/api/link/redeem": self.handle_link_redeem,
            "/account/api/confirm/create": self.handle_confirm_create,
            "/account/api/delete": self.handle_account_delete,
            "/account/api/rename": self.handle_rename,
        }
        fn = routes.get(path)
        if not fn:
            return self.send_text(404, "Nicht gefunden.")
        if path not in ("/account/api/register", "/account/api/login",
                        "/account/api/link/redeem"):
            ok, wait = ACTION_LIMIT.check(self.client_key())
            if not ok:
                return self.send_too_many(wait)
        fn(body)

    # --- Konto anlegen ------------------------------------------------------
    def handle_register(self, body):
        if body.get("website"):            # Lockfeld: nur Bots füllen es aus
            self.rlog("register: Lockfeld ausgefüllt")
            return self.send_json(400, {"error": "Ungültige Anfrage"})
        if not check_pow(body.get("challenge"), body.get("nonce")):
            return self.send_json(400, {"error": "Die Prüfung ist abgelaufen. "
                                                 "Bitte erneut versuchen.", "code": "pow"})
        ok, _ = REGISTER_QUOTA.consume(self.client_key())
        if not ok:
            self.rlog("register: Tageslimit")
            return self.send_json(429, {"error": "Von dieser Verbindung wurden heute "
                                                 "schon genug Konten angelegt."})
        key = new_key()
        raw = normalize_key(key)
        key_hash = hash_key(raw)
        label = device_label(self.headers.get("User-Agent"))
        persistent = bool(body.get("remember", True))

        def work(conn):
            now = time.time()
            name = generate_name(conn)
            cur = conn.execute(
                "INSERT INTO accounts (name, key_hash, created, last_seen) VALUES (?,?,?,?)",
                (name, key_hash, now, now))
            # Wer das Konto anlegt, ist von Anfang an vertrauenswürdig.
            token, expires = create_session(conn, cur.lastrowid, label, "register",
                                            now, persistent)
            return name, token, expires

        self.drop_current_session()
        name, token, expires = tx(work)
        self.rlog(f"register: {name}")
        self.session_reply(body, {"ok": True, "name": name, "key": key},
                           token, expires, persistent)

    # --- Anmelden -----------------------------------------------------------
    def handle_login(self, body):
        ok, wait = LOGIN_LIMIT.check(self.client_key())
        if not ok:
            return self.send_too_many(wait, "Anmeldeversuche")
        name = normalize_name(body.get("name"))
        raw = normalize_key(body.get("key"))
        fail = {"error": "Name oder Schlüssel stimmt nicht."}
        if name:
            ok, wait = LOGIN_NAME_LIMIT.check(f"{name.lower()}|{self.client_key()}")
            if ok:
                ok, wait = LOGIN_NAME_GLOBAL.check(name.lower())
            if not ok:
                return self.send_too_many(wait, "Anmeldeversuche")
        if not name or not raw:
            dummy_verify(raw)
            return self.send_json(401, fail)
        a = q1("SELECT * FROM accounts WHERE name = ?", (name,))
        if not a:
            dummy_verify(raw)
            self.rlog("login: unbekannter Name")
            return self.send_json(401, fail)
        if not verify_key(raw, a["key_hash"]):
            self.rlog(f"login: falscher Schlüssel für {a['name']}")
            return self.send_json(401, fail)
        if a["status"] == "blocked":
            return self.send_json(403, {"error": "Dieses Konto ist gesperrt.",
                                        "code": "blocked"})
        persistent = bool(body.get("remember"))
        cs, ca, ct = self.current_session()
        if cs and ca["id"] == a["id"]:
            # Schon angemeldet: keine zweite Sitzung, keine neue Probezeit
            self.rlog(f"login: {a['name']} (bestehende Sitzung)")
            return self.session_reply(body, {"ok": True, "name": a["name"]}, ct,
                                      cs["expires"], bool(cs["persistent"]))
        self.drop_current_session()
        label = device_label(self.headers.get("User-Agent"))
        token, expires = tx(lambda c: create_session(
            c, a["id"], label, "key", time.time() + PROBATION_DAYS * 86400, persistent))
        self.rlog(f"login: {a['name']}")
        self.session_reply(body, {"ok": True, "name": a["name"]}, token, expires, persistent)

    def handle_logout(self, body):
        t = self.token()
        if t:
            q("DELETE FROM sessions WHERE token_hash = ?", (sha256_hex(t),))
        self.send_json(200, {"ok": True}, {"Set-Cookie": CLEAR_COOKIE})

    # --- Geräte -------------------------------------------------------------
    def handle_revoke(self, body):
        s, a = self.auth()
        if not s:
            return
        sid = body.get("id")
        if not isinstance(sid, int):
            return self.send_json(400, {"error": "Ungültige Anfrage"})
        q("DELETE FROM sessions WHERE id = ? AND account_id = ?", (sid, a["id"]))
        headers = {"Set-Cookie": CLEAR_COOKIE} if sid == s["id"] else None
        self.send_json(200, {"ok": True}, headers)

    def handle_rotate(self, body):
        s, a = self.auth()
        if not s:
            return
        if not is_trusted(s):
            return self.send_json(403, {
                "error": "Der Schlüssel kann nur auf einem Gerät erneuert werden, das "
                         f"seit mindestens {PROBATION_DAYS} Tagen angemeldet ist.",
                "code": "probation"})
        key = new_key()
        key_hash = hash_key(normalize_key(key))

        def work(conn):
            conn.execute("UPDATE accounts SET key_hash = ? WHERE id = ?", (key_hash, a["id"]))
            conn.execute("DELETE FROM sessions WHERE account_id = ? AND id != ?",
                         (a["id"], s["id"]))
            conn.execute("DELETE FROM link_codes WHERE account_id = ?", (a["id"],))
        tx(work)
        self.rlog(f"key rotate: {a['name']}")
        self.send_json(200, {"ok": True, "key": key})

    def handle_link_create(self, body):
        s, a = self.auth()
        if not s:
            return
        code = new_code(2)
        q("INSERT INTO link_codes (code_hash, account_id, trusted_from, expires)"
          " VALUES (?,?,?,?)",
          (sha256_hex(normalize_code(code)), a["id"], s["trusted_from"],
           time.time() + LINK_CODE_MINUTES * 60))
        self.send_json(200, {"ok": True, "code": code,
                             "expires_in": LINK_CODE_MINUTES * 60})

    def handle_link_redeem(self, body):
        ok, wait = LINK_LIMIT.check(self.client_key())
        if not ok:
            return self.send_too_many(wait, "Versuche")
        raw = normalize_code(body.get("code"))
        fail = {"error": "Der Code ist ungültig oder abgelaufen."}
        if not raw:
            return self.send_json(400, fail)
        persistent = bool(body.get("remember"))
        label = device_label(self.headers.get("User-Agent"))
        cs, ca, ct = self.current_session()

        def work(conn):
            row = conn.execute("SELECT * FROM link_codes WHERE code_hash = ?",
                               (sha256_hex(raw),)).fetchone()
            if not row or row["expires"] < time.time():
                return None
            conn.execute("DELETE FROM link_codes WHERE code_hash = ?", (row["code_hash"],))
            a = conn.execute("SELECT * FROM accounts WHERE id = ?",
                             (row["account_id"],)).fetchone()
            if not a or a["status"] == "blocked":
                return None
            if cs and ca["id"] == a["id"]:
                conn.execute("UPDATE sessions SET trusted_from = MIN(trusted_from, ?)"
                             " WHERE id = ?", (row["trusted_from"], cs["id"]))
                return a["name"], ct, cs["expires"]
            if ct:
                conn.execute("DELETE FROM sessions WHERE token_hash = ?", (sha256_hex(ct),))
            token, expires = create_session(conn, a["id"], label, "link",
                                            row["trusted_from"], persistent)
            return a["name"], token, expires

        result = tx(work)
        if not result:
            return self.send_json(400, fail)
        name, token, expires = result
        self.rlog(f"link: {name}")
        self.session_reply(body, {"ok": True, "name": name}, token, expires, persistent)

    def handle_confirm_create(self, body):
        s, a = self.auth()
        if not s:
            return
        code = new_code(3)
        q("DELETE FROM confirm_codes WHERE session_id = ?", (s["id"],))
        q("INSERT INTO confirm_codes (code_hash, account_id, session_id, session_created,"
          " label, expires) VALUES (?,?,?,?,?,?)",
          (sha256_hex(normalize_code(code, 3)), a["id"], s["id"], s["created"], s["label"],
           time.time() + CONFIRM_CODE_HOURS * 3600))
        self.send_json(200, {"ok": True, "code": code})

    def handle_rename(self, body):
        """Gleich nach dem Anlegen einen anderen Namen würfeln. Nur ohne
        Touren, damit sich nichts Veröffentlichtes ändert."""
        s, a = self.auth()
        if not s:
            return
        if (s["via"] != "register" or time.time() - a["created"] > RENAME_WINDOW_S
                or q1("SELECT 1 FROM tours WHERE account_id = ?", (a["id"],))):
            return self.send_json(403, {"error": "Der Name lässt sich nur gleich nach dem "
                                                 "Anlegen ändern.", "code": "rename"})
        with _db_lock:
            n = _renames.get(a["id"], 0)
            if n >= RENAME_MAX:
                return self.send_json(429, {"error": "Genug neue Namen. Einer davon muss "
                                                     "es jetzt sein."})
            _renames[a["id"]] = n + 1

        def work(conn):
            name = generate_name(conn)
            conn.execute("UPDATE accounts SET name = ? WHERE id = ?", (name, a["id"]))
            return name
        name = tx(work)
        self.rlog(f"rename: {a['name']} → {name}")
        self.send_json(200, {"ok": True, "name": name,
                             "left": RENAME_MAX - _renames[a["id"]]})

    # --- Touren -------------------------------------------------------------
    def handle_tour_delete(self, body):
        s, a = self.auth()
        if not s:
            return
        tour_id = body.get("id")
        if not isinstance(tour_id, str) or not SAFE_ID_RE.match(tour_id):
            return self.send_json(400, {"error": "Ungültige Tour"})
        row = q1("SELECT * FROM tours WHERE id = ? AND account_id = ?", (tour_id, a["id"]))
        if not row:
            return self.send_json(404, {"error": "Tour nicht gefunden"})
        ok, data = tell_admin("user-delete", {"tour_id": tour_id, "account_id": a["id"],
                                              "account_name": a["name"]})
        if not ok:
            return self.send_json(502, {"error": data.get("error")
                                        or "Löschen derzeit nicht möglich."})
        q("DELETE FROM tours WHERE id = ?", (tour_id,))
        self.rlog(f"tour delete: {a['name']} → {tour_id}")
        self.send_json(200, {"ok": True})

    def handle_account_delete(self, body):
        s, a = self.auth()
        if not s:
            return
        if not is_trusted(s):
            return self.send_json(403, {
                "error": "Das Konto kann nur auf einem Gerät gelöscht werden, das "
                         f"seit mindestens {PROBATION_DAYS} Tagen angemeldet ist.",
                "code": "probation"})
        if body.get("confirm") != a["name"]:
            return self.send_json(400, {"error": "Zur Bestätigung den Kontonamen eingeben."})
        ok, data = delete_account(a)
        if not ok:
            return self.send_json(502, {"error": data.get("error")
                                        or "Löschen derzeit nicht möglich."})
        self.rlog(f"account delete (selbst): {a['name']}")
        self.send_json(200, {"ok": True}, {"Set-Cookie": CLEAR_COOKIE})

    # =========================================================================
    # INTERN
    # =========================================================================
    def internal_get(self, path, params):
        if path == "/internal/owners":
            rows = q("SELECT t.id, t.account_id, a.name, a.status FROM tours t"
                     " JOIN accounts a ON a.id = t.account_id")
            return self.send_json(200, {"owners": {
                r["id"]: {"account_id": r["account_id"], "name": r["name"],
                          "status": r["status"]} for r in rows}})
        if path == "/internal/accounts":
            rows = q("SELECT * FROM accounts ORDER BY created DESC")
            return self.send_json(200, {"accounts": [admin_account_row(a) for a in rows],
                                        "established_after": ESTABLISHED_AFTER})
        if path == "/internal/account":
            try:
                aid = int((params.get("id") or [""])[0])
            except ValueError:
                return self.send_json(400, {"error": "Ungültige ID"})
            a = q1("SELECT * FROM accounts WHERE id = ?", (aid,))
            if not a:
                return self.send_json(404, {"error": "Konto nicht gefunden"})
            data = admin_account_row(a)
            data["tour_list"] = tour_rows(aid)
            for t in data["tour_list"]:
                r = q1("SELECT first_published FROM tours WHERE id = ?", (t["id"],))
                t["first_published"] = r["first_published"] if r else None
            data["device_list"] = session_rows(aid)
            data["events"] = [dict(r) for r in q(
                "SELECT at, tour_id, event, mode, bytes, images, distance_m, title, reason FROM tour_events"
                " WHERE account_id = ? ORDER BY at DESC LIMIT 300", (aid,))]
            return self.send_json(200, data)
        if path == "/internal/stats":
            return self.send_json(200, tour_stats())
        self.send_text(404, "Nicht gefunden.")

    def internal_post(self, path, body):
        fn = {
            "/internal/upload-begin": self.int_upload_begin,
            "/internal/session-check": self.int_session_check,
            "/internal/tour-event": self.int_tour_event,
            "/internal/may-auto-publish": self.int_may_auto,
            "/internal/set-status": self.int_set_status,
            "/internal/set-note": self.int_set_note,
            "/internal/reset-key": self.int_reset_key,
            "/internal/revoke-sessions": self.int_revoke_sessions,
            "/internal/delete-account": self.int_delete_account,
            "/internal/assign-tour": self.int_assign_tour,
            "/internal/check-confirm": self.int_check_confirm,
        }.get(path)
        if not fn:
            return self.send_text(404, "Nicht gefunden.")
        fn(body)

    def int_session_check(self, body):
        """tours-upload fragt vor dem Lesen der Datei: gültige Sitzung?"""
        s, a = session_for_token(body.get("token"))
        if not s:
            return self.send_json(200, {"ok": False, "code": "login",
                                        "error": "Zum Hochladen anmelden."})
        if a["status"] == "blocked":
            return self.send_json(200, {"ok": False, "code": "blocked",
                                        "error": "Dieses Konto ist gesperrt."})
        return self.send_json(200, {"ok": True, "account_id": a["id"],
                                    "established": a["status"] == "established"})

    def int_upload_begin(self, body):
        """tours-upload fragt: Wer lädt hoch, welche Tour-ID, sofort
        veröffentlichen? Legt die Tour (pending) an."""
        s, a = session_for_token(body.get("token"))
        if not s:
            return self.send_json(200, {"ok": False, "code": "login",
                                        "error": "Zum Hochladen anmelden."})
        if a["status"] == "blocked":
            return self.send_json(200, {"ok": False, "code": "blocked",
                                        "error": "Dieses Konto ist gesperrt."})
        title = str(body.get("title") or "")[:200]
        want = body.get("tour_id")

        def work(conn):
            now = time.time()
            mode, tour_id = "new", None
            if isinstance(want, str) and SAFE_ID_RE.match(want):
                row = conn.execute("SELECT * FROM tours WHERE id = ?", (want,)).fetchone()
                if row and row["account_id"] == a["id"]:
                    mode, tour_id = "update", want
            if tour_id is None:
                tour_id = secrets.token_hex(16)
                conn.execute("INSERT INTO tours (id, account_id, title, created, updated)"
                             " VALUES (?,?,?,?,?)", (tour_id, a["id"], title, now, now))
            conn.execute("UPDATE tours SET pending = pending + 1, rejected = 0, updated = ?,"
                         " title = CASE WHEN ? != '' THEN ? ELSE title END WHERE id = ?",
                         (now, title, title, tour_id))
            log_event(conn, tour_id, a["id"], "upload", mode, body.get("size"), title=title)
            return mode, tour_id

        mode, tour_id = tx(work)
        self.send_json(200, {
            "ok": True, "tour_id": tour_id, "mode": mode,
            "auto": may_publish_directly(a, s),
            "account": {"id": a["id"], "name": a["name"], "status": a["status"]},
            "session_id": s["id"],
        })

    def int_may_auto(self, body):
        """Vor dem automatischen Veröffentlichen noch einmal prüfen."""
        a = q1("SELECT status FROM accounts WHERE id = ?", (body.get("account_id"),))
        s = q1("SELECT * FROM sessions WHERE id = ?", (body.get("session_id"),))
        ok = bool(a and a["status"] == "established" and s and is_trusted(s))
        self.send_json(200, {"ok": True, "auto": ok})

    def int_tour_event(self, body):
        tour_id, event = body.get("tour_id"), body.get("event")
        if not isinstance(tour_id, str) or not SAFE_ID_RE.match(tour_id):
            return self.send_json(400, {"error": "Ungültige Tour"})

        def work(conn):
            row = conn.execute("SELECT * FROM tours WHERE id = ?", (tour_id,)).fetchone()
            if not row:
                return False
            now = time.time()
            title = str(body.get("title") or "")[:200]
            if event in ("published", "rejected", "deleted", "job-removed"):
                log_event(conn, tour_id, row["account_id"],
                          "removed" if event == "job-removed" else event,
                          body.get("mode") or "", body.get("bytes"), body.get("images"),
                          body.get("distance_m") or 0.0, title or row["title"],
                          body.get("reason") if event == "rejected" else "")
            if event == "published":
                conn.execute(
                    "UPDATE tours SET published = 1, pending = MAX(pending - 1, 0),"
                    " rejected = 0, first_published = COALESCE(first_published, ?),"
                    " updated = ?, title = CASE WHEN ? != '' THEN ? ELSE title END"
                    " WHERE id = ?", (now, now, title, title, tour_id))
                maybe_establish(conn, row["account_id"])
            elif event == "rejected":
                conn.execute("UPDATE tours SET pending = MAX(pending - 1, 0), rejected = 1,"
                             " updated = ? WHERE id = ?", (now, tour_id))
            elif event == "job-removed":
                conn.execute("UPDATE tours SET pending = MAX(pending - 1, 0), updated = ?"
                             " WHERE id = ?", (now, tour_id))
            elif event == "deleted":
                conn.execute("DELETE FROM tours WHERE id = ?", (tour_id,))
            if event == "job-removed":
                # Nie veröffentlicht und nichts wartet mehr → Eintrag weg
                conn.execute("DELETE FROM tours WHERE id = ? AND published = 0"
                             " AND pending = 0 AND rejected = 0", (tour_id,))
            return True

        self.send_json(200, {"ok": True, "known": tx(work)})

    def _account(self, body):
        try:
            aid = int(body.get("account_id"))
        except (TypeError, ValueError):
            self.send_json(400, {"error": "Ungültige ID"})
            return None
        a = q1("SELECT * FROM accounts WHERE id = ?", (aid,))
        if not a:
            self.send_json(404, {"error": "Konto nicht gefunden"})
        return a

    def int_set_status(self, body):
        a = self._account(body)
        if not a:
            return
        status = body.get("status")
        if status not in ("new", "established", "blocked"):
            return self.send_json(400, {"error": "Ungültiger Status"})
        # Vom Admin zurückgestuft → nicht automatisch wieder etabliert
        no_auto = 1 if (status == "new" and a["status"] == "established") else a["no_auto"]
        if status == "established":
            no_auto = 0

        def work(conn):
            conn.execute("UPDATE accounts SET status = ?, no_auto = ? WHERE id = ?",
                         (status, no_auto, a["id"]))
            if status == "blocked":
                conn.execute("DELETE FROM sessions WHERE account_id = ?", (a["id"],))
                conn.execute("DELETE FROM link_codes WHERE account_id = ?", (a["id"],))
        tx(work)
        tours = [r["id"] for r in q("SELECT id FROM tours WHERE account_id = ?", (a["id"],))]
        log(f"Status {a['name']}: {a['status']} → {status}")
        self.send_json(200, {"ok": True, "tour_ids": tours, "previous": a["status"]})

    def int_set_note(self, body):
        a = self._account(body)
        if not a:
            return
        q("UPDATE accounts SET note = ? WHERE id = ?", (str(body.get("note") or "")[:500],
                                                        a["id"]))
        self.send_json(200, {"ok": True})

    def int_reset_key(self, body):
        a = self._account(body)
        if not a:
            return
        key = new_key()
        key_hash = hash_key(normalize_key(key))

        def work(conn):
            conn.execute("UPDATE accounts SET key_hash = ? WHERE id = ?", (key_hash, a["id"]))
            conn.execute("DELETE FROM sessions WHERE account_id = ?", (a["id"],))
            conn.execute("DELETE FROM link_codes WHERE account_id = ?", (a["id"],))
        tx(work)
        log(f"Schlüssel ersetzt (Admin): {a['name']}")
        self.send_json(200, {"ok": True, "key": key, "name": a["name"]})

    def int_revoke_sessions(self, body):
        a = self._account(body)
        if not a:
            return
        q("DELETE FROM sessions WHERE account_id = ?", (a["id"],))
        self.send_json(200, {"ok": True})

    def int_delete_account(self, body):
        a = self._account(body)
        if not a:
            return
        ok, data = delete_account(a)
        if not ok:
            return self.send_json(502, {"error": data.get("error") or "Fehler"})
        log(f"Konto gelöscht (Admin): {a['name']}")
        self.send_json(200, {"ok": True})

    def int_assign_tour(self, body):
        tour_id = body.get("tour_id")
        if not isinstance(tour_id, str) or not SAFE_ID_RE.match(tour_id):
            return self.send_json(400, {"error": "Ungültige Tour"})
        name = normalize_name(body.get("name") or "")
        if body.get("name") in ("", None):
            q("DELETE FROM tours WHERE id = ?", (tour_id,))
            return self.send_json(200, {"ok": True, "name": None})
        a = q1("SELECT * FROM accounts WHERE name = ?", (name,)) if name else None
        if not a:
            return self.send_json(404, {"error": "Kein Konto mit diesem Namen"})
        now = time.time()
        title = str(body.get("title") or "")[:200]

        def work(conn):
            conn.execute(
                "INSERT INTO tours (id, account_id, title, published, first_published,"
                " created, updated) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET"
                " account_id = excluded.account_id, updated = excluded.updated",
                (tour_id, a["id"], title, 1 if body.get("published") else 0,
                 now if body.get("published") else None, now, now))
        tx(work)
        log(f"Tour {tour_id} → {a['name']}")
        self.send_json(200, {"ok": True, "name": a["name"], "account_id": a["id"]})

    def int_check_confirm(self, body):
        raw = normalize_code(body.get("code"), 3)
        row = q1("SELECT c.*, a.name FROM confirm_codes c JOIN accounts a"
                 " ON a.id = c.account_id WHERE code_hash = ?",
                 (sha256_hex(raw),)) if raw else None
        if not row or row["expires"] < time.time():
            return self.send_json(200, {"ok": True, "valid": False})
        alive = q1("SELECT 1 FROM sessions WHERE id = ?", (row["session_id"],)) is not None
        self.send_json(200, {"ok": True, "valid": True, "name": row["name"],
                             "account_id": row["account_id"], "label": row["label"],
                             "session_created": row["session_created"],
                             "session_alive": alive})


def delete_account(a):
    """Konto samt Touren löschen. Touren wandern über tours-admin in den
    Papierkorb."""
    tours = [r["id"] for r in q("SELECT id FROM tours WHERE account_id = ?", (a["id"],))]
    ok, data = tell_admin("account-deleted", {"account_id": a["id"], "account_name": a["name"],
                                              "tour_ids": tours})
    if not ok:
        return False, data
    q("DELETE FROM accounts WHERE id = ?", (a["id"],))
    return True, data


# =============================================================================
# START
# =============================================================================
def load_secret():
    global _pow_secret
    try:
        _pow_secret = SECRET_FILE.read_bytes()
    except OSError:
        _pow_secret = b""
    if len(_pow_secret) < 32:
        _pow_secret = secrets.token_bytes(32)
        SECRET_FILE.write_bytes(_pow_secret)
        SECRET_FILE.chmod(0o600)


def main():
    if not Paths.accounts.is_dir():
        log(f"!! Ordner fehlt: {Paths.accounts} (deploy/setup.sh ausführen)")
        raise SystemExit(1)
    load_secret()
    db()
    run_forever(maintenance, 3600, log, "maintenance")
    n = q1("SELECT COUNT(*) AS n FROM accounts")["n"]
    serve(Handler, PORT_ACCOUNT, log=log, banner_lines=[
        f"Datenbank: {DB_FILE} ({n} Konten)",
        f"Namen möglich: {len(ADJECTIVES) * len(NOUNS) * 100:,}",
    ])


if __name__ == "__main__":
    main()
