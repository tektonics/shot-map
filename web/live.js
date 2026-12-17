// What the live layers (the radar, radar.js, and the satellite, satellite.js) share: a map service's pictures of the
// past hour over the weather's colours, as a loop or the newest only, only while the globe's clock is at the present.
// - Loop: the past hour's pictures, played over and over, holding on the newest. Now: the newest only. Off: nothing.
// - A newer picture is added as the service makes one, and the oldest dropped. A picture joins the loop only once
//   its tiles have loaded; until then the one before stands in, so nothing blinks.
// - Every picture of the loop stays on the globe, see-through (alpha 0) but its tiles loaded, and only the one
//   showing is drawn (Cesium skips a layer with alpha 0).
// - Every live layer's loop runs together: each goes through its hour in the same 4.8 s, each picture for its share
//   of the hour, then holds on its newest for 1.6 s.
// - Live only: shown while the globe's clock is within NEAR_MS of the present. Moved further (the weather menu's
//   steps, the timeline), it hides and asks for nothing until the clock is back. So does the weather's switch.
// - Above every other picture layer (the map, the weather's colours), in the order they're added to the globe: the
//   later on top.
// Copyright 2026 Lono Collective. Licensed under Apache-2.0.
import * as Cesium from "cesium";

export const LOOP_MS = 60 * 60e3;  // the loop: the past hour
export const NEAR_MS = 30 * 60e3;  // the clock counts as "now" within half an hour of it
export const MODES = ["loop", "now", "off"];
export const SWEEP_MS = 4800;      // the loop's hour goes by in this long (the radar: 400 ms a picture)
export const HOLD_MS = 1600;       // and the newest picture stays this long, before the loop starts again
const started = performance.now(); // every live layer's loop counts from here, so they run together
const stack = [];                  // the live layers on the globe, bottom to top
const watched = new WeakSet();     // the globes' picture-layer lists that keep them on top

