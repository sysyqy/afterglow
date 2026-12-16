/**
 * Web Mercator 瓦片只覆盖到 ±85.0511°；MapLibre 球面投影会把最北/最南的瓦片边缘
 * 拉伸铺满整个极冠，形成放射状条纹，而且夜半球 CanvasSource 也无法覆盖极冠。
 * 这里给栅格瓦片加自定义协议：在极区（距极点 10° 内）把底色平滑过渡到极区代表色，
 * 并把夜半球遮罩按太阳高度角预先合成进瓦片；夜半球图层在对应纬度同步让出透明度，
 * 避免球面极冠出现亮青圆盘、暗环或 85° 接缝，同时保证低缩放 mipmap 不混入未压暗原图。
 */

import { nightOverlayColorAtElevation, polarNightKeep } from './night-overlay.js?v=202612170430';

const UPSTREAM = {
  sat: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
  // CARTO @2x 瓦片现在返回 API KEY REQUIRED，换成同源 Esri 暗灰底图，保持全球可用且不混第三方授权。
  dark: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/${z}/${y}/${x}`,
  terrain: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Terrain_Base/MapServer/tile/${z}/${y}/${x}`,
};

export const POLAR_TILE_URLS = {
  satellite: 'agpolar-sat://tile/{z}/{x}/{y}',
  dark: 'agpolar-dark://tile/{z}/{x}/{y}',
  terrain: 'agpolar-terrain://tile/{z}/{x}/{y}',
};

const REGISTERED = Symbol.for('afterglow.polarProtocols');
// 极区代表底色：取 z2 极边瓦片靠极点的行均值（2026-12-17 实测）。
const POLAR_BASE = {
  sat: { north: [19, 83, 100], south: [244, 247, 254] },
  dark: { north: [36, 35, 40], south: [60, 60, 62] },
  terrain: { north: [143, 222, 218], south: [248, 252, 252] },
};

// 与 controller.js 三套底图 raster paint 参数严格一致，用于把夜半球预合成回源像素。
const RASTER_PAINT = {
  sat: { saturation: -0.14, contrast: 0.04, brightMin: 0.02, brightMax: 0.94 },
  dark: { saturation: -0.2, contrast: 0.12, brightMin: 0.0, brightMax: 0.82 },
  terrain: { saturation: 0.08, contrast: 0.06, brightMin: 0.0, brightMax: 1.0 },
};

const FLAT_NONE_LAT = 83.5; // 从此纬度开始向代表色过渡（避开格陵兰等最北陆地 83.6°N）
const FLAT_FULL_LAT = 84.5; // 此纬度以上（含极冠）完全使用代表色
const RAD = Math.PI / 180;

let polarDeclinationDeg = 0;
let polarSubsolarLonDeg = 0;

/** 供控制器在太阳赤纬或直射经度变化时更新极区底色参数并重载极边瓦片。 */
export function setPolarDeclination(deg, subsolarLonDeg = polarSubsolarLonDeg) {
  polarDeclinationDeg = Number.isFinite(deg) ? Math.max(-90, Math.min(90, deg)) : 0;
  polarSubsolarLonDeg = Number.isFinite(subsolarLonDeg) ? subsolarLonDeg : 0;
}

function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
function smoothstep(t) { const c = clamp01(t); return c * c * (3 - 2 * c); }

function forwardPaint(kind, rgb) {
  const p = RASTER_PAINT[kind] || RASTER_PAINT.sat;
  const avg = (rgb[0] + rgb[1] + rgb[2]) / 3;
  const kSat = p.saturation > 0 ? 1 - 1 / (1.001 - p.saturation) : -p.saturation;
  const kCon = p.contrast > 0 ? 1 / (1 - p.contrast) : 1 + p.contrast;
  return rgb.map((v) => {
    let x = v + (avg - v) * kSat;
    x = (x - 0.5) * kCon + 0.5;
    x = x * (p.brightMax - p.brightMin) + p.brightMin;
    return clamp01(x);
  });
}

function inversePaint(kind, rgb) {
  const p = RASTER_PAINT[kind] || RASTER_PAINT.sat;
  const kSat = p.saturation > 0 ? 1 - 1 / (1.001 - p.saturation) : -p.saturation;
  const kCon = p.contrast > 0 ? 1 / (1 - p.contrast) : 1 + p.contrast;
  const lin = rgb.map((v) => {
    const c = clamp01(v);
    let x = (c - p.brightMin) / (p.brightMax - p.brightMin);
    x = (x - 0.5) / kCon + 0.5;
    return x;
  });
  const avg = (lin[0] + lin[1] + lin[2]) / 3;
  return lin.map((v) => clamp01((v - kSat * avg) / (1 - kSat)));
}

/**
 * 极冠理论底色（原始底色 × 夜半球遮罩），供单测与极区底色计算使用。
 * 极点的太阳高度角等于太阳赤纬（北极为 +δ，南极为 -δ）。
 */
export function polarCapColor(kind, isNorth, declinationDeg = polarDeclinationDeg) {
  const base = (POLAR_BASE[kind] || POLAR_BASE.sat)[isNorth ? 'north' : 'south'];
  const elev = isNorth ? declinationDeg : -declinationDeg;
  const [r, g, b, a] = nightOverlayColorAtElevation(elev);
  return [
    Math.round(base[0] * (1 - a) + r * a),
    Math.round(base[1] * (1 - a) + g * a),
    Math.round(base[2] * (1 - a) + b * a),
  ];
}

