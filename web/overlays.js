// What the weather layer can show, as in earth.nullschool's menu: the heights, the overlays, how each overlay
// is worked out from the forecast's fields, its colours (Earth's scales) and its units.
import { segmentedColorScale, sinebowColor, extendedSinebowColor } from "./earth-colors.js";

// The forecast's files for each field, at each height. Water, cloud and sea-level pressure are for the whole
// air above a place, so both heights use the same files.
const WHOLE_AIR = { tpw: "total_precipitable_water", tcw: "total_cloud_water", mslp: "mean_sea_level_pressure" };
export const HEIGHTS = {
  sfc: {
    label: "Sfc", title: "Surface: wind 10 m up, temperature and humidity 2 m up",
    files: { wind: "wind-surface-level", temp: "temp-surface-level", rh: "relative_humidity-surface-level", ...WHOLE_AIR },
    streakFloat: 0,  // metres above the usual (just above the roofs)
  },
  ft1000: {
    label: "1000 ft", title: "About 1000 ft up: GFS's layer 30-60 hPa above the ground, roughly 900-1,800 ft",
    files: { wind: "wind-agl-60_30mb", temp: "temp-agl-60_30mb", rh: "relative_humidity-agl-60_30mb", ...WHOLE_AIR },
    streakFloat: 400,  // the layer's middle, about 1,300 ft
  },
};

const TEMP_UNITS = [
  { label: "°C", conv: (k) => k - 273.15, precision: 1 },
  { label: "°F", conv: (k) => k * 9 / 5 - 459.67, precision: 1 },
  { label: "K", conv: (k) => k, precision: 1 },
];
export const WIND_UNITS = [
  { label: "km/h", conv: (ms) => ms * 3.6, precision: 0 },
  { label: "m/s", conv: (ms) => ms, precision: 1 },
  { label: "kn", conv: (ms) => ms * 1.943844, precision: 0 },
  { label: "mph", conv: (ms) => ms * 2.236936, precision: 0 },
];
const PERCENT = [{ label: "%", conv: (x) => x, precision: 0 }];
const WATER = [{ label: "kg/m²", conv: (x) => x, precision: 1 }];
const CLOUD = [{ label: "kg/m²", conv: (x) => x, precision: 3 }];
const PRESSURE = [
  { label: "hPa", conv: (pa) => pa / 100, precision: 0 },
  { label: "mmHg", conv: (pa) => pa / 133.322387415, precision: 0 },
  { label: "inHg", conv: (pa) => pa / 3386.389, precision: 1 },
];
const POWER = [
  { label: "kW/m²", conv: (w) => w / 1000, precision: 1 },
  { label: "W/m²", conv: (w) => w, precision: 0 },
];

const tempColor = segmentedColorScale([
  [193, [37, 4, 42]],
  [206, [41, 10, 130]],
  [219, [81, 40, 40]],
  [233.15, [192, 37, 149]],  // -40 C/F
  [255.372, [70, 215, 215]],  // 0 F
  [273.15, [21, 84, 187]],   // 0 C
  [275.15, [24, 132, 14]],   // just above 0 C
  [291, [247, 251, 59]],
  [298, [235, 167, 21]],
  [311, [230, 71, 39]],
  [328, [88, 27, 67]],
]);

// Worked out from temperature (K), relative humidity (%) and wind (m/s); results in K.
const celsius = (k) => k - 273.15;
function dewPoint(t, rh) {  // Magnus formula
  const a = 17.625, b = 243.04, tc = celsius(t);
  const g = Math.log(Math.max(rh, 1) / 100) + a * tc / (b + tc);
  return b * g / (a - g) + 273.15;
}
function wetBulb(t, rh) {  // Stull (2011): within about 1 °C for 5-99 % humidity and -20 to 50 °C
  const tc = celsius(t), r = Math.min(Math.max(rh, 5), 99);
  return tc * Math.atan(0.151977 * Math.sqrt(r + 8.313659)) + Math.atan(tc + r) - Math.atan(r - 1.676331) +
         0.00391838 * r ** 1.5 * Math.atan(0.023101 * r) - 4.686035 + 273.15;
}
// The US weather service's heat index in °F, as its calculator works it out (heat1() in
// https://www.wpc.ncep.noaa.gov/html/heatindex.shtml; the equations: .../html/heatindex_equation.shtml): Steadman's
// simple formula, and above 79 °F Rothfusz's regression with the low and high humidity adjustments.
function heatIndex(f, rh) {
  const simple = 0.5 * (f + 61 + (f - 68) * 1.2 + rh * 0.094);
  if (simple <= 79) return simple;
  let hi = -42.379 + 2.04901523 * f + 10.14333127 * rh - 0.22475541 * f * rh - 0.00683783 * f * f -
           0.05481717 * rh * rh + 0.00122874 * f * f * rh + 0.00085282 * f * rh * rh - 0.00000199 * f * f * rh * rh;
  if (rh <= 13 && f >= 80 && f <= 112) hi -= (13 - rh) / 4 * Math.sqrt((17 - Math.abs(f - 95)) / 17);
  else if (rh > 85 && f >= 80 && f <= 87) hi += (rh - 85) / 10 * (87 - f) / 5;
  return hi;
}
// Feels-like, as Earth works it out: wind chill when cold and windy, else the heat index above 40 °F, else the air.
function misery(t, rh, speed) {
  const f = t * 9 / 5 - 459.67, mph = speed * 2.236936;
  let out = f;
  if (f <= 50 && mph > 3) {
    const v = mph ** 0.16;
    out = 35.74 + 0.6215 * f - 35.75 * v + 0.4275 * f * v;
  } else if (f > 40) {
    out = heatIndex(f, rh);
  }
  return (out + 459.67) * 5 / 9;
}
// Half the air's density times the wind speed cubed. The density uses sea-level pressure, as no ground
// pressure is saved, so it reads a few per cent high on high ground.
const windPower = (speed, t, mslp) => 0.5 * mslp / (287.05 * t) * speed ** 3;

