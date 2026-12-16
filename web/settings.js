// What this device remembers about Lono Earth (the layers' switches, the Layers panel and status line folded or
// not, the weather menu's choices), and the view kept in the page's address, so a link or a reload opens the same
// place.
// Copyright 2026 Lono Collective. Licensed under Apache-2.0.
import * as Cesium from "cesium";

const KEY = "lono-earth";

export const settings = {
  all() {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; }  // private mode, or bad JSON
  },
  get(name) { return this.all()[name]; },
  set(name, value) {
    try { localStorage.setItem(KEY, JSON.stringify({ ...this.all(), [name]: value })); } catch (e) { /* private mode */ }
  },
};

// Each layer's switch in the Layers panel: on unless this device turned it off.
export function switchOn(id) {
  return (settings.get("layers") || {})[id] !== false;
}

export function keepSwitch(id, on) {
  settings.set("layers", { ...settings.get("layers"), [id]: on });
}

// The view in the address: #view=lat,lon,height,heading,pitch (degrees, 5 decimals: about 1 m; metres; degrees).
export function viewFromAddress(hash = location.hash) {
  const m = /(?:^#|&)view=([-0-9.,]+)/.exec(hash);
  if (!m) return null;
  const [lat, lon, height, heading = 0, pitch = -35] = m[1].split(",").map(Number);
  if (![lat, lon, height, heading, pitch].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || height <= 0) return null;
  return { lat, lon, height, heading, pitch };
}

export function showView(camera, v, duration = 0) {
  const options = {
    destination: Cesium.Cartesian3.fromDegrees(v.lon, v.lat, v.height),
    orientation: { heading: Cesium.Math.toRadians(v.heading), pitch: Cesium.Math.toRadians(v.pitch), roll: 0 },
  };
  if (duration) camera.flyTo({ ...options, duration });
  else camera.setView(options);
}

// Keeps the address in step with the camera, without adding to the browser's history; a link pasted into the
// address bar moves the camera there.
export function keepViewInAddress(camera) {
  let written = location.hash;
  camera.moveEnd.addEventListener(() => {
    const c = camera.positionCartographic, deg = Cesium.Math.toDegrees;
    const hash = "#view=" + [deg(c.latitude).toFixed(5), deg(c.longitude).toFixed(5), Math.round(c.height),
                             (Math.round(deg(camera.heading) * 10) / 10 % 360).toFixed(1), deg(camera.pitch).toFixed(1)].join(",");
    if (hash !== location.hash) history.replaceState(null, "", location.pathname + location.search + hash);
    written = hash;
  });
  window.addEventListener("hashchange", () => {
    if (location.hash === written) return;
    const v = viewFromAddress();
    if (v) showView(camera, v, 1.5);
  });
}
