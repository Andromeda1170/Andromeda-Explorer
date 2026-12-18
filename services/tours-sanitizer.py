#!/usr/bin/env python3
"""
tours-sanitizer — bereitet hochgeladene TourPacks auf
=====================================================

(vorher tourpack-worker.py)

Läuft ohne Netzwerk (systemd PrivateNetwork) als eigener Benutzer.
Wartet auf Aufträge mit Status „requested“ (setzt tours-admin) und
erzeugt aus tours/inbox/<job>.tourpack einen sauberen Ordner
tours/staging/<job>/:

- Jede Datei wird neu geschrieben, nichts wird 1:1 übernommen:
  · manifest.json, route.json, geometry.geojson: geparst, nach den
    Prüfregeln in tourpack_rules.py normalisiert (nur bekannte Felder
    mit festen Typen, Kennzahlen aus der Geometrie neu berechnet) und
    neu serialisiert; die Tour bekommt die ID aus dem Auftrag, die
    tours-account vergeben hat — nie die aus der Datei (ein Upload kann
    so nie eine fremde Tour ersetzen).
  · description.md: muss UTF-8 sein, wird neu geschrieben.
  · Bilder: von Pillow dekodiert, gedreht laut EXIF, auf max. 1920 px
    verkleinert und im Format der Dateiendung neu kodiert — ohne EXIF,
    GPS und Kommentare. GIFs werden Bild für Bild neu geschrieben
    (Animationen bleiben erhalten).
- Geschrieben wird nach staging/.tmp-<job>/ und erst am Ende
  umbenannt; halbe Ergebnisse sind nie sichtbar.

Schreibt nur: Paths.staging, Paths.jobs, löscht in Paths.inbox.
"""

import hashlib
import io
import json
import os
import shutil
import signal
import time
import traceback
import uuid
import zipfile
from pathlib import Path

from PIL import Image, ImageFile, ImageOps, ImageSequence, UnidentifiedImageError

from andromeda_lib import (
    IMAGE_PATH_RE, MAX_TOURPACK_BYTES, SAFE_ID_RE, Paths, atomic_write_json,
    inspect_tourpack, make_logger, read_json_file,
)
import tourpack_rules

Image.MAX_IMAGE_PIXELS = 50_000_000          # Schutz vor Dekompressionsbomben
ImageFile.LOAD_TRUNCATED_IMAGES = False
log = make_logger("tours-sanitizer")

POLL_INTERVAL_S = 2
MAX_EDGE = 1920
JPEG_QUALITY = 82
WEBP_QUALITY = 82
MAX_GIF_FRAMES = 300
MAX_GIF_PIXELS = 60_000_000      # Bilder × Breite × Höhe, vor dem Dekodieren geprüft
MAX_IMAGES = 60                  # je Tour
MAX_IMAGE_BYTES = 30 * 1024 * 1024   # gespeicherte Bilder, die wiederverwendet werden dürfen
MAX_RECODED_BYTES = 50 * 1024 * 1024
MAX_ATTEMPTS = 2                 # Abbrüche (z. B. Speicher) bis der Auftrag als Fehler gilt

# Endung → (Pillow-Format beim Speichern, erlaubte erkannte Formate)
FORMAT_BY_EXT = {
    ".jpg": "JPEG", ".jpeg": "JPEG", ".png": "PNG", ".webp": "WEBP", ".gif": "GIF",
}
ACCEPTED_INPUT = {"JPEG", "PNG", "WEBP", "GIF"}


Reject = tourpack_rules.Reject      # Upload ist ungültig, Auftrag endet mit Fehler


# =============================================================================
# BILDER
# =============================================================================
def _fit(img):
    w, h = img.size
    if w > MAX_EDGE or h > MAX_EDGE:
        r = min(MAX_EDGE / w, MAX_EDGE / h)
        img = img.resize((max(1, int(w * r)), max(1, int(h * r))), Image.Resampling.LANCZOS)
    return img


def _gif_pixels(img):
    """Bilder × Breite × Höhe, ohne Bilddaten zu dekodieren."""
    n = getattr(img, "n_frames", 1)
    if n > MAX_GIF_FRAMES:
        raise Reject(f"GIF mit mehr als {MAX_GIF_FRAMES} Bildern")
    w, h = img.size
    return n * w * h


