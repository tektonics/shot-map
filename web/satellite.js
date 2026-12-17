// The satellite, part of the weather: the clouds as NOAA's GOES-East and GOES-West see them in the infrared (ABI
// band 13, the "clean" longwave window at 10.3 µm), day and night alike, from NASA GIBS's map tiles. Over the map and
// the weather's colours, under the radar. Set in the weather menu.
// - Clouds only: GIBS draws the ground too, in its colour scale of how cold each spot is. Each tile is read back to
//   temperatures in the browser and drawn again: clear sky see-through; clouds whiter and less see-through the
//   colder, so the higher, their tops; the coldest (below about -50 °C, storm tops) icy blue to violet.
// - Each satellite draws where it's the nearer: GOES-East (75.2° W) east of 106.2° W, GOES-West (137.2° W) west of
//   it to the antimeridian. The Americas, the Atlantic, and the Pacific out to Hawaii and Alaska.
// - Not the edge of each satellite's disc: it sees the ground there at a steep slant, and GIBS draws even clear
//   ground there as cold as the coldest storm tops. Only within 78.5° (great circle) of the point under it: GOES-East
//   ends about 3° E at the equator, and both about 78.5° N and S under them, less away from them.
// - A picture every 10 minutes. GIBS lists each about 20 to 30 minutes after it's taken, but some of its tiles still
//   go missing on and off for minutes after that (seen up to 36 minutes after it was taken). Every 2 minutes it asks
//   GIBS which pictures it has (DescribeDomains). It uses a picture only once it's 40 minutes old (from when the
//   satellite took it) and GIBS has listed it for 5 minutes, from the moment the page opens: the newest shown is
//   about 40 to 50 minutes old. Loop: the past hour of those both satellites have. Now: the newest.
//   How they're shown, and only at the present: live.js, which it shares with the radar.
// - A picture with a tile that still didn't load isn't whole, so never ready: the one before stands in, and Loop
//   leaves it out. At the next 30-second check it's asked for again (new picture layers, all its tiles anew), till
//   it loads whole.
// - A tile GIBS answered for but hasn't got (404) only leaves such a hole. The status line asks whether this computer
//   is online only for a tile that got no answer at all (offline, DNS, refused), and the line goes once GIBS answers
//   again (a tile, or which pictures it has).
// - Fades out from 150 km above the ground down to 15 km: the pictures are about 2 km a pixel.
// - Over the light map the clouds are drawn grey, else white clouds would hardly show on it.
// Copyright 2026 Lono Collective. Licensed under Apache-2.0.
import * as Cesium from "cesium";
import { LiveLayer, LOOP_MS, timeParameter } from "./live.js";

const GIBS = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best";
const MATRIX = "GoogleMapsCompatible_Level6";  // zoom 0 to 6: about 2.4 km a pixel at the equator, 1.7 km in the US
const MAXIMUM_LEVEL = 6;
export const ASK_MS = 2 * 60e3;          // how often it asks GIBS which pictures it has
export const LOOK_BACK_MS = 3 * 3600e3;  // nothing older than this is shown
export const MIN_AGE_MS = 40 * 60e3;     // a picture is used only once it's this old, from when the satellite took it
export const SETTLE_MS = 5 * 60e3;       // and GIBS has listed it this long
export const FADE = [15e3, 150e3];        // metres above the ground: gone below the first, whole above the second
const LIGHT_GROUND = 0.6;               // over the light map the clouds are drawn this bright (grey), so they show
const SPLIT = -106.2;                     // halfway between the two satellites
// The longitude of the point under each satellite (on the equator), and west, south, east, north in degrees: its
// side, to the edge of what it sees. GOES-West's stops at the antimeridian: GIBS has gaps in its pictures past it,
// out to 141° E.
export const SATELLITES = [
  { name: "GOES-East", layer: "GOES-East_ABI_Band13_Clean_Infrared", longitude: -75.2,
    rectangle: [SPLIT, -81.3, 7, 81.3] },
  { name: "GOES-West", layer: "GOES-West_ABI_Band13_Clean_Infrared", longitude: -137.2,
    rectangle: [-180, -81.3, SPLIT, 81.3] },
];
// The edge of each satellite's disc, 81.3° (great circle) from the point under it: it sees the ground there at a
// steep slant, through so much air that GIBS draws it in its coldest colours, white and light greys, as cold as the
// coldest storm tops. Measured (both satellites, every zoom, four times of day): those start 79.25° from the point
// under it at the nearest (the north edge), 80° on GOES-East's east edge. Pixels farther than EDGE are see-through.
export const EDGE = 78.5;
const RAD = Math.PI / 180;
const CREDIT = "Satellite: NASA GIBS, NOAA GOES-East and GOES-West";

