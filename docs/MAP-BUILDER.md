# Building the map packages for a server

The map packages of a tour host (base map, trails layer, search index, house
numbers, elevation data) require many hours of computing time and
considerable disk space. They are therefore not built on the web server but
on a separate Linux machine, which uploads the finished files. The server
only verifies and publishes them. Building individual tiles for personal use
without a server is described in [MAP-LOCAL.md](MAP-LOCAL.md).

```
Build machine (monthly, no root)              Server
──────────────────────────────                ─────────────────────────────────
update <region>.osm.pbf (pyosmium)
cut tiles (osmium, 6 per pass)
per tile: Planetiler, trails, search, elevation
rsync → andromeda-mapup@server:E15_N45/  ──►  /var/lib/andromeda/map-inbox/E15_N45/
rsync → E15_N45.ready.json (last)        ──►  map-import.path starts map-import:
                                                checks size and SHA-256, moves to
                                                maps/, rewrites manifest.json
```

- **No root privileges in operation.** The build machine logs in with its own
  SSH key as `andromeda-mapup`. The key permits only rsync writes into
  `map-inbox` (rrsync, `restrict`), without shell and without access to other
  directories. Publication is performed by the server as `andromeda-maps`.
- **Incomplete uploads are harmless.** A tile is published only once
  `<TILE>.ready.json` is present and all checksums match. Faulty uploads are
  marked as `<TILE>.failed.json` with the reason, leftovers older than three
  days are removed.
- **Interruptions** are resumed: the next run skips tiles already uploaded
  with the same data state and uploads tiles built but not yet transferred.
- **Tiles at the border of the region** are completed from the Geofabrik
  extracts of the neighbouring regions, downloaded at most once a month.
- Only tiles whose routing segment is registered on the server are built.
  The list comes from `/maps/segments4/index.json` (one request per run).
  Tiles are registered on the map in the admin tab "Karten",
  `map-builder.py tiles` lists missing registrations.

## Setup

**Server.** With the current code in `/opt/andromeda/app` (see
[SERVER-SETUP.md](SERVER-SETUP.md)):

```bash
sudo /opt/andromeda/app/deploy/setup.sh
sudo systemctl enable --now map-import.path map-import.timer
```

**Build machine** (Ubuntu or Debian), from the repository folder as an
ordinary user:

```bash
./deploy/install-builder.sh
```

The script asks once for the administrator password (packages, `loginctl
enable-linger`), compiles BRouter and the trails tool, creates
`~/andromeda-builder/` with an upload key and a settings file, and finally
prints the command that authorises the key on the server:

```bash
sudo /opt/andromeda/app/deploy/map-upload-key.sh "ssh-ed25519 AAAA… map-builder@<hostname>"
```

Before the first run, at least `server`, `origin` and the region have to be
set in `~/andromeda-builder/builder.json`. The machine must not enter standby
during a build (masking `sleep.target` and related targets, and on laptops
`HandleLidSwitch=ignore` in `logind.conf`). Repeating `install-builder.sh`
after an update recompiles the programs and keeps data and settings.

## Operation

| Purpose | Command on the build machine |
|---|---|
| schedule (monthly on the 2nd at 01:40) | `systemctl --user list-timers` |
| start immediately | `systemctl --user start --no-block andromeda-map-builder` |
| follow the log | `journalctl --user -u andromeda-map-builder -f` |
| status | `python3 ~/andromeda-builder/app/services/map-builder.py status` |
| single tile | `python3 ~/andromeda-builder/app/services/map-builder.py run --tile E15_N45` |
| rebuild all | `python3 ~/andromeda-builder/app/services/map-builder.py run --force` |
| tiles and registration | `python3 ~/andromeda-builder/app/services/map-builder.py tiles` |

On the server, `journalctl -u map-import` shows the published tiles.

### Settings (`builder.json`)

| Key | Default | Meaning |
|---|---|---|
| `server`, `upload_user` | `andromeda-explorer.com`, `andromeda-mapup` | upload target |
| `origin` | `https://andromeda-explorer.com` | source of segments and `lookups.dat` |
| `ssh_key` | `~/andromeda-builder/keys/map-upload` | upload key |
| `region`, `region_url`, `region_bbox` | Europe | Geofabrik file and extent (west, south, east, north) |
| `tiles` | `[]` | empty: all registered tiles of the region |
| `batch` | `6` | tiles per osmium pass |
| `terrain_days` | `180` | renewal interval of the elevation data |
| `planetiler_heap`, `planetiler_threads` | `10g`, `6` | memory and threads for Planetiler |
| `upload_bwlimit_kbps` | `0` | upload bandwidth limit, 0 for none |

Disk space for Europe: about 33 GB for the region file (twice as much during
the update), several tens of GB of intermediate data, 40 to 50 GB of finished
packages.

## Automatic processes on the server

- `brouter-updater` keeps the registered segments current (weekly).
- `map-manifest.path` rewrites `manifest.json` after segments have been
  replaced, `map-manifest.timer` additionally once a day.
- `map-import.path` and `map-import.timer` publish uploads of the build
  machine.
- `map-guard` limits bulk downloads under `/maps/*` (configurable with
  `ANDROMEDA_MAPGUARD_DAY_GB`, `ANDROMEDA_MAPGUARD_REQ_10MIN` and
  `ANDROMEDA_MAPGUARD_ALLOW`).
