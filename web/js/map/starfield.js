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
 * 渲染（为什么预渲染、拖动期做什么、何时重绘）
 * --------------------------------------------
 * - 画布在最底层（#starfield），3D 态（zoom < 10）由 main.js 显示。深空底铺一层
 *   深靛→近黑（不是死黑）的渐变；浅色主题按 data-surface="light" 换成很淡的冷
 *   灰白底、星点减到约一半亮度。
 * - 天球按观测点（相机中心经纬度）的地平坐标做方位等距投影：屏幕中心是天顶，
 *   半径 (90 - 高度角)/90 * R 处是地平线；地平线以下不画星，月球地平线以下不画。
 * - 星点与银河只在离屏贴图上预渲染：5200 颗程序化恒星（1px 硬边点，亮星只加
 *   1px 十字，不用模糊光晕/大团星云精灵）+ 沿真实银道面的约 1.7 万颗 1px 微粒。
 *   方位等距投影依赖当地恒星时和纬度，所以贴图在「相机停稳、时间跨分钟、主题
 *   切换、尺寸变化」时重建（全屏约 2–3ms，只在停下后跑一次），而不是每帧投影
 *   整张星表。
 * - 拖动 / 缩放 / flyTo 期间只做一次整屏 drawImage（背景 + 旧星图）和月球小图；
 *   星图按恒星时差绕天极小幅旋转、按纬度差平移，作为过渡（Δ≤0.25° 内平均误差
 *   <1px）。停手 140ms（等效 moveend）后重建精确贴图；Δ 超过 0.25° 时同样停手
 *   后重建，不在拖动帧里重建。
 * - 月球每帧只算一次 Meeus 位置（约 0.01ms）并画 256px 程序化月面，不碰星表。
 * - update() 只登记 rAF，一帧最多画一次；DPR 上限 2。
 */

