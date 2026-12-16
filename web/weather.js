// The weather layer: the saved GFS forecast on the globe, drawn the way earth.nullschool ("Earth") draws it.
// - A colour overlay (temperature to start with; see overlays.js) lies on the ground over the map.
// - Wind streaks: grey lines that fade behind moving particles, as in Earth, but floating a little above the
//   ground and the buildings, so they stay visible when the view is tilted into a town.
// - It follows the globe's one clock: the forecast step nearest the clock's time is shown. When the server has no
//   forecast for that time (the clock dragged before the run, say), the colours and streaks are hidden
//   rather than showing another time's weather.
// - Two heights: the surface and about 1000 ft up (HEIGHTS in overlays.js).
// - Switched off in the Layers panel, the colours and streaks hide and no forecast step is loaded; the weather menu
//   folds (menu.js).
import * as Cesium from "cesium";
import { OVERLAY_ALPHA, OVERLAY_ALPHA_CLOSE, STREAK_ALPHA, STREAK_MAX_SPEED } from "./earth-colors.js";
import { HEIGHTS, overlayAt } from "./overlays.js";

const STEP_HOURS = 3;          // the saved forecast has a step every 3 hours
const FORECAST_HOURS = 384;    // out to 16 days after the run
const STEP_MS = 40;            // particles move 25 times a second, like Earth (FRAME_RATE)
const MAX_AGE = 100;           // steps before a particle starts again somewhere else (MAX_PARTICLE_AGE)
const TRAIL = 30;              // steps a streak's tail is kept
const FADE = 0.95;             // how much of a streak is left each step back (Earth fades its canvas by 0.95-0.97)
const PER_PIXEL_WIDTH = 3;     // particles for each pixel of the screen's width (Earth: 7; 5 halved the frame rate on an Intel HD 4600)
const FLOATS = 5;              // per vertex: x, y, z (metres from the streaks' centre), step drawn, wind speed

// GFS grids from Earth's files: rows from 90°N southwards, columns from 0°E eastwards, 1° apart.
class Grid {
  constructor(records) {
    const h = records[0].header;
    Object.assign(this, { nx: h.nx, ny: h.ny, lo1: h.lo1, la1: h.la1, dx: h.dx, dy: h.dy, header: h });
    this.data = records.map((r) => r.data);
  }

  // Bilinear value of record k at lon, lat (degrees), or NaN.
  at(k, lon, lat) {
    const { nx, ny, lo1, la1, dx, dy } = this;
    let i = ((lon - lo1) % 360 + 360) % 360 / dx;
    const j = (la1 - lat) / dy;
    if (!(j >= 0 && j <= ny - 1)) return NaN;
    const i0 = Math.floor(i), j0 = Math.floor(j);
    const fi = i - i0, fj = j - j0;
    const i1 = (i0 + 1) % nx, j1 = Math.min(j0 + 1, ny - 1);
    const d = this.data[k];
    const a = d[j0 * nx + (i0 % nx)], b = d[j0 * nx + i1], c = d[j1 * nx + (i0 % nx)], e = d[j1 * nx + i1];
    return (a * (1 - fi) + b * fi) * (1 - fj) + (c * (1 - fi) + e * fi) * fj;
  }
}

// One overlay's values on the forecast's grid, worked out from the fields it needs, as a one-record Grid.
function derive(grids, overlay) {
  const ref = grids[overlay.needs[0]];
  for (const k of overlay.needs) {
    const g = grids[k];
    if (g.nx !== ref.nx || g.ny !== ref.ny || g.lo1 !== ref.lo1 || g.la1 !== ref.la1) throw new Error(`${k}: another grid`);
  }
  const n = ref.nx * ref.ny, out = new Float32Array(n), f = {};
  for (let i = 0; i < n; i++) {
    for (const k of overlay.needs) f[k] = k === "wind" ? [grids.wind.data[0][i], grids.wind.data[1][i]] : grids[k].data[0][i];
    out[i] = overlay.value(f);
  }
  const grid = Object.create(Grid.prototype);
  return Object.assign(grid, { nx: ref.nx, ny: ref.ny, lo1: ref.lo1, la1: ref.la1, dx: ref.dx, dy: ref.dy,
                               header: ref.header, data: [out] });
}

