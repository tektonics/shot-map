// The radar, part of the weather: NOAA's live US weather radar mosaic (MRMS base reflectivity, from NOAA nowCOAST's
// map service) as picture tiles over the satellite's clouds, partly see-through. Set in the weather menu.
// - Loop: the past hour, a picture every 5 minutes. Now: the newest only. Off: nothing. How they're shown, and only
//   at the present: live.js, which it shares with the satellite.
// - Each 5 minutes a newer picture is added and the oldest dropped.
// - The US only: the lower 48, Alaska, Hawaii and Puerto Rico (RECTANGLE), so no tiles are asked for elsewhere.
// Copyright 2026 Lono Collective. Licensed under Apache-2.0.
import * as Cesium from "cesium";
import { LiveLayer, LOOP_MS, NEAR_MS, nearNow, timeParameter } from "./live.js";

export { LOOP_MS, NEAR_MS, nearNow, timeParameter };
const WMS = "https://nowcoast.noaa.gov/geoserver/observations/weather_radar/ows";
const LAYER = "base_reflectivity_mosaic";  // the lower 48, Alaska, Hawaii, the Caribbean and Guam, about every 4 minutes
export const STEP_MS = 5 * 60e3;           // a picture every 5 minutes
const ALPHA = 0.75;
const MAXIMUM_LEVEL = 8;  // about 0.5 km a pixel in the US, as fine as the mosaic (1 km); closer, Cesium enlarges these
// West, south, east, north in degrees: Alaska and Hawaii to Puerto Rico.
const RECTANGLE = [-180, 15, -63, 72];

// The times asked for, oldest first, as nowCOAST wants them (it answers with the mosaic nearest to each): the
// present down to 5 minutes, and for the loop every 5 minutes of the hour before. Every viewer in the same 5
// minutes asks for the same tiles, so NOAA's cache answers most of them.
export function frameTimes(mode, nowMs) {
  if (mode === "off") return [];
  const newest = Math.floor(nowMs / STEP_MS) * STEP_MS;
  const count = mode === "loop" ? LOOP_MS / STEP_MS + 1 : 1;
  return Array.from({ length: count }, (_, i) => newest - (count - 1 - i) * STEP_MS);
}

export class RadarLayer extends LiveLayer {
  constructor({ mode = "loop" } = {}) {
    super({ id: "radar", name: "Radar", source: "NOAA nowCOAST", mode });
  }

  wanted(nowMs) { return frameTimes(this.mode, nowMs); }

  alpha() { return ALPHA; }

  // One picture of the mosaic, for the time asked (ms).
  pictures(time) {
    const provider = new Cesium.WebMapServiceImageryProvider({
      url: WMS,
      layers: LAYER,
      parameters: { version: "1.3.0", format: "image/png", transparent: true, styles: "", time: timeParameter(time) },
      crs: "EPSG:3857",
      tilingScheme: new Cesium.WebMercatorTilingScheme(),
      rectangle: Cesium.Rectangle.fromDegrees(...RECTANGLE),
      maximumLevel: MAXIMUM_LEVEL,
      enablePickFeatures: false,
      credit: new Cesium.Credit("Radar: NOAA nowCOAST, NWS MRMS"),
    });
    provider.errorEvent.addEventListener(() => this._failed());
    return [new Cesium.ImageryLayer(provider)];
  }
}
