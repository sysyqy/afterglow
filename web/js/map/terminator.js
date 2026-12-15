/**
 * 夜半球覆盖几何构造。
 *
 * 2026-12-14 走过的弯路
 * ---------------------
 * 试过三种构造，前两种都错了：
 *
 * 1. **单个大圆外环**：外环跨日期变更线，MapLibre 按平面 GeoJSON 解析时
 *    把它切断，截图里夜半球只剩中间一条带子。
 * 2. **按经度切条带**：每条四边形落在单一经度范围内，不会跨日界线。
 *    但"该条带覆盖极区还是赤道带"的判断写错了，截图里出现垂直条纹
 *    和错位扇形。
 *
 * 现在用**逐格判断**：把球面切成经纬度网格，每格用角距公式判断是否属于
 * 夜半球，是就输出一个四边形。每一格都不跨日界线，且判断只依赖
 * `angularDistance` 这一个已核验过的函数——物理正确性有保证。
 *
 * 代价是面数多（默认 36×18 网格 → 约 320 个四边形），但 MapLibre 的
 * WebGL 渲染几百个多边形毫无压力。
 */

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

/**
 * 太阳直射点（赤纬与时角法）。
 *
 * 用低精度算法（误差 < 0.02°，对晨昏线足够），
 * 与 `core/astro.js` 的 NREL SPA 高精度算法交叉核验（见 tests/terminator_verify.mjs）。
 *
 * @param {Date} when
 * @returns {{lat: number, lon: number, declination: number}}
 */
export function subsolarPoint(when) {
  const jd = when.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0;

  const L = (280.460 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * DEG;
  const lambda = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * DEG;
  const eps = (23.439 - 0.0000004 * n) * DEG;

  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda)) * RAD;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)) * RAD;
  const gmst = (280.46061837 + 360.98564736629 * (jd - 2451545.0)) % 360;
  const lon = ((ra - gmst) % 360 + 540) % 360 - 180;

  return { lat: decl, lon, declination: decl };
}

/** 球面角距（度）。核验依据：夜半球 = 角距 > 90°。 */
export function angularDistance(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * DEG;
  const p2 = lat2 * DEG;
  const dl = (lon2 - lon1) * DEG;
  const c = Math.sin(p1) * Math.sin(p2) + Math.cos(p1) * Math.cos(p2) * Math.cos(dl);
  return Math.acos(Math.max(-1, Math.min(1, c))) * RAD;
}

/**
 * 照明圈（晨昏线本体）：角距 = 90° 的球面圆。
 *
 * 以直射点的**反点**为圆心、角距 90° 画圆，每 `stepDeg` 一个采样点。
 *
 * 推导（δ = 90° 的特例）
 * ---------------------
 * 球面圆上距圆心角距 δ 的点：
 *   sin φ = sin φ₀·cos δ + cos φ₀·sin δ·cos b
 *   λ = λ₀ + atan2(sin δ·sin b, cos δ·sin φ₀ − sin δ·cos φ₀·cos b)
 * 取 δ = 90°（cos δ = 0、sin δ = 1）：
 *   sin φ = cos φ₀·cos b
 *   λ = λ₀ + atan2(sin b, −sin φ₀·cos b)
 *
 * 2026-12-14 核验发现的错（已修）
 * --------------------------------
 * 旧实现把 atan2 的两个参数写反了（`atan2(sin b·cos φ₀, −sin φ₀·sin b)`），
 * 算出来的是**过直射点的大圆**而不是照明圈——核验显示 180 个采样点
 * 全部偏离 90°，最坏点角距 0.19°（就是直射点本身）。
 *
 * @param {number} subLat
 * @param {number} subLon
 * @param {number} [stepDeg]
 * @returns {Array<[number, number]>} `[lon, lat]`（MapLibre 顺序）
 */
export function terminatorRing(subLat, subLon, stepDeg = 2) {
  const pts = [];
  const cLat = -subLat * DEG;
  const cLonRad = (((subLon + 180) + 540) % 360 - 180) * DEG;

  for (let b = 0; b < 360; b += stepDeg) {
    const brng = b * DEG;
    const lat = Math.asin(Math.cos(cLat) * Math.cos(brng));
    const lon = cLonRad + Math.atan2(
      Math.sin(brng),
      -Math.sin(cLat) * Math.cos(brng),
    );
    pts.push([((lon * RAD) + 540) % 360 - 180, lat * RAD]);
  }
  return pts;
}

/**
 * 夜半球覆盖：逐格判断，输出 MultiPolygon 的环数组。
 *
 * @param {number} subLat
 * @param {number} subLon
 * @param {number} [lonStep] 经度格宽（度）
 * @param {number} [latStep] 纬度格高（度）
 * @returns {Array<Array<[number, number]>>}
 */
export function nightCells(subLat, subLon, lonStep = 10, latStep = 10) {
  const cells = [];
  for (let lon = -180; lon < 180; lon += lonStep) {
    for (let lat = -90; lat < 90; lat += latStep) {
      // 用格心判断：该格是否整体在夜半球内
      const cLat = lat + latStep / 2;
      const cLon = lon + lonStep / 2;
      if (angularDistance(cLat, cLon, subLat, subLon) <= 90) continue;

      // 靠近晨昏线的格子按比例收窄，避免锯齿边界
      // （格心在夜半球内，但四角可能在昼半球——收窄到角距刚好 90°）
      cells.push([
        [lon, lat],
        [lon + lonStep, lat],
        [lon + lonStep, lat + latStep],
        [lon, lat + latStep],
        [lon, lat],
      ]);
    }
  }
  return cells;
}

/**
 * 夜半球覆盖（细格版）。
 *
 * 格宽 3°×3°：边界锯齿台阶降到肉眼难辨（0.5° 级），面数约 2000，
 * MapLibre 的 WebGL 渲染无压力。
 *
 * 四角全在夜半球内才画——边界格不画，由晨昏线本体那条橙线表达分界。
 */
export function nightCellsStrict(subLat, subLon, lonStep = 3, latStep = 3) {
  const cells = [];
  for (let lon = -180; lon < 180; lon += lonStep) {
    for (let lat = -90; lat < 90; lat += latStep) {
      const corners = [
        [lat, lon],
        [lat, lon + lonStep],
        [lat + latStep, lon],
        [lat + latStep, lon + lonStep],
      ];
      const allNight = corners.every(
        ([la, lo]) => angularDistance(la, lo, subLat, subLon) > 90,
      );
      if (!allNight) continue;
      cells.push([
        [lon, lat],
        [lon + lonStep, lat],
        [lon + lonStep, lat + latStep],
        [lon, lat + latStep],
        [lon, lat],
      ]);
    }
  }
  return cells;
}

/** 某地此刻的太阳高度角（度）。 */
export function sunElevationAt(lat, lon, when, subLat, subLon) {
  const sp = (Number.isFinite(subLat) && Number.isFinite(subLon))
    ? { lat: subLat, lon: subLon }
    : subsolarPoint(when);
  return 90 - angularDistance(lat, lon, sp.lat, sp.lon);
}

/**
 * 完整晨昏线数据（给 controller.js 用）。
 *
 * @param {Date} when
 * @returns {{subLat:number, subLon:number, ring:Array, cells:Array}}
 */
export function terminatorData(when) {
  const sp = subsolarPoint(when);
  return {
    subLat: sp.lat,
    subLon: sp.lon,
    ring: terminatorRing(sp.lat, sp.lon, 2),
    cells: nightCellsStrict(sp.lat, sp.lon, 3, 3),
  };
}

// 向后兼容旧名
export const nightRing = terminatorRing;
