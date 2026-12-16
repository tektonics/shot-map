# Smoke test

Run by `.github/workflows/build.yml` on the built image. Two parts:

- `grib2json.sh`: runs the GFS sample in `tests/fixtures` through the image's grib2json, with `fetch.py`'s options
  and no network. `check-grib2json.py` checks the JSON: the seven fields `fetch.py` maps, the run and forecast
  hour, the 1° grid from 90°N and 0°E that `web/weather.js` reads, and each field's values.
- `stack.sh`: starts web and map-pictures with `docker-compose.yml` (plus `compose.yml` here: test data, forecast
  download off), on the two test maps in `tests/fixtures` and N.O.M.A.D.'s base style, fonts and icons (pinned
  by commit and sha256). Map settings come from `get-maps` itself, with nothing to download. Then it checks:
  - `/` answers 200 with Shot Map's page, and the Cesium its import map names loads;
  - `/gl/` serves the light and dark tile 12/1235/1523 at 512 px, as the globe asks for them (`web/map.js`);
  - the light tile matches `expected/light-12-1235-1523.png` (`tile-diff.py`).

## Run it locally

```bash
docker build -t shot-map:smoke .
tests/smoke/grib2json.sh shot-map:smoke
SMOKE_IMAGE=shot-map:smoke WEB_PORT=18740 tests/smoke/stack.sh
```

It runs as Compose project `shot-map-smoke` on its own temporary data, so a running Shot Map is left alone (pick a
free `WEB_PORT`). Tiles, a picture of the differences and, on failure, the services' logs go to `SMOKE_OUT`.

## The tile comparison

The test map is a world map (zoom 5) under a "state" (zoom 12), as `map-pictures.py` stacks them. Drawn in the
right order, the tile shows downtown Providence's streets and names; with the world map drawn over the states it
shows only the world map's land, one bay and two roads.

A pixel counts as changed when a channel differs by more than 32 of 255; the test fails when more than 1% of the
pixels change. Measured:

| Compared with the saved tile (made on a developer's machine) | Pixels changed (> 32) | Any difference |
|---|---|---|
| The same machine, two later starts | 0 | 7 pixels (0.003%), at most 8 of 255 |
| GitHub's ubuntu-24.04 runner, two runs | 0 | mean 0.000 of 255 per channel |
| World map drawn over the states (`map-pictures.py` order reversed) | 69,615 (26.6%) | mean 10.1 of 255 |
| Icons or fonts not found (`map-pictures.py` paths broken) | no tile at all: the map service answers none | |

Why 32 and 1%: the renderer is software (Mesa, in tileserver-gl's image) and isn't exactly repeatable: a few
antialiased pixels shift by a few levels from one start to the next. The 32-level slack ignores that. The 1% limit
sits far above that noise and far below the failure the test is for (the maps in the wrong order, or one missing).
The other failures tried don't get as far as the comparison. It won't catch a small colour change; that's on
purpose, so the test doesn't fail on renderer noise. The noise is measured on two machines only: if another runner
draws differently, the `smoke` artifact's `light-diff.png` shows where.

## When the map is meant to change

A change to the style, the colours, tileserver-gl or the test maps changes the tile. Check the new tile by eye,
then save it:

```bash
SMOKE_IMAGE=shot-map:smoke WEB_PORT=18740 SMOKE_OUT=/tmp/smoke tests/smoke/stack.sh
cp /tmp/smoke/light.png tests/smoke/expected/light-12-1235-1523.png
```

On GitHub, a failed run keeps its tiles and logs as the `smoke` artifact.