// GIBS's colour scale for band 13 (gibs.earthdata.nasa.gov/colormaps/v1.3/Clean_Longwave_Infrared_Window_Band.xml),
// coldest first, as rrggbb: one colour for each 1 °C from -92.1 to -31.1, then each 0.5 °C to 56.9, then warmer.
// Two parts are greys: -80 to -70 °C (storm tops), and -19 °C and warmer (low clouds and the ground), in the same
// greys. Everything between is in colours.
const SCALE =
  "ffffff7f007f8c0d8799198ea52696b2339dbf40a5cc4cadd959b4e566bcf272c3ff7fcbe6e6e6ccccccb1b1b19b9b9b8181816666664c4c4c" +
  "3636361b1b1b0505051a00003300004d0000660000800000990000b30000cc0000e60000ff0000ff1a00ff3300ff4d00ff6600ff8000ff9900" +
  "ffb300ffcc00ffe600ffff00e6ff00ccff00b3ff0099ff0080ff0066ff004dff0033ff001aff0000ff0000ea0a00d41300bf1d00aa26009530" +
  "00803a006a4300554d004056002a6000156900007300007d000d7a001a8100268800338f004096004c9d0059a40066ab0073b20080b9008cc0" +
  "0099c700a6ce00b2d500bfdc00cce300d9ea00e6f100f2f800ffffc5c5c5c4c4c4c2c2c2c1c1c1c0c0c0bfbfbfbdbdbdbcbcbcbbbbbbb9b9b9" +
  "b8b8b8b7b7b7b5b5b5b4b4b4b3b3b3b2b2b2b0b0b0afafafaeaeaeacacacabababaaaaaaa9a9a9a7a7a7a6a6a6a5a5a5a3a3a3a2a2a2a1a1a1" +
  "9f9f9f9e9e9e9d9d9d9c9c9c9a9a9a9999999898989696969595959494949393939191919090908f8f8f8d8d8d8c8c8c8b8b8b8a8a8a888888" +
  "8787878686868484848383838282828080807f7f7f7e7e7e7d7d7d7b7b7b7a7a7a797979777777767676757575747474727272717171707070" +
  "6e6e6e6d6d6d6c6c6c6a6a6a6969696868686767676565656464646363636161616060605f5f5f5e5e5e5c5c5c5b5b5b5a5a5a585858575757" +
  "5656565454545353535252525151514f4f4f4e4e4e4d4d4d4b4b4b4a4a4a4949494848484646464545454444444242424141414040403e3e3e" +
  "3d3d3d3c3c3c3b3b3b3939393838383737373535353434343333333232323030302f2f2f2e2e2e2c2c2c2b2b2b2a2a2a292929272727262626" +
  "2525252323232222222121211f1f1f1e1e1e1d1d1d1c1c1c1a1a1a1919191818181616161515151414141313131111111010100f0f0f0d0d0d" +
  "0c0c0c0b0b0b090909080808070707060606040404030303020202010101";
// { r, g, b, t }: each colour and the middle of its temperatures (°C), coldest first.
export const PALETTE = Array.from({ length: SCALE.length / 6 }, (_, i) => {
  const c = parseInt(SCALE.slice(6 * i, 6 * i + 6), 16);
  const t = i <= 60 ? -91.6 + i : i < SCALE.length / 6 - 1 ? -31.35 + (i - 60) * 0.5 : 57.15;
  return { r: c >> 16, g: (c >> 8) & 255, b: c & 255, t };
});
const GREY_SPREAD = 12;   // a pixel this close to grey is one of the greys (GIBS blends neighbouring colours)
const LIGHTEST_WARM = 205; // lighter greys are storm tops: the ground's and low clouds' greys stop at 197
const AGREE = 8;          // °C: a grey agrees with a coloured neighbour this near its temperature

