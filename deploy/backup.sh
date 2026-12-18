#!/usr/bin/env bash
# =============================================================================
# Andromeda-Explorer — nächtlicher Schnappschuss
# =============================================================================
# Schreibt nach /var/backups/andromeda/<JJJJ-MM-TT>/:
#   tours/published   veröffentlichte Touren
#   tours/versions    frühere Fassungen
#   accounts.db       Konto-Datenbank (SQLite-Sicherung, konsistent im Betrieb)
#   site-stats.db     Statistik (nur Zähler), falls vorhanden
#   config/           Konfiguration ohne Geheimnisse
# Unveränderte Dateien sind Hardlinks auf den vorigen Schnappschuss: jeder
# Tag ist vollständig, belegt aber nur den Zuwachs.
# Aufbewahrung: die letzten 14 Tage und je Monat der erste Schnappschuss
# der letzten 12 Monate.
#
# Nicht enthalten: admin.json, internal.key, Upload-Schlüssel (neu
# erzeugbar), Karten und BRouter-Segmente (aus OSM neu baubar).
#
# Abholen vom Arbeitsrechner, z. B.:
#   rsync -aH --delete <user>@<server>:/var/backups/andromeda/ <Zielordner>/
# (dafür einmalig Leserechte einrichten, siehe docs/SERVER-SETUP.md)
# =============================================================================
set -euo pipefail
umask 077

DATA="${ANDROMEDA_DATA:-/var/lib/andromeda}"
CONF="${ANDROMEDA_CONFIG_DIR:-/etc/andromeda}"
DEST="${ANDROMEDA_BACKUP_DIR:-/var/backups/andromeda}"
KEEP_DAYS=14
KEEP_MONTHS=12

today="$(date +%F)"
target="$DEST/$today"
mkdir -p "$DEST"
chmod 0700 "$DEST"

prev="$(find "$DEST" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??' ! -name "$today" | sort | tail -n 1)"
tmp="$DEST/.tmp-$today"
rm -rf "$tmp"
mkdir -p "$tmp/tours" "$tmp/config"

for d in published versions; do
  if [[ -d "$DATA/tours/$d" ]]; then
    rsync -a --delete ${prev:+--link-dest="$prev/tours/$d"} "$DATA/tours/$d/" "$tmp/tours/$d/"
  fi
done

# SQLite: über die Sicherungsfunktion, nicht durch Kopieren der Datei
sqlite_backup() {
  local src="$1" dst="$2"
  [[ -f "$src" ]] || return 0
  python3 - "$src" "$dst" <<'PY'
import sqlite3, sys
src = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
dst = sqlite3.connect(sys.argv[2])
with dst:
    src.backup(dst)
dst.close(); src.close()
PY
}
sqlite_backup "$DATA/accounts/accounts.db" "$tmp/accounts.db"
sqlite_backup "$DATA/site-stats/site-stats.db" "$tmp/site-stats.db"

# Konfiguration ohne Geheimnisse
for f in andromeda.env; do
  [[ -f "$CONF/$f" ]] && cp -p "$CONF/$f" "$tmp/config/"
done
[[ -f /etc/caddy/Caddyfile ]] && cp -p /etc/caddy/Caddyfile "$tmp/config/"

rm -rf "$target"
mv "$tmp" "$target"

# Aufbewahrung
mapfile -t all < <(find "$DEST" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??' | sort)
declare -A keep=()
start=$(( ${#all[@]} > KEEP_DAYS ? ${#all[@]} - KEEP_DAYS : 0 ))
for d in "${all[@]:$start}"; do keep["$d"]=1; done
declare -A month_first=()
for d in "${all[@]}"; do
  m="$(basename "$d" | cut -c1-7)"
  [[ -z "${month_first[$m]:-}" ]] && month_first["$m"]="$d"
done
mapfile -t months < <(printf '%s\n' "${!month_first[@]}" | sort | tail -n "$KEEP_MONTHS")
for m in "${months[@]}"; do keep["${month_first[$m]}"]=1; done
for d in "${all[@]}"; do
  [[ -n "${keep[$d]:-}" ]] || rm -rf "$d"
done

size="$(du -sh "$target" 2>/dev/null | cut -f1)"
echo "Schnappschuss $today: $size (mit Hardlinks), $(ls -1d "$DEST"/20??-??-?? | wc -l) aufbewahrt"
