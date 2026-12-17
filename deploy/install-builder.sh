#!/usr/bin/env bash
# =============================================================================
# install-builder.sh — Kartenbau-Rechner einrichten
# =============================================================================
# Als normaler Benutzer ausführen (NICHT mit sudo), aus dem entpackten
# Projektordner heraus:
#
#     ./deploy/install-builder.sh
#     ./deploy/install-builder.sh --tools-only   (nur Werkzeuge für map-local.py)
#
# Fragt einmal nach dem sudo-Passwort für Systempakete und dafür, dass der
# Benutzerdienst auch ohne Anmeldung läuft (loginctl enable-linger).
# Danach braucht der Bau nie wieder sudo.
#
# Legt an (alles unter ~/andromeda-builder):
#   app/        Kopie von services/ (bei jedem Aufruf erneuert)
#   lib/        brouter.jar, andromeda-trails.jar, protomaps-basemap.jar
#   bin/        pmtiles
#   keys/       SSH-Schlüssel für den Upload (map-upload, map-upload.pub)
#   builder.json  Einstellungen (nur beim ersten Mal)
# und einen monatlichen Benutzerdienst (systemd --user):
#   andromeda-map-builder.service / .timer
#
# Erneut ausführen ist jederzeit möglich (z. B. nach einem Update):
# Programme werden neu übersetzt, Daten und Einstellungen bleiben.
# Neu bauen erzwingen: REBUILD_BASEMAP=1
# =============================================================================
set -euo pipefail

# --tools-only: nur die Werkzeuge (Java, osmium, pmtiles, BRouter, Planetiler,
# Wege-Ebene) für services/map-local.py; kein Upload-Schlüssel, keine
# Einstellungen, kein Benutzerdienst
TOOLS_ONLY=0
[[ ${1:-} == --tools-only ]] && TOOLS_ONLY=1

SRC=$(cd "$(dirname "$0")/.." && pwd)
H=${ANDROMEDA_BUILDER_HOME:-$HOME/andromeda-builder}
say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*"; }

[[ $EUID -ne 0 ]] || { echo "Bitte als normaler Benutzer ausführen (ohne sudo)."; exit 1; }
[[ -f $SRC/services/map-builder.py ]] || { echo "services/map-builder.py nicht gefunden ($SRC)."; exit 1; }