// f: the fields at one place: wind [u, v] in m/s, temp in K, rh in %, tpw and tcw in kg/m², mslp in Pa.
const speed = (f) => Math.hypot(f.wind[0], f.wind[1]);
export const OVERLAYS = {
  wind: { label: "Wind", title: "Wind speed", needs: ["wind"], value: speed, units: WIND_UNITS,
          bounds: [0, 100 / 3.6], color: (ms) => extendedSinebowColor(Math.min(ms * 3.6, 100) / 100) },
  temp: { label: "Temp", title: "Temperature", needs: ["temp"], value: (f) => f.temp, units: TEMP_UNITS,
          bounds: [193, 328], color: tempColor },
  rh: { label: "RH", title: "Relative humidity", needs: ["rh"], value: (f) => f.rh, units: PERCENT,
        bounds: [0, 100], color: (v) => sinebowColor(Math.min(v, 100) / 100) },
  dew: { label: "Dew", title: "Dew point, worked out from temperature and humidity", needs: ["temp", "rh"],
         value: (f) => dewPoint(f.temp, f.rh), units: TEMP_UNITS, bounds: [193, 328], color: tempColor },
  wbt: { label: "WBT", title: "Wet bulb temperature, worked out from temperature and humidity", needs: ["temp", "rh"],
         value: (f) => wetBulb(f.temp, f.rh), units: TEMP_UNITS, bounds: [193, 328], color: tempColor },
  mi: { label: "MI", title: "Misery index: how warm it feels (heat index when hot, wind chill when cold)",
        needs: ["temp", "rh", "wind"], heights: ["sfc"], value: (f) => misery(f.temp, f.rh, speed(f)),
        units: TEMP_UNITS, bounds: [193, 328], color: tempColor },
  wpd: { label: "WPD", title: "Wind power density, from wind, temperature and sea-level pressure",
         needs: ["wind", "temp", "mslp"], value: (f) => windPower(speed(f), f.temp, f.mslp), units: POWER,
         bounds: [0, 80000], color: segmentedColorScale([
           [0, [15, 4, 96]], [250, [30, 8, 180]], [1000, [121, 102, 2]], [2000, [118, 161, 66]],
           [4000, [50, 102, 219]], [8000, [19, 131, 193]], [16000, [59, 204, 227]], [64000, [241, 1, 45]],
           [80000, [243, 0, 241]]]) },
  tpw: { label: "TPW", title: "Total precipitable water: all the water in the air above, as if rained out",
         needs: ["tpw"], value: (f) => f.tpw, units: WATER, bounds: [0, 70], color: segmentedColorScale([
           [0, [230, 165, 30]], [10, [120, 100, 95]], [20, [40, 44, 92]], [30, [21, 13, 193]],
           [40, [75, 63, 235]], [60, [25, 255, 255]], [70, [150, 255, 255]]]) },
  tcw: { label: "TCW", title: "Total cloud water: the water in the clouds above", needs: ["tcw"],
         value: (f) => f.tcw, units: CLOUD, bounds: [0, 1], color: segmentedColorScale([
           [0.0, [5, 5, 89]], [0.2, [170, 170, 230]], [1.0, [255, 255, 255]]]) },
  mslp: { label: "MSLP", title: "Mean sea level pressure", needs: ["mslp"], value: (f) => f.mslp, units: PRESSURE,
          bounds: [92000, 105000], color: segmentedColorScale([
            [92000, [40, 0, 0]], [95000, [187, 60, 31]], [96500, [137, 32, 30]], [98000, [16, 1, 43]],
            [100500, [36, 1, 93]], [101300, [241, 254, 18]], [103000, [228, 246, 223]], [105000, [255, 255, 255]]]) },
};

export const overlayAt = (name, height) => {
  const o = OVERLAYS[name];
  return o && (!o.heights || o.heights.includes(height)) ? o : null;
};

// A value in a unit, as text: "21.4 °C".
export const show = (value, unit) => `${unit.conv(value).toFixed(unit.precision)} ${unit.label}`;
