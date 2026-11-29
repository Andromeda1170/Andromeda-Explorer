# Building the maps on a separate machine (map-builder)

The map packages (base map, trails layer, search, house numbers, elevation
data) are no longer built on the server but on a machine at home. The server
only receives the finished files, checks them and publishes them.

```
Laptop (monthly, no sudo)                     Server
──────────────────────────────                ─────────────────────────────────
update europe.osm.pbf (pyosmium)
cut tiles (osmium, 6 per pass)
per tile: Planetiler, trails, search, elevation
rsync → andromeda-mapup@server:E15_N45/  ──►  /var/lib/andromeda/map-inbox/E15_N45/
rsync → E15_N45.ready.json (last)        ──►  map-import.path starts map-import:
                                                checks size + SHA-256, moves to
                                                maps/, rewrites manifest.json
```

- **No sudo during operation.** The laptop logs in with its own SSH key as
  `andromeda-mapup`. That key can only write into `map-inbox` via rsync
  (rrsync, `restrict`): no shell, no access to other folders. Publishing is
  done by the server itself as `andromeda-maps`.
- **Partial uploads do no harm.** A tile is only published once
  `<TILE>.ready.json` is present and all checksums match. Faulty uploads
  become `<TILE>.failed.json` (with the reason); leftovers older than 3 days
  are removed by the server.
- **Interruptions are not a problem.** The next run skips tiles that were
  already uploaded with the same data state and uploads tiles that were
  built but not yet uploaded.
- **Tiles at the edge of the region** (Mediterranean coast, border to Asia):
  whatever is not contained in the Europe file comes from the matching
  Geofabrik extracts of the neighbouring regions (downloaded at most monthly).
- Only tiles whose BRouter segment is registered on the server are built
  (`map-builder.py tiles` shows which ones are missing).

## Setup

### Server (once)

```bash
sudo rsync -a ~/andromeda-services/ /opt/andromeda/app/services/
sudo /opt/andromeda/app/deploy/setup.sh
sudo systemctl enable --now map-import.path map-import.timer
```

### Laptop (once)

Ubuntu/Debian. Unpack the project, then run as a normal user:

```bash
./deploy/install-builder.sh
```

The script asks once for the sudo password (packages, `loginctl
enable-linger`). It builds `brouter.jar` from the source in
`third_party/brouter` and the trails layer, and at the end prints the command
that authorises the upload key on the server:

```bash
sudo /opt/andromeda/app/deploy/map-upload-key.sh "ssh-ed25519 AAAA… map-builder@laptop"
```

The laptop must not go to sleep (otherwise the build does not run):

```bash
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
# Lid closed: in /etc/systemd/logind.conf set  HandleLidSwitch=ignore  and
#             HandleLidSwitchExternalPower=ignore, then: sudo systemctl restart systemd-logind
```

Running `install-builder.sh` again at any time (e.g. after an update)
recompiles the programs and keeps data and settings.

## Operation

| What | Command (on the laptop) |
|---|---|
| Runs monthly on the 2nd at 01:40 | `systemctl --user list-timers` |
| Start now | `systemctl --user start --no-block andromeda-map-builder` |
| Follow the log | `journalctl --user -u andromeda-map-builder -f` |
| Status | `python3 ~/andromeda-builder/app/services/map-builder.py status` |
| Only one tile | `python3 ~/andromeda-builder/app/services/map-builder.py run --tile E15_N45` |
| Tiles / registration | `python3 ~/andromeda-builder/app/services/map-builder.py tiles` |

On the server, `journalctl -u map-import -n 50` shows what was published.

Settings: `~/andromeda-builder/builder.json` (region, tiles, Planetiler
memory, upload bandwidth limit `upload_bwlimit_kbps`).

Disk space on the laptop: Europe file ~33 GB (briefly twice that while
updating), intermediate data a few tens of GB, finished packages ~40–50 GB.

## What runs automatically on the server

- `brouter-updater`: keeps the registered segments up to date (weekly).
- `map-manifest.path`: rewrites `manifest.json` as soon as segments have been replaced (plus `map-manifest.timer` daily).
- `map-import.path` / `map-import.timer`: publishes uploads from the laptop.
- `map-guard`: throttles mass downloads under `/maps/*` (40 GB per client and 24 h, 240 requests per 10 min; configurable in `/etc/andromeda/andromeda.env` with `ANDROMEDA_MAPGUARD_DAY_GB`, `ANDROMEDA_MAPGUARD_REQ_10MIN`, `ANDROMEDA_MAPGUARD_ALLOW`).

The former weekly map build on the server (`map-packager.timer`) is disabled. It can still be run by hand:
`sudo -u andromeda-maps python3 /opt/andromeda/app/services/map-packager.py build-osm --tile E15_N45` or `sudo systemctl start map-packager`.
