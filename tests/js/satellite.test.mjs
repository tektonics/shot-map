// The satellite's rules (web/satellite.js): which picture times it takes from GIBS's answers (Loop, Now, Off), how it
// asks, what it does with a picture with a tile that didn't load, when the status line asks whether this computer is
// online, how GIBS's colours read back as temperatures, the edge of each satellite's disc, how those are drawn, and
// the fade near the ground.
// Run: node --test tests/js/
// satellite.js imports Cesium, which the page loads from its import map; here "cesium" is a stand-in with only what
// the satellite's picture layers need: a test raises a provider's errorEvent, as Cesium does for a tile that didn't
// load, or has a provider hand over a tile, as it does for one that did.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const CESIUM = `
export class Event {
  constructor() { this.listeners = []; }
  addEventListener(fn) { this.listeners.push(fn); }
  raiseEvent(...args) { for (const fn of this.listeners) fn(...args); }
}
export class UrlTemplateImageryProvider {
  constructor({ url }) { this.url = url; this.errorEvent = new Event(); }
  requestImage() { return Promise.resolve({ width: 1, height: 1 }); }
}
export class ImageryLayer { constructor(provider) { this.imageryProvider = provider; } }
export class WebMercatorTilingScheme {}
export class Credit {}
export const Rectangle = { fromDegrees: () => ({}) };
export const JulianDate = { toDate: (date) => date };
`;
registerHooks({
  resolve: (specifier, context, next) => specifier === "cesium"
    ? { url: "data:text/javascript," + encodeURIComponent(CESIUM), shortCircuit: true }
    : next(specifier, context),
});
const { Event, UrlTemplateImageryProvider } = await import("cesium");
// The page's canvas, as far as redrawing a tile uses it.
globalThis.document = {
  createElement: () => ({
    getContext: () => ({
      drawImage() {},
      getImageData: (x, y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData() {},
    }),
  }),
};
const { domainTimes, frameTimes, domainsUrl, tilesUrl, temperatures, cloudColor, cloudsOnly, fade, settled, PALETTE,
  CLEAR, ASK_MS, SETTLE_MS, FADE, SATELLITES, MIN_AGE_MS, oldEnough, SatelliteLayer, EDGE, hideDiscEdge } =
  await import("../../web/satellite.js");
const { timeParameter } = await import("../../web/live.js");

const at = (iso) => Date.parse(iso);
const hhmm = (times) => times.map((t) => timeParameter(t).slice(11, 16));
// GIBS's DescribeDomains answer, as it gives it (GOES-East missed 19:20 and 19:30 that day).
const answer = (domain) => "<Domains xmlns:ows='http://www.opengis.net/ows/1.1'><SpaceDomain><BoundingBox " +
  "crs='urn:ogc:def:crs:EPSG::3857' minx='-20037508.342789' maxy='20037508.342789' maxx='20037508.342789' " +
  "miny='-20037508.342789'/></SpaceDomain><DimensionDomain><ows:Identifier>time</ows:Identifier>" +
  `<Domain>${domain}</Domain><Size>2</Size></DimensionDomain></Domains>`;
const east = domainTimes(answer("2026-12-16T19:00:00Z/2026-12-16T19:10:00Z/PT10M,2026-12-16T19:40:00Z/2026-12-16T21:20:00Z/PT10M"));
const west = domainTimes(answer("2026-12-16T18:50:00Z/2026-12-16T19:10:00Z/PT10M,2026-12-16T19:40:00Z/2026-12-16T19:40:00Z/PT10M," +
  "2026-12-16T20:00:00Z/2026-12-16T21:10:00Z/PT10M"));

test("reads the picture times out of GIBS's answer, periods and single times", () => {
  assert.deepEqual(hhmm(east.slice(0, 4)), ["19:00", "19:10", "19:40", "19:50"]);
  assert.equal(timeParameter(east.at(-1)), "2026-12-16T21:20:00Z");
  assert.equal(east.length, 2 + 11);
  assert.ok(west.includes(at("2026-12-16T19:40:00Z")) && !west.includes(at("2026-12-16T19:50:00Z")));
  assert.deepEqual(domainTimes(answer("2026-12-16T20:00:00Z")), [at("2026-12-16T20:00:00Z")]);
  assert.deepEqual(domainTimes(answer("2026-12-16T20:00:00Z/2026-12-16T21:00:00Z/PT1H")), [at("2026-12-16T20:00:00Z"), at("2026-12-16T21:00:00Z")]);
  assert.deepEqual(domainTimes("<ExceptionReport/>"), []);
  assert.deepEqual(domainTimes(answer("soon/later/PT10M")), []);
});

test("Loop: the past hour of the pictures both satellites have, back from the newest of them", () => {
  // GOES-West is a picture behind: the newest both have is 21:10.
  assert.deepEqual(hhmm(frameTimes("loop", east, west)), ["20:10", "20:20", "20:30", "20:40", "20:50", "21:00", "21:10"]);
  // A time one of them misses is left out of the loop (it holds the picture before).
  const gap = west.filter((t) => t !== at("2026-12-16T20:30:00Z"));
  assert.deepEqual(hhmm(frameTimes("loop", east, gap)), ["20:10", "20:20", "20:40", "20:50", "21:00", "21:10"]);
});

test("Now: the newest both have; Off, or nothing in common: nothing", () => {
  assert.deepEqual(hhmm(frameTimes("now", east, west)), ["21:10"]);
  assert.deepEqual(frameTimes("off", east, west), []);
  assert.deepEqual(frameTimes("now", east, []), []);
  assert.deepEqual(frameTimes("loop"), []);
});

test("a new picture waits 5 minutes after GIBS first lists it, till all its tiles are there", () => {
  assert.equal(SETTLE_MS, 5 * 60e3);
  const seen = new Map(), now = at("2026-12-16T21:45:00Z");
  const listed = east.filter((t) => t <= at("2026-12-16T21:10:00Z"));
  // The first answer: all but the newest are taken at once.
  assert.deepEqual(hhmm(settled(listed, seen, now).slice(-2)), ["20:50", "21:00"]);
  // 2 minutes on, a newer one is listed too; 5 minutes on, 21:10 is taken; 7, 21:20.
  assert.deepEqual(hhmm(settled(east, seen, now + 2 * 60e3).slice(-1)), ["21:00"]);
  assert.deepEqual(hhmm(settled(east, seen, now + 5 * 60e3).slice(-1)), ["21:10"]);
  assert.deepEqual(hhmm(settled(east, seen, now + 7 * 60e3).slice(-1)), ["21:20"]);
  // Times GIBS no longer lists are forgotten.
  settled(east.slice(1), seen, now + 9 * 60e3);
  assert.ok(!seen.has(east[0]));
});

test("a picture is used only once it's 40 minutes old, from when the satellite took it", () => {
  assert.equal(MIN_AGE_MS, 40 * 60e3);
  const now = at("2026-12-16T21:50:00Z");
  assert.deepEqual(hhmm(oldEnough(east, now).slice(-1)), ["21:10"]);
  assert.deepEqual(hhmm(oldEnough(east, now - 1).slice(-1)), ["21:00"]);
  assert.deepEqual(oldEnough(east, at("2026-12-16T19:39:59Z")), []);
});

test("a picture 40 minutes old still waits till GIBS has listed it for 5 minutes", () => {
  const seen = new Map(), now = at("2026-12-16T21:47:00Z"), late = at("2026-12-16T21:00:00Z");
  settled(east.filter((t) => t !== late), seen, now);  // GIBS lists 21:00 only 2 minutes later, 49 minutes old
  assert.ok(!oldEnough(settled(east, seen, now + 2 * 60e3), now + 2 * 60e3).includes(late));
  assert.ok(!oldEnough(settled(east, seen, now + 6 * 60e3), now + 6 * 60e3).includes(late));
  assert.ok(oldEnough(settled(east, seen, now + 7 * 60e3), now + 7 * 60e3).includes(late));
});

test("from a fresh page's first answer on, only pictures 40 minutes old, taken as they turn 40", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: at("2026-12-16T21:47:00Z") });
  let domain = "2026-12-16T19:40:00Z/2026-12-16T21:20:00Z/PT10M";  // both satellites: the newest 27 minutes old
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, text: async () => answer(domain) }));
  const layer = new SatelliteLayer({ mode: "now" });
  await layer._ask();
  // The first answer takes all but its newest as listed long ago, 21:10 too, but it's 37 minutes old.
  assert.deepEqual(hhmm(layer.wanted(Date.now())), ["21:00"]);
  // It turns 40 at 21:50, between GIBS's answers (21:47, 21:49, 21:51): the 30-second check takes it.
  assert.deepEqual(hhmm(layer.wanted(at("2026-12-16T21:49:30Z"))), ["21:00"]);
  assert.deepEqual(hhmm(layer.wanted(at("2026-12-16T21:50:00Z"))), ["21:10"]);
  layer.setMode("loop");
  assert.deepEqual(hhmm(layer.wanted(at("2026-12-16T21:50:00Z"))),
    ["20:10", "20:20", "20:30", "20:40", "20:50", "21:00", "21:10"]);
  // 21:20, first listed at 21:47, has been listed 5 minutes by 21:52, and turns 40 at 22:00.
  layer.setMode("now");
  domain = "2026-12-16T19:40:00Z/2026-12-16T21:30:00Z/PT10M";
  t.mock.timers.setTime(at("2026-12-16T21:59:00Z"));
  await layer._ask();
  assert.deepEqual(hhmm(layer.wanted(at("2026-12-16T21:59:30Z"))), ["21:10"]);
  assert.deepEqual(hhmm(layer.wanted(at("2026-12-16T22:00:00Z"))), ["21:20"]);
});

// The globe (globe.js), as far as a live layer uses it: the picture layers on it (list), its clock at the present,
// done() when it has every tile it needs, and draw() before each frame.
function standInGlobe() {
  const list = [];
  const imageryLayers = {
    layerAdded: new Event(),
    add: (l) => list.push(l),
    remove: (l) => list.includes(l) && list.splice(list.indexOf(l), 1),
    contains: (l) => list.includes(l),
    raiseToTop() {},
  };
  const scene = { globe: { tileLoadProgressEvent: new Event(), tilesLoaded: true }, preRender: new Event() };
  const viewer = { imageryLayers, scene, clock: { onTick: new Event(), currentTime: new Date() },
    camera: { positionCartographic: { height: 12e6 } } };
  return { viewer, list, done: () => scene.globe.tileLoadProgressEvent.raiseEvent(0), draw: () => scene.preRender.raiseEvent() };
}

// A satellite layer on a stand-in globe at nowIso, after GIBS's first answer: both satellites every 10 minutes from
// 19:40 to newestIso.
async function onGlobe(t, mode, nowIso, newestIso) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: at(nowIso) });
  const domain = `2026-12-16T19:40:00Z/${newestIso}/PT10M`;
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, text: async () => answer(domain) }));
  const layer = new SatelliteLayer({ mode }), globe = standInGlobe();
  await layer._ask();
  await layer.attach(globe);
  return { layer, globe };
}
// A tile GIBS answered for but hasn't got, as Cesium raises it: a TileProviderError, its error the request's, with
// the status code.
const failTile = (layer) => layer.imageryProvider.errorEvent.raiseEvent({ error: { statusCode: 404 } });
// A tile that got no answer (offline, DNS, refused): no status code.
const noAnswer = (layer) => layer.imageryProvider.errorEvent.raiseEvent({ error: { statusCode: undefined } });
const loadTile = (layer) => layer.imageryProvider.requestImage(0, 0, 0);  // a tile that loads
const ONLINE = "Satellite: some of it didn't load from NASA GIBS. Is this computer online?";
const timesOf = (frames) => hhmm(frames.map((f) => f.time));

test("a picture with a tile that didn't load is never ready: Loop leaves it out, the one before standing in", async (t) => {
  // 22:00: 21:30, the newest listed, counts as just listed; the loop ends at 21:20, 40 minutes old.
  const { layer, globe } = await onGlobe(t, "loop", "2026-12-16T22:00:00Z", "2026-12-16T21:30:00Z");
  const loop = ["20:20", "20:30", "20:40", "20:50", "21:00", "21:10", "21:20"];
  assert.deepEqual(timesOf(layer.frames), loop);
  const newest = layer.frames.at(-1);
  failTile(newest.layers[1]);  // GOES-West's half of 21:20
  globe.done();
  assert.ok(!newest.ready);
  assert.deepEqual(timesOf(layer.frames.filter((f) => f.ready)), loop.slice(0, -1));
  // Two runs of the loop: it holds on 21:10.
  let ms = 0;
  t.mock.method(performance, "now", () => ms);
  const drawn = new Set();
  for (; ms < 13000; ms += 50) {
    globe.draw();
    drawn.add(layer.current);
  }
  assert.deepEqual(timesOf([...drawn].sort((a, b) => a.time - b.time)), loop.slice(0, -1));
  // A tile of a picture already ready that doesn't load (the camera moved): it's left out too, till it's whole.
  failTile(layer.frames[2].layers[0]);
  globe.done();
  assert.deepEqual(timesOf(layer.frames.filter((f) => f.ready)), ["20:20", "20:30", "20:50", "21:00", "21:10"]);
  assert.deepEqual(timesOf(layer.frames), loop);  // still on the globe, till the next check asks for them again
});

test("a picture with holes is asked for again at the next 30-second check, not sooner, and joins once whole", async (t) => {
  const { layer, globe } = await onGlobe(t, "loop", "2026-12-16T22:00:00Z", "2026-12-16T21:30:00Z");
  const newest = layer.frames.at(-1), others = layer.frames.slice(0, -1);
  const before = newest.layers, othersBefore = others.map((f) => f.layers);
  failTile(before[0]);
  globe.done();
  // The globe's other moments (a picture ready, GIBS's answer, the clock, the menu) don't ask for it again.
  layer._sync();
  t.mock.timers.tick(29e3);
  assert.equal(newest.layers, before);
  t.mock.timers.tick(1e3);  // the check, 30 seconds after the page opened
  assert.notEqual(newest.layers, before);
  assert.equal(newest.layers.length, 2);
  assert.ok(before.every((l) => !globe.list.includes(l)), "its old picture layers are dropped");
  assert.ok(newest.layers.every((l) => globe.list.includes(l) && l.alpha === 0 && l.show), "new ones, see-through");
  assert.ok(!newest.ready && !newest.holes);
  assert.ok(others.every((f, i) => f.layers === othersBefore[i]), "the whole ones stay as they are");
  // A late answer for a tile of the dropped layers doesn't count against the new ones.
  failTile(before[1]);
  assert.ok(!newest.holes);
  globe.done();  // the new ones load whole
  assert.ok(newest.ready);
  assert.equal(layer.frames.filter((f) => f.ready).length, 7);
  // Whole, it's asked for no more.
  const whole = newest.layers;
  t.mock.timers.tick(30e3);
  assert.equal(newest.layers, whole);
});

test("Now: while the newest picture has holes, the one before stays on screen till it loads whole", async (t) => {
  // 21:50: 21:10 is the newest 40 minutes old. 21:20, the newest listed, counts as just listed.
  const { layer, globe } = await onGlobe(t, "now", "2026-12-16T21:50:00Z", "2026-12-16T21:20:00Z");
  globe.done();
  globe.draw();
  assert.deepEqual(timesOf([layer.current]), ["21:10"]);
  // 10 minutes on (the check every 30 seconds, GIBS asked every 2 minutes), 21:20 is 40 minutes old: asked for.
  for (let s = 0; s < 600; s += 30) {
    t.mock.timers.tick(30e3);
    await new Promise((resolve) => setImmediate(resolve));  // GIBS's answer
  }
  assert.deepEqual(timesOf(layer.frames), ["21:10", "21:20"]);
  const next = layer.frames.at(-1);
  failTile(next.layers[0]);
  globe.done();
  globe.draw();
  assert.ok(!next.ready);
  assert.deepEqual(timesOf([layer.current]), ["21:10"]);
  assert.deepEqual(timesOf(layer.frames), ["21:10", "21:20"]);
  t.mock.timers.tick(30e3);  // asked for again
  globe.draw();
  assert.deepEqual(timesOf([layer.current]), ["21:10"]);
  globe.done();  // and whole
  globe.draw();
  assert.deepEqual(timesOf([layer.current]), ["21:20"]);
  assert.deepEqual(timesOf(layer.frames), ["21:20"]);  // the one before, no longer needed, dropped
});

test("hidden, a picture with holes isn't asked for again till it's shown", async (t) => {
  const { layer, globe } = await onGlobe(t, "now", "2026-12-16T21:50:00Z", "2026-12-16T21:20:00Z");
  const frame = layer.frames[0], before = frame.layers;
  failTile(before[0]);
  layer.show = false;  // the weather's switch
  t.mock.timers.tick(60e3);
  assert.equal(frame.layers, before);
  layer.show = true;
  assert.equal(frame.layers, before);
  t.mock.timers.tick(30e3);
  assert.notEqual(frame.layers, before);
  globe.done();
  assert.ok(frame.ready);
});

test("a tile GIBS hasn't got (404) leaves a hole, but the status line doesn't ask whether this computer is online", async (t) => {
  const { layer } = await onGlobe(t, "loop", "2026-12-16T22:00:00Z", "2026-12-16T21:30:00Z");
  const newest = layer.frames.at(-1);
  failTile(newest.layers[0]);
  assert.ok(newest.holes);
  assert.equal(layer.problem, null);
  // Still missing when it's asked for again at the next check: still no line.
  t.mock.timers.tick(30e3);
  failTile(newest.layers[1]);
  assert.ok(newest.holes);
  assert.equal(layer.problem, null);
});

test("a tile that got no answer from GIBS asks whether this computer is online, till GIBS answers again", async (t) => {
  const { layer, globe } = await onGlobe(t, "loop", "2026-12-16T22:00:00Z", "2026-12-16T21:30:00Z");
  const newest = layer.frames.at(-1);
  noAnswer(newest.layers[0]);
  assert.ok(newest.holes);
  assert.equal(layer.problem, ONLINE);
  // Still offline when it's asked for again at the next check: the line stays.
  t.mock.timers.tick(30e3);
  noAnswer(newest.layers[1]);
  assert.equal(layer.problem, ONLINE);
  // Online again: at the next check its tiles load, and the line goes.
  t.mock.timers.tick(30e3);
  await loadTile(newest.layers[0]);
  assert.equal(layer.problem, null);
  globe.done();
  assert.ok(newest.ready);
  // A tile GIBS answers for but hasn't got (404) is an answer too.
  noAnswer(newest.layers[0]);
  failTile(newest.layers[1]);
  assert.equal(layer.problem, null);
  // So is GIBS's answer to which pictures it has.
  noAnswer(newest.layers[0]);
  await layer._ask();
  assert.equal(layer.problem, null);
});

test("a tile loading doesn't take away the other satellite lines: GIBS didn't answer, or has no pictures", async (t) => {
  const { layer } = await onGlobe(t, "now", "2026-12-16T21:50:00Z", "2026-12-16T21:20:00Z");
  const [picture] = layer.frames[0].layers;
  t.mock.method(console, "warn", () => {});
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new TypeError("Failed to fetch"); });
  await layer._ask();
  assert.equal(layer.problem, "Satellite: NASA GIBS didn't answer. Is this computer online?");
  await loadTile(picture);
  failTile(picture);
  assert.equal(layer.problem, "Satellite: NASA GIBS didn't answer. Is this computer online?");
  fetch.mock.mockImplementation(async () => ({ ok: true, text: async () => answer("") }));
  await layer._ask();
  assert.equal(layer.problem, "Satellite: NASA GIBS has no pictures from the past 3 hours.");
  await loadTile(picture);
  assert.equal(layer.problem, "Satellite: NASA GIBS has no pictures from the past 3 hours.");
});

test("asks GIBS for the 3 hours before now, the same for every viewer in the same 2 minutes", () => {
  const layer = SATELLITES[0].layer, now = at("2026-12-16T21:47:10Z");
  assert.equal(domainsUrl(layer, now), "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/1.0.0/" +
    "GOES-East_ABI_Band13_Clean_Infrared/default/GoogleMapsCompatible_Level6/all/2026-12-16T18:46:00Z--2026-12-16T21:46:00Z.xml");
  assert.equal(domainsUrl(layer, now + 40e3), domainsUrl(layer, now));
  assert.notEqual(domainsUrl(layer, now + ASK_MS), domainsUrl(layer, now));
  assert.equal(tilesUrl(SATELLITES[1].layer, at("2026-12-16T21:10:00Z")), "https://gibs.earthdata.nasa.gov/wmts/epsg3857/" +
    "best/GOES-West_ABI_Band13_Clean_Infrared/default/2026-12-16T21:10:00Z/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png");
});

test("each satellite draws its own side of 106.2° W", () => {
  const [e, w] = SATELLITES.map((s) => s.rectangle);
  assert.equal(e[0], w[2]);
  assert.ok(e[0] < -75.2 && e[0] > -137.2);  // between GOES-East's 75.2° W and GOES-West's 137.2° W
  assert.ok(w[0] <= -155.5);  // Hawaii
});

// A tile: fn(x, y) gives each pixel's [r, g, b] (or [r, g, b, a]).
function tile(width, height, fn) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b, a = 255] = fn(x, y);
    rgba.set([r, g, b, a], (y * width + x) * 4);
  }
  return rgba;
}
const colour = (t) => {  // GIBS's colour for t °C
  const p = PALETTE.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a);
  return [p.r, p.g, p.b];
};
// A patch of one grey, 6 pixels across, ringed by a colour, in a 10 by 10 tile.
const ringed = (grey, ring) => tile(10, 10, (x, y) => x >= 2 && x < 8 && y >= 2 && y < 8 ? [grey, grey, grey] : ring);

test("GIBS's colours read back as their temperatures", () => {
  const coloured = PALETTE.filter((p) => !(p.r === p.g && p.g === p.b));
  const temps = temperatures(tile(coloured.length, 1, (x) => [coloured[x].r, coloured[x].g, coloured[x].b]), coloured.length, 1);
  coloured.forEach((p, i) => assert.ok(Math.abs(temps[i] - p.t) < 0.01, `${p.r},${p.g},${p.b}: ${temps[i]} for ${p.t}`));
  // Off the satellite's disc: no temperature.
  assert.ok(Number.isNaN(temperatures(tile(1, 1, () => [0, 0, 0, 0]), 1, 1)[0]));
});

test("a cloud's pale cyan edge, cyan blended with grey, reads as cyan's -20 °C, not the pink nearer to it", () => {
  const [t] = temperatures(tile(1, 1, () => [157, 191, 194]), 1, 1);
  assert.ok(t > -35 && t < -15, String(t));
});

test("a patch of grey reads as a storm top when dark red or pink rings it, else as ground and low clouds", () => {
  const middle = 5 * 10 + 5;
  // 102: -74.6 °C in a storm top, +18 °C on the ground.
  assert.ok(Math.abs(temperatures(ringed(102, colour(-69.6)), 10, 10)[middle] - -74.6) < 1);
  assert.ok(Math.abs(temperatures(ringed(102, [100, 100, 100]), 10, 10)[middle] - 17.9) < 1);
  // 204: -78.6 °C in a storm top, ringed by pink; -18.85 °C, the lightest of the ground's greys, ringed by cyan.
  assert.ok(Math.abs(temperatures(ringed(204, colour(-81)), 10, 10)[middle] - -78.6) < 1);
  assert.ok(temperatures(ringed(196, colour(-19.4)), 10, 10)[middle] > -20);
});

test("a few sharp storm edges in a clear sky don't make it a storm top", () => {
  // Clear ground (+18 °C) with one cloud edged in cyan and a two-pixel storm cell edged in dark red, where the
  // ground's grey happens to agree with a storm top's.
  const rgba = tile(40, 40, (x, y) => {
    if (x >= 30 && y >= 30) return colour(-19.4);                       // the cloud's cyan edge, 10 by 10
    if (y === 10 && (x === 10 || x === 11)) return colour(-69.6);        // the storm cell
    return [102, 102, 102];
  });
  const temps = temperatures(rgba, 40, 40);
  assert.ok(Math.abs(temps[0] - 17.9) < 1, String(temps[0]));
});

test("a storm top still reads as one with its coldest greys, the lighter ones, and pink inside it", () => {
  // From the outside in: dark red (-69.6 °C), the greys (102: -74.6 °C), the lighter greys (230: -79.6 °C), pink.
  const rgba = tile(14, 14, (x, y) => {
    const ring = Math.min(x, y, 13 - x, 13 - y);
    return ring < 2 ? colour(-69.6) : ring < 4 ? [102, 102, 102] : ring < 5 ? [230, 230, 230] : colour(-81);
  });
  const temps = temperatures(rgba, 14, 14);
  assert.ok(Math.abs(temps[3 * 14 + 7] - -74.6) < 1, String(temps[3 * 14 + 7]));
  assert.ok(Math.abs(temps[4 * 14 + 7] - -79.6) < 1, String(temps[4 * 14 + 7]));
});

// Like GIBS's tile 6/28/32 of GOES-East at night (0 to 5.6° E, 16.6 to 21.9° N: the Sahara, cloudless): the ground's
// greys, then the white and lighter greys GIBS draws the edge of the disc in, then off the disc.
const SAHARA = { x: 32, y: 28, level: 6 };
const sahara = () => tile(256, 256, (x, y) => {
  if (x >= 240) return [0, 0, 0, 0];
  if (x >= 200) return [[255, 255, 255], [230, 230, 230], [216, 216, 216]][(x + y) % 3];
  const v = 130 + (7 * x + 3 * y) % 21;
  return [v, v, v];
});

test("ground ringed only by the disc's white and lighter greys reads as the ground, not a storm top", () => {
  const temps = temperatures(sahara(), 256, 256);
  let ground = 0;
  for (let i = 0; i < temps.length; i++) if (i % 256 < 200) {
    // The ground's greys (130 to 150: +2 to -8 °C, the ground seen at a slant), not a storm top's -75 °C.
    assert.ok(temps[i] > -20, `pixel ${i % 256}, ${Math.floor(i / 256)}: ${temps[i]} °C`);
    ground++;
  }
  assert.equal(ground, 200 * 256);
  // With the edge of the disc see-through too: the edge not drawn, the ground no thicker than the ground's greys go.
  const rgba = sahara();
  hideDiscEdge(rgba, 256, 256, { ...SAHARA, longitude: SATELLITES[0].longitude });
  cloudsOnly(rgba, 256, 256);
  for (let i = 0; i < 256 * 256; i++) {
    assert.ok(i % 256 >= 200 ? rgba[i * 4 + 3] === 0 : rgba[i * 4 + 3] < cloudColor(-20)[3], `pixel ${i % 256}`);
  }
});

// Where the middle of a pixel of tile x, y at level is: [latitude, longitude] in degrees. Rows north first.
const place = (x, y, level, i, j, size = 256) => [
  Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + (j + 0.5) / size) / 2 ** level))) * 180 / Math.PI,
  (x + (i + 0.5) / size) / 2 ** level * 360 - 180,
];
// The great-circle distance (degrees) from the point under a satellite at longitude, from the two places' directions.
const fromUnder = ([lat, lon], longitude) => {
  const r = Math.PI / 180;
  const a = [Math.cos(lat * r) * Math.cos(lon * r), Math.cos(lat * r) * Math.sin(lon * r), Math.sin(lat * r)];
  return Math.acos(a[0] * Math.cos(longitude * r) + a[1] * Math.sin(longitude * r)) / r;
};
const alphaAt = (rgba, i, j, size = 256) => rgba[(j * size + i) * 4 + 3];

test("the edge of each disc is see-through: farther than 78.5° from the point under the satellite", () => {
  // GIBS's white and light greys start 79.25° from it at the nearest (measured).
  assert.equal(EDGE, 78.5);
  // GOES-East's east edge near Gao (6/28/32), its north edge under it (6/8/18), the Sahara and Arabia at level 3,
  // and the whole map at level 0, for both.
  for (const [s, x, y, level] of [[0, 32, 28, 6], [0, 18, 8, 6], [0, 4, 3, 3], [0, 0, 0, 0], [1, 0, 0, 0]]) {
    const { longitude } = SATELLITES[s], rgba = tile(256, 256, () => [102, 102, 102]);
    hideDiscEdge(rgba, 256, 256, { x, y, level, longitude });
    let hidden = 0, kept = 0;
    for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
      const d = fromUnder(place(x, y, level, i, j), longitude);
      if (Math.abs(d - EDGE) < 1e-6) continue;
      assert.equal(alphaAt(rgba, i, j), d > EDGE ? 0 : 255, `${level}/${y}/${x} pixel ${i}, ${j}: ${d}°`);
      if (d > EDGE) hidden++;
      else kept++;
    }
    assert.ok(hidden > 1000 && kept > 1000, `${level}/${y}/${x}: ${hidden} hidden, ${kept} kept`);
  }
  // Near Gao: 0° E kept, from 4.4° E (where GIBS's white and light greys are in that tile) hidden.
  const gao = tile(256, 256, () => [102, 102, 102]);
  hideDiscEdge(gao, 256, 256, { ...SAHARA, longitude: SATELLITES[0].longitude });
  for (let j = 0; j < 256; j++) {
    assert.equal(alphaAt(gao, 0, j), 255);
    for (let i = Math.ceil(4.4 / 5.625 * 256); i < 256; i++) assert.equal(alphaAt(gao, i, j), 0);
  }
});

test("the edge of the disc is where it is, whichever way up the tile comes", () => {
  // GOES-East's north edge under it (6/8/18: 79.2° to 78.1° N): the north of the tile hidden, the south kept.
  const tileAt = { x: 18, y: 8, level: 6, longitude: SATELLITES[0].longitude };
  const north = tile(256, 256, () => [102, 102, 102]), south = tile(256, 256, () => [102, 102, 102]);
  hideDiscEdge(north, 256, 256, tileAt);
  hideDiscEdge(south, 256, 256, { ...tileAt, flipped: true });  // south row first, as Cesium's ImageBitmaps come
  assert.equal(alphaAt(north, 128, 0), 0);
  assert.equal(alphaAt(north, 128, 255), 255);
  for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) assert.equal(alphaAt(south, i, j), alphaAt(north, i, 255 - j));
});

test("each tile from GIBS is drawn with the edge of its own satellite's disc see-through, whichever way up", async (t) => {
  // The page's canvas, handing over a tile of cloud (-40 °C) and keeping what's drawn back.
  let drawn = null;
  const canvas = { getContext: () => ({
    drawImage() {},
    getImageData: (x, y, width, height) => ({ data: tile(width, height, () => colour(-40)) }),
    putImageData: (pixels) => { drawn = pixels.data; },
  }) };
  t.mock.property(globalThis, "document", { createElement: () => canvas });
  let image = { width: 256, height: 256 };  // an image, rows north first
  t.mock.method(UrlTemplateImageryProvider.prototype, "requestImage", () => Promise.resolve(image));
  const [east, west] = new SatelliteLayer().pictures(at("2026-12-16T21:10:00Z")).map((l) => l.imageryProvider);
  // Near Gao: GOES-East's west of the tile drawn, its east (the edge of the disc) not; nothing of GOES-West's.
  await east.requestImage(32, 28, 6);
  assert.ok(alphaAt(drawn, 0, 128) > 150 && alphaAt(drawn, 255, 128) === 0);
  await west.requestImage(32, 28, 6);
  assert.ok(drawn.every((v, k) => k % 4 !== 3 || v === 0));
  // GOES-East's north edge, 6/8/18: an image, north first; an ImageBitmap, south first.
  await east.requestImage(18, 8, 6);
  assert.ok(alphaAt(drawn, 128, 0) === 0 && alphaAt(drawn, 128, 255) > 150);
  globalThis.ImageBitmap = class { width = 256; height = 256; close() {} };
  globalThis.createImageBitmap = async (from) => from;
  try {
    image = new ImageBitmap();
    await east.requestImage(18, 8, 6);
    assert.ok(alphaAt(drawn, 128, 0) > 150 && alphaAt(drawn, 128, 255) === 0);
  } finally {
    delete globalThis.ImageBitmap;
    delete globalThis.createImageBitmap;
  }
});

test("clear sky is see-through; clouds the colder the less see-through; the coldest tops tinted", () => {
  assert.deepEqual(cloudColor(20), [0, 0, 0, 0]);
  assert.deepEqual(cloudColor(CLEAR), [0, 0, 0, 0]);
  assert.deepEqual(cloudColor(NaN), [0, 0, 0, 0]);
  let last = 0;
  for (let t = CLEAR - 1; t >= -95; t -= 1) {
    const a = cloudColor(t)[3];
    assert.ok(a >= last, `${t} °C`);
    last = a;
  }
  const [r, g, b, a] = cloudColor(-75);
  assert.ok(b > r && b > g && a > 200);
  const [wr, wg, wb] = cloudColor(-45);
  assert.ok(Math.min(wr, wg, wb) > 240);  // high cloud: white
});

test("a tile is drawn as clouds only", () => {
  const rgba = tile(4, 1, (x) => [[60, 60, 60], colour(-40), colour(-60), [0, 0, 0, 0]][x]);
  cloudsOnly(rgba, 4, 1);
  assert.equal(rgba[3], 0);        // +34 °C ground: see-through
  assert.ok(rgba[7] > 150);        // -40 °C cloud
  assert.ok(rgba[11] >= rgba[7]);  // -60 °C: more so
  assert.equal(rgba[15], 0);       // no picture
});

test("fades out from 150 km above the ground down to 15 km", () => {
  assert.deepEqual(FADE, [15e3, 150e3]);
  assert.equal(fade(12e6), 1);
  assert.equal(fade(150e3), 1);
  assert.ok(Math.abs(fade(Math.sqrt(15e3 * 150e3)) - 0.5) < 1e-9);
  assert.equal(fade(15e3), 0);
  assert.equal(fade(2500), 0);  // a town
  assert.equal(fade(0), 0);
});
