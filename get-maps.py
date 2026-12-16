#!/usr/bin/env python3
"""Downloads US state maps for Shot Map, with the base style, fonts and icons they're drawn with, then writes
the map-pictures service's settings (map-pictures.py).
Copyright 2026 Lono Collective. Licensed under Apache-2.0.

The maps are Project N.O.M.A.D.'s state extracts of the Protomaps basemap (OpenStreetMap data, ODbL), listed in
N.O.M.A.D.'s map collections. Through Docker (nothing else to install):

    docker compose run --rm get-maps --list            # the states and their sizes
    docker compose run --rm get-maps oklahoma texas    # download these states
    docker compose run --rm get-maps all               # every state (about 16 GB)
    docker compose run --rm get-maps                   # only rewrite the settings from the maps already here

Then: docker compose restart map-pictures. A state already downloaded is skipped; a newer month of it replaces
the old file. Files go to data/maps (DATA_DIR/maps inside Docker).

Each run also makes the world map (world.pmtiles), if it isn't here yet: the whole Earth at low detail, drawn
under the states. Protomaps' pmtiles tool cuts it out of their newest planet build.
"""
import hashlib
import json
import os
import platform
import re
import subprocess
import sys
import tarfile
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.environ.get("DATA_DIR") or os.path.join(HERE, "data")
MAPS = os.path.join(DATA, "maps")
LIST_URL = os.environ.get("NOMAD_MAPS_LIST",
                          "https://raw.githubusercontent.com/Crosstalk-Solutions/project-nomad/main/collections/maps.json")
BASE_ASSETS_URL = "https://raw.githubusercontent.com/Crosstalk-Solutions/project-nomad-maps/master/base-assets.tar.gz"
# The world map, under the states: zoom 0-5 of Protomaps' newest planet build (about 15 MB), cut out with
# Protomaps' pmtiles tool, as N.O.M.A.D.'s Command Center makes its world.pmtiles.
PROTOMAPS_BUILDS = "https://build-metadata.protomaps.dev/builds.json"
PROTOMAPS_BUILD_BASE = "https://build.protomaps.com"
WORLD_FILE = "world.pmtiles"
WORLD_MAX_ZOOM = 5
# The pmtiles tool (BSD-3-Clause), pinned, checked against GitHub's checksums for the release.
PMTILES_VERSION = "1.31.2"
PMTILES_SHA256 = {
    "x86_64": "3ed7dbf4ec2e6dfe5e25b6f70d1ffc932729f93c86db353bf514dd71010a312f",
    "aarch64": "f8bd47e7ea866863489cad588fbaf2f31f42e5821f7a03f009b3769f05801cb1",
}
UA = {"User-Agent": "shot-map/0.1"}
MONTH = re.compile(r"^(?P<name>.+?)_\d{4}-\d{2}\.pmtiles$")


def get(url, timeout=60):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout)


def states():
    """{id: resource} for every map in N.O.M.A.D.'s collections: id, title, url, size_mb."""
    try:
        with get(LIST_URL) as r:
            collections = json.load(r)["collections"]
    except (OSError, urllib.error.URLError, ValueError, KeyError) as e:
        sys.exit(f"Couldn't read the list of maps at {LIST_URL}: {e}")
    return {res["id"]: res for c in collections for res in c["resources"] if res.get("url", "").endswith(".pmtiles")}


def download(url, path, label):
    """url to path, through path.part, showing progress every 10%."""
    part = path + ".part"
    try:
        with get(url, timeout=120) as r, open(part, "wb") as f:
            total = int(r.headers.get("Content-Length") or 0)
            done, shown = 0, -1
            while chunk := r.read(1 << 20):
                f.write(chunk)
                done += len(chunk)
                tenth = done * 10 // total if total else -1
                if tenth > shown:
                    shown = tenth
                    print(f"  {label}: {done / 1e6:,.0f} of {total / 1e6:,.0f} MB", flush=True)
    except (OSError, urllib.error.URLError) as e:
        if os.path.exists(part):
            os.remove(part)
        sys.exit(f"Couldn't download {url}: {e}")
    os.replace(part, path)


def base_assets():
    """N.O.M.A.D.'s base style, fonts and icons, into data/maps (once)."""
    if os.path.isfile(os.path.join(MAPS, "nomad-base-styles.json")) and os.path.isdir(os.path.join(MAPS, "basemaps-assets")):
        return
    print("Downloading the base style, fonts and icons (10 MB)...")
    tgz = os.path.join(MAPS, "base-assets.tar.gz")
    download(BASE_ASSETS_URL, tgz, "base assets")
    with tarfile.open(tgz) as t:
        members = []
        for m in t.getmembers():
            name = m.name.split("/", 1)[1] if "/" in m.name else ""  # the archive's top folder is dropped
            if name:
                m.name = name
                members.append(m)
        t.extractall(MAPS, members=members, filter="data")
    os.remove(tgz)


