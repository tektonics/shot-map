// The map layer: the server's maps (every PMTiles file it holds) as picture tiles, drawn on the server by
// tileserver-gl (the map-pictures service) with Project N.O.M.A.D.'s map style. Night mode asks for the same map in
// Protomaps' dark colours (map-pictures.py writes both styles).
// Copyright 2026 Lono Collective. Licensed under Apache-2.0.
import * as Cesium from "cesium";
import { serverMaps } from "./globe.js";

const PICTURES = { light: "/gl/styles/light/512/{z}/{x}/{y}.png", dark: "/gl/styles/dark/512/{z}/{x}/{y}.png" };

export class MapLayer {
  constructor({ dark = false, maximumLevel = 17, brightness = 1 } = {}) {
    this.id = "map";
    this._dark = dark;
    this.maximumLevel = maximumLevel;  // the map files stop at 15; 16 and 17 are drawn larger, for sharp street names
    this.brightness = brightness;
    this._show = true;
    this.row = { name: "Map", color: "#9aa38f", note: "OpenStreetMap, with names" };
    this.status = "Map: loading";
    this.problem = null;  // for the status line: why the map can't be drawn
  }

  get show() { return this._show; }
  set show(on) {  // off: the plain dark ground, and Cesium asks for no map tiles
    this._show = on;
    if (this.imagery) this.imagery.show = on;
  }

  get dark() { return this._dark; }
  set dark(on) {  // night mode: the dark map, or the light one
    if (on === this._dark) return;
    this._dark = on;
    if (this.imagery) this._swap();
  }

  async attach(globe) {
    const maps = await serverMaps();
    if (!maps.length) {
      this.problem = "Map: none to show. Is the map-pictures service running, and has get-maps.py downloaded a map?";
      throw new Error("no maps from the map-pictures service");
    }
    this.globe = globe;
    this.imagery = this._add(0);  // under every other picture layer
    this.maps = maps;
    this.status = "Map: " + maps.map((m) => m.name).join(", ");
  }

  // The light or dark pictures as a picture layer at that place in the globe's list.
  _add(index) {
    const provider = new Cesium.UrlTemplateImageryProvider({
      url: PICTURES[this._dark ? "dark" : "light"],
      tilingScheme: new Cesium.WebMercatorTilingScheme(),
      tileWidth: 512,
      tileHeight: 512,
      maximumLevel: this.maximumLevel,
      hasAlphaChannel: false,
      credit: new Cesium.Credit("Map: Protomaps © OpenStreetMap contributors"),
    });
    let failed = 0;
    provider.errorEvent.addEventListener((e) => {
      failed++;
      this.status = `Map: ${failed} tiles failed`;
      this.problem = "Map: some of it didn't load. Is the map-pictures service running?";
    });
    const imagery = this.globe.viewer.imageryLayers.addImageryProvider(provider, index);
    imagery.brightness = this.brightness;
    imagery.show = this._show;
    return imagery;
  }

  // The other pictures go just above the ones shown, which stay until the globe has every tile it needs, so the
  // map doesn't go blank while they load.
  _swap() {
    const layers = this.globe.viewer.imageryLayers, globe = this.globe.viewer.scene.globe;
    const old = this.imagery;
    this.imagery = this._add(layers.indexOf(old) + 1);
    this.problem = null;
    const drop = () => { if (layers.contains(old)) layers.remove(old, true); };
    if (!this._show) return drop();
    const stop = globe.tileLoadProgressEvent.addEventListener((queued) => {
      if (queued === 0 && globe.tilesLoaded) {
        stop();
        drop();
      }
    });
  }
}