function rowLatitude(z, y, row, h) {
  const n = 1 << z;
  const mercY = Math.PI * (1 - 2 * (y + (row + 0.5) / h) / n);
  return Math.atan(Math.sinh(mercY)) / RAD;
}

function tileTouchesPolarBand(z, y, h) {
  const top = rowLatitude(z, y, 0, h);
  const bottom = rowLatitude(z, y, h - 1, h);
  return top > 77 || bottom < -77;
}

function bakePolarPixel(kind, orig, latDeg, lonDeg, declinationDeg, subsolarLonDeg) {
  const north = latDeg >= 0;
  const absLat = Math.abs(latDeg);
  const base = (POLAR_BASE[kind] || POLAR_BASE.sat)[north ? 'north' : 'south'];
  const f = smoothstep((absLat - FLAT_NONE_LAT) / (FLAT_FULL_LAT - FLAT_NONE_LAT));
  const raw = [0, 1, 2].map((i) => (orig[i] * (1 - f) + base[i] * f) / 255);
  const day = forwardPaint(kind, raw);

  const latR = latDeg * RAD;
  const lonR = lonDeg * RAD;
  const decR = declinationDeg * RAD;
  const subLonR = subsolarLonDeg * RAD;
  const sinE = Math.sin(latR) * Math.sin(decR)
    + Math.cos(latR) * Math.cos(decR) * Math.cos(lonR - subLonR);
  const elevDeg = Math.asin(Math.max(-1, Math.min(1, sinE))) / RAD;
  const [nr, ng, nb, na] = nightOverlayColorAtElevation(elevDeg);
  // 夜半球图层在极区保留 keep 比例的透明度；其余夜色必须在源像素里预合成，
  // 两层按 (1-a_bake)(1-a_canvas) = 1-na 分配，保证最终合成浓度始终等于 na。
  const keep = polarNightKeep(latDeg);
  const aCanvas = na * keep;
  const aBake = aCanvas >= 0.999 ? 1 : Math.max(0, Math.min(1, na * (1 - keep) / (1 - aCanvas)));
  const target = [
    day[0] * (1 - aBake) + (nr / 255) * aBake,
    day[1] * (1 - aBake) + (ng / 255) * aBake,
    day[2] * (1 - aBake) + (nb / 255) * aBake,
  ];
  const out = inversePaint(kind, target);
  return [Math.round(out[0] * 255), Math.round(out[1] * 255), Math.round(out[2] * 255)];
}

/** 导出供单测验证：极区像素预合成后经 raster paint 应还原为目标夜半球颜色。 */
export function polarTileSourceColor(kind, orig, latDeg, lonDeg, declinationDeg, subsolarLonDeg) {
  return bakePolarPixel(kind, orig, latDeg, lonDeg, declinationDeg, subsolarLonDeg);
}

export async function processPolarTile(kind, z, x, y, signal, declinationDeg = polarDeclinationDeg, subsolarLonDeg = polarSubsolarLonDeg) {
  const url = UPSTREAM[kind](z, x, y);
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`polar tile ${res.status}`);
  const buf = await res.arrayBuffer();
  if (!tileTouchesPolarBand(z, y, 256)) return buf;
  const mime = res.headers.get('content-type') || 'image/jpeg';
  const bmp = await createImageBitmap(new Blob([buf], { type: mime }));
  const w = bmp.width;
  const h = bmp.height;
  const cv = new OffscreenCanvas(w, h);
  const g = cv.getContext('2d');
  g.drawImage(bmp, 0, 0);
  const img = g.getImageData(0, 0, w, h);
  const data = img.data;
  const n = 1 << z;
  let touched = false;
  for (let row = 0; row < h; row++) {
    const lat = rowLatitude(z, y, row, h);
    if (Math.abs(lat) <= 77) continue;
    const lonBase = ((x / n) * 360) - 180;
    const lonStep = (360 / n) / w;
    for (let col = 0; col < w; col++) {
      const lon = lonBase + (col + 0.5) * lonStep;
      const i = (row * w + col) * 4;
      const out = bakePolarPixel(kind, [data[i], data[i + 1], data[i + 2]], lat, lon, declinationDeg, subsolarLonDeg);
      data[i] = out[0];
      data[i + 1] = out[1];
      data[i + 2] = out[2];
      touched = true;
    }
  }
  if (!touched) return buf;
  g.putImageData(img, 0, 0);
  const blob = await cv.convertToBlob({ type: 'image/png' });
  return await blob.arrayBuffer();
}

export function registerPolarTileProtocols(maplibregl) {
  if (typeof maplibregl?.addProtocol !== 'function') return;
  if (globalThis[REGISTERED]) return;
  globalThis[REGISTERED] = true;
  for (const kind of Object.keys(UPSTREAM)) {
    const scheme = `agpolar-${kind}`;
    maplibregl.addProtocol(scheme, async (params, abortController) => {
      const m = new RegExp(`^${scheme}://tile/(\\d+)/(\\d+)/(\\d+)(?:\\?(.*))?$`).exec(params.url);
      if (!m) throw new Error('bad polar tile url: ' + params.url);
      const z = Number(m[1]);
      const a = Number(m[2]);
      const b = Number(m[3]);
      const q = new URLSearchParams(m[4] || '');
      const d = Number(q.get('d'));
      const l = Number(q.get('l'));
      const dec = Number.isFinite(d) ? d * 0.5 : polarDeclinationDeg;
      const lon = Number.isFinite(l) ? ((l * 10 + 5 + 540) % 360) - 180 : polarSubsolarLonDeg;
      const data = await processPolarTile(kind, z, a, b, abortController?.signal, dec, lon);
      return { data };
    });
  }
}
