/**
 * 光学：瑞利/气溶胶/臭氧光学厚度、单次散射与 CIE 色度学。
 *
 * 与 Python `src/afterglow/optics/` 数值同源。
 *
 * 算法出处
 * --------
 * - 瑞利光学厚度：中国气象行业标准 QX/T 公式(7)
 * - 气溶胶：Ångström (1929) τ = β·λ^(-α)
 * - 臭氧：Chappuis 带（Brion 1998 / Serdyuchenko 2014）
 * - 色度：CIE 1931，Wyman et al. (2013) 解析拟合
 * - 天空色：单次散射（Haber et al. 2005 的简化版）
 *
 * 零构建依赖：浏览器直接 `<script type="module">` 即可运行。
 */

import { EARTH_RADIUS_KM } from './astro.js?v=202612170215';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

/** 大气顶高度（km）。 */
export const TOP_KM = 100.0;

/** 标准海平面气压（hPa）。 */
export const P0_HPA = 1013.25;

/** 每多布森单位的分子数。 */
export const MOL_PER_DU = 2.687e16;

/** 各成分的标高（km）。 */
const SCALES = { air: 8.5, aerosol: 1.2, ozone: 22.0 };

/** 采样波长（nm），380~780 步长 5。 */
export const WAVELENGTHS = [];
for (let w = 380; w < 781; w += 5) WAVELENGTHS.push(w);

// ---------------------------------------------------------------- 臭氧 Chappuis 带

const CHAPPUIS_NM = [380, 390, 400, 410, 420, 430, 440, 450, 460, 470,
  480, 490, 500, 510, 520, 530, 540, 550, 560, 570,
  575, 580, 590, 600, 603, 610, 620, 630, 640, 650,
  660, 670, 680, 690, 700, 710, 720];
const CHAPPUIS_SIGMA = [0.015, 0.028, 0.048, 0.085, 0.135, 0.200, 0.285, 0.390, 0.525, 0.695,
  0.900, 1.145, 1.420, 1.730, 2.055, 2.380, 2.700, 3.010, 3.330, 4.050,
  4.830, 4.790, 5.020, 5.180, 5.230, 5.050, 4.460, 3.720, 2.930, 2.180,
  1.540, 1.020, 0.640, 0.395, 0.240, 0.150, 0.095].map((v) => v * 1e-21);

function interp(x, xs, ys) {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  for (let i = 0; i < xs.length - 1; i++) {
    if (x >= xs[i] && x <= xs[i + 1]) {
      const f = (x - xs[i]) / (xs[i + 1] - xs[i]);
      return ys[i] + f * (ys[i + 1] - ys[i]);
    }
  }
  return 0;
}

/** 臭氧 Chappuis 带吸收截面（cm²/分子）。 */
export function ozoneCrossSection(wl) {
  if (wl < CHAPPUIS_NM[0] || wl > CHAPPUIS_NM[CHAPPUIS_NM.length - 1]) return 0;
  return interp(wl, CHAPPUIS_NM, CHAPPUIS_SIGMA);
}

/** 瑞利散射光学厚度。 */
export function rayleighOD(wl, p = P0_HPA) {
  return (p / P0_HPA) * 0.0088 * Math.pow(wl / 1000, -4.05);
}

/** 气溶胶光学厚度（Ångström 关系）。 */
export function aerosolOD(wl, aod550, alpha = 1.3) {
  const beta = aod550 * Math.pow(0.55, alpha);
  return beta * Math.pow(wl / 1000, -alpha);
}

/** 臭氧光学厚度。 */
export function ozoneOD(wl, du = 300) {
  return ozoneCrossSection(wl) * du * MOL_PER_DU;
}

/** 相对大气质量（Kasten-Young 1989）。 */
export function airMass(zenithDeg) {
  const z = Math.max(0, Math.min(90, zenithDeg));
  return 1 / (Math.cos(z * DEG) + 0.50572 * Math.pow(96.07995 - z, -1.6364));
}

// ---------------------------------------------------------------- 色度学

function fitLobes(wl, lobes) {
  let out = 0;
  for (const [alpha, beta, gamma, delta] of lobes) {
    const x = wl - beta;
    const scale = x < 0 ? gamma : delta;
    out += alpha * Math.exp(-0.5 * (x * scale) * (x * scale));
  }
  return out;
}

const X_LOBES = [[0.362, 442.0, 0.0624, 0.0374], [1.056, 599.8, 0.0264, 0.0323],
  [-0.065, 501.1, 0.0490, 0.0382]];
const Y_LOBES = [[0.821, 568.8, 0.0213, 0.0247], [0.286, 530.9, 0.0613, 0.0322]];
const Z_LOBES = [[1.217, 437.0, 0.0845, 0.0278], [0.681, 459.0, 0.0385, 0.0725]];