const VS = `
in vec3 position;
in vec2 meta;
uniform float u_now;
uniform float u_trail;
uniform float u_fade;
uniform float u_maxSpeed;
out float v_alpha;
out float v_grey;
void main() {
  float age = u_now - meta.x;
  v_alpha = (age < 0.0 || age >= u_trail) ? 0.0 : pow(u_fade, age);
  v_grey = (85.0 + 170.0 * clamp(meta.y / u_maxSpeed, 0.0, 1.0)) / 255.0;
  gl_Position = v_alpha > 0.0 ? czm_modelViewProjection * vec4(position, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}`;

const FS = `
in float v_alpha;
in float v_grey;
uniform float u_opacity;
void main() {
  out_FragColor = vec4(vec3(v_grey), v_alpha * u_opacity);
}`;

// Wind streaks as a Cesium primitive. Particles live on the globe (longitude, latitude) and move with the wind;
// each step adds one line per particle to a ring of TRAIL steps on the graphics card, and the shader fades
// older lines, so only the newest step is sent each time.
class WindStreaks {
  constructor(viewer, { perPixel = PER_PIXEL_WIDTH, trail = TRAIL } = {}) {
    this.viewer = viewer;
    this.perPixel = perPixel;
    this.trail = trail;
    this.show = true;
    this.opacity = STREAK_ALPHA;
    this.grid = null;
    this.count = 0;
    this.step = 1;
    this.acc = 0;
    this.last = performance.now();
    this.center = null;
    this.view = null;
    this.stats = { stepMs: 0 };
    this.extraFloat = 0;  // metres higher than usual, for winds above the surface
  }

  setGrid(grid) { this.grid = grid; }

