#!/usr/bin/env bash
# =============================================================================
# install-pmtiles.sh — pmtiles-Werkzeug (Protomaps) installieren
# =============================================================================
#   sudo /opt/andromeda/app/deploy/install-pmtiles.sh                 # neueste Version
#   sudo PMTILES_VERSION=1.30.1 /opt/andromeda/app/deploy/install-pmtiles.sh
#   PMTILES_DEST=~/andromeda-builder/bin/pmtiles deploy/install-pmtiles.sh   # ohne sudo (Kartenbau-Rechner)
#
# Fragt bei GitHub nach dem Release, lädt die Datei für diesen Rechner
# und prüft sie gegen die SHA-256-Prüfsumme, die GitHub zu jeder
# Release-Datei angibt (bzw. gegen eine mitgelieferte Prüfsummenliste).
# Ohne passende Prüfsumme wird nichts installiert.
# =============================================================================
set -euo pipefail
VERSION="${PMTILES_VERSION:-latest}"
DEST="${PMTILES_DEST:-/opt/andromeda/bin/pmtiles}"
REPO=protomaps/go-pmtiles
if [[ $DEST == /opt/* ]]; then
  [[ $EUID -eq 0 ]] || { echo "Bitte als root ausführen (sudo)."; exit 1; }
  OWN=(-o root -g root)
else
  OWN=()
fi

case "$(uname -m)" in
  x86_64)  ARCH=x86_64 ;;
  aarch64) ARCH=arm64 ;;
  *) echo "Unbekannte Architektur: $(uname -m)"; exit 1 ;;
esac

if [[ $VERSION == latest ]]; then
  API="https://api.github.com/repos/$REPO/releases/latest"
else
  API="https://api.github.com/repos/$REPO/releases/tags/v${VERSION#v}"
fi

TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
curl -fsSL -H "Accept: application/vnd.github+json" -o release.json "$API"

# Aus der Release-Beschreibung: Name, URL und Prüfsumme der passenden Datei
# sowie die URL einer eventuellen Prüfsummenliste.
read -r TAG FILE URL DIGEST SUMS_URL < <(python3 - "$ARCH" <<'PY'
import json, re, sys
arch = sys.argv[1]
rel = json.load(open("release.json"))
assets = rel.get("assets", [])
pat = re.compile(rf"_Linux_{re.escape(arch)}\.tar\.gz$")
a = next((x for x in assets if pat.search(x["name"])), None)
if not a:
    sys.exit("keine passende Datei im Release")
digest = (a.get("digest") or "-").removeprefix("sha256:")
sums = next((x["browser_download_url"] for x in assets
             if "checksum" in x["name"].lower()), "-")
print(rel.get("tag_name", "?"), a["name"], a["browser_download_url"], digest or "-", sums)
PY
)

echo "Release $TAG: lade $FILE …"
curl -fsSL -o "$FILE" "$URL"
actual=$(sha256sum "$FILE" | awk '{print $1}')

expected=""
if [[ $DIGEST != "-" ]]; then
  expected=$DIGEST
elif [[ $SUMS_URL != "-" ]]; then
  curl -fsSL -o sums.txt "$SUMS_URL"
  expected=$(awk -v f="$FILE" '$2==f || $2=="*"f {print $1}' sums.txt)
fi
if [[ -z $expected ]]; then
  echo "GitHub liefert für $FILE keine Prüfsumme — Abbruch (nichts installiert)."
  exit 1
fi
if [[ $expected != "$actual" ]]; then
  echo "Prüfsumme stimmt nicht (erwartet $expected, erhalten $actual) — Abbruch."
  exit 1
fi
echo "Prüfsumme ok."

tar -xzf "$FILE"
BIN=$(find . -type f -name pmtiles -perm -u+x | head -1)
[[ -n $BIN ]] || BIN=$(find . -type f -name pmtiles | head -1)
[[ -n $BIN ]] || { echo "pmtiles nicht im Archiv gefunden — Abbruch."; exit 1; }
install -d "${OWN[@]}" -m 0755 "$(dirname "$DEST")"
install "${OWN[@]}" -m 0755 "$BIN" "$DEST"
echo "Installiert: $DEST ($("$DEST" version 2>/dev/null | head -1 || echo "$TAG"))"