/** CIE 1931 标准观察者配色函数（Wyman 2013 解析拟合）。 */
export function cieXYZ(wl) {
  return [fitLobes(wl, X_LOBES), fitLobes(wl, Y_LOBES), fitLobes(wl, Z_LOBES)];
}

/** 普朗克黑体辐射谱（归一化到 550 nm）。 */
export function planck(wl, T = 5778) {
  const h = 6.62607015e-34;
  const c = 2.99792458e8;
  const k = 1.380649e-23;
  const m = wl * 1e-9;
  const s = (2 * h * c * c) / Math.pow(m, 5) / Math.expm1(h * c / (m * k * T));
  const r = (2 * h * c * c) / Math.pow(550e-9, 5) / Math.expm1(h * c / (550e-9 * k * T));
  return s / r;
}

function trapezoid(xs, ys) {
  let s = 0;
  for (let i = 0; i < xs.length - 1; i++) {
    s += 0.5 * (ys[i] + ys[i + 1]) * (xs[i + 1] - xs[i]);
  }
  return s;
}

const XYZ2RGB = [
  [3.2404542, -1.5371385, -0.4985314],
  [-0.9692660, 1.8760108, 0.0415560],
  [0.0556434, -0.2040259, 1.0572252],
];

/**
 * 光谱 → sRGB。保持色相的归一化（避免通道溢出改变色相）。
 */
