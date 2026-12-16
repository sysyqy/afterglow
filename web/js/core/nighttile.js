/**
 * 昼夜明暗低分辨率栅格（纯函数，主线程与 Worker 共用）。
 *
 * 每个像素的不透明度由当地太阳高度角决定：太阳高于 +3° 时全透明，
 * 降到 -6° 时达到最深，中间线性过渡，没有锯齿边缘。
 * 固定 64×64：交给 GPU 的线性滤波平滑插值，主线程不再跑 256×256 三角函数循环。
 */

/** 瓦片像素边长（低分辨率，交给 GPU 平滑插值）。 */
export const NIGHT_TILE_SIZE = 64;

const SIN_DECL = (subsolar) => Math.sin((subsolar.declinationDeg || 0) * Math.PI / 180);
const COS_DECL = (subsolar) => Math.cos((subsolar.declinationDeg || 0) * Math.PI / 180);
const LON_RAD = (subsolar) => {
  const lon = Number(subsolar.lonDeg) || 0;
  return lon * Math.PI / 180;
};

/**
 * 生成一张昼夜明暗瓦片的 RGBA 像素（尺寸固定 NIGHT_TILE_SIZE）。
 *
 * @param {number} z
 * @param {number} x
 * @param {number} y
 * @param {{declinationDeg:number, lonDeg:number}} subsolar
 * @param {number} [size]
 * @returns {Uint8ClampedArray} RGBA，长度 size*size*4
 */
export function nightTileRGBA(z, x, y, subsolar, size = NIGHT_TILE_SIZE) {
  const img = new Uint8ClampedArray(size * size * 4);
  const n = 2 ** z;
  const sinDecl = SIN_DECL(subsolar);
  const cosDecl = COS_DECL(subsolar);
  const lonRad = LON_RAD(subsolar);
  const maxAlpha = 150;
  for (let py = 0; py < size; py++) {
    const mercY = (y + (py + 0.5) / size) / n;
    const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * mercY))) * 180 / Math.PI;
    const latR = lat * Math.PI / 180;
    const sinLat = Math.sin(latR);
    const cosLat = Math.cos(latR);
    for (let px = 0; px < size; px++) {
      const lon = ((x + (px + 0.5) / size) / n) * 2 * Math.PI - Math.PI;
      const sinH = sinLat * sinDecl + cosLat * cosDecl * Math.cos(lon - lonRad);
      const elev = Math.asin(Math.max(-1, Math.min(1, sinH))) * 180 / Math.PI;
      const k = Math.max(0, Math.min(1, (3 - elev) / 9));
      const i = (py * size + px) * 4;
      img[i] = 2;
      img[i + 1] = 6;
      img[i + 2] = 18;
      img[i + 3] = Math.round(k * maxAlpha);
    }
  }
  return img;
}
