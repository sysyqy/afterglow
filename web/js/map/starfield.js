/**
 * 星空背景（第 3 节）。
 *
 * 为什么自己做
 * ------------
 * MapLibre 的 sky 规范**没有星空**（文档原话："The sky specification has no
 * `space-color` or star field"），而且 "MapLibre draws the globe on a transparent
 * canvas, so what you see around the sphere is the background of the map container"。
 *
 * 也就是说**地球外围是页面 CSS 背景，不是引擎画的**。深空、银河、月球只能自己做。
 *
 * 天文来源
 * --------
 * - 银道坐标：IAU J2000 银道坐标系标准旋转矩阵（银心 α=266.405°、δ=-28.936°；
 *   北银极 α=192.85948°、δ=27.12825°，银道面对赤道面倾角 62.87°、升交点
 *   赤经 282.86° 与之一致）。不是随便画一条斜带。
 * - 月球位置：Meeus《Astronomical Algorithms》第 47 章（ELP-2000/82 截断级数）
 *   求黄经、黄纬、地心距，再按观测点做视差、赤道→地平投影。
 *   时间基准、章动、黄赤交角复用 `core/astro.js`。
 * - 月相：由太阳视黄经与月球视黄经的夹角连续计算，不是查表。
 *   命名的朔望时刻（北京时间，上海天文馆 2026 日历）用于自检：
 *     2026-12-09 08:51 新月 / 2026-12-17 13:42 上弦 / 2026-12-24 09:28 满月。
 * - 星表：固定种子的程序化星表（星等按 10^(0.5m) 累积分布、色温分组、
 *   沿真实银道面加密）。NASA Tycho 是公有领域，但这里不引入 MB 级数据。
 *
 * 渲染
 * ----
 * - 画布在最底层（#starfield），3D 态（zoom < 10）由 main.js 显示；画布自己铺
 *   一层深靛/近黑的深空底（不是死黑），否则浅色主题下星光没地方落。
 * - 天球按观测点（相机中心经纬度）的地平坐标做方位等距投影：屏幕中心是天顶，
 *   半径 (90 - 高度角)/90 * R 处是地平线；地平线以下不画星，月球地平线以下不画。
 * - 静态深空底缓存在离屏 canvas；星与银河用预渲染 sprite + 合批 Path2D；
 *   update() 只登记 rAF，一帧最多画一次。
 * - DPR 上限 2。
 */

import {
  julianDay,
  nutation,
  meanObliquity,
  sunApparent,
  solarPosition,
  refractionSaemundsson,
} from '../core/astro.js?v=202612160301';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const TAU = Math.PI * 2;
const EARTH_RADIUS_KM = 6371.0;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function norm360(x) {
  return ((x % 360) + 360) % 360;
}

/**
 * 银道面参数（J2000）：倾角 62.87°、升交点赤经 282.86°、银心 α=266.405° δ=-28.936°。
 * 下面的 EQ_TO_GAL 是 IAU J2000 标准旋转矩阵，与这三个数一致（银心方向直接落回
 * RA 266.405° / Dec -28.936°，见 galacticToEquatorial(0, 0)）。
 */

/** 赤道 → 银道 的 J2000 旋转矩阵（行主序）。 */
const EQ_TO_GAL = [
  [-0.0548755604, -0.8734370902, -0.4838350155],
  [0.4941094279, -0.4448296300, 0.7469822445],
  [-0.8676661490, -0.1980763734, 0.4559837762],
];

/**
 * 赤道坐标（J2000）→ 银道坐标 `[lDeg, bDeg]`。
 */
export function equatorialToGalactic(raDeg, decDeg) {
  const ra = raDeg * DEG;
  const dec = decDeg * DEG;
  const x = Math.cos(dec) * Math.cos(ra);
  const y = Math.cos(dec) * Math.sin(ra);
  const z = Math.sin(dec);
  const xg = EQ_TO_GAL[0][0] * x + EQ_TO_GAL[0][1] * y + EQ_TO_GAL[0][2] * z;
  const yg = EQ_TO_GAL[1][0] * x + EQ_TO_GAL[1][1] * y + EQ_TO_GAL[1][2] * z;
  const zg = EQ_TO_GAL[2][0] * x + EQ_TO_GAL[2][1] * y + EQ_TO_GAL[2][2] * z;
  return [norm360(Math.atan2(yg, xg) * RAD), Math.asin(clamp(zg, -1, 1)) * RAD];
}

/**
 * 赤道坐标 → 银道坐标（返回银纬，度）。银纬 = 0 就是银道面。
 */
export function galacticLatitude(raDeg, decDeg) {
  return equatorialToGalactic(raDeg, decDeg)[1];
}

/**
 * 银道坐标 → 赤道坐标（返回 `[raDeg, decDeg]`，J2000）。
 */
export function galacticToEquatorial(lDeg, bDeg) {
  const l = lDeg * DEG;
  const b = bDeg * DEG;
  const xg = Math.cos(b) * Math.cos(l);
  const yg = Math.cos(b) * Math.sin(l);
  const zg = Math.sin(b);
  const x = EQ_TO_GAL[0][0] * xg + EQ_TO_GAL[1][0] * yg + EQ_TO_GAL[2][0] * zg;
  const y = EQ_TO_GAL[0][1] * xg + EQ_TO_GAL[1][1] * yg + EQ_TO_GAL[2][1] * zg;
  const z = EQ_TO_GAL[0][2] * xg + EQ_TO_GAL[1][2] * yg + EQ_TO_GAL[2][2] * zg;
  return [norm360(Math.atan2(y, x) * RAD), Math.asin(clamp(z, -1, 1)) * RAD];
}

// ---------------------------------------------------------------------------
// 月球：Meeus 第 47 章（截断级数，精度约 0.01° / 几十公里）
// ---------------------------------------------------------------------------

