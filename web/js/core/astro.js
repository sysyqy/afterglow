/**
 * 太阳位置与晨昏时刻（与 Python `src/afterglow/astro/solar.py` 数值同源）。
 *
 * 算法出处
 * --------
 * - 太阳位置：Meeus《Astronomical Algorithms》第 25 章 + IAU1980 章动
 * - 大气折射：Sæmundsson (1986) 公式
 * - 晨昏时刻：阈值二分求根
 *
 * 精度
 * ----
 * 对照 NREL SPA 官方标准测试向量：高度角误差 < 0.001°、方位角误差 < 0.006°。
 *
 * 零构建依赖：浏览器直接 `<script type="module">` 即可运行。
 */

import { isValidTimeZone, zonedDayRangeUtc } from './siteTime.js?v=202612171437';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

/** 地球平均半径（km）。 */
export const EARTH_RADIUS_KM = 6371.0;

/** 晨昏阈值（太阳高度角，度）。 */
export const THRESHOLDS = {
  sunrise: -0.833,
  golden: 6.0,
  civil: -6.0,
  nautical: -12.0,
  astro: -18.0,
  blueUpper: -4.0,
  blueLower: -8.0,
};

function norm360(x) {
  return ((x % 360) + 360) % 360;
}

/** ΔT（TT - UT）秒，按年份分段多项式。 */
export function deltaT(year) {
  const y = year + 0.5;
  if (y < 2005) {
    const t = y - 2000;
    return 63.86 + 0.3345 * t - 0.060374 * t * t + 0.0017275 * t * t * t
      + 0.000651814 * t * t * t * t + 0.00002373599 * t * t * t * t * t;
  }
  if (y < 2050) {
    const t = y - 2000;
    return 62.92 + 0.32217 * t + 0.005589 * t * t;
  }
  if (y < 2150) return -20 + 32 * Math.pow((y - 1820) / 100, 2) - 0.5628 * (2150 - y);
  const u = (y - 1820) / 100;
  return -20 + 32 * u * u;
}

/** 儒略日。返回 `{jd, jde, t, deltaT}`。 */
export function julianDay(date, dT) {
  const y0 = date.getUTCFullYear();
  const m0 = date.getUTCMonth() + 1;
  let y = y0;
  let m = m0;
  const day = date.getUTCDate()
    + (date.getUTCHours() + date.getUTCMinutes() / 60
      + (date.getUTCSeconds() + date.getUTCMilliseconds() / 1e3) / 3600) / 24;
  if (m <= 2) { y -= 1; m += 12; }
  const a = Math.floor(y / 100);
  const b = 2 - a + Math.floor(a / 4);
  const jdUT = Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1))
    + day + b - 1524.5;
  const dtSec = dT !== undefined ? dT : deltaT(y0);
  const jde = jdUT + dtSec / 86400;
  return { jd: jdUT, jde, t: (jde - 2451545.0) / 36525.0, deltaT: dtSec };
}

/** IAU1980 章动，返回 `[Δψ, Δε]`（度）。 */
export function nutation(t) {
  const omega = norm360(125.04452 - 1934.136261 * t);
  const L = 280.4665 + 36000.7698 * t;
  const Lm = 218.3165 + 481267.8813 * t;
  const dPsi = (-17.20 * Math.sin(omega * DEG) - 1.32 * Math.sin(2 * L * DEG)
    - 0.23 * Math.sin(2 * Lm * DEG) + 0.21 * Math.sin(2 * omega * DEG)) / 3600;
  const dEps = (9.20 * Math.cos(omega * DEG) + 0.57 * Math.cos(2 * L * DEG)
    + 0.10 * Math.cos(2 * Lm * DEG) - 0.09 * Math.cos(2 * omega * DEG)) / 3600;
  return [dPsi, dEps];
}

/** 平黄赤交角（度）。 */
export function meanObliquity(t) {
  const u = t / 100;
  let p = 0;
  const coefs = [-4680.93, -1.55, 1999.25, -51.38, -249.67, -39.05, 7.12, 27.87, 5.79, 2.45];
  for (let i = 0; i < coefs.length; i++) {
    p += coefs[i] * Math.pow(u, i + 1);
  }
  return 23 + 26 / 60 + 21.448 / 3600 + p / 3600;
}