export function spectrumToRGB(spectrum, wavelengths = WAVELENGTHS) {
  const xb = [];
  const yb = [];
  const zb = [];
  for (const wl of wavelengths) {
    const [x, y, z] = cieXYZ(wl);
    xb.push(x); yb.push(y); zb.push(z);
  }
  const X = trapezoid(wavelengths, spectrum.map((s, i) => s * xb[i]));
  const Y = trapezoid(wavelengths, spectrum.map((s, i) => s * yb[i]));
  const Z = trapezoid(wavelengths, spectrum.map((s, i) => s * zb[i]));
  const lin = XYZ2RGB.map((row) => row[0] * X + row[1] * Y + row[2] * Z);
  const peak = Math.max(...lin, 1e-12);
  const clipped = lin.map((v) => Math.max(0, Math.min(1, v / peak)));
  const gamma = clipped.map((c) => (c <= 0.0031308 ? 12.92 * c
    : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
  return { r: gamma[0], g: gamma[1], b: gamma[2] };
}

/** sRGB → Hex。 */
export function rgbToHex({ r, g, b }) {
  const h = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255)
    .toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/** 饱和度。 */
export function saturation({ r, g, b }) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  return mx === 0 ? 0 : (mx - mn) / mx;
}

/** 相对亮度（Rec.709）。 */
export function luminance({ r, g, b }) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// ---------------------------------------------------------------- 散射

/** 地球阴影距离（km）。在地影内返回 Infinity。 */
export function earthShadowDistance(heightKm, sunElevDeg) {
  const r = EARTH_RADIUS_KM + heightKm;
  const psi = (90 - sunElevDeg) * DEG;
  const cosP = Math.cos(psi);
  const disc = r * r * cosP * cosP - (r * r - EARTH_RADIUS_KM * EARTH_RADIUS_KM);
  if (disc < 0) return Infinity;
  const s = Math.sqrt(disc);
  const cands = [-r * cosP - s, -r * cosP + s].filter((v) => v > 0);
  return cands.length ? Math.min(...cands) : Infinity;
}

/** 从某高度沿太阳方向到大气顶的路径长度（km）。 */
function pathToTop(heightKm, sunElevDeg) {
  const r = EARTH_RADIUS_KM + heightKm;
  const rTop = EARTH_RADIUS_KM + TOP_KM;
  const sinH = Math.sin(sunElevDeg * DEG);
  const disc = r * r * sinH * sinH + rTop * rTop - r * r;
  if (disc < 0) return Infinity;
  return -r * sinH + Math.sqrt(disc);
}

/** 太阳路径上各成分的累计光学厚度。在地影内返回 null。 */
function sunPathOD(heightKm, sunElevDeg, tauRay, tauAer, tauOz, nSteps = 60) {
  if (earthShadowDistance(heightKm, sunElevDeg) !== Infinity) return null;
  const sTop = pathToTop(heightKm, sunElevDeg);
  if (!Number.isFinite(sTop) || sTop <= 0) return null;
  const sEnd = Math.min(sTop, 4000);
  const r = EARTH_RADIUS_KM + heightKm;
  const sinH = Math.sin(sunElevDeg * DEG);
  let colAir = 0;
  let colAer = 0;
  let colOz = 0;
  let prev = 0.02;
  for (let i = 1; i <= nSteps; i++) {
    const cur = 0.02 * Math.pow(sEnd / 0.02, i / nSteps);
    const mid = 0.5 * (prev + cur);
    const ds = cur - prev;
    const z = Math.max(0, Math.min(TOP_KM,
      Math.sqrt(r * r + mid * mid + 2 * r * mid * sinH) - EARTH_RADIUS_KM));
    colAir += Math.exp(-z / SCALES.air) * ds / SCALES.air;
    colAer += Math.exp(-z / SCALES.aerosol) * ds / SCALES.aerosol;
    colOz += Math.exp(-0.5 * Math.pow((z - SCALES.ozone) / 3, 2)) * ds / SCALES.ozone;
    prev = cur;
  }
  return tauRay.map((tr, i) => tr * colAir + tauAer[i] * colAer + tauOz[i] * colOz);
}

/** 视线上某点的当地太阳高度角。 */
function localSunElevation(heightKm, arcDeg, sunElevDeg, azRelDeg) {
  const h = sunElevDeg * DEG;
  const a = arcDeg * DEG;
  const d = azRelDeg * DEG;
  const s = Math.sin(h) * Math.cos(a) + Math.cos(h) * Math.sin(a) * Math.cos(d);
  return Math.asin(Math.max(-1, Math.min(1, s))) * RAD;
}

/**
 * 单次散射天空辐亮度。
 *
 * @param {{pressureHpa, aod550, angstrom, ozoneDu}} atm
 * @param {{sunElevationDeg, viewZenithDeg, viewAzimuthRelDeg}} geom
 */
export function singleScattering(atm, geom, nSteps = 120, maxPathKm = 900) {
  const wl = WAVELENGTHS;
  const tauRay = wl.map((w) => rayleighOD(w, atm.pressureHpa));
  const tauAer = wl.map((w) => aerosolOD(w, atm.aod550, atm.angstrom));
  const tauOz = wl.map((w) => ozoneOD(w, atm.ozoneDu));

  const sz = (90 - geom.sunElevationDeg) * DEG;
  const vz = geom.viewZenithDeg * DEG;
  const dphi = geom.viewAzimuthRelDeg * DEG;
  const cosTheta = -(Math.cos(sz) * Math.cos(vz)
    + Math.sin(sz) * Math.sin(vz) * Math.cos(dphi));
  const pRay = 0.75 * (1 + cosTheta * cosTheta);
  const g = 0.7;
  const pAer = (1 - g * g) / (4 * Math.PI * Math.pow(1 + g * g - 2 * g * cosTheta, 1.5));

  const eSun = wl.map((w) => planck(w));
  const spectrum = wl.map(() => 0);
  const tauView = wl.map(() => 0);
  const cosVz = Math.cos(vz);
  let litFrom = 0;
  let seenLit = false;

  let prev = 0.05;
  for (let i = 1; i <= nSteps; i++) {
    const cur = 0.05 * Math.pow(maxPathKm / 0.05, i / nSteps);
    const s = 0.5 * (prev + cur);
    const d = cur - prev;
    prev = cur;
    const r = Math.sqrt(EARTH_RADIUS_KM * EARTH_RADIUS_KM + s * s
      + 2 * EARTH_RADIUS_KM * s * cosVz);
    const z = r - EARTH_RADIUS_KM;
    if (z > TOP_KM) break;
    const hLocal = localSunElevation(z, (s / EARTH_RADIUS_KM) * RAD,
      geom.sunElevationDeg, geom.viewAzimuthRelDeg);
    const tauSun = sunPathOD(z, hLocal, tauRay, tauAer, tauOz);
    if (!tauSun) continue;
    if (!seenLit) { litFrom = z; seenLit = true; }
    const rhoAir = Math.exp(-z / SCALES.air);
    const rhoAer = Math.exp(-z / SCALES.aerosol);
    for (let k = 0; k < wl.length; k++) {
      const bRay = tauRay[k] * rhoAir / SCALES.air;
      const bAer = tauAer[k] * rhoAer / SCALES.aerosol;
      tauView[k] += (bRay + bAer) * d;
      spectrum[k] += eSun[k] * Math.exp(-tauSun[k]) * Math.exp(-tauView[k])
        * (bRay * pRay + bAer * pAer) * d;
    }
  }
  return {
    spectrum,
    wavelength: wl,
    litFromHeightKm: litFrom,
    color: spectrumToRGB(spectrum, wl),
  };
}

/** 云底高度处被阳光照亮时的颜色。 */
export function cloudLightColor(atm, cloudHeightKm, sunElevDeg) {
  const wl = WAVELENGTHS;
  const tauRay = wl.map((w) => rayleighOD(w, atm.pressureHpa));
  const tauAer = wl.map((w) => aerosolOD(w, atm.aod550, atm.angstrom));
  const tauOz = wl.map((w) => ozoneOD(w, atm.ozoneDu));
  const tauSun = sunPathOD(cloudHeightKm, sunElevDeg, tauRay, tauAer, tauOz);
  if (!tauSun) return { r: 0, g: 0, b: 0 };
  const spectrum = wl.map((w, i) => planck(w) * Math.exp(-tauSun[i]));
  return spectrumToRGB(spectrum, wl);
}
