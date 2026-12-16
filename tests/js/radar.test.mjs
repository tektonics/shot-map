// The radar's rules (web/radar.js): which mosaic times it asks nowCOAST for (Loop, Now, Off), and when the globe's
// clock counts as "now" so the radar shows. Run: node --test tests/js/
// radar.js imports Cesium, which the page loads from its import map; here "cesium" is an empty module, since
// neither rule uses it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve: (specifier, context, next) => specifier === "cesium"
    ? { url: "data:text/javascript,export {};", shortCircuit: true }
    : next(specifier, context),
});
const { frameTimes, timeParameter, nearNow, STEP_MS, LOOP_MS, NEAR_MS } = await import("../../web/radar.js");

const at = (iso) => Date.parse(iso);
const times = (mode, iso) => frameTimes(mode, at(iso)).map(timeParameter);

test("Now asks for the present down to 5 minutes, in UTC, as nowCOAST's time parameter", () => {
  assert.equal(STEP_MS, 5 * 60e3);
  assert.deepEqual(times("now", "2026-12-16T20:44:59.999Z"), ["2026-12-16T20:40:00Z"]);
  assert.deepEqual(times("now", "2026-12-16T20:45:00Z"), ["2026-12-16T20:45:00Z"]);
  assert.deepEqual(times("now", "2026-12-31T23:59:30Z"), ["2026-12-31T23:55:00Z"]);
});

test("Loop asks for the past hour, every 5 minutes, oldest first", () => {
  assert.equal(LOOP_MS, 60 * 60e3);
  const loop = times("loop", "2026-12-16T20:47:10Z");
  assert.equal(loop.length, 13);
  assert.equal(loop[0], "2026-12-16T19:45:00Z");
  assert.equal(loop.at(-1), "2026-12-16T20:45:00Z");
  const ms = loop.map(Date.parse);
  for (let i = 1; i < ms.length; i++) assert.equal(ms[i] - ms[i - 1], STEP_MS);
  // 5 minutes on, one picture is new and the rest are the same: only it is downloaded.
  const next = times("loop", "2026-12-16T20:52:10Z");
  assert.deepEqual(next.filter((t) => !loop.includes(t)), ["2026-12-16T20:50:00Z"]);
});

test("Off asks for nothing", () => {
  assert.deepEqual(frameTimes("off", at("2026-12-16T20:45:00Z")), []);
});

test("the same 5 minutes give every viewer the same times, so NOAA's cache answers", () => {
  const seen = new Set();
  for (let s = 0; s < 300; s += 7) seen.add(frameTimes("loop", at("2026-12-16T20:45:00Z") + s * 1000).join());
  assert.equal(seen.size, 1);
  assert.notEqual(frameTimes("now", at("2026-12-16T20:45:00Z"))[0], frameTimes("now", at("2026-12-16T20:50:00Z"))[0]);
});

test("shows while the clock is within half an hour of now, either way", () => {
  const now = at("2026-12-16T20:45:00Z");
  assert.equal(NEAR_MS, 30 * 60e3);
  assert.ok(nearNow(now, now));
  assert.ok(nearNow(now - NEAR_MS, now));
  assert.ok(nearNow(now + NEAR_MS, now));
  assert.ok(!nearNow(now - NEAR_MS - 1, now));
  assert.ok(!nearNow(now + 3 * 3600e3, now));  // the weather menu's › (3 hours on)
  assert.ok(!nearNow(now - 24 * 3600e3, now));  // « (a day back)
});
