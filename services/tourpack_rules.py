"""
Andromeda-Explorer — Prüfregeln für TourPacks
=============================================

Der Sanitizer übernimmt aus manifest.json, route.json und geometry.geojson
nur bekannte Felder mit festen Typen. Alles andere fällt weg. Kennzahlen,
die sich aus der Geometrie ergeben (Strecke, Auf- und Abstieg, Mitte),
rechnet der Server selbst.

Drei Reaktionen:
    Reject(...)      Upload kommt nicht durch (Meldung an Hochladende)
    notes.append(..) eindeutig reparierbar, Hinweis am Auftrag
    still            unbekannte oder abgeleitete Felder fallen weg

Nur Standardbibliothek.
"""

import math
import re

# =============================================================================
# GRENZEN
# =============================================================================
MAX_POINTS = 50_000          # alle Linienpunkte zusammen
MAX_PARTS = 20               # Teilstücke einer MultiLineString
MAX_SPAN_DEG = 10.0          # Hüllrechteck
MIN_LENGTH_M = 50
MAX_LENGTH_M = 3_000_000
MAX_JUMP_M = 50_000          # Abstand zweier aufeinanderfolgender Punkte
ELE_MIN, ELE_MAX = -450.0, 8900.0
MAX_WAYPOINTS = 200
MAX_IMAGES = 60
MAX_WP_IMAGES = 10
MAX_TAGS, MAX_TAG_LEN = 20, 30
MAX_TITLE = 120
MAX_LOC = 80
MAX_NAME = 80
MAX_NOTE = 2000
MAX_CAPTION = 300
MAX_DIFF_TEXT = 500
MAX_DESCRIPTION_CHARS = 50_000
MAX_TURNS = 5000
MAX_WAYTAGS = 500
WAYPOINT_NOTE_DIST_M = 2000

ACTIVITY_ALIASES = {
    "hiking": "hiking", "hike": "hiking", "wandern": "hiking", "walking": "hiking",
    "walk": "hiking", "bergwandern": "hiking", "trekking": "hiking",
    "cycling": "cycling", "bike": "cycling", "bicycle": "cycling", "cycle": "cycling",
    "rad": "cycling", "radfahren": "cycling", "mtb": "cycling", "mountainbike": "cycling",
    "roadbike": "cycling", "rennrad": "cycling", "gravel": "cycling",
    "running": "running", "run": "running", "laufen": "running", "trailrunning": "running",
}
LOC_FIELDS = ("place", "municipality", "county", "region", "country", "country_code")
TURN_RE = re.compile(r"^(C|TL|TSLL|TSHL|TR|TSLR|TSHR|KL|KR|TU|TRU|RNDB\d{1,2}|RNLB\d{1,2})$")
IMAGE_PATH_RE = re.compile(r"^media/images/[A-Za-z0-9._-]+\.(?:jpe?g|png|webp|gif)$", re.IGNORECASE)
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

# Steuerzeichen, Zeichen ohne Breite und Richtungszeichen (Fund 18)
_INVISIBLE_RE = re.compile("[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f"
                           "\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]")


class Reject(Exception):
    """Upload ist ungültig."""


# =============================================================================
# TEXT UND ZAHLEN
# =============================================================================
def clean_text(v, max_len, multiline=False):
    """Text ohne unsichtbare Zeichen, auf max_len gekürzt. Kein Text → ""."""
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        v = str(v)
    if not isinstance(v, str):
        return ""
    if multiline:
        v = v.replace("\r\n", "\n").replace("\t", " ")
        v = "\n".join(_INVISIBLE_RE.sub("", line) for line in v.split("\n"))
    else:
        v = _INVISIBLE_RE.sub("", v.replace("\n", " ").replace("\t", " "))
    v = v.strip()
    return v[:max_len].rstrip() if len(v) > max_len else v


def clean_name(v, max_len=200):
    """Dateinamen und Titel: wie clean_text, nie mehrzeilig."""
    return clean_text(v, max_len)


def to_num(v):
    """Zahl oder None. Text mit Zahl („15.5“, „15,5“) wird umgewandelt."""
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v) if math.isfinite(v) else None
    if isinstance(v, str):
        s = v.strip().replace(",", ".")
        if re.fullmatch(r"[-+]?\d{1,12}(\.\d{1,12})?", s):
            f = float(s)
            return f if math.isfinite(f) else None
    return None


def to_int(v, lo, hi, default=0):
    f = to_num(v)
    if f is None:
        return default
    return int(max(lo, min(hi, round(f))))