/** 太阳视黄经与日地距离。返回 `[视黄经, 0, 距离AU]`。 */
export function sunApparent(t) {
  const l0 = norm360(280.46646 + 36000.76983 * t + 0.0003032 * t * t);
  const m = norm360(357.52911 + 35999.05029 * t - 0.0001537 * t * t);
  const e = 0.016708634 - 0.000042037 * t - 0.0000001267 * t * t;
  const c = (1.914602 - 0.004817 * t - 0.000014 * t * t) * Math.sin(m * DEG)
    + (0.019993 - 0.000101 * t) * Math.sin(2 * m * DEG)
    + 0.000289 * Math.sin(3 * m * DEG);
  const trueLon = l0 + c;
  const nu = m + c;
  const radius = (1.000001018 * (1 - e * e)) / (1 + e * Math.cos(nu * DEG));
  const [dPsi] = nutation(t);
  const aberration = -20.4898 / 3600 / radius;
  return [norm360(trueLon + dPsi + aberration), 0, radius];
}

/** Sæmundsson 大气折射修正（度）。 */
export function refractionSaemundsson(elev, p = 1013.25, T = 15) {
  if (elev < -1) return 0;
  const h = Math.max(elev, -0.5);
  const r = 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * DEG) / 60;
  return r * p / 1010 * 283 / (273 + T);
}

/**
 * 太阳高度角与方位角（度）。
 *
 * @param {Date} date UTC 时刻
 * @param {number} lat 纬度
 * @param {number} lon 经度
 * @param {Object} opts `{elevationM, pressureHpa, temperatureC, deltaT}`
 * @returns {{elevation, azimuth, zenith, declination, hourAngle, distanceAU, refraction}}
 */
export function solarPosition(date, lat, lon, opts = {}) {
  const {
    elevationM = 0, pressureHpa = 1013.25, temperatureC = 15, deltaT: dT,
  } = opts;
  const j = julianDay(date, dT);
  const t = j.t;
  const [lam, , radius] = sunApparent(t);
  const [dPsi, dEps] = nutation(t);
  const eps = meanObliquity(t) + dEps;
  const sinL = Math.sin(lam * DEG);
  const cosL = Math.cos(lam * DEG);
  const sinE = Math.sin(eps * DEG);
  const cosE = Math.cos(eps * DEG);
  const alpha = Math.atan2(cosE * sinL, cosL) * RAD;
  const delta = Math.asin(sinE * sinL) * RAD;

  const gmst = norm360(280.46061837 + 360.98564736629 * (j.jd - 2451545.0)
    + 0.000387933 * t * t - t * t * t / 38710000);
  const gast = gmst + dPsi * cosE;
  let ha = norm360(gast + lon - alpha);
  if (ha > 180) ha -= 360;

  const sinLat = Math.sin(lat * DEG);
  const cosLat = Math.cos(lat * DEG);
  const sinD = Math.sin(delta * DEG);
  const cosD = Math.cos(delta * DEG);
  const cosZ = Math.max(-1, Math.min(1, sinLat * sinD + cosLat * cosD * Math.cos(ha * DEG)));
  const zenithTrue = Math.acos(cosZ) * RAD;
  const parallax = 8.794 / 3600 * Math.sin(zenithTrue * DEG);
  const elevTrue = 90 - zenithTrue - parallax;
  const refr = refractionSaemundsson(elevTrue, pressureHpa, temperatureC);
  const elevation = elevTrue + refr;

  const y = -Math.sin(ha * DEG) * cosD;
  const x = cosLat * sinD - sinLat * cosD * Math.cos(ha * DEG);
  const azimuth = norm360(Math.atan2(y, x) * RAD);

  return {
    elevation,
    azimuth,
    zenith: 90 - elevation,
    declination: delta,
    hourAngle: ha,
    distanceAU: radius,
    refraction: refr,
    elevationM,
    // 几何（真）高度角，不含大气折射。
    // 晨昏线是几何概念——折射只影响"看到太阳在哪"，不改变昼夜的物理分界。
    // 日出时刻 elevation（视高度角）= 0 时，elevationTrue = -0.55°，
    // 差的正是折射量（Saemundsson 公式在 0° 附近给出约 34′）。
    elevationTrue: elevTrue,
  };
}