// A grey's temperature (index: its grey, 0 to 255) read as the ground's and low clouds' greys, or as storm tops'.
const greyTemps = (part) => {
  const greys = PALETTE.filter((p) => p.r === p.g && p.g === p.b && part(p.t)).sort((a, b) => a.r - b.r);
  return Float32Array.from({ length: 256 }, (_, v) => {
    const above = greys.findIndex((p) => p.r >= v);
    if (above <= 0) return greys[above < 0 ? greys.length - 1 : 0].t;
    const a = greys[above - 1], b = greys[above];
    return a.t + (b.t - a.t) * (v - a.r) / (b.r - a.r);
  });
};
const WARM = greyTemps((t) => t > -20);
const COLD = greyTemps((t) => t <= -20);
// The coloured part, with what reading a colour as one of them mixed with grey needs.
const COLOURS = PALETTE.filter((p) => !(p.r === p.g && p.g === p.b)).map((p) => {
  const sum = p.r + p.g + p.b, squares = p.r ** 2 + p.g ** 2 + p.b ** 2;
  return { ...p, sum, squares, det: 3 * squares - sum ** 2 };
});
const BLEND = 1000;  // how much a mixed reading costs, against one closer to a colour of the scale
const readings = new Map();  // rgb -> °C, for the coloured part

// A colour's temperature: the colour of the scale it is, or that it's mixed from with a grey (GIBS blends
// neighbours: a cloud's pale cyan edge is cyan mixed with the grey beside it, not the pink that's nearer).
function colourTemp(r, g, b) {
  const key = (r << 16) | (g << 8) | b;
  let t = readings.get(key);
  if (t === undefined) {
    let best = Infinity;
    const total = r + g + b;
    const miss = (p, w, u) => (r - w * p.r - u) ** 2 + (g - w * p.g - u) ** 2 + (b - w * p.b - u) ** 2;
    for (const p of COLOURS) {
      // This colour as w of the scale's colour and 1 - w of a grey: u = (1 - w) × the grey, 0 to 255. Least
      // squares, else the best along an edge: mixed with black (u = 0) or with white (u = (1 - w) × 255).
      const dot = r * p.r + g * p.g + b * p.b;
      let w = (3 * dot - p.sum * total) / p.det, u = (total - w * p.sum) / 3;
      if (!(w > 0 && w <= 1 && u >= 0 && u <= (1 - w) * 255)) {
        const black = Math.max(0, Math.min(1, dot / p.squares));
        const white = Math.max(0, Math.min(1, ((r - 255) * (p.r - 255) + (g - 255) * (p.g - 255) + (b - 255) * (p.b - 255)) /
          ((p.r - 255) ** 2 + (p.g - 255) ** 2 + (p.b - 255) ** 2)));
        [w, u] = miss(p, black, 0) <= miss(p, white, (1 - white) * 255) ? [black, 0] : [white, (1 - white) * 255];
      }
      const score = miss(p, w, u) + BLEND * (1 - w) ** 2;
      if (score < best) [best, t] = [score, p.t];
    }
    readings.set(key, t);
  }
  return t;
}

// The temperature (°C) at each pixel of one of GIBS's tiles (RGBA), NaN where it has none. The coloured part of
// its scale reads straight back. A grey reads two ways, so each patch of greys takes the reading its coloured
// neighbours agree with: a storm top's greys border dark red (-70 °C) or pink (-81 °C), low clouds' border cyan
// (-19 °C). Only colours count, not the lighter greys read as storm tops straight away: GIBS draws the edge of the
// disc in those too, around the ground's greys. A patch with no coloured neighbour in its tile reads as the ground
// and low clouds.
export function temperatures(rgba, width, height) {
  const n = width * height, temp = new Float32Array(n).fill(NaN), grey = new Int16Array(n).fill(-1);
  const coloured = new Uint8Array(n);
  for (let i = 0, k = 0; i < n; i++, k += 4) {
    if (rgba[k + 3] < 128) continue;  // off the satellite's disc
    const r = rgba[k], g = rgba[k + 1], b = rgba[k + 2];
    if (Math.max(r, g, b) - Math.min(r, g, b) > GREY_SPREAD) [temp[i], coloured[i]] = [colourTemp(r, g, b), 1];
    else {
      const v = Math.round((r + g + b) / 3);
      if (v > LIGHTEST_WARM) temp[i] = COLD[v];
      else grey[i] = v;
    }
  }
  const seen = new Uint8Array(n), patch = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    if (grey[s] < 0 || seen[s]) continue;
    let head = 0, size = 0, warm = 0, cold = 0, edge = 0;
    seen[s] = 1;
    patch[size++] = s;
    while (head < size) {
      const i = patch[head++], x = i % width, v = grey[i];
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (j < 0 || j >= n) continue;
        if (grey[j] >= 0) {
          if (!seen[j]) {
            seen[j] = 1;
            patch[size++] = j;
          }
        } else if (coloured[j]) {
          edge++;
          if (Math.abs(WARM[v] - temp[j]) <= AGREE) warm++;
          else if (Math.abs(COLD[v] - temp[j]) <= AGREE) cold++;
        }
      }
    }
    // A storm top is ringed by its dark red and pink, so most of its edge agrees; a few sharp cloud edges in the
    // clear sky don't make it one.
    const reading = cold > warm && 2 * cold > edge ? COLD : WARM;
    for (let q = 0; q < size; q++) temp[patch[q]] = reading[grey[patch[q]]];
  }
  return temp;
}