import {
  julianDay,
  nutation,
  meanObliquity,
  sunApparent,
  solarPosition,
  refractionSaemundsson,
} from '../core/astro.js?v=202612161724';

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
  for (let i = 0; i < 5200; i++) {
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
  for (let i = 0; i < 24000; i++) {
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
  for (let i = 0; i < 4000; i++) {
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

// ---------------------------------------------------------------------------
// 3D 球面透视星空（绑定地球相机经纬度 / 俯仰 / 方位 / FOV）
// ---------------------------------------------------------------------------

/** 默认垂直视场角（度）：与 MapLibre 球面相机缺省值一致。 */
const DEFAULT_FOV_DEG = 36.87;

/** 深空底色：深靛→近黑（不是死黑）；浅色主题换成很淡的冷灰白。 */
function buildBackground(light, w, h, dpr) {
  const pw = Math.max(1, Math.round(w * dpr));
  const ph = Math.max(1, Math.round(h * dpr));
  const b = document.createElement('canvas');
  b.width = pw;
  b.height = ph;
  const g = b.getContext('2d');
  const base = g.createRadialGradient(pw * 0.5, ph * 0.42, 0, pw * 0.5, ph * 0.5,
    Math.hypot(pw, ph) * 0.62);
  if (light) {
    base.addColorStop(0, '#eef0f6');
    base.addColorStop(0.42, '#e7e9f0');
    base.addColorStop(0.78, '#e0e3eb');
    base.addColorStop(1, '#d8dbe4');
  } else {
    base.addColorStop(0, '#0e1428');
    base.addColorStop(0.42, '#090e1e');
    base.addColorStop(0.78, '#060a15');
    base.addColorStop(1, '#05070f');
  }
  g.fillStyle = base;
  g.fillRect(0, 0, pw, ph);
  return b;
}

/** 载入期把天球坐标转成单位向量，帧循环只做矩阵乘法。 */
function toVec(raDeg, decDeg) {
  const ra = raDeg * DEG;
  const dec = decDeg * DEG;
  const cd = Math.cos(dec);
  return { x: cd * Math.cos(ra), y: cd * Math.sin(ra), z: Math.sin(dec) };
}

/**
 * 创建星空画布。
 *
 * 真 3D 球面透视：相机在观测点上空垂直俯视（forward = -up），
 * 星空方向向量按当地恒星时旋转到 ENU，再用相机 FOV 做透视除法。
 * 拖动 / 缩放每帧延续同一投影，松手不重建、不跳闪，也没有方位等距的鱼眼扭曲。
 *
 * @param {HTMLCanvasElement} canvas
 * @param {Object} opts
 * @param {Function} opts.getCamera 返回 `{lon, lat, zoom, fov, pitch, bearing}`
 */
export function createStarfield(canvas, { getCamera } = {}) {
  const ctx = canvas.getContext('2d');

  // ---- 星表（一次性建好向量）
  const faintBuckets = new Map();
  const brightStars = [];
  for (const s of buildStarCatalog(7000)) {
    const b = clamp((6.6 - s.mag) / 6.0, 0, 1);
    const v = toVec(s.ra, s.dec);
    const ci = tintIndex(s.tint);
    if (b >= 0.4) {
      const t = (b - 0.4) / 0.6;
      brightStars.push({
        ...v, ci,
        alpha: 0.78 + 0.22 * t,
        coreR: 1.0 + 1.4 * Math.pow(t, 1.5),
        crossLen: t > 0.45 ? 2.5 + 4.5 * (t - 0.45) / 0.55 : 0,
      });
    } else {
      const q = clamp(b / 0.4, 0, 1);
      const alpha = 0.22 + 0.72 * q;
      const bucket = Math.min(4, Math.floor(q * 5));
      const key = ci * 5 + bucket;
      let list = faintBuckets.get(key);
      if (!list) { list = []; faintBuckets.set(key, list); }
      list.push(v);
    }
  }
  const faintBucketsArr = [...faintBuckets.entries()].map(([key, list]) => ({ key, list }));

  // ---- 银河微粒（沿真实银道面）
  const milkyDots = buildMilkyDots().map((d) => {
    const ra = Math.atan2(d.sinRa, d.cosRa) * RAD;
    const dec = Math.asin(clamp(d.sinD, -1, 1)) * RAD;
    const v = toVec(ra, dec);
    const bucket = Math.min(3, Math.max(0, Math.floor(d.a * 8)));
    return { ...v, key: d.ci * 4 + bucket };
  });
  const milkyBuckets = new Map();
  for (const m of milkyDots) {
    let l = milkyBuckets.get(m.key);
    if (!l) { l = []; milkyBuckets.set(m.key, l); }
    l.push(m);
  }
  const milkyArr = [...milkyBuckets.entries()].map(([key, list]) => ({ key, list }));

  // ---- 银河暗尘带（银道坐标 → 赤道向量）
  const dustDots = buildDustDots().map((d) => {
    const [ra, dec] = galacticToEquatorial(d.l, d.b);
    const v = toVec(ra, dec);
    return { ...v, a: d.a };
  });

  const moonSprite = makeMoonSprite();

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
  };

  let bgDark = null;
  let bgLight = null;

  function resize() {
    state.dpr = state.quality === 'power' ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    state.w = canvas.clientWidth || window.innerWidth;
    state.h = canvas.clientHeight || window.innerHeight;
    if (state.w <= 0 || state.h <= 0) return;
    canvas.width = Math.max(1, Math.round(state.w * state.dpr));
    canvas.height = Math.max(1, Math.round(state.h * state.dpr));
    bgDark = buildBackground(false, state.w, state.h, state.dpr);
    bgLight = buildBackground(true, state.w, state.h, state.dpr);
    state.lastSig = '';
    state.forceRedraw = true;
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
    return { lat, lon, zoom, fov, pitch, bearing, roll };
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

  /**
   * 画月球（只在相机视锥内可见时画，不强行钳制到屏幕边）。
   */
  function drawMoon(enuCam, cam, date, light) {
    const moon = moonPosition(date, cam.lat, cam.lon);
    const m = altAzToEnu(moon.elevation, moon.azimuth);
    const p0 = enuCam.project(m);
    if (!p0) return;
    const px = p0.x;
    const py = p0.y;
    const sizeK = clamp(Math.min(state.w, state.h) / 900, 0.6, 1.4);
    const rPx = clamp(22 * Math.pow(1.6 / Math.max(cam.zoom, 0.5), 0.45) * sizeK, 10, 36);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(rPx)) return;
    const halo = rPx * 5.2;
    if (px < -halo || px > state.w + halo || py < -halo || py > state.h + halo) return;

    const fade = 1;
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';

    // 光晕
    const gA = (0.12 + 0.22 * moon.illumination) * fade;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const gr = rPx * 4.2;
    const gg = ctx.createRadialGradient(px, py, rPx * 0.55, px, py, gr);
    gg.addColorStop(0, `rgba(225,235,255,${(gA * (light ? 0.55 : 1)).toFixed(3)})`);
    gg.addColorStop(0.4, `rgba(205,220,255,${(gA * (light ? 0.2 : 0.35)).toFixed(3)})`);
    gg.addColorStop(1, 'rgba(180,200,255,0)');
    ctx.fillStyle = gg;
    ctx.beginPath();
    ctx.arc(px, py, gr, 0, TAU);
    ctx.fill();
    ctx.restore();

    // 亮面朝向太阳
    const sun = solarPosition(date, cam.lat, cam.lon);
    let theta = moon.waxing ? -Math.PI / 2 : Math.PI / 2;
    if (sun) {
      const s = altAzToEnu(sun.elevation, sun.azimuth);
      const ps = enuCam.project(s);
      const spx = ps ? ps.x : px + 40;
      const spy = ps ? ps.y : py - 40;
      const dx = spx - px;
      const dy = spy - py;
      if (Math.hypot(dx, dy) > 1) theta = Math.atan2(dy, dx);
    }

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(theta);
    ctx.globalAlpha = (light ? 0.09 : 0.14) * fade;
    ctx.drawImage(moonSprite, -rPx, -rPx, rPx * 2, rPx * 2);
    if (moon.illumination > 0.004) {
      ctx.save();
      buildLitPath(ctx, rPx, moon.elongation * DEG);
      ctx.clip();
      ctx.globalAlpha = fade * (light ? 0.85 : 1);
      ctx.drawImage(moonSprite, -rPx, -rPx, rPx * 2, rPx * 2);
      ctx.restore();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** 亮面路径：+x 指向太阳；椭圆终结线半轴 a = R·|cos e|。 */
  function buildLitPath(c, R, e) {
    const a = Math.max(0.001, Math.abs(R * Math.cos(e)));
    c.beginPath();
    if (e < Math.PI / 2) {
      c.ellipse(0, 0, a, R, 0, -Math.PI / 2, Math.PI / 2, false);
      c.arc(0, 0, R, Math.PI / 2, -Math.PI / 2, true);
    } else {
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
    const light = document.documentElement.getAttribute('data-surface') === 'light';
    const sig = `${cam.lat.toFixed(4)},${cam.lon.toFixed(4)},${cam.zoom.toFixed(3)},`
      + `${cam.fov.toFixed(2)},${cam.pitch.toFixed(2)},${cam.bearing.toFixed(2)},`
      + `${date.getTime() >> 11},${light ? 1 : 0},${state.quality}`;
    if (sig === state.lastSig && !state.forceRedraw) return;
    state.lastSig = sig;
    state.forceRedraw = false;

    if (!bgDark || !bgLight) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(light ? bgLight : bgDark, 0, 0);
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

    const dpr = state.dpr;
    const cx = w / 2;
    const cy = h / 2;
    const halfV = (cam.fov * DEG) / 2;
    const aspect = w / Math.max(1, h);
    const tanHalfV = Math.tan(halfV);
    const tanHalfH = tanHalfV * aspect;
    const hw = w / 2;
    const hh = h / 2;

    const lst = lstOf(date, cam.lon) * DEG;
    const sinLst = Math.sin(lst);
    const cosLst = Math.cos(lst);
    const latR = cam.lat * DEG;
    const sinLat = Math.sin(latR);
    const cosLat = Math.cos(latR);
    const bearingR = cam.bearing * DEG;
    const cosB = Math.cos(bearingR);
    const sinB = Math.sin(bearingR);

    // 本地 ENU → 屏幕坐标（透视投影）。沿相机前向深度 d = -u。
    const pitchR = cam.pitch * DEG;
    const rollR = cam.roll * DEG;
    const sinP = Math.sin(pitchR);
    const cosP = Math.cos(pitchR);
    // 相机基：俯视基准 fwd=(0,0,-1)，向右=(1,0,0)（随 bearing 旋转），上=(0,1,0)。
    // pitch>0 时相机前倾（视线向北落下），与 MapLibre 地图俯仰同向。
    const project = (v, out) => {
      // 本地 ENU 分量
      const e = -sinLst * v.x + cosLst * v.y;
      const n = -sinLat * (cosLst * v.x + sinLst * v.y) + cosLat * v.z;
      const u = cosLat * (cosLst * v.x + sinLst * v.y) + sinLat * v.z;
      // bearing：绕天顶旋转（正北推到屏幕正上方）
      const rE = e * cosB + n * sinB;
      const rN = -e * sinB + n * cosB;
      // pitch：绕东西轴倾斜
      const f = -rN * sinP - u * cosP;      // 视线方向分量
      const up = rN * cosP - u * sinP;      // 屏幕上方向
      if (!(f > 1e-4) || !Number.isFinite(f)) return false;
      if (!Number.isFinite(rE) || !Number.isFinite(up)) return false;
      // roll：绕视线旋转
      let xr = rE * Math.cos(rollR) + up * Math.sin(rollR);
      let yr = -rE * Math.sin(rollR) + up * Math.cos(rollR);
      out.x = cx + ((xr / f) / tanHalfH) * hw;
      out.y = cy - ((yr / f) / tanHalfV) * hh;
      out.depth = f;
      return true;
    };
    const p = { x: 0, y: 0, depth: 0 };
    const snap = (v) => Math.round(v * dpr) / dpr;

    // ---- 银河细点（加色合批，按颜色/亮度分桶）
    const milkyPaths = new Map();
    for (const { key, list } of milkyArr) {
      const path = new Path2D();
      let any = false;
      for (let i = 0; i < list.length; i++) {
        const v = list[i];
        if (!project(v, p)) continue;
        if (p.x < -1 || p.x > w + 1 || p.y < -1 || p.y > h + 1) continue;
        const sx = snap(p.x);
        const sy = snap(p.y);
        path.rect(sx - 0.5, sy - 0.5, 1, 1);
        any = true;
      }
      if (any) milkyPaths.set(key, path);
    }
    ctx.globalCompositeOperation = 'lighter';
    for (const [key, path] of milkyPaths) {
      const ci = (key / 4) | 0;
      const ab = key % 4;
      const col = MILKY_COLORS[ci];
      const alpha = MILKY_ALPHAS[ab] * (light ? 0.4 : 1);
      ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${alpha.toFixed(3)})`;
      ctx.fill(path);
    }

    // ---- 暗星（1px 硬边点，按色/亮度合批）
    ctx.globalCompositeOperation = 'source-over';
    for (const { key, list } of faintBucketsArr) {
      const path = new Path2D();
      let any = false;
      for (let i = 0; i < list.length; i++) {
        const v = list[i];
        if (!project(v, p)) continue;
        if (p.x < -2 || p.x > w + 2 || p.y < -2 || p.y > h + 2) continue;
        const sx = snap(p.x);
        const sy = snap(p.y);
        path.rect(sx - 0.5, sy - 0.5, 1, 1);
        any = true;
      }
      if (!any) continue;
      const ci = (key / 5) | 0;
      const ab = key % 5;
      const col = STAR_COLORS[ci];
      const alpha = STAR_ALPHAS[ab] * (light ? 0.5 : 1);
      ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${alpha.toFixed(3)})`;
      ctx.fill(path);
    }

    // ---- 亮星：硬边核 + 细十字
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < brightStars.length; i++) {
      const s = brightStars[i];
      if (!project(s, p)) continue;
      if (p.x < -8 || p.x > w + 8 || p.y < -8 || p.y > h + 8) continue;
      const col = STAR_COLORS[s.ci];
      const a = s.alpha * (light ? 0.55 : 1);
      ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, s.coreR, 0, TAU);
      ctx.fill();
      if (s.crossLen > 0) {
        const cl = s.crossLen;
        const ca = Math.min(0.42, a * 0.45);
        ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${ca.toFixed(3)})`;
        ctx.fillRect(p.x - cl, p.y - 0.5, cl * 2, 1);
        ctx.fillRect(p.x - 0.5, p.y - cl, 1, cl * 2);
      }
    }
    ctx.globalCompositeOperation = 'source-over';

    // ---- 银河暗尘带：在星点上叠细暗粒，形成克制的暗纹（只在深色主题）
    if (!light && dustDots.length) {
      const dustPath = new Path2D();
      let anyDust = false;
      for (let i = 0; i < dustDots.length; i++) {
        const d = dustDots[i];
        if (!project(d, p)) continue;
        if (p.x < -1 || p.x > w + 1 || p.y < -1 || p.y > h + 1) continue;
        dustPath.rect(snap(p.x) - 0.5, snap(p.y) - 0.5, 1, 1);
        anyDust = true;
      }
      if (anyDust) {
        ctx.fillStyle = 'rgba(5, 7, 14, 0.55)';
        ctx.fill(dustPath);
      }
    }

    drawMoon({
      project: (v) => {
        if (!project(v, p)) return null;
        return { x: p.x, y: p.y };
      },
    }, cam, date, light);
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

    /** 画质档位：省电档把星空贴图 DPR 压到 1。 */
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

    destroy() {
      state.disposed = true;
      window.removeEventListener('resize', onResize);
      clearInterval(clockTimer);
      if (state.raf) cancelAnimationFrame(state.raf);
      state.raf = 0;
    },
  };
}
