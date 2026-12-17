/**
 * V5 本地地球占位纹理协议（零网络依赖）。
 *
 * 冷启动或上游瓦片超时/失败时，球体由 web/assets/earth-day.jpg 实时生成的低清瓦片兜底，
 * 不再出现纯黑空球。真实底图瓦片到达后覆盖在 fallback 图层之上；fallback 始终保留在底层。
 */

const REGISTERED = Symbol.for('afterglow.localEarthProtocol');
const TILES = new Map();
let earthDataPromise = null;

function loadEarthImage() {
  if (!earthDataPromise) {
    earthDataPromise = (async () => {
      const url = new URL('../../assets/earth-day.jpg', import.meta.url).href;
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      if (typeof img.decode === 'function') await img.decode();
      else await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; });
      const w = 2048;
      const h = 1024;
      const cv = new OffscreenCanvas(w, h);
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, w, h);
      const pixels = ctx.getImageData(0, 0, w, h).data;
      return { w, h, pixels };
    })();
  }
  return earthDataPromise;
}

let transparentPromise = null;
async function transparentTile() {
  if (!transparentPromise) {
    transparentPromise = (async () => {
      const cv = new OffscreenCanvas(1, 1);
      const g = cv.getContext('2d');
      g.clearRect(0, 0, 1, 1);
      const blob = await cv.convertToBlob({ type: 'image/png' });
      return await blob.arrayBuffer();
    })();
  }
  return transparentPromise;
}

/** 从本地等距圆柱投影地球图生成 256px Web Mercator 瓦片（z=0..4）。 */
export async function buildLocalEarthTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (TILES.has(key)) return TILES.get(key);
  const n = 1 << z;
  if (z > 4 || x < 0 || y < 0 || x >= n || y >= n) return transparentTile();
  const earth = await loadEarthImage();
  const size = 256;
  const cv = new OffscreenCanvas(size, size);
  const g = cv.getContext('2d', { willReadFrequently: true });
  const img = g.createImageData(size, size);
  const out = img.data;
  const { w, h, pixels } = earth;
  const lonBase = (x / n) * 360 - 180;
  const lonStep = (360 / n) / size;
  for (let py = 0; py < size; py++) {
    const merc = Math.PI * (1 - 2 * (y + (py + 0.5) / size) / n);
    const lat = Math.atan(Math.sinh(merc)) * 180 / Math.PI;
    const fy = Math.max(0, Math.min(h - 1.001, ((90 - lat) / 180) * h));
    const sy0 = Math.floor(fy);
    const sy1 = Math.min(h - 1, sy0 + 1);
    const wy = fy - sy0;
    for (let px = 0; px < size; px++) {
      const lon = lonBase + (px + 0.5) * lonStep;
      const fx = (((lon + 180) % 360 + 360) % 360) / 360 * w;
      const sx0 = Math.floor(fx) % w;
      const sx1 = (sx0 + 1) % w;
      const wx = fx - Math.floor(fx);
      const i00 = (sy0 * w + sx0) * 4;
      const i10 = (sy0 * w + sx1) * 4;
      const i01 = (sy1 * w + sx0) * 4;
      const i11 = (sy1 * w + sx1) * 4;
      const o = (py * size + px) * 4;
      for (let c = 0; c < 3; c++) {
        const top = pixels[i00 + c] * (1 - wx) + pixels[i10 + c] * wx;
        const bot = pixels[i01 + c] * (1 - wx) + pixels[i11 + c] * wx;
        out[o + c] = Math.round(top * (1 - wy) + bot * wy);
      }
      out[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const blob = await cv.convertToBlob({ type: 'image/png' });
  const data = await blob.arrayBuffer();
  TILES.set(key, data);
  return data;
}

export function registerLocalEarthProtocol(maplibregl) {
  if (typeof maplibregl?.addProtocol !== 'function') return;
  if (globalThis[REGISTERED]) return;
  globalThis[REGISTERED] = true;
  maplibregl.addProtocol('aglocal-earth', async (params) => {
    const m = /^aglocal-earth:\/\/tile\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
    if (!m) throw new Error('bad local earth tile url: ' + params.url);
    const data = await buildLocalEarthTile(Number(m[1]), Number(m[2]), Number(m[3]));
    return { data };
  });
}