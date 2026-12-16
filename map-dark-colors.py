#!/usr/bin/env python3
"""Writes map-dark-colors.json: Protomaps' dark colour for every colour in the light map style, layer by
layer, so map-pictures.py can draw the same map in Protomaps' dark look, offline. Names are lighter than
Protomaps' own dark grey (LIGHTER), so they read as well as on the light map.
Copyright 2026 Lono Collective. Licensed under Apache-2.0.

Run by hand, only when N.O.M.A.D.'s base map style (nomad-base-styles.json) or Protomaps' colours change:

    curl -L https://registry.npmjs.org/@protomaps/basemaps/-/basemaps-5.7.0.tgz | tar xz -C <folder>
    map-dark-colors.py <folder>/package/src data/maps/nomad-base-styles.json > map-dark-colors.json

The light style is Protomaps' style (@protomaps/basemaps) in its light colours (flavors.ts: LIGHT). Its
dark style is the same layers in the dark colours (DARK). This reads both colour lists and which colours each
layer uses (base_layers.ts) as text, and pairs each light colour of a layer with its dark one. It stops if a
light colour could be more than one dark colour.
"""
import json
import re
import sys

COLOUR = re.compile(r"^(#|rgba?\()")

# Protomaps' dark names are dim grey on near-black, hard to read on Earth's tilted globe. Lighter, by name kind:
LIGHTER = {
    "city_label": "#a6a6a6",         # towns and cities (Protomaps: #7a7a7a)
    "roads_label_major": "#9a9a9a",  # highways and main roads, and the numbers on road shields (#666666)
    "roads_label_minor": "#8a8a8a",  # streets (#525252)
    "address_label": "#7a7a7a",      # house numbers (#525252)
    "subplace_label": "#8a8a8a",     # neighbourhoods (#525252)
    "state_label": "#666666",        # states (#3d3d3d)
    "country_label": "#8a8a8a",      # countries (#5c5c5c)
    "ocean_label": "#8a93a6",        # seas and lakes (#717784)
}


def flavor(text, name):
    """A colour list from flavors.ts, as {"earth": "#e2dfda", "pois.blue": "#1A8CBD", ...}."""
    body = re.search(r"export const %s: Flavor = \{(.*?)\n\};" % name, text, re.S).group(1)
    colours, group = {}, ""
    for line in body.splitlines():
        line = line.strip()
        if m := re.match(r"(\w+): \{$", line):
            group = m.group(1) + "."
        elif line.startswith("}"):
            group = ""
        elif m := re.match(r'(\w+): "([^"]+)",?$', line):
            colours[group + m.group(1)] = m.group(2)
    return colours


def used(text):
    """Which colours of the list each layer uses, from base_layers.ts: {layer id: {"earth", ...}}."""
    ids = [(m.start(), m.group(1)) for m in re.finditer(r'\bid: "([^"]+)"', text)] + [(len(text), None)]
    return {lid: set(re.findall(r"\bt\.((?:pois\.|landcover\.)?\w+)", text[start:end]))
            for (start, lid), (end, _) in zip(ids, ids[1:])}


def colours(value):
    if isinstance(value, str):
        if COLOUR.match(value):
            yield value
    elif isinstance(value, list):
        for v in value:
            yield from colours(v)
    elif isinstance(value, dict):
        for v in value.values():
            yield from colours(v)


def same(a, b):
    return a.lower().replace(" ", "") == b.lower().replace(" ", "")


def main():
    src, style_path = sys.argv[1:3]
    with open(f"{src}/flavors.ts") as f:
        text = f.read()
    light, dark = flavor(text, "LIGHT"), flavor(text, "DARK")
    if set(light) != set(dark) or not set(LIGHTER) <= set(dark):
        sys.exit(f"The light and dark lists differ: {sorted(set(light) ^ set(dark) | set(LIGHTER) - set(dark))}")
    dark |= LIGHTER
    with open(f"{src}/base_layers.ts") as f:
        keys = used(f.read())
    with open(style_path) as f:
        style = json.load(f)
    layers, problems = {}, []
    for layer in style["layers"]:
        lid, pairs = layer["id"], {}
        if lid not in keys:
            problems.append(f"{lid}: not in base_layers.ts")
            continue
        for c in colours([layer.get("paint", {}), layer.get("layout", {})]):
            darks = {dark[k] for k in keys[lid] if k in light and same(light[k], c)}
            if len(darks) != 1:
                problems.append(f"{lid}: {c} could be {sorted(darks) or 'nothing'}")
            else:
                pairs[c] = darks.pop()
        layers[lid] = pairs
    if problems:
        sys.exit("\n".join(problems))
    about = ("Protomaps' dark colour for each colour of each layer of the light map style, with lighter names. "
             "Made by map-dark-colors.py; read by map-pictures.py.")
    print(json.dumps({"about": about, "layers": layers}, indent=1))


if __name__ == "__main__":
    main()