// How each temperature (°C) is drawn, warmest first: [°C, red, green, blue, alpha]. Clear sky and the ground,
// warmer than CLEAR, are see-through.
const STOPS = [
  [4, 205, 210, 216, 0],
  [-10, 220, 224, 230, 110],
  [-30, 242, 244, 247, 185],
  [-50, 255, 255, 255, 215],
  [-62, 185, 220, 255, 228],
  [-75, 120, 150, 255, 235],
  [-90, 190, 125, 255, 240],
];
export const CLEAR = STOPS[0][0];

export function cloudColor(t) {
  if (!(t < CLEAR)) return [0, 0, 0, 0];  // warm, or no picture
  let k = 1;
  while (k < STOPS.length - 1 && t < STOPS[k][0]) k++;
  const a = STOPS[k - 1], b = STOPS[k], f = Math.min(1, (a[0] - t) / (a[0] - b[0]));
  return [1, 2, 3, 4].map((c) => Math.round(a[c] + (b[c] - a[c]) * f));
}

// Every 0.5 °C from -100 to +60, packed as the four bytes of a pixel.
const TABLE = new Uint8ClampedArray(321 * 4);
for (let i = 0; i <= 320; i++) TABLE.set(cloudColor(-100 + i / 2), i * 4);

// Draws one of GIBS's tiles (RGBA, in place) as clouds only.
export function cloudsOnly(rgba, width, height) {
  const temp = temperatures(rgba, width, height);
  for (let i = 0; i < temp.length; i++) {
    const t = temp[i], k = t === t ? Math.max(0, Math.min(320, Math.round((t + 100) * 2))) * 4 : -1;
    for (let c = 0; c < 4; c++) rgba[i * 4 + c] = k < 0 ? 0 : TABLE[k + c];
  }
}

// The edge of the disc made see-through (RGBA, in place) in one of GIBS's tiles, x, y at level as in its URL, of
// the satellite at longitude: each pixel farther than EDGE from the point under it. Rows north first, or south first
// when flipped.
export function hideDiscEdge(rgba, width, height, { x, y, level, longitude, flipped = false }) {
  const tiles = 2 ** level, cut = Math.cos(EDGE * RAD);
  const across = Float64Array.from({ length: width }, (_, i) =>
    Math.cos(((x + (i + 0.5) / width) / tiles * 360 - 180 - longitude) * RAD));
  for (let j = 0; j < height; j++) {
    const down = (y + ((flipped ? height - 1 - j : j) + 0.5) / height) / tiles;  // 0 at the map's top, 1 at its bottom
    const along = Math.cos(Math.atan(Math.sinh(Math.PI * (1 - 2 * down))));     // cos of its latitude
    for (let i = 0; i < width; i++) if (along * across[i] < cut) rgba[(j * width + i) * 4 + 3] = 0;
  }
}

// How strong the clouds are drawn at this height above the ground (m): 0 to 1.
export function fade(height) {
  const [near, far] = FADE.map(Math.log10);
  return Math.max(0, Math.min(1, (Math.log10(Math.max(height, 1)) - near) / (far - near)));
}