def pmtiles_tool():
    """The pinned pmtiles tool, downloaded once into data/maps/.pmtiles-<version>/."""
    arch = platform.machine()
    if arch not in PMTILES_SHA256:
        raise RuntimeError(f"no pmtiles tool for {arch}")
    folder = os.path.join(MAPS, f".pmtiles-{PMTILES_VERSION}")
    tool = os.path.join(folder, "pmtiles")
    if os.path.isfile(tool):
        return tool
    os.makedirs(folder, exist_ok=True)
    name = f"go-pmtiles_{PMTILES_VERSION}_Linux_{'arm64' if arch == 'aarch64' else 'x86_64'}.tar.gz"
    tgz = os.path.join(folder, name)
    download(f"https://github.com/protomaps/go-pmtiles/releases/download/v{PMTILES_VERSION}/{name}", tgz, "pmtiles tool")
    with open(tgz, "rb") as f:
        got = hashlib.file_digest(f, "sha256").hexdigest()
    if got != PMTILES_SHA256[arch]:
        os.remove(tgz)
        raise RuntimeError(f"{name} changed (sha256 {got}); removed it")
    with tarfile.open(tgz) as t:
        t.extract("pmtiles", folder, filter="data")
    os.remove(tgz)
    os.chmod(tool, 0o755)
    return tool


def get_world():
    """world.pmtiles, once: zoom 0-5 of Protomaps' newest planet build. A failure is only a warning: the states
    still draw, on the plain dark ground."""
    path = os.path.join(MAPS, "pmtiles", WORLD_FILE)
    if os.path.isfile(path) and os.path.getsize(path) > 0:
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        with get(PROTOMAPS_BUILDS) as r:
            key = max(b["key"] for b in json.load(r))
        print(f"World map: cutting zoom 0-{WORLD_MAX_ZOOM} out of Protomaps' {key} (about 15 MB)...", flush=True)
        part = path + ".part"
        subprocess.run([pmtiles_tool(), "extract", f"{PROTOMAPS_BUILD_BASE}/{key}", part,
                        f"--maxzoom={WORLD_MAX_ZOOM}", "--download-threads=4"],
                       check=True, timeout=600, stdout=subprocess.DEVNULL)
        with open(part, "rb") as f:
            if f.read(7) != b"PMTiles":
                raise RuntimeError("the result isn't a map file (PMTiles)")
        os.replace(part, path)
    except (OSError, urllib.error.URLError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError, SystemExit) as e:
        if os.path.exists(path + ".part"):
            os.remove(path + ".part")
        print(f"World map: couldn't make it ({e}). The states still draw; run get-maps again to retry.", file=sys.stderr)


def get_state(res):
    pmtiles = os.path.join(MAPS, "pmtiles")
    os.makedirs(pmtiles, exist_ok=True)
    file = res["url"].rsplit("/", 1)[1]
    path = os.path.join(pmtiles, file)
    if os.path.isfile(path):
        print(f"{res['title']}: already here ({file})")
        return
    print(f"{res['title']}: downloading {file} (about {res.get('size_mb', '?')} MB)...")
    download(res["url"], path, res["title"])
    with open(path, "rb") as f:
        if f.read(7) != b"PMTiles":
            os.remove(path)
            sys.exit(f"{file} isn't a map file (PMTiles); removed it. Try again later.")
    # An older month of the same state goes.
    for old in os.listdir(pmtiles):
        m = MONTH.match(old)
        if old != file and m and m["name"] == res["id"]:
            os.remove(os.path.join(pmtiles, old))
            print(f"  removed the older {old}")


def main():
    args = sys.argv[1:]
    if args and args[0] in ("-h", "--help"):
        print(__doc__)
        return
    os.makedirs(MAPS, exist_ok=True)
    if args:
        known = states()
        if args == ["--list"]:
            for sid, res in sorted(known.items()):
                print(f"{sid:16} {res.get('size_mb', '?'):>6} MB  {res['title']}")
            return
        wanted = sorted(known) if args == ["all"] else args
        unknown = [s for s in wanted if s not in known]
        if unknown:
            sys.exit(f"Not in the list: {', '.join(unknown)}. See: docker compose run --rm get-maps --list")
        base_assets()
        get_world()
        for sid in wanted:
            get_state(known[sid])
    else:
        base_assets()
        get_world()
    out = subprocess.run([sys.executable, "-I", os.path.join(HERE, "map-pictures.py"),
                          os.path.join(DATA, "map-pictures"), "--maps", MAPS], capture_output=True, text=True)
    sys.stderr.write(out.stderr)
    if out.returncode:
        sys.exit(out.returncode)
    if out.stdout.strip() == "changed":
        print("Map settings written. Now: docker compose restart map-pictures")
    else:
        print("Map settings unchanged.")


if __name__ == "__main__":
    main()