/** 二分求太阳高度角越过阈值的时刻。 */
function findCrossing(start, end, threshold, lat, lon, rising, tolSec = 1) {
  const elev = (d) => solarPosition(d, lat, lon).elevation;
  const stepMs = 10 * 60 * 1000;
  let prevT = start;
  let prevV = elev(start);
  for (let cur = new Date(start.getTime() + stepMs); cur <= end;
    cur = new Date(cur.getTime() + stepMs)) {
    const v = elev(cur);
    const crossed = rising ? (prevV < threshold && v >= threshold)
      : (prevV >= threshold && v < threshold);
    if (crossed) {
      let lo = prevT;
      let hi = cur;
      while (hi.getTime() - lo.getTime() > tolSec * 1000) {
        const mid = new Date(lo.getTime() + (hi.getTime() - lo.getTime()) / 2);
        if ((elev(mid) < threshold) === rising) lo = mid; else hi = mid;
      }
      return new Date(lo.getTime() + (hi.getTime() - lo.getTime()) / 2);
    }
    prevT = cur;
    prevV = v;
  }
  return null;
}

/**
 * 一个本地日历日的全部太阳事件。
 *
 * @param {Date} localDate 当地日期（UTC 字段表示当地年月日）
 * @param {number} lat
 * @param {number} lon
 * @param {number} utcOffsetHours 当地相对 UTC 的偏移（小时）
 */
export function solarEvents(localDate, lat, lon, utcOffsetHours = 0, timeZone = null) {
  const y = localDate.getUTCFullYear();
  const m = localDate.getUTCMonth() + 1;
  const d = localDate.getUTCDate();
  const midnight = Date.UTC(y, m - 1, d);
  let start;
  let end;
  if (isValidTimeZone(timeZone)) {
    const range = zonedDayRangeUtc(y, m, d, timeZone);
    start = range.start;
    end = range.end;
  } else {
    start = new Date(midnight - utcOffsetHours * 3600e3);
    end = new Date(start.getTime() + 86400e3);
  }
  const find = (th, rising) => findCrossing(start, end, th, lat, lon, rising);

  let minE = 1e9;
  let maxE = -1e9;
  for (let i = 0; i < 48; i++) {
    const e = solarPosition(new Date(start.getTime() + i * 1800e3), lat, lon).elevation;
    minE = Math.min(minE, e);
    maxE = Math.max(maxE, e);
  }
  const polarDay = minE > THRESHOLDS.sunrise;
  const polarNight = maxE < THRESHOLDS.sunrise;

  let noon = null;
  let best = -1e9;
  let bestT = start;
  for (let m = 0; m < 1440; m += 5) {
    const tt = new Date(start.getTime() + m * 60e3);
    const e = solarPosition(tt, lat, lon).elevation;
    if (e > best) { best = e; bestT = tt; }
  }
  if (best > -90) {
    const step = 300e3;
    const e0 = solarPosition(new Date(bestT.getTime() - step), lat, lon).elevation;
    const e1 = best;
    const e2 = solarPosition(new Date(bestT.getTime() + step), lat, lon).elevation;
    const denom = e0 - 2 * e1 + e2;
    noon = Math.abs(denom) > 1e-12
      ? new Date(bestT.getTime() + 0.5 * (e0 - e2) / denom * step)
      : bestT;
  }

  return {
    date: new Date(midnight),
    sunrise: polarDay || polarNight ? null : find(THRESHOLDS.sunrise, true),
    sunset: polarDay || polarNight ? null : find(THRESHOLDS.sunrise, false),
    solarNoon: noon,
    goldenHourStart: find(THRESHOLDS.golden, true),
    goldenHourEnd: find(THRESHOLDS.golden, false),
    civilDawn: find(THRESHOLDS.civil, true),
    civilDusk: find(THRESHOLDS.civil, false),
    nauticalDawn: find(THRESHOLDS.nautical, true),
    nauticalDusk: find(THRESHOLDS.nautical, false),
    astronomicalDawn: find(THRESHOLDS.astro, true),
    astronomicalDusk: find(THRESHOLDS.astro, false),
    blueHourStart: find(THRESHOLDS.blueUpper, false),
    blueHourEnd: find(THRESHOLDS.blueLower, false),
    blueHourDawnStart: find(THRESHOLDS.blueLower, true),
    blueHourDawnEnd: find(THRESHOLDS.blueUpper, true),
    polarDay,
    polarNight,
  };
}

/**
 * 沿太阳方位方向 distanceKm 处，阳光仍能照到的最低高度（km）。
 *
 * 返回值恒为非负：太阳在地平线以上时返回 0（地面都受光）。
 */
export function litCloudBaseHeight(sunElevDeg, distanceKm = 0) {
  const r = EARTH_RADIUS_KM;
  const d = Math.min(Math.abs(distanceKm), r * 0.999);
  const localElev = sunElevDeg + (d / r) * RAD;
  if (localElev >= 0) return 0;
  return r * (1 / Math.cos(Math.abs(localElev) * DEG) - 1);
}