  _alloc(context, count) {
    this._free();
    this.count = count;
    this.lon = new Float64Array(count);
    this.lat = new Float64Array(count);
    this.age = new Int32Array(count);
    this.prev = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) this.age[i] = MAX_AGE + 1 + Math.floor(Math.random() * 10);  // start soon, not all at once
    this.verts = new Float32Array(count * this.trail * 2 * FLOATS);
    for (let k = 3; k < this.verts.length; k += FLOATS) this.verts[k] = -1e9;  // nothing drawn yet
    this.buffer = Cesium.Buffer.createVertexBuffer({ context, typedArray: this.verts, usage: Cesium.BufferUsage.DYNAMIC_DRAW });
    const stride = FLOATS * 4;
    this.vertexArray = new Cesium.VertexArray({ context, attributes: [
      { index: 0, vertexBuffer: this.buffer, componentsPerAttribute: 3, componentDatatype: Cesium.ComponentDatatype.FLOAT,
        offsetInBytes: 0, strideInBytes: stride },
      { index: 1, vertexBuffer: this.buffer, componentsPerAttribute: 2, componentDatatype: Cesium.ComponentDatatype.FLOAT,
        offsetInBytes: 12, strideInBytes: stride },
    ] });
    this.shader = this.shader || Cesium.ShaderProgram.fromCache({ context, vertexShaderSource: VS, fragmentShaderSource: FS,
      attributeLocations: { position: 0, meta: 1 } });
    this.command = new Cesium.DrawCommand({
      owner: this,
      vertexArray: this.vertexArray,
      primitiveType: Cesium.PrimitiveType.LINES,
      count: count * this.trail * 2,
      shaderProgram: this.shader,
      renderState: Cesium.RenderState.fromCache({ depthTest: { enabled: true }, depthMask: false,
                                                  blending: Cesium.BlendingState.ALPHA_BLEND }),
      uniformMap: {
        u_now: () => this.step - 1,
        u_trail: () => this.trail,
        u_fade: () => FADE,
        u_maxSpeed: () => STREAK_MAX_SPEED,
        u_opacity: () => this.opacity,
      },
      modelMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
      boundingVolume: new Cesium.BoundingSphere(Cesium.Cartesian3.ZERO, 6.5e6),
      pass: Cesium.Pass.TRANSLUCENT,
      cull: false,
    });
    this.center = null;
  }

  _free() {
    if (this.vertexArray) this.vertexArray.destroy();  // destroys its buffer too
    this.vertexArray = this.buffer = undefined;
  }

  // What the camera sees this frame: the ground point in the middle of the screen, metres per pixel there,
  // the visible rectangle, and how high the streaks float.
  _look() {
    const scene = this.viewer.scene, camera = scene.camera, canvas = scene.canvas;
    const ellipsoid = scene.globe.ellipsoid;
    const w = scene.drawingBufferWidth, h = scene.drawingBufferHeight;
    const height = camera.positionCartographic.height;
    let look = camera.pickEllipsoid(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2), ellipsoid);
    if (!look) look = ellipsoid.scaleToGeodeticSurface(camera.positionWC, new Cesium.Cartesian3());
    const mpp = camera.getPixelSize(new Cesium.BoundingSphere(look, 0), w, h);
    // On screen a streak moves about 0.15 pixels a step per m/s seen from space, 0.6 close up (Earth: 1.3 and 8 at 10 m/s).
    const t = Math.max(0, Math.min(1, (Math.log10(Math.max(height, 1)) - 5) / 2));
    const pixelsPerMs = 0.6 + (0.15 - 0.6) * t;
    this.view = {
      look, height, metresPerStep: mpp * pixelsPerMs,
      rect: camera.computeViewRectangle(ellipsoid),
      float: Math.max(80 + this.extraFloat, Math.min(3000, height * 0.03)),  // above most roofs close up
      width: canvas.clientWidth, height2d: canvas.clientHeight,
    };
    // Keep the streaks' centre near what is looked at, so the card's 32-bit numbers stay precise.
    const far = Math.max(2000, height * 0.5);
    if (!this.center || Cesium.Cartesian3.distance(this.center, look) > far) this._recenter(look);
  }

  _recenter(center) {
    const old = this.center || Cesium.Cartesian3.ZERO;
    const dx = old.x - center.x, dy = old.y - center.y, dz = old.z - center.z;
    const v = this.verts;
    for (let k = 0; k < v.length; k += FLOATS) { v[k] += dx; v[k + 1] += dy; v[k + 2] += dz; }
    const p = this.prev;
    for (let k = 0; k < p.length; k += 3) { p[k] += dx; p[k + 1] += dy; p[k + 2] += dz; }
    this.buffer.copyFromArrayView(v, 0);
    this.center = Cesium.Cartesian3.clone(center);
    Cesium.Matrix4.fromTranslation(this.center, this.command.modelMatrix);
  }

  // A new particle at a random spot of the screen, if that spot is on the globe.
  _spawn(i, scratch) {
    const camera = this.viewer.scene.camera, ellipsoid = this.viewer.scene.globe.ellipsoid;
    for (let tries = 0; tries < 3; tries++) {
      scratch.window.x = Math.random() * this.view.width;
      scratch.window.y = Math.random() * this.view.height2d;
      const hit = camera.pickEllipsoid(scratch.window, ellipsoid, scratch.hit);
      if (!hit) continue;
      const c = ellipsoid.cartesianToCartographic(hit, scratch.carto);
      if (!c) continue;
      this.lon[i] = c.longitude;
      this.lat[i] = c.latitude;
      this.age[i] = 0;
      this._position(i, scratch, this.prev, i * 3);
      return true;
    }
    return false;
  }

  _position(i, scratch, out, at) {
    const p = Cesium.Cartesian3.fromRadians(this.lon[i], this.lat[i], this.view.float, undefined, scratch.pos);
    out[at] = p.x - this.center.x;
    out[at + 1] = p.y - this.center.y;
    out[at + 2] = p.z - this.center.z;
  }

  _evolve() {
    const t0 = performance.now();
    const { grid, count, verts, view } = this;
    const R = 6371000, DEG = 180 / Math.PI;
    const slot = (this.step % this.trail) * count * 2 * FLOATS;
    const scratch = this._scratch || (this._scratch = { window: new Cesium.Cartesian2(), hit: new Cesium.Cartesian3(),
      carto: new Cesium.Cartographic(), pos: new Cesium.Cartesian3(), cell: new Cesium.Cartographic() });
    const next = new Float32Array(3);
    const stamp = this.step;
    for (let i = 0; i < count; i++) {
      const k = slot + i * 2 * FLOATS;
      verts[k + 3] = verts[k + FLOATS + 3] = -1e9;  // drawn only if the particle moved on screen this step
      if (this.age[i] >= MAX_AGE && !this._spawn(i, scratch)) continue;
      const lonDeg = this.lon[i] * DEG, latDeg = this.lat[i] * DEG;
      const u = grid.at(0, lonDeg, latDeg), v = grid.at(1, lonDeg, latDeg);
      if (!(Number.isFinite(u) && Number.isFinite(v))) { this.age[i] = MAX_AGE; continue; }
      const speed = Math.hypot(u, v);
      const cosLat = Math.max(0.01, Math.cos(this.lat[i]));
      this.lat[i] += v * view.metresPerStep / R;
      this.lon[i] += u * view.metresPerStep / (R * cosLat);
      if (this.lon[i] > Math.PI) this.lon[i] -= 2 * Math.PI;
      else if (this.lon[i] < -Math.PI) this.lon[i] += 2 * Math.PI;
      this.age[i]++;
      if (view.rect) {
        scratch.cell.longitude = this.lon[i];
        scratch.cell.latitude = this.lat[i];
        if (!Cesium.Rectangle.contains(view.rect, scratch.cell)) { this.age[i] = MAX_AGE; continue; }
      }
      this._position(i, scratch, next, 0);
      const p = i * 3;
      verts[k] = this.prev[p]; verts[k + 1] = this.prev[p + 1]; verts[k + 2] = this.prev[p + 2];
      verts[k + 3] = stamp; verts[k + 4] = speed;
      verts[k + 5] = next[0]; verts[k + 6] = next[1]; verts[k + 7] = next[2];
      verts[k + 8] = stamp; verts[k + 9] = speed;
      this.prev[p] = next[0]; this.prev[p + 1] = next[1]; this.prev[p + 2] = next[2];
    }
    this.buffer.copyFromArrayView(verts.subarray(slot, slot + count * 2 * FLOATS), slot * 4);
    this.step++;
    this.stats.stepMs = this.stats.stepMs * 0.9 + (performance.now() - t0) * 0.1;
  }

  // The camera moved a lot: start particles again in the new view, a few at a time.
  scatter() {
    for (let i = 0; i < this.count; i++) this.age[i] = Math.max(this.age[i], MAX_AGE - Math.floor(Math.random() * 15));
  }

  update(frameState) {
    if (!this.show || !this.grid || !frameState.passes.render || frameState.mode !== Cesium.SceneMode.SCENE3D) return;
    const context = frameState.context;
    const want = Math.max(500, Math.round(this.viewer.scene.canvas.clientWidth * this.perPixel));
    if (want !== this.count) this._alloc(context, want);
    this._look();
    const now = performance.now();
    this.acc += Math.min(now - this.last, 250);
    this.last = now;
    for (let n = 0; this.acc >= STEP_MS && n < 3; n++) {
      this._evolve();
      this.acc -= STEP_MS;
    }
    if (this.acc >= STEP_MS) this.acc = 0;  // a slow screen: the streaks slow down rather than jump
    frameState.commandList.push(this.command);
  }

  isDestroyed() { return false; }

  destroy() {
    this._free();
    if (this.shader) this.shader.destroy();
    return Cesium.destroyObject(this);
  }
}

