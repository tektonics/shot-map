// earth.nullschool's menu, bottom left: the date of the weather shown, its source, the colour scale, time steps,
// the grid, wind streaks on or off, the height, the overlay, the live radar (radar.js) and clouds (satellite.js),
// and the readings at a spot clicked on the globe.
// As in Earth, clicking a value or the scale changes its units, and clicking "weather" folds the menu.
// This device remembers the choices (settings.js). While the weather is switched off (Layers panel), the menu is
// folded to one line, and the spot and grid are hidden.
import * as Cesium from "cesium";
import { HEIGHTS, OVERLAYS, WIND_UNITS, overlayAt, show } from "./overlays.js";
import { settings } from "./settings.js";

const CSS = `
#wx-menu { position: absolute; left: 8px; bottom: 34px; width: 452px; max-width: calc(100% - 16px); box-sizing: border-box;
  padding: 8px 12px 9px; border-radius: 6px; background: rgba(8, 8, 8, 0.78); color: #d8d8d8;
  font: 13px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; user-select: none; z-index: 2; }
#wx-menu .r { display: flex; gap: 10px; }
#wx-menu .k { width: 58px; flex: none; color: #8a8a8a; text-align: right; }
#wx-menu .v { flex: 1; min-width: 0; }
#wx-menu .it { cursor: pointer; padding: 0 3px; border-radius: 3px; white-space: nowrap; }
#wx-menu .it:hover { background: rgba(255, 255, 255, 0.12); }
#wx-menu .it.on { color: #fff; background: rgba(255, 255, 255, 0.2); }
#wx-menu .it.dim { color: #5c5c5c; }
#wx-menu .title { font-size: 16px; color: #fff; }
#wx-menu .muted { color: #8a8a8a; }
#wx-menu .run { white-space: nowrap; }  /* "run 12-16 12z +120 h" stays on one line */
#wx-menu .spot { color: #ffe066; }
#wx-menu canvas { vertical-align: middle; border-radius: 2px; cursor: pointer; }
#wx-menu.folded .body, #wx-menu.off .body { display: none; }
.cesium-viewer-bottom { left: auto; right: 4px; }
`;

const GRID_HEIGHT = 30;  // metres: the grid's dots float just above the ground

// The live layers' rows: Loop, Now or Off, and the time of the picture shown.
const LIVE = {
  radar: { label: "Radar", title: "Live US weather radar: NOAA nowCOAST, from NWS's MRMS mosaic" },
  satellite: { label: "Satellite", title: "Live clouds, in the infrared: NOAA's GOES-East and GOES-West, from NASA GIBS" },
};

const two = (n) => String(n).padStart(2, "0");
const item = (act, text, { on = false, dim = false, title = "" } = {}) =>
  `<span class="it${on ? " on" : ""}${dim ? " dim" : ""}" data-act="${act}"${title ? ` title="${title}"` : ""}>${text}</span>`;
const place = (lat, lon) =>
  `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? "E" : "W"}`;

export class WeatherMenu {
  // live: { radar, satellite }, either null when it isn't on the globe.
  constructor(globe, weather, live = {}) {
    this.globe = globe;
    this.weather = weather;
    this.live = Object.keys(LIVE).map((id) => live[id]).filter(Boolean);
    this.utc = false;
    this.units = new Map();  // a units list -> the index chosen
    this.spot = null;        // { lon, lat } in degrees
    this.hint = "";
    const style = document.createElement("style");
    style.textContent = CSS;
    document.head.appendChild(style);
    this.el = document.createElement("div");
    this.el.id = "wx-menu";
    globe.viewer.container.appendChild(this.el);
    const saved = settings.get("menu") || {};
    this.utc = saved.utc === true;
    for (const [name, i] of Object.entries(saved.units || {})) {
      const list = name === "wind" ? WIND_UNITS : OVERLAYS[name] && OVERLAYS[name].units;
      if (list && Number.isInteger(i) && i >= 0 && i < list.length) this.units.set(list, i);
    }
    this.el.classList.toggle("folded", saved.folded === true);
    this.el.addEventListener("click", (e) => {
      const t = e.target.closest("[data-act]");
      if (t) this.act(t.dataset.act);
    });
    this.marker = globe.viewer.entities.add({
      show: false,
      point: { pixelSize: 13, color: Cesium.Color.TRANSPARENT, outlineColor: Cesium.Color.fromCssColorString("#ffe066"),
               outlineWidth: 2.5, disableDepthTestDistance: Number.POSITIVE_INFINITY },
    });
    this.gridOn = false;
    globe.onClick((position) => this.pick(position));
    weather.onChange(() => { this.render(); this.save(); });
    for (const layer of this.live) layer.onChange(() => this.renderLive());
    this.render();
  }