def _recode_gif(img):
    if _gif_pixels(img) > MAX_GIF_PIXELS:
        raise Reject("GIF zu groß (Bilder × Pixel)")
    frames, durations = [], []
    for i, frame in enumerate(ImageSequence.Iterator(img)):
        if i >= MAX_GIF_FRAMES:
            raise Reject(f"GIF mit mehr als {MAX_GIF_FRAMES} Bildern")
        durations.append(int(frame.info.get("duration", 100)) or 100)
        clean = _fit(frame.convert("RGBA"))
        clean.info = {}
        frames.append(clean)
    out = io.BytesIO()
    first = frames[0]
    first.save(out, format="GIF", save_all=len(frames) > 1, append_images=frames[1:],
               duration=durations if len(frames) > 1 else durations[0],
               loop=int(img.info.get("loop", 0)), disposal=2, optimize=True)
    return out.getvalue()


def recode_image(data, ext):
    """Dekodiert das Bild und kodiert es im Format der Endung neu.
    Metadaten (EXIF, GPS, XMP, Kommentare) fallen dabei weg."""
    target = FORMAT_BY_EXT.get(ext)
    if not target:
        raise Reject(f"Unerlaubte Endung {ext}")
    try:
        with Image.open(io.BytesIO(data)) as img:
            if (img.format or "").upper() not in ACCEPTED_INPUT:
                raise Reject(f"Unerwartetes Bildformat: {img.format or '?'}")
            if target == "GIF":
                if img.format != "GIF":
                    raise Reject("Endung .gif, Inhalt ist kein GIF")
                return _recode_gif(img)
            img.load()
            icc = img.info.get("icc_profile")   # Farbprofil behalten, sonst nichts
            img = _fit(ImageOps.exif_transpose(img))
            img.info = {}                        # Pillow schreibt sonst z. B. Kommentare mit
            out = io.BytesIO()
            extra = {"icc_profile": icc} if icc else {}
            if target == "JPEG":
                if img.mode not in ("RGB", "L"):
                    img = img.convert("RGB")
                img.save(out, format="JPEG", quality=JPEG_QUALITY, optimize=True,
                         progressive=True, **extra)
            elif target == "PNG":
                if img.mode not in ("RGB", "RGBA", "L", "LA", "P"):
                    img = img.convert("RGBA")
                img.save(out, format="PNG", optimize=True, **extra)
            else:
                if img.mode not in ("RGB", "RGBA"):
                    img = img.convert("RGBA")
                img.save(out, format="WEBP", quality=WEBP_QUALITY, method=4, **extra)
            return out.getvalue()
    except Reject:
        raise
    except UnidentifiedImageError:
        raise Reject("kein gültiges Bild") from None
    except Image.DecompressionBombError:
        raise Reject("Bild hat zu viele Pixel") from None
    except (OSError, ValueError, SyntaxError) as e:
        raise Reject(f"Bild nicht ladbar: {e}") from None


# =============================================================================
# TEXTDATEIEN
# =============================================================================
def _reject_constant(name):
    raise ValueError(f"ungültige Zahl {name}")


def parse_json(name, data):
    try:
        obj = json.loads(data.decode("utf-8"), parse_constant=_reject_constant)
    except (UnicodeDecodeError, ValueError) as e:
        raise Reject(f"{name} unlesbar: {e}") from None
    if not isinstance(obj, dict):
        raise Reject(f"{name} ist kein Objekt")
    return obj


def dump_json(obj, compact=False):
    if compact:
        return json.dumps(obj, ensure_ascii=False, separators=(",", ":"),
                          allow_nan=False).encode("utf-8")
    return json.dumps(obj, ensure_ascii=False, indent=2, allow_nan=False).encode("utf-8")


def clean_markdown(data):
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise Reject("description.md ist kein UTF-8") from None
    text = text.lstrip("﻿").replace("\x00", "").replace("\r\n", "\n")
    return text.encode("utf-8")


# =============================================================================
# TOURPACK → ORDNER
# =============================================================================
def published_images(tp_dir):
    """Bilder der veröffentlichten Fassung einer Tour: SHA-256 → Pfad.
    Diese Dateien hat der Sanitizer selbst erzeugt."""
    out = {}
    img_dir = tp_dir / "media" / "images" if tp_dir else None
    if not img_dir or not img_dir.is_dir():
        return out
    for f in img_dir.iterdir():
        try:
            if f.is_file() and not f.is_symlink() and f.stat().st_size <= MAX_IMAGE_BYTES \
                    and IMAGE_PATH_RE.match(f"media/images/{f.name}"):
                out[hashlib.sha256(f.read_bytes()).hexdigest()] = f
        except OSError:
            continue
    return out


