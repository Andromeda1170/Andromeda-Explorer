#!/usr/bin/env bash
# Signierte Release-APK für den Download auf der Website bereitstellen.
#
# Aufruf im Projektordner:
#   ./deploy/apk-release.sh [pfad/zur/app-release.apk]
#
# Kopiert die APK nach www/downloads/andromeda-explorer-<version>.apk und
# schreibt www/downloads/app.json (Version, Größe, Datum, SHA-256 der Datei
# und des Signaturzertifikats, Neuerungen). app.html und die App
# (Mehr → Nach Updates suchen) lesen diese Datei. Danach die Website wie
# üblich mit rsync hochladen.
#
# Neuerungen: app/release-notes.json, nur übernommen, wenn "version" darin
# der Version der APK entspricht (sonst stünden alte Neuerungen dabei):
#   { "version": "0.13.5",
#     "de": "Erste Zeile\nZweite Zeile",
#     "en": "First line\nSecond line" }
set -euo pipefail
cd "$(dirname "$0")/.."

APK="${1:-app/android/app/release/app-release.apk}"
[ -f "$APK" ] || { echo "APK nicht gefunden: $APK" >&2; exit 1; }

VERSION=$(python3 -c 'import json;print(json.load(open("app/package.json"))["version"])')

# apksigner aus dem Android-SDK suchen
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
APKSIGNER=$(ls -1d "$SDK"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1 || true)

CERT=""
if [ -n "$APKSIGNER" ]; then
  OUT=$("$APKSIGNER" verify --print-certs "$APK") || { echo "Signatur ungültig." >&2; exit 1; }
  if echo "$OUT" | grep -qi "CN=Android Debug"; then
    echo "Die APK ist mit dem Debug-Schlüssel signiert. Bitte die Release-APK verwenden." >&2
    exit 1
  fi
  CERT=$(echo "$OUT" | sed -n 's/.*certificate SHA-256 digest: \([0-9a-f]\{64\}\).*/\1/p' | head -1)
  echo "$OUT" | grep -i "certificate DN" | head -1
else
  echo "Hinweis: apksigner nicht gefunden, Signatur und Zertifikat werden nicht geprüft." >&2
fi

mkdir -p www/downloads
FILE="andromeda-explorer-$VERSION.apk"
cp "$APK" "www/downloads/$FILE"
SHA=$(sha256sum "www/downloads/$FILE" | cut -d' ' -f1)
SIZE=$(stat -c %s "www/downloads/$FILE")
DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)

python3 - "$FILE" "$VERSION" "$SIZE" "$DATE" "$SHA" "$CERT" <<'PY' > www/downloads/app.json
import json, os, sys
f, v, size, date, sha, cert = sys.argv[1:]
d = {"file": f, "version": v, "size": int(size), "date": date, "sha256": sha}
if cert: d["cert"] = cert
notes_file = "app/release-notes.json"
if os.path.isfile(notes_file):
    try:
        n = json.load(open(notes_file, encoding="utf-8"))
    except Exception as e:
        sys.exit(f"{notes_file} ist kein gültiges JSON: {e}")
    if n.get("version") == v:
        notes = {k: str(n[k]).strip()[:2000] for k in ("de", "en") if str(n.get(k) or "").strip()}
        if notes: d["notes"] = notes
        print(f"Neuerungen aus {notes_file} übernommen.", file=sys.stderr)
    else:
        print(f"Hinweis: {notes_file} gehört zu Version {n.get('version')}, nicht {v}: keine Neuerungen.", file=sys.stderr)
else:
    print(f"Hinweis: {notes_file} fehlt: keine Neuerungen.", file=sys.stderr)
print(json.dumps(d, indent=1, ensure_ascii=False))
PY

echo
echo "Bereitgestellt: www/downloads/$FILE"
echo "Version $VERSION, $SIZE Bytes"
echo "SHA-256 Datei:      $SHA"
if [ -n "$CERT" ]; then echo "SHA-256 Zertifikat: $CERT"; fi
