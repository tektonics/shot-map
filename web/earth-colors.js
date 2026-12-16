// Colour helpers from cambecc/earth (MIT, Copyright (c) 2014 Cameron Beccario: libs/earth/1.0.0/micro.js; the licence
// is in LICENSE-earth.md beside this file), rewritten as plain functions for the globe.
// The overlays that use them are in overlays.js.

const TAU = 2 * Math.PI;

function colorInterpolator(start, end) {
  const [r, g, b] = start;
  const dr = end[0] - r, dg = end[1] - g, db = end[2] - b;
  return (i) => [Math.floor(r + i * dr), Math.floor(g + i * dg), Math.floor(b + i * db)];
}

// Earth's segmentedColorScale: [[value, [r, g, b]], ...], blended in between.
export function segmentedColorScale(segments) {
  const points = [], interpolators = [], ranges = [];
  for (let i = 0; i < segments.length - 1; i++) {
    points.push(segments[i + 1][0]);
    interpolators.push(colorInterpolator(segments[i][1], segments[i + 1][1]));
    ranges.push([segments[i][0], segments[i + 1][0]]);
  }
  return (value) => {
    let i;
    for (i = 0; i < points.length - 1; i++) if (value <= points[i]) break;
    const [low, high] = ranges[i];
    return interpolators[i](Math.max(0, Math.min(1, (value - low) / (high - low))));
  };
}

export function sinebowColor(hue) {
  let rad = hue * TAU * 5 / 6;
  rad *= 0.75;
  const s = Math.sin(rad), c = Math.cos(rad);
  return [Math.floor(Math.max(0, -c) * 255), Math.floor(Math.max(s, 0) * 255), Math.floor(Math.max(c, 0, -s) * 255)];
}

const BOUNDARY = 0.45;
const fadeToWhite = colorInterpolator(sinebowColor(1.0), [255, 255, 255]);
export function extendedSinebowColor(i) {
  return i <= BOUNDARY ? sinebowColor(i / BOUNDARY) : fadeToWhite((i - BOUNDARY) / (1 - BOUNDARY));
}

// How strong Earth's colours and wind streaks are over the map: Lono Earth's street map defaults
// (lono-streets.js). Earth alone draws its colours at 0.4 (OVERLAY_ALPHA) on black. Zoomed into a town the
// colours fade to OVERLAY_ALPHA_CLOSE, so the map's street names stay readable.
export const OVERLAY_ALPHA = 0.6;
export const OVERLAY_ALPHA_CLOSE = 0.35;
export const STREAK_ALPHA = 0.5;

// Earth's wind streaks: grey from 85 to 255 in steps of 10, brightest from 17 m/s (windIntensityColorScale).
export const STREAK_MAX_SPEED = 17;