  // The choices this device remembers; the weather layer's own (overlay, height, streaks) are read back in index.html.
  save() {
    const w = this.weather, units = {}, saved = settings.get("menu") || {};
    for (const [list, i] of this.units) {
      units[list === WIND_UNITS ? "wind" : Object.keys(OVERLAYS).find((name) => OVERLAYS[name].units === list)] = i;
    }
    const modes = Object.fromEntries(Object.keys(LIVE).map((id) => [id, this.liveLayer(id)?.mode ?? saved[id]]));
    settings.set("menu", { utc: this.utc, units, folded: this.el.classList.contains("folded"),
                           overlay: w.overlayName, height: w.height, animate: w.animate, ...modes });
  }

  liveLayer(id) { return this.live.find((l) => l.id === id); }

  unit(list) { return list[this.units.get(list) || 0]; }
  nextUnit(list) {
    this.units.set(list, ((this.units.get(list) || 0) + 1) % list.length);
    this.save();
    this.render();
  }

  act(act) {
    const w = this.weather, [what, arg] = act.split(":");
    this.hint = "";
    switch (what) {
      case "fold": this.el.classList.toggle("folded"); this.save(); return;
      case "utc": this.utc = arg === "1"; this.save(); break;
      case "now": this.timeTo(Date.now()); break;
      case "step": this.timeTo(this.stepTime() + Number(arg) * 3600e3); break;
      case "grid": this.toggleGrid(); break;
      case "animate": w.set({ animate: arg === "1" }); return;
      case "height":
        if (!w.available[arg]) { this.hint = `${HEIGHTS[arg].label}: not downloaded for this time yet`; break; }
        // An overlay that has no value at the new height (the misery index is for the ground) falls back to Temp.
        w.set({ height: arg, ...(w.overlayName !== "none" && !overlayAt(w.overlayName, arg) ? { overlay: "temp" } : {}) });
        return;
      case "overlay": w.set({ overlay: arg }); return;
      case "radar": case "satellite": this.liveLayer(what).setMode(arg); this.save(); break;
      case "units": this.nextUnit(arg === "wind" ? WIND_UNITS : (w.overlayDef || OVERLAYS.temp).units); return;
      case "clear": this.spot = null; this.marker.show = false; break;
    }
    this.render();
  }

  // The forecast step shown, as a time in ms; the clock moves in steps of 3 hours from there.
  stepTime() {
    const ms = Cesium.JulianDate.toDate(this.globe.clock.currentTime).getTime(), step = 3 * 3600e3;
    return Math.round(ms / step) * step;
  }

  timeTo(ms) {
    const clock = this.globe.clock;
    const start = Cesium.JulianDate.toDate(clock.startTime).getTime(), stop = Cesium.JulianDate.toDate(clock.stopTime).getTime();
    clock.currentTime = Cesium.JulianDate.fromDate(new Date(Math.min(Math.max(ms, start), stop)));
  }

  pick(position) {
    if (!this.weather.show) return;
    const scene = this.globe.viewer.scene;
    const hit = scene.camera.pickEllipsoid(position, scene.globe.ellipsoid);
    if (!hit) return;
    const c = Cesium.Cartographic.fromCartesian(hit);
    this.spot = { lon: Cesium.Math.toDegrees(c.longitude), lat: Cesium.Math.toDegrees(c.latitude) };
    this.marker.position = Cesium.Cartesian3.fromDegrees(this.spot.lon, this.spot.lat, 0);
    this.marker.show = true;
    this.render();
  }

