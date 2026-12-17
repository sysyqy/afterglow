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
} from '../core/astro.js?v=202612171437';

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
  // 相位周期位置按日月黄经差算：0 新月 / 0.25 上弦 / 0.5 满月 / 0.75 下弦 / 1 新月。
  // 不用含黄纬的三维张角（新月时月球黄纬最大约 5°，会把 phase 抬到 0.986 而非 0）。
  const dLonCycle = ((dLon % 360) + 360) % 360;
  let phaseCycle = dLonCycle / 360;
  if (phaseCycle > 0.9995) phaseCycle = 0;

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
    phase: phaseCycle,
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
const DOME_POW = 1.35;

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
uniform float uCssW;
uniform float uCssH;
uniform float uCx;
uniform float uCy;
uniform float uRInner;
uniform float uROuter;
uniform float uDpr;
uniform vec3 uZenith;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec2 uSunPos;
uniform float uSunRadius;
uniform float uSunOn;
uniform float uMilkyOn;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 scr = vec2(gl_FragCoord.x / uDpr, uCssH - gl_FragCoord.y / uDpr);
  vec2 dpx = vec2(scr.x - uCx, uCy - scr.y);
  float r = length(dpx);
  float maxD = length(vec2(uCssW, uCssH)) * 0.55;
  float d = clamp(r / max(maxD, 1.0), 0.0, 1.0);
  vec3 c0 = vec3(0.020, 0.034, 0.074);
  vec3 c1 = vec3(0.010, 0.018, 0.044);
  vec3 c2 = vec3(0.004, 0.007, 0.016);
  vec3 col = mix(c0, c1, smoothstep(0.0, 0.55, d));
  col = mix(col, c2, smoothstep(0.55, 1.0, d));
  // 极淡冷色星云起伏，避免纯色发闷
  float neb = 0.5 + 0.5 * sin(dpx.x * 0.0041 + 1.3) * sin(dpx.y * 0.0037 - 0.4);
  col += vec3(0.004, 0.007, 0.016) * neb * (1.0 - d * 0.6);

  // 当地天穹等距方位投影：地平线贴地球边缘，天顶在地球外围，r 向外代表高度角 0→90°
  if (r >= uRInner && r <= uROuter && uROuter > uRInner + 1.0) {
    float t = clamp((r - uRInner) / (uROuter - uRInner), 0.0, 1.0);
    float alt = pow(t, 1.0 / ${DOME_POW.toFixed(3)}) * 1.57079632679;
    vec2 rad2 = r > 0.001 ? dpx / r : vec2(0.0);
    vec3 dir = normalize(uZenith * sin(alt) + (uRight * rad2.x + uUp * rad2.y) * cos(alt));

    // IAU J2000 银道坐标系：GC = 银心方向，NGP = 北银极，YG = 银经 90° 方向
    vec3 GC = normalize(vec3(-0.0548755604, -0.8734370902, -0.4838350155));
    vec3 NGP = normalize(vec3(-0.8676661490, -0.1980763734, 0.4559837762));
    vec3 YG = normalize(vec3(0.4941094279, -0.4448296300, 0.7469822445));
    float l = atan(dot(dir, YG), dot(dir, GC));
    float b = asin(clamp(dot(dir, NGP), -1.0, 1.0));
    float coreLon = exp(-l * l / 0.62);
    float disk = exp(-pow(b / 0.085, 2.0));
    float halo = exp(-pow(b / 0.235, 2.0));
    float bulge = exp(-l * l / 0.22 - pow(b / 0.27, 2.0));
    float broad = exp(-l * l / 1.55 - pow(b / 0.19, 2.0));
    // 稳定程序化星云团块（不随帧随机）
    float n1 = 0.5 + 0.5 * sin(l * 11.0 + sin(b * 13.0) * 1.7);
    float n2 = 0.5 + 0.5 * sin(l * 23.0 - b * 17.0 + 1.3);
    float clump = 0.76 + 0.20 * n1 + 0.12 * n2;
    // 大裂隙 / 银河暗尘带：靠近银道面略偏南，向银心增宽，局部被丝状噪声打散
    float riftCenter = -0.012 + 0.022 * sin(l * 3.1 + 0.6) + 0.010 * sin(l * 7.3 - 0.4);
    float riftW = 0.020 + 0.013 * coreLon;
    float rift = exp(-pow((b - riftCenter) / riftW, 2.0));
    rift *= (0.55 + 0.45 * coreLon) * smoothstep(-2.8, -0.4, l) * (1.0 - smoothstep(1.9, 2.9, l));
    float dustFil = 0.62 + 0.38 * sin(l * 17.0 + b * 33.0);
    float lane = clamp(rift * dustFil, 0.0, 1.0);
    float density = disk * (0.070 + 0.112 * coreLon) + halo * 0.017 + broad * 0.095 * coreLon + bulge * 0.080;
    density *= clump * (1.0 - 0.74 * lane);
    vec3 cool = vec3(0.42, 0.55, 0.90);
    vec3 warm = vec3(1.0, 0.83, 0.62);
    vec3 milky = mix(cool, warm, clamp(coreLon * 0.92 + bulge * 0.5, 0.0, 1.0));
    col += milky * uMilkyOn * max(density, 0.0) * 1.15;
  }

  // 背景太阳（uSunOn 已确保：用户开启太阳本体、太阳在地平线上且在当前投影内）
  if (uSunOn > 0.5) {
    vec2 dv = scr - uSunPos;
    float rSun = max(uSunRadius, 2.0);
    float dist = length(dv) / rSun;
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
uniform float uCx;
uniform float uCy;
uniform float uCssW;
uniform float uCssH;
uniform float uRInner;
uniform float uROuter;
uniform float uDpr;
uniform vec3 uZenith;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uStarsOn;
uniform float uMilkyOn;
varying vec3 vColor;
varying float vAlpha;
varying float vKind;
varying float vCoreRatio;
varying float vCrossRatio;

void main() {
  float kind = aMeta.z;
  bool isMilky = kind >= 1.5;
  if ((!isMilky && uStarsOn < 0.5) || (isMilky && uMilkyOn < 0.5)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  float zu = dot(uZenith, aPos);
  if (zu <= 0.0015) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  float alt = asin(clamp(zu, 0.0, 1.0));
  float t = clamp(alt / 1.57079632679, 0.0, 1.0);
  float r = uRInner + (uROuter - uRInner) * pow(t, ${DOME_POW.toFixed(3)});
  float xr = dot(uRight, aPos);
  float yr = dot(uUp, aPos);
  float hlen = max(sqrt(xr * xr + yr * yr), 1e-5);
  float sx = uCx + (xr / hlen) * r;
  float sy = uCy - (yr / hlen) * r;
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
  vKind = kind;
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

void main() {
  vec2 q = gl_PointCoord - 0.5;
  float r = length(q);
  if (r > 0.5) discard;
  float a = 0.0;
  if (vKind < 0.5) {
    float aa = 1.0 - smoothstep(0.24, 0.5, r);
    a = aa * vAlpha;
  } else if (vKind < 1.5) {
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
    float aa = 1.0 - smoothstep(0.22, 0.5, r);
    a = aa * vAlpha;
  } else {
    float aa = 1.0 - smoothstep(0.24, 0.5, r);
    a = aa * vAlpha;
  }
  if (a <= 0.002) discard;
  gl_FragColor = vec4(vColor, a);
}`;

const GLSL_LINE_VERT = `
attribute vec3 aPos;
uniform float uCx;
uniform float uCy;
uniform float uCssW;
uniform float uCssH;
uniform float uRInner;
uniform float uROuter;
uniform vec3 uZenith;
uniform vec3 uRight;
uniform vec3 uUp;
varying float vUp;
void main() {
  float zu = dot(uZenith, aPos);
  vUp = zu;
  float alt = asin(clamp(abs(zu), 0.0, 1.0));
  float t = clamp(alt / 1.57079632679, 0.0, 1.0);
  float r = uRInner + (uROuter - uRInner) * pow(t, ${DOME_POW.toFixed(3)});
  if (zu < 0.0) r = uRInner * 0.99;
  float xr = dot(uRight, aPos);
  float yr = dot(uUp, aPos);
  float hlen = max(sqrt(xr * xr + yr * yr), 1e-5);
  float sx = uCx + (xr / hlen) * r;
  float sy = uCy - (yr / hlen) * r;
  gl_Position = vec4((sx / uCssW) * 2.0 - 1.0, 1.0 - (sy / uCssH) * 2.0, 0.0, 1.0);
}`;

const GLSL_LINE_FRAG = `
precision mediump float;
varying float vUp;
uniform vec3 uColor;
uniform float uAlpha;
void main() {
  if (vUp <= 0.0) discard;
  gl_FragColor = vec4(uColor, uAlpha);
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
  // 局部坐标旋转到「+x 指向太阳」：uAngle 来自屏幕上的月-日切向几何，随相机连续变化
  float ca = cos(uAngle);
  float sa = sin(uAngle);
  vec2 t = vec2(ca * vLocal.x + sa * vLocal.y, -sa * vLocal.x + ca * vLocal.y);
  float term = cos(uElong) * sqrt(max(0.0, 1.0 - t.y * t.y));
  float lit = smoothstep(term - 0.035, term + 0.035, t.x);
  float alpha = tex.a * mix(0.085, 1.0, lit) * uOpacity;
  vec3 col = tex.rgb * mix(0.58, 1.0, lit);
  gl_FragColor = vec4(col, alpha);
}`;

/** 载入期把天球坐标转成单位向量，帧循环只做矩阵乘法。 */
function toVec(raDeg, decDeg) {
  const ra = raDeg * DEG;
  const dec = decDeg * DEG;
  const cd = Math.cos(dec);
  return { x: cd * Math.cos(ra), y: cd * Math.sin(ra), z: Math.sin(dec) };
}

function vecFromArray(a) { return { x: a[0], y: a[1], z: a[2] }; }
function dot3(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
function norm3(v) {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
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
    arr.push(v.x, v.y, v.z, col[0] / 255, col[1] / 255, col[2] / 255, size, alpha, kind, cross);
  };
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
      push(additive, v, col, 1.15 + 0.65 * q, 0.22 + 0.72 * q, 0, 0);
    }
  }
  for (const d of buildMilkyDots()) {
    const v = { x: d.cosD * d.cosRa, y: d.cosD * d.sinRa, z: d.sinD };
    const col = MILKY_COLORS[d.ci];
    const rel = clamp(d.a * 4.2, 0, 1);
    const alpha = clamp(d.a * 2.4, 0.06, 0.5);
    push(additive, v, col, 1.2 + 1.5 * rel, alpha, 2, 0);
  }
  const dustCol = [5, 7, 14];
  for (const d of buildDustDots()) {
    const [ra, dec] = galacticToEquatorial(d.l, d.b);
    const v = toVec(ra, dec);
    push(dust, v, dustCol, 1.5 + 1.5 * d.a, clamp(d.a * 0.75, 0.12, 0.62), 3, 0);
  }
  return {
    additive: new Float32Array(additive),
    additiveCount: additive.length / POINT_STRIDE,
    dust: new Float32Array(dust),
    dustCount: dust.length / POINT_STRIDE,
  };
}

/** 构造本地地平坐标系（赤道 J2000 → 当地 ENU）与屏幕方位基。 */
function buildBasis(cam, lstDeg, latDeg) {
  const lst = lstDeg * DEG;
  const lat = latDeg * DEG;
  const sl = Math.sin(lst);
  const cl = Math.cos(lst);
  const sf = Math.sin(lat);
  const cf = Math.cos(lat);
  // 赤道 J2000 → 当地 ENU 三条行向量
  const rowE = [-sl, cl, 0];
  const rowN = [-sf * cl, -sf * sl, cf];
  const rowU = [cf * cl, cf * sl, sf];
  const b = cam.bearing * DEG;
  const cb = Math.cos(b);
  const sb = Math.sin(b);
  const rowRight = [0, 0, 0];
  const rowUp = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    // 屏幕右/上：bearing=0 时右=东、上=北；与 MapLibre 方位旋转同向
    rowRight[i] = cb * rowE[i] + sb * rowN[i];
    rowUp[i] = -sb * rowE[i] + cb * rowN[i];
  }
  return {
    rowE: new Float32Array(rowE),
    rowN: new Float32Array(rowN),
    rowU: new Float32Array(rowU),
    rowRight: new Float32Array(rowRight),
    rowUp: new Float32Array(rowUp),
    cb, sb,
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

/** 三条天球参考线：单位球上的点列（每 2° 一点，闭合）。 */
function buildReferenceLines() {
  const pts = (fn) => {
    const out = [];
    for (let a = 0; a <= 360; a += 2) {
      const v = fn(a);
      out.push(v.x, v.y, v.z);
    }
    return new Float32Array(out);
  };
  const eps = 23.4392911 * DEG;
  const eq = pts((ra) => toVec(ra, 0));
  // 黄道：黄经 λ → 赤道 J2000（黄纬 0）
  const ecliptic = pts((lamDeg) => {
    const lam = lamDeg * DEG;
    return { x: Math.cos(lam), y: Math.sin(lam) * Math.cos(eps), z: Math.sin(lam) * Math.sin(eps) };
  });
  // 银道面：银经 l → 赤道 J2000（银纬 0）
  const galactic = pts((l) => {
    const [ra, dec] = galacticToEquatorial(l, 0);
    return toVec(ra, dec);
  });
  return { equatorial: eq, ecliptic, galactic };
}

function smooth01(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * 创建星空画布。
 * @param {HTMLCanvasElement} canvas
 * @param {Object} opts
 * @param {Function} opts.getCamera 返回 `{lon, lat, zoom, bearing, cx, cy}`
 */
export function createStarfield(canvas, { getCamera } = {}) {
  const glAttrs = {
    alpha: false, antialias: false, depth: false, stencil: false,
    premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'default',
  };
  let gl = null;
  try {
    gl = canvas.getContext('webgl2', glAttrs) || canvas.getContext('webgl', glAttrs);
  } catch { gl = null; }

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
    dome: { rInner: 0, rOuter: 0 },
    layers: {
      stars: true,
      milkyWay: true,
      celestialEquator: false,
      ecliptic: false,
      galacticPlane: false,
      sunBody: true,
      moonBody: true,
    },
    sun: { visible: false, x: 0, y: 0, radius: 0, elevation: 0, azimuth: 0 },
    moon: {
      visible: false, x: 0, y: 0, radius: 0, elevation: 0, azimuth: 0,
      phase: 0, illumination: 0, elongation: 0, theta: 0, waxing: false, phaseName: '',
    },
    astroCache: null,
  };

  let cloud = null;
  let addVbo = null;
  let dustVbo = null;
  let addCount = 0;
  let dustCount = 0;
  let quadBuf = null;
  let lineBufs = null;
  let bgProg = null;
  let pointProg = null;
  let lineProg = null;
  let moonProg = null;
  let moonTex = null;
  let bgLoc = null;
  let ptLoc = null;
  let lineLoc = null;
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
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const lines = buildReferenceLines();
    lineBufs = {};
    for (const [name, data] of Object.entries(lines)) {
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      lineBufs[name] = { buf, count: data.length / 3 };
    }

    bgProg = linkProgram(gl, GLSL_BG_VERT, GLSL_BG_FRAG);
    pointProg = linkProgram(gl, GLSL_POINT_VERT, GLSL_POINT_FRAG);
    lineProg = linkProgram(gl, GLSL_LINE_VERT, GLSL_LINE_FRAG);
    moonProg = linkProgram(gl, GLSL_MOON_VERT, GLSL_MOON_FRAG);

    if (bgProg) {
      bgLoc = {
        aPos: gl.getAttribLocation(bgProg, 'aPos'),
        uCssW: gl.getUniformLocation(bgProg, 'uCssW'),
        uCssH: gl.getUniformLocation(bgProg, 'uCssH'),
        uCx: gl.getUniformLocation(bgProg, 'uCx'),
        uCy: gl.getUniformLocation(bgProg, 'uCy'),
        uRInner: gl.getUniformLocation(bgProg, 'uRInner'),
        uROuter: gl.getUniformLocation(bgProg, 'uROuter'),
        uDpr: gl.getUniformLocation(bgProg, 'uDpr'),
        uZenith: gl.getUniformLocation(bgProg, 'uZenith'),
        uRight: gl.getUniformLocation(bgProg, 'uRight'),
        uUp: gl.getUniformLocation(bgProg, 'uUp'),
        uSunPos: gl.getUniformLocation(bgProg, 'uSunPos'),
        uSunRadius: gl.getUniformLocation(bgProg, 'uSunRadius'),
        uSunOn: gl.getUniformLocation(bgProg, 'uSunOn'),
        uMilkyOn: gl.getUniformLocation(bgProg, 'uMilkyOn'),
      };
    }
    if (pointProg) {
      ptLoc = {
        aPos: gl.getAttribLocation(pointProg, 'aPos'),
        aColor: gl.getAttribLocation(pointProg, 'aColor'),
        aMeta: gl.getAttribLocation(pointProg, 'aMeta'),
        uCx: gl.getUniformLocation(pointProg, 'uCx'),
        uCy: gl.getUniformLocation(pointProg, 'uCy'),
        uCssW: gl.getUniformLocation(pointProg, 'uCssW'),
        uCssH: gl.getUniformLocation(pointProg, 'uCssH'),
        uRInner: gl.getUniformLocation(pointProg, 'uRInner'),
        uROuter: gl.getUniformLocation(pointProg, 'uROuter'),
        uDpr: gl.getUniformLocation(pointProg, 'uDpr'),
        uZenith: gl.getUniformLocation(pointProg, 'uZenith'),
        uRight: gl.getUniformLocation(pointProg, 'uRight'),
        uUp: gl.getUniformLocation(pointProg, 'uUp'),
        uStarsOn: gl.getUniformLocation(pointProg, 'uStarsOn'),
        uMilkyOn: gl.getUniformLocation(pointProg, 'uMilkyOn'),
      };
    }
    if (lineProg) {
      lineLoc = {
        aPos: gl.getAttribLocation(lineProg, 'aPos'),
        uCx: gl.getUniformLocation(lineProg, 'uCx'),
        uCy: gl.getUniformLocation(lineProg, 'uCy'),
        uCssW: gl.getUniformLocation(lineProg, 'uCssW'),
        uCssH: gl.getUniformLocation(lineProg, 'uCssH'),
        uRInner: gl.getUniformLocation(lineProg, 'uRInner'),
        uROuter: gl.getUniformLocation(lineProg, 'uROuter'),
        uZenith: gl.getUniformLocation(lineProg, 'uZenith'),
        uRight: gl.getUniformLocation(lineProg, 'uRight'),
        uUp: gl.getUniformLocation(lineProg, 'uUp'),
        uColor: gl.getUniformLocation(lineProg, 'uColor'),
        uAlpha: gl.getUniformLocation(lineProg, 'uAlpha'),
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
    const grad = g.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.hypot(w, h) * 0.62);
    grad.addColorStop(0, '#0e1428');
    grad.addColorStop(0.45, '#090e1e');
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
    if (!gl) { paintFallback(); return; }
    schedule();
  }

  function currentDate() {
    return state.timeOverride || new Date();
  }

  function cameraState() {
    let cam = null;
    try { cam = getCamera ? getCamera() : null; } catch { cam = null; }
    let lat = Number(cam && cam.lat);
    let lon = Number(cam && cam.lon);
    let zoom = Number(cam && cam.zoom);
    if (!Number.isFinite(lat)) lat = 0;
    if (!Number.isFinite(lon)) lon = 0;
    if (!Number.isFinite(zoom)) zoom = 1.6;
    lat = clamp(lat, -89.5, 89.5);
    lon = ((lon + 540) % 360) - 180;
    const bearing = Number.isFinite(cam?.bearing) ? cam.bearing : 0;
    const pitch = Number.isFinite(cam?.pitch) ? cam.pitch : 0;
    let cx = Number(cam?.cx);
    let cy = Number(cam?.cy);
    if (!Number.isFinite(cx)) cx = window.innerWidth / 2;
    if (!Number.isFinite(cy)) cy = window.innerHeight / 2;
    cx -= state.rectLeft;
    cy -= state.rectTop;
    return { lat, lon, zoom, bearing, pitch, cx, cy };
  }

  function lstOf(date, lon) {
    const j = julianDay(date);
    const T = j.t;
    const [dPsi, dEps] = nutation(T);
    const eps = (meanObliquity(T) + dEps) * DEG;
    const gmst = norm360(280.46061837 + 360.98564736629 * (j.jd - 2451545.0)
      + 0.000387933 * T * T - T * T * T / 38710000);
    return norm360(gmst + dPsi * Math.cos(eps) + lon);
  }

  /** 天文位置按时间 5 秒 + 地点 0.001° 缓存；旋转/缩放只重投影，不重算级数。 */
  function getAstro(date, cam) {
    const bucket = Math.floor(date.getTime() / 5000);
    const key = `${bucket}|${cam.lat.toFixed(3)}|${cam.lon.toFixed(4)}`;
    if (state.astroCache && state.astroCache.key === key) return state.astroCache;
    const moon = moonPosition(date, cam.lat, cam.lon);
    const sun = solarPosition(date, cam.lat, cam.lon);
    const lstDeg = lstOf(date, cam.lon);
    const sunEq = sunVectorEq(date);
    state.astroCache = { key, moon, sun, lstDeg, sunEq, computedAt: Date.now() };
    return state.astroCache;
  }

  /** 当地天穹投影参数：地平线 rInner 贴地球边缘，天顶 rOuter 落在地球外围。 */
  function domeParams(cam, w, h) {
    const globeR = 256 * Math.pow(2, cam.zoom) / Math.PI;
    const halfDiag = 0.5 * Math.hypot(w, h);
    const rInner = Math.max(8, Math.min(globeR, halfDiag * 0.985));
    // 天穹外环必须留在视口内：地平线贴地球边缘，天顶最多到短边一半减安全边距，
    // 否则正午太阳朝南时投影到屏幕下方之外（实测 1440×900 下 y=986 出屏）。
    const shortSide = Math.min(w, h);
    const roomForDome = shortSide * 0.5 - rInner;
    const rOuter = roomForDome > 28
      ? Math.min(rInner + roomForDome - 18, Math.max(rInner + 46, rInner * 1.11))
      : Math.max(rInner * 1.3, halfDiag * 0.9);
    return { rInner, rOuter, globeR };
  }

  /** 赤道 J2000 单位向量 → 当地天穹屏幕位置；alt<=0（地平线下）返回 null。 */
  function projectEqDome(v, basis, dome, cam) {
    const zu = dot3(v, basis.rowU);
    if (zu <= 0.0006) return { x: 0, y: 0, alt: Math.asin(clamp(zu, -1, 1)) * RAD, visible: false };
    const alt = Math.asin(clamp(zu, 0, 1));
    const t = clamp(alt / (Math.PI / 2), 0, 1);
    const r = dome.rInner + (dome.rOuter - dome.rInner) * Math.pow(t, DOME_POW);
    const xr = dot3(v, basis.rowRight);
    const yr = dot3(v, basis.rowUp);
    const hlen = Math.max(Math.hypot(xr, yr), 1e-6);
    return { x: cam.cx + (xr / hlen) * r, y: cam.cy - (yr / hlen) * r, alt: alt * RAD, visible: true };
  }

  /** 高度角/方位角 → 当地天穹屏幕位置（与 GLSL 完全一致）。 */
  function projectAltAz(altDeg, azDeg, dome, cam) {
    if (!(altDeg > 0.15)) return { x: 0, y: 0, visible: false };
    const alt = clamp(altDeg, 0, 90) * DEG;
    const az = azDeg * DEG;
    const e = Math.cos(alt) * Math.sin(az);
    const n = Math.cos(alt) * Math.cos(az);
    const cb = Math.cos(cam.bearing * DEG);
    const sb = Math.sin(cam.bearing * DEG);
    const xr = cb * e + sb * n;
    const yr = -sb * e + cb * n;
    const t = clamp(alt / (Math.PI / 2), 0, 1);
    const r = dome.rInner + (dome.rOuter - dome.rInner) * Math.pow(t, DOME_POW);
    const hlen = Math.max(Math.hypot(xr, yr), 1e-6);
    return { x: cam.cx + (xr / hlen) * r, y: cam.cy - (yr / hlen) * r, visible: true };
  }

  function drawMoonGL(basis, dome, cam, astro, focalCss) {
    const moon = astro.moon;
    const info = {
      visible: false, x: 0, y: 0, radius: 0, elevation: moon.elevation, azimuth: moon.azimuth,
      phase: moon.phase, illumination: moon.illumination, elongation: moon.elongation,
      theta: 0, waxing: !!moon.waxing, phaseName: moon.phaseName || '', reason: '',
    };
    state.moon = info;
    if (!state.layers.moonBody) { info.reason = 'layer-off'; return; }
    if (!(moon.elevation > 0.15)) { info.reason = 'below-horizon'; return; }
    const pos = projectAltAz(moon.elevation, moon.azimuth, dome, cam);
    if (!pos.visible) { info.reason = 'below-horizon'; return; }
    const sizeK = clamp(Math.min(state.w, state.h) / 900, 0.65, 1.4);
    const rPx = clamp(20 * sizeK * Math.pow(1.6 / Math.max(cam.zoom, 0.6), 0.22), 9, 28);
    info.x = pos.x; info.y = pos.y; info.radius = rPx;
    if (pos.x < -rPx * 2 || pos.x > state.w + rPx * 2 || pos.y < -rPx * 2 || pos.y > state.h + rPx * 2) {
      info.reason = 'offscreen';
      return;
    }
    if (!moonProg || !moonLoc || !moonTex) { info.reason = 'no-gl'; return; }

    // 月面亮边朝向：当地 ENU 中取太阳方向在月球切平面的投影，步进 1.15° 后走同一
    // 天穹等距方位投影；只求屏幕方向，不要求太阳本身在屏幕内或在地平线上。
    // 不依赖 projectEqDome 的可见性判断（夜间太阳在地平线下时旧实现会让 theta 恒为 0）。
    const altR = moon.elevation * DEG;
    const azR = moon.azimuth * DEG;
    const me = Math.cos(altR) * Math.sin(azR);
    const mn = Math.cos(altR) * Math.cos(azR);
    const mu = Math.sin(altR);
    const sAlt = (Number.isFinite(astro.sun?.elevation) ? astro.sun.elevation : 0) * DEG;
    const sAz = (Number.isFinite(astro.sun?.azimuth) ? astro.sun.azimuth : 0) * DEG;
    const se = Math.cos(sAlt) * Math.sin(sAz);
    const sn = Math.cos(sAlt) * Math.cos(sAz);
    const su = Math.sin(sAlt);
    const mdot = me * se + mn * sn + mu * su;
    let tE = se - me * mdot;
    let tN = sn - mn * mdot;
    let tU = su - mu * mdot;
    const tlen = Math.hypot(tE, tN, tU);
    if (tlen > 1e-6) { tE /= tlen; tN /= tlen; tU /= tlen; } else { tE = 0; tN = 0; tU = 0; }
    const eps = 0.02;
    const e2 = me + tE * eps;
    const n2 = mn + tN * eps;
    const u2n = mu + tU * eps;
    const u2len = Math.hypot(e2, n2, u2n) || 1;
    const alt2 = Math.asin(clamp(u2n / u2len, -1, 1)) * RAD;
    const az2 = Math.atan2(e2, n2) * RAD;
    const rawDomeScreen = (altDeg, azDeg) => {
      const alt = clamp(altDeg, 0, 90) * DEG;
      const az = azDeg * DEG;
      const e = Math.cos(alt) * Math.sin(az);
      const n = Math.cos(alt) * Math.cos(az);
      const cb = Math.cos(cam.bearing * DEG);
      const sb = Math.sin(cam.bearing * DEG);
      const xr = cb * e + sb * n;
      const yr = -sb * e + cb * n;
      const t = clamp(alt / (Math.PI / 2), 0, 1);
      const r = dome.rInner + (dome.rOuter - dome.rInner) * Math.pow(t, DOME_POW);
      const hlen = Math.max(Math.hypot(xr, yr), 1e-6);
      return { x: cam.cx + (xr / hlen) * r, y: cam.cy - (yr / hlen) * r };
    };
    const mp1 = rawDomeScreen(moon.elevation, moon.azimuth);
    const mp2 = rawDomeScreen(alt2, az2);
    const mdx = mp2.x - mp1.x;
    const mdy = mp2.y - mp1.y;
    // 屏幕坐标系 y 向下，shader 的 vLocal.y 也是向下；直接传 atan2(dyDown, dx) 与 shader 旋转一致。
    const theta = Math.hypot(mdx, mdy) > 1e-4 ? Math.atan2(mdy, mdx) : 0;
    info.theta = theta;
    // 白天月亮仍可见，但按太阳高度降低不透明度；夜晚保持清晰。
    const dayFade = 1 - 0.42 * smooth01(-2, 14, astro.sun.elevation);
    const opacity = clamp(dayFade, 0.48, 1);

    gl.useProgram(moonProg);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(moonLoc.aCorner);
    gl.vertexAttribPointer(moonLoc.aCorner, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(moonLoc.uCenter, (pos.x / state.w) * 2 - 1, 1 - (pos.y / state.h) * 2);
    gl.uniform2f(moonLoc.uHalf, (rPx / state.w) * 2, (rPx / state.h) * 2);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, moonTex);
    gl.uniform1i(moonLoc.uTex, 0);
    gl.uniform1f(moonLoc.uAngle, theta);
    gl.uniform1f(moonLoc.uElong, clamp(moon.elongation * DEG, 0, Math.PI));
    gl.uniform1f(moonLoc.uOpacity, opacity);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    info.visible = true;
    info.opacity = opacity;
  }

  function drawReferenceLines(basis, dome, cam, wCss, hCss) {
    if (!lineProg || !lineLoc || !lineBufs) return;
    const specs = [
      ['equatorial', state.layers.celestialEquator, [0.42, 0.70, 1.0], 0.58],
      ['ecliptic', state.layers.ecliptic, [1.0, 0.76, 0.40], 0.58],
      ['galactic', state.layers.galacticPlane, [0.82, 0.60, 0.98], 0.56],
    ];
    if (!specs.some(([, on]) => on)) return;
    gl.useProgram(lineProg);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform1f(lineLoc.uCx, cam.cx);
    gl.uniform1f(lineLoc.uCy, cam.cy);
    gl.uniform1f(lineLoc.uCssW, wCss);
    gl.uniform1f(lineLoc.uCssH, hCss);
    gl.uniform1f(lineLoc.uRInner, dome.rInner);
    gl.uniform1f(lineLoc.uROuter, dome.rOuter);
    gl.uniform3fv(lineLoc.uZenith, basis.rowU);
    gl.uniform3fv(lineLoc.uRight, basis.rowRight);
    gl.uniform3fv(lineLoc.uUp, basis.rowUp);
    for (const [name, on, color, alpha] of specs) {
      if (!on || !lineBufs[name]) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, lineBufs[name].buf);
      gl.enableVertexAttribArray(lineLoc.aPos);
      gl.vertexAttribPointer(lineLoc.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.uniform3fv(lineLoc.uColor, color);
      gl.uniform1f(lineLoc.uAlpha, alpha);
      gl.drawArrays(gl.LINE_STRIP, 0, lineBufs[name].count);
    }
  }

  function draw() {
    state.raf = 0;
    if (state.disposed || !state.visible) return;
    if (state.w <= 0 || state.h <= 0) return;
    if (!gl) { paintFallback(); return; }

    const cam = cameraState();
    const date = currentDate();
    const wCss = state.w;
    const hCss = state.h;
    const dome = domeParams(cam, wCss, hCss);
    state.dome = dome;
    const L = state.layers;
    const layerBits = `${L.stars?1:0}${L.milkyWay?1:0}${L.celestialEquator?1:0}${L.ecliptic?1:0}${L.galacticPlane?1:0}${L.sunBody?1:0}${L.moonBody?1:0}`;
    const sig = `${cam.lat.toFixed(4)},${cam.lon.toFixed(4)},${cam.zoom.toFixed(3)},`
      + `${cam.bearing.toFixed(2)},${cam.pitch.toFixed(2)},${cam.cx.toFixed(1)},${cam.cy.toFixed(1)},`
      + `${date.getTime() >> 12},${state.quality},${state.w}x${state.h},${layerBits}`;
    if (sig === state.lastSig && !state.forceRedraw) return;
    state.lastSig = sig;
    state.forceRedraw = false;

    const t0 = performance.now();
    const focalCss = (hCss / 2) / Math.tan((DEFAULT_FOV_DEG * DEG) / 2);
    const astro = getAstro(date, cam);
    const basis = buildBasis(cam, astro.lstDeg, cam.lat);
    state.projCx = cam.cx;
    state.projCy = cam.cy;
    state.focal = focalCss;

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    // 太阳本体（当地 topocentric 高度/方位；仅地平线上且未被用户关闭时画）
    const sunInfo = {
      visible: false, x: 0, y: 0, radius: 0,
      elevation: astro.sun.elevation, azimuth: astro.sun.azimuth, occluded: false, reason: '',
    };
    const sunR = clamp(Math.min(wCss, hCss) * 0.0105, 4.5, 10);
    sunInfo.radius = sunR;
    let sunOn = false;
    if (!L.sunBody) sunInfo.reason = 'layer-off';
    else if (!(astro.sun.elevation > 0.15)) sunInfo.reason = 'below-horizon';
    else if (cam.zoom >= 5.35) sunInfo.reason = 'high-zoom';
    else {
      const p = projectAltAz(astro.sun.elevation, astro.sun.azimuth, dome, cam);
      sunInfo.x = p.x; sunInfo.y = p.y;
      if (p.x + sunR * 4 < 0 || p.x - sunR * 4 > wCss || p.y + sunR * 4 < 0 || p.y - sunR * 4 > hCss) {
        sunInfo.reason = 'offscreen';
      } else {
        sunOn = true; sunInfo.visible = true;
      }
    }
    state.sun = sunInfo;

    if (bgProg && bgLoc) {
      gl.disable(gl.BLEND);
      gl.useProgram(bgProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.enableVertexAttribArray(bgLoc.aPos);
      gl.vertexAttribPointer(bgLoc.aPos, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1f(bgLoc.uCssW, wCss);
      gl.uniform1f(bgLoc.uCssH, hCss);
      gl.uniform1f(bgLoc.uCx, cam.cx);
      gl.uniform1f(bgLoc.uCy, cam.cy);
      gl.uniform1f(bgLoc.uRInner, dome.rInner);
      gl.uniform1f(bgLoc.uROuter, dome.rOuter);
      gl.uniform1f(bgLoc.uDpr, state.dpr);
      gl.uniform3fv(bgLoc.uZenith, basis.rowU);
      gl.uniform3fv(bgLoc.uRight, basis.rowRight);
      gl.uniform3fv(bgLoc.uUp, basis.rowUp);
      gl.uniform2f(bgLoc.uSunPos, sunInfo.x, sunInfo.y);
      gl.uniform1f(bgLoc.uSunRadius, sunR);
      gl.uniform1f(bgLoc.uSunOn, sunOn ? 1 : 0);
      gl.uniform1f(bgLoc.uMilkyOn, L.milkyWay ? 1 : 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else {
      gl.clearColor(0.02, 0.03, 0.07, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    // 三条天文参考线（独立开关；天球赤道 / 黄道 / 银道面）
    drawReferenceLines(basis, dome, cam, wCss, hCss);

    // 恒星 + 银河微粒 + 暗尘带
    if (pointProg && ptLoc && addCount > 0) {
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.useProgram(pointProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, addVbo);
      bindPointAttribs(ptLoc);
      gl.uniform1f(ptLoc.uCx, cam.cx);
      gl.uniform1f(ptLoc.uCy, cam.cy);
      gl.uniform1f(ptLoc.uCssW, wCss);
      gl.uniform1f(ptLoc.uCssH, hCss);
      gl.uniform1f(ptLoc.uRInner, dome.rInner);
      gl.uniform1f(ptLoc.uROuter, dome.rOuter);
      gl.uniform1f(ptLoc.uDpr, state.dpr);
      gl.uniform3fv(ptLoc.uZenith, basis.rowU);
      gl.uniform3fv(ptLoc.uRight, basis.rowRight);
      gl.uniform3fv(ptLoc.uUp, basis.rowUp);
      gl.uniform1f(ptLoc.uStarsOn, L.stars ? 1 : 0);
      gl.uniform1f(ptLoc.uMilkyOn, L.milkyWay ? 1 : 0);
      gl.drawArrays(gl.POINTS, 0, addCount);
      if (dustCount > 0 && L.milkyWay) {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindBuffer(gl.ARRAY_BUFFER, dustVbo);
        bindPointAttribs(ptLoc);
        gl.drawArrays(gl.POINTS, 0, dustCount);
      }
    }

    // 月球本体
    drawMoonGL(basis, dome, cam, astro, focalCss);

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

  // 星与月缓慢移动：可见时每 60 秒补一帧（天文结果仍按 5 秒桶缓存）
  const clockTimer = setInterval(() => {
    if (state.visible) { state.lastSig = ''; schedule(); }
  }, 60000);

  return {
    setVisible(on) {
      const next = !!on;
      if (state.visible === next) { if (next) schedule(); return; }
      state.visible = next;
      canvas.classList.toggle('is-visible', next);
      if (next) {
        state.lastSig = '';
        state.forceRedraw = true;
        schedule();
      }
    },
    isVisible: () => state.visible,

    /** 独立开关：stars / milkyWay / celestialEquator / ecliptic / galacticPlane / sunBody / moonBody。 */
    setLayers(partial = {}) {
      let changed = false;
      for (const key of Object.keys(state.layers)) {
        if (typeof partial[key] === 'boolean' && state.layers[key] !== partial[key]) {
          state.layers[key] = partial[key];
          changed = true;
        }
      }
      if (changed) {
        state.lastSig = '';
        state.forceRedraw = true;
        if (state.visible) schedule();
      }
    },
    getLayers: () => ({ ...state.layers }),

    update() { if (state.visible) schedule(); },

    setQuality(level) {
      state.quality = level || 'balanced';
      resize();
    },

    redraw() {
      state.forceRedraw = true;
      state.lastSig = '';
      schedule();
    },

    setTime(date) {
      state.timeOverride = date ? new Date(date) : null;
      state.forceRedraw = true;
      state.lastSig = '';
      state.astroCache = null;
      schedule();
    },

    /** 当前相机中心处的月球状态（地平坐标 + 相位）。 */
    getMoon() {
      const cam = cameraState();
      return moonPosition(currentDate(), cam.lat, cam.lon);
    },

    getDebugInfo() {
      return {
        visible: state.visible,
        webgl: !!gl,
        frames: state.frames,
        lastDrawMs: +state.lastDrawMs.toFixed(2),
        projCx: +state.projCx.toFixed(1),
        projCy: +state.projCy.toFixed(1),
        focalPx: +state.focal.toFixed(1),
        dome: { rInner: +state.dome.rInner.toFixed(1), rOuter: +state.dome.rOuter.toFixed(1) },
        projection: 'local-sky-dome-topocentric-v5',
        points: addCount + dustCount,
        layers: { ...state.layers },
        sun: { ...state.sun, x: +state.sun.x.toFixed(1), y: +state.sun.y.toFixed(1), radius: +state.sun.radius.toFixed(2) },
        moon: {
          ...state.moon,
          x: +state.moon.x.toFixed(1), y: +state.moon.y.toFixed(1), radius: +state.moon.radius.toFixed(2),
          elevation: +Number(state.moon.elevation || 0).toFixed(2), azimuth: +Number(state.moon.azimuth || 0).toFixed(2),
          phase: +Number(state.moon.phase || 0).toFixed(4), illumination: +Number(state.moon.illumination || 0).toFixed(4),
          theta: +Number(state.moon.theta || 0).toFixed(4),
        },
        astroCacheBucket: state.astroCache?.key || null,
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
          if (lineBufs) for (const b of Object.values(lineBufs)) gl.deleteBuffer(b.buf);
          if (moonTex) gl.deleteTexture(moonTex);
          if (bgProg) gl.deleteProgram(bgProg);
          if (pointProg) gl.deleteProgram(pointProg);
          if (lineProg) gl.deleteProgram(lineProg);
          if (moonProg) gl.deleteProgram(moonProg);
        } catch { /* 忽略销毁异常 */ }
      }
    },
  };
}