// The times (ms, oldest first) in GIBS's DescribeDomains answer: periods like
// 2026-12-16T19:40:00Z/2026-12-16T21:20:00Z/PT10M, and single times, comma-separated.
export function domainTimes(xml) {
  const domain = /<Domain>([^<]*)<\/Domain>/.exec(xml);
  const times = new Set();
  for (const part of domain ? domain[1].split(",") : []) {
    const [start, end = start, period = "PT10M"] = part.trim().split("/");
    const from = Date.parse(start), to = Date.parse(end), step = duration(period);
    if (!Number.isFinite(from) || !Number.isFinite(to) || !(step > 0)) continue;
    for (let t = from; t <= to && times.size < 10000; t += step) times.add(t);
  }
  return [...times].sort((a, b) => a - b);
}

function duration(period) {  // PT10M, PT1H, PT30S
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(period);
  return m ? ((Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0)) * 1000 : 0;
}

// What it asks GIBS which pictures a satellite has: the 3 hours before nowMs, the same for every viewer in the same
// 2 minutes, so GIBS's cache answers most.
export function domainsUrl(layer, nowMs) {
  const end = Math.floor(nowMs / ASK_MS) * ASK_MS;
  return `${GIBS}/1.0.0/${layer}/default/${MATRIX}/all/${timeParameter(end - LOOK_BACK_MS)}--${timeParameter(end)}.xml`;
}

export function tilesUrl(layer, time) {
  return `${GIBS}/${layer}/default/${timeParameter(time)}/${MATRIX}/{z}/{y}/{x}.png`;
}

// The times to show (ms, oldest first) from each satellite's times: only those both have, so the two halves always
// match. Loop: the past hour of them, back from the newest. Now: the newest. Off: nothing.
export function frameTimes(mode, ...satellites) {
  if (mode === "off" || !satellites.length) return [];
  const [first, ...others] = satellites;
  const both = first.filter((t) => others.every((s) => s.includes(t)));
  if (!both.length) return [];
  const newest = both.at(-1);
  return mode === "now" ? [newest] : both.filter((t) => t >= newest - LOOP_MS);
}

// The times (ms) GIBS has listed for SETTLE_MS or more, keeping when each was first listed in seen (time -> ms). In
// a first answer, only the newest counts as just listed.
export function settled(times, seen, nowMs) {
  const first = seen.size === 0;
  for (const t of seen.keys()) if (!times.includes(t)) seen.delete(t);
  for (const t of times) if (!seen.has(t)) seen.set(t, first && t !== times.at(-1) ? -Infinity : nowMs);
  return times.filter((t) => nowMs - seen.get(t) >= SETTLE_MS);
}

// The times (ms) MIN_AGE_MS old or more at nowMs. GIBS's tiles go missing on and off till then.
export function oldEnough(times, nowMs) {
  return times.filter((t) => nowMs - t >= MIN_AGE_MS);
}

// One tile drawn again as clouds only, the edge of the disc see-through (tile: its x, y, level and the satellite's
// longitude). Cesium hands its tiles over already turned for the graphics card: an ImageBitmap, upside down (south
// row first), else an image it turns itself, the right way up. The same kind goes back.
async function redraw(image, tile) {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  g.drawImage(image, 0, 0);
  const bitmap = typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap;
  if (bitmap) image.close();
  const pixels = g.getImageData(0, 0, canvas.width, canvas.height);
  hideDiscEdge(pixels.data, canvas.width, canvas.height, { ...tile, flipped: bitmap });
  cloudsOnly(pixels.data, canvas.width, canvas.height);
  g.putImageData(pixels, 0, 0);
  return bitmap ? createImageBitmap(canvas, { premultiplyAlpha: "none" }) : canvas;
}

export class SatelliteLayer extends LiveLayer {
  constructor({ mode = "loop" } = {}) {
    super({ id: "satellite", name: "Satellite", source: "NASA GIBS", mode });
    this.times = null;  // each satellite's picture times from GIBS (ms, oldest first); null until it has answered
    this.seen = SATELLITES.map(() => new Map());  // when GIBS first listed each time
    this.asked = -Infinity;
    this.noAnswer = null;  // the status line's line for a tile that got no answer, so it goes when GIBS answers
    this.lightGround = () => false;  // set in index.html: whether the light map is under it
  }