def reuse_image(data, known):
    """Unveränderte Kopie eines schon veröffentlichten Bildes? Dann dessen
    gespeicherte Datei (nicht die hochgeladene) verwenden, nach erneuter
    Prüfung der Prüfsumme. Sonst None."""
    h = hashlib.sha256(data).hexdigest()
    f = known.get(h)
    if f is None:
        return None
    try:
        stored = f.read_bytes()
    except OSError:
        return None
    return stored if hashlib.sha256(stored).hexdigest() == h else None


def sanitize_tourpack(src_path, dst_dir, new_id, fallback_title="", reuse_dir=None):
    if src_path.stat().st_size > MAX_TOURPACK_BYTES:
        raise Reject("Datei zu groß")
    ok, info = inspect_tourpack(src_path)       # Struktur, Whitelist, Größen
    if not ok:
        raise Reject(info)

    stats = {"images": 0, "reused": 0, "original_id": None, "notes": []}
    known = published_images(reuse_dir)
    with zipfile.ZipFile(src_path) as zf:
        names = [n for n in zf.namelist() if not n.endswith("/") and n != "mimetype"]
        image_names = [n for n in names if IMAGE_PATH_RE.match(n)]
        if len(image_names) > MAX_IMAGES:
            raise Reject(f"Mehr als {MAX_IMAGES} Bilder")
        try:
            docs = {n: parse_json(n, zf.read(n)) for n in ("manifest.json", "route.json")}
            if "geometry.geojson" not in names:
                raise Reject("geometry.geojson fehlt")
            geometry = parse_json("geometry.geojson", zf.read("geometry.geojson"))
            description = (clean_markdown(zf.read("description.md")).decode("utf-8")
                           if "description.md" in names else None)
        except (zipfile.BadZipFile, OSError, EOFError) as e:
            raise Reject(f"Archiv beschädigt: {e}") from None
        for name in ("manifest.json", "route.json"):
            old = docs[name].get("id")
            if isinstance(old, str) and (name == "manifest.json" or not stats["original_id"]):
                stats["original_id"] = tourpack_rules.clean_name(old, 64)

        # Bilder zuerst: die Prüfregeln brauchen die Liste der vorhandenen Bilder
        dst_dir.mkdir(parents=True)
        written, total = set(), 0
        for name in image_names:
            try:
                raw = zf.read(name)
                data = reuse_image(raw, known) if known else None
                if data is not None and Path(known[hashlib.sha256(raw).hexdigest()].name).suffix.lower() \
                        == Path(name).suffix.lower():
                    stats["reused"] += 1           # Bild unverändert: gespeicherte Datei
                else:
                    data = recode_image(raw, Path(name).suffix.lower())
                    stats["images"] += 1
            except Reject as e:
                raise Reject(f"{name}: {e}") from None
            except (zipfile.BadZipFile, OSError, EOFError) as e:
                raise Reject(f"{name}: Archiv beschädigt ({e})") from None
            total += len(data)
            if total > MAX_RECODED_BYTES:
                raise Reject("Bilder zusammen größer als 50 MB")
            out = dst_dir / name
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(data)
            written.add(name)

    manifest, route, geometry, description, notes = tourpack_rules.normalize_tourpack(
        docs["manifest.json"], docs["route.json"], geometry, description, written,
        new_id, fallback_title)
    stats["notes"] = notes
    (dst_dir / "manifest.json").write_bytes(dump_json(manifest))
    (dst_dir / "route.json").write_bytes(dump_json(route))
    (dst_dir / "geometry.geojson").write_bytes(dump_json(geometry, compact=True))
    if description is not None:
        (dst_dir / "description.md").write_bytes(description.encode("utf-8"))
    return stats


# =============================================================================
# AUFTRÄGE
# =============================================================================
_running = True


def _stop(signum, frame):
    global _running
    _running = False
    log("Signal empfangen, beende nach aktuellem Auftrag.")


def _rmtree(p):
    if p.exists():
        shutil.rmtree(p, ignore_errors=True)