def haversine_m(lat1, lon1, lat2, lon2):
    r = 6371008.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def ascent_descent(eles):
    """Wie AndromedaUtils.ascentDescent: gleitendes Mittel über 3 Punkte,
    Schwelle 1 m."""
    n = len(eles)
    sm = []
    for i, e in enumerate(eles):
        if e is None:
            sm.append(None)
            continue
        vals = [eles[j] for j in range(max(0, i - 1), min(n, i + 2)) if eles[j] is not None]
        sm.append(sum(vals) / len(vals))
    asc = desc = 0.0
    ref = None
    for e in sm:
        if e is None:
            continue
        if ref is None:
            ref = e
            continue
        d = e - ref
        if d >= 1.0:
            asc += d
            ref = e
        elif d <= -1.0:
            desc -= d
            ref = e
    return asc, desc


# =============================================================================
# GEOMETRIE
# =============================================================================
def _point(c, notes):
    """[lon, lat(, ele)] oder None."""
    if not isinstance(c, (list, tuple)) or len(c) < 2:
        return None
    lon, lat = to_num(c[0]), to_num(c[1])
    if (isinstance(c[0], str) or isinstance(c[1], str)) and lon is not None and lat is not None:
        notes.add("Koordinaten als Text umgewandelt")
    if lon is None or lat is None or not (-180 <= lon <= 180 and -90 <= lat <= 90):
        return None
    out = [round(lon, 6), round(lat, 6)]
    if len(c) > 2:
        e = to_num(c[2])
        if e is not None and ELE_MIN <= e <= ELE_MAX:
            out.append(round(e, 1))
    return out