/** 表 47.A：周期项 [D, M, M', F, Σl 系数(1e-6 度), Σr 系数(1e-3 公里)]，取前 60 项。 */
const MOON_LR_TERMS = [
  [0, 0, 1, 0, 6288774, -20905355],
  [2, 0, -1, 0, 1274027, -3699111],
  [2, 0, 0, 0, 658314, -2955968],
  [0, 0, 2, 0, 213618, -569925],
  [0, 1, 0, 0, -185116, 48888],
  [0, 0, 0, 2, -114332, -3149],
  [2, 0, -2, 0, 58793, 246158],
  [2, -1, -1, 0, 57066, -152138],
  [2, 0, 1, 0, 53322, -170733],
  [2, -1, 0, 0, 45758, -204586],
  [0, 1, -1, 0, -40923, -129620],
  [1, 0, 0, 0, -34720, 108743],
  [0, 1, 1, 0, -30383, 104755],
  [2, 0, 0, -2, 15327, 10321],
  [0, 0, 1, 2, -12528, 0],
  [0, 0, 1, -2, 10980, 79661],
  [4, 0, -1, 0, 10675, -34782],
  [0, 0, 3, 0, 10034, -23210],
  [4, 0, -2, 0, 8548, -21636],
  [2, 1, -1, 0, -7888, 24208],
  [2, 1, 0, 0, -6766, 30824],
  [1, 0, -1, 0, -5163, -8379],
  [1, 1, 0, 0, 4987, -16675],
  [2, -1, 1, 0, 4036, -12831],
  [2, 0, 2, 0, 3994, -10445],
  [4, 0, 0, 0, 3861, -11650],
  [2, 0, -3, 0, 3665, 14403],
  [0, 1, -2, 0, -2689, -7003],
  [2, 0, -1, 2, -2602, 0],
  [2, -1, -2, 0, 2390, 10056],
  [1, 0, 1, 0, -2348, 6322],
  [2, -2, 0, 0, 2236, -9884],
  [0, 1, 2, 0, -2120, 5751],
  [0, 2, 0, 0, -2069, 0],
  [2, -2, -1, 0, 1773, -4950],
  [2, 0, 1, -2, -1595, 4130],
  [4, -1, -1, 0, 1215, -3958],
  [0, 0, 2, 2, -1110, 0],
  [3, 0, -1, 0, -892, 3258],
  [2, 1, 1, 0, -810, 2616],
  [4, -1, -2, 0, 759, -1897],
  [0, 2, -1, 0, -713, -2117],
  [2, 2, -1, 0, -700, 2354],
  [2, 1, -2, 0, -691, 0],
  [2, -1, 0, -2, 596, 0],
  [4, 0, 1, 0, 549, -1423],
  [0, 0, 4, 0, 537, -1117],
  [4, -1, 0, 0, 520, -1571],
  [1, 0, -2, 0, -487, -1739],
  [2, 1, 0, -2, -399, 0],
  [0, 0, 2, -2, -381, -4421],
  [1, 1, 1, 0, 351, 0],
  [3, 0, -2, 0, -340, 0],
  [4, 0, -3, 0, 330, 0],
  [2, -1, 2, 0, 327, 0],
  [0, 2, 1, 0, -323, 1165],
  [1, 1, -1, 0, 299, 0],
  [2, 0, 3, 0, 294, 0],
  [2, 0, -1, -2, 0, 8752],
];

/** 表 47.B：周期项 [D, M, M', F, Σb 系数(1e-6 度)]，取前 60 项。 */
const MOON_B_TERMS = [
  [0, 0, 0, 1, 5128122],
  [0, 0, 1, 1, 280602],
  [0, 0, 1, -1, 277693],
  [2, 0, 0, -1, 173237],
  [2, 0, -1, 1, 55413],
  [2, 0, -1, -1, 46271],
  [2, 0, 0, 1, 32573],
  [0, 0, 2, 1, 17198],
  [2, 0, 1, -1, 9266],
  [0, 0, 2, -1, 8822],
  [2, -1, 0, -1, 8216],
  [2, 0, -2, -1, 4324],
  [2, 0, 1, 1, 4200],
  [2, 1, 0, -1, -3359],
  [2, -1, -1, 1, 2463],
  [2, -1, 0, 1, 2211],
  [2, -1, -1, -1, 2065],
  [0, 1, -1, -1, -1870],
  [4, 0, -1, -1, 1828],
  [0, 1, 0, 1, -1794],
  [0, 0, 0, 3, -1749],
  [0, 1, -1, 1, -1565],
  [1, 0, 0, 1, -1491],
  [0, 1, 1, 1, -1475],
  [0, 1, 1, -1, -1410],
  [0, 1, 0, -1, -1344],
  [1, 0, 0, -1, -1335],
  [0, 0, 3, 1, 1107],
  [4, 0, 0, -1, 1021],
  [4, 0, -1, 1, 833],
  [0, 0, 1, -3, 777],
  [4, 0, -2, 1, 671],
  [2, 0, 0, -3, 607],
  [2, 0, 2, -1, 596],
  [2, -1, 1, -1, 491],
  [2, 0, -2, 1, -451],
  [0, 0, 3, -1, 439],
  [2, 0, 2, 1, 422],
  [2, 0, -3, -1, 421],
  [2, 1, -1, 1, -366],
  [2, 1, 0, 1, -351],
  [4, 0, 0, 1, 331],
  [2, -1, 1, 1, 315],
  [2, -2, 0, -1, 302],
  [0, 0, 1, 3, -283],
  [2, 1, 1, -1, -229],
  [1, 1, 0, -1, 223],
  [1, 1, 0, 1, 223],
  [0, 1, -2, -1, -220],
  [2, 1, -1, -1, -220],
  [1, 0, 1, 1, -185],
  [2, -1, -2, -1, 181],
  [0, 1, 2, 1, -177],
  [4, 0, -2, -1, 176],
  [4, -1, -1, -1, 166],
  [1, 0, 1, -1, -164],
  [4, 0, 1, -1, 132],
  [1, 0, -1, -1, -119],
  [4, -1, 0, -1, 115],
  [2, -2, 0, 1, 107],
];

/** 月相名（按日月黄经差，°）。 */
function phaseLabel(elongationDeg, waxing) {
  if (elongationDeg < 7.5) return '新月';
  if (elongationDeg > 172.5) return '满月';
  if (Math.abs(elongationDeg - 90) <= 7.5) return waxing ? '上弦月' : '下弦月';
  if (elongationDeg < 90) return waxing ? '蛾眉月' : '残月';
  return waxing ? '盈凸月' : '亏凸月';
}

