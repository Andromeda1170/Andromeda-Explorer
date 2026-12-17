#!/usr/bin/env bash
# BRouter-Quellen auf einen anderen Stand bringen: ./update.sh v1.7.9
set -euo pipefail
tag=${1:?Tag angeben, z. B. v1.7.9}
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
git clone -q --depth 1 --branch "$tag" https://github.com/abrensch/brouter.git "$tmp/src"
for m in brouter-util brouter-codec brouter-expressions brouter-mapaccess brouter-core brouter-server; do
  rm -rf "$here/$m"
  mkdir -p "$here/$m/src/main"
  cp -r "$tmp/src/$m/src/main/java" "$here/$m/src/main/"
done
cp "$tmp/src/LICENSE" "$here/LICENSE"
mkdir -p "$here/misc/profiles2"
cp "$tmp/src/misc/profiles2/lookups.dat" "$here/misc/profiles2/lookups.dat"
commit=$(git -C "$tmp/src" rev-parse --short HEAD)
echo "BRouter $tag ($commit) übernommen. Version in README.md nachtragen."
