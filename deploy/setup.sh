#!/usr/bin/env bash
# =============================================================================
# setup.sh — Benutzer, Ordner, Rechte und systemd-Units einrichten
# =============================================================================
# Als root ausführen, aus dem Code-Ordner heraus:
#
#     sudo /opt/andromeda/app/deploy/setup.sh
#
# Das Skript ist idempotent: es kann jederzeit erneut laufen und stellt
# dabei Besitzer und Rechte wieder her. Es startet keine Dienste und
# löscht nichts.
# =============================================================================
set -euo pipefail

APP=/opt/andromeda/app
WWW=/opt/andromeda/www
DATA=/var/lib/andromeda
CONF=/etc/andromeda
JAR_DIR=/opt/andromeda/brouter
WWW_OWNER="${WWW_OWNER:-${SUDO_USER:-root}}"   # wer per rsync die Website hochlädt

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*"; }

[[ $EUID -eq 0 ]] || { echo "Bitte als root ausführen (sudo)."; exit 1; }
[[ -f $APP/services/andromeda_lib.py ]] || { echo "Code nicht in $APP gefunden."; exit 1; }

# -----------------------------------------------------------------------------
say "Pakete (python3-pil für Bilder, python3-qrcode für die Admin-Einrichtung, osmium-tool)"
# -----------------------------------------------------------------------------
missing=()
for pkg in python3 python3-pil python3-qrcode; do
  dpkg -s "$pkg" >/dev/null 2>&1 || missing+=("$pkg")