/**
 * 地心月球状态（赤道坐标 + 黄道坐标 + 月相）。
 *
 * @param {Date} date UTC 时刻
 * @param {Object} [opts] `{deltaT}`
 * @returns {{ra:number, dec:number, lambda:number, beta:number, distanceKm:number,
 *   sunLambda:number, elongation:number, illumination:number, phase:number,
 *   waxing:boolean, phaseName:string}}
 */
export function moonGeocentric(date, opts = {}) {
  const j = julianDay(date, opts.deltaT);
  const T = j.t;
  const T2 = T * T;
  const T3 = T2 * T;
  const T4 = T3 * T;

  const Lp = norm360(218.3164477 + 481267.88123421 * T - 0.0015786 * T2
    + T3 / 538841 - T4 / 65194000);
  const D = norm360(297.8501921 + 445267.1114034 * T - 0.0018819 * T2
    + T3 / 545868 - T4 / 113065000);
  const M = norm360(357.5291092 + 35999.0502909 * T - 0.0001536 * T2
    + T3 / 24490000);
  const Mp = norm360(134.9633964 + 477198.8675055 * T + 0.0087414 * T2
    + T3 / 69699 - T4 / 14712000);
  const F = norm360(93.2720950 + 483202.0175233 * T - 0.0036539 * T2
    - T3 / 3526000 + T4 / 863310000);
  const E = 1 - 0.002516 * T - 0.0000074 * T2;
  const E2 = E * E;

  let sl = 0;
  let sr = 0;
  let sb = 0;
  for (let i = 0; i < MOON_LR_TERMS.length; i++) {
    const t = MOON_LR_TERMS[i];
    const arg = (t[0] * D + t[1] * M + t[2] * Mp + t[3] * F) * DEG;
    const mAbs = Math.abs(t[1]);
    const eF = mAbs === 0 ? 1 : (mAbs === 1 ? E : E2);
    sl += t[4] * eF * Math.sin(arg);
    if (t[5] !== 0) sr += t[5] * eF * Math.cos(arg);
  }
  for (let i = 0; i < MOON_B_TERMS.length; i++) {
    const t = MOON_B_TERMS[i];
    const arg = (t[0] * D + t[1] * M + t[2] * Mp + t[3] * F) * DEG;
    const mAbs = Math.abs(t[1]);
    const eF = mAbs === 0 ? 1 : (mAbs === 1 ? E : E2);
    sb += t[4] * eF * Math.sin(arg);
  }

  // 附加项（A1/A2/A3，Meeus 式 47.5 / 47.6）
  const A1 = (119.75 + 131.849 * T) * DEG;
  const A2 = (53.09 + 479264.290 * T) * DEG;
  const A3 = (313.45 + 481266.484 * T) * DEG;
  sl += 3958 * Math.sin(A1) + 1962 * Math.sin((Lp - F) * DEG) + 318 * Math.sin(A2);
  sb += -2235 * Math.sin(Lp * DEG) + 382 * Math.sin(A3)
    + 175 * Math.sin(A1 - F * DEG) + 175 * Math.sin(A1 + F * DEG)
    + 127 * Math.sin((Lp - Mp) * DEG) - 115 * Math.sin((Lp + Mp) * DEG);

  const [dPsi, dEps] = nutation(T);
  const lambda = norm360(Lp + sl / 1e6 + dPsi); // 视黄经
  const beta = sb / 1e6; // 黄纬
  const distanceKm = 385000.56 + sr / 1000;
  const eps = (meanObliquity(T) + dEps) * DEG;

  const lam = lambda * DEG;
  const bet = beta * DEG;
  const sinL = Math.sin(lam);
  const cosL = Math.cos(lam);
  const sinB = Math.sin(bet);
  const cosB = Math.cos(bet);
  const sinE = Math.sin(eps);
  const cosE = Math.cos(eps);
  const xEq = cosB * cosL;
  const yEq = cosB * sinL * cosE - sinB * sinE;
  const zEq = cosB * sinL * sinE + sinB * cosE;
  const ra = norm360(Math.atan2(yEq, xEq) * RAD);
  const dec = Math.asin(clamp(zEq, -1, 1)) * RAD;

  const [sunLambda] = sunApparent(T);
  const dLon = norm360(lambda - sunLambda);
  const signedDiff = dLon > 180 ? dLon - 360 : dLon;
  const elongRad = Math.acos(clamp(Math.cos(bet) * Math.cos(signedDiff * DEG), -1, 1));
  const elongation = elongRad * RAD;
  const illumination = (1 - Math.cos(elongRad)) / 2;
  const waxing = signedDiff >= 0 && signedDiff < 180;

  return {
    ra,
    dec,
    lambda,
    beta,
    distanceKm,
    sunLambda,
    elongation,
    illumination,
    /** 相位角 0~1 的周期位置：0 新月 / 0.25 上弦 / 0.5 满月 / 0.75 下弦。 */
    phase: elongation / 360,
    waxing,
    phaseName: phaseLabel(elongation, waxing),
  };
}

/**
 * 观测点处的月球位置（地平坐标，含视差与大气折射）。
 *
 * @param {Date} date UTC 时刻
 * @param {number} lat 观测点纬度（度，北正）
 * @param {number} lon 观测点经度（度，东正）
 * @param {Object} [opts] `{deltaT, pressureHpa, temperatureC}`
 * @returns {{ra:number, dec:number, lambda:number, beta:number, distanceKm:number,
 *   sunLambda:number, elongation:number, illumination:number, phase:number,
 *   waxing:boolean, phaseName:string, elevation:number, elevationTrue:number,
 *   elevationGeo:number, azimuth:number, parallaxDeg:number, hourAngle:number}}
 */