export function timeParameter(ms) {
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

// Whether the clock (ms) is near enough the present (ms) for live pictures.
export function nearNow(clockMs, nowMs) {
  return Math.abs(clockMs - nowMs) <= NEAR_MS;
}

// Which picture of the loop shows at ms into it, from the times (ms, oldest first) of the pictures ready: the newest
// at or before that moment of the hour. A gap in the times holds the picture before it.
export function loopPick(times, ms) {
  if (times.length <= 1) return times.length - 1;
  const t = ms % (SWEEP_MS + HOLD_MS);
  const at = times.at(-1) - LOOP_MS + Math.min(t / SWEEP_MS, 1) * LOOP_MS;
  let i = 0;
  while (i + 1 < times.length && times[i + 1] <= at + 1) i++;  // + 1 ms: rounding
  return i;
}

// The live layers' picture layers go back on top, in their order, when any picture layer is added.
function restack(layers) {
  for (const live of stack) {
    for (const f of live.frames) for (const l of f.layers) if (layers.contains(l)) layers.raiseToTop(l);
  }
}

export class LiveLayer {
  // id: for the globe; name: for the status line; source: where the pictures come from, for a problem line.
  constructor({ id, name, source, mode = "loop" }) {
    this.id = id;
    this.name = name;
    this.source = source;
    this.mode = MODES.includes(mode) ? mode : "loop";
    this._show = true;
    this.near = true;
    this.frames = [];     // { time, layers, ready }, oldest first; layers: its picture layers
    this.current = null;  // the frame drawn
    this.listeners = [];
    this.status = `${name}: loading`;
    this.problem = null;  // for the status line: why it can't be drawn
  }

  // Each kind says: the times (ms) of the pictures wanted at nowMs, oldest first;
  wanted(nowMs) { return []; }
  // its picture layers for one time, not on the globe yet;
  pictures(time) { return []; }
  // how strong the picture shown is drawn, from 0 to 1;
  alpha() { return 1; }
  // whether a picture (frame) is whole, so ready once the globe has every tile it needs. The radar's always is,
  // even with tiles that didn't load; the satellite's isn't if any didn't.
  whole(frame) { return true; }
  // and whether a picture (frame) is stale, so made again: the satellite's, made without a satellite that was out
  // and is back. The radar's never is.
  stale(frame) { return false; }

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

  // fn(layer) when the picture shown changes (the menu shows its time).
  onChange(fn) { this.listeners.push(fn); }
  _changed() { for (const fn of this.listeners) fn(this); }

  async attach(globe) {
    this.globe = globe;
    stack.push(this);
    const viewer = globe.viewer, layers = viewer.imageryLayers, scene = viewer.scene;
    // Picture layers added later (the weather's colours, at each forecast step) go on top: the live ones go back
    // above them.
    if (!watched.has(layers)) {
      watched.add(layers);
      layers.layerAdded.addEventListener(() => restack(layers));
    }
    const clockNear = () => nearNow(Cesium.JulianDate.toDate(viewer.clock.currentTime).getTime(), Date.now());
    viewer.clock.onTick.addEventListener(() => {
      const near = clockNear();
      if (near !== this.near) {
        this.near = near;
        this._sync();
      }
    });
    // Once the globe has every tile it needs, every picture on it that's whole is ready to be shown.
    scene.globe.tileLoadProgressEvent.addEventListener((queued) => {
      if (queued !== 0 || !scene.globe.tilesLoaded || !this.visible) return;
      if (this.frames.every((f) => f.ready || !this.whole(f))) return;
      for (const f of this.frames) if (this.whole(f)) f.ready = true;
      this._sync();
    });
    this.near = clockNear();
    scene.preRender.addEventListener(() => this._draw());
    setInterval(() => this._check(), 30e3);
    this._sync();
  }

  // Every 30 seconds: the next picture.
  _check() { this._sync(); }

  // Adds the pictures the menu's choice and the time want, drops the others, and shows or hides them.
  _sync() {
    if (!this.globe) return;
    const layers = this.globe.viewer.imageryLayers;
    const wanted = this.visible ? this.wanted(Date.now()) : [];
    // Each time's picture, unless it's stale: then a new one is made for it.
    const stale = new Set(this.frames.filter((f) => this.stale(f)));
    const made = (time) => this.frames.find((f) => f.time === time && !stale.has(f));
    for (const time of wanted) if (!made(time)) this._add(time);
    this.frames.sort((a, b) => a.time - b.time);
    // The newest ready picture stays, standing in, while a newer one loads. A stale one that's ready stays while its
    // new one loads.
    const ready = this.frames.filter((f) => f.ready);
    const standIn = ready.length && !made(wanted.at(-1))?.ready ? ready.at(-1) : null;
    // Hidden by the clock or the weather's switch, the pictures stay (asking for nothing) for when it's back; Off
    // drops them.
    this.frames = this.frames.filter((f) => {
      const keep = this.visible
        ? f === standIn || wanted.includes(f.time) && (f === made(f.time) || f.ready && !made(f.time).ready)
        : this.mode !== "off";
      if (!keep) for (const l of f.layers) layers.remove(l, true);
      return keep;
    });
    for (const f of this.frames) for (const l of f.layers) l.show = this.visible;
    this._draw();
  }

  // The picture for this moment of the loop, or the newest ready one for Now.
  _draw() {
    let frame = null;
    if (this.visible && this.frames.length) {
      const ready = this.frames.filter((f) => f.ready);
      if (!ready.length) frame = this.frames.at(-1);  // nothing loaded yet: the newest fills in as it comes
      else if (this.mode === "now") frame = ready.at(-1);
      else frame = ready[loopPick(ready.map((f) => f.time), performance.now() - started)];
    }
    const alpha = frame ? this.alpha() : 0;
    for (const f of this.frames) for (const l of f.layers) l.alpha = f === frame ? alpha : 0;
    if (frame !== this.current) {
      this.current = frame;
      this._changed();
    }
  }

  // The pictures for the time asked (ms), see-through until they're the ones drawn.
  _add(time) {
    const frame = { time, layers: this.pictures(time), ready: false };
    this.frames.push(frame);
    for (const l of frame.layers) {
      l.alpha = 0;
      l.show = this.visible;
      this.globe.viewer.imageryLayers.add(l);
    }
    this.problem = null;
    this.status = `${this.name}: ${timeParameter(time).slice(11, 16)}z`;
  }

  // For a picture provider's errorEvent: some tiles didn't load.
  _failed() {
    this.status = `${this.name}: some tiles failed`;
    this.problem = `${this.name}: some of it didn't load from ${this.source}. Is this computer online?`;
  }
}