// The overlay as one picture of the whole world (equirectangular, 4 pixels a degree), coloured with Earth's scale.
async function overlayImage(grid, overlay) {
  const W = 1440, H = 720;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d");
  const img = g.createImageData(W, H);
  const px = img.data;
  for (let y = 0; y < H; y++) {
    const lat = 90 - (y + 0.5) * 180 / H;
    for (let x = 0; x < W; x++) {
      const lon = -180 + (x + 0.5) * 360 / W;
      const value = grid.at(0, lon, lat);
      const o = (y * W + x) * 4;
      if (!Number.isFinite(value)) { px[o + 3] = 0; continue; }
      const [r, gg, b] = overlay.color(value);
      px[o] = r; px[o + 1] = gg; px[o + 2] = b; px[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  return URL.createObjectURL(blob);
}

const pad = (n) => String(n).padStart(2, "0");

const GRID_CACHE = 24;  // forecast files kept in memory, so switching overlays or heights back is quick

export class WeatherLayer {
  constructor({ base = "/data/weather", overlay = "temp", height = "sfc", streaks = {} } = {}) {
    this.id = "weather";
    this.streakOptions = streaks;  // { perPixel, trail }, or null for no streaks
    this.base = base;
    this.overlayName = overlay;    // a name in OVERLAYS, or "none"
    this.height = height in HEIGHTS ? height : "sfc";
    this.animate = Boolean(streaks);
    this.available = { sfc: true, ft1000: false };  // whether the server has each height for the step shown
    this.key = null;
    this.loading = null;
    this.cache = new Map();
    this.listeners = [];
    this._show = true;
    this.status = "Weather: loading";
    this.row = { name: "Weather", color: "#6cc5b0", note: "Menu bottom left" };
  }

  get show() { return this._show; }
  set show(on) {
    if (on === this._show) return;
    this._show = on;
    this._showParts();
    this._changed();
    if (on && this.globe) this.follow(this.globe.viewer.clock.currentTime);  // the step shown now
  }

  // The streaks and colours, shown when the layer is on and the step shown has a forecast.
  _showParts() {
    if (this.streaks) this.streaks.show = this._show && this.animate && !this.missing;
    if (this.overlay) this.overlay.show = this._show && !this.missing;
  }

  onChange(fn) { this.listeners.push(fn); }
  _changed() { for (const fn of this.listeners) fn(this); }

  // The menu's choices. Each loads what it needs for the step shown.
  set({ overlay, height, animate } = {}) {
    if (overlay !== undefined) this.overlayName = overlay;
    if (height !== undefined && height in HEIGHTS) {
      this.height = height;
      if (this.streaks) { this.streaks.extraFloat = HEIGHTS[height].streakFloat; this.streaks.scatter(); }
    }
    if (animate !== undefined) {
      this.animate = animate;
      this._showParts();
    }
    this._changed();
    return this.follow(this.globe.viewer.clock.currentTime);
  }

  // The forecast run and its 16 days, for the globe's clock.
  async timeRange() {
    const records = await this._json(`${this.base}/current/current-wind-surface-level-gfs-1.0.json`);
    const run = Date.parse(records[0].header.refTime);
    this.current = records;
    return { start: new Date(run), stop: new Date(run + FORECAST_HOURS * 3600e3) };
  }

  async attach(globe) {
    this.globe = globe;
    const viewer = globe.viewer;
    this.streaks = viewer.scene.primitives.add(new WindStreaks(viewer, this.streakOptions || {}));
    this.streaks.show = this._show && this.animate;
    this.streaks.extraFloat = HEIGHTS[this.height].streakFloat;
    let lastHeight = viewer.camera.positionCartographic.height;
    viewer.camera.percentageChanged = 0.25;
    viewer.camera.changed.addEventListener(() => {
      const h = viewer.camera.positionCartographic.height;
      if (Math.abs(Math.log(h / lastHeight)) > 0.4) this.streaks.scatter();
      lastHeight = h;
    });
    viewer.clock.onTick.addEventListener((clock) => this.follow(clock.currentTime));
    viewer.scene.preRender.addEventListener(() => {
      if (!this.overlay) return;
      const h = viewer.camera.positionCartographic.height;
      const t = Math.max(0, Math.min(1, (Math.log10(Math.max(h, 1)) - Math.log10(3000)) / 2));  // 3 km to 300 km
      this.overlay.alpha = OVERLAY_ALPHA_CLOSE + (OVERLAY_ALPHA - OVERLAY_ALPHA_CLOSE) * t;
    });
    await this.follow(viewer.clock.currentTime);
  }

  _json(url) {
    return fetch(url).then((r) => {
      if (!r.ok) throw new Error(`${url}: ${r.status}`);
      return r.json();
    });
  }

  // One forecast file as a Grid, kept for a while.
  _grid(date, file) {
    const url = this._path(date, file);
    let grid = this.cache.get(url);
    if (!grid) {
      grid = this._json(url).then((records) => new Grid(records));
      grid.catch(() => this.cache.delete(url));
      this.cache.set(url, grid);
      while (this.cache.size > GRID_CACHE) this.cache.delete(this.cache.keys().next().value);
    }
    return grid;
  }

  async _exists(date, file) {
    try {
      return (await fetch(this._path(date, file), { method: "HEAD" })).ok;
    } catch (e) {
      return false;
    }
  }

  // The forecast step nearest the clock: Earth keeps them as YYYY/MM/DD/HHMM-<name>-gfs-1.0.json.
  _step(time) {
    const ms = Cesium.JulianDate.toDate(time).getTime();
    const step = STEP_HOURS * 3600e3;
    return new Date(Math.round(ms / step) * step);
  }

  _path(date, file) {
    const d = date;
    return `${this.base}/${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/` +
           `${pad(d.getUTCHours())}00-${file}-gfs-1.0.json`;
  }

  async follow(time) {
    if (!this._show) return;  // off: nothing loaded until it's on again
    const date = this._step(time);
    const key = `${date.toISOString()} ${this.height} ${this.overlayName}`;
    if (key === this.key || this.loading === key) return;
    const newStep = !this.valid || this.valid.getTime() !== date.getTime();
    this.loading = key;
    try {
      if (newStep) {
        this.available.ft1000 = await this._exists(date, HEIGHTS.ft1000.files.wind);
        if (this.loading !== key) return;
      }
      const files = HEIGHTS[this.height].files;
      const overlay = overlayAt(this.overlayName, this.height);  // null: no overlay
      const names = [...new Set(["wind", ...(overlay ? overlay.needs : [])])];
      const loaded = await Promise.all(names.map((n) => this._grid(date, files[n])));
      if (this.loading !== key) return;  // the clock or the menu moved on meanwhile
      const grids = Object.fromEntries(names.map((n, i) => [n, loaded[i]]));
      this.streaks.setGrid(grids.wind);
      const values = overlay ? derive(grids, overlay) : null;
      if (overlay) await this._setOverlay(values, overlay);
      else this._clearOverlay();
      Object.assign(this, { key, grids, values, overlayDef: overlay, windGrid: grids.wind, valid: date, error: null, missing: false });
      this._showParts();
      const h = grids.wind.header;
      this.run = { ref: h.refTime, hours: h.forecastTime };
      this.status = `Weather: GFS ${h.refTime.slice(5, 13).replace("T", " ")}z +${h.forecastTime} h`;
    } catch (e) {
      if (this.loading !== key) return;  // a newer step or choice is loading: its answer counts
      console.error(e);
      const label = HEIGHTS[this.height].label;
      this.error = `No ${label} forecast for ${date.toISOString().slice(0, 13)}z`;
      this.status = "Weather: " + this.error;
      this.key = key;  // don't ask again every tick
      // Nothing to show for this time: the menu's date moves on, and the colours, streaks and spot readings go.
      Object.assign(this, { valid: date, windGrid: null, values: null, run: null, missing: true });
      this._showParts();
    } finally {
      if (this.loading === key) this.loading = null;
      this._changed();
    }
  }

  async _setOverlay(grid, overlay) {
    const url = await overlayImage(grid, overlay);
    const provider = await Cesium.SingleTileImageryProvider.fromUrl(url, {
      rectangle: Cesium.Rectangle.fromDegrees(-180, -90, 180, 90),
    });
    const layers = this.globe.viewer.imageryLayers;
    const layer = layers.addImageryProvider(provider);
    layer.alpha = OVERLAY_ALPHA;
    layer.show = this._show;
    // Keep the old picture until the new one has drawn, so the colours don't blink.
    const old = this.overlay, oldUrl = this.overlayUrl;
    this.overlay = layer;
    this.overlayUrl = url;
    if (old) setTimeout(() => { layers.remove(old, true); URL.revokeObjectURL(oldUrl); }, 1500);
  }

  _clearOverlay() {
    if (!this.overlay) return;
    this.globe.viewer.imageryLayers.remove(this.overlay, true);
    URL.revokeObjectURL(this.overlayUrl);
    this.overlay = this.overlayUrl = null;
  }

  // The weather at a point for the step shown: wind speed (m/s) and the direction it comes from (degrees),
  // and the overlay's value there.
  reading(lon, lat) {
    const g = this.windGrid;
    if (!g) return null;
    const u = g.at(0, lon, lat), v = g.at(1, lon, lat);
    return { speed: Math.hypot(u, v), from: (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360,
             value: this.values ? this.values.at(0, lon, lat) : null, overlay: this.overlayDef };
  }
}
