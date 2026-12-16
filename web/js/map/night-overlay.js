/**
 * 全球连续夜半球 / 晨昏线贴图（1024×512，Web Mercator）。
 *
 * 整张图直接挂在 MapLibre CanvasSource 上，随太阳直射点变化只重绘这一张纹理：
 * - 不再按 z/x/y 拆瓦片，也不再用 setTiles() 重建整层，拖时间轴不闪不卡
 * - 太阳高度角连续计算，晨昏线是一条由暖橙 → 紫灰 → 深蓝的连续过渡，不是灰糊带
 * - 夜间最深遮罩 88%，保留 12% 地表与云层轮廓，不会把卫星图压成死黑或白昼
 */

export const NIGHT_OVERLAY_W = 1024;
export const NIGHT_OVERLAY_H = 512;

const RAD = Math.PI / 180;
const NLUT = 2048;
const lutR = new Uint8Array(NLUT);
const lutG = new Uint8Array(NLUT);
const lutB = new Uint8Array(NLUT);
const lutA = new Uint8Array(NLUT);

function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
function smoothstep(v) { const t = clamp01(v); return t * t * (3 - 2 * t); }

// 预计算太阳高度角 → 合成 RGBA 的查找表。
// 单像素只做一次乘加查表，1024×512 重绘只需要几毫秒。
(function buildLut() {
  for (let i = 0; i < NLUT; i++) {
    const sinE = (i / (NLUT - 1)) * 2 - 1;
    const elev = Math.asin(sinE) * 180 / Math.PI;

    // 夜侧遮罩：+2° 开始出现，-11° 达到最深
    const t = smoothstep((1.8 - elev) / 12.2);
    // 夜侧保留约 22% 地表细节：纯黑球体看不出大陆轮廓，也浪费 Blue Marble 底图
    let r = 8, g = 15, b = 36;
    let a = 0.80 * t;

    // 民用暮光暖带（贴近地平线，橙红）——比旧版收窄减淡，避免一条突兀的"橙紫光带"
    const warm = Math.exp(-Math.pow((elev + 1.4) / 2.1, 2)) * 0.14;
    // 航海暮光紫带（更高一层，粉紫）
    const violet = Math.exp(-Math.pow((elev + 4.6) / 3.0, 2)) * 0.085;
    // 先叠暖带，再叠紫带
    const layers = [
      [warm, 255, 146, 90],
      [violet, 150, 112, 198],
    ];
    for (const [wa, wr, wg, wb] of layers) {
      if (wa <= 0.002) continue;
      const outA = 1 - (1 - a) * (1 - wa);
      const k = wa / outA;
      r = r * (1 - k) + wr * k;
      g = g * (1 - k) + wg * k;
      b = b * (1 - k) + wb * k;
      a = outA;
    }
    lutR[i] = Math.round(r);
    lutG[i] = Math.round(g);
    lutB[i] = Math.round(b);
    lutA[i] = Math.round(clamp01(a) * 255);
  }
})();

/**
 * 按太阳高度角（度）取夜半球遮罩 RGBA 颜色。
 * 用于把地球极冠空洞的底色与夜半球过渡带对齐。
 */
export function nightOverlayColorAtElevation(elevDeg) {
  const sinE = Math.sin(Math.max(-90, Math.min(90, elevDeg)) * RAD);
  const idx = Math.max(0, Math.min(NLUT - 1, Math.round((sinE + 1) * 0.5 * (NLUT - 1))));
  return [lutR[idx], lutG[idx], lutB[idx], lutA[idx] / 255];
}

// 极区（|lat| >= 80°）的夜色由极区瓦片协议逐像素预合成进底图，CanvasSource 无法覆盖
// 球面极冠；图层在这条纬度带渐进让出透明度，77° 以下保持完整夜色，两层在 77°–80° 平滑交接，避免过渡带过窄出现可见圆环。
export const POLAR_BAKE_LAT = 77;
export const POLAR_FULL_LAT = 80;

export function polarNightKeep(latDeg) {
  const abs = Math.abs(latDeg);
  if (abs <= POLAR_BAKE_LAT) return 1;
  if (abs >= POLAR_FULL_LAT) return 0;
  return 1 - (abs - POLAR_BAKE_LAT) / (POLAR_FULL_LAT - POLAR_BAKE_LAT);
}

/**
 * 把给定太阳直射点画到离屏 canvas 上。
 *
 * @param {HTMLCanvasElement} canvas 尺寸必须为 NIGHT_OVERLAY_W × NIGHT_OVERLAY_H
 * @param {{declinationDeg:number, lonDeg:number}} subsolar
 */
export function renderNightOverlay(canvas, subsolar) {
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return;
  const img = ctx.createImageData(W, H);
  const data = img.data;

  const decRad = (subsolar?.declinationDeg ?? 0) * RAD;
  const lon0 = (subsolar?.lonDeg ?? 0) * RAD;
  const sinDec = Math.sin(decRad);
  const cosDec = Math.cos(decRad);

  const rowSin = new Float32Array(H);
  const rowCos = new Float32Array(H);
  const rowKeep = new Float32Array(H);
  for (let y = 0; y < H; y++) {
    // CanvasSource 贴图按 Web Mercator 投影，行与纬度不是线性关系
    const mercY = Math.PI * (1 - 2 * (y + 0.5) / H);
    const lat = Math.atan(Math.sinh(mercY));
    rowSin[y] = Math.sin(lat);
    rowCos[y] = Math.cos(lat);
    rowKeep[y] = polarNightKeep(lat / RAD);
  }
  const colCos = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const lon = -Math.PI + ((x + 0.5) / W) * Math.PI * 2;
    colCos[x] = Math.cos(lon - lon0);
  }

  const scale = (NLUT - 1) * 0.5;
  let p = 0;
  for (let y = 0; y < H; y++) {
    const rs = rowSin[y] * sinDec;
    const rc = rowCos[y] * cosDec;
    const keep = rowKeep[y];
    for (let x = 0; x < W; x++) {
      if (keep <= 0) {
        data[p] = 0; data[p + 1] = 0; data[p + 2] = 0; data[p + 3] = 0;
      } else {
        const s = rs + rc * colCos[x];
        const idx = Math.max(0, Math.min(NLUT - 1, ((s + 1) * scale) | 0));
        data[p] = lutR[idx];
        data[p + 1] = lutG[idx];
        data[p + 2] = lutB[idx];
        data[p + 3] = Math.round(lutA[idx] * keep);
      }
      p += 4;
    }
  }
  ctx.putImageData(img, 0, 0);
}
