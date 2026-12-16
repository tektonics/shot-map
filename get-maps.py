#!/usr/bin/env python3
"""Downloads US state maps for Lono Earth, with the base style, fonts and icons they're drawn with, then writes
Lono Map Pictures' settings (map-pictures.py).
Copyright 2026 Lono Collective. Licensed under Apache-2.0.

The maps are Project N.O.M.A.D.'s state extracts of the Protomaps basemap (OpenStreetMap data, ODbL), listed in
N.O.M.A.D.'s map collections. Through Docker (nothing else to install):

    docker compose run --rm get-maps --list            # the states and their sizes
    docker compose run --rm get-maps oklahoma texas    # download these states
    docker compose run --rm get-maps all               # every state (about 16 GB)
    docker compose run --rm get-maps                   # only rewrite the settings from the maps already here

Then: docker compose restart map-pictures. A state already downloaded is skipped; a newer month of it replaces
the old file. Files go to data/maps (EARTH_DATA/maps inside Docker).
"""
import json
import os
import re
import subprocess
import sys
import tarfile
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.environ.get("EARTH_DATA") or os.path.join(HERE, "data")
MAPS = os.path.join(DATA, "maps")
LIST_URL = os.environ.get("NOMAD_MAPS_LIST",
                          "https://raw.githubusercontent.com/Crosstalk-Solutions/project-nomad/main/collections/maps.json")
BASE_ASSETS_URL = "https://raw.githubusercontent.com/Crosstalk-Solutions/project-nomad-maps/master/base-assets.tar.gz"
UA = {"User-Agent": "lono-earth/0.1"}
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
        for sid in wanted:
            get_state(known[sid])
    else:
        base_assets()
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
