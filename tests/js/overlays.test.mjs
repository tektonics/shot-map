// The values web/overlays.js works out from the forecast's fields (dew point, wet bulb, misery index, wind power
// density), checked against published reference values. Run: node --test tests/js/
// overlays.js takes temperature in K, relative humidity in %, wind as [u, v] in m/s and sea-level pressure in Pa.
import { test } from "node:test";
import assert from "node:assert/strict";
import { OVERLAYS } from "../../web/overlays.js";

const fromC = (c) => c + 273.15;
const toC = (k) => k - 273.15;
const fromF = (f) => (f + 459.67) * 5 / 9;
const toF = (k) => k * 9 / 5 - 459.67;
const MPH = 0.44704;  // m/s in a mile per hour, exactly

function near(actual, expected, tolerance, what) {
  assert.ok(Math.abs(actual - expected) <= tolerance,
            `${what}: got ${actual.toFixed(3)}, expected ${expected} ± ${tolerance}`);
}

// ---- Dew point ----------------------------------------------------------------------------------------------------
// The dew point is the temperature at which the air's water vapour would saturate it: at relative humidity
// RH = 100 e_s(Td) / e_s(T), the dew point is Td (R. Stull, Practical Meteorology: An Algebra-based Survey of
// Atmospheric Science, Univ. of British Columbia, 2015, ch. 4: Table 4-1, p. 90, and "If saturated: Td = T", p. 92;
// https://www.eoas.ubc.ca/books/Practical_Meteorology/prmet/Ch04-Moist.pdf).
// e_s, the saturation vapour pressure of water in kPa by °C: NIST Chemistry WebBook, SRD 69, Thermophysical
// Properties of Fluid Systems, water, saturation properties (IAPWS-95),
// https://webbook.nist.gov/cgi/fluid.cgi?Action=Load&ID=C7732185&Type=SatP&Digits=5&TLow=5&THigh=50&TInc=5&TUnit=C&PUnit=kPa
const NIST_ES = { 5: 0.87258, 10: 1.2282, 15: 1.7058, 20: 2.3393, 25: 3.1699, 30: 4.2470, 35: 5.6290,
                  40: 7.3849, 45: 9.5950, 50: 12.352 };
const dew = (c, rh) => toC(OVERLAYS.dew.value({ temp: fromC(c), rh }));

test("dew point: NIST's saturation vapour pressures", () => {
  // Magnus' formula is a fit: within 0.04 °C of these. A wrong constant or unit is out by far more.
  for (const [t, td] of [[10, 5], [20, 10], [25, 5], [30, 20], [35, 15], [40, 25], [45, 10], [50, 40]]) {
    const rh = 100 * NIST_ES[td] / NIST_ES[t];
    near(dew(t, rh), td, 0.1, `dew point of ${t} °C air at ${rh.toFixed(1)} %`);
  }
});

test("dew point: saturated air's is its temperature", () => {
  for (const t of [-30, 0, 21.5, 45]) near(dew(t, 100), t, 1e-9, `dew point of ${t} °C air at 100 %`);
});

test("dew point: bone-dry air still gives a number", () => {
  // GFS has 0 % in places; the formula's log(0) would be -Infinity.
  assert.ok(Number.isFinite(dew(30, 0)));
});

// ---- Wet bulb -----------------------------------------------------------------------------------------------------
// R. Stull (2011), "Wet-Bulb Temperature from Relative Humidity and Air Temperature", J. Appl. Meteor. Climatol.,
// the formula overlays.js uses. Its worked example, T = 20 °C and RH = 50 %, gives Tw = 13.7 °C: Stull, Practical
// Meteorology (above), ch. 4, p. 95. NCAR's NCL, which implements the same formula, prints 13.69934 for it:
// https://www.ncl.ucar.edu/Document/Functions/Contributed/wetbulb_stull.shtml
test("wet bulb: Stull's worked example", () => {
  const tw = toC(OVERLAYS.wbt.value({ temp: fromC(20), rh: 50 }));
  near(tw, 13.7, 0.05, "Stull, Practical Meteorology p. 95");
  near(tw, 13.69934, 0.00001, "NCL's wetbulb_stull");
});

// ---- Misery index -------------------------------------------------------------------------------------------------
// How warm it feels, as earth.nullschool works it out: the US National Weather Service's wind chill when cold and
// windy, else its heat index above 40 °F, else the air temperature. The NWS charts print whole °F, so the formulas
// must round to them (within 0.5 °F).
const misery = (f, rh, mph) => toF(OVERLAYS.mi.value({ temp: fromF(f), rh, wind: [mph * MPH, 0] }));

