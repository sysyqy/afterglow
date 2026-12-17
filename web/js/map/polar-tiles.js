/**
 * Afterglow V5 极区瓦片协议。
 *
 * 架构约束（见 TILE_CACHE_ARCHITECTURE_V5.md）：
 * 1. 全球底图直接使用稳定的上游 URL（BASE_TILE_URLS），不带太阳赤纬/经度参数；
 *    太阳跨 bucket 变化时，普通全球瓦片请求数必须为 0。
 * 2. 极区（|lat| > 77°）预合成拆成独立 overlay source（bounds 限制在南/北纬 77° 以上），
 *    URL 带 ?d=&l=，只在太阳赤纬或直射经度跨 bucket 时更新极区 overlay source。
 * 3. overlay 返回 RGBA PNG：极区像素质地与全局极边瓦片完全一致（逆 paint 后由 overlay
 *    图层同样的 raster paint 还原），非极区行 alpha=0 透明，不覆盖底图。
 */

import { nightOverlayColorAtElevation, polarNightKeep } from './night-overlay.js?v=202612171437';

const UPSTREAM = {
  sat: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
  // CARTO @2x 已返回 API KEY REQUIRED，使用同源 Esri 暗灰底图，保持全球可用且授权一致。
  dark: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/${z}/${y}/${x}`,
  terrain: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Terrain_Base/MapServer/tile/${z}/${y}/${x}`,
};

/** 稳定全球底图 URL（直接给 MapLibre raster source，无动态参数，长期命中 HTTP / 瓦片缓存）。 */
export const BASE_TILE_URLS = {
  satellite: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  dark: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
  terrain: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Terrain_Base/MapServer/tile/{z}/{y}/{x}',
};

/** 极区预合成 overlay URL 模板；运行时只在末尾追加 ?d=<0.5° bucket>&l=<10° bucket>。 */
export const POLAR_OVERLAY_URLS = {
  satellite: 'agpolar-sat://overlay/{z}/{x}/{y}',
  dark: 'agpolar-dark://overlay/{z}/{x}/{y}',
  terrain: 'agpolar-terrain://overlay/{z}/{x}/{y}',
};

/** 兼容旧导入名：测试或迁移代码仍可读，但控制器不再把它用于全球底图。 */
export const POLAR_TILE_URLS = {
  satellite: 'agpolar-sat://tile/{z}/{x}/{y}',
  dark: 'agpolar-dark://tile/{z}/{x}/{y}',
  terrain: 'agpolar-terrain://tile/{z}/{x}/{y}',
};

const REGISTERED = Symbol.for('afterglow.polarProtocols');
const POLAR_KIND = { sat: 'sat', satellite: 'sat', dark: 'dark', terrain: 'terrain' };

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

const FLAT_NONE_LAT = 83.5;
const FLAT_FULL_LAT = 84.5;
const POLAR_BAND_LAT = 77;
const RAD = Math.PI / 180;

let polarDeclinationDeg = 0;
let polarSubsolarLonDeg = 0;
let transparentPngPromise = null;

/** 供控制器在太阳赤纬或直射经度变化时更新极区底色参数；只影响极区 overlay 协议参数。 */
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

