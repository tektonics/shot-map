# Test data

Inputs for the smoke test (`tests/smoke`). Small enough to keep in the repository, so the test needs no outside
source that changes (the base style, fonts and icons are the one download, pinned in `tests/smoke/stack.sh`).

| File | Size | What it is |
|---|---|---|
| `gfs-2026121500-f003.grb2` | 549 KB | NOAA GFS, run 2026-12-15 00Z, 3 hours ahead, 1°: the seven fields `fetch.py` downloads for each step |
| `world.pmtiles` | 59 KB | Stands in for the world map: Protomaps' zoom 5 tile over Providence, Rhode Island |
| `providence.pmtiles` | 88 KB | Stands in for a state map: Protomaps' zoom 12 tile of downtown Providence (tile 12/1235/1523) |

## How they were made

The GRIB2 sample, with `fetch.py`'s own byte-range download (its `.idx` file names each field's bytes):

```bash
python3 -c "import fetch; fetch.download_step('2026121500', 3, 'tests/fixtures/gfs-2026121500-f003.grb2')"
```

The maps, from Protomaps' daily build of 2026-12-16 with the pmtiles tool that `get-maps.py` pins (1.31.2):

```bash
pmtiles extract https://build.protomaps.com/20261216.pmtiles tests/fixtures/providence.pmtiles \
  --bbox=-71.4542,41.7720,-71.3681,41.8360 --minzoom=12 --maxzoom=12
pmtiles extract https://build.protomaps.com/20261216.pmtiles tests/fixtures/world.pmtiles \
  --bbox=-71.4542,41.7720,-71.3681,41.8360 --minzoom=5 --maxzoom=5
```

Protomaps keeps only recent daily builds, so a remake gives newer map data. If you remake the maps, remake the
saved tile too (`tests/smoke/README.md`).

## Licences

- GFS data: NOAA, public domain.
- Map data: © OpenStreetMap contributors, under the [Open Database Licence](https://www.openstreetmap.org/copyright),
  in the [Protomaps basemap](https://github.com/protomaps/basemaps). The files keep Protomaps' attribution in their
  metadata. The saved tile in `tests/smoke/expected` is a Produced Work of this data.
