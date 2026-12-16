#!/usr/bin/env python3
"""Writes the settings of the map-pictures service (tileserver-gl), which draws the server's maps as picture tiles
for the globe (and serves their shapes, for the 3D buildings).
Copyright 2026 Lono Collective. Licensed under Apache-2.0.

Run by get-maps.py after each download (restart the service afterwards: docker compose restart map-pictures):

    map-pictures.py <folder> [--maps data/maps]

Writes <folder>/config.json and <folder>/styles/light.json for every map in <maps>/pmtiles, with Project
N.O.M.A.D.'s base map style (<maps>/nomad-base-styles.json, from its base assets), repeated once per map as
N.O.M.A.D.'s Command Center does it, the world map (world.pmtiles) first so the states draw over it. Also writes <folder>/styles/dark.json, the same map in Protomaps' dark
colours (map-dark-colors.json, beside this file) for night mode. Prints "changed" or "unchanged".
"""
import argparse
import json
import os
import re
import sys

COLOUR = re.compile(r"^(#|rgba?\()")


MAP_FILE = re.compile(r"^(?P<name>.+?)(_\d{4}-\d{2})?\.pmtiles$")
# The whole Earth at low detail (world.pmtiles, made by get-maps.py). Drawn first, under the states, as
# N.O.M.A.D.'s Command Center does: drawn later, its land would cover the states' streets.
WORLD = "world"


def find_maps(maps_dir):
    """Every map in <maps_dir>/pmtiles, as {style source name: file name}: the file name without its month
    (rhode_island_2025-12.pmtiles: rhode_island). The world map first, then the states by name."""
    pmtiles = os.path.join(maps_dir, "pmtiles")
    found = {}
    for f in sorted(os.listdir(pmtiles)) if os.path.isdir(pmtiles) else []:
        m = MAP_FILE.match(f)
        if m and os.path.isfile(os.path.join(pmtiles, f)):
            found[m["name"]] = f  # the newest month wins: the names sort by month
    return dict(sorted(found.items(), key=lambda kv: (kv[0] != WORLD, kv[0])))


def map_style(maps, maps_dir):
    """N.O.M.A.D.'s base style repeated once per map, with each layer named <Protomaps id>-<map>."""
    with open(os.path.join(maps_dir, "nomad-base-styles.json")) as f:
        base = json.load(f)["layers"]
    layers = [layer for layer in base if "source" not in layer]
    for name in maps:
        layers += [{**layer, "id": f"{layer['id']}-{name}", "source": name} for layer in base if "source" in layer]
    sources = {name: {"type": "vector", "url": f"pmtiles://{{{name}}}",
                      "attribution": "Protomaps © OpenStreetMap"} for name in maps}
    return {"version": 8, "sources": sources, "layers": layers, "glyphs": "{fontstack}/{range}.pbf", "sprite": "light"}


def norm(colour):
    return colour.lower().replace(" ", "")


def recolour(value, pairs, kept):
    """value with each colour swapped for its pair; colours without one are left, and added to kept."""
    if isinstance(value, str) and COLOUR.match(value):
        if norm(value) in pairs:
            return pairs[norm(value)]
        kept.add(value)
        return value
    if isinstance(value, list):
        return [recolour(v, pairs, kept) for v in value]
    if isinstance(value, dict):
        return {k: recolour(v, pairs, kept) for k, v in value.items()}
    return value


def dark_style(style, dark_colours):
    """The same style in Protomaps' dark colours, with its dark sprite. Each layer's colours are swapped for the
    dark ones its Protomaps layer has (map_style names its layers <Protomaps id>-<map>). A colour with no dark one
    stays light, with a warning: the base style is newer than map-dark-colors.json."""
    layers, kept = [], {}
    for layer in style["layers"]:
        lid = layer["id"].removesuffix("-" + layer["source"]) if "source" in layer else layer["id"]
        pairs = {norm(light): dark for light, dark in dark_colours.get(lid, {}).items()}
        missed = set()
        layer = {**layer, **{part: recolour(layer[part], pairs, missed) for part in ("paint", "layout") if part in layer}}
        if missed:
            kept.setdefault(lid, set()).update(missed)
        layers.append(layer)
    for lid, missed in sorted(kept.items()):
        print(f"Dark map: {lid} keeps its light {', '.join(sorted(missed))} (not in map-dark-colors.json)", file=sys.stderr)
    return {**style, "layers": layers, "sprite": "dark"}


def write_if_changed(path, data):
    text = json.dumps(data, indent=1, sort_keys=True) + "\n"
    try:
        with open(path) as f:
            if f.read() == text:
                return False
    except OSError:
        pass
    with open(path + ".new", "w") as f:
        f.write(text)
    os.replace(path + ".new", path)
    return True


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("folder")
    ap.add_argument("--maps", default="data/maps")
    args = ap.parse_args()
    maps = find_maps(args.maps)
    if not maps:
        sys.exit(f"No maps in {args.maps}/pmtiles: run get-maps.py first.")
    config = {
        "options": {
            # Inside the service: this folder is /data, the maps folder is /maps.
            "paths": {"root": "/data", "styles": "/data/styles", "fonts": "/maps/basemaps-assets/fonts",
                      "sprites": "/maps/basemaps-assets/sprites/v4", "pmtiles": "/maps/pmtiles"},
            "tileMargin": 64,  # names and road shields line up across tile edges
            # 1 drawer per style. With 1 CPU, 2 drew no faster; with both styles in use it holds about 0.6 GB.
            "minRendererPoolSizes": [1], "maxRendererPoolSizes": [1], "maxScaleFactor": 1,
        },
        "styles": {name: {"style": f"{name}.json", "serve_rendered": True, "serve_data": False} for name in ("light", "dark")},
        "data": {name: {"pmtiles": f} for name, f in maps.items()},
    }
    os.makedirs(os.path.join(args.folder, "styles"), exist_ok=True)
    changed = write_if_changed(os.path.join(args.folder, "config.json"), config)
    style = map_style(maps, args.maps)
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "map-dark-colors.json")) as f:
        dark_colours = json.load(f)["layers"]
    changed |= write_if_changed(os.path.join(args.folder, "styles", "light.json"), style)
    changed |= write_if_changed(os.path.join(args.folder, "styles", "dark.json"), dark_style(style, dark_colours))
    print("changed" if changed else "unchanged")
    print(f"maps: {', '.join(maps)}", file=sys.stderr)


if __name__ == "__main__":
    main()
