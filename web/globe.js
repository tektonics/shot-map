// The base globe: one Cesium viewer, one clock for every layer, and the place it opens on.
// A layer is an object with an id, a show switch, a status line, a row for the Layers panel (layers.js) and
// attach(globe); the globe holds them in order and knows nothing else about them, so later layers plug in the same way.
// Copyright 2026 Lono Collective. Licensed under Apache-2.0.
import * as Cesium from "cesium";

// The maps the server holds, most detailed first, from the map-pictures service: [{ name, bounds: [w, s, e, n], minzoom, maxzoom }].
let mapList = null;
export function serverMaps() {
  mapList ||= fetch("/gl/data.json").then((r) => r.ok ? r.json() : []).catch(() => []).then((list) => list
    .map((d) => ({ name: (/\/data\/([^/]+)\//.exec((d.tiles || [""])[0]) || [])[1], bounds: d.bounds, minzoom: d.minzoom, maxzoom: d.maxzoom }))
    .filter((m) => m.name && m.bounds)
    .sort((x, y) => y.maxzoom - x.maxzoom));
  return mapList;
}

// Where the globe opens: the start setting (START_LAT/START_LON, in config.js), else the middle of the most detailed
// map the server holds, else nowhere in particular (the whole world is shown).
export async function startPlace() {
  const start = window.MAP_START;
  if (start && Number.isFinite(start.lat) && Number.isFinite(start.lon)) return { lat: start.lat, lon: start.lon, from: "start" };
  const maps = await serverMaps();
  if (!maps.length) return null;
  const [w, s, e, n] = maps[0].bounds;
  return { lat: (s + n) / 2, lon: (w + e) / 2, from: maps[0].name + " map" };
}

const MIN_DOWN_DEGREES = 15;  // the camera looks at least this far below the horizon

const ICONS = {
  layers: `<svg viewBox="0 0 32 32" width="28" height="28" fill="none" stroke="#edffff" stroke-width="1.6" stroke-linejoin="round">
    <path d="M16 7l10 5-10 5-10-5z"/><path d="M6 16.5l10 5 10-5"/><path d="M6 21l10 5 10-5"/></svg>`,
  world: `<svg viewBox="0 0 32 32" width="28" height="28" fill="none" stroke="#edffff" stroke-width="1.6">
    <circle cx="16" cy="16" r="10"/><ellipse cx="16" cy="16" rx="4.5" ry="10"/>
    <path d="M6 16h20M7.5 11h17M7.5 21h17"/></svg>`,
  north: `<svg viewBox="0 0 32 32" width="28" height="28"><g class="needle">
    <path d="M16 5l4.5 11h-9z" fill="#e8584a"/><path d="M16 27l-4.5-11h9z" fill="#edffff"/>
    <circle cx="16" cy="16" r="1.6" fill="#303336"/></g></svg>`,
  night: `<svg viewBox="0 0 32 32" width="28" height="28" fill="none" stroke="#edffff" stroke-width="1.6" stroke-linejoin="round">
    <path class="moon" d="M25 16.8A9 9 0 1 1 15.2 7a7 7 0 0 0 9.8 9.8z"/></svg>`,
};

export class Globe {
  constructor(container, { msaa } = {}) {
    this.viewer = new Cesium.Viewer(container, {
      msaaSamples: msaa || 1,  // anti-aliasing makes thin lines very slow on weak graphics (Intel HD 4600: 4 frames/s instead of 15)
      baseLayer: false,                         // the map layer is a layer like the others
      terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      scene3DOnly: true,
      orderIndependentTranslucency: false,
      baseLayerPicker: false, geocoder: false, homeButton: true, sceneModePicker: false, navigationHelpButton: false,
      fullscreenButton: false, infoBox: false, selectionIndicator: false,
      animation: false, timeline: true, shouldAnimate: true,  // the weather menu has the time steps
    });
    this.layers = [];
    this.clicks = [];
    const scene = this.viewer.scene;
    // A click on the globe goes to each layer that asked for clicks, in turn, until one says it was for it.
    const events = this.viewer.cesiumWidget.screenSpaceEventHandler;
    events.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);  // don't follow a marker on a double click
    events.setInputAction((click) => this.clicks.some((f) => f(click.position)), Cesium.ScreenSpaceEventType.LEFT_CLICK);
    scene.globe.baseColor = Cesium.Color.fromCssColorString("#0e140e");
    scene.globe.showGroundAtmosphere = false;  // it greys the map out from afar
    scene.debugShowFramesPerSecond = false;
    // Light from over the viewer's shoulder, whatever the clock's time, so walls read the same day and night.
    const light = new Cesium.DirectionalLight({ direction: new Cesium.Cartesian3(0, 0, -1) });
    scene.light = light;
    const up = new Cesium.Cartesian3(), dir = new Cesium.Cartesian3();
    scene.preRender.addEventListener(() => {
      const camera = scene.camera;
      scene.globe.ellipsoid.geodeticSurfaceNormal(camera.positionWC, up);
      Cesium.Cartesian3.multiplyByScalar(up, -0.8, up);
      Cesium.Cartesian3.add(camera.directionWC, up, dir);
      Cesium.Cartesian3.add(dir, Cesium.Cartesian3.multiplyByScalar(camera.rightWC, 0.6, new Cesium.Cartesian3()), dir);
      Cesium.Cartesian3.normalize(dir, light.direction);
    });
    // The camera never looks higher than 15° below the horizon, so it can't end up facing the sky.
    // Cesium's own limit covers tilting (Ctrl or middle drag; its angle counts from straight down); the check
    // below catches its free-look mode, which ignores that limit.
    const lowest = Cesium.Math.toRadians(-MIN_DOWN_DEGREES);
    scene.screenSpaceCameraController.maximumTiltAngle = Cesium.Math.toRadians(90 - MIN_DOWN_DEGREES);
    scene.preRender.addEventListener(() => {
      const camera = scene.camera;
      if (camera.pitch > lowest && camera.positionCartographic.height < 500e3) {
        camera.setView({ orientation: { heading: camera.heading, pitch: lowest, roll: 0 } });
      }
    });
    // Frames per second, one number a second, for the status line and tests.
    this.fps = [];
    let frames = 0, since = performance.now();
    scene.postRender.addEventListener(() => {
      frames++;
      const now = performance.now();
      if (now - since >= 1000) {
        this.fps.push(Math.round(frames * 1000 / (now - since)));
        if (this.fps.length > 600) this.fps.shift();
        frames = 0;
        since = now;
      }
    });
  }

  get clock() { return this.viewer.clock; }

  // The one clock: runs in real time from now, over the span the layers have data for (the forecast's).
  setTimeSpan(start, stop, now = new Date()) {
    this.span = { start, stop };
    this._run(start, stop, new Date(Math.min(Math.max(now.getTime(), start.getTime()), stop.getTime())), 1);
  }

  _run(start, stop, at, speed) {
    const clock = this.viewer.clock;
    clock.startTime = Cesium.JulianDate.fromDate(start);
    clock.stopTime = Cesium.JulianDate.fromDate(stop);
    clock.currentTime = Cesium.JulianDate.fromDate(at);
    clock.clockRange = Cesium.ClockRange.CLAMPED;
    clock.multiplier = speed;
    clock.shouldAnimate = true;
    this.viewer.timeline.zoomTo(clock.startTime, clock.stopTime);
  }

  async add(layer) {
    this.layers.push(layer);
    try {
      await layer.attach(this);
    } catch (e) {
      console.error(e);
      layer.status = `${layer.id}: failed (${e.message})`;
    }
    return layer;
  }

  layer(id) { return this.layers.find((l) => l.id === id); }

  // f(position) is called on a click on the globe and returns true when the click was for it. first: before the others.
  onClick(f, { first = false } = {}) {
    if (first) this.clicks.unshift(f);
    else this.clicks.push(f);
  }

  // A button in Cesium's toolbar, top right, after the house button (before it with first). icon: "layers",
  // "world", "north" or "night" (a moon, filled while the button's aria-pressed is true).
  addButton(icon, title, onClick, { first = false } = {}) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cesium-button cesium-toolbar-button";
    button.title = title;
    button.innerHTML = ICONS[icon];
    button.addEventListener("click", onClick);
    const toolbar = this.viewer.container.querySelector(".cesium-viewer-toolbar");
    if (first) toolbar.prepend(button);
    else toolbar.appendChild(button);
    if (icon === "north") {  // the needle points to north on the screen as the view turns
      const needle = button.querySelector(".needle");
      let shown = null;
      this.viewer.scene.postRender.addEventListener(() => {
        const deg = Math.round(-Cesium.Math.toDegrees(this.viewer.camera.heading));
        if (deg !== shown) {
          needle.setAttribute("transform", `rotate(${deg} 16 16)`);
          shown = deg;
        }
      });
    }
    return button;
  }

  // Turn the view so north is up, around the ground point in the middle of the screen, keeping the tilt and distance.
  northUp(duration = 1) {
    const scene = this.viewer.scene, camera = scene.camera, canvas = scene.canvas;
    const ellipsoid = scene.globe.ellipsoid;
    const target = camera.pickEllipsoid(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2), ellipsoid);
    if (!target) {
      camera.flyTo({ destination: Cesium.Cartesian3.clone(camera.positionWC),
                     orientation: { heading: 0, pitch: camera.pitch, roll: 0 }, duration });
      return;
    }
    const up = ellipsoid.geodeticSurfaceNormal(target, new Cesium.Cartesian3());
    const pitch = Math.asin(Cesium.Math.clamp(Cesium.Cartesian3.dot(camera.directionWC, up), -1, 1));  // as seen at the target
    const range = Cesium.Cartesian3.distance(camera.positionWC, target);
    camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 0), {
      offset: new Cesium.HeadingPitchRange(0, pitch, range), duration });
  }

  // Look at a place from the south: height in metres above the ground, pitch in degrees below the horizon.
  view({ lat, lon }, height, pitch, duration = 0) {
    const p = Cesium.Math.toRadians(pitch);
    const back = pitch <= -89 ? 0 : height / Math.tan(-p) / 111320;
    this.viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(lon, lat - back, height),
      orientation: { heading: 0, pitch: p, roll: 0 }, duration,
    });
  }
}
