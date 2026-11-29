#!/usr/bin/env bash
# Baut brouter.jar (Server: RouteServer; Kartenbau: Klassen zum Lesen der
# Segmente) aus den eingebundenen Quellen in third_party/brouter.
#   services/build-brouter.sh /opt/andromeda/brouter/brouter.jar
# Braucht nur ein JDK (javac, jar), kein Gradle und kein Internet.
set -euo pipefail
out=${1:?Ziel angeben, z. B. /opt/andromeda/brouter/brouter.jar}
src="$(cd "$(dirname "$0")/.." && pwd)/third_party/brouter"
[[ -d $src/brouter-core ]] || { echo "BRouter-Quellen fehlen: $src" >&2; exit 1; }
build=$(mktemp -d); trap 'rm -rf "$build"' EXIT
javac --release 11 -nowarn -encoding UTF-8 -d "$build/cls" \
  $(find "$src"/brouter-{util,codec,expressions,mapaccess,core,server}/src/main/java -name '*.java')
jar --create --file "$build/brouter.jar" -C "$build/cls" btools
install -m 0644 "$build/brouter.jar" "$out"
echo "brouter.jar gebaut: $out"
