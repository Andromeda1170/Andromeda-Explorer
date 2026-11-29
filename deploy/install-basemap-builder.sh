#!/usr/bin/env bash
# =============================================================================
# install-basemap-builder.sh — Kartenbauer für die eigenen Kartenpakete
# =============================================================================
# Baut das offene Planetiler-Profil von Protomaps
# (https://github.com/protomaps/basemaps, Ordner tiles/, BSD-3-Lizenz) und
# legt es als /opt/andromeda/lib/protomaps-basemap.jar ab. Damit erzeugt
# map-packager aus Geofabrik-Auszügen eine Grundkarte im selben Schema wie
# die Protomaps-Karte — der Kartenstil der App passt unverändert.
#
#     sudo /opt/andromeda/app/deploy/install-basemap-builder.sh [git-ref]
#
# git-ref: Zweig oder Tag (Standard: main). Braucht git, maven und das JDK;
# Maven lädt die Abhängigkeiten nach /root/.m2 (einige hundert MB, einmalig).
# =============================================================================
set -euo pipefail

REF=${1:-main}
LIB=/opt/andromeda/lib
SRC=/opt/andromeda/src/protomaps-basemaps
JAR=$LIB/protomaps-basemap.jar

[[ $EUID -eq 0 ]] || { echo "Bitte als root ausführen (sudo)."; exit 1; }

need=()
for pkg in git maven; do dpkg -s "$pkg" >/dev/null 2>&1 || need+=("$pkg"); done
command -v javac >/dev/null || need+=("openjdk-21-jdk-headless")
if ((${#need[@]})); then
  apt-get update -q
  apt-get install -y -q "${need[@]}"
fi

install -d -o root -g root -m 0755 "$LIB" /opt/andromeda/src
rm -rf "$SRC"
echo "==> Quelle: github.com/protomaps/basemaps ($REF)"
git clone --quiet --depth 1 --branch "$REF" https://github.com/protomaps/basemaps.git "$SRC"

echo "==> Bauen (mvn package, dauert beim ersten Mal ein paar Minuten)"
cd "$SRC/tiles"
mvn -q -B -DskipTests package

jar=$(ls target/*with-dep*.jar 2>/dev/null | head -1 || true)
[[ -n $jar ]] || { echo "!! Kein *-with-deps.jar in $SRC/tiles/target gefunden:"; ls -la target; exit 1; }
install -o root -g root -m 0644 "$jar" "$JAR"
git -C "$SRC" rev-parse --short HEAD > "$LIB/protomaps-basemap.version"
echo "==> Fertig: $JAR (Stand $(cat "$LIB/protomaps-basemap.version"))"