export function moonPosition(date, lat = 0, lon = 0, opts = {}) {
  const geo = moonGeocentric(date, opts);
  const j = julianDay(date, opts.deltaT);
  const T = j.t;
  const [dPsi, dEps] = nutation(T);
  const eps = (meanObliquity(T) + dEps) * DEG;
  const gmst = norm360(280.46061837 + 360.98564736629 * (j.jd - 2451545.0)
    + 0.000387933 * T * T - T * T * T / 38710000);
  const gast = gmst + dPsi * Math.cos(eps);

  let ha = norm360(gast + lon - geo.ra);
  if (ha > 180) ha -= 360;

  const latR = lat * DEG;
  const decR = geo.dec * DEG;
  const haR = ha * DEG;
  const sinLat = Math.sin(latR);
  const cosLat = Math.cos(latR);
  const sinDec = Math.sin(decR);
  const cosDec = Math.cos(decR);
  const sinAlt = clamp(sinLat * sinDec + cosLat * cosDec * Math.cos(haR), -1, 1);
  const altGeo = Math.asin(sinAlt);
  const az = norm360(Math.atan2(
    -cosDec * Math.sin(haR),
    cosLat * sinDec - sinLat * cosDec * Math.cos(haR),
  ) * RAD);

  const parallaxRad = Math.asin(clamp(EARTH_RADIUS_KM / geo.distanceKm, -1, 1));
  const altTopo = altGeo - parallaxRad * Math.cos(altGeo);
  const elevTrue = altTopo * RAD;
  const refr = refractionSaemundsson(
    elevTrue,
    opts.pressureHpa ?? 1013.25,
    opts.temperatureC ?? 15,
  );
  const elevation = elevTrue + refr;

  return {
    ...geo,
    elevation,
    elevationTrue: elevTrue,
    elevationGeo: altGeo * RAD,
    azimuth: az,
    parallaxDeg: parallaxRad * RAD,
    hourAngle: ha,
  };
}

// ---------------------------------------------------------------------------
// 星表
// ---------------------------------------------------------------------------

/** 确定性伪随机（mulberry32）。 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rnd() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 生成星表（确定性，固定种子保证每次画面一致）。
 *
 * 星等按 N(<m) ∝ 10^(0.5 m) 累积分布采样（亮星少、暗星多），
 * 位置按真实银道面加权（银纬 ±9° 高斯带 + 银心方向加密），
 * 颜色按色温分组（蓝白 → 白 → 黄 → 橙红）。
 *
 * @param {number} [count]
 * @returns {Array<{ra:number, dec:number, mag:number, tint:number}>}
 */
export function buildStarCatalog(count = 2600) {
  const rnd = mulberry32(0x9E3779B9);
  const stars = [];
  const magMin = 0.6;
  const magMax = 6.6;
  const base = Math.pow(10, 0.5 * magMin);
  const span = Math.pow(10, 0.5 * magMax) - base;
  let guard = 0;

  while (stars.length < count && guard++ < count * 80) {
    const u = rnd() * 2 - 1;
    const dec = Math.asin(u) * RAD;
    const ra = rnd() * 360;

    const [gl, gb] = equatorialToGalactic(ra, dec);
    const band = Math.exp(-(gb * gb) / (2 * 9 * 9));
    const dl = Math.abs(((gl + 180) % 360) - 180); // 到银心方向的角度差
    const core = Math.exp(-(dl * dl) / (2 * 40 * 40));
    const weight = 0.22 + 0.78 * band * (0.55 + 0.45 * core);
    if (rnd() > weight) continue;

    const mag = 2 * Math.log10(base + rnd() * span);
    const t = rnd();
    let tint;
    if (t < 0.16) tint = 0.02 + rnd() * 0.2;
    else if (t < 0.55) tint = 0.22 + rnd() * 0.3;
    else if (t < 0.84) tint = 0.54 + rnd() * 0.26;
    else tint = 0.8 + rnd() * 0.2;

    stars.push({ ra, dec, mag, tint });
  }
  return stars;
}

/** 四档星色（蓝白 / 白 / 黄 / 橙红）。 */
const STAR_COLORS = [
  [172, 196, 255],
  [248, 246, 240],
  [255, 230, 190],
  [255, 192, 150],
];

function tintIndex(tint) {
  return tint < 0.28 ? 0 : tint < 0.56 ? 1 : tint < 0.84 ? 2 : 3;
}

/** 亮星 alpha 分档（暗星合批用）。 */
const FAINT_ALPHAS = [0.3, 0.42, 0.54, 0.66, 0.78];

// ---------------------------------------------------------------------------
// 程序化 sprite（星点光晕、星云、尘埃、月面）
// ---------------------------------------------------------------------------

