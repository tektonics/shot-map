// The radar layer's two rules (web/radar.js): which mosaic time it asks nowCOAST for, and when the globe's clock
// counts as "now" so the radar shows. Run: node --test tests/js/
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
const { slotTime, nearNow, REFRESH_MS, NEAR_MS } = await import("../../web/radar.js");

const at = (iso) => Date.parse(iso);

test("asks for the present down to 5 minutes, in UTC, as nowCOAST's time parameter", () => {
  assert.equal(REFRESH_MS, 5 * 60e3);
  assert.equal(slotTime(at("2026-12-16T20:44:59.999Z")), "2026-12-16T20:40:00Z");
  assert.equal(slotTime(at("2026-12-16T20:45:00Z")), "2026-12-16T20:45:00Z");
  assert.equal(slotTime(at("2026-12-31T23:59:30Z")), "2026-12-31T23:55:00Z");
});

test("the same 5 minutes give every viewer the same time, so NOAA's cache answers", () => {
  const slots = new Set();
  for (let s = 0; s < 300; s += 7) slots.add(slotTime(at("2026-12-16T20:45:00Z") + s * 1000));
  assert.deepEqual([...slots], ["2026-12-16T20:45:00Z"]);
  assert.notEqual(slotTime(at("2026-12-16T20:45:00Z")), slotTime(at("2026-12-16T20:50:00Z")));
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