  // Of the times GIBS has listed for 5 minutes, those 40 minutes old at nowMs. Checked every 30 seconds (live.js),
  // so a picture is taken as it turns 40 minutes old, between GIBS's answers too.
  wanted(nowMs) { return this.times ? frameTimes(this.mode, ...this.times.map((t) => oldEnough(t, nowMs))) : []; }

  alpha() { return fade(this.globe.viewer.camera.positionCartographic.height); }

  _draw() {
    super._draw();
    const brightness = this.lightGround() ? LIGHT_GROUND : 1;
    for (const f of this.frames) for (const l of f.layers) l.brightness = brightness;
  }

  // Asks GIBS again when it's shown and the last answer is 2 minutes old.
  _sync() {
    if (this.globe && this.visible && Date.now() - this.asked >= ASK_MS) this._ask();
    super._sync();
  }

  // A picture with holes (a tile that didn't load) isn't whole: never ready, so never shown.
  whole(frame) { return !frame.holes; }

  // Every 30 seconds, while it's shown: a picture with holes is asked for again, its picture layers dropped and new
  // ones added, see-through till it's ready. Not sooner, so a tile GIBS is missing isn't asked for over and over.
  _check() {
    if (this.globe && this.visible) {
      const layers = this.globe.viewer.imageryLayers;
      for (const f of this.frames) {
        if (!f.holes) continue;
        for (const l of f.layers) layers.remove(l, true);
        f.layers = this.pictures(f.time);
        f.holes = false;
        for (const l of f.layers) {
          l.alpha = 0;
          l.show = true;
          layers.add(l);
        }
      }
    }
    super._check();
  }

  // For a picture provider's errorEvent: a tile of this picture layer didn't load, so its picture has holes.
  _hole(layer) {
    const frame = this.frames.find((f) => f.layers.includes(layer));
    if (frame) [frame.holes, frame.ready] = [true, false];
  }

  // A tile got no answer from GIBS: the status line asks whether this computer is online, till GIBS answers again.
  _failed() {
    super._failed();
    this.noAnswer = this.problem;
  }

  // GIBS answered (a tile, or which pictures it has): that line goes. Not the others (GIBS didn't answer which
  // pictures it has, or has none from the past 3 hours).
  _answered() {
    if (this.problem === this.noAnswer) this.problem = null;
  }

  async _ask() {
    this.asked = Date.now();
    try {
      const answers = await Promise.all(SATELLITES.map(async (s) => {
        const r = await fetch(domainsUrl(s.layer, this.asked));
        if (!r.ok) throw new Error(`${s.name}: ${r.status}`);
        return domainTimes(await r.text());
      }));
      this.times = answers.map((times, i) => settled(times, this.seen[i], Date.now()));
      this._answered();
      if (!frameTimes("now", ...this.times).length) {
        this.status = "Satellite: nothing new";
        this.problem = "Satellite: NASA GIBS has no pictures from the past 3 hours.";
      }
    } catch (e) {
      console.warn("Satellite:", e.message);
      this.status = "Satellite: no answer from NASA GIBS";
      this.problem = "Satellite: NASA GIBS didn't answer. Is this computer online?";
    }
    this._sync();
  }

  // One picture from each satellite, for the time asked (ms).
  pictures(time) {
    return SATELLITES.map((s) => {
      const provider = new Cesium.UrlTemplateImageryProvider({
        url: tilesUrl(s.layer, time),
        tilingScheme: new Cesium.WebMercatorTilingScheme(),
        maximumLevel: MAXIMUM_LEVEL,
        credit: new Cesium.Credit(CREDIT),
      });
      const load = provider.requestImage.bind(provider);
      provider.requestImage = (x, y, level, request) => load(x, y, level, request)?.then((image) => {
        this._answered();
        return redraw(image, { x, y, level, longitude: s.longitude });
      });
      const layer = new Cesium.ImageryLayer(provider, { rectangle: Cesium.Rectangle.fromDegrees(...s.rectangle) });
      // Cesium's TileProviderError: its error is the request's, with the status code when GIBS answered (404: a tile
      // it hasn't got), none when no answer came.
      provider.errorEvent.addEventListener((e) => {
        if (e?.error?.statusCode) this._answered();
        else this._failed();
        this._hole(layer);
      });
      return layer;
    });
  }
}
