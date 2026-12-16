// The buildings layer: building outlines from the server's maps (zoom 15 of the PMTiles files), raised to
// their height where the map has one (downtowns, mostly) and to a house's height where it hasn't.
// The outlines come from the map-pictures service (/gl/data/<map>/...), from the most detailed map that has the tile.
// Each map tile becomes one Cesium primitive, one draw call, built in this browser; only the tiles around
// what the camera looks at are kept, and none are drawn from high up, so modest graphics keep up.
import * as Cesium from "cesium";
import { readLayer, ringArea, unpacked } from "./mvt.js";
import { serverMaps } from "./globe.js";

const Z = 15;                  // the map files' most detailed zoom: about 1 km a tile, every building in it
const SHOW_BELOW = 9000;       // metres: from higher up, buildings are too small to see
const MAX_TILES = 49;          // tiles drawn at once
const KEEP = 150;              // tiles kept ready, so going back is quick
const FETCHES = 4;             // tiles asked for at once
const RETRY = 30000;           // ms before a tile that failed is asked for again
const HOUSE = 5, SHED = 3;     // metres, for buildings without a height in the map
const COLOR = Cesium.Color.fromCssColorString("#dcd6c8");

function tileOf(lon, lat, z) {
  const n = 2 ** z, rad = lat * Math.PI / 180;
  return { x: Math.floor((lon + 180) / 360 * n), y: Math.floor((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * n) };
}

// One tile's buildings as one mesh in metres east, north and up of the tile's middle.
function buildTile(arrayBuffer, x, y) {
  const layer = readLayer(arrayBuffer, "buildings");
  if (!layer || !layer.features.length) return null;
  const n = 2 ** Z, ext = layer.extent;
  const lonOf = (tx) => (x + tx / ext) / n * 360 - 180;
  const latOf = (ty) => Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + ty / ext) / n))) * 180 / Math.PI;
  const center = Cesium.Cartesian3.fromDegrees(lonOf(ext / 2), latOf(ext / 2));
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(center);
  const toLocal = Cesium.Matrix4.inverseTransformation(enu, new Cesium.Matrix4());
  const world = new Cesium.Cartesian3(), local = new Cesium.Cartesian3();
  const pos = [], nor = [], idx = [];
  let buildings = 0, withHeight = 0;

  const localRing = (ring) => {
    const out = [];
    for (let i = 0; i < ring.length; i += 2) {
      Cesium.Cartesian3.fromDegrees(lonOf(ring[i]), latOf(ring[i + 1]), 0, undefined, world);
      Cesium.Matrix4.multiplyByPoint(toLocal, world, local);
      out.push(local.x, local.y, local.z);
    }
    return out;
  };

  const addPolygon = (rings, props) => {
    const outer = rings[0];
    const flat = [];
    for (let i = 0; i < outer.length; i += 3) flat.push(outer[i], outer[i + 1]);
    const area = ringArea(flat);  // in square metres; above 0 when the outline runs anticlockwise
    if (Math.abs(area) < 4) return;
    const known = Number.isFinite(props.height) && props.height > 0;
    const top = known ? props.height : Math.abs(area) < 40 ? SHED : HOUSE;
    const bottom = Number.isFinite(props.min_height) ? props.min_height : 0;
    if (top <= bottom) return;
    buildings++;
    if (known) withHeight++;
    const side = area > 0 ? 1 : -1;  // walls face away from the inside, whichever way the outline runs
    // Roof: the outline and its holes, cut into triangles.
    const roof = [], holes = [];
    for (const ring of rings) {
      if (ring !== outer) holes.push(roof.length);
      for (let i = 0; i < ring.length; i += 3) roof.push(new Cesium.Cartesian2(ring[i], ring[i + 1]));
    }
    const triangles = Cesium.PolygonPipeline.triangulate(roof, holes);
    let base = pos.length / 3;

    for (const ring of rings) {
      for (let i = 0; i < ring.length; i += 3) {
        pos.push(ring[i], ring[i + 1], ring[i + 2] + top);
        nor.push(0, 0, 1);
      }
    }
    for (const t of triangles) idx.push(base + t);
    // Walls: one quad for each edge of each ring.
    for (const ring of rings) {
      const m = ring.length / 3;
      for (let a = 0; a < m; a++) {
        const b = (a + 1) % m;
        const ax = ring[a * 3], ay = ring[a * 3 + 1], az = ring[a * 3 + 2];
        const bx = ring[b * 3], by = ring[b * 3 + 1], bz = ring[b * 3 + 2];
        const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
        if (len < 0.01) continue;
        const nx = side * dy / len, ny = -side * dx / len;
        base = pos.length / 3;
        pos.push(ax, ay, az + bottom, bx, by, bz + bottom, bx, by, bz + top, ax, ay, az + top);
        nor.push(nx, ny, 0, nx, ny, 0, nx, ny, 0, nx, ny, 0);
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
  };

  for (const f of layer.features) {
    if (f.type !== 3) continue;
    // A polygon is an outer ring and the holes after it.
    let polygon = null;
    for (const ring of f.rings) {
      if (ring.length < 6) continue;
      const a = ringArea(ring);
      if (a > 0) {
        if (polygon) addPolygon(polygon, f.properties);
        polygon = [localRing(ring)];
      } else if (a < 0 && polygon) {
        polygon.push(localRing(ring));
      }
    }
    if (polygon) addPolygon(polygon, f.properties);
  }
  if (!idx.length) return null;
  const positions = new Float64Array(pos);
  const geometry = new Cesium.Geometry({
    attributes: {
      position: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: positions }),
      normal: new Cesium.GeometryAttribute({ componentDatatype: Cesium.ComponentDatatype.FLOAT, componentsPerAttribute: 3, values: new Float32Array(nor) }),
    },
    indices: positions.length / 3 > 65535 ? new Uint32Array(idx) : new Uint16Array(idx),
    primitiveType: Cesium.PrimitiveType.TRIANGLES,
    boundingSphere: Cesium.BoundingSphere.fromVertices(positions),
  });
  return { geometry, enu, buildings, withHeight, vertices: positions.length / 3 };
}