// NWS heat index chart, https://www.weather.gov/safety/heat-index (the chart image on that page:
// https://www.weather.gov/images/safety/heatindexchart-650.jpg); the page's own example is 96 °F at 65 % -> 121 °F.
// The chart is the Rothfusz regression without the NWS's humidity adjustments, so it disagrees with the NWS's
// calculator by up to 2.1 °F at 80-87 °F above 85 %; these cells are where no adjustment applies.
// [air °F, relative humidity %, heat index °F]
const HEAT_INDEX = [[90, 50, 95], [96, 60, 116], [96, 65, 121], [100, 40, 109], [86, 70, 95], [104, 45, 124]];

test("misery index when hot: the NWS heat index chart", () => {
  for (const [f, rh, hi] of HEAT_INDEX) near(misery(f, rh, 5), hi, 0.5, `heat index at ${f} °F, ${rh} %`);
});

// NWS wind chill chart (effective 11/01/01), https://www.weather.gov/media/safety/windchillchart3.pdf; its
// example on https://www.weather.gov/safety/cold-wind-chill-chart: 0 °F with a 15 mph wind -> -19 °F.
// [air °F, wind mph, wind chill °F]
const WIND_CHILL = [[40, 5, 36], [30, 10, 21], [0, 15, -19], [-10, 20, -35], [20, 30, 1]];

test("misery index when cold and windy: the NWS wind chill chart", () => {
  for (const [f, mph, wc] of WIND_CHILL) near(misery(f, 50, mph), wc, 0.5, `wind chill at ${f} °F, ${mph} mph`);
});

// The NWS's heat index calculator, heat1() in https://www.wpc.ncep.noaa.gov/html/heatindex.shtml, which prints
// tenths of a °F: the air temperature at or below 40 °F; else Steadman's simple formula, and where that is above
// 79 °F the Rothfusz regression with its adjustments for humidity below 13 % (80-112 °F) and above 85 % (80-87 °F)
// (https://www.wpc.ncep.noaa.gov/html/heatindex_equation.shtml). [air °F, relative humidity %, heat index °F]
const HEAT_INDEX_CALC = [
  [100, 5, 92.5], [95, 0, 87.3], [90, 10, 85.3],     // dry: Rothfusz alone gives 94.2, 90.6, 85.9
  [80, 100, 89.3], [82, 100, 96.0], [84, 95, 100.9],  // humid: Rothfusz alone gives 87.2, 94.5, 100.3
  [65, 60, 64.0], [75, 30, 73.6], [45, 80, 43.0],     // simple formula
  [78, 90, 80.5],                                     // simple formula above 79, so Rothfusz below 80 °F
];

test("misery index when warm: the NWS heat index calculator", () => {
  for (const [f, rh, hi] of HEAT_INDEX_CALC) near(misery(f, rh, 2), hi, 0.05, `heat index at ${f} °F, ${rh} %`);
});

test("misery index in calm cold air: the air temperature", () => {
  // The NWS defines wind chill "only for temperatures at or below 50°F and wind speeds above 3 mph"
  // (https://www.weather.gov/safety/cold-wind-chill-chart); its heat index calculator gives the air temperature at or
  // below 40 °F.
  near(misery(40, 60, 2), 40, 1e-9, "40 °F with a 2 mph wind");
  near(misery(20, 60, 3), 20, 1e-9, "20 °F with a 3 mph wind");
});

// ---- Wind power density -------------------------------------------------------------------------------------------
// AWS Scientific for NREL (1997), Wind Resource Assessment Handbook, NREL/SR-440-22223, ch. 9, pp. 9-6 and 9-7,
// https://docs.nlr.gov/docs/legosti/fy97/22223.pdf: WPD = ½ρv³, with ρ = P/(RT), R = 287 J/(kg·K). Its example at
// 101,325 Pa and 288 K: 55 W/m² at 4.5 m/s (10 mph) and 438 W/m² at 8.9 m/s (20 mph), averaging 246 W/m². (Its
// W/m² match the mph speeds; its m/s are rounded: at 4.5 m/s it would be 56.)
const wpd = (mph) => OVERLAYS.wpd.value({ wind: [mph * MPH * 0.6, mph * MPH * 0.8], temp: 288, mslp: 101325 });

test("wind power density: NREL's worked example", () => {
  near(wpd(10), 55, 0.5, "10 mph");
  near(wpd(20), 438, 0.5, "20 mph");
  near((wpd(10) + wpd(20)) / 2, 246, 0.5, "the two hours' mean");
});
