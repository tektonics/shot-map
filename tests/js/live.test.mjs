// What the live layers share (web/live.js): which picture of the loop shows when, for the radar and the satellite
// alike. Run: node --test tests/js/
// live.js imports Cesium, which the page loads from its import map; here "cesium" is an empty module, since
// loopPick doesn't use it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve: (specifier, context, next) => specifier === "cesium"
    ? { url: "data:text/javascript,export {};", shortCircuit: true }
    : next(specifier, context),
});
const { loopPick, SWEEP_MS, HOLD_MS, LOOP_MS } = await import("../../web/live.js");

const newest = Date.parse("2026-12-16T21:00:00Z");
const every = (stepMinutes) => Array.from({ length: 60 / stepMinutes + 1 }, (_, i) => newest - LOOP_MS + i * stepMinutes * 60e3);

test("the radar's 13 pictures: 400 ms each, then the newest for the hold", () => {
  const radar = every(5);
  assert.equal(SWEEP_MS / (radar.length - 1), 400);
  assert.equal(loopPick(radar, 0), 0);
  assert.equal(loopPick(radar, 399), 0);
  assert.equal(loopPick(radar, 400), 1);
  assert.equal(loopPick(radar, 4799), 11);
  assert.equal(loopPick(radar, 4800), 12);
  assert.equal(loopPick(radar, SWEEP_MS + HOLD_MS - 1), 12);
  assert.equal(loopPick(radar, SWEEP_MS + HOLD_MS), 0);  // and again
});

test("the satellite's 7 pictures go through the same hour in step with the radar's", () => {
  const satellite = every(10), radar = every(5);
  for (let ms = 0; ms < SWEEP_MS + HOLD_MS; ms += 100) {
    assert.ok(satellite[loopPick(satellite, ms)] <= radar[loopPick(radar, ms)]);
    assert.ok(radar[loopPick(radar, ms)] - satellite[loopPick(satellite, ms)] < 10 * 60e3);
  }
  assert.equal(loopPick(satellite, 799), 0);
  assert.equal(loopPick(satellite, 800), 1);
  assert.equal(loopPick(satellite, 4800), 6);
});

test("a picture missing from the hour holds the one before it", () => {
  const gap = every(10).filter((_, i) => i !== 3);  // 20:30 missing
  assert.equal(gap[loopPick(gap, 2400)], newest - 40 * 60e3);
  assert.equal(gap[loopPick(gap, 3200)], newest - 20 * 60e3);
});

test("one picture, or none", () => {
  assert.equal(loopPick([newest], 1234), 0);
  assert.equal(loopPick([], 1234), -1);
});