export class BuildingsLayer {
  constructor() {
    this.id = "buildings";
    this._show = true;
    this.row = { name: "Buildings", color: "#dcd6c8", note: "3D, close up" };
    this.tiles = new Map();  // "x/y": { state: "loading" | "ready" | "empty" | "failed", primitive, used, retry }
    this.ready = [];         // built tiles waiting to be handed to the globe, one or two a frame
    this.fetching = 0;
    this.warned = new Set();  // tiles already warned about
    this.status = "Buildings: none in view";
    this.stats = { tiles: 0, buildings: 0, withHeight: 0, vertices: 0, buildMs: 0 };
  }

  get show() { return this._show; }
  set show(on) {
    this._show = on;
    if (this.collection) this.collection.show = on;
  }

  attach(globe) {
    this.viewer = globe.viewer;
    this.collection = this.viewer.scene.primitives.add(new Cesium.PrimitiveCollection());
    this.collection.show = this._show;
    this.appearance = new Cesium.PerInstanceColorAppearance({ flat: false, faceForward: true, translucent: false, closed: false });
    this.viewer.scene.preRender.addEventListener(() => this._frame());
  }

  // Which tiles to draw: those around the ground point in the middle of the screen, nearest first.
  _wanted() {
    const scene = this.viewer.scene, camera = scene.camera;
    const height = camera.positionCartographic.height;
    if (height > SHOW_BELOW) return [];
    const ellipsoid = scene.globe.ellipsoid;
    const look = camera.pickEllipsoid(new Cesium.Cartesian2(scene.canvas.clientWidth / 2, scene.canvas.clientHeight / 2), ellipsoid)
      || ellipsoid.scaleToGeodeticSurface(camera.positionWC, new Cesium.Cartesian3());
    const ground = ellipsoid.scaleToGeodeticSurface(camera.positionWC, new Cesium.Cartesian3());
    const reach = Math.max(1200, Math.min(4500, Math.max(height * 1.5, Cesium.Cartesian3.distance(look, ground) * 1.3)));
    const c = Cesium.Cartographic.fromCartesian(look);
    const lon = Cesium.Math.toDegrees(c.longitude), lat = Cesium.Math.toDegrees(c.latitude);
    const t = tileOf(lon, lat, Z);
    const size = 40075016.686 * Math.cos(c.latitude) / 2 ** Z;
    const r = Math.ceil(reach / size);
    const list = [];
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const d = Math.hypot(dx, dy) * size;
      if (d <= reach + size) list.push({ key: `${t.x + dx}/${t.y + dy}`, x: t.x + dx, y: t.y + dy, d });
    }
    return list.sort((a, b) => a.d - b.d).slice(0, MAX_TILES);
  }

  _frame() {
    if (!this._show) return;  // off: no tiles asked for or built
    const now = performance.now();
    if (!this._lastPlan || now - this._lastPlan > 150) {
      this._lastPlan = now;
      this._plan(now);
    }
    // Hand over at most two built tiles a frame: the globe turns each into a draw call on its next frame.
    for (let n = 0; n < 2 && this.ready.length; n++) {
      const { key, built } = this.ready.shift();
      const tile = this.tiles.get(key);
      if (!tile) continue;
      tile.primitive = this.collection.add(new Cesium.Primitive({
        geometryInstances: new Cesium.GeometryInstance({ geometry: built.geometry,
          attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(COLOR) } }),
        appearance: this.appearance, modelMatrix: built.enu, asynchronous: false, allowPicking: false,
        compressVertices: true, releaseGeometryInstances: true, shadows: Cesium.ShadowMode.DISABLED,
      }));
      tile.primitive.show = this.wanted.has(key);
      tile.state = "ready";
    }
  }

  _plan(now) {
    const list = this._wanted();
    this.wanted = new Set(list.map((t) => t.key));
    for (const t of list) {
      const tile = this.tiles.get(t.key);
      if (tile && !(tile.state === "failed" && now > tile.retry)) tile.used = now;
      else if (this.fetching < FETCHES) this._load(t, now);
    }
    let shown = 0, buildings = 0, withHeight = 0, vertices = 0;
    for (const [key, tile] of this.tiles) {
      const on = this.wanted.has(key);
      if (tile.primitive) tile.primitive.show = on;
      if (on && tile.state === "ready") {
        shown++;
        buildings += tile.buildings;
        withHeight += tile.withHeight;
        vertices += tile.vertices;
      }
    }
    Object.assign(this.stats, { tiles: shown, buildings, withHeight, vertices });
    this.status = list.length ? `Buildings: ${buildings} (${withHeight} with a height) in ${shown} tiles` : "Buildings: from below 9 km";
    if (this.tiles.size > KEEP) {
      const old = [...this.tiles].filter(([k, t]) => !this.wanted.has(k) && t.state !== "loading").sort((a, b) => a[1].used - b[1].used);
      for (const [key, tile] of old.slice(0, this.tiles.size - KEEP)) {
        if (tile.primitive) this.collection.remove(tile.primitive);  // the collection destroys it
        this.tiles.delete(key);
      }
    }
  }

  // The tile from the first map, most detailed first, that covers it and has it; null when none has.
  async _fetch(x, y) {
    const n = 1 << Z, lat = (t) => Cesium.Math.toDegrees(Math.atan(Math.sinh(Math.PI * (1 - 2 * t / n))));
    const w = x / n * 360 - 180, e = (x + 1) / n * 360 - 180, s = lat(y + 1), north = lat(y);
    for (const m of await serverMaps()) {
      const [mw, ms, me, mn] = m.bounds;
      if (Z < m.minzoom || Z > m.maxzoom || !(w < me && e > mw && s < mn && north > ms)) continue;
      const r = await fetch(`/gl/data/${m.name}/${Z}/${x}/${y}.pbf`);
      if (r.status === 204 || r.status === 404) continue;
      if (!r.ok) throw new Error(`tile ${x}/${y} of ${m.name}: ${r.status}`);
      const data = await r.arrayBuffer();
      if (data.byteLength) return unpacked(data);
    }
    return null;
  }

  async _load(t, now) {
    const tile = { state: "loading", used: now, buildings: 0, withHeight: 0, vertices: 0 };
    this.tiles.set(t.key, tile);
    this.fetching++;
    try {
      const data = await this._fetch(t.x, t.y);
      if (!data) { tile.state = "empty"; return; }
      const t0 = performance.now();
      const built = buildTile(data, t.x, t.y);
      this.stats.buildMs = Math.round(performance.now() - t0);
      if (!built) { tile.state = "empty"; return; }
      Object.assign(tile, { buildings: built.buildings, withHeight: built.withHeight, vertices: built.vertices });
      this.ready.push({ key: t.key, built });
    } catch (e) {
      // Asked again in a while, not at the next look round: a tile that can't be had or read would otherwise
      // be asked for, and warned about, several times a second.
      Object.assign(tile, { state: "failed", retry: performance.now() + RETRY });
      if (!this.warned.has(t.key)) {
        this.warned.add(t.key);
        console.warn(`Buildings: tile ${t.key} not drawn:`, e);
      }
    } finally {
      this.fetching--;
    }
  }
}