# -----------------------------------------------------------------------------
say "Systempakete (einmalig sudo)"
# -----------------------------------------------------------------------------
pkgs=(osmium-tool python3-pyosmium openjdk-21-jdk-headless maven git rsync curl unzip openssh-client)
apt-cache show pyosmium >/dev/null 2>&1 && pkgs+=(pyosmium)          # pyosmium-up-to-date
need=()
for p in "${pkgs[@]}"; do dpkg -s "$p" >/dev/null 2>&1 || need+=("$p"); done
if ((${#need[@]})); then
  sudo apt-get update -q
  sudo apt-get install -y -q "${need[@]}"
fi
command -v pyosmium-up-to-date >/dev/null || \
  warn "pyosmium-up-to-date fehlt — dann: pip install --user --break-system-packages osmium"

# Benutzerdienst auch ohne Anmeldung (unbeaufsichtigt, nach Neustart)
if ((!TOOLS_ONLY)) && [[ $(loginctl show-user "$USER" -p Linger --value 2>/dev/null) != yes ]]; then
  sudo loginctl enable-linger "$USER"
fi

mkdir -p "$H"/{app,lib,bin,keys,src,logs}
chmod 0700 "$H/keys"

# -----------------------------------------------------------------------------
say "Programmcode: $H/app/services"
# -----------------------------------------------------------------------------
rm -rf "$H/app/services.new"
cp -r "$SRC/services" "$H/app/services.new"
rm -rf "$H/app/services"
mv "$H/app/services.new" "$H/app/services"

# -----------------------------------------------------------------------------
say "BRouter: $H/lib/brouter.jar (aus third_party/brouter gebaut)"
# -----------------------------------------------------------------------------
bash "$SRC/services/build-brouter.sh" "$H/lib/brouter.jar"
sed -n 's/^- \*\*Version:\*\* \([^ ]*\).*/BRouter \1/p' "$SRC/third_party/brouter/README.md" > "$H/lib/brouter.version"
echo "   $(cat "$H/lib/brouter.version")"

# -----------------------------------------------------------------------------
say "Wege-Ebene und Suche: $H/lib/andromeda-trails.jar"
# -----------------------------------------------------------------------------
build=$(mktemp -d)
javac --release 17 -nowarn -encoding UTF-8 -d "$build" -cp "$H/lib/brouter.jar" \
      $(find "$SRC/services/trails/src" -name '*.java')
jar --create --file "$H/lib/andromeda-trails.jar" -C "$build" com
rm -rf "$build"

# -----------------------------------------------------------------------------
say "Kartenbauer (Planetiler, Protomaps-Profil): $H/lib/protomaps-basemap.jar"
# -----------------------------------------------------------------------------
if [[ ! -f $H/lib/protomaps-basemap.jar || -n ${REBUILD_BASEMAP:-} ]]; then
  rm -rf "$H/src/protomaps-basemaps"
  git clone --quiet --depth 1 https://github.com/protomaps/basemaps.git "$H/src/protomaps-basemaps"
  (cd "$H/src/protomaps-basemaps/tiles" && mvn -q -B -DskipTests package)
  jar=$(ls "$H"/src/protomaps-basemaps/tiles/target/*with-dep*.jar | head -1)
  cp "$jar" "$H/lib/protomaps-basemap.jar"
  git -C "$H/src/protomaps-basemaps" rev-parse --short HEAD > "$H/lib/protomaps-basemap.version"
fi
echo "   Stand $(cat "$H/lib/protomaps-basemap.version" 2>/dev/null || echo ?)"

# -----------------------------------------------------------------------------
say "pmtiles: $H/bin/pmtiles"
# -----------------------------------------------------------------------------
[[ -x $H/bin/pmtiles ]] || PMTILES_DEST="$H/bin/pmtiles" "$SRC/deploy/install-pmtiles.sh"

if ((TOOLS_ONLY)); then
  cat <<EOF

Done. Tools are installed in $H.
Build map packages for any area, for example:
    python3 $SRC/services/map-local.py pick
    python3 $SRC/services/map-local.py build --at 40.71,-74.01
See docs/MAP-LOCAL.md.
EOF
  exit 0
fi

# -----------------------------------------------------------------------------
say "Upload-Schlüssel: $H/keys/map-upload"
# -----------------------------------------------------------------------------
[[ -f $H/keys/map-upload ]] || \
  ssh-keygen -q -t ed25519 -N '' -C "map-builder@$(hostname)" -f "$H/keys/map-upload"

# -----------------------------------------------------------------------------
say "Einstellungen: $H/builder.json"
# -----------------------------------------------------------------------------
if [[ ! -f $H/builder.json ]]; then
  cat > "$H/builder.json" <<'JSON'
{
  "server": "andromeda-explorer.com",
  "region": "europe",
  "region_url": "https://download.geofabrik.de/europe-latest.osm.pbf",
  "region_bbox": [-25, 35, 45, 72],
  "tiles": [],
  "planetiler_heap": "10g",
  "planetiler_threads": "6"
}
JSON
fi

# -----------------------------------------------------------------------------
say "Monatlicher Benutzerdienst (systemd --user)"
# -----------------------------------------------------------------------------
U=$HOME/.config/systemd/user
mkdir -p "$U"
cat > "$U/andromeda-map-builder.service" <<EOF
[Unit]
Description=Andromeda Kartenbau (Europa) und Upload zum Server
After=network-online.target

[Service]
Type=oneshot
Environment=PYTHONUNBUFFERED=1 ANDROMEDA_BUILDER_HOME=$H
ExecStart=/usr/bin/python3 $H/app/services/map-builder.py run
Nice=10
IOSchedulingClass=idle
TimeoutStartSec=4d
EOF
cat > "$U/andromeda-map-builder.timer" <<'EOF'
[Unit]
Description=Andromeda Kartenbau monatlich

[Timer]
# am 2. jedes Monats um 01:40 (Geofabrik-Daten vom Vortag)
OnCalendar=*-*-02 01:40
Persistent=true
RandomizedDelaySec=30min

[Install]
WantedBy=timers.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now andromeda-map-builder.timer

cat <<EOF

Fertig. Noch zu tun:

 1. Am Server diesen Schlüssel zulassen (einmalig):
      sudo /opt/andromeda/app/deploy/map-upload-key.sh "$(cat "$H/keys/map-upload.pub")"

 2. Verbindung prüfen (muss ohne Passwort gehen):
      rsync -e "ssh -i $H/keys/map-upload -o IdentitiesOnly=yes" --list-only andromeda-mapup@andromeda-explorer.com:

 3. Welche Kacheln der Server schon kennt:
      python3 $H/app/services/map-builder.py tiles

 4. Ersten Lauf gleich starten (sonst am 2. des Monats):
      systemctl --user start --no-block andromeda-map-builder
      journalctl --user -u andromeda-map-builder -f
EOF
