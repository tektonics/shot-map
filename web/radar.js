// The radar layer: NOAA's live US weather radar mosaic (MRMS base reflectivity, from NOAA nowCOAST's map service)
// as picture tiles over the map and the weather colours, partly see-through.
// - Live only: shown while the globe's clock is within NEAR_MS of the present. Moved further (the weather menu's
//   steps, the timeline), it hides and asks for nothing until the clock is back.
// - Every 5 minutes it asks for the newest mosaic. The new pictures go just above the old ones, which stay until
//   the globe has every tile it needs, as the map does for night mode, so the radar doesn't blink.
// - The US only: CONUS, Alaska, Hawaii and Puerto Rico (RECTANGLE), so no tiles are asked for elsewhere.
// Copyright 2026 Lono Collective. Licensed under Apache-2.0.
import * as Cesium from "cesium";

const WMS = "https://nowcoast.noaa.gov/geoserver/observations/weather_radar/ows";
const LAYER = "base_reflectivity_mosaic";  // CONUS, Alaska, Hawaii, the Caribbean and Guam, about every 4 minutes
export const REFRESH_MS = 5 * 60e3;
export const NEAR_MS = 30 * 60e3;          // the clock counts as "now" within half an hour of it
const ALPHA = 0.75;
const MAXIMUM_LEVEL = 8;  // about 0.5 km a pixel in the US, as fine as the mosaic (1 km); closer, Cesium enlarges these
// West, south, east, north in degrees: Alaska and Hawaii to Puerto Rico.
const RECTANGLE = [-180, 15, -63, 72];

// The time asked for: the present, down to 5 minutes, as nowCOAST wants it (it answers with the mosaic nearest to
// it). Every viewer in the same 5 minutes asks for the same tiles, so NOAA's cache answers most of them.
export function slotTime(ms) {
  return new Date(Math.floor(ms / REFRESH_MS) * REFRESH_MS).toISOString().replace(".000Z", "Z");
}

// Whether the clock (ms) is near enough the present (ms) for live radar.
export function nearNow(clockMs, nowMs) {
  return Math.abs(clockMs - nowMs) <= NEAR_MS;
}

export class RadarLayer {
  constructor() {
    this.id = "radar";
    this._show = true;
    this.near = true;
    this.pictures = [];  // this layer's picture layers on the globe, bottom to top: older ones wait for the newest
    this.slot = null;
    this.row = { name: "Radar", color: "#4fa3e0", note: () => this.near ? "US, live from NOAA" : "Hidden: the clock isn't at now" };
    this.status = "Radar: loading";
    this.problem = null;  // for the status line: why the radar can't be drawn
  }

  get show() { return this._show; }
  set show(on) {  // off: nothing drawn, no tiles asked for
    this._show = on;
    this._update();
  }

  get visible() { return this._show && this.near; }

  async attach(globe) {
    this.globe = globe;
    const layers = globe.viewer.imageryLayers;
    // Picture layers added later (the weather's colours, at each forecast step) go on top: the radar stays above them.
    layers.layerAdded.addEventListener((layer) => {
      if (this.pictures.includes(layer)) return;
      for (const p of this.pictures) layers.raiseToTop(p);
    });
    globe.viewer.clock.onTick.addEventListener((clock) => {
      const near = nearNow(Cesium.JulianDate.toDate(clock.currentTime).getTime(), Date.now());
      if (near !== this.near) {
        this.near = near;
        this._update();
      }
    });
    this.near = nearNow(Cesium.JulianDate.toDate(globe.viewer.clock.currentTime).getTime(), Date.now());
    setInterval(() => this._update(), 30e3);
    this._update();
  }

  // Shows or hides the pictures, and asks for newer ones when shown and 5 minutes have passed.
  _update() {
    if (!this.globe) return;
    for (const p of this.pictures) p.show = this.visible;
    if (!this.visible) return;
    const slot = slotTime(Date.now());
    if (slot !== this.slot) this._swap(slot);
  }

  _swap(slot) {
    const layers = this.globe.viewer.imageryLayers, globe = this.globe.viewer.scene.globe;
    const old = this.pictures.at(-1);
    this.slot = slot;
    this.problem = null;
    const provider = new Cesium.WebMapServiceImageryProvider({
      url: WMS,
      layers: LAYER,
      parameters: { version: "1.3.0", format: "image/png", transparent: true, styles: "", time: slot },
      crs: "EPSG:3857",
      tilingScheme: new Cesium.WebMercatorTilingScheme(),
      rectangle: Cesium.Rectangle.fromDegrees(...RECTANGLE),
      maximumLevel: MAXIMUM_LEVEL,
      enablePickFeatures: false,
      credit: new Cesium.Credit("Radar: NOAA nowCOAST, NWS MRMS"),
    });
    let failed = 0;
    provider.errorEvent.addEventListener(() => {
      failed++;
      this.status = `Radar: ${failed} tiles failed`;
      this.problem = "Radar: some of it didn't load from NOAA nowCOAST. Is this computer online?";
    });
    const imagery = new Cesium.ImageryLayer(provider, { alpha: ALPHA, show: this.visible });
    this.pictures.push(imagery);  // before it's added, so the layerAdded listener knows it as the radar's
    layers.add(imagery);
    this.status = "Radar: " + slot.slice(11, 16) + "z";
    if (!old) return;
    const drop = () => {
      if (layers.contains(old)) layers.remove(old, true);
      this.pictures = this.pictures.filter((p) => p !== old);
    };
    const stop = globe.tileLoadProgressEvent.addEventListener((queued) => {
      if (queued === 0 && globe.tilesLoaded) {
        stop();
        drop();
      }
    });
  }
}