export function polarCapColor(kind, isNorth, declinationDeg = polarDeclinationDeg) {
  const k = POLAR_KIND[kind] || 'sat';
  const base = (POLAR_BASE[k] || POLAR_BASE.sat)[isNorth ? 'north' : 'south'];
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

export function tileTouchesPolarBand(z, y, h = 256) {
  const top = rowLatitude(z, y, 0, h);
  const bottom = rowLatitude(z, y, h - 1, h);
  return top > POLAR_BAND_LAT || bottom < -POLAR_BAND_LAT;
}

function bakePolarPixel(kind, orig, latDeg, lonDeg, declinationDeg, subsolarLonDeg) {
  const k = POLAR_KIND[kind] || 'sat';
  const north = latDeg >= 0;
  const absLat = Math.abs(latDeg);
  const base = (POLAR_BASE[k] || POLAR_BASE.sat)[north ? 'north' : 'south'];
  const f = smoothstep((absLat - FLAT_NONE_LAT) / (FLAT_FULL_LAT - FLAT_NONE_LAT));
  const raw = [0, 1, 2].map((i) => (orig[i] * (1 - f) + base[i] * f) / 255);
  const day = forwardPaint(k, raw);

  const latR = latDeg * RAD;
  const lonR = lonDeg * RAD;
  const decR = declinationDeg * RAD;
  const subLonR = subsolarLonDeg * RAD;
  const sinE = Math.sin(latR) * Math.sin(decR)
    + Math.cos(latR) * Math.cos(decR) * Math.cos(lonR - subLonR);
  const elevDeg = Math.asin(Math.max(-1, Math.min(1, sinE))) / RAD;
  const [nr, ng, nb, na] = nightOverlayColorAtElevation(elevDeg);
  const keep = polarNightKeep(latDeg);
  const aCanvas = na * keep;
  const aBake = aCanvas >= 0.999 ? 1 : Math.max(0, Math.min(1, na * (1 - keep) / (1 - aCanvas)));
  const target = [
    day[0] * (1 - aBake) + (nr / 255) * aBake,
    day[1] * (1 - aBake) + (ng / 255) * aBake,
    day[2] * (1 - aBake) + (nb / 255) * aBake,
  ];
  const out = inversePaint(k, target);
  return [Math.round(out[0] * 255), Math.round(out[1] * 255), Math.round(out[2] * 255)];
}

/** 导出供单测验证：极区像素预合成后经 raster paint 应还原为目标夜半球颜色。 */
export function polarTileSourceColor(kind, orig, latDeg, lonDeg, declinationDeg, subsolarLonDeg) {
  return bakePolarPixel(kind, orig, latDeg, lonDeg, declinationDeg, subsolarLonDeg);
}

async function transparentPng() {
  if (!transparentPngPromise) {
    transparentPngPromise = (async () => {
      if (typeof OffscreenCanvas !== 'undefined') {
        const cv = new OffscreenCanvas(1, 1);
        const g = cv.getContext('2d');
        g.clearRect(0, 0, 1, 1);
        const blob = await cv.convertToBlob({ type: 'image/png' });
        return await blob.arrayBuffer();
      }
      // 极端环境兜底：1x1 全透明 PNG
      const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
    })();
  }
  return transparentPngPromise;
}

/** 旧协议：整块返回上游（或预合成）JPEG/PNG；保留以兼容旧测试和离线工具。 */
export async function processPolarTile(kind, z, x, y, signal, declinationDeg = polarDeclinationDeg, subsolarLonDeg = polarSubsolarLonDeg) {
  const k = POLAR_KIND[kind] || 'sat';
  const url = UPSTREAM[k](z, x, y);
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
    if (Math.abs(lat) <= POLAR_BAND_LAT) continue;
    const lonBase = ((x / n) * 360) - 180;
    const lonStep = (360 / n) / w;
    for (let col = 0; col < w; col++) {
      const lon = lonBase + (col + 0.5) * lonStep;
      const i = (row * w + col) * 4;
      const out = bakePolarPixel(k, [data[i], data[i + 1], data[i + 2]], lat, lon, declinationDeg, subsolarLonDeg);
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

/** V5 overlay 协议：仅极区行不透明（预合成 RGB），其余行透明。 */
export async function processPolarOverlayTile(kind, z, x, y, signal, declinationDeg = polarDeclinationDeg, subsolarLonDeg = polarSubsolarLonDeg) {
  const k = POLAR_KIND[kind] || 'sat';
  if (!tileTouchesPolarBand(z, y, 256)) return transparentPng();
  const url = UPSTREAM[k](z, x, y);
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`polar overlay tile ${res.status}`);
  const buf = await res.arrayBuffer();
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
  const lonBase = ((x / n) * 360) - 180;
  const lonStep = (360 / n) / w;
  for (let row = 0; row < h; row++) {
    const lat = rowLatitude(z, y, row, h);
    const polar = Math.abs(lat) > POLAR_BAND_LAT;
    for (let col = 0; col < w; col++) {
      const i = (row * w + col) * 4;
      if (!polar) {
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 0;
      } else {
        const lon = lonBase + (col + 0.5) * lonStep;
        const out = bakePolarPixel(k, [data[i], data[i + 1], data[i + 2]], lat, lon, declinationDeg, subsolarLonDeg);
        data[i] = out[0];
        data[i + 1] = out[1];
        data[i + 2] = out[2];
        data[i + 3] = 255;
      }
    }
  }
  g.putImageData(img, 0, 0);
  const blob = await cv.convertToBlob({ type: 'image/png' });
  return await blob.arrayBuffer();
}

export function registerPolarTileProtocols(maplibregl) {
  if (typeof maplibregl?.addProtocol !== 'function') return;
  if (globalThis[REGISTERED]) return;
  globalThis[REGISTERED] = true;
  const kinds = ['sat', 'dark', 'terrain'];
  for (const kind of kinds) {
    const scheme = `agpolar-${kind}`;
    maplibregl.addProtocol(scheme, async (params, abortController) => {
      const m = new RegExp(`^${scheme}://(tile|overlay)/(\\d+)/(\\d+)/(\\d+)(?:\\?(.*))?$`).exec(params.url);
      if (!m) throw new Error('bad polar tile url: ' + params.url);
      const mode = m[1];
      const z = Number(m[2]);
      const a = Number(m[3]);
      const b = Number(m[4]);
      const q = new URLSearchParams(m[5] || '');
      const d = Number(q.get('d'));
      const l = Number(q.get('l'));
      const dec = q.has('d') && Number.isFinite(d) ? d * 0.5 : polarDeclinationDeg;
      const lon = q.has('l') && Number.isFinite(l) ? ((l * 10 + 5 + 540) % 360) - 180 : polarSubsolarLonDeg;
      const data = mode === 'overlay'
        ? await processPolarOverlayTile(kind, z, a, b, abortController?.signal, dec, lon)
        : await processPolarTile(kind, z, a, b, abortController?.signal, dec, lon);
      return { data };
    });
  }
}