  // The forecast's grid points, 1° apart, as Earth's Grid button shows them.
  toggleGrid() {
    this.gridOn = !this.gridOn;
    if (this.grid || !this.gridOn) return;
    this.grid = this.globe.viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());
    const color = Cesium.Color.WHITE.withAlpha(0.55);
    for (let lat = -90; lat <= 90; lat++) {
      for (let lon = -180; lon < 180; lon++) {
        this.grid.add({ position: Cesium.Cartesian3.fromDegrees(lon, lat, GRID_HEIGHT), pixelSize: 2.5, color });
      }
    }
  }

  dateText() {
    const d = this.weather.valid;
    if (!d) return "…";
    return this.utc
      ? `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:00`
      : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
  }

  scale(overlay) {
    const canvas = document.createElement("canvas");
    canvas.width = 220;
    canvas.height = 10;
    const g = canvas.getContext("2d"), [lo, hi] = overlay.bounds;
    for (let x = 0; x < canvas.width; x++) {
      const [r, gg, b] = overlay.color(lo + (hi - lo) * (x + 0.5) / canvas.width);
      g.fillStyle = `rgb(${r},${gg},${b})`;
      g.fillRect(x, 0, 1, canvas.height);
    }
    return canvas.toDataURL();
  }

  render() {
    const w = this.weather, overlay = w.overlayDef, height = w.height;
    const run = w.run ? `run ${w.run.ref.slice(5, 13).replace("T", " ")}z +${w.run.hours} h` : "";
    this.el.classList.toggle("off", !w.show);
    this.marker.show = Boolean(this.spot) && w.show;
    if (this.grid) this.grid.show = this.gridOn && w.show;
    const rows = [
      ["", w.show
        ? `${item("fold", "weather", { title: "Fold or open the menu" })} &nbsp;<span>${this.dateText()}</span> ` +
          `${item("utc:0", "Local", { on: !this.utc })} ⇄ ${item("utc:1", "UTC", { on: this.utc })}`
        : `<span class="title" title="The weather is off: its switch is in Layers, top right">weather</span> ` +
          `&nbsp;<span class="muted">Weather off</span>`],
      ["Data", `GFS / NCEP / US National Weather Service <span class="muted run">${run}</span>`],
    ];
    if (overlay) {
      const u = this.unit(overlay.units);
      const [lo, hi] = overlay.bounds.map((v) => u.conv(v).toFixed(u.precision === 3 ? 1 : 0));
      rows.push(["Scale", `<span class="muted">${lo}</span> <img data-act="units:overlay" title="Change units" ` +
                 `src="${this.scale(overlay)}" style="vertical-align:middle;cursor:pointer;border-radius:2px"> ` +
                 `<span class="muted">${hi}</span> ${item("units:overlay", u.label, { title: "Change units" })}`]);
    }
    rows.push(
      ["Control", `${item("now", "Now", { title: "Back to the present" })} &nbsp;` +
                  `${item("step:-24", "«", { title: "A day back" })} ${item("step:-3", "‹", { title: "3 hours back" })} ` +
                  `${item("step:3", "›", { title: "3 hours ahead" })} ${item("step:24", "»", { title: "A day ahead" })} &nbsp;` +
                  `${item("grid", "Grid", { on: this.gridOn, title: "The forecast's points, 1° apart" })}`],
      ["Animate", `${item("animate:1", "Wind", { on: w.animate })} ${item("animate:0", "None", { on: !w.animate })}`],
      ["Height", Object.entries(HEIGHTS).map(([k, h]) =>
        item(`height:${k}`, h.label, { on: k === height, dim: !w.available[k], title: h.title })).join(" ")],
      ["Overlay", Object.entries(OVERLAYS).filter(([k]) => overlayAt(k, height)).map(([k, o]) =>
        item(`overlay:${k}`, o.label, { on: k === w.overlayName, title: o.title })).join(" ") + " " +
        item("overlay:none", "None", { on: w.overlayName === "none" })],
    );
    for (const l of this.live) {
      rows.push([`<span title="${LIVE[l.id].title}">${LIVE[l.id].label}</span>`,
        `${item(`${l.id}:loop`, "Loop", { on: l.mode === "loop", title: "The past hour, over and over" })} ` +
        `${item(`${l.id}:now`, "Now", { on: l.mode === "now", title: "The newest picture" })} ` +
        `${item(`${l.id}:off`, "Off", { on: l.mode === "off" })} &nbsp;<span class="live-time muted" data-live="${l.id}"></span>`]);
    }
    if (this.spot) {
      const r = w.reading(this.spot.lon, this.spot.lat);
      let text = "";
      if (r) {
        const wu = this.unit(WIND_UNITS);
        text = `Wind ${item("units:wind", show(r.speed, wu), { title: "Change units" })} from ${Math.round(r.from)}°`;
        if (r.overlay && r.overlay !== OVERLAYS.wind && Number.isFinite(r.value)) {
          text += ` &nbsp;${r.overlay.label} ${item("units:overlay", show(r.value, this.unit(r.overlay.units)), { title: "Change units" })}`;
        }
      }
      rows.push(["<span class=spot>Spot</span>", `${place(this.spot.lat, this.spot.lon)} ` +
                 `${item("clear", "×", { title: "Clear the spot" })}<br>${text}`]);
    }
    const note = w.error || this.hint;
    this.el.innerHTML = rows.map(([k, v], i) => (i === 1 ? '<div class="body">' : "") +
      `<div class="r"><span class="k">${k === "" ? "" : k}</span><span class="v">${v}</span></div>`).join("") +
      (note ? `<div class="r"><span class="k"></span><span class="v muted">${note}</span></div>` : "") + "</div>";
    const fold = this.el.querySelector('[data-act="fold"]');
    if (fold) fold.classList.add("title");
    this.renderLive();
  }

  // The time of each live picture shown, which changes every 0.4 s in the radar's loop: only its own text is
  // rewritten.
  renderLive() {
    for (const l of this.live) {
      const el = this.el.querySelector(`.live-time[data-live="${l.id}"]`);
      if (!el) continue;
      let text = "";
      if (l.mode !== "off" && !l.near) text = "only at the present";
      else if (l.current) {
        const d = new Date(l.current.time);
        text = this.utc ? `${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC` : `${two(d.getHours())}:${two(d.getMinutes())}`;
      }
      if (el.textContent !== text) el.textContent = text;
    }
  }
}