done
command -v java >/dev/null || missing+=("openjdk-21-jre-headless")
command -v osmium >/dev/null || missing+=("osmium-tool")     # map-packager: OSM-Routen filtern
if ((${#missing[@]})); then
  apt-get update -q
  apt-get install -y -q "${missing[@]}"
fi

# -----------------------------------------------------------------------------
say "Gruppen und Benutzer (System-Konten ohne Login und ohne Home)"
# -----------------------------------------------------------------------------
ensure_group() { getent group "$1" >/dev/null || groupadd --system "$1"; }
ensure_user() {  # name [zusatzgruppen]
  local name=$1 groups=${2:-}
  if ! id "$name" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent \
            --shell /usr/sbin/nologin "$name"
  fi
  usermod --shell /usr/sbin/nologin "$name" 2>/dev/null || true
  usermod --groups "$groups" "$name" 2>/dev/null || true
}

ensure_group andromeda-pipeline          # upload, sanitizer, admin: Eingang/Aufträge/staging
ensure_group andromeda-internal          # dürfen /etc/andromeda/internal.key lesen
ensure_user andromeda-geo
ensure_user andromeda-tours     andromeda-internal
ensure_user andromeda-upload    andromeda-pipeline,andromeda-internal
ensure_user andromeda-sanitizer andromeda-pipeline,andromeda-tours   # liest veröffentlichte Bilder
ensure_user andromeda-admin     andromeda-pipeline,andromeda-internal
ensure_user andromeda-account   andromeda-internal   # Konten (eigene SQLite-Datenbank)
ensure_user andromeda-stats     andromeda-internal   # site-stats: Zähler ohne IP-Adressen
ensure_user brouter
ensure_user andromeda-maps     brouter       # liest lookups.dat
ensure_user andromeda-guard    brouter       # map-guard: liest nur Dateigrößen

# Upload vom Kartenbau-Rechner (map-builder.py): eigenes Konto, nur per
# SSH-Schlüssel, der auf „rsync in map-inbox“ beschränkt ist
# (deploy/map-upload-key.sh). Braucht eine Shell, damit sshd den
# erzwungenen Befehl ausführen kann; kein Passwort ('*').
if ! id andromeda-mapup >/dev/null 2>&1; then
  useradd --system --user-group --home-dir "$DATA/map-upload" --no-create-home \
          --shell /bin/sh andromeda-mapup
fi
usermod --shell /bin/sh --home "$DATA/map-upload" andromeda-mapup
usermod -p '*' andromeda-mapup
usermod -G andromeda-maps andromeda-mapup     # Eingang gehört der Gruppe andromeda-maps

# -----------------------------------------------------------------------------
say "Code: $APP gehört root und ist für Dienste nur lesbar"
# -----------------------------------------------------------------------------
chown -R root:root "$APP"
chmod -R u=rwX,go=rX "$APP"
chmod 0755 "$APP"/deploy/*.sh

# -----------------------------------------------------------------------------
say "Datenordner unter $DATA"
# -----------------------------------------------------------------------------
mkd() {  # pfad besitzer:gruppe modus
  install -d -o "${2%%:*}" -g "${2##*:}" -m "$3" "$1"
  chown "$2" "$1"; chmod "$3" "$1"
}
mkd "$DATA"                          root:root                         0755
mkd "$DATA/tours"                    root:root                         0755
mkd "$DATA/tours/inbox"              andromeda-upload:andromeda-pipeline    2770
mkd "$DATA/tours/jobs"               andromeda-upload:andromeda-pipeline    2770
mkd "$DATA/tours/staging"            andromeda-sanitizer:andromeda-pipeline 2770
mkd "$DATA/tours/published"          andromeda-admin:andromeda-tours        2750
# Papierkorb, ersetzte Fassungen, Touren gesperrter Konten: nur tours-admin.
# Inhalte behalten ihre Gruppe andromeda-tours (kommen aus published/) —
# deshalb hier kein fix_tree.
mkd "$DATA/tours/trash"              andromeda-admin:andromeda-admin        0700
mkd "$DATA/tours/versions"           andromeda-admin:andromeda-admin        0700
mkd "$DATA/tours/suspended"          andromeda-admin:andromeda-admin        0700
mkd "$DATA/accounts"                 andromeda-account:andromeda-account    0700
mkd "$DATA/tours-api"                andromeda-tours:andromeda-tours        0750
mkd "$DATA/tours-api/index"          andromeda-tours:andromeda-tours        0750
mkd "$DATA/tours-api/thumbnails"     andromeda-tours:andromeda-tours        0750
mkd "$DATA/tours-api/pages"          andromeda-tours:andromeda-tours        0750
mkd "$DATA/geo-cache"                andromeda-geo:andromeda-geo            0750
mkd "$DATA/site-stats"               andromeda-stats:andromeda-stats        0700
mkd "$DATA/brouter"                  brouter:brouter                        0755
mkd "$DATA/brouter/segments4"        brouter:brouter                        0755
mkd "$DATA/brouter/segments4_backup" brouter:brouter                        0750
mkd "$DATA/brouter/customprofiles"   brouter:brouter                        0750
mkd "$DATA/brouter/profiles2"        andromeda-geo:brouter                  2750
mkd "$DATA/archive"                  root:root                              0700
mkd /var/backups/andromeda             root:root                              0700
# Offline-Kartenpakete: öffentlich (Caddy liefert sie unter /maps/ aus)
mkd "$DATA/maps"                     andromeda-maps:andromeda-maps          0755
mkd "$DATA/maps/map"                 andromeda-maps:andromeda-maps          0755
mkd "$DATA/maps/terrain"             andromeda-maps:andromeda-maps          0755
mkd "$DATA/maps/trails"              andromeda-maps:andromeda-maps          0755
# Eingang für fertige Kacheln vom Kartenbau-Rechner; map-import (andromeda-maps)
# prüft und verschiebt sie nach maps/ (setgid: Gruppe bleibt andromeda-maps)
mkd "$DATA/map-inbox"                andromeda-mapup:andromeda-maps         2775
mkd "$DATA/map-upload"               root:andromeda-mapup                   0750
mkd "$DATA/map-upload/.ssh"          root:andromeda-mapup                   0750

# Bestehende Inhalte reparieren (z. B. nach Migration oder Handarbeit)
fix_tree() {  # pfad besitzer:gruppe dirmodus filemodus
  [[ -d $1 ]] || return 0
  chown -R "$2" "$1"
  find "$1" -mindepth 1 -type d -exec chmod "$3" {} +
  find "$1" -type f -exec chmod "$4" {} +
}
fix_tree "$DATA/tours/inbox"     andromeda-upload:andromeda-pipeline    2770 0660
fix_tree "$DATA/tours/jobs"      andromeda-upload:andromeda-pipeline    2770 0660
fix_tree "$DATA/tours/staging"   andromeda-sanitizer:andromeda-pipeline 2770 0660
fix_tree "$DATA/tours/published" andromeda-admin:andromeda-tours        0750 0640
fix_tree "$DATA/accounts"        andromeda-account:andromeda-account    0700 0600
fix_tree "$DATA/tours-api"       andromeda-tours:andromeda-tours        0750 0640
fix_tree "$DATA/geo-cache"       andromeda-geo:andromeda-geo            0750 0640
fix_tree "$DATA/brouter/profiles2" andromeda-geo:brouter                2750 0640
for d in segments4 segments4_backup customprofiles; do
  fix_tree "$DATA/brouter/$d" brouter:brouter 0755 0644
done
fix_tree "$DATA/maps" andromeda-maps:andromeda-maps 0755 0644
[[ -f $DATA/map-upload/.ssh/authorized_keys ]] && {
  chown root:andromeda-mapup "$DATA/map-upload/.ssh/authorized_keys"
  chmod 0640 "$DATA/map-upload/.ssh/authorized_keys"
}
for f in updater-state.json restart-request; do
  [[ -e $DATA/brouter/$f ]] && chown brouter:brouter "$DATA/brouter/$f"
done

[[ -f $DATA/brouter/profiles2/lookups.dat ]] || \
  warn "profiles2/lookups.dat fehlt — BRouter-Standardprofile aus dem BRouter-Release nach $DATA/brouter/profiles2 kopieren (docs/SERVER-SETUP.md)."

# -----------------------------------------------------------------------------
say "BRouter-Programm: $JAR_DIR/brouter.jar (aus third_party/brouter gebaut)"
# -----------------------------------------------------------------------------
# Wird aus den eingebundenen Quellen übersetzt, sobald sie sich geändert haben
# (Prüfsumme in brouter.src.sha256). Läuft BRouter schon, wird er neu gestartet.
install -d -o root -g root -m 0755 "$JAR_DIR"
if ! command -v javac >/dev/null; then
  { apt-get update -q && apt-get install -y -q openjdk-21-jdk-headless; } || warn "JDK nicht installiert — BRouter kann nicht gebaut werden"
fi
if command -v javac >/dev/null && [[ -d $APP/third_party/brouter ]]; then
  brsum=$(find "$APP/third_party/brouter" -name '*.java' -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1)
  if [[ ! -f $JAR_DIR/brouter.jar || "$(cat "$JAR_DIR/brouter.src.sha256" 2>/dev/null)" != "$brsum" ]]; then
    if bash "$APP/services/build-brouter.sh" "$JAR_DIR/brouter.jar"; then
      echo "$brsum" > "$JAR_DIR/brouter.src.sha256"
      if systemctl is-active --quiet brouter; then systemctl restart brouter; say "BRouter neu gestartet"; fi
    else
      warn "BRouter konnte nicht gebaut werden"
    fi
  fi
else
  warn "BRouter-Quellen fehlen: $APP/third_party/brouter"
fi
[[ -f $JAR_DIR/brouter.jar ]] && { chown root:root "$JAR_DIR/brouter.jar"; chmod 0644 "$JAR_DIR/brouter.jar"; }

# -----------------------------------------------------------------------------
say "pmtiles-Werkzeug (für map-packager)"
# -----------------------------------------------------------------------------
if [[ ! -x /opt/andromeda/bin/pmtiles ]]; then
  "$APP/deploy/install-pmtiles.sh" || warn "pmtiles nicht installiert — später: sudo $APP/deploy/install-pmtiles.sh"
fi

# -----------------------------------------------------------------------------
say "Wege-Ebene (Java, für map-packager): /opt/andromeda/lib/andromeda-trails.jar"
# -----------------------------------------------------------------------------
# Wird bei jedem Lauf aus services/trails neu übersetzt (dauert Sekunden).
# Braucht den Java-Compiler (JDK) und BRouters Klassen zum Lesen der Segmente.
if ! command -v javac >/dev/null; then
  { apt-get update -q && apt-get install -y -q openjdk-21-jdk-headless; } || warn "JDK nicht installiert — Wege-Ebene fehlt"
fi
if command -v javac >/dev/null && [[ -f $JAR_DIR/brouter.jar ]]; then
  install -d -o root -g root -m 0755 /opt/andromeda/lib
  build=$(mktemp -d)
  if javac --release 17 -nowarn -encoding UTF-8 -d "$build" -cp "$JAR_DIR/brouter.jar" \
       $(find "$APP/services/trails/src" -name '*.java') \
     && jar --create --file "$build/andromeda-trails.jar" -C "$build" com; then
    install -o root -g root -m 0644 "$build/andromeda-trails.jar" /opt/andromeda/lib/andromeda-trails.jar
  else
    warn "Wege-Ebene konnte nicht übersetzt werden"
  fi
  rm -rf "$build"
fi

# -----------------------------------------------------------------------------
say "Kartenbauer (Planetiler, Protomaps-Profil): /opt/andromeda/lib/protomaps-basemap.jar"
# -----------------------------------------------------------------------------
# Nur beim ersten Mal (dauert ein paar Minuten); neu bauen mit
#   sudo $APP/deploy/install-basemap-builder.sh
chmod 0755 "$APP/deploy/install-basemap-builder.sh"
if [[ ! -f /opt/andromeda/lib/protomaps-basemap.jar ]]; then
  "$APP/deploy/install-basemap-builder.sh" || warn "Kartenbauer nicht installiert — später: sudo $APP/deploy/install-basemap-builder.sh"
fi

# -----------------------------------------------------------------------------
say "Konfiguration: $CONF"
# -----------------------------------------------------------------------------
# Ordner lesbar (andromeda.env brauchen alle Dienste), admin.json nicht.
install -d -o root -g root -m 0755 "$CONF"
chown root:root "$CONF"; chmod 0755 "$CONF"
if [[ -f $CONF/admin.json ]]; then
  chown root:andromeda-admin "$CONF/admin.json"; chmod 0640 "$CONF/admin.json"
else
  warn "$CONF/admin.json fehlt — einrichten mit: sudo $APP/deploy/admin-init.sh"
fi
# Gemeinsames Geheimnis der /internal/*-Schnittstellen (Tour-Dienste)
if [[ ! -s $CONF/internal.key ]]; then
  ( umask 077; head -c 32 /dev/urandom | base64 | tr -d '\n=' > "$CONF/internal.key" )
fi
chown root:andromeda-internal "$CONF/internal.key"; chmod 0640 "$CONF/internal.key"
if [[ ! -f $CONF/andromeda.env ]]; then
  install -o root -g root -m 0644 "$APP/deploy/andromeda.env.example" "$CONF/andromeda.env"
fi

# -----------------------------------------------------------------------------
say "Website-Ordner $WWW (gehört $WWW_OWNER, Upload per rsync)"
# -----------------------------------------------------------------------------
if id "$WWW_OWNER" >/dev/null 2>&1; then
  install -d -o "$WWW_OWNER" -g "$WWW_OWNER" -m 0755 "$WWW"
else
  warn "Benutzer $WWW_OWNER fehlt — WWW_OWNER=… setzen."
fi

# -----------------------------------------------------------------------------
say "systemd-Units installieren"
# -----------------------------------------------------------------------------
for f in "$APP"/deploy/systemd/*.service "$APP"/deploy/systemd/*.path "$APP"/deploy/systemd/*.timer; do
  install -o root -g root -m 0644 "$f" /etc/systemd/system/
done
# Automatischer Kartenbau am Server ist abgelöst (Kartenbau-Rechner, map-builder):
# alten Wochen-Timer abschalten und entfernen. Manuell geht weiterhin:
#   sudo systemctl start map-packager   bzw.   map-packager.py build-osm --tile …
if [[ -f /etc/systemd/system/map-packager.timer ]]; then
  systemctl disable --now map-packager.timer 2>/dev/null || true
  rm -f /etc/systemd/system/map-packager.timer
  say "map-packager.timer abgeschaltet (Kartenbau macht jetzt der Kartenbau-Rechner)"
fi
rm -f "$APP/deploy/systemd/map-packager.timer"
systemctl daemon-reload || warn "systemctl daemon-reload fehlgeschlagen"

cat <<EOF

Fertig. Nächste Schritte (siehe docs/SERVER-SETUP.md):
  - Admin-Zugang (falls nötig):   sudo $APP/deploy/admin-init.sh
  - Dienste starten:
      sudo systemctl enable --now brouter brouter-restart.path geo-gateway \\
           brouter-updater tours-api tours-upload tours-sanitizer tours-admin tours-account \\
           map-guard map-import.path map-import.timer map-manifest.path map-manifest.timer \\
           site-stats andromeda-backup.timer
  - Caddyfile mit forward_auth für /maps/* übernehmen (deploy/Caddyfile), dann:
      sudo systemctl reload caddy
  - Kartenbau-Rechner zulassen:   sudo $APP/deploy/map-upload-key.sh "ssh-ed25519 AAAA… map-builder"
EOF