def process_job(job_path, job):
    job_id = job["id"]
    src = Paths.inbox / f"{job_id}.tourpack"
    tmp_dir = Paths.staging / f".tmp-{job_id}"
    final_dir = Paths.staging / job_id
    if not src.is_file():
        job.update(status="error", error="Quelldatei fehlt")
        atomic_write_json(job_path, job)
        return
    job.update(status="processing", error=None)
    atomic_write_json(job_path, job)
    _rmtree(tmp_dir)
    _rmtree(final_dir)
    # Die Tour-ID vergibt tours-account beim Upload (steht im Auftrag);
    # alte Aufträge ohne ID bekommen wie bisher eine zufällige.
    new_id = job.get("tour_id")
    if not isinstance(new_id, str) or not SAFE_ID_RE.match(new_id):
        new_id = str(uuid.uuid4())
    t0 = time.monotonic()
    try:
        # Update einer veröffentlichten Tour: unveränderte Bilder nicht erneut kodieren
        reuse_dir = Paths.published / new_id if SAFE_ID_RE.match(new_id) else None
        stats = sanitize_tourpack(src, tmp_dir, new_id, (job.get("original_name") or "").rsplit(".", 1)[0],
                                  reuse_dir if reuse_dir and reuse_dir.is_dir() else None)
        tmp_dir.rename(final_dir)
    except Exception as e:  # noqa: BLE001 — jeder Fehler beendet nur diesen Auftrag
        _rmtree(tmp_dir)
        msg = str(e) if isinstance(e, Reject) else f"Interner Fehler: {e}"
        if not isinstance(e, Reject):
            traceback.print_exc()
        job.update(status="error", error=msg[:300])
        atomic_write_json(job_path, job)
        log(f"✗ {job_id}: {msg}")
        return
    src.unlink(missing_ok=True)
    job.update(status="done", processed_at=time.time(), images_processed=stats["images"] + stats["reused"],
               images_replaced=stats["images"], images_reused=stats["reused"], assigned_id=new_id,
               original_id=stats["original_id"], notes=stats["notes"], attempts=0)
    atomic_write_json(job_path, job)
    log(f"✓ {job_id}: {stats['images']} Bilder neu kodiert, {stats['reused']} unverändert übernommen, ID → {new_id} "
        f"({time.monotonic() - t0:.1f}s)")


def poll_once():
    for job_path in sorted(Paths.jobs.glob("*.json")):
        if not _running:
            return
        job = read_json_file(job_path)
        if not isinstance(job, dict) or job.get("status") != "requested":
            continue
        job_id = job.get("id")
        if not isinstance(job_id, str) or job_path.stem != job_id or not job_id.isalnum():
            continue
        log(f"→ {job_id}")
        process_job(job_path, job)


def main():
    os.umask(0o007)              # Gruppe andromeda-pipeline darf lesen/schreiben
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    for tmp in Paths.staging.glob(".tmp-*"):
        _rmtree(tmp)
        log(f"Reste entfernt: {tmp.name}")
    # Aufträge, die beim letzten Beenden mittendrin waren, neu anstoßen
    for job_path in Paths.jobs.glob("*.json"):
        job = read_json_file(job_path)
        if isinstance(job, dict) and job.get("status") == "processing":
            # Abbruch mitten im Auftrag (etwa Speichergrenze): höchstens
            # MAX_ATTEMPTS Mal neu versuchen, sonst blockiert ein Paket alles
            n = int(job.get("attempts") or 0) + 1
            if n >= MAX_ATTEMPTS:
                job.update(status="error", attempts=n,
                           error="Aufbereitung wiederholt abgebrochen (zu groß oder beschädigt)")
                log(f"✗ {job.get('id')}: nach {n} Abbrüchen verworfen")
            else:
                job.update(status="requested", attempts=n)
            atomic_write_json(job_path, job)
    log(f"Bereit. Eingang {Paths.inbox}, Ausgabe {Paths.staging}")
    while _running:
        try:
            poll_once()
        except Exception:  # noqa: BLE001
            log("! Fehler in der Hauptschleife:")
            traceback.print_exc()
        for _ in range(POLL_INTERVAL_S * 10):
            if not _running:
                break
            time.sleep(0.1)
    log("Beendet.")


if __name__ == "__main__":
    main()
