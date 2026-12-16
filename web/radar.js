// The radar, part of the weather: NOAA's live US weather radar mosaic (MRMS base reflectivity, from NOAA nowCOAST's
// map service) as picture tiles over the map and the weather's colours, partly see-through. Set in the weather menu.
// - Loop: the past hour, a picture every 5 minutes, played over and over, holding on the newest. Now: the newest
//   only. Off: nothing.
// - Each 5 minutes a newer picture is added and the oldest dropped. A picture joins the loop only once its tiles
//   have loaded; until then the one before stands in, so the radar doesn't blink.
// - Every picture of the loop stays on the globe, see-through (alpha 0) but its tiles loaded, and only the one
//   showing is drawn (Cesium skips a layer with alpha 0).
// - Live only: shown while the globe's clock is within NEAR_MS of the present. Moved further (the weather menu's
//   steps, the timeline), it hides and asks for nothing until the clock is back. So does the weather's switch.
// - The US only: the lower 48, Alaska, Hawaii and Puerto Rico (RECTANGLE), so no tiles are asked for elsewhere.
// Copyright 2026 Lono Collective. Licensed under Apache-2.0.
import * as Cesium from "cesium";

const WMS = "https://nowcoast.noaa.gov/geoserver/observations/weather_radar/ows";
const LAYER = "base_reflectivity_mosaic";  // the lower 48, Alaska, Hawaii, the Caribbean and Guam, about every 4 minutes
export const STEP_MS = 5 * 60e3;           // a picture every 5 minutes
export const LOOP_MS = 60 * 60e3;          // the loop: the past hour
export const NEAR_MS = 30 * 60e3;          // the clock counts as "now" within half an hour of it
export const MODES = ["loop", "now", "off"];
const FRAME_MS = 400;     // each picture of the loop is shown this long
const HOLD_MS = 1600;     // and the newest this long, before the loop starts again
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

export function timeParameter(ms) {
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

// Whether the clock (ms) is near enough the present (ms) for live radar.
export function nearNow(clockMs, nowMs) {
  return Math.abs(clockMs - nowMs) <= NEAR_MS;
}

export class RadarLayer {
  constructor({ mode = "loop" } = {}) {
    this.id = "radar";
    this.mode = MODES.includes(mode) ? mode : "loop";
    this._show = true;
    this.near = true;
    this.frames = [];     // { time, imagery, ready }, oldest first
    this.current = null;  // the frame drawn
    this.listeners = [];
    this.mine = new WeakSet();  // its picture layers, so it knows them among the globe's
    this.status = "Radar: loading";
    this.problem = null;  // for the status line: why the radar can't be drawn
  }

  get show() { return this._show; }
  set show(on) {  // off (the weather's switch): nothing drawn, no tiles asked for
    if (on === this._show) return;
    this._show = on;
    this._sync();
  }

  // Shown on the globe: the weather on, the menu's Loop or Now, the clock at the present.
  get visible() { return this._show && this.near && this.mode !== "off"; }

  setMode(mode) {
    if (!MODES.includes(mode) || mode === this.mode) return;
    this.mode = mode;
    this._sync();
  }

  // fn(radar) when the picture shown changes (the menu shows its time).
  onChange(fn) { this.listeners.push(fn); }
  _changed() { for (const fn of this.listeners) fn(this); }

  async attach(globe) {
    this.globe = globe;
    const viewer = globe.viewer, layers = viewer.imageryLayers, scene = viewer.scene;
    // Picture layers added later (the weather's colours, at each forecast step) go on top: the radar stays above them.
    layers.layerAdded.addEventListener((layer) => {
      if (this.mine.has(layer)) return;
      for (const f of this.frames) layers.raiseToTop(f.imagery);
    });
    const clockNear = () => nearNow(Cesium.JulianDate.toDate(viewer.clock.currentTime).getTime(), Date.now());
    viewer.clock.onTick.addEventListener(() => {
      const near = clockNear();
      if (near !== this.near) {
        this.near = near;
        this._sync();
      }
    });
    // Once the globe has every tile it needs, every picture on it is ready to be shown.
    scene.globe.tileLoadProgressEvent.addEventListener((queued) => {
      if (queued !== 0 || !scene.globe.tilesLoaded || !this.visible) return;
      if (this.frames.every((f) => f.ready)) return;
      for (const f of this.frames) f.ready = true;
      this._sync();
    });
    this.near = clockNear();
    this.started = performance.now();
    scene.preRender.addEventListener(() => this._draw());
    setInterval(() => this._sync(), 30e3);  // the next 5 minutes' picture
    this._sync();
  }

  // Adds the pictures the menu's choice and the time want, drops the others, and shows or hides them.
  _sync() {
    if (!this.globe) return;
    const layers = this.globe.viewer.imageryLayers;
    const wanted = this.visible ? frameTimes(this.mode, Date.now()) : [];
    for (const time of wanted) {
      if (!this.frames.some((f) => f.time === time)) this.frames.push({ time, imagery: this._add(time), ready: false });
    }
    this.frames.sort((a, b) => a.time - b.time);
    // The newest ready picture stays, standing in, while a newer one loads.
    const ready = this.frames.filter((f) => f.ready);
    const standIn = ready.length && !this.frames.find((f) => f.time === wanted.at(-1))?.ready ? ready.at(-1) : null;
    // Hidden by the clock or the weather's switch, the pictures stay (asking for nothing) for when it's back; Off
    // drops them.
    this.frames = this.frames.filter((f) => {
      const keep = this.visible ? wanted.includes(f.time) || f === standIn : this.mode !== "off";
      if (!keep) layers.remove(f.imagery, true);
      return keep;
    });
    for (const f of this.frames) f.imagery.show = this.visible;
    this._draw();
  }

  // The picture for this moment of the loop, or the newest ready one for Now.
  _draw() {
    let frame = null;
    if (this.visible && this.frames.length) {
      const ready = this.frames.filter((f) => f.ready);
      if (!ready.length) frame = this.frames.at(-1);  // nothing loaded yet: the newest fills in as it comes
      else if (this.mode === "now" || ready.length === 1) frame = ready.at(-1);
      else {
        const loop = (ready.length - 1) * FRAME_MS + HOLD_MS;
        const t = (performance.now() - this.started) % loop;
        frame = ready[Math.min(Math.floor(t / FRAME_MS), ready.length - 1)];
      }
    }
    for (const f of this.frames) f.imagery.alpha = f === frame ? ALPHA : 0;
    if (frame !== this.current) {
      this.current = frame;
      this._changed();
    }
  }

  // One picture of the mosaic, for the time asked (ms), see-through until it's the one drawn.
  _add(time) {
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
    provider.errorEvent.addEventListener(() => {
      this.status = "Radar: some tiles failed";
      this.problem = "Radar: some of it didn't load from NOAA nowCOAST. Is this computer online?";
    });
    const imagery = new Cesium.ImageryLayer(provider, { alpha: 0, show: this.visible });
    this.mine.add(imagery);
    this.globe.viewer.imageryLayers.add(imagery);
    this.problem = null;
    this.status = "Radar: " + timeParameter(time).slice(11, 16) + "z";
    return imagery;
  }
}
