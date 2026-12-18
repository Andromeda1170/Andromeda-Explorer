# Operating a tour host

This document describes the server side of Andromeda-Explorer: the
architecture, the services and their security model, and the installation of
an own instance. It presupposes familiarity with Linux server administration,
systemd, a reverse proxy and DNS. General hardening of the base system (SSH,
firewall, automatic updates) is not covered and should be in place before the
installation.

## Contents

- [Architecture](#architecture)
- [Services](#services)
- [Accounts](#accounts)
- [Publication of uploaded tours](#publication-of-uploaded-tours)
- [Security model](#security-model)
- [Use of OpenStreetMap services](#use-of-openstreetmap-services)
- [Requirements](#requirements)
- [Installation](#installation)
- [Configuration](#configuration)
- [Map data](#map-data)
- [Operation](#operation)
- [Local development](#local-development)
- [Reference](#reference)

---

## Architecture

```
                   ┌──────────────────────────── one Linux server ────────────────────────────┐
                   │                                                                          │
 Browser / App ──▶ │ Caddy :443 ─┬─ /                        static website  /opt/andromeda/www  │
      HTTPS        │             │                                                            │
                   │             ├─ /brouter /profile/*  ─▶ geo-gateway :8080 ─▶ BRouter :17777  │
                   │             │  /nominatim/* /overpass │                 └─▶ Nominatim /      │
                   │             │                         │                     Overpass (cached)│
                   │             ├─ /search /lines         ─▶ tours-api :8081                     │
                   │             │  /thumbnail/* /tourpack/*    reads tours/published            │
                   │             │  /touren/ /sitemap.xml                                        │
                   │             ├─ /account/api/*         ─▶ tours-account :8086 (SQLite)        │
                   │             ├─ /upload                ─▶ tours-upload :8083 ─▶ tours/inbox   │
                   │             │                               tours-sanitizer (no network)    │
                   │             ├─ /admin*                ─▶ tours-admin :8082                   │
                   │             └─ /maps/*   (forward_auth: map-guard :8085)  offline packages   │
                   │                                                                          │
                   │  brouter-updater :8084 keeps the routing segments current                │
                   │  map-import / map-manifest publish uploaded map packages                 │
                   │  site-stats :8091 counts requests from the Caddy access log              │
                   └──────────────────────────────────────────────────────────────────────────┘
```

All services are written in Python using only the standard library and
Pillow. They listen exclusively on `127.0.0.1`, Caddy is the only component
reachable from outside and terminates TLS. Services communicate through the
file system wherever possible. For example, `tours-admin` touches
`tours/published/.changed`, whereupon `tours-api` rebuilds its index. Internal
account checks (`/internal/*`) are accepted only from local callers.

## Services

| Service | Port | Purpose |
|---|---|---|
| geo-gateway | 8080 | Forwards route requests to BRouter through a fair queue: never more concurrent requests than BRouter threads, one slot reserved for short routes, abandoned requests discarded. `POST /profile/prepare` creates a temporary profile copy with validated parameters, removed after 30 minutes. Proxies Nominatim (`/search`, `/reverse`) and Overpass with per-IP limits, global pacing, daily quotas and an SQLite cache. |
| brouter-updater | 8084 | Checks the installed `.rd5` files weekly with `If-Modified-Since`, downloads only changed files, replaces them atomically while BRouter is idle and requests a restart. Registers and removes tiles on request of tours-admin and publishes the list of tiles as `/maps/segments4/index.json`. Local only. |
| tours-api | 8081 | Indexes the published tours and answers searches. Serves tour files, thumbnails, simplified preview lines for map views (`/lines`), static tour pages, the tour list and the sitemap. Read-only access to published tours. |
| tours-account | 8086 | Accounts, sessions and device linking, stored in SQLite. |
| tours-upload | 8083 | Upload for signed-in accounts. Checks only the structure (ZIP, permitted entries, sizes, mimetype, manifest, route) and never decodes an image. Limits: 30 MB per file, 1 GB in the inbox. Assigns the tour ID or confirms ownership in case of an update. |
| tours-sanitizer | none | Runs without network access. Re-serialises every JSON file, checks the Markdown, decodes, rotates, scales and re-encodes every image without metadata. |
| tours-admin | 8082 | Administration: review, publication, rejection, suspension of accounts, rollback over five versions, trash with a retention of 30 days, automatic publication for established accounts, statistics, abuse overview, download of several tours as one ZIP, selection of routing tiles on a map. |
| BRouter | 17777 | Routing engine (Java). |
| map-packager | none | `map-import` verifies and publishes uploaded map packages, `map-manifest` rewrites the catalogue when routing segments change. |
| map-guard | 8085 | Caddy `forward_auth` for `/maps/*`: at most 40 GB per client in 24 hours and 240 requests in 10 minutes. |
| site-stats | 8087, 8091 | Receives the access log of Caddy on 8091 and keeps daily counters (pages, visitors, referring domains, device class, downloads, use of the services) and abuse counters per truncated network (IPv4 /24, IPv6 /48, 14 days). No IP address and no visitor checksum is written to disk. Queries on 8087 for tours-admin. |

## Accounts

An account consists only of a generated name (for example `brave-otter-12`)
and a secret key. There is no email address, no password and no display name.

- The key has 16 characters including a check character and is stored only as
  an scrypt hash.
- Registration is protected by a proof-of-work challenge, a honeypot field and
  a limit of three new accounts per IP address and day.
- Sessions use an `HttpOnly`, `Secure`, `SameSite=Strict` cookie on the
  website and a bearer token in the application. Further devices are linked
  with a short-lived code of eight characters.
- A device signed in with the key alone remains in a probation period of seven
  days.
- Tours of new accounts are reviewed before publication. Accounts with five
  published tours publish directly.

## Publication of uploaded tours

1. `tours-upload` asks `tours-account` whether the session is valid and the
   tour belongs to the account, then stores the file with a job file in
   `tours/inbox/`.
2. `tours-sanitizer` rewrites the content into `tours/staging/<job>/` and
   deletes the original upload.
3. Tours of new accounts await review, tours of established accounts are
   published automatically.
4. `tours-admin` copies the tour read-only into `tours/published/<id>/`,
   retains the previous version and signals the change.
5. `tours-api` updates its index. The tour becomes searchable, receives a
   static page and is listed in the sitemap.

## Security model

The design assumes that the source code is public and known to an attacker.

- **One system user per service.** Each service can write only its own
  directories, enforced by file permissions and by systemd `ReadWritePaths`
  together with `ProtectSystem=strict`.

  | Service | User | May write | Network |
  |---|---|---|---|
  | geo-gateway | andromeda-geo | `geo-cache/`, `brouter/profiles2/` | OSM services |
  | brouter-updater, BRouter | brouter | `brouter/` (updater only) | brouter.de, localhost |
  | tours-api | andromeda-tours | `tours-api/` | localhost |
  | tours-account | andromeda-account | `accounts/` | localhost |
  | tours-upload | andromeda-upload | `tours/inbox/`, `tours/jobs/` | localhost |
  | tours-sanitizer | andromeda-sanitizer | `tours/inbox/`, `jobs/`, `staging/` | none (`PrivateNetwork`) |
  | tours-admin | andromeda-admin | `tours/*` | localhost |
  | map-import, map-guard | andromeda-maps, andromeda-guard | `maps/`, own state | localhost |
  | site-stats | andromeda-stats | `site-stats/` | localhost |

- **systemd hardening** of every unit: `NoNewPrivileges`, empty capability
  set, `PrivateTmp`, `PrivateDevices`, `ProtectHome`, kernel and cgroup
  protection, `RestrictNamespaces`, `SystemCallFilter=@system-service`,
  `MemoryDenyWriteExecute` (except for Java), IP allow lists.
- **Untrusted images are decoded only by the sanitizer**, which has no
  network access, cannot read published tours and runs with memory and CPU
  limits.
- **No secrets in the repository.** Administrator credentials are kept in
  `/etc/andromeda/admin.json`, all data under `/var/lib/andromeda`. The imprint
  (`www/impressum.html`) is excluded as well, a template is provided as
  `impressum.example.html`.
- **Administrator login** with PBKDF2-SHA256 and TOTP, single-use codes, rate
  limits, a strict session cookie and CSRF protection through a required
  header and an origin check.
- **Input validation** with strict whitelists for TourPack entries, IDs, file
  names, BRouter parameters and profile values. Path traversal is excluded by
  construction.
- **TourPack normalisation.** The sanitizer keeps only known fields of
  `manifest.json`, `route.json` and `geometry.geojson` with fixed types and
  limits (`services/tourpack_rules.py`) and recalculates distance, ascent,
  descent and centre from the geometry. Invisible and bidirectional control
  characters are removed from titles and names.
- **Rate limits per client** count IPv4 addresses and IPv6 /64 networks.
- **Internal interfaces** (`/internal/*`) require a direct local connection
  and the shared secret in `/etc/andromeda/internal.key`.
- **Overpass** requests are passed on only if they match the two query forms
  of the website (POI search around a point, objects at a point).
- **Static tour pages** are generated with every value escaped and are served
  with a strict Content-Security-Policy.
- **Rate limits** per client IP, taken from the last `X-Forwarded-For` entry
  set by Caddy.

## Use of OpenStreetMap services

The project relies on community services and follows their usage policies.

- [Nominatim](https://operations.osmfoundation.org/policies/nominatim/): at
  most one request per second in total, an identifying `User-Agent`, a cache
  of 30 days, only `/search` and `/reverse`. The application queries Nominatim
  only on explicit request.
- [Overpass API](https://wiki.openstreetmap.org/wiki/Overpass_API): pacing,
  limits per IP address and globally per day, a cache of seven days. Bulk
  queries are not made.
- Map data for the offline packages is taken exclusively from
  [Geofabrik](https://download.geofabrik.de) extracts.
- Raster tiles on the website are loaded by the browser directly from the
  providers.

Every instance has to set its own contact address in `ANDROMEDA_CONTACT`.

## Requirements

- Ubuntu 24.04 or another systemd distribution with Python 3.10 or newer,
  Pillow and OpenJDK 21.
- Memory: BRouter needs about 1 GB per routing thread. The default of three
  threads and a 3.5 GB heap corresponds to about 6 GB in total, a single
  thread runs with 2 GB.
- Disk space: routing segments occupy 50 to 400 MB per tile, map packages
  considerably more. The same amount should be kept free for updates.
- A domain whose DNS records point to the server, ports 80 and 443 open.

## Installation

The repository is cloned as root to `/opt/andromeda/app`, so that no service
can modify its own code:

```bash
sudo git clone https://github.com/Andromeda1170/Andromeda-Explorer.git /opt/andromeda/app
sudo /opt/andromeda/app/deploy/setup.sh
```

`setup.sh` is idempotent and can be repeated at any time. It installs missing
packages (`python3-pil`, `python3-qrcode`, OpenJDK, `osmium-tool`, `pmtiles`),
creates one system user per service and the shared groups
`andromeda-pipeline` and `andromeda-internal`, the shared secret
`/etc/andromeda/internal.key`, creates the directories under `/var/lib/andromeda` with
their owners and modes, creates `/etc/andromeda/andromeda.env` from the
template, creates `/opt/andromeda/www` owned by the invoking user, compiles
BRouter from `third_party/brouter/` and the trails tool from
`services/trails/`, and installs the systemd units. It does not start any
service. Warnings about a missing `lookups.dat` and `admin.json` are expected
at this stage.

**BRouter profiles.** The standard profiles and `lookups.dat` are taken from
the [BRouter release](https://github.com/abrensch/brouter/releases) matching
the version in `third_party/brouter/` (currently 1.7.9). The content of its
`profiles2` directory is copied to `/var/lib/andromeda/brouter/profiles2/`,
after which `setup.sh` is run again to correct the owners. `lookups.dat` and
the segment files must share the same format version. If BRouter reports
`lookup version mismatch`, a current `lookups.dat` from `misc/profiles2` of
the BRouter repository is required.

**Administrator login.** `deploy/admin-init.sh` asks for a password of at
least twelve characters, displays a TOTP secret as a QR code and writes
`/etc/andromeda/admin.json`. The argument `password` changes only the password,
`--force` creates both anew. TOTP requires a synchronised system clock.

**Website.** The content of `www/` is copied to `/opt/andromeda/www`, which
belongs to the administrating user and can therefore be updated with rsync
without root privileges. The imprint is created from
`impressum.example.html`. Domain-specific texts (legal notes, canonical links)
have to be adapted, a `robots.txt` referring to `/sitemap.xml` is advisable.

**Caddy.** `deploy/Caddyfile` contains the complete configuration for the
domain `andromeda-explorer.com`, which has to be replaced. The services expect
the full request path, so `handle` is used throughout, not `handle_path`.

| Path | Target |
|---|---|
| `/brouter`, `/profile/*`, `/nominatim/*`, `/overpass` | geo-gateway |
| `/search`, `/lines`, `/thumbnail/*`, `/tourpack/*`, `/touren`, `/touren/*`, `/sitemap.xml` | tours-api |
| `/account/api/*` | tours-account |
| `/upload` (at most 31 MB) | tours-upload |
| `/admin*` (at most 106 MB) | tours-admin |
| `/maps/*` | offline map packages, checked by map-guard |
| all other paths | static files from `/opt/andromeda/www` |

**Start.**

```bash
sudo systemctl enable --now brouter brouter-restart.path geo-gateway brouter-updater \
     tours-api tours-account tours-upload tours-sanitizer tours-admin map-guard \
     site-stats andromeda-backup.timer
```

## Configuration

Settings are read from `/etc/andromeda/andromeda.env`
(template: [`deploy/andromeda.env.example`](../deploy/andromeda.env.example)).
The file contains no secrets.

| Variable | Default | Meaning |
|---|---|---|
| `ANDROMEDA_ORIGIN` | `https://andromeda-explorer.com` | public URL, used for CORS and for links in generated pages and the sitemap |
| `ANDROMEDA_CONTACT` | project address | contact in the `User-Agent` towards Nominatim and Overpass, to be changed for every instance |
| `ANDROMEDA_DATA` | `/var/lib/andromeda` | data directory |
| `ANDROMEDA_CONFIG_DIR` | `/etc/andromeda` | directory of `admin.json` |
| `ANDROMEDA_TRUST_PROXY` | `1` | client IP taken from `X-Forwarded-For` |
| `ANDROMEDA_BROUTER_THREADS` | `3` | concurrent BRouter calculations, must match `brouter.service` |
| `ANDROMEDA_MAPGUARD_DAY_GB`, `ANDROMEDA_MAPGUARD_REQ_10MIN` | `40`, `240` | download limits for map packages |

Memory and thread count of BRouter are changed with a systemd override of
`brouter.service` (`ExecStart` with different `-Xmx` and thread arguments)
together with `ANDROMEDA_BROUTER_THREADS`. Requests beyond the thread count
wait in the queue of geo-gateway.

## Map data

**Routing segments** for the server are registered individually and are kept
current by brouter-updater from then on:

```bash
python3 /opt/andromeda/app/services/brouter-updater.py register E15_N45
python3 /opt/andromeda/app/services/brouter-updater.py unregister E15_N45
python3 /opt/andromeda/app/services/brouter-updater.py status
```

The same is possible on the map in the admin tab "Karten". Removed files are
moved to `brouter/segments4_backup/`. The restart of BRouter also starts
`map-manifest`, which deletes the map packages of removed tiles and rewrites
the catalogue. The map builder reads `/maps/segments4/index.json` to learn
which tiles to build.

After replacing files, the updater writes `brouter/restart-request`, the path
unit `brouter-restart.path` then restarts BRouter at most four times per hour.

**Map packages for the application** are built on a separate machine and
transferred through a restricted rsync account. The server checks size and
SHA-256, publishes the files under `/maps/` and rewrites the catalogue
`manifest.json`. The procedure is described in
[MAP-BUILDER.md](MAP-BUILDER.md). Building on the server itself
(`map-packager.py build-osm --tile E15_N45`) is possible but requires
considerably more memory and time.

## Operation

**Updating the code**

```bash
sudo git -C /opt/andromeda/app pull
sudo /opt/andromeda/app/deploy/setup.sh
sudo systemctl restart geo-gateway brouter-updater tours-api tours-account tours-upload tours-sanitizer tours-admin
rsync -a /opt/andromeda/app/www/ /opt/andromeda/www/
```

`setup.sh` rebuilds BRouter and the trails tool when their sources have
changed. After changes to the navigator or the viewer, `CACHE_NAME` in
`www/tourpack-nav-sw.js` has to be increased, otherwise installed clients keep
the previous files. `third_party/brouter/update.sh <tag>` replaces the BRouter
source with another release, the application has to be rebuilt in that case
as well.

**Tours** are managed in `/admin/`. Published tours are plain directories in
`/var/lib/andromeda/tours/published/<id>/`. tours-api detects changes within
ten minutes, immediately after touching `tours/published/.changed`. Deleting
the content of `/var/lib/andromeda/tours-api` while the service is stopped
causes index, thumbnails and pages to be rebuilt.

**Backups.** Only the administrator login (`/etc/andromeda/`), the published
tours (`/var/lib/andromeda/tours/published/`), the replaced versions, the
accounts (`/var/lib/andromeda/accounts/`) and the statistics are
irreplaceable. Indexes, thumbnails, caches and segments are recreated
automatically. `andromeda-backup.timer` runs `deploy/backup.sh` every night:
snapshots in `/var/backups/andromeda/<date>/` with hard links to the previous
snapshot for unchanged files, consistent SQLite copies, `andromeda.env` and
the Caddyfile. 14 daily snapshots and the first snapshot of each of the last
12 months are kept. The snapshots are on the same disk, a copy to another
machine is made with

```bash
rsync -aH --delete <user>@<server>:/var/backups/andromeda/ <local directory>/
```

with an account that may read `/var/backups/andromeda` (root only by
default). After a restore, `setup.sh` corrects owners and modes.

**Access log and statistics.** Caddy writes the access log with truncated
addresses to `/var/log/caddy/andromeda-access.log` (14 days) and sends the same
lines to site-stats. Thresholds for abuse hints can be overridden in
`/etc/andromeda/site-stats.json` (root, mode 644), for example
`{"notfound": {"n": 50}, "limit": {"n": 30}}`. The access log port 8091 accepts
lines from every local process, a local account could therefore distort the
counters but not read anything. `caddy validate` has to run as user `caddy`,
otherwise it creates the log file owned by root and the following reload
fails.

**Diagnosis.** Most faults are visible in `journalctl -u <service>`.
"Permission denied" usually indicates lost ownership and is corrected by
`setup.sh`. HTTP 502 on route requests means that BRouter is not running or
has no segment for the area, HTTP 503 that the queue is full. If BRouter fails
with "bad system call", the installed Java version uses system calls outside
the filter, an override with an empty `SystemCallFilter=` resolves this.
Tours with an invalid `manifest.json` or `route.json` are skipped by tours-api
with a log entry.

## Local development

The website recognises `localhost` and `file://` and then addresses the
services directly:

```bash
cd www && python3 -m http.server 8000

export ANDROMEDA_DATA=/tmp/andromeda-data ANDROMEDA_ORIGIN=http://localhost:8000
python3 services/tours-api.py
python3 services/tours-account.py
python3 services/geo-gateway.py      # requires BRouter on 127.0.0.1:17777 for routing
```

## Reference

### Directories

| Path | Owner : group | Mode | Written by | Read by |
|---|---|---|---|---|
| `/opt/andromeda/app` | root : root | 755 | git (root) | all services |
| `/opt/andromeda/www` | administrating user | 755 | rsync | Caddy |
| `/etc/andromeda/andromeda.env` | root : root | 644 | | all services |
| `/etc/andromeda/admin.json` | root : andromeda-admin | 640 | admin-init.sh | tours-admin |
| `/etc/andromeda/internal.key` | root : andromeda-internal | 640 | setup.sh | tours-account, tours-upload, tours-admin, tours-api, site-stats |
| `/var/lib/andromeda/tours/inbox`, `jobs` | andromeda-upload : andromeda-pipeline | 2770 | upload, sanitizer, admin | sanitizer, admin |
| `/var/lib/andromeda/tours/staging` | andromeda-sanitizer : andromeda-pipeline | 2770 | sanitizer, admin | admin |
| `/var/lib/andromeda/tours/published` | andromeda-admin : andromeda-tours | 2750 | admin | tours-api |
| `/var/lib/andromeda/tours-api` | andromeda-tours | 750 | tours-api | |
| `/var/lib/andromeda/geo-cache` | andromeda-geo | 750 | geo-gateway | |
| `/var/lib/andromeda/site-stats` | andromeda-stats | 700 | site-stats | |
| `/var/backups/andromeda` | root | 700 | backup.sh | |
| `/var/lib/andromeda/brouter` | brouter | 755 | brouter-updater | BRouter |
| `/var/lib/andromeda/brouter/profiles2` | andromeda-geo : brouter | 2750 | geo-gateway | BRouter |

The setgid bit (`2770`, `2750`) ensures that new files inherit the group of
the directory and remain readable for the next service in the chain.

### Ports (all on 127.0.0.1)

| Port | Service |
|---|---|
| 8080 | geo-gateway |
| 8081 | tours-api |
| 8082 | tours-admin |
| 8083 | tours-upload |
| 8084 | brouter-updater (not exposed) |
| 8085 | map-guard (Caddy forward_auth only) |
| 8086 | tours-account |
| 8087 | site-stats (queries) |
| 8091 | site-stats (access log from Caddy) |
| 17777 | BRouter |
