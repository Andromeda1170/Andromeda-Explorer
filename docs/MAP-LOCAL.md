# Building map tiles on a personal computer

The application obtains its offline maps from a server in tiles of 5 × 5
degrees. For areas not offered by any server, the script
`services/map-local.py` produces the same files on an ordinary computer. The
files are then copied to the phone and added in the application. No server,
account or prior experience with map data is required. This guide describes
every step.

## Contents

1. [Overview](#1-overview)
2. [Requirements](#2-requirements)
3. [Preparing the computer](#3-preparing-the-computer)
4. [Determining the tiles](#4-determining-the-tiles)
5. [Building](#5-building)
6. [Transferring the files to the phone](#6-transferring-the-files-to-the-phone)
7. [Adding the files in the application](#7-adding-the-files-in-the-application)
8. [Updating, removing, cleaning up](#8-updating-removing-cleaning-up)
9. [Problems](#9-problems)

---

## 1. Overview

A tile consists of up to six files:

| File | Content | Required for |
|---|---|---|
| `W75_N40.rd5` | routing segment, downloaded from brouter.de | route planning, navigation |
| `W75_N40.map.pmtiles` | base map | map display |
| `W75_N40.terrain.pmtiles` | elevation model | hillshading, contour lines, elevation profiles |
| `W75_N40.trails.pmtiles` | trails layer: SAC scale, waymarked routes, points of interest | trails and symbols on the map |
| `W75_N40.search.tsv.gz` | search index | offline search |
| `W75_N40.addr.bin` | house numbers | address search |

Each file can be used independently. The routing segment alone is sufficient
for planning and navigation, the base map alone for map display.

The map data originates from [OpenStreetMap](https://www.openstreetmap.org/copyright)
and is obtained as extracts from [Geofabrik](https://download.geofabrik.de),
the elevation data from [Mapterhorn](https://mapterhorn.com). Both services
are provided free of charge, so only tiles that are actually needed should be
built.

The procedure in brief: install the tools once, select the tiles, start the
build, copy the result to the phone, add the files in the application.

## 2. Requirements

- **Operating system:** Linux, preferably Ubuntu or Debian. On Windows, the
  Windows Subsystem for Linux (WSL) with Ubuntu is suitable, see below. macOS
  is not supported.
- **Memory:** at least 8 GB RAM, 16 GB recommended.
- **Disk space:** about three times the size of the largest Geofabrik extract
  involved, plus 2 GB per tile. A finished tile in a densely mapped area
  occupies 0.5 to 2 GB. The size of each extract is listed on
  [download.geofabrik.de](https://download.geofabrik.de).
- **Internet connection:** the first build additionally downloads coastline
  and Natural Earth data for the base map (about 1 GB, once).
- **Time:** about 15 minutes for a rural tile, several hours for a tile with a
  large city or a large country extract.

**Windows.** WSL is installed by opening *PowerShell* as administrator and
entering `wsl --install`. After a restart, *Ubuntu* appears in the start menu.
On first launch it asks for a user name and a password for the Linux system.
All further commands in this guide are entered in this Ubuntu window. The
Windows drives are accessible there under `/mnt/c/`, `/mnt/d/` and so on.

## 3. Preparing the computer

All commands are entered in a terminal (on Ubuntu: *Terminal* in the
applications menu, or the key combination Ctrl+Alt+T). A command is entered
line by line and confirmed with Enter. Lines beginning with `#` are comments
and need not be entered.

**Install git**, the program used to download the project:

```bash
sudo apt update
sudo apt install -y git
```

`sudo` executes a command with administrator privileges and asks for the
password of the user account. The input is not displayed while typing.

**Download the project** into a folder `Andromeda-Explorer` in the home
directory and change into it:

```bash
cd ~
git clone https://github.com/Andromeda1170/Andromeda-Explorer.git
cd Andromeda-Explorer
```

**Install the tools:**

```bash
./deploy/install-builder.sh --tools-only
```

The script is started without `sudo`. It asks once for the password in order
to install the packages `osmium-tool`, `openjdk-21-jdk-headless`, `maven`,
`curl` and `unzip`, then compiles BRouter, the trails tool, the base map
builder and `pmtiles` into the folder `~/andromeda-builder/`. This takes
several minutes. Nothing remains running in the background and no keys are
created. The step is complete when the terminal accepts input again without
an error message.

Every subsequent command in this guide is executed from the project folder.
After reopening the terminal, the folder is entered again with
`cd ~/Andromeda-Explorer`.

## 4. Determining the tiles

A tile is named after its south-west corner in multiples of five degrees:
`E` or `W` for the longitude, `N` or `S` for the latitude.

| Tile | Extent | Contains for example |
|---|---|---|
| `W75_N40` | 75° W to 70° W, 40° N to 45° N | New York, Boston |
| `W125_N45` | 125° W to 120° W, 45° N to 50° N | Seattle, Portland |
| `W75_S15` | 75° W to 70° W, 15° S to 10° S | Cusco, Machu Picchu |
| `E85_N25` | 85° E to 90° E, 25° N to 30° N | Kathmandu, Mount Everest |
| `E135_N35` | 135° E to 140° E, 35° N to 40° N | Tokyo, Japanese Alps |

The names need not be determined manually. The simplest method is a map in
the browser:

```bash
python3 services/map-local.py pick
```

A page with a world map and a 5° grid opens. A click selects a tile, a second
click deselects it. The button *Build selected tiles* starts the build, which
then continues in the terminal.

Alternatively, tiles can be specified in the command:

```bash
# tile containing a point (latitude,longitude), --at can be repeated
python3 services/map-local.py build --at 40.71,-74.01 --at 42.36,-71.06

# tiles by name
python3 services/map-local.py build W75_N40 W80_N40

# all tiles touching a rectangle (west,south,east,north)
python3 services/map-local.py build --bbox -80,38,-70,45
```

Coordinates of a place can be read, for example, from the address bar of
openstreetmap.org after zooming to the place. The command `list` instead of
`build` only displays the tiles and downloads concerned without building
anything.

## 5. Building

Before downloading, the script lists the tiles, the Geofabrik extracts to be
used and the download size, and asks for confirmation with `y`. Tiles without
a routing segment (open sea) are skipped. Progress is displayed in the
terminal. The terminal must remain open until the build has finished, and the
computer must not go into standby.

Options:

| Option | Effect |
|---|---|
| `--out FOLDER` | output folder, default `./andromeda-tiles` |
| `--no-terrain` | no elevation data, hence no hillshading, contour lines or elevation profiles, but faster and smaller |
| `--yes` | no confirmation before downloading |

The result is one folder per tile in the project folder:

```
andromeda-tiles/
  lookups.dat            BRouter tag table, normally not required (see section 7)
  W75_N40/
    W75_N40.rd5
    W75_N40.map.pmtiles
    W75_N40.terrain.pmtiles
    W75_N40.trails.pmtiles
    W75_N40.search.tsv.gz
    W75_N40.addr.bin
```

In WSL, the folder is visible in the Windows Explorer under
`\\wsl$\Ubuntu\home\<user name>\Andromeda-Explorer\andromeda-tiles`, or it
can be copied to a Windows drive, for example with
`cp -r andromeda-tiles /mnt/c/Users/<user name>/Desktop/`.

If one tile fails, the remaining tiles are built nonetheless. The log files
are stored in `~/andromeda-builder/logs/`.

## 6. Transferring the files to the phone

The files must keep their names, since the application recognises tile and
type from the file name. Possible routes:

- **USB cable:** connect the phone, select *File transfer* in the USB
  notification on the phone, and copy the files into the folder `Download` of
  the phone using the file manager of the computer.
- **adb** (with USB debugging enabled on the phone):
  `adb push andromeda-tiles/W75_N40/. /sdcard/Download/W75_N40/`
- **Synchronisation or cloud services** or a network share. Messengers and
  email are generally unsuitable because of the file sizes.

## 7. Adding the files in the application

1. Open **More → Settings → Advanced → Custom map segments**.
2. Select **Add file …** and choose one of the files, for example
   `W75_N40.rd5`. The application copies it into its own storage.
3. Repeat for the remaining files of the tile. The list indicates which
   components of each tile are present.

The application already contains the table `lookups.dat` required by the
routing segments. The copy in the output folder only needs to be added in the
same way if planning fails with a message concerning `lookups.dat` or the
lookup version. This occurs only when brouter.de changes the segment format.

After adding, the tile behaves like a downloaded one: map, search, planning
and navigation operate without a network connection. The copies in the
`Download` folder of the phone can then be deleted.

## 8. Updating, removing, cleaning up

- **Updating:** build the tile again and add the new files. The application
  replaces the previous ones. The routing segments on brouter.de are renewed
  weekly, the Geofabrik extracts daily. A rebuild every few months is usually
  sufficient.
- **Removing:** select the tile in the list under *Custom map segments* and
  delete it.
- If a server later offers the same tile and it is downloaded under *Offline
  maps*, the official files replace the self-built ones.
- **Downloads** are kept in `~/andromeda-builder/osm-local/` for seven days,
  so that neighbouring tiles from the same extract are built without a new
  download. The space is released with

  ```bash
  rm -rf ~/andromeda-builder/osm-local ~/andromeda-builder/work-local ~/andromeda-builder/local-data
  ```

- **Updating the tools** after a new version of the project:

  ```bash
  cd ~/Andromeda-Explorer
  git pull
  ./deploy/install-builder.sh --tools-only
  ```

## 9. Problems

- **`Permission denied` when starting `install-builder.sh`:** the command was
  not executed from the project folder, or the file lost its executable flag.
  `bash deploy/install-builder.sh --tools-only` works in either case.
- **The build aborts with `OutOfMemoryError` or the computer becomes
  unresponsive:** too little memory for the extract concerned. Closing other
  programs or setting up a swap file usually helps. In WSL, the memory
  available to Linux is limited by default and can be raised in the file
  `.wslconfig` in the Windows user folder.
- **`No space left on device`:** insufficient disk space, see section 2.
- **The `pick` page does not open:** the terminal prints an address beginning
  with `http://127.0.0.1`, which can be opened manually in the browser.

Map data © OpenStreetMap contributors, licensed under the
[ODbL](https://www.openstreetmap.org/copyright). The attribution has to be
retained when the files are passed on. Providing tiles for many users is done
with the map builder of a server, see [MAP-BUILDER.md](MAP-BUILDER.md).
