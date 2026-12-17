# Shot Map

A 3D globe ([Cesium](https://cesium.com/platform/cesiumjs/)) with NOAA's GFS weather forecast, drawn the way
[earth.nullschool.net](https://earth.nullschool.net) draws it, over OpenStreetMap's maps and 3D buildings.

- Maps: the whole Earth at low detail, with US states in full detail over it. The states are
  [Project N.O.M.A.D.'s](https://github.com/Crosstalk-Solutions/project-nomad-maps) state extracts of the
  Protomaps basemap; the world map is cut from Protomaps' planet build.
- Made for laptops and desktops. Not laid out or tried on phones yet.

## Run it locally

You need Docker with Compose 2.24 or newer.

1. Get the code:

   ```bash
   git clone https://github.com/tektonics/shot-map.git
   cd shot-map
   ```

2. Download one or more states' maps (see the list with `--list`). This also makes the world map:

   ```bash
   docker compose run --rm get-maps --list
   docker compose run --rm get-maps rhode_island
   ```

3. Optional: say where the globe opens, in a `.env` file:

   ```bash
   printf 'START_LAT=41.824\nSTART_LON=-71.4128\n' > .env
   ```

4. Build and start:

   ```bash
   docker compose up -d --build
   ```

5. Open <http://localhost:8740>.

- The first forecast takes about 15 minutes to download. The status line, top left, counts the steps.
- Stop: `docker compose down`. Everything downloaded stays in `data/`.

## Maps

- `docker compose run --rm get-maps <state> [<state> ...]` downloads states. `all` downloads every state (about
  16 GB).
- The first run also downloads N.O.M.A.D.'s base style, fonts and icons (10 MB).
- `get-maps` also makes the world map (`world.pmtiles`, about 15 MB) if it isn't there yet: zoom 0 to 5 of
  Protomaps' newest planet build, cut out with Protomaps' pmtiles tool. It's drawn under the states, so outside
  them the globe still shows land, borders and names. If it can't be made, `get-maps` warns and the states still
  draw; run it again to retry.
- A state already downloaded is skipped. A newer month of a state replaces the old file.
- After a download: `docker compose restart map-pictures`.
- Run `get-maps` with no state to only rewrite the map settings from the files in `data/maps/pmtiles`.
- The list of states comes from N.O.M.A.D.'s map collections (`NOMAD_MAPS_LIST` in `get-maps.py`).

Two services draw the globe:

- `web`: the page, the forecast downloader and the web server, on port 8740.
- `map-pictures`: [tileserver-gl](https://github.com/maptiler/tileserver-gl)'s own image,
  unchanged, pinned by digest. It draws the maps as pictures for the globe and hands out their shapes for the
  buildings. It has no port of its own: `web` passes `/gl/` to it.

Map styles:

- `light`: N.O.M.A.D.'s map style.
- `dark`: the same map in Protomaps' dark colours, for night mode.
- One drawer per style. With both styles in use it holds about 0.6 GB.

## Forecast

- It checks NOAA's Amazon mirror (`noaa-gfs-bdp-pds`) every 10 minutes for a newer complete forecast run. NOAA
  publishes a run every 6 hours.
- It downloads the surface layers (wind, temperature, humidity, sea-level pressure, cloud water, precipitable
  water): about 70 MB per run.
- It also downloads wind, temperature and humidity about 1000 ft up (GFS's layer 30-60 hPa above the ground, from
  the second GRIB file, `pgrb2b`): about 32 MB per run. They never hold up a run: steps that are late at NOAA are
  filled in at later checks.
- It switches to a new run only once all 129 steps (every 3 hours, out to 16 days) are in.
- Without internet, "Now" keeps stepping through the saved forecast until it runs out, 16 days after its run time.
- The grid is 1° (about 111 km between points).

## The globe

- Layers, bottom to top: the map, the weather, the satellite, the radar, the buildings.
- Buttons, top right: the stack folds or opens the Layers panel, the house goes back to the start, the globe shows
  the whole world, the needle turns north up, the moon turns night mode on or off.
- The camera never looks higher than 15° below the horizon.
- The address keeps the view (`#view=lat,lon,height,heading,pitch`, 5 decimals: about 1 m), so a reload or a shared
  link opens on the same spot.
- Buildings: zoom 15 outlines from the maps, raised to their height where the map has one and to a house's height
  where it hasn't. Not drawn from higher than 9 km.
- The start: `START_LAT` and `START_LON`, else the middle of the most detailed map.
- Satellite and radar, part of the weather: live pictures over the weather's colours. They're the only parts that
  need internet.
- Satellite: the clouds in the infrared, day and night alike: NOAA's GOES-East and GOES-West (band 13), as NASA
  GIBS's map tiles, and EUMETSAT's Meteosat-12 (10.5 µm), from EUMETSAT's map server. Clear sky is see-through. The
  colder a cloud's top, the whiter and less see-through; the coldest (storm tops, below about -50 °C) are icy blue to
  violet. Over the light map the clouds are grey.
- It covers the Americas, the Atlantic, Europe and Africa to 22.75° E, and the Pacific out to Hawaii and Alaska. Each
  satellite draws up to halfway to the next: GOES-West to 106.2° W, GOES-East to 37.6° W. It stops at the
  antimeridian (180°): GIBS's GOES-West pictures have gaps past it.
- A picture every 10 minutes. GIBS lists each about 20 to 30 minutes after it's taken, but some of its tiles go
  missing on and off for a while after. So a picture is shown only once it's 40 minutes old and GIBS has listed it
  for 5 minutes: the newest is about 40 to 50 minutes old. EUMETSAT lists each about 20 minutes after it's taken,
  already whole; Meteosat-12's is shown from the same time as the GOES pictures. One with a tile that still didn't
  load is asked for again at the next 30-second check; the one before shows till it loads whole.
- When a source has no pictures from a satellite in the past 3 hours, that satellite's side is left blank and the
  others are still drawn. The status line says which, and from where.
- It fades out from 150 km above the ground down to 15 km: the pictures are about 2 km a pixel.
- Radar: NOAA's live US weather radar mosaic (MRMS base reflectivity), from NOAA nowCOAST's map service, partly
  see-through, over the clouds.
- It covers the lower 48, Alaska, Hawaii and Puerto Rico.
- Every 5 minutes a newer radar picture is added and the oldest dropped (nowCOAST makes one about every 4).
- Loop (the weather menu): the past hour, played over and over, holding on the newest. The satellite's and the
  radar's loops run together.
- A new picture joins the loop only once it has loaded, so nothing blinks.
- Satellite and radar show only the present. When the clock is more than 30 minutes from now (the weather menu's
  steps, the timeline), they hide and ask for nothing. "Now" brings them back.

## Night mode

The moon button, top right, switches between the light map and the dark map.

- The dark map uses lighter names than Protomaps' own, so names and road shields read as well as on the light map.
- At first, the map follows the device's own light or dark setting, also when it changes while the page is open.
- Once the moon is pressed, each device remembers its choice instead.
- While it switches, the old map stays under the new one until the new one has loaded.
- The dark colours are in `map-dark-colors.json`, made by `map-dark-colors.py` from Protomaps' colour lists
  (`@protomaps/basemaps` 5.7.0). Remake it only when N.O.M.A.D.'s map style changes. `map-pictures.py` warns about
  any colour it has no dark one for.

## Layers panel

Top right, under the buttons: one row for each layer, with an on/off switch.

- Rows, top to bottom: Map, Buildings, Weather.
- A layer that is off draws nothing and asks the server for nothing.
- Map off: the plain dark ground.
- Weather off: the colours, wind streaks, clouds, radar, spot and grid hide, and the weather menu folds to one line.
- Each device remembers the switches and whether the panel is folded.
- A new layer gets its own row: see `web/layers.js`.

## Weather menu

Bottom left, as on earth.nullschool. Click "weather" to fold it.

- Date of the weather shown (click for Local or UTC), the overlay's colour scale (click for other units).
- Control: Now, « ‹ › » (a day or 3 hours back or on), Grid (the forecast's 1° points).
- Animate: the wind streaks on or off. Height: surface or 1000 ft (dim when that step isn't downloaded yet).
- Overlay: Wind, Temp, RH, Dew point, Wet bulb, Misery index (surface only), Wind power, Total precipitable water,
  Total cloud water, Mean sea-level pressure, or None. Dew point, wet bulb, misery index and wind power are worked
  out in the browser from the forecast's fields.
- Radar, Satellite: Loop (the past hour), Now (the newest picture) or Off, and the time of the picture shown. Off
  asks NOAA, NASA or EUMETSAT for nothing: pick it on a computer without internet. "only at the present" when the
  clock is away from now.
- Click the globe for the wind and the overlay's value at that spot (click a value for other units, × clears).
- The menu's choices are remembered per device.

## Status line

Top left: which run is shown, its age, and whether the last check reached NOAA.

- Green left edge; amber when the forecast is 12 hours old or more, or the last check didn't reach NOAA; red when
  the forecast has run out or the server can't be reached.
- A line for the map, the satellite or the radar, when it can't be drawn.
- Click it to shrink it to a tab; click the tab to open it. Remembered per device.

## Settings

In a `.env` file beside `docker-compose.yml`. All optional.

| Setting | Default | |
|---|---|---|
| `START_LAT`, `START_LON` | unset | Where the globe opens, in decimal degrees, north and east positive |
| `WEB_PORT` | 8740 | The port the page is on |
| `WEB_BIND` | 127.0.0.1 | Who can open it: this computer only. `0.0.0.0` opens it to the network |
| `CHECK_MINUTES` | 10 | How often to look for a new forecast run |
| `MIN_HOURS_BETWEEN_RUNS` | 0 | Set to 12 or 24 to download less often on a metered connection |
| `GFS_LAST_HOUR` | 384 | How far ahead to keep, in hours |
| `GFS_BASE` | NOAA's Amazon mirror | Another GFS mirror with the same layout |
| `FORECAST_DOWNLOAD` | on | `off`: no downloads, for a second copy that reads another's `data/forecast` |

## Files

| File | What it does |
|---|---|
| `docker-compose.yml` | The two services, and `get-maps` |
| `Dockerfile` | Pins grib2json by commit and Cesium by version and checksum, builds grib2json (Java), serves with nginx |
| `entrypoint.sh` | Writes `config.js` and the map pass-through from the settings, runs the downloader, starts nginx |
| `fetch.py` | Downloads and converts forecast runs, keeps the newest |
| `get-maps.py` | Downloads state maps and N.O.M.A.D.'s base style, fonts and icons, makes the world map, then runs `map-pictures.py` |
| `map-pictures.py` | Writes the map-pictures service's settings and its light and dark styles for every map in `data/maps` |
| `map-dark-colors.json` | The dark colour for each colour of the light map style, read by `map-pictures.py` |
| `map-dark-colors.py` | Makes `map-dark-colors.json` from Protomaps' colour lists (run by hand) |
| `nginx.conf` | Web server: no visitor logs, browsers always check for newer files (Cesium is kept for good) |
| `web/index.html` | The page: puts the layers on the globe |
| `web/globe.js` | The Cesium viewer, the one clock, the buttons, the tilt limit, where the globe opens |
| `web/layers.js` | The Layers panel: a row and an on/off switch for each layer |
| `web/map.js` | The map layer: the map-pictures service's pictures, light or dark |
| `web/weather.js` | The weather layer: overlays and wind streaks from the saved forecast |
| `web/satellite.js` | The satellite: GOES pictures from NASA GIBS and Meteosat's from EUMETSAT, in the infrared, read back to temperatures and drawn as clouds only |
| `web/radar.js` | The radar: NOAA nowCOAST's live US radar |
| `web/live.js` | What the satellite and radar share: Loop, Now or Off, the loop, only while the clock is at now |
| `web/overlays.js`, `web/earth-colors.js` | What each overlay shows and its colours (Earth's scales, MIT: `web/LICENSE-earth.md`) |
| `web/menu.js` | The weather menu |
| `web/buildings.js`, `web/mvt.js` | The buildings, built in the browser from the maps' shapes |
| `web/status.js` | The status line |
| `web/settings.js` | What each device remembers, and the view in the address |

## Data (`data/`)

- `forecast/runs/<run>/weather/...`: the installed forecast run. `forecast/weather` points at it.
- `forecast/staging/`: a run being downloaded. It resumes after a restart.
- `forecast/status.json`: feeds the status line.
- `maps/pmtiles/`: the state maps, and the world map (`world.pmtiles`).
- `maps/.pmtiles-<version>/`: Protomaps' pmtiles tool, which makes the world map.
- `maps/nomad-base-styles.json`, `maps/basemaps-assets/`: N.O.M.A.D.'s base style, fonts and icons.
- `map-pictures/`: the map-pictures service's settings, written by `map-pictures.py`.
- One forecast run is about 860 MB on disk (300 MB of it the 1000 ft layer). During an update the next run is
  staged next to it.

## Licenses

- This app's own files: Apache-2.0 (`LICENSE`). Most started as the Lono Collective's Lono Earth and keep its
  copyright notice.
- Cesium: Apache-2.0 (`/srv/web/cesium/<version>/LICENSE.md` in the image).
- Colour scales and helpers from cambecc/earth: MIT (`web/LICENSE-earth.md`).
- grib2json: MIT.
- tileserver-gl (the map-pictures service): BSD-2-Clause, its own image.
- GFS data: NOAA, public domain.
- Satellite: NASA GIBS's map tiles of NOAA's GOES-East and GOES-West (band 13). GOES data: NOAA, public domain.
  GIBS imagery is NASA open data and needs no key. Credited on the globe. "We acknowledge the use of imagery
  provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and
  Information System (ESDIS)."
- Satellite: EUMETSAT's map server's pictures of Meteosat-12 (MTG FCI, 10.5 µm). EUMETSAT's data policy makes
  these pictures "Core": free for any use, CC BY 4.0, and they need no key. Credited on the globe as the policy
  asks: "Contains modified EUMETSAT Meteosat data" and the year.
- Radar: NOAA nowCOAST's map service, from NWS and OAR's MRMS mosaic. US government data; the service lists no
  fees or access constraints and needs no key. Credited on the globe.
- Map data: © OpenStreetMap contributors (ODbL), in Protomaps' basemap, credited on the globe. N.O.M.A.D.'s state
  extracts are ODbL Produced Works.
- Protomaps' pmtiles tool (makes the world map): BSD-3-Clause.
- N.O.M.A.D.'s maps repository: MIT. Its fonts: SIL Open Font License. Its icons: MIT (tangrams/icons).
- Map colours (light and dark): Protomaps' `@protomaps/basemaps`, BSD-3-Clause.
