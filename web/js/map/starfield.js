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
 * 渲染（真 3D 相机透视，WebGL 点云，每帧跟随，无重建跳变）
 * ------------------------------------------------------------
 * - 画布在最底层（#starfield），3D 态（zoom < 10）由 main.js 显示。深空底由
 *   WebGL 全屏渐变着色器绘制；浅色主题换成很淡的冷灰白底、星点减到约一半亮度。
 * - 星表（7000 颗程序化恒星）、银河微粒（约 1.6 万颗）与暗尘带点在载入时一次性
 *   转成赤道 J2000 单位向量并上传 GPU；每帧只更新相机矩阵与 uniform，用
 *   drawArrays(POINTS) 一次画完，不再逐帧构造 Path2D。
 * - 投影绑定 MapLibre 球面相机真实经纬度、俯仰、方位、垂直 FOV，并用
 *   map.project(map.getCenter()) 的像素主点（桌面面板占位时地球中心会偏移），
 *   严格按 3D 球面透视 x = cx + (xr/f)·focal 投影：拖动 / 缩放每帧连续，
 *   无鱼眼拉扯、松手不重建、不跳闪。
 * - 月球每帧用 Meeus 位置做视差/折射后按同一相机基投影，指向太阳的相位由
 *   片元着色器用椭圆终结线计算；地平线以上（数学上在相机背后）不画。
 * - 星点保持锐利硬边小点，亮星只加细十字星芒；银河用真实银道面的细粒与
 *   暗尘带，不用大团模糊光晕。DPR 上限 2。*/

import {
  julianDay,
  nutation,
  meanObliquity,
  sunApparent,
  solarPosition,
  refractionSaemundsson,
} from '../core/astro.js?v=202612170430';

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
    /** 相位角 0~1 的周期位置：0 新月 / 0.25 上弦 / 0.5 满月 / 0.75 下弦 / 1 新月。 */
    phase: waxing ? elongation / 360 : 1 - elongation / 360,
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

/** 星点 alpha 分档（同色同档合批成 Path2D，一次性预渲染用）。 */
const STAR_ALPHAS = [0.25, 0.4, 0.55, 0.72, 0.9];

/** 银河微粒四色（冷蓝 / 蓝白 / 暖白金 / 蓝紫），与星色分开以免把星点染成一色。 */
const MILKY_COLORS = [
  [116, 152, 255],
  [186, 204, 255],
  [255, 228, 190],
  [176, 138, 224],
];

/** 银河带微粒 alpha 分档。 */
const MILKY_ALPHAS = [0.14, 0.26, 0.42, 0.6];

/**
 * 银河暗尘带：沿银道面中轴两侧的细长暗粒（真实银河的尘埃带），
 * 用正片叠底（source-over 深色）压在星点上，刻出暗纹而不是糊成一团。
 */
function buildDustDots() {
  const rnd = mulberry32(0x2D057A11);
  const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.72;
  const dots = [];
  for (let i = 0; i < 4000; i++) {
    const l = rnd() * 360;
    const dl = Math.abs(((l + 180) % 360) - 180);
    const core = Math.exp(-(dl * dl) / (2 * 50 * 50));
    if (rnd() > 0.3 + 0.7 * core) continue;
    // 暗尘贴着银道面，宽度比恒星带略窄
    const b = gauss() * (1.1 + 1.4 * core);
    if (Math.abs(b) > 9) continue;
    dots.push({ l, b, a: 0.35 + 0.55 * rnd() });
  }
  return dots;
}

// ---------------------------------------------------------------------------
// 银河带微粒（预渲染用，不是运行时精灵）
// ---------------------------------------------------------------------------

/**
 * 生成银河带微粒（银道坐标，固定种子）：沿真实银道面 b≈0 的密集细点，
 * 银心方向 l≈0 更密更暖。投影成屏幕坐标后才画成 1px 点，避免大团模糊光斑。
 */