function makeStarlightSprite(rgb) {
  const S = 64;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.16, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.7)`);
  gr.addColorStop(0.42, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.15)`);
  gr.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`);
  g.fillStyle = gr;
  g.fillRect(0, 0, S, S);
  return c;
}

function makeNebulaSprite(rgb, coreAlpha) {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  const [r, gg, b] = rgb;
  gr.addColorStop(0, `rgba(${r},${gg},${b},${coreAlpha})`);
  gr.addColorStop(0.28, `rgba(${r},${gg},${b},${coreAlpha * 0.58})`);
  gr.addColorStop(0.58, `rgba(${r},${gg},${b},${coreAlpha * 0.22})`);
  gr.addColorStop(0.84, `rgba(${r},${gg},${b},${coreAlpha * 0.06})`);
  gr.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  g.fillStyle = gr;
  g.fillRect(0, 0, S, S);
  return c;
}

/** 银河云团颜色：冷蓝 / 蓝白 / 暖白金 / 蓝紫。 */
const MILKY_COLORS = [
  [116, 152, 255],
  [186, 204, 255],
  [255, 228, 190],
  [176, 138, 224],
];

/** 程序化银河（银道坐标系的云团与尘埃带，固定种子）。 */
function buildMilkyWay() {
  const rnd = mulberry32(0x51A7F13D);
  const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.72;
  const glows = [];
  const dusts = [];

  // 主带：沿银道面 b≈0 的弥散云团（每团较大、数量控制在 130 以内）
  for (let i = 0; i < 130; i++) {
    const l = rnd() * 360;
    const dl = Math.abs(((l + 180) % 360) - 180);
    const core = Math.exp(-(dl * dl) / (2 * 45 * 45));
    const sigma = 4.5 + 7 * rnd() + 4 * core;
    const b = clamp(gauss() * sigma, -30, 30);
    const radiusDeg = 6 + 7 * rnd() + core * 5;
    let ci;
    if (core > 0.45) ci = rnd() < 0.62 ? 2 : 1;
    else {
      const t = rnd();
      ci = t < 0.42 ? 0 : (t < 0.72 ? 1 : (t < 0.9 ? 3 : 2));
    }
    const alpha = (0.18 + 0.24 * rnd()) * (0.55 + 0.8 * core);
    const [ra, dec] = galacticToEquatorial(l, b);
    glows.push({
      ra, dec, sinD: Math.sin(dec * DEG), cosD: Math.cos(dec * DEG),
      radiusDeg, colorIdx: ci, alpha,
    });
  }

  // 银核方向（l≈0, b≈0）的暖色隆起
  for (let i = 0; i < 14; i++) {
    const l = norm360(gauss() * 12);
    const b = clamp(gauss() * 5, -20, 20);
    const radiusDeg = 10 + 9 * rnd();
    const [ra, dec] = galacticToEquatorial(l, b);
    glows.push({
      ra, dec, sinD: Math.sin(dec * DEG), cosD: Math.cos(dec * DEG),
      radiusDeg, colorIdx: rnd() < 0.65 ? 2 : 1,
      alpha: 0.16 + 0.2 * rnd(),
    });
  }

  // 暗尘埃带：贴着银道面，靠近银心更浓（Great Rift 的抽象）
  for (let i = 0; i < 46; i++) {
    const l = rnd() * 360;
    const dl = Math.abs(((l + 180) % 360) - 180);
    const core = Math.exp(-(dl * dl) / (2 * 50 * 50));
    const b = clamp(gauss() * (1.2 + 2.2 * rnd()), -14, 14);
    const radiusDeg = 4 + 6 * rnd();
    const [ra, dec] = galacticToEquatorial(l, b);
    dusts.push({
      ra, dec, sinD: Math.sin(dec * DEG), cosD: Math.cos(dec * DEG),
      radiusDeg, alpha: (0.22 + 0.36 * rnd()) * (0.45 + 0.55 * core),
    });
  }
  return { glows, dusts };
}

/** 程序化月面：月海 + 环形山 + 边缘变暗（不含相位阴影）。 */
function makeMoonSprite() {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const R = S / 2 - 4;
  const cx = S / 2;
  const cy = S / 2;
  const rnd = mulberry32(0xA11CE5);

  g.save();
  g.beginPath();
  g.arc(cx, cy, R, 0, TAU);
  g.clip();

  const base = g.createRadialGradient(cx - R * 0.25, cy - R * 0.28, R * 0.08, cx, cy, R);
  base.addColorStop(0, '#fbf8ef');
  base.addColorStop(0.5, '#ebe6d8');
  base.addColorStop(0.82, '#cfc9ba');
  base.addColorStop(1, '#a9a496');
  g.fillStyle = base;
  g.fillRect(0, 0, S, S);

  // 月海（相对圆心的归一化位置、半径、明度）
  const maria = [
    [-0.30, -0.34, 0.24, 0.20, -0.5, 0.42],
    [-0.06, -0.26, 0.15, 0.14, 0.2, 0.36],
    [0.14, -0.14, 0.18, 0.16, 0.1, 0.38],
    [0.36, -0.20, 0.10, 0.13, -0.2, 0.34],
    [-0.46, 0.02, 0.22, 0.24, 0.3, 0.30],
    [-0.10, 0.12, 0.14, 0.12, 0.0, 0.26],
    [0.22, 0.20, 0.11, 0.12, 0.4, 0.24],
    [-0.28, 0.34, 0.13, 0.10, 0.0, 0.22],
  ];
  for (let i = 0; i < maria.length; i++) {
    const [dx, dy, rx, ry, rot, a] = maria[i];
    g.save();
    g.translate(cx + dx * R, cy + dy * R);
    g.rotate(rot);
    g.scale(rx * R, ry * R);
    const mg = g.createRadialGradient(0, 0, 0.15, 0, 0, 1);
    mg.addColorStop(0, `rgba(104,110,128,${a})`);
    mg.addColorStop(0.65, `rgba(112,118,136,${a * 0.7})`);
    mg.addColorStop(1, 'rgba(122,128,144,0)');
    g.fillStyle = mg;
    g.beginPath();
    g.arc(0, 0, 1, 0, TAU);
    g.fill();
    g.restore();
  }

  // 环形山：亮环 + 暗底
  for (let i = 0; i < 90; i++) {
    const ang = rnd() * TAU;
    const rad = Math.sqrt(rnd()) * R * 0.95;
    const px = cx + Math.cos(ang) * rad;
    const py = cy + Math.sin(ang) * rad;
    const cr = (1.1 + rnd() * 4.2) * (R / 124);
    g.fillStyle = `rgba(255,252,240,${0.1 + rnd() * 0.16})`;
    g.beginPath();
    g.arc(px - cr * 0.15, py - cr * 0.15, cr * 1.12, 0, TAU);
    g.fill();
    g.fillStyle = `rgba(92,96,108,${0.1 + rnd() * 0.18})`;
    g.beginPath();
    g.arc(px, py, cr * 0.78, 0, TAU);
    g.fill();
  }

  // 亮射线坑（第谷、哥白尼等大致方位）
  const rays = [[-0.05, 0.55], [0.30, 0.42], [-0.48, -0.12]];
  for (let i = 0; i < rays.length; i++) {
    const px = cx + rays[i][0] * R;
    const py = cy + rays[i][1] * R;
    const rg = g.createRadialGradient(px, py, 0, px, py, R * 0.22);
    rg.addColorStop(0, 'rgba(255,255,250,0.55)');
    rg.addColorStop(1, 'rgba(255,255,250,0)');
    g.fillStyle = rg;
    g.beginPath();
    g.arc(px, py, R * 0.22, 0, TAU);
    g.fill();
  }

  // 边缘变暗（临边昏暗）
  const limb = g.createRadialGradient(cx, cy, R * 0.62, cx, cy, R);
  limb.addColorStop(0, 'rgba(0,0,0,0)');
  limb.addColorStop(0.85, 'rgba(10,12,20,0.10)');
  limb.addColorStop(1, 'rgba(6,8,16,0.4)');
  g.fillStyle = limb;
  g.fillRect(0, 0, S, S);
  g.restore();
  return c;
}

// ---------------------------------------------------------------------------
// 画布
// ---------------------------------------------------------------------------

/**
 * 创建星空画布。
 *
 * @param {HTMLCanvasElement} canvas
 * @param {Object} opts
 * @param {Function} opts.getCamera 返回 `{lon, lat, zoom}`（经度、纬度、缩放）
 * @returns {{setVisible:Function, isVisible:Function, update:Function,
 *   redraw:Function, setTime:Function, getMoon:Function, destroy:Function}}
 */
export function createStarfield(canvas, { getCamera } = {}) {
  const ctx = canvas.getContext('2d');
  const stars = buildStarCatalog(5200).map((s) => {
    const b = clamp((6.6 - s.mag) / 6.0, 0, 1);
    const ci = tintIndex(s.tint);
    const rec = {
      ra: s.ra,
      sinD: Math.sin(s.dec * DEG),
      cosD: Math.cos(s.dec * DEG),
      raRad: s.ra * DEG,
      ci,
      bright: b >= 0.4,
      alpha: 0,
      size: 1,
      coreR: 0,
      glowR: 0,
      glowAlpha: 0,
      bucket: 0,
    };
    if (rec.bright) {
      const t = (b - 0.4) / 0.6;
      rec.alpha = 0.78 + 0.22 * t;
      rec.coreR = 1.0 + 1.9 * Math.pow(t, 1.5);
      rec.glowR = t > 0.18 ? 5 + 20 * Math.pow(t, 1.6) : 0;
      rec.glowAlpha = 0.26 + 0.52 * t;
    } else {
      const q = clamp(b / 0.4, 0, 1);
      rec.alpha = 0.22 + 0.72 * q; // 只用于非分档的临边渐隐
      rec.size = 1.1 + 0.7 * q;
      rec.bucket = Math.min(4, Math.floor(q * 5));
    }
    return rec;
  });

  const milky = buildMilkyWay();
  const glowSprites = STAR_COLORS.map(makeStarlightSprite);
  const nebulaSprites = MILKY_COLORS.map((c) => makeNebulaSprite(c, 0.72));
  const dustSprite = makeNebulaSprite([7, 9, 21], 0.72);
  const moonSprite = makeMoonSprite();

  const state = {
    visible: false,
    raf: 0,
    w: 0,
    h: 0,
    dpr: 1,
    disposed: false,
    timeOverride: null,
    lastSig: '',
    forceRedraw: false,
  };
  let bgCanvas = null;
  const bucketPaths = new Array(STAR_COLORS.length * 5).fill(null);
  const brightBuf = new Float32Array(700 * 7);

  function buildBackground() {
    const pw = Math.max(1, Math.round(state.w * state.dpr));
    const ph = Math.max(1, Math.round(state.h * state.dpr));
    const b = document.createElement('canvas');
    b.width = pw;
    b.height = ph;
    const g = b.getContext('2d');
    // 深靛 → 近黑（不是纯黑），中心略亮
    const base = g.createRadialGradient(pw * 0.5, ph * 0.42, 0, pw * 0.5, ph * 0.5,
      Math.hypot(pw, ph) * 0.62);
    base.addColorStop(0, '#121a33');
    base.addColorStop(0.42, '#0b1124');
    base.addColorStop(0.78, '#070b18');
    base.addColorStop(1, '#060812');
    g.fillStyle = base;
    g.fillRect(0, 0, pw, ph);

    // 极淡星云色洗（蓝紫 / 暖橙 / 青），固定种子的柔和光斑
    const rnd = mulberry32(0x0B5E55);
    const washes = [
      [80, 110, 220, 0.055],
      [150, 90, 200, 0.045],
      [215, 140, 95, 0.032],
      [50, 150, 170, 0.035],
    ];
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 7; i++) {
      const w0 = washes[i % washes.length];
      const x = rnd() * pw;
      const y = rnd() * ph;
      const rr = (0.28 + rnd() * 0.34) * Math.max(pw, ph);
      const gr = g.createRadialGradient(x, y, 0, x, y, rr);
      gr.addColorStop(0, `rgba(${w0[0]},${w0[1]},${w0[2]},${w0[3]})`);
      gr.addColorStop(0.55, `rgba(${w0[0]},${w0[1]},${w0[2]},${w0[3] * 0.4})`);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr;
      g.beginPath();
      g.arc(x, y, rr, 0, TAU);
      g.fill();
    }
    g.globalCompositeOperation = 'source-over';
    bgCanvas = b;
  }

  function resize() {
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.w = canvas.clientWidth || window.innerWidth;
    state.h = canvas.clientHeight || window.innerHeight;
    if (state.w <= 0 || state.h <= 0) return;
    canvas.width = Math.max(1, Math.round(state.w * state.dpr));
    canvas.height = Math.max(1, Math.round(state.h * state.dpr));
    buildBackground();
    state.lastSig = '';
    state.forceRedraw = true;
    schedule();
  }

  /** 天球地平坐标 → 屏幕（方位等距：屏幕中心天顶，东在左、西在右、北在上）。 */
  function projectAltAz(altDeg, azDeg, chart) {
    const r = ((90 - altDeg) / 90) * chart.R;
    const az = azDeg * DEG;
    return { x: chart.cx - r * Math.sin(az), y: chart.cy - r * Math.cos(az), r };
  }

  function currentDate() {
    return state.timeOverride || new Date();
  }

  function cameraState() {
    let cam = null;
    try {
      cam = getCamera ? getCamera() : null;
    } catch {
      cam = null;
    }
    const lat = clamp(Number(cam && cam.lat) || 0, -89.5, 89.5);
    const lon = Number(cam && cam.lon) || 0;
    const zoom = Number(cam && cam.zoom) || 1.6;
    return { lat, lon, zoom };
  }

  function drawMilkyWay(chart, sinLat, cosLat, lstDeg) {
    const R = chart.R;
    const degPx = R / 90;
    const cx = chart.cx;
    const cy = chart.cy;

    // 云团：一次准备，加色叠加（152 个大精灵，headless 下约 10-25ms）
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < milky.glows.length; i++) {
      const o = milky.glows[i];
      const h = (lstDeg - o.ra) * DEG;
      const sinH = Math.sin(h);
      const sinAlt = sinLat * o.sinD + cosLat * o.cosD * Math.cos(h);
      if (sinAlt <= -0.03) continue;
      const alt = Math.asin(clamp(sinAlt, -1, 1));
      const az = Math.atan2(
        -o.cosD * sinH,
        o.sinD * cosLat - o.cosD * sinLat * Math.cos(h),
      );
      const r = ((Math.PI / 2 - alt) / (Math.PI / 2)) * R;
      const x = cx - r * Math.sin(az);
      const y = cy - r * Math.cos(az);
      const rr = o.radiusDeg * degPx;
      if (x < -rr || x > state.w + rr || y < -rr || y > state.h + rr) continue;
      const fade = alt < 4 * DEG ? clamp(alt / (4 * DEG), 0, 1) : 1;
      ctx.globalAlpha = clamp(o.alpha * fade, 0, 1);
      ctx.drawImage(nebulaSprites[o.colorIdx], x - rr, y - rr, rr * 2, rr * 2);
    }

    // 尘埃带：压暗
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < milky.dusts.length; i++) {
      const o = milky.dusts[i];
      const h = (lstDeg - o.ra) * DEG;
      const sinH = Math.sin(h);
      const sinAlt = sinLat * o.sinD + cosLat * o.cosD * Math.cos(h);
      if (sinAlt <= 0) continue;
      const alt = Math.asin(clamp(sinAlt, -1, 1));
      const az = Math.atan2(
        -o.cosD * sinH,
        o.sinD * cosLat - o.cosD * sinLat * Math.cos(h),
      );
      const r = ((Math.PI / 2 - alt) / (Math.PI / 2)) * R;
      const x = cx - r * Math.sin(az);
      const y = cy - r * Math.cos(az);
      const rr = o.radiusDeg * degPx;
      if (x < -rr || x > state.w + rr || y < -rr || y > state.h + rr) continue;
      const fade = alt < 4 * DEG ? clamp(alt / (4 * DEG), 0, 1) : 1;
      ctx.globalAlpha = clamp(o.alpha * fade, 0, 1);
      ctx.drawImage(dustSprite, x - rr, y - rr, rr * 2, rr * 2);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawStars(chart, sinLat, cosLat, lstDeg) {
    const R = chart.R;
    const cx = chart.cx;
    const cy = chart.cy;
    const w = state.w;
    const h = state.h;
    const halfPi = Math.PI / 2;
    const paths = bucketPaths;
    for (let i = 0; i < paths.length; i++) paths[i] = null;
    let nBright = 0;

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      const hAngle = lstDeg * DEG - s.raRad;
      const sinH = Math.sin(hAngle);
      const cosH = Math.cos(hAngle);
      const sinAlt = sinLat * s.sinD + cosLat * s.cosD * cosH;
      if (sinAlt <= 0.0008) continue;
      const alt = Math.asin(sinAlt > 1 ? 1 : sinAlt);
      const az = Math.atan2(
        -s.cosD * sinH,
        s.sinD * cosLat - s.cosD * sinLat * cosH,
      );
      const r = ((halfPi - alt) / halfPi) * R;
      const x = cx - r * Math.sin(az);
      const y = cy - r * Math.cos(az);
      if (x < -24 || x > w + 24 || y < -24 || y > h + 24) continue;

      const altDeg = alt * RAD;
      const fade = altDeg < 5 ? altDeg / 5 : 1;
      const col = STAR_COLORS[s.ci];

      if (s.bright) {
        if (nBright >= 700) continue;
        const base = nBright * 7;
        brightBuf[base] = x;
        brightBuf[base + 1] = y;
        brightBuf[base + 2] = s.coreR;
        brightBuf[base + 3] = s.glowR;
        brightBuf[base + 4] = s.alpha * fade;
        brightBuf[base + 5] = s.glowAlpha * fade;
        brightBuf[base + 6] = s.ci;
        nBright++;
      } else if (fade < 1) {
        ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${(s.alpha * fade).toFixed(3)})`;
        ctx.fillRect(x - s.size / 2, y - s.size / 2, s.size, s.size);
      } else {
        const key = s.ci * 5 + s.bucket;
        let p = paths[key];
        if (!p) {
          p = new Path2D();
          paths[key] = p;
        }
        p.rect(x - s.size / 2, y - s.size / 2, s.size, s.size);
      }
    }

    // 暗星：按 色档×亮度档 合批填充
    for (let key = 0; key < paths.length; key++) {
      const p = paths[key];
      if (!p) continue;
      const ci = (key / 5) | 0;
      const ab = key % 5;
      const col = STAR_COLORS[ci];
      ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${FAINT_ALPHAS[ab]})`;
      ctx.fill(p);
    }

    // 亮星：先加色光晕，再画星核
    if (nBright > 0) {
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < nBright; i++) {
        const base = i * 7;
        const glowR = brightBuf[base + 3];
        if (glowR <= 0) continue;
        const ga = brightBuf[base + 5];
        if (ga <= 0.01) continue;
        const ci = brightBuf[base + 6] | 0;
        ctx.globalAlpha = ga;
        ctx.drawImage(glowSprites[ci], brightBuf[base] - glowR,
          brightBuf[base + 1] - glowR, glowR * 2, glowR * 2);
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      for (let i = 0; i < nBright; i++) {
        const base = i * 7;
        const ci = brightBuf[base + 6] | 0;
        const col = STAR_COLORS[ci];
        const alpha = brightBuf[base + 4];
        const cr = brightBuf[base + 2];
        ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(brightBuf[base], brightBuf[base + 1], cr, 0, TAU);
        ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  function drawMoon(chart, date, lat, lon, zoom) {
    const moon = moonPosition(date, lat, lon);
    if (moon.elevation <= -1) return;

    const fade = clamp((moon.elevation + 1) / 4, 0, 1);
    const p = projectAltAz(moon.elevation, moon.azimuth, chart);
    const sizeK = clamp(Math.min(state.w, state.h) / 900, 0.6, 1.4);
    const rPx = clamp(26 * Math.pow(1.6 / Math.max(zoom, 0.5), 0.45) * sizeK, 10, 40);
    const margin = rPx * 6;
    if (p.x < -margin || p.x > state.w + margin
      || p.y < -margin || p.y > state.h + margin) return;

    // 光晕
    const gA = (0.14 + 0.24 * moon.illumination) * fade;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const gr = rPx * 5.2;
    const gg = ctx.createRadialGradient(p.x, p.y, rPx * 0.55, p.x, p.y, gr);
    gg.addColorStop(0, `rgba(225,235,255,${gA.toFixed(3)})`);
    gg.addColorStop(0.35, `rgba(205,220,255,${(gA * 0.42).toFixed(3)})`);
    gg.addColorStop(1, 'rgba(180,200,255,0)');
    ctx.fillStyle = gg;
    ctx.beginPath();
    ctx.arc(p.x, p.y, gr, 0, TAU);
    ctx.fill();
    ctx.restore();

    // 亮面朝向太阳在屏幕上的方向
    const sun = solarPosition(date, lat, lon);
    let theta = 0;
    if (sun) {
      const sp = projectAltAz(sun.elevation, sun.azimuth, chart);
      const dx = sp.x - p.x;
      const dy = sp.y - p.y;
      if (Math.hypot(dx, dy) > 1) theta = Math.atan2(dy, dx);
    } else {
      // 太阳在地平线下也算得出方向；拿不到太阳位置时退化为“亮面朝东/西”
      theta = moon.waxing ? -Math.PI / 2 : Math.PI / 2;
    }

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(theta);

    // 暗面（地照）：极淡的整体圆盘
    ctx.globalAlpha = 0.14 * fade;
    ctx.drawImage(moonSprite, -rPx, -rPx, rPx * 2, rPx * 2);

    if (moon.illumination > 0.004) {
      ctx.save();
      buildLitPath(ctx, rPx, moon.elongation * DEG);
      ctx.clip();
      ctx.globalAlpha = fade;
      ctx.drawImage(moonSprite, -rPx, -rPx, rPx * 2, rPx * 2);
      ctx.restore();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  /** 亮面路径：+x 指向太阳；椭圆终结线半轴 a = R·|cos e|。 */
  function buildLitPath(c, R, e) {
    const a = Math.max(0.001, Math.abs(R * Math.cos(e)));
    c.beginPath();
    if (e < Math.PI / 2) {
      // 蛾眉：椭圆右弧 (0,-R)→(a,0)→(0,R)，再沿圆盘右弧回来
      c.ellipse(0, 0, a, R, 0, -Math.PI / 2, Math.PI / 2, false);
      c.arc(0, 0, R, Math.PI / 2, -Math.PI / 2, true);
    } else {
      // 凸月：椭圆左弧 (0,R)→(-a,0)→(0,-R)，再沿圆盘右弧回来
      c.ellipse(0, 0, a, R, 0, Math.PI / 2, Math.PI * 1.5, false);
      c.arc(0, 0, R, -Math.PI / 2, Math.PI / 2, false);
    }
    c.closePath();
  }

  function draw() {
    state.raf = 0;
    if (state.disposed || !state.visible || !ctx) return;
    const w = state.w;
    const h = state.h;
    if (w <= 0 || h <= 0) return;

    const cam = cameraState();
    const date = currentDate();
    // 相机/时间几乎没变就跳过整帧（move 事件每像素触发，重画不划算）。
    // 必须在动笔（铺底）之前判断，否则空跑一帧会把已画的星擦掉。
    const sig = `${cam.lat.toFixed(3)},${cam.lon.toFixed(3)},${cam.zoom.toFixed(2)},${date.getTime() >> 13}`;
    if (sig === state.lastSig && !state.forceRedraw) return;
    state.lastSig = sig;
    state.forceRedraw = false;

    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (bgCanvas) {
      ctx.drawImage(bgCanvas, 0, 0, w, h);
    } else {
      ctx.fillStyle = '#080b16';
      ctx.fillRect(0, 0, w, h);
    }

    const j = julianDay(date);
    const T = j.t;
    const [dPsi, dEps] = nutation(T);
    const eps = (meanObliquity(T) + dEps) * DEG;
    const gmst = norm360(280.46061837 + 360.98564736629 * (j.jd - 2451545.0)
      + 0.000387933 * T * T - T * T * T / 38710000);
    const gast = gmst + dPsi * Math.cos(eps);
    const lstDeg = norm360(gast + cam.lon);
    const latR = cam.lat * DEG;
    const sinLat = Math.sin(latR);
    const cosLat = Math.cos(latR);
    const chart = {
      cx: w / 2,
      cy: h / 2,
      // 天顶在屏幕中心；地平线半径取半边长，底边能看到约 30° 以上的天空
      R: 0.52 * Math.max(w, h),
    };

    drawMilkyWay(chart, sinLat, cosLat, lstDeg);
    drawStars(chart, sinLat, cosLat, lstDeg);
    drawMoon(chart, date, cam.lat, cam.lon, cam.zoom);
  }

  function schedule() {
    if (state.disposed || state.raf) return;
    state.raf = requestAnimationFrame(draw);
  }

  const onResize = () => resize();
  window.addEventListener('resize', onResize);
  resize();

  // 时间在走：星与月的位置会变，可见时每分钟补一帧（天体移动很慢，不用更密）
  const clockTimer = setInterval(() => {
    if (state.visible) schedule();
  }, 60000);

  return {
    /** 显示 / 隐藏（3D 显示、2D 隐藏）。 */
    setVisible(on) {
      const next = !!on;
      if (state.visible === next) {
        if (next) schedule();
        return;
      }
      state.visible = next;
      canvas.classList.toggle('is-visible', next);
      if (next) {
        state.lastSig = '';
        state.forceRedraw = true;
        schedule();
      }
    },

    isVisible: () => state.visible,

    /** 相机 / 时间 / 主题变化后请求重绘（合帧到下一帧）。 */
    update() {
      if (state.visible) schedule();
    },

    /** 强制重绘（例如主题切换、时间跳变）。 */
    redraw() {
      state.forceRedraw = true;
      schedule();
    },

    /** 覆盖当前时间（传 null 恢复系统时间）。便于测试与演示。 */
    setTime(date) {
      state.timeOverride = date ? new Date(date) : null;
      state.forceRedraw = true;
      schedule();
    },

    /** 当前相机中心处的月球状态（地平坐标 + 相位）。 */
    getMoon() {
      const cam = cameraState();
      return moonPosition(currentDate(), cam.lat, cam.lon);
    },

    destroy() {
      state.disposed = true;
      window.removeEventListener('resize', onResize);
      clearInterval(clockTimer);
      if (state.raf) cancelAnimationFrame(state.raf);
      state.raf = 0;
    },
  };
}
