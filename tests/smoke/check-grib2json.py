#!/usr/bin/env python3
"""Checks grib2json's JSON for the GFS sample in tests/fixtures (gfs-2026121500-f003.grb2: the seven fields
fetch.py downloads for one step, run 2026-12-15 00Z, 3 hours ahead).

    check-grib2json.py <grib2json output>

Checks what fetch.py and web/weather.js read: one record per field, matched by (parameterCategory,
parameterNumber); refTime and forecastTime; a 1° grid of 360 x 181 points from 90°N and 0°E; and each field's
values. The values were recorded from this image's grib2json when the sample was added; physical limits and the
grid's north-south order are checked too, so the recorded numbers don't only check themselves.
"""
import datetime as dt
import json
import math
import sys

# (category, number): name, physical limits, recorded min, max, mean, and the value at 42°N 71°W (Providence).
FIELDS = {
    (3, 1): ("Pressure_reduced_to_MSL", (85000, 110000), 94201.94, 107309.14, 101006.3831, 101166.734),
    (0, 0): ("Temperature", (180, 335), 224.55307, 316.35306, 277.6562, 288.14307),
    (1, 1): ("Relative_humidity", (0, 100.5), 9.2, 100.0, 79.8305, 93.2),
    (2, 2): ("U-component_of_wind", (-100, 100), -31.245079, 29.014921, -0.3763, -2.1950781),
    (2, 3): ("V-component_of_wind", (-100, 100), -24.477362, 26.07264, -0.1642, 6.602639),
    (1, 3): ("Precipitable_water", (0, 100), 0.12279486, 77.610794, 18.0799, 36.333992),
    (6, 6): ("Cloud_water", (0, 10), 0.0, 4.65216, 0.0749, 2.2056),
}
GRID = {"nx": 360, "ny": 181, "lo1": 0.0, "la1": 90.0, "dx": 1.0, "dy": 1.0, "scanMode": 0, "numberPoints": 65160}
REF_TIME = "2026-12-15T00:00:00.000Z"
PROVIDENCE = (90 - 42) * 360 + (360 - 71)  # rows from 90°N southwards, columns from 0°E eastwards


def close(got, want):
    return math.isclose(got, want, rel_tol=1e-6, abs_tol=1e-4)


def main():
    with open(sys.argv[1]) as f:
        records = json.load(f)
    problems = []
    seen = [(r["header"]["parameterCategory"], r["header"]["parameterNumber"]) for r in records]
    if sorted(seen) != sorted(FIELDS):
        problems.append(f"fields {sorted(seen)}, expected {sorted(FIELDS)}")
    for r in records:
        h, data = r["header"], r["data"]
        key = (h["parameterCategory"], h["parameterNumber"])
        if key not in FIELDS:
            continue
        name, (low, high), vmin, vmax, vmean, vpoint = FIELDS[key]
        where = f"{key} {h.get('parameterNumberName')}"
        if h.get("parameterNumberName") != name:
            problems.append(f"{where}: expected {name}")
        if h["refTime"] != REF_TIME or h["forecastTime"] != 3:
            problems.append(f"{where}: run {h['refTime']} +{h['forecastTime']} h, expected {REF_TIME} +3 h")
        dt.datetime.strptime(h["refTime"], "%Y-%m-%dT%H:%M:%S.%fZ")  # as fetch.py reads it
        for k, want in GRID.items():
            if h.get(k) != want:
                problems.append(f"{where}: {k} {h.get(k)}, expected {want}")
        if len(data) != GRID["numberPoints"] or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in data):
            problems.append(f"{where}: {len(data)} values, expected {GRID['numberPoints']} numbers")
            continue
        got = (min(data), max(data), math.fsum(data) / len(data), data[PROVIDENCE])
        if not (low <= got[0] and got[1] <= high):
            problems.append(f"{where}: values {got[0]}..{got[1]} outside {low}..{high}")
        for label, g, w in zip(("min", "max", "mean", "at Providence"), got, (vmin, vmax, vmean, vpoint)):
            if not close(g, w):
                problems.append(f"{where}: {label} {g}, recorded {w}")
        if key == (0, 0):  # the grid's first row is the North Pole: warmer at the equator than at either pole
            north, equator, south = (math.fsum(data[j * 360:(j + 1) * 360]) / 360 for j in (0, 90, 180))
            if not equator > max(north, south) + 20:
                problems.append(f"{where}: equator {equator:.1f} K, poles {north:.1f} and {south:.1f} K")
    for p in problems:
        print("FAIL: " + p)
    if problems:
        sys.exit(1)
    print(f"OK: {len(records)} fields, each a 360 x 181 grid of the run {REF_TIME} +3 h, with the recorded values")


if __name__ == "__main__":
    main()