function buildMilkyDots() {
  const rnd = mulberry32(0x51A7F13D);
  const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.72;
  const dots = [];
  const push = (l, b, ci, a) => {
    const [ra, dec] = galacticToEquatorial(l, b);
    dots.push({
      sinRa: Math.sin(ra * DEG), cosRa: Math.cos(ra * DEG),
      sinD: Math.sin(dec * DEG), cosD: Math.cos(dec * DEG),
      ci, a,
    });
  };

  // 主带：沿银道面的弥散微粒
  for (let i = 0; i < 18000; i++) {
    const l = rnd() * 360;
    const dl = Math.abs(((l + 180) % 360) - 180);
    const core = Math.exp(-(dl * dl) / (2 * 48 * 48));
    if (rnd() > 0.32 + 0.68 * core) continue;
    const sigma = 3.2 + 4.6 * Math.exp(-(dl * dl) / (2 * 55 * 55));
    const b = clamp(gauss() * sigma, -24, 24);
    const t = rnd();
    const ci = core > 0.5 ? (t < 0.55 ? 2 : 1)
      : (t < 0.45 ? 0 : (t < 0.75 ? 1 : (t < 0.92 ? 3 : 2)));
    push(l, b, ci, (0.07 + 0.22 * rnd()) * (0.55 + 0.75 * core));
  }

  // 银核方向（l≈0）的暖色密集区
  for (let i = 0; i < 3000; i++) {
    const l = norm360(gauss() * 14);
    const b = clamp(gauss() * 4.5, -16, 16);
    push(l, b, rnd() < 0.65 ? 2 : 1, 0.1 + 0.22 * rnd());
  }
  return dots;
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
// WebGL 天球点云渲染（绑定地图相机：经度 / 纬度 / 俯仰 / 方位 / FOV / 主点）
// ---------------------------------------------------------------------------
//
// 为什么不是 Canvas2D 逐帧投影：
// - 旧版方位等距（鱼眼）投影把天顶放屏幕中心，周围星点被径向拉扯；松手后
//   还要等 140ms 重建贴图，视觉上就是一次跳闪。
// - 即使改成 3D 透视，每帧在 Canvas2D 里重画 2 万多个 Path2D 矩形也到不了
//   60fps（实测 headless 单帧 180ms）。改用 WebGL 点云后，星表、银河微粒、
//   暗尘都放在 GPU 顶点缓冲里，每帧只需更新相机矩阵 + 2~3 次 drawArrays。
// - 投影主点取 MapLibre 的 map.project(map.getCenter())，而不是画布中心：
//   桌面端右侧面板会把地球视觉中心推向左侧（padding），主点不跟着走时拖动
//   地球会出现"深空绕着别处转"的扭曲感。
//
// 投影公式（相机在观测点上空，pitch=0 时垂直俯视地心）：
//   赤道 J2000 单位向量 → 当地 ENU（当地恒星时 + 纬度）→ 相机坐标
//   xr = 屏幕右向分量，yr = 屏幕上向分量，f = 视线前向分量（= -u 俯视）
//   sx = cx + (xr / f) * focalPx
//   sy = cy - (yr / f) * focalPx
//   focalPx = (cssHeight / 2) / tan(verticalFov / 2)
// 与 MapLibre 球面相机同一套中心、FOV 与像素主点，拖动 / 缩放逐帧连续，
// 不重建贴图、无跳变。

/** 默认垂直视场角（度）：与 MapLibre 球面相机缺省值一致。 */
const DEFAULT_FOV_DEG = 36.87;

/** 星点顶点属性：pos(3) + color(3) + meta[size, alpha, kind, cross](4) = 10 floats。 */
const POINT_STRIDE = 10;
const POINT_STRIDE_BYTES = POINT_STRIDE * 4;

const GLSL_BG_VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const GLSL_BG_FRAG = `
precision mediump float;
varying vec2 vUv;
uniform float uAspect;
uniform float uLight;
uniform vec3 uRowX;
uniform vec3 uRowY;
uniform vec3 uRowF;
uniform float uCx;
uniform float uCy;
uniform float uCssW;
uniform float uCssH;
uniform float uFocal;
uniform float uDpr;
uniform vec2 uSunPos;
uniform float uSunRadius;
uniform float uSunOn;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  // 太空永远是深空：浅色主题只影响界面面板，不再把背景刷成灰白"蛋壳"
  vec2 p = vec2((vUv.x - 0.5) * uAspect, (1.0 - vUv.y) - 0.5);
  float denom = 0.78 * sqrt(uAspect * uAspect + 1.0);
  float d = clamp(length(p) / denom, 0.0, 1.0);
  vec3 c0 = vec3(0.022, 0.038, 0.084);
  vec3 c1 = vec3(0.011, 0.021, 0.050);
  vec3 c2 = vec3(0.004, 0.007, 0.018);
  vec3 col = mix(c0, c1, smoothstep(0.0, 0.52, d));
  col = mix(col, c2, smoothstep(0.52, 1.0, d));

  // 极淡的冷蓝星云起伏，避免纯色渐变发闷
  float neb = 0.5 + 0.5 * sin(p.x * 5.3 + 1.3) * sin(p.y * 4.1 - 0.4);
  col += vec3(0.005, 0.009, 0.022) * neb * (1.0 - d * 0.6);

  // 真实银道面（IAU J2000）：北银极与银心方向投影到当前摄像机
  vec2 px = vec2(gl_FragCoord.x / uDpr, uCssH - gl_FragCoord.y / uDpr);
  float xr = (px.x - uCx) / uFocal;
  float yr = -(px.y - uCy) / uFocal;
  vec3 dir = normalize(uRowX * xr + uRowY * yr + uRowF);
  float sinB = dot(dir, vec3(-0.86767, -0.19808, 0.45600));
  float b = asin(clamp(sinB, -1.0, 1.0));
  float c = dot(dir, vec3(-0.05487, -0.87344, -0.48381));
  float core = pow(max(c, 0.0), 4.0);

  // 银河：收窄亮带、压低亮度，冷蓝白为主，银心才带一点暖
  float band = exp(-pow(b / 0.082, 2.0));
  float bandWide = exp(-pow(b / 0.21, 2.0));
  float dustWave = b + 0.020 * sin(dir.x * 19.0 + dir.z * 11.0)
    + 0.012 * sin(dir.y * 37.0);
  float dust = exp(-pow(dustWave / 0.024, 2.0)) * band;
  float dust2 = exp(-pow((dustWave * 1.55 + 0.028) / 0.014, 2.0)) * band;
  float clump = 0.72 + 0.28 * sin(dir.x * 27.0 + dir.y * 19.0 + dir.z * 13.0);
  float glow = (band * (0.070 + 0.135 * core) + bandWide * 0.016) * clump
    * (1.0 - 0.76 * dust - 0.42 * dust2);
  vec3 milky = mix(vec3(0.40, 0.54, 0.96), vec3(1.0, 0.84, 0.66), clamp(core * 1.25, 0.0, 1.0));
  col += milky * max(glow, 0.0);

  // 背景太阳：只在真实太阳方向投影到地球圆盘之外时出现，按视角距离给自然日面与短光晕
  if (uSunOn > 0.5) {
    vec2 scr = vec2(gl_FragCoord.x / uDpr, uCssH - gl_FragCoord.y / uDpr);
    vec2 dv = scr - uSunPos;
    float r = max(uSunRadius, 2.0);
    float dist = length(dv) / r;
    float disc = 1.0 - smoothstep(0.95, 1.015, dist);
    float limb = pow(max(1.0 - min(dist, 1.0), 0.0), 0.42);
    vec3 diskCol = mix(vec3(1.0, 0.82, 0.56), vec3(1.0, 0.985, 0.93), limb);
    float halo = exp(-max(dist - 1.0, 0.0) * 2.4) * 0.16;
    float inner = exp(-max(dist - 1.0, 0.0) * 7.5) * 0.24;
    col += vec3(1.0, 0.80, 0.52) * halo + vec3(1.0, 0.93, 0.78) * inner;
    col = mix(col, diskCol, disc * 0.985);
  }

  col += (hash21(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

const GLSL_POINT_VERT = `
attribute vec3 aPos;
attribute vec3 aColor;
attribute vec4 aMeta;
uniform vec3 uRowX;
uniform vec3 uRowY;
uniform vec3 uRowF;
uniform float uCx;
uniform float uCy;
uniform float uCssW;
uniform float uCssH;
uniform float uFocal;
uniform float uDpr;
varying vec3 vColor;
varying float vAlpha;
varying float vKind;
varying float vCoreRatio;
varying float vCrossRatio;

void main() {
  float f = dot(uRowF, aPos);
  if (f <= 0.0002) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  float xr = dot(uRowX, aPos);
  float yr = dot(uRowY, aPos);
  float sx = uCx + (xr / f) * uFocal;
  float sy = uCy - (yr / f) * uFocal;
  if (sx < -48.0 || sx > uCssW + 48.0 || sy < -48.0 || sy > uCssH + 48.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  gl_Position = vec4((sx / uCssW) * 2.0 - 1.0, 1.0 - (sy / uCssH) * 2.0, 0.0, 1.0);
  float sizeCss = aMeta.x;
  float crossCss = aMeta.w;
  float pointCss = max(sizeCss, crossCss);
  gl_PointSize = pointCss * uDpr;
  vColor = aColor;
  vAlpha = aMeta.y;
  vKind = aMeta.z;
  vCoreRatio = crossCss > 0.01 ? sizeCss / pointCss : 1.0;
  vCrossRatio = crossCss > 0.01 ? 1.0 : 0.0;
}`;

const GLSL_POINT_FRAG = `
precision mediump float;
varying vec3 vColor;
varying float vAlpha;
varying float vKind;
varying float vCoreRatio;
varying float vCrossRatio;
uniform float uLight;

void main() {
  vec2 q = gl_PointCoord - 0.5;
  float r = length(q);
  if (r > 0.5) discard;
  float a = 0.0;

  if (vKind < 0.5) {
    // 暗星：锐利 1px 硬边点，不做光晕
    float aa = 1.0 - smoothstep(0.24, 0.5, r);
    a = aa * vAlpha;
  } else if (vKind < 1.5) {
    // 亮星：硬边核心 + 细十字星芒
    float coreHalf = max(0.06, 0.5 * vCoreRatio);
    float core = 1.0 - smoothstep(coreHalf * 0.55, coreHalf, r);
    a = core * vAlpha;
    if (vCrossRatio > 0.5) {
      float thin = 0.045;
      float hArm = (1.0 - smoothstep(thin, thin * 2.0, abs(q.y)))
        * (1.0 - smoothstep(0.30, 0.5, abs(q.x)));
      float vArm = (1.0 - smoothstep(thin, thin * 2.0, abs(q.x)))
        * (1.0 - smoothstep(0.30, 0.5, abs(q.y)));
      a = max(a, max(hArm, vArm) * vAlpha * 0.45);
    }
  } else if (vKind < 2.5) {
    // 银河微粒：同样是小硬点，叠出细腻颗粒，不存在大团模糊白雾
    float aa = 1.0 - smoothstep(0.22, 0.5, r);
    a = aa * vAlpha;
  } else {
    // 暗尘带：深色微粒，以普通混合压在星点上刻出暗纹（深空常驻，不再随主题禁用）
    float aa = 1.0 - smoothstep(0.24, 0.5, r);
    a = aa * vAlpha;
  }

  if (a <= 0.002) discard;
  gl_FragColor = vec4(vColor, a);
}`;

const GLSL_MOON_VERT = `
attribute vec2 aCorner;
uniform vec2 uCenter;
uniform vec2 uHalf;
varying vec2 vLocal;
void main() {
  vLocal = aCorner;
  gl_Position = vec4(uCenter.x + aCorner.x * uHalf.x, uCenter.y - aCorner.y * uHalf.y, 0.0, 1.0);
}`;

const GLSL_MOON_FRAG = `
precision mediump float;
varying vec2 vLocal;
uniform sampler2D uTex;
uniform float uAngle;
uniform float uElong;
uniform float uOpacity;

void main() {
  if (length(vLocal) > 1.0) discard;
  vec4 tex = texture2D(uTex, vLocal * 0.5 + 0.5);
  if (tex.a < 0.02) discard;
  // 把局部坐标转到「+x 指向太阳」的坐标系，再用椭圆终结线判断亮面
  float ca = cos(uAngle);
  float sa = sin(uAngle);
  vec2 t = vec2(ca * vLocal.x + sa * vLocal.y, -sa * vLocal.x + ca * vLocal.y);
  float term = cos(uElong) * sqrt(max(0.0, 1.0 - t.y * t.y));
  float lit = smoothstep(term - 0.04, term + 0.04, t.x);
  float alpha = tex.a * mix(0.10, 1.0, lit) * uOpacity;
  vec3 col = tex.rgb * mix(0.62, 1.0, lit);
  gl_FragColor = vec4(col, alpha);
}`;

/** 载入期把天球坐标转成单位向量，帧循环只做矩阵乘法。 */
function toVec(raDeg, decDeg) {
  const ra = raDeg * DEG;
  const dec = decDeg * DEG;
  const cd = Math.cos(dec);
  return { x: cd * Math.cos(ra), y: cd * Math.sin(ra), z: Math.sin(dec) };
}

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh);
    console.warn('[starfield] shader 编译失败：', info);
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function linkProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.warn('[starfield] program 链接失败：', gl.getProgramInfoLog(prog));
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

/** 组装 GPU 点云缓冲：加色层（暗星 / 亮星 / 银河微粒）与暗尘层分开。 */
function buildPointCloud() {
  const additive = [];
  const dust = [];

  const push = (arr, v, col, size, alpha, kind, cross = 0) => {
    arr.push(
      v.x, v.y, v.z,
      col[0] / 255, col[1] / 255, col[2] / 255,
      size, alpha, kind, cross,
    );
  };

  // ---- 恒星
  for (const s of buildStarCatalog(5600)) {
    const v = toVec(s.ra, s.dec);
    const b = clamp((6.6 - s.mag) / 6.0, 0, 1);
    const col = STAR_COLORS[tintIndex(s.tint)];
    if (b >= 0.4) {
      const t = (b - 0.4) / 0.6;
      const alpha = 0.78 + 0.22 * t;
      const coreDia = 2.0 + 2.8 * Math.pow(t, 1.5);
      const crossDia = t > 0.45 ? (5.0 + 9.0 * (t - 0.45) / 0.55) : 0;
      push(additive, v, col, coreDia, alpha, 1, crossDia);
    } else {
      const q = clamp(b / 0.4, 0, 1);
      const alpha = 0.22 + 0.72 * q;
      const size = 1.15 + 0.65 * q;
      push(additive, v, col, size, alpha, 0, 0);
    }
  }

  // ---- 银河细粒（沿真实银道面）
  for (const d of buildMilkyDots()) {
    const v = { x: d.cosD * d.cosRa, y: d.cosD * d.sinRa, z: d.sinD };
    const col = MILKY_COLORS[d.ci];
    const rel = clamp(d.a * 4.2, 0, 1);
    const alpha = clamp(d.a * 2.4, 0.06, 0.5);
    const size = 1.2 + 1.5 * rel;
    push(additive, v, col, size, alpha, 2, 0);
  }

  // ---- 暗尘带（沿银道面中轴）
  const dustCol = [5, 7, 14];
  for (const d of buildDustDots()) {
    const [ra, dec] = galacticToEquatorial(d.l, d.b);
    const v = toVec(ra, dec);
    const alpha = clamp(d.a * 0.75, 0.12, 0.62);
    const size = 1.5 + 1.5 * d.a;
    push(dust, v, dustCol, size, alpha, 3, 0);
  }

  return {
    additive: new Float32Array(additive),
    additiveCount: additive.length / POINT_STRIDE,
    dust: new Float32Array(dust),
    dustCount: dust.length / POINT_STRIDE,
  };
}

/** 构造赤道 → 相机坐标的三条行向量（单位向量点乘即可）。 */
function buildBasis(cam, lstDeg, latDeg) {
  const lst = lstDeg * DEG;
  const lat = latDeg * DEG;
  const sl = Math.sin(lst);
  const cl = Math.cos(lst);
  const sf = Math.sin(lat);
  const cf = Math.cos(lat);

  // 赤道 J2000 → 当地 ENU
  const rowE = [-sl, cl, 0];
  const rowN = [-sf * cl, -sf * sl, cf];
  const rowU = [cf * cl, cf * sl, sf];

  const b = cam.bearing * DEG;
  const p = cam.pitch * DEG;
  const r = cam.roll * DEG;
  const cb = Math.cos(b);
  const sb = Math.sin(b);
  const sp = Math.sin(p);
  const cp = Math.cos(p);
  const cr = Math.cos(r);
  const sr = Math.sin(r);

  const rowRE = [0, 0, 0];
  const rowRN = [0, 0, 0];
  const rowF = [0, 0, 0];
  const rowUp = [0, 0, 0];
  const rowX = [0, 0, 0];
  const rowY = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    rowRE[i] = cb * rowE[i] + sb * rowN[i];
    rowRN[i] = -sb * rowE[i] + cb * rowN[i];
    rowF[i] = -sp * rowRN[i] - cp * rowU[i];
    rowUp[i] = cp * rowRN[i] - sp * rowU[i];
    rowX[i] = cr * rowRE[i] + sr * rowUp[i];
    rowY[i] = -sr * rowRE[i] + cr * rowUp[i];
  }
  return {
    rowX: new Float32Array(rowX),
    rowY: new Float32Array(rowY),
    rowF: new Float32Array(rowF),
    cb, sb, sp, cp, cr, sr,
  };
}

/** 把当地 ENU 方向（如月球/太阳）投影到屏幕；f<=0 表示不在视锥内。 */
function projectEnu(e, n, u, basis, cam, focalPx) {
  const rE = basis.cb * e + basis.sb * n;
  const rN = -basis.sb * e + basis.cb * n;
  const f = -rN * basis.sp - u * basis.cp;
  const up = rN * basis.cp - u * basis.sp;
  const xr = rE * basis.cr + up * basis.sr;
  const yr = -rE * basis.sr + up * basis.cr;
  if (!(f > 0.0002)) return null;
  return {
    x: cam.cx + (xr / f) * focalPx,
    y: cam.cy - (yr / f) * focalPx,
    f,
  };
}

/** 赤道 J2000 单位向量 → 屏幕：和星点同一套视线基（地球背面方向为 +f）。 */
function projectEqVec(v, basis, cam, focalPx) {
  const f = basis.rowF[0] * v.x + basis.rowF[1] * v.y + basis.rowF[2] * v.z;
  if (!(f > 0.0002)) return null;
  const xr = basis.rowX[0] * v.x + basis.rowX[1] * v.y + basis.rowX[2] * v.z;
  const yr = basis.rowY[0] * v.x + basis.rowY[1] * v.y + basis.rowY[2] * v.z;
  return {
    x: cam.cx + (xr / f) * focalPx,
    y: cam.cy - (yr / f) * focalPx,
    f,
  };
}

/** 太阳在赤道 J2000 坐标里的单位向量。 */
function sunVectorEq(date) {
  const j = julianDay(date);
  const eps = meanObliquity(j.t) * DEG;
  const sun = sunApparent(j.t);
  const lam = sun[0] * DEG;
  return {
    x: Math.cos(lam),
    y: Math.sin(lam) * Math.cos(eps),
    z: Math.sin(lam) * Math.sin(eps),
  };
}

/**
 * 创建星空画布。
 *
 * @param {HTMLCanvasElement} canvas
 * @param {Object} opts
 * @param {Function} opts.getCamera 返回 `{lon, lat, zoom, fov, pitch, bearing, roll, cx, cy}`
 */
export function createStarfield(canvas, { getCamera } = {}) {
  const glAttrs = {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
    powerPreference: 'default',
  };
  let gl = null;
  try {
    gl = canvas.getContext('webgl2', glAttrs) || canvas.getContext('webgl', glAttrs);
  } catch {
    gl = null;
  }

  const state = {
    visible: false,
    raf: 0,
    w: 0,
    h: 0,
    dpr: 1,
    quality: 'balanced',
    disposed: false,
    timeOverride: null,
    lastSig: '',
    forceRedraw: false,
    frames: 0,
    lastDrawMs: 0,
    projCx: 0,
    projCy: 0,
    focal: 0,
    rectLeft: 0,
    rectTop: 0,
    sun: { visible: false, x: 0, y: 0, radius: 0, distToCenter: 0, occluded: true, f: 0 },
  };

  let cloud = null;
  let addVbo = null;
  let dustVbo = null;
  let addCount = 0;
  let dustCount = 0;
  let quadBuf = null;
  let bgProg = null;
  let pointProg = null;
  let moonProg = null;
  let moonTex = null;
  let bgLoc = null;
  let ptLoc = null;
  let moonLoc = null;

  if (gl) {
    cloud = buildPointCloud();
    addCount = cloud.additiveCount;
    dustCount = cloud.dustCount;
    addVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, addVbo);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.additive, gl.STATIC_DRAW);
    dustVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, dustVbo);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.dust, gl.STATIC_DRAW);

    quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 1, -1, -1, 1, 1, 1,
    ]), gl.STATIC_DRAW);

    bgProg = linkProgram(gl, GLSL_BG_VERT, GLSL_BG_FRAG);
    pointProg = linkProgram(gl, GLSL_POINT_VERT, GLSL_POINT_FRAG);
    moonProg = linkProgram(gl, GLSL_MOON_VERT, GLSL_MOON_FRAG);

    if (bgProg) {
      bgLoc = {
        aPos: gl.getAttribLocation(bgProg, 'aPos'),
        uAspect: gl.getUniformLocation(bgProg, 'uAspect'),
        uLight: gl.getUniformLocation(bgProg, 'uLight'),
        uRowX: gl.getUniformLocation(bgProg, 'uRowX'),
        uRowY: gl.getUniformLocation(bgProg, 'uRowY'),
        uRowF: gl.getUniformLocation(bgProg, 'uRowF'),
        uCx: gl.getUniformLocation(bgProg, 'uCx'),
        uCy: gl.getUniformLocation(bgProg, 'uCy'),
        uCssW: gl.getUniformLocation(bgProg, 'uCssW'),
        uCssH: gl.getUniformLocation(bgProg, 'uCssH'),
        uFocal: gl.getUniformLocation(bgProg, 'uFocal'),
        uDpr: gl.getUniformLocation(bgProg, 'uDpr'),
        uSunPos: gl.getUniformLocation(bgProg, 'uSunPos'),
        uSunRadius: gl.getUniformLocation(bgProg, 'uSunRadius'),
        uSunOn: gl.getUniformLocation(bgProg, 'uSunOn'),
      };
    }
    if (pointProg) {
      ptLoc = {
        aPos: gl.getAttribLocation(pointProg, 'aPos'),
        aColor: gl.getAttribLocation(pointProg, 'aColor'),
        aMeta: gl.getAttribLocation(pointProg, 'aMeta'),
        uRowX: gl.getUniformLocation(pointProg, 'uRowX'),
        uRowY: gl.getUniformLocation(pointProg, 'uRowY'),
        uRowF: gl.getUniformLocation(pointProg, 'uRowF'),
        uCx: gl.getUniformLocation(pointProg, 'uCx'),
        uCy: gl.getUniformLocation(pointProg, 'uCy'),
        uCssW: gl.getUniformLocation(pointProg, 'uCssW'),
        uCssH: gl.getUniformLocation(pointProg, 'uCssH'),
        uFocal: gl.getUniformLocation(pointProg, 'uFocal'),
        uDpr: gl.getUniformLocation(pointProg, 'uDpr'),
        uLight: gl.getUniformLocation(pointProg, 'uLight'),
      };
    }
    if (moonProg) {
      moonLoc = {
        aCorner: gl.getAttribLocation(moonProg, 'aCorner'),
        uCenter: gl.getUniformLocation(moonProg, 'uCenter'),
        uHalf: gl.getUniformLocation(moonProg, 'uHalf'),
        uTex: gl.getUniformLocation(moonProg, 'uTex'),
        uAngle: gl.getUniformLocation(moonProg, 'uAngle'),
        uElong: gl.getUniformLocation(moonProg, 'uElong'),
        uOpacity: gl.getUniformLocation(moonProg, 'uOpacity'),
      };
      moonTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, moonTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, makeMoonSprite());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
  }

  let fallbackCtx = null;

  function paintFallback() {
    if (!fallbackCtx) {
      try { fallbackCtx = canvas.getContext('2d'); } catch { fallbackCtx = null; }
    }
    if (!fallbackCtx) return;
    const g = fallbackCtx;
    const w = canvas.width;
    const h = canvas.height;
    const grad = g.createRadialGradient(w * 0.5, h * 0.42, 0, w * 0.5, h * 0.5, Math.hypot(w, h) * 0.62);
    grad.addColorStop(0, '#0e1428');
    grad.addColorStop(0.42, '#090e1e');
    grad.addColorStop(0.78, '#060a15');
    grad.addColorStop(1, '#05070f');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  }

  function resize() {
    state.dpr = state.quality === 'power' ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
    const rect = canvas.getBoundingClientRect();
    state.rectLeft = rect.left;
    state.rectTop = rect.top;
    state.w = Math.max(1, rect.width || window.innerWidth);
    state.h = Math.max(1, rect.height || window.innerHeight);
    const pw = Math.max(1, Math.round(state.w * state.dpr));
    const ph = Math.max(1, Math.round(state.h * state.dpr));
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    state.lastSig = '';
    state.forceRedraw = true;
    if (!gl) {
      paintFallback();
      return;
    }
    schedule();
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
    let lat = Number(cam && cam.lat);
    let lon = Number(cam && cam.lon);
    let zoom = Number(cam && cam.zoom);
    if (!Number.isFinite(lat)) lat = 0;
    if (!Number.isFinite(lon)) lon = 0;
    if (!Number.isFinite(zoom)) zoom = 1.6;
    lat = clamp(lat, -89.5, 89.5);
    lon = ((lon + 540) % 360) - 180;
    const fov = Number.isFinite(cam?.fov) ? clamp(cam.fov, 10, 100) : DEFAULT_FOV_DEG;
    const pitch = Number.isFinite(cam?.pitch) ? cam.pitch : 0;
    const bearing = Number.isFinite(cam?.bearing) ? cam.bearing : 0;
    const roll = Number.isFinite(cam?.roll) ? cam.roll : 0;
    let cx = Number(cam?.cx);
    let cy = Number(cam?.cy);
    if (!Number.isFinite(cx)) cx = window.innerWidth / 2;
    if (!Number.isFinite(cy)) cy = window.innerHeight / 2;
    // 主点跟随 MapLibre 相机中心：扣除画布在视口里的偏移
    cx = cx - state.rectLeft;
    cy = cy - state.rectTop;
    return { lat, lon, zoom, fov, pitch, bearing, roll, cx, cy };
  }

  /** 当地恒星时（度）= 格林尼治视恒星时 + 经度。 */
  function lstOf(date, lon) {
    const j = julianDay(date);
    const T = j.t;
    const [dPsi, dEps] = nutation(T);
    const eps = (meanObliquity(T) + dEps) * DEG;
    const gmst = norm360(280.46061837 + 360.98564736629 * (j.jd - 2451545.0)
      + 0.000387933 * T * T - T * T * T / 38710000);
    const gast = gmst + dPsi * Math.cos(eps);
    return norm360(gast + lon);
  }

  /** 地平坐标（高度角、方位角，度）→ 当地 ENU 单位向量。 */
  function altAzToEnu(altDeg, azDeg) {
    const alt = altDeg * DEG;
    const az = azDeg * DEG;
    const ca = Math.cos(alt);
    return { e: ca * Math.sin(az), n: ca * Math.cos(az), u: Math.sin(alt) };
  }

  function drawMoonGL(basis, cam, date, light, focalPx) {
    if (!moonProg || !moonLoc || !moonTex) return;
    // 从太空看地球时，背景是地球背面方向的天球；月球必须用同一个赤道 J2000
    // 向量投影，不能再用地面观测者的地平坐标（那套坐标会把“地平线下”的月亮
    // 画到可见半球，“地平线上”的反而被裁掉，位置是反的）。
    const moon = moonPosition(date, 0, 0);
    const mv = toVec(moon.ra, moon.dec);
    const sp = projectEqVec(mv, basis, cam, focalPx);
    if (!sp) return;
    const px = sp.x;
    const py = sp.y;
    const sizeK = clamp(Math.min(state.w, state.h) / 900, 0.6, 1.4);
    const rPx = clamp(22 * Math.pow(1.6 / Math.max(cam.zoom, 0.5), 0.45) * sizeK, 10, 34);
    if (!Number.isFinite(px) || !Number.isFinite(py)) return;
    if (px < -rPx * 2.2 || px > state.w + rPx * 2.2 || py < -rPx * 2.2 || py > state.h + rPx * 2.2) return;

    // 亮面朝向太阳的屏幕方向（同样用赤道 J2000 向量）
    let theta = moon.waxing ? -Math.PI / 2 : Math.PI / 2;
    const sv = sunVectorEq(date);
    const ps = projectEqVec(sv, basis, cam, focalPx);
    if (ps) {
      const dx = ps.x - px;
      const dy = ps.y - py;
      if (Math.hypot(dx, dy) > 1) theta = Math.atan2(dy, dx);
    }

    gl.useProgram(moonProg);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(moonLoc.aCorner);
    gl.vertexAttribPointer(moonLoc.aCorner, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(moonLoc.uCenter, (px / state.w) * 2 - 1, 1 - (py / state.h) * 2);
    gl.uniform2f(moonLoc.uHalf, (rPx / state.w) * 2, (rPx / state.h) * 2);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, moonTex);
    gl.uniform1i(moonLoc.uTex, 0);
    gl.uniform1f(moonLoc.uAngle, theta);
    gl.uniform1f(moonLoc.uElong, Math.min(3.14159, Math.max(0, moon.elongation * DEG)));
    gl.uniform1f(moonLoc.uOpacity, 1.0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function draw() {
    state.raf = 0;
    if (state.disposed || !state.visible) return;
    if (state.w <= 0 || state.h <= 0) return;
    if (!gl) {
      paintFallback();
      return;
    }

    const cam = cameraState();
    const date = currentDate();
    const light = document.documentElement.getAttribute('data-surface') === 'light';
    const sig = `${cam.lat.toFixed(4)},${cam.lon.toFixed(4)},${cam.zoom.toFixed(3)},`
      + `${cam.fov.toFixed(2)},${cam.pitch.toFixed(2)},${cam.bearing.toFixed(2)},`
      + `${cam.cx.toFixed(1)},${cam.cy.toFixed(1)},`
      + `${date.getTime() >> 11},${light ? 1 : 0},${state.quality},${state.w}x${state.h}`;
    if (sig === state.lastSig && !state.forceRedraw) return;
    state.lastSig = sig;
    state.forceRedraw = false;

    const t0 = performance.now();
    const wCss = state.w;
    const hCss = state.h;
    const focalCss = (hCss / 2) / Math.tan((cam.fov * DEG) / 2);
    const lstDeg = lstOf(date, cam.lon);
    const basis = buildBasis(cam, lstDeg, cam.lat);

    state.projCx = cam.cx;
    state.projCy = cam.cy;
    state.focal = focalCss;

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    // ---- 深空底
    if (bgProg && bgLoc) {
      gl.disable(gl.BLEND);
      gl.useProgram(bgProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(bgLoc.aPos);
      gl.vertexAttribPointer(bgLoc.aPos, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1f(bgLoc.uAspect, wCss / hCss);
      gl.uniform1f(bgLoc.uLight, light ? 1 : 0);
      gl.uniform3fv(bgLoc.uRowX, basis.rowX);
      gl.uniform3fv(bgLoc.uRowY, basis.rowY);
      gl.uniform3fv(bgLoc.uRowF, basis.rowF);
      gl.uniform1f(bgLoc.uCx, cam.cx);
      gl.uniform1f(bgLoc.uCy, cam.cy);
      gl.uniform1f(bgLoc.uCssW, wCss);
      gl.uniform1f(bgLoc.uCssH, hCss);
      gl.uniform1f(bgLoc.uFocal, focalCss);
      gl.uniform1f(bgLoc.uDpr, state.dpr);
      // 背景太阳：按真实赤道 J2000 方向投影，太阳落到地球圆盘后方时不画
      // （避免在午夜把太阳画在地球旁边，或用一个固定贴图假太阳误导用户）
      const globeR = 256 * Math.pow(2, cam.zoom) / Math.PI;
      const sv = sunVectorEq(date);
      const sp = projectEqVec(sv, basis, cam, focalCss);
      const sunR = clamp(focalCss * 0.0046, 3.5, 10.5);
      let sunOn = false;
      let sunX = 0;
      let sunY = 0;
      let sunDist = 0;
      let occluded = true;
      if (sp && cam.zoom < 5.35) {
        sunX = sp.x; sunY = sp.y;
        sunDist = Math.hypot(sunX - cam.cx, sunY - cam.cy);
        occluded = sunDist < globeR * 1.01;
        sunOn = !occluded && sunX + sunR * 4 > 0 && sunX - sunR * 4 < wCss
          && sunY + sunR * 4 > 0 && sunY - sunR * 4 < hCss;
      }
      state.sun = { visible: sunOn, x: sunX, y: sunY, radius: sunR, distToCenter: sunDist, occluded, f: sp?.f || 0 };
      gl.uniform2f(bgLoc.uSunPos, sunX, sunY);
      gl.uniform1f(bgLoc.uSunRadius, sunR);
      gl.uniform1f(bgLoc.uSunOn, sunOn ? 1 : 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else {
      gl.clearColor(0.02, 0.03, 0.07, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    // ---- 加色点云：恒星 + 银河微粒
    if (pointProg && ptLoc && addCount > 0) {
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.useProgram(pointProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, addVbo);
      bindPointAttribs(ptLoc);
      gl.uniform3fv(ptLoc.uRowX, basis.rowX);
      gl.uniform3fv(ptLoc.uRowY, basis.rowY);
      gl.uniform3fv(ptLoc.uRowF, basis.rowF);
      gl.uniform1f(ptLoc.uCx, cam.cx);
      gl.uniform1f(ptLoc.uCy, cam.cy);
      gl.uniform1f(ptLoc.uCssW, wCss);
      gl.uniform1f(ptLoc.uCssH, hCss);
      gl.uniform1f(ptLoc.uFocal, focalCss);
      gl.uniform1f(ptLoc.uDpr, state.dpr);
      gl.uniform1f(ptLoc.uLight, light ? 1 : 0);
      gl.drawArrays(gl.POINTS, 0, addCount);

      // ---- 暗尘带：普通混合压暗星点
      if (dustCount > 0) {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindBuffer(gl.ARRAY_BUFFER, dustVbo);
        bindPointAttribs(ptLoc);
        gl.drawArrays(gl.POINTS, 0, dustCount);
      }
    }

    // ---- 月球
    drawMoonGL(basis, cam, date, light, focalCss);

    gl.disable(gl.BLEND);
    state.frames += 1;
    state.lastDrawMs = performance.now() - t0;
  }

  function bindPointAttribs(loc) {
    gl.enableVertexAttribArray(loc.aPos);
    gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, POINT_STRIDE_BYTES, 0);
    gl.enableVertexAttribArray(loc.aColor);
    gl.vertexAttribPointer(loc.aColor, 3, gl.FLOAT, false, POINT_STRIDE_BYTES, 12);
    gl.enableVertexAttribArray(loc.aMeta);
    gl.vertexAttribPointer(loc.aMeta, 4, gl.FLOAT, false, POINT_STRIDE_BYTES, 24);
  }

  function schedule() {
    if (state.disposed || state.raf) return;
    state.raf = requestAnimationFrame(draw);
  }

  const onResize = () => resize();
  window.addEventListener('resize', onResize);
  resize();

  // 星与月的位置随地球自转缓慢变化：可见时每分钟补一帧
  const clockTimer = setInterval(() => {
    if (state.visible) { state.lastSig = ''; schedule(); }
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

    /** 画质档位：省电档把星空像素比压到 1。 */
    setQuality(level) {
      state.quality = level || 'balanced';
      resize();
    },

    /** 强制重绘（主题切换、时间跳变等）。 */
    redraw() {
      state.forceRedraw = true;
      state.lastSig = '';
      schedule();
    },

    /** 覆盖当前时间（传 null 恢复系统时间）。便于测试与演示。 */
    setTime(date) {
      state.timeOverride = date ? new Date(date) : null;
      state.forceRedraw = true;
      state.lastSig = '';
      schedule();
    },

    /** 当前相机中心处的月球状态（地平坐标 + 相位）。 */
    getMoon() {
      const cam = cameraState();
      return moonPosition(currentDate(), cam.lat, cam.lon);
    },

    /** 调试/验收：返回渲染器状态与最近一帧的投影主点。 */
    getDebugInfo() {
      return {
        visible: state.visible,
        webgl: !!gl,
        frames: state.frames,
        lastDrawMs: +state.lastDrawMs.toFixed(2),
        projCx: +state.projCx.toFixed(1),
        projCy: +state.projCy.toFixed(1),
        focalPx: +state.focal.toFixed(1),
        points: addCount + dustCount,
        sun: { ...state.sun, x: +state.sun.x.toFixed(1), y: +state.sun.y.toFixed(1), radius: +state.sun.radius.toFixed(2) },
      };
    },

    destroy() {
      state.disposed = true;
      window.removeEventListener('resize', onResize);
      clearInterval(clockTimer);
      if (state.raf) cancelAnimationFrame(state.raf);
      state.raf = 0;
      if (gl) {
        try {
          if (addVbo) gl.deleteBuffer(addVbo);
          if (dustVbo) gl.deleteBuffer(dustVbo);
          if (quadBuf) gl.deleteBuffer(quadBuf);
          if (moonTex) gl.deleteTexture(moonTex);
          if (bgProg) gl.deleteProgram(bgProg);
          if (pointProg) gl.deleteProgram(pointProg);
          if (moonProg) gl.deleteProgram(moonProg);
        } catch { /* 忽略销毁异常 */ }
      }
    },
  };
}
