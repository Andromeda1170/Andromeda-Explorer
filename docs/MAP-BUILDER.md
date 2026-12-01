# Building the map packages on a separate machine (map-builder)

The offline map packages (base map, trails layer, search, house numbers,
elevation data) take many hours of CPU time and a lot of disk space, so they
are not built on the web server. A second machine (any Linux computer that can
run unattended) builds them and uploads the finished files. The server only
checks and publishes them.

```
Build machine (monthly, no sudo)              Server
──────────────────────────────                ─────────────────────────────────
update <region>.osm.pbf (pyosmium)
cut tiles (osmium, 6 per pass)
per tile: Planetiler, trails, search, elevation
rsync → andromeda-mapup@server:E15_N45/  ──►  /var/lib/andromeda/map-inbox/E15_N45/
rsync → E15_N45.ready.json (last)        ──►  map-import.path starts map-import:
                                                checks size + SHA-256, moves to
                                                maps/, rewrites manifest.json
```

- **No sudo during operation.** The build machine logs in with its own SSH
  key as `andromeda-mapup`. That key can only write into `map-inbox` via rsync
  (rrsync, `restrict`): no shell, no access to other folders. Publishing is
  done by the server itself as `andromeda-maps`.
- **Partial uploads do no harm.** A tile is only published once
  `<TILE>.ready.json` is present and all checksums match. Faulty uploads
  become `<TILE>.failed.json` (with the reason); leftovers older than 3 days
  are removed by the server.
- **Interruptions are not a problem.** The next run skips tiles that were
  already uploaded with the same data state and uploads tiles that were
  built but not yet uploaded.
- **Tiles at the edge of the region:** whatever is not contained in the
  region file comes from the matching Geofabrik extracts of the neighbouring
  regions (downloaded at most monthly).
- Only tiles whose BRouter segment is registered on the server are built
  (`map-builder.py tiles` shows which ones are missing).

To build a few tiles for your own phone without a server, use
`services/map-local.py` instead, see [MAP-LOCAL.md](MAP-LOCAL.md).

## Setup

### Server (once)

The server needs the current code in `/opt/andromeda/app` (see
[SERVER-SETUP.md](SERVER-SETUP.md)). Then:

```bash
sudo /opt/andromeda/app/deploy/setup.sh
sudo systemctl enable --now map-import.path map-import.timer
```

### Build machine (once)

Ubuntu or Debian. Get the repository, then run as a normal user from its
folder:

```bash
./deploy/install-builder.sh
```

The script asks once for the sudo password (packages, `loginctl
enable-linger`). It builds `brouter.jar` from the source in
`third_party/brouter` and the trails layer, creates `~/andromeda-builder/`
with an upload key and a settings file, and at the end prints the command
that authorises the upload key on the server:

```bash
sudo /opt/andromeda/app/deploy/map-upload-key.sh "ssh-ed25519 AAAA… map-builder@<hostname>"
```

Edit `~/andromeda-builder/builder.json` before the first run: at least
`server` and `origin` (your domain) and the region.

The machine must not go to sleep while building:

```bash
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
# Laptops with the lid closed: in /etc/systemd/logind.conf set
#   HandleLidSwitch=ignore  and  HandleLidSwitchExternalPower=ignore
# then: sudo systemctl restart systemd-logind
```

Running `install-builder.sh` again at any time (e.g. after an update)
recompiles the programs and keeps data and settings.

## Operation

All commands on the build machine:

| What | Command |
|---|---|
| Runs monthly on the 2nd at 01:40 | `systemctl --user list-timers` |
| Start now | `systemctl --user start --no-block andromeda-map-builder` |
| Follow the log | `journalctl --user -u andromeda-map-builder -f` |
| Status | `python3 ~/andromeda-builder/app/services/map-builder.py status` |
| Only one tile | `python3 ~/andromeda-builder/app/services/map-builder.py run --tile E15_N45` |
| Rebuild everything | `python3 ~/andromeda-builder/app/services/map-builder.py run --force` |
| Tiles / registration | `python3 ~/andromeda-builder/app/services/map-builder.py tiles` |

On the server, `journalctl -u map-import -n 50` shows what was published.

### Settings (`builder.json`)

| Key | Default | Meaning |
|---|---|---|
| `server`, `upload_user` | `andromeda-explorer.com`, `andromeda-mapup` | upload target |
| `origin` | `https://andromeda-explorer.com` | where segments and `lookups.dat` are fetched |
| `ssh_key` | `~/andromeda-builder/keys/map-upload` | upload key |
| `region`, `region_url`, `region_bbox` | Europe | Geofabrik file and extent (west, south, east, north) |
| `tiles` | `[]` | empty = all tiles of the region that are registered on the server |
| `batch` | `6` | tiles per osmium pass |
| `terrain_days` | `180` | how often elevation data is refreshed |
| `planetiler_heap`, `planetiler_threads` | `10g`, `6` | memory and threads for Planetiler |
| `upload_bwlimit_kbps` | `0` | upload bandwidth limit (0 = none) |

Disk space for Europe: region file about 33 GB (briefly twice that while
updating), intermediate data a few tens of GB, finished packages 40–50 GB.

## What runs automatically on the server

- `brouter-updater`: keeps the registered segments up to date (weekly).
- `map-manifest.path`: rewrites `manifest.json` as soon as segments have been replaced (plus `map-manifest.timer` daily).
- `map-import.path` / `map-import.timer`: publishes uploads from the build machine.
- `map-guard`: throttles mass downloads under `/maps/*` (40 GB per client and 24 h, 240 requests per 10 min; configurable in `/etc/andromeda/andromeda.env` with `ANDROMEDA_MAPGUARD_DAY_GB`, `ANDROMEDA_MAPGUARD_REQ_10MIN`, `ANDROMEDA_MAPGUARD_ALLOW`).

The tiles can also be built on the server itself for testing:
`sudo -u andromeda-maps python3 /opt/andromeda/app/services/map-packager.py build-osm --tile E15_N45`.
