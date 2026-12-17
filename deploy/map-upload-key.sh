#!/usr/bin/env bash
# =============================================================================
# map-upload-key.sh — SSH-Schlüssel des Kartenbau-Rechners zulassen
# =============================================================================
#     sudo /opt/andromeda/app/deploy/map-upload-key.sh "ssh-ed25519 AAAA… map-builder"
#
# Der Schlüssel darf danach nur eines: per rsync in
# /var/lib/andromeda/map-inbox schreiben (rrsync). Keine Shell, keine
# Weiterleitungen, kein Lesen anderer Ordner. Ersetzt einen früheren Schlüssel.
# Freigeschaltet werden die Kacheln vom Server selbst (map-import.path)
# erst nach Prüfung von Größe und SHA-256.
# =============================================================================
set -euo pipefail
DATA=/var/lib/andromeda
INBOX=$DATA/map-inbox
KEYS=$DATA/map-upload/.ssh/authorized_keys

[[ $EUID -eq 0 ]] || { echo "Bitte als root ausführen (sudo)."; exit 1; }
KEY=${1:-}
[[ $KEY =~ ^ssh-(ed25519|rsa)\ [A-Za-z0-9+/=]+(\ .*)?$ ]] || {
  echo "Aufruf: $0 \"ssh-ed25519 AAAA… kommentar\" (Inhalt von map-upload.pub)"; exit 1; }
id andromeda-mapup >/dev/null 2>&1 || { echo "Konto andromeda-mapup fehlt — zuerst deploy/setup.sh"; exit 1; }

RRSYNC=$(command -v rrsync || true)
[[ -n $RRSYNC ]] || [[ ! -f /usr/share/doc/rsync/scripts/rrsync ]] || RRSYNC=/usr/share/doc/rsync/scripts/rrsync
[[ -n $RRSYNC ]] || { apt-get install -y -q rsync >/dev/null; RRSYNC=$(command -v rrsync || true); }
[[ -n $RRSYNC ]] || { echo "rrsync nicht gefunden (Paket rsync)"; exit 1; }

install -d -o root -g andromeda-mapup -m 0750 "$(dirname "$KEYS")"
printf 'command="%s %s",restrict %s\n' "$RRSYNC" "$INBOX" "$KEY" > "$KEYS.tmp"
chown root:andromeda-mapup "$KEYS.tmp"; chmod 0640 "$KEYS.tmp"
mv "$KEYS.tmp" "$KEYS"
echo "Schlüssel eingetragen: $KEYS"
echo "Erlaubt: nur rsync nach $INBOX ($RRSYNC)."

# sshd mit AllowUsers/AllowGroups: Konto muss dort stehen
if sshd -T 2>/dev/null | grep -qiE '^(allowusers|allowgroups) '; then
  if ! sshd -T 2>/dev/null | grep -iE '^(allowusers|allowgroups) ' | grep -qw 'andromeda-mapup'; then
    echo "!! sshd erlaubt nur bestimmte Konten (AllowUsers/AllowGroups) —"
    echo "   andromeda-mapup in /etc/ssh/sshd_config ergänzen und: sudo systemctl reload ssh"
  fi
fi