def _line(coords, notes, counter):
    if not isinstance(coords, list):
        return None
    pts, bad = [], 0
    for c in coords:
        counter[0] += 1
        if counter[0] > MAX_POINTS * 2:
            raise Reject(f"Route zu detailreich (mehr als {MAX_POINTS} Punkte), bitte vereinfachen")
        p = _point(c, notes)
        if p is None:
            bad += 1
        else:
            pts.append(p)
    if bad:
        if bad > max(1, len(coords) // 100):
            raise Reject(f"{bad} von {len(coords)} Koordinaten ungültig oder außerhalb des Wertebereichs")
        notes.add(f"{bad} ungültige Koordinate(n) entfernt")
    return pts if len(pts) >= 2 else None


def normalize_geometry(geo, notes):
    """geometry.geojson → (FeatureCollection, Hauptlinie [[lon,lat,ele?]…], Wegpunkte)."""
    if not isinstance(geo, dict):
        raise Reject("geometry.geojson ist kein Objekt")
    feats = geo.get("features") if geo.get("type") == "FeatureCollection" else None
    if not isinstance(feats, list):
        raise Reject("geometry.geojson ist keine FeatureCollection")
    counter = [0]
    lines, points = [], []
    for f in feats:
        if not isinstance(f, dict):
            continue
        g = f.get("geometry")
        props = f.get("properties") if isinstance(f.get("properties"), dict) else {}
        if not isinstance(g, dict):
            continue
        t = g.get("type")
        if t == "LineString":
            ln = _line(g.get("coordinates"), notes, counter)
            if ln:
                lines.append({"role": props.get("role"), "parts": [ln]})
        elif t == "MultiLineString":
            parts_raw = g.get("coordinates")
            if not isinstance(parts_raw, list):
                continue
            if len(parts_raw) > MAX_PARTS:
                raise Reject(f"Mehr als {MAX_PARTS} Teilstücke")
            parts = [p for p in (_line(x, notes, counter) for x in parts_raw) if p]
            if parts:
                lines.append({"role": props.get("role"), "parts": parts})
        elif t == "Point" and len(points) < MAX_WAYPOINTS:
            p = _point(g.get("coordinates"), notes)
            if p:
                points.append({
                    "type": "Feature",
                    "properties": {
                        "role": "waypoint",
                        **({"waypoint_id": props["waypoint_id"]} if isinstance(props.get("waypoint_id"), str)
                           and ID_RE.match(props["waypoint_id"]) else {}),
                        "name": clean_text(props.get("name"), MAX_NAME),
                    },
                    "geometry": {"type": "Point", "coordinates": p},
                })
    if not lines:
        raise Reject("Keine Linie in geometry.geojson")
    mains = [ln for ln in lines if ln["role"] == "main"]
    if len(mains) != 1:
        def length(ln):
            return sum(haversine_m(a[1], a[0], b[1], b[0]) for part in ln["parts"] for a, b in zip(part, part[1:]))
        mains = [max(lines, key=length)]
        if len(lines) > 1:
            notes.add("Hauptlinie festgelegt (längste Linie)")
    main = mains[0]
    if len(main["parts"]) > MAX_PARTS:
        raise Reject(f"Mehr als {MAX_PARTS} Teilstücke")
    npts = sum(len(p) for p in main["parts"])
    if npts > MAX_POINTS:
        raise Reject(f"Route zu detailreich ({npts} Punkte, höchstens {MAX_POINTS}), bitte vereinfachen")

    # Länge, Sprünge, Ausdehnung
    length = 0.0
    w = s = 999.0
    e = n = -999.0
    for part in main["parts"]:
        for a, b in zip(part, part[1:]):
            d = haversine_m(a[1], a[0], b[1], b[0])
            if d > MAX_JUMP_M:
                raise Reject(f"Sprung von {d / 1000:.0f} km zwischen zwei Punkten. Koordinaten vertauscht?")
            length += d
        for p in part:
            w, e, s, n = min(w, p[0]), max(e, p[0]), min(s, p[1]), max(n, p[1])
    if length < MIN_LENGTH_M:
        raise Reject("Route kürzer als 50 m")
    if length > MAX_LENGTH_M:
        raise Reject("Route länger als 3000 km")
    if e - w > MAX_SPAN_DEG or n - s > MAX_SPAN_DEG:
        raise Reject("Route erstreckt sich über mehr als 10 Grad. Koordinaten vertauscht?")

    geom = ({"type": "LineString", "coordinates": main["parts"][0]} if len(main["parts"]) == 1
            else {"type": "MultiLineString", "coordinates": main["parts"]})
    fc = {"type": "FeatureCollection",
          "features": [{"type": "Feature", "properties": {"role": "main"}, "geometry": geom}] + points}
    flat = [p for part in main["parts"] for p in part]
    return fc, main["parts"], flat


def geometry_stats(parts):
    dist = 0.0
    asc = desc = 0.0
    for part in parts:
        dist += sum(haversine_m(a[1], a[0], b[1], b[0]) for a, b in zip(part, part[1:]))
        eles = [p[2] if len(p) > 2 else None for p in part]
        # nur Nullen gelten als „keine Höhe“
        if any(v not in (None, 0) for v in eles):
            a, d = ascent_descent(eles)
            asc += a
            desc += d
    return {"distance_m": round(dist, 1), "ascent_m": round(asc, 1), "descent_m": round(desc, 1)}


def _near_route(lat, lon, flat):
    step = max(1, len(flat) // 2000)
    return min(haversine_m(lat, lon, p[1], p[0]) for p in flat[::step])


# =============================================================================
# ROUTE UND MANIFEST
# =============================================================================
def _clean_location(loc):
    def one(o):
        if not isinstance(o, dict):
            return {}
        out = {}
        for k in LOC_FIELDS:
            v = clean_text(o.get(k), MAX_LOC)
            if v:
                out[k] = v
        return out
    if not isinstance(loc, dict):
        return None
    if any(k in loc for k in ("start", "center", "end")):
        out = {k: one(loc.get(k)) for k in ("start", "center", "end")}
        out = {k: v for k, v in out.items() if v}
    else:
        o = one(loc)
        out = {"start": o, "center": o, "end": o} if o else {}
    return out or None


def _clean_tag_segments(segs, main_points):
    if not isinstance(segs, list):
        return None
    out, total = [], 0
    for sg in segs:
        if not isinstance(sg, dict) or not isinstance(sg.get("coords"), list):
            return None
        pts = []
        for c in sg["coords"]:
            p = _point(c, set())
            if p is None:
                return None
            pts.append(p)
        total += len(pts)
        if total > main_points + len(segs):
            return None
        props = sg.get("properties") if isinstance(sg.get("properties"), dict) else {}
        wt = props.get("wayTags")
        if not isinstance(wt, str) or len(wt) > MAX_WAYTAGS:
            return None
        o = {"coords": pts, "properties": {"wayTags": _INVISIBLE_RE.sub("", wt)}}
        lm = to_num(sg.get("length_m"))
        if lm is not None and lm >= 0:
            o["length_m"] = round(lm, 1)
        out.append(o)
    return out or None


def _clean_turns(ti, main_points):
    items = ti.get("items") if isinstance(ti, dict) else ti if isinstance(ti, list) else None
    if not isinstance(items, list) or len(items) > MAX_TURNS:
        return None
    out = []
    for it in items:
        if not isinstance(it, dict):
            return None
        turn = str(it.get("turn") or "").strip().upper()
        idx = to_num(it.get("index"))
        if not TURN_RE.match(turn) or idx is None or not (0 <= idx < main_points):
            return None
        o = {"index": int(idx), "turn": turn}
        lat, lon = to_num(it.get("lat")), to_num(it.get("lon"))
        if lat is not None and lon is not None and -90 <= lat <= 90 and -180 <= lon <= 180:
            o["lat"], o["lon"] = round(lat, 6), round(lon, 6)
        a = to_num(it.get("angle"))
        if a is not None and -360 <= a <= 360:
            o["angle"] = int(round(a))
        out.append(o)
    if not out:
        return None
    src = clean_text(ti.get("source"), 30) if isinstance(ti, dict) else ""
    return {"format": "osmand", "source": src or "brouter", "items": out}


def normalize_route(route, tp_id, parts, flat, images, notes):
    """route.json → neues Objekt nur mit bekannten Feldern.
    images: Pfade der Bilder, die im Paket wirklich vorhanden sind."""
    if not isinstance(route, dict):
        raise Reject("route.json ist kein Objekt")
    t = route.get("type")
    act = ACTIVITY_ALIASES.get(t.strip().lower()) if isinstance(t, str) else None
    if not act:
        raise Reject("Unbekannte Aktivität in route.json (erlaubt: hiking, cycling, running)")
    if act != t:
        notes.add(f"Aktivität „{clean_text(t, 30)}“ als {act} übernommen")

    title_raw = route.get("title")
    title = clean_text(title_raw, MAX_TITLE)
    if isinstance(title_raw, str) and len(title_raw.strip()) > MAX_TITLE:
        notes.add(f"Titel auf {MAX_TITLE} Zeichen gekürzt")

    st_in = route.get("stats") if isinstance(route.get("stats"), dict) else {}
    h = to_int(st_in.get("duration_h"), 0, 10_000)
    m = to_int(st_in.get("duration_min"), 0, 100_000)
    h, m = h + m // 60, m % 60
    h = min(h, 200)
    stats = {**geometry_stats(parts), "duration_h": h, "duration_min": m}

    diff_in = route.get("difficulty") if isinstance(route.get("difficulty"), dict) else {}
    rat_in = diff_in.get("ratings") if isinstance(diff_in.get("ratings"), dict) else {}
    ratings = {}
    for k in ("overall", "technique", "condition"):
        v = to_num(rat_in.get(k))
        if v is not None and not isinstance(rat_in.get(k), str):
            v = int(max(0, min(5, round(v))))
            if v:
                ratings[k] = v
    difficulty = {"text": clean_text(diff_in.get("text"), MAX_DIFF_TEXT, multiline=True), "ratings": ratings}

    w, e = min(p[0] for p in flat), max(p[0] for p in flat)
    s, n = min(p[1] for p in flat), max(p[1] for p in flat)
    center = [round((w + e) / 2, 6), round((s + n) / 2, 6)]

    # Bilder der Tour
    imgs, seen = [], set()
    for it in route.get("images") if isinstance(route.get("images"), list) else []:
        p = it.get("path") if isinstance(it, dict) else it
        if not isinstance(p, str) or p not in images or p in seen:
            continue
        seen.add(p)
        cap = clean_text(it.get("caption"), MAX_CAPTION, multiline=True) if isinstance(it, dict) else ""
        imgs.append({"path": p, "caption": cap})
        if len(imgs) >= MAX_IMAGES:
            break

    # Wegpunkte
    wps, far = [], 0
    for wp in route.get("waypoints") if isinstance(route.get("waypoints"), list) else []:
        if len(wps) >= MAX_WAYPOINTS:
            break
        if not isinstance(wp, dict):
            continue
        lat, lon = to_num(wp.get("lat")), to_num(wp.get("lon"))
        if lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        ele = to_num(wp.get("ele"))
        o = {
            "id": wp["id"] if isinstance(wp.get("id"), str) and ID_RE.match(wp["id"]) else f"wp{len(wps) + 1}",
            "name": clean_text(wp.get("name"), MAX_NAME) or "Wegpunkt",
            "lat": round(lat, 7), "lon": round(lon, 7),
            "ele": round(ele, 1) if ele is not None and ELE_MIN <= ele <= ELE_MAX else None,
            "note": clean_text(wp.get("note"), MAX_NOTE, multiline=True),
            "images": [p for p in (wp.get("images") if isinstance(wp.get("images"), list) else [])
                       if isinstance(p, str) and p in images][:MAX_WP_IMAGES],
        }
        if _near_route(lat, lon, flat) > WAYPOINT_NOTE_DIST_M:
            far += 1
        wps.append(o)
    if far:
        # Liegen die Wegpunkte bei vertauschten Linienkoordinaten an der
        # Route, sind lat und lon der Linie vertauscht: nicht still tauschen
        if far * 2 > len(wps) and -90 <= min(p[0] for p in flat) and max(p[0] for p in flat) <= 90:
            swapped = [[p[1], p[0]] for p in flat]
            if sum(1 for o in wps if _near_route(o["lat"], o["lon"], swapped) <= WAYPOINT_NOTE_DIST_M) * 2 > len(wps):
                raise Reject("Länge und Breite der Route scheinen vertauscht (Koordinaten vertauscht?)")
        notes.add(f"{far} Wegpunkt(e) mehr als 2 km neben der Route")

    tags = []
    for tg in route.get("tags") if isinstance(route.get("tags"), list) else []:
        v = clean_text(tg, MAX_TAG_LEN)
        if v and v not in tags:
            tags.append(v)
        if len(tags) >= MAX_TAGS:
            break

    thumb = route.get("thumbnail_file")
    if not (isinstance(thumb, str) and thumb in images):
        thumb = imgs[0]["path"] if imgs else None

    out = {
        "id": tp_id, "type": act, "title": title,
        "geometry_file": "geometry.geojson",
        "description": {"format": "markdown", "file": "description.md"},
        "stats": stats, "difficulty": difficulty, "center_coord": center,
        "thumbnail_file": thumb,
        "roadbike": route.get("roadbike") is True and act == "cycling",
        "waypoints": wps, "images": imgs, "tags": tags,
    }
    # Empfohlene Monate (1 bis 12), nur eine Empfehlung; fehlt die Angabe,
    # heißt das „keine Angabe“, nicht „ganzjährig“
    months = route.get("months")
    if isinstance(months, list):
        ms = sorted({int(x) for x in months if isinstance(x, (int, float)) and not isinstance(x, bool)
                     and float(x).is_integer() and 1 <= x <= 12})
        if ms:
            out["months"] = ms
        elif months:
            notes.add("Monatsangabe verworfen")
    loc = _clean_location(route.get("location"))
    if loc:
        out["location"] = loc
    if route.get("tag_segments") is not None:
        ts = _clean_tag_segments(route.get("tag_segments"), len(flat))
        if ts:
            out["tag_segments"] = ts
        else:
            notes.add("Wegmerkmale (tag_segments) verworfen")
    if route.get("turn_instructions") is not None:
        ti = _clean_turns(route.get("turn_instructions"), len(flat))
        if ti:
            out["turn_instructions"] = ti
        else:
            notes.add("Abbiegehinweise verworfen")
    return out


def normalize_manifest(manifest, tp_id, title):
    if not isinstance(manifest, dict):
        raise Reject("manifest.json ist kein Objekt")
    gen = manifest.get("generator") if isinstance(manifest.get("generator"), dict) else {}
    out = {
        "format": "andromedaexplorer",
        "version": clean_text(manifest.get("version"), 20) or "0.1.0",
        "kind": "route",
        "id": tp_id,
        "title": title,
    }
    for k in ("created", "modified"):
        v = clean_text(manifest.get(k), 40)
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}[T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?", v):
            out[k] = v
    g = {k: clean_text(gen.get(k), 60) for k in ("name", "version")}
    g = {k: v for k, v in g.items() if v}
    if g:
        out["generator"] = g
    return out


def normalize_tourpack(manifest, route, geometry, description, images, tp_id, fallback_title=""):
    """Alles zusammen. Liefert (manifest, route, geometry, description, notes)."""
    notes = set()
    if description is not None and len(description) > MAX_DESCRIPTION_CHARS:
        raise Reject(f"Beschreibung länger als {MAX_DESCRIPTION_CHARS} Zeichen")
    fc, parts, flat = normalize_geometry(geometry, notes)
    r = normalize_route(route, tp_id, parts, flat, images, notes)
    if not r["title"]:
        r["title"] = clean_text(manifest.get("title") if isinstance(manifest, dict) else "", MAX_TITLE) \
            or clean_name(fallback_title, MAX_TITLE) or "Unbenannte Tour"
    m = normalize_manifest(manifest, tp_id, r["title"])
    if description is not None:
        description = "\n".join(_INVISIBLE_RE.sub("", ln) for ln in description.split("\n"))
    return m, r, fc, description, sorted(notes)
