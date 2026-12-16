/**
 * 地图控制器：MapLibre GL JS 球面投影。
 *
 * - 底图是 Esri World Imagery 真实卫星影像，浅色与深色模式共用同一颗星球
 * - 地名与国界来自 OpenFreeMap 矢量瓦片：文字随缩放实时重绘，任意倍率都锐利，
 *   中文名优先（`name:zh`，缺省回退到内置对照表 `name`）
 * - 昼夜明暗根据太阳直射点实时生成，是一层 64×64 低分辨率栅格瓦片（Worker 预渲染，
 *   GPU 线性插值），过渡带连续，不画多边形，也没有跨日界线的折线
 * - 机位标点是 GeoJSON circle 图层，压在地名标注下面，不遮字
 *
 * 坐标顺序：MapLibre 一律 `[lon, lat]`。对外接口传 `(lat, lon)`，在入口处转换。
 */

import * as maplibregl from '../../vendor/maplibre/maplibre-gl.mjs?v=202612170308';
import { compass16, compassZh } from '../core/compass.js?v=202612170308';
import { renderNightOverlay, nightOverlayColorAtElevation, NIGHT_OVERLAY_W, NIGHT_OVERLAY_H } from './night-overlay.js?v=202612170308';
import { moonPosition } from './starfield.js?v=202612170308';

export { compass16, compassZh };

const IMAGERY_TILES = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const GLOBE_IMAGE_URL = new URL('../../assets/earth-day.jpg', import.meta.url).href;
const VECTOR_TILES = 'https://tiles.openfreemap.org/planet';
const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

const ATTRIBUTION = 'Imagery &copy; Esri, Maxar, Earthstar Geographics &mdash; '
  + 'Map data &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, '
  + '<a href="https://openfreemap.org/">OpenFreeMap</a> &mdash; '
  + 'Globe texture NASA Blue Marble';

const LAYER = {
  globe: 'globe-imagery',
  imagery: 'satellite-imagery',
  rayGlow: 'sun-ray-glow',
  night: 'night-shading',
  pin: 'site-pin',
  pinLabel: 'site-label',
  boundaryCountry: 'boundary-country',
  boundaryProvince: 'boundary-province',
  ray: 'sun-ray',
  rayLabel: 'sun-ray-label',
  celestialSun: 'celestial-sun',
  celestialMoon: 'celestial-moon',
};

const SRC = {
  globe: 'globe-imagery-src',
  imagery: 'satellite-imagery',
  night: 'night-shading',
  vector: 'openmaptiles',
  ray: 'ray-src',
  rayLabel: 'ray-label-src',
  pin: 'pin-src',
  pinLabel: 'pin-label-src',
  celestialSun: 'celestial-sun-src',
  celestialMoon: 'celestial-moon-src',
};

/** 方位虚线与标签在这个缩放级别以上才显示。 */
export const RAY_MIN_ZOOM = 9;

/** 地球半径（km）。 */
const R_EARTH = 6371.0;

/** 俯仰角上限（度）：限制倾斜幅度，避免视角过斜造成晕眩。 */
const MAX_PITCH = 52;

/** 方位角 → 16 方位罗盘名、中文方位来自 core/compass.js。 */

/** 球面大圆反算：从起点沿方位角走 d 公里的终点。 */
export function destinationPoint(lat, lon, azimuthDeg, distanceKm) {
  const brng = azimuthDeg * Math.PI / 180;
  const lat1 = lat * Math.PI / 180;
  const lon1 = lon * Math.PI / 180;
  const d = distanceKm / R_EARTH;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng),
  );
  const lon2 = lon1 + Math.atan2(
    Math.sin(brng) * Math.sin(d) * Math.cos(lat1),
    Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
  );
  return [lat2 * 180 / Math.PI, ((lon2 * 180 / Math.PI) + 540) % 360 - 180];
}

/** 沿大圆航线生成折点，返回 `[lon, lat]` 数组。 */
export function greatCirclePoints(lat, lon, azimuthDeg, distanceKm, segments = 64) {
  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const [la, lo] = destinationPoint(lat, lon, azimuthDeg, distanceKm * (i / segments));
    pts.push([lo, la]);
  }
  return pts;
}

/** 太阳直射点（纬度 = 太阳赤纬，经度 = 太阳正好在头顶的经度）。 */
export function subsolarPoint(date) {
  // 儒略世纪数与章动修正项，与 core/astro.js 的太阳位置同源
  const jd = date.getTime() / 86400e3 + 2440587.5;
  const t = (jd - 2451545.0) / 36525.0;
  const rad = Math.PI / 180;
  const l0 = (280.46646 + 36000.76983 * t) % 360;
  const m = (357.52911 + 35999.05029 * t) % 360;
  const c = (1.914602 - 0.004817 * t) * Math.sin(m * rad)
    + (0.019993 - 0.000101 * t) * Math.sin(2 * m * rad)
    + 0.000289 * Math.sin(3 * m * rad);
  const lambda = (l0 + c) * rad;
  const eps = (23.439291 - 0.0130042 * t) * rad;
  const declination = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = (280.46061837 + 360.98564736629 * (jd - 2451545.0)) % 360;
  const rightAscension = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)) / rad;
  // 直射点经度 = 赤经 − 格林尼治恒星时（与 terminator.js 一致）。
  // 旧版写反成 gmst − rightAscension，东西半球镜像倒转（2026-06-21T04:00Z 算出 −120° 而非 +120°）。
  const lon = ((rightAscension - gmst) % 360 + 540) % 360 - 180;
  return { declinationDeg: declination / rad, lonDeg: lon };
}

/** 格林尼治平恒星时（度）。 */
function gmstDeg(date) {
  const jd = date.getTime() / 86400e3 + 2440587.5;
  return ((280.46112957 + 360.98564736629 * (jd - 2451545.0)) % 360 + 360) % 360;
}

/**
 * 月球直射点（地心视角）：纬度 = 月球赤纬，经度 = 月球赤经 − 格林尼治恒星时。
 * 用来在地球上标出真实月下点，和星空里的月球共用同一套天文算法。
 */
export function sublunarPoint(date) {
  const geo = moonPosition(date, 0, 0);
  const lon = ((geo.ra - gmstDeg(date)) % 360 + 540) % 360 - 180;
  return {
    latDeg: geo.dec,
    lonDeg: lon,
    distanceKm: geo.distanceKm,
    phaseName: geo.phaseName,
    illumination: geo.illumination,
    waxing: geo.waxing,
  };
}

/** 内置中文对照表：OpenFreeMap 缺 name:zh 的常见地名补译。 */
const ZH_FALLBACK = {
  Roraima: '罗赖马',
  'Roraima / Roraima': '罗赖马',
  'British Columbia': '不列颠哥伦比亚',
  'New South Wales': '新南威尔士',
  'Queensland': '昆士兰',
  'Western Australia': '西澳大利亚',
  'South Australia': '南澳大利亚',
  'Northern Territory': '北领地',
  'Tasmania': '塔斯马尼亚',
  'Victoria': '维多利亚',
  'New Zealand': '新西兰',
  'Papua New Guinea': '巴布亚新几内亚',
  'Falkland Islands': '福克兰群岛',
  'French Guiana': '法属圭亚那',
  'Sri Lanka': '斯里兰卡',
  'United Arab Emirates': '阿联酋',
  'Saudi Arabia': '沙特阿拉伯',
  'South Africa': '南非',
  'North Korea': '朝鲜',
  'South Korea': '韩国',
  'Czechia': '捷克',
  'Czech Republic': '捷克',
  'Myanmar': '缅甸',
  'Ivory Coast': "科特迪瓦",
  'Côte d’Ivoire': '科特迪瓦',
  'Cote d’Ivoire': '科特迪瓦',
  'DR Congo': '刚果（金）',
  'Democratic Republic of the Congo': '刚果（金）',
  'Republic of the Congo': '刚果（布）',
  'Bosnia and Herzegovina': '波斯尼亚和黑塞哥维那',
  'Trinidad and Tobago': '特立尼达和多巴哥',
  'United States': '美国',
  'United States of America': '美国',
  'United Kingdom': '英国',
  'Russia': '俄罗斯',
  'Taiwan': '台湾省',
  'Taiwan, Province of China': '台湾省',
};

/** 单条地名候选：name:zh → name:zh-Hans → 内置对照表 → name。 */
function zhFallbackFor(nameEn) {
  if (!nameEn) return '';
  const key = String(nameEn).trim();
  if (ZH_FALLBACK[key]) return ZH_FALLBACK[key];
  // 常见拉丁附标写法差异：Côte d'Ivoire 的撇号
  const norm = key.replace(/['’]/g, "'");
  for (const [k, v] of Object.entries(ZH_FALLBACK)) {
    if (k.replace(/['’]/g, "'") === norm) return v;
  }
  return '';
}

/**
 * 创建地图控制器。
 *
 * @param {Object} opts
 * @param {string} opts.containerId
 * @param {Function} [opts.onPick] 点击地图 `(lat, lon)`
 * @param {Function} [opts.onUserInput] 用户拖动或滚轮缩放时触发
 * @returns {Object}
 */
export function createMapController({ containerId, onPick, onUserInput }) {
  let subsolar = { ...subsolarPoint(new Date()), lonRad: 0 };
  subsolar.lonRad = subsolar.lonDeg * Math.PI / 180;

  // 单张全球连续夜半球纹理：替代旧版 afterglow-night 64×64 瓦片协议。
  const nightCanvas = document.createElement('canvas');
  nightCanvas.width = NIGHT_OVERLAY_W;
  nightCanvas.height = NIGHT_OVERLAY_H;
  renderNightOverlay(nightCanvas, subsolar);
  let nightPauseTimer = 0;
  let surfaceMode = document.documentElement.getAttribute('data-surface') === 'dark' ? 'dark' : 'light';
  const layerPrefs = { labels: true, boundaries: true, celestial: true };

  // ---- 底图风格（设置中心切换）：卫星写实 / 暗夜极简 / 地形
  const BASE_STYLES = {
    satellite: {
      tiles: IMAGERY_TILES, attribution: ATTRIBUTION, tileSize: 256, maxzoom: 19,
      paint: {
        'raster-saturation': -0.14, 'raster-contrast': 0.04,
        'raster-brightness-min': 0.02, 'raster-brightness-max': 0.94,
      },
    },
    dark: {
      tiles: 'https://basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}@2x.png',
      attribution: '&copy; <a href="https://carto.com/attributions">CARTO</a> &copy; OpenStreetMap contributors',
      tileSize: 256, maxzoom: 20,
      paint: {
        'raster-saturation': -0.2, 'raster-contrast': 0.12,
        'raster-brightness-min': 0.0, 'raster-brightness-max': 0.82,
      },
    },
    terrain: {
      tiles: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Terrain_Base/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Terrain &copy; Esri, National Geographic, DeLorme, HERE',
      tileSize: 256, maxzoom: 13,
      paint: {
        'raster-saturation': 0.08, 'raster-contrast': 0.06,
        'raster-brightness-min': 0.0, 'raster-brightness-max': 1.0,
      },
    },
  };
  let baseStyle = 'satellite';

  /** 应用底图风格：换瓦片源 + 调色（源未加载时静默跳过）。 */
  const applyBaseStyle = (key) => {
    const spec = BASE_STYLES[key] || BASE_STYLES.satellite;
    baseStyle = BASE_STYLES[key] ? key : 'satellite';
    try {
      const src = map.getSource(SRC.imagery);
      if (src && typeof src.setTiles === 'function') {
        src.setTiles([spec.tiles]);
      }
      for (const [prop, value] of Object.entries(spec.paint)) {
        try { map.setPaintProperty(LAYER.imagery, prop, value); } catch { /* 忽略 */ }
      }
      try { map.setLayoutProperty(LAYER.imagery, 'visibility', 'visible'); } catch { /* 忽略 */ }
    } catch {
      /* 样式尚未加载 */
    }
  };

  const style = {
    version: 8,
    glyphs: GLYPHS,
    transition: { duration: 0, delay: 0 },
    sources: {
      [SRC.globe]: {
        type: 'image',
        url: GLOBE_IMAGE_URL,
        coordinates: [[-180, 85.0511], [180, 85.0511], [180, -85.0511], [-180, -85.0511]],
      },
      [SRC.imagery]: {
        type: 'raster', tiles: [IMAGERY_TILES], tileSize: 256, minzoom: 4.35, maxzoom: 19, attribution: ATTRIBUTION,
      },
      [SRC.night]: {
        type: 'canvas',
        canvas: nightCanvas,
        animate: false,
        coordinates: [[-180, 85.0511], [180, 85.0511], [180, -85.0511], [-180, -85.0511]],
      },
      [SRC.vector]: { type: 'vector', url: VECTOR_TILES },
      [SRC.ray]: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      [SRC.rayLabel]: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      [SRC.pin]: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      [SRC.pinLabel]: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      [SRC.celestialSun]: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      [SRC.celestialMoon]: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    },
    layers: [
      {
        id: 'sky-background',
        // 极冠空洞底色：随太阳直射点与南北极动态更新，避免出现亮色"蛋壳"或异色圆盘
        type: 'background',
        paint: { 'background-color': '#0a1526' },
      },
      {
        id: LAYER.globe,
        type: 'raster',
        source: SRC.globe,
        maxzoom: 4.35,
        paint: {
          'raster-fade-duration': 0,
          'raster-resampling': 'linear',
          'raster-opacity': 1,
          'raster-saturation': -0.04,
          'raster-contrast': 0.03,
          'raster-brightness-min': 0.0,
          'raster-brightness-max': 0.93,
        },
      },
      {
        id: LAYER.imagery,
        type: 'raster',
        source: SRC.imagery,
        minzoom: 4.35,
        paint: {
          'raster-fade-duration': 0,
          'raster-resampling': 'linear',
          // 降低饱和度、收一点对比度：缓解 Esri 不同批次影像之间的色块割裂
          'raster-saturation': -0.14,
          'raster-contrast': 0.04,
          'raster-brightness-min': 0.02,
          'raster-brightness-max': 0.94,
        },
      },
      {
        id: LAYER.night,
        type: 'raster',
        source: SRC.night,
        paint: {
          'raster-fade-duration': 0,
          'raster-resampling': 'linear',
          'raster-opacity': 1,
        },
      },
      // 机位圆点压在国界与地名标注下面：选中圆点不再遮挡地名文字
      {
        id: LAYER.pin,
        type: 'circle',
        source: SRC.pin,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 0, 7, 12, 7],
          'circle-color': '#FF8A3D',
          'circle-stroke-color': '#FFFFFF',
          'circle-stroke-width': 2.5,
        },
      },
      ...boundaryLayers(),
      ...placeLabelLayers(),
      {
        id: LAYER.rayGlow,
        type: 'line',
        source: SRC.ray,
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#FFC58A',
          'line-width': ['interpolate', ['linear'], ['zoom'], RAY_MIN_ZOOM, 6, 14, 14],
          'line-opacity': 0.32,
          'line-blur': ['interpolate', ['linear'], ['zoom'], RAY_MIN_ZOOM, 5, 14, 10],
          'line-dasharray': [0.55, 2.4],
        },
      },
      {
        id: LAYER.ray,
        type: 'line',
        source: SRC.ray,
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#FFE4C4',
          'line-width': ['interpolate', ['linear'], ['zoom'], RAY_MIN_ZOOM, 1.4, 14, 2.6],
          'line-opacity': 0.92,
          'line-dasharray': [0.55, 2.4],
        },
      },
      {
        id: LAYER.rayLabel,
        type: 'symbol',
        source: SRC.rayLabel,
        layout: {
          visibility: 'none',
          'text-field': ['get', 'label'],
          'text-size': 12,
          'text-font': ['Noto Sans Bold'],
          'text-offset': [0, -1.4],
          'text-anchor': 'bottom',
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': '#FFE3CF',
          'text-halo-color': 'rgba(20,14,10,0.9)',
          'text-halo-width': 1.6,
        },
      },
      {
        id: LAYER.pinLabel,
        type: 'symbol',
        source: SRC.pinLabel,
        layout: {
          visibility: 'none',
          'text-field': ['get', 'label'],
          'text-size': 12,
          'text-font': ['Noto Sans Bold'],
          'text-offset': [0, -1.7],
          'text-anchor': 'bottom',
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: {
          'text-color': '#FFFFFF',
          'text-halo-color': 'rgba(10,12,20,0.85)',
          'text-halo-width': 1.6,
        },
      },
      {
        id: LAYER.celestialSun,
        type: 'symbol',
        source: SRC.celestialSun,
        maxzoom: 7,
        layout: {
          'icon-image': 'sun-orb',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 0, 0.46, 3, 0.36, 6, 0.28],
          'icon-allow-overlap': true,
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 11,
          'text-offset': [0, 1.5],
          'text-anchor': 'top',
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': '#FFE2A8',
          'text-halo-color': 'rgba(24,14,4,0.85)',
          'text-halo-width': 1.5,
        },
      },
      {
        id: LAYER.celestialMoon,
        type: 'symbol',
        source: SRC.celestialMoon,
        maxzoom: 7,
        layout: {
          'icon-image': 'moon-orb',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 0, 0.34, 3, 0.27, 6, 0.22],
          'icon-allow-overlap': true,
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 11,
          'text-offset': [0, 1.3],
          'text-anchor': 'top',
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': '#DCE8FF',
          'text-halo-color': 'rgba(8,14,30,0.85)',
          'text-halo-width': 1.5,
        },
      },
    ],
  };

  const map = new maplibregl.Map({
    container: containerId,
    style,
    center: [105, 20],
    zoom: 1.6,
    minZoom: 0.45,
    maxZoom: 19,
    maxTileCacheSize: 384,
    refreshExpiredTiles: false,
    // 符号淡入淡出 220ms：旧版 0 会让地名在旋转/碰撞判定切换时硬闪
    fadeDuration: 220,
    // 锁定俯仰/旋转：限制最大俯仰角、关闭拖拽旋转与触摸倾斜，北向稳定不晕
    maxPitch: MAX_PITCH,
    minPitch: 0,
    pitch: 0,
    bearing: 0,
    // 原生 dragPan 角速度过快且无轻惯性；改用下面的自定义拖拽（接近谷歌地球手感）
    dragPan: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    bearingSnap: 12,
    // 关闭 MapLibre 默认控件与版权条：默认版权条是 <details>，展开/折叠会重排整个控件尺寸并上下跳；
    // 左下角版权信息改由 index.html 的 #map-attrib 固定按钮 + 绝对定位浮层实现。
    attributionControl: false,
  });

  // ---- 自定义拖拽：灵敏度 0.62、短惯性、拖后抑制误触 click；不改变双指缩放/滚轮缩放
  (() => {
    const el = map.getCanvasContainer();
    const pointers = new Map();
    let drag = null;
    let suppressClick = false;
    const degPerPx = () => {
      const z = map.getZoom();
      const r = 256 * Math.pow(2, z) / Math.PI;
      return 57.29578 / Math.max(r, 1);
    };
    const clampLon = (lon) => ((lon + 540) % 360) - 180;
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target?.closest?.('.maplibregl-ctrl')) return;
      pointers.set(e.pointerId, true);
      if (pointers.size > 1) { drag = null; return; }
      drag = {
        id: e.pointerId, x: e.clientX, y: e.clientY,
        lastX: e.clientX, lastY: e.clientY, lastT: performance.now(),
        vLon: 0, vLat: 0, moved: false,
      };
      try { el.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      try { map.stop(); } catch { /* 忽略 */ }
    }, { capture: true });
    el.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.lastX;
      const dy = e.clientY - drag.lastY;
      if (!dx && !dy) return;
      const now = performance.now();
      const dt = Math.max(8, now - drag.lastT);
      drag.lastX = e.clientX; drag.lastY = e.clientY; drag.lastT = now;
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) drag.moved = true;
      const k = degPerPx() * 0.62;
      const dLon = -dx * k;
      const dLat = dy * k;
      const c = map.getCenter();
      map.jumpTo({
        center: [clampLon(c.lng + dLon), Math.max(-84.8, Math.min(84.8, c.lat + dLat))],
      });
      drag.vLon = drag.vLon * 0.7 + (dLon / dt) * 0.3;
      drag.vLat = drag.vLat * 0.7 + (dLat / dt) * 0.3;
    }, { capture: true });
    const endDrag = (e) => {
      if (!drag || e.pointerId !== drag.id) { pointers.delete(e.pointerId); return; }
      const d = drag;
      drag = null;
      pointers.delete(e.pointerId);
      try { el.releasePointerCapture(e.pointerId); } catch { /* 忽略 */ }
      if (!d.moved) return;
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 80);
      // 轻惯性：松手前 90ms 内仍在滑动才续滑 300ms
      if (performance.now() - d.lastT < 90 && Math.abs(d.vLon) + Math.abs(d.vLat) > 0.00015) {
        const c = map.getCenter();
        map.easeTo({
          center: [clampLon(c.lng + d.vLon * 150), Math.max(-84.8, Math.min(84.8, c.lat + d.vLat * 110))],
          duration: 300,
          easing: (t) => 1 - Math.pow(1 - t, 3),
        });
      }
    };
    el.addEventListener('pointerup', endDrag, { capture: true });
    el.addEventListener('pointercancel', endDrag, { capture: true });
    el.addEventListener('click', (e) => {
      if (!suppressClick) return;
      suppressClick = false;
      e.stopImmediatePropagation();
      e.preventDefault();
    }, true);
    el.addEventListener('dragstart', (e) => e.preventDefault());
  })();

  // 太空背景不分浅色/深色主题：始终是深空 + 大气蓝边（浅色只改 UI 面板）
  const skySpecFor = () => ({
    'sky-color': 'rgba(6, 11, 24, 0)',
    'horizon-color': 'rgba(110, 172, 255, 0.26)',
    'fog-color': 'rgba(60, 110, 200, 0.05)',
    'sky-horizon-blend': 0.04,
    'horizon-fog-blend': 0.06,
    'fog-ground-blend': 0.04,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.18, 4, 0.08, 7, 0.02, 9, 0],
  });

  const refreshNightTexture = () => {
    const src = map.getSource(SRC.night);
    if (!src) return;
    try {
      if (typeof src.play === 'function') {
        src.play();
        map.triggerRepaint();
        if (nightPauseTimer) clearTimeout(nightPauseTimer);
        nightPauseTimer = setTimeout(() => {
          try { if (typeof src.pause === 'function') src.pause(); } catch { /* 忽略 */ }
        }, 80);
      }
    } catch { /* 纹理刷新失败不影响地图交互 */ }
  };

  const addCelestialImages = () => {
    try {
      if (!map.hasImage('sun-orb')) map.addImage('sun-orb', makeOrbImage('sun'));
      if (!map.hasImage('moon-orb')) map.addImage('moon-orb', makeOrbImage('moon'));
    } catch { /* 重复添加时忽略 */ }
  };

  const updateCelestial = (date) => {
    const sun = subsolarPoint(date);
    const moon = sublunarPoint(date);
    const moonPct = Math.round((moon.illumination || 0) * 100);
    setData(SRC.celestialSun, [{
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [sun.lonDeg, sun.declinationDeg] },
      properties: { label: `☀ 太阳直射点 ${sun.declinationDeg >= 0 ? 'N' : 'S'}${Math.abs(sun.declinationDeg).toFixed(1)}°` },
    }]);
    setData(SRC.celestialMoon, [{
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [moon.lonDeg, moon.latDeg] },
      properties: {
        label: `☾ ${moon.phaseName || '月球'} ${moonPct}% · ${moon.latDeg >= 0 ? 'N' : 'S'}${Math.abs(moon.latDeg).toFixed(1)}°`,
      },
    }]);
  };

  /** 极冠空洞（Web Mercator 85° 以北/以南）用当前半球的极地固有色 + 夜半球遮罩合成底色。 */
  const updatePolarBackground = () => {
    try {
      if (!map.getLayer('sky-background')) return;
      let lat = 0;
      try { lat = Number(map.getCenter().lat) || 0; } catch { /* 忽略 */ }
      const north = lat >= 0;
      const elev = (north ? 1 : -1) * (subsolar?.declinationDeg || 0);
      const base = north ? [198, 219, 228] : [228, 237, 241];
      const [r, g, b, a] = nightOverlayColorAtElevation(elev);
      const mix = (baseV, shadeV) => Math.round(baseV * (1 - a) + shadeV * a);
      map.setPaintProperty('sky-background', 'background-color',
        `rgb(${mix(base[0], r)},${mix(base[1], g)},${mix(base[2], b)})`);
    } catch { /* 忽略 */ }
  };

  const applySky = () => {
    try {
      map.setSky(skySpecFor());
    } catch { /* 旧内核无 setSky 时保留默认大气 */ }
    updatePolarBackground();
  };

  const applyLayerPrefs = () => {
    try {
      for (const id of PLACE_LABEL_LAYER_IDS) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', layerPrefs.labels ? 'visible' : 'none');
      }
      for (const id of [LAYER.boundaryCountry, LAYER.boundaryProvince]) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', layerPrefs.boundaries ? 'visible' : 'none');
      }
      for (const id of [LAYER.celestialSun, LAYER.celestialMoon]) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', layerPrefs.celestial ? 'visible' : 'none');
      }
    } catch { /* 样式尚未就绪 */ }
  };

  // 低缩放用 Blue Marble 球面贴图，zoom ≥ 4.35 显式切到 Esri 卫星瓦片并触发重绘。
  // 不依赖 MapLibre 在长距离 flyTo 结束后自动重绘图层：部分显卡/浏览器会在放大后
  // 留着一帧旧贴图，往返缩放一次才刷新；这里在 zoom/moveend 都显式同步一次。
  let rasterHigh = null;
  const syncRasterLayersForZoom = () => {
    try {
      const high = map.getZoom() >= 4.35;
      if (high === rasterHigh) return;
      if (!map.getLayer(LAYER.globe) || !map.getLayer(LAYER.imagery)) return;
      rasterHigh = high;
      map.setLayoutProperty(LAYER.globe, 'visibility', high ? 'none' : 'visible');
      if (high) {
        map.setLayoutProperty(LAYER.imagery, 'visibility', 'visible');
        map.triggerRepaint();
      }
    } catch { /* 样式未就绪 */ }
  };

  const applyProjectionAndSky = () => {
    try {
      map.setProjection({ type: 'globe' });
    } catch (err) {
      console.warn('[map] 球面投影不可用：', err.message || err);
    }
    applySky();
    applyBaseStyle(baseStyle);
    addCelestialImages();
    applyLayerPrefs();
    updateCelestial(new Date());
    refreshNightTexture();
    rasterHigh = null;
    syncRasterLayersForZoom();
  };
  map.on('style.load', applyProjectionAndSky);
  map.once('idle', () => { addCelestialImages(); refreshNightTexture(); });

  /** 用指定时刻的太阳直射点刷新连续夜半球纹理 + 日/月直射点标记。 */
  const setSubsolarTime = (date) => {
    const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
    const next = subsolarPoint(d);
    const dLon = Math.abs(((next.lonDeg - subsolar.lonDeg + 540) % 360) - 180);
    const changed = Math.abs(next.declinationDeg - subsolar.declinationDeg) > 0.002 || dLon > 0.002;
    if (changed) {
      subsolar = { ...next, lonRad: next.lonDeg * Math.PI / 180 };
      renderNightOverlay(nightCanvas, subsolar);
      refreshNightTexture();
      updatePolarBackground();
    }
    updateCelestial(d);
  };

  // 用户主动操作地图：开局定位期间据此判断要不要继续自动飞镜
  for (const ev of ['dragstart', 'wheel', 'touchstart']) {
    map.on(ev, () => { cancelZoomSequence(); onUserInput?.(); });
  }

  const panelInset = () => {
    const el = document.getElementById('panel');
    if (!el) return 0;
    if (el.classList.contains('is-collapsed')) return 0;
    if (window.innerWidth <= 768) return 0; // 移动端是底部抽屉，不占右侧留白
    // 用布局宽 offsetWidth + CSS right，不用 getBoundingClientRect：
    // 展开时面板刚移除 is-collapsed，transform 过渡还在画面外，getBoundingClientRect 会读到负 left，
    // 旧实现于是算出 inset=0，面板弹回来后地图仍留在整屏中心、被面板压住一半。
    const width = el.offsetWidth;
    if (width <= 0 || width >= window.innerWidth - 32) return 0;
    let right = 16;
    let marginRight = 0;
    try {
      const cs = getComputedStyle(el);
      const rv = parseFloat(cs.right);
      if (Number.isFinite(rv)) right = rv;
      const mv = parseFloat(cs.marginRight);
      if (Number.isFinite(mv)) marginRight = mv;
    } catch { /* 忽略 */ }
    return Math.round(width + Math.max(0, right) + Math.max(0, marginRight));
  };

  let padding = { right: 0, bottom: 0 };
  const mobileBottom = () => (window.innerWidth <= 768 ? 110 : 0);

  map.on('load', () => {
    padding = { right: panelInset(), bottom: mobileBottom() };
    map.setPadding(padding);
    syncRayVisibility();
  });
  map.on('zoom', () => { syncRayVisibility(); syncRasterLayersForZoom(); });
  map.on('moveend', () => {
    updatePolarBackground();
    syncRasterLayersForZoom();
    // 自动飞镜结束后强制补一帧，保证新缩放级别的卫星瓦片立刻请求并替换旧画面
    try { map.triggerRepaint(); } catch { /* 忽略 */ }
  });
  map.on('resize', () => {
    // 跨桌面/移动断点时 panelInset 会变（桌面右栏 → 移动底部抽屉），
    // 必须重算 right，不能沿用旧的 436px 把移动端地球中心顶出屏幕。
    padding = { right: panelInset(), bottom: mobileBottom() };
    map.setPadding(padding);
  });

  map.on('click', (e) => {
    // 跨日界线或旋转多圈后 lng 可能超出 [-180,180]，归一化后再交给气象接口
    const lon = ((e.lngLat.lng + 180) % 360 + 360) % 360 - 180;
    onPick?.(e.lngLat.lat, lon);
  });

  const setData = (sourceId, features) => {
    const src = map.getSource(sourceId);
    if (src) src.setData({ type: 'FeatureCollection', features });
  };

  let rayWanted = false;
  // 开局「先拉远再俯冲」第二段的定时器句柄：用户手动操作或新的 flyTo 要能取消它，
  // 否则 1.1 秒后视角会被强行拉回旧目标。
  let zoomSeqTimer = 0;
  const cancelZoomSequence = () => {
    if (zoomSeqTimer) { clearTimeout(zoomSeqTimer); zoomSeqTimer = 0; }
  };

  /** 方位虚线只在城市级视野（zoom ≥ RAY_MIN_ZOOM）显示。 */
  function syncRayVisibility() {
    const show = rayWanted && map.getZoom() >= RAY_MIN_ZOOM;
    const vis = show ? 'visible' : 'none';
    if (map.getLayer(LAYER.ray) && map.getLayoutProperty(LAYER.ray, 'visibility') !== vis) {
      for (const id of [LAYER.rayGlow, LAYER.ray, LAYER.rayLabel]) {
        try { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis); } catch { /* 忽略 */ }
      }
    }
  }

  // ---- 极冠补片：MapLibre globe 栅格只铺到 ±85.0511°，极地会露出背景空洞（"北极不在一个图层"）。
  // 用同一张 Blue Marble 纹理生成极冠圆盘，在 2D 覆盖层按当前投影的极圈多边形填充，并按夜半球遮罩着色。
  const polarCanvas = document.createElement('canvas');
  polarCanvas.id = 'polar-cap-overlay';
  polarCanvas.setAttribute('aria-hidden', 'true');
  Object.assign(polarCanvas.style, {
    position: 'fixed', inset: '0', width: '100%', height: '100%',
    pointerEvents: 'none', zIndex: '4',
  });
  document.body.appendChild(polarCanvas);
  const polarCtx = polarCanvas.getContext('2d');
  const polarView = { w: 0, h: 0, dpr: 1 };
  const polarTex = { north: null, south: null };
  let polarDirty = null;
  const sizePolarCanvas = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (polarView.w === w && polarView.h === h && polarView.dpr === dpr) return;
    polarView.w = w; polarView.h = h; polarView.dpr = dpr;
    polarCanvas.width = Math.max(1, Math.round(w * dpr));
    polarCanvas.height = Math.max(1, Math.round(h * dpr));
    polarCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  sizePolarCanvas();
  window.addEventListener('resize', sizePolarCanvas);

  function buildPolarTexture(img, north) {
    const S = 512;
    const cv = document.createElement('canvas');
    cv.width = S; cv.height = S;
    const c2 = cv.getContext('2d');
    let src;
    try {
      const tmp = document.createElement('canvas');
      tmp.width = img.width; tmp.height = img.height;
      const tc = tmp.getContext('2d', { willReadFrequently: true });
      tc.drawImage(img, 0, 0);
      src = tc.getImageData(0, 0, img.width, img.height).data;
    } catch { return null; }
    const W = img.width; const H = img.height;
    const out = c2.createImageData(S, S);
    const d = out.data;
    const deg = Math.PI / 180;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const nx = ((x + 0.5) / S) * 2 - 1;
        const ny = ((y + 0.5) / S) * 2 - 1;
        const rr = Math.hypot(nx, ny);
        const o = (y * S + x) * 4;
        if (rr > 1) { d[o + 3] = 0; continue; }
        const theta = rr * 6.0 * deg; // 极圈 84.0° → 极点：不透明盖住 85° 空洞，外圈 1° 羽化落在真实影像上
        const lat = north ? (Math.PI / 2 - theta) : (-Math.PI / 2 + theta);
        const lon = Math.atan2(nx, -ny);
        let sx = Math.floor((lon / (2 * Math.PI) + 0.5) * W);
        if (sx < 0) sx += W;
        if (sx >= W) sx -= W;
        const sy = Math.max(0, Math.min(H - 1, Math.floor((Math.PI / 2 - lat) / Math.PI * H)));
        const si = (sy * W + sx) * 4;
        d[o] = src[si]; d[o + 1] = src[si + 1]; d[o + 2] = src[si + 2];
        // 外缘 16% 做羽化透明，让补片边缘和下方 85° 影像柔和融合，不出现圆形接缝
        const fade = rr <= 0.83 ? 1 : Math.max(0, 1 - (rr - 0.83) / 0.17);
        d[o + 3] = Math.round(fade * fade * (3 - 2 * fade) * 255);
      }
    }
    c2.putImageData(out, 0, 0);
    return cv;
  }
  const polarImg = new Image();
  polarImg.crossOrigin = 'anonymous';
  polarImg.onload = () => {
    try { polarTex.north = buildPolarTexture(polarImg, true); } catch { /* 忽略 */ }
    try { polarTex.south = buildPolarTexture(polarImg, false); } catch { /* 忽略 */ }
  };
  polarImg.src = GLOBE_IMAGE_URL;

  const clearPolarOverlay = () => {
    if (!polarDirty) return;
    polarCtx.clearRect(polarDirty.x - 2, polarDirty.y - 2, polarDirty.w + 4, polarDirty.h + 4);
    polarDirty = null;
  };

  const drawPolarOverlay = () => {
    sizePolarCanvas();
    const z = map.getZoom();
    const c0 = map.getCenter();
    const north = c0.lat > 50;
    const south = c0.lat < -50;
    if (z > 6.2 || (!north && !south)) { clearPolarOverlay(); return; }
    let pole;
    try { pole = map.project([0, north ? 90 : -90]); } catch { clearPolarOverlay(); return; }
    const px0 = Number.isFinite(pole?.x) ? pole.x : (Array.isArray(pole) ? pole[0] : NaN);
    const py0 = Number.isFinite(pole?.y) ? pole.y : (Array.isArray(pole) ? pole[1] : NaN);
    if (!Number.isFinite(px0) || !Number.isFinite(py0)) { clearPolarOverlay(); return; }
    const ring = [];
    let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
    for (let i = 0; i < 48; i++) {
      const lon = (i / 48) * 360;
      const lat = north ? 84.0 : -84.0;
      const p = map.project([lon, lat]);
      const x = Number.isFinite(p?.x) ? p.x : (Array.isArray(p) ? p[0] : NaN);
      const y = Number.isFinite(p?.y) ? p.y : (Array.isArray(p) ? p[1] : NaN);
      if (!Number.isFinite(x) || !Number.isFinite(y)) { clearPolarOverlay(); return; }
      ring.push([x, y]);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (maxX < -60 || minX > polarView.w + 60 || maxY < -60 || minY > polarView.h + 60) {
      clearPolarOverlay(); return;
    }
    if (maxX - minX > polarView.w * 2.2) { clearPolarOverlay(); return; }
    clearPolarOverlay();
    const w = maxX - minX;
    const h = maxY - minY;
    if (w < 2 || h < 2) return;
    const ctx = polarCtx;
    const path = () => {
      ctx.beginPath();
      for (let i = 0; i < ring.length; i++) {
        if (i === 0) ctx.moveTo(ring[i][0], ring[i][1]);
        else ctx.lineTo(ring[i][0], ring[i][1]);
      }
      ctx.closePath();
    };
    ctx.save();
    path();
    ctx.clip();
    const tex = north ? polarTex.north : polarTex.south;
    if (tex) ctx.drawImage(tex, minX, minY, w, h);
    else { ctx.fillStyle = north ? '#c7dbe6' : '#e6eff4'; ctx.fillRect(minX, minY, w, h); }
    const decl = Number(subsolar?.declinationDeg) || 0;
    const elev = (north ? 1 : -1) * decl;
    const [nr, ng, nb, na] = nightOverlayColorAtElevation(elev);
    if (na > 0.01) {
      ctx.globalCompositeOperation = 'source-atop';
      ctx.fillStyle = `rgba(${nr},${ng},${nb},${na})`;
      ctx.fillRect(minX - 2, minY - 2, w + 4, h + 4);
    }
    ctx.restore();
    // 不再描边：极圈边缘靠纹理和夜色自然融合，描一圈灰线反而像"补丁"
    polarDirty = {
      x: Math.max(0, Math.floor(minX) - 4),
      y: Math.max(0, Math.floor(minY) - 4),
      w: Math.ceil(w) + 8,
      h: Math.ceil(h) + 8,
    };
  };
  map.on('render', drawPolarOverlay);
  map.on('resize', sizePolarCanvas);

  return {
    map,
    maplibregl,
    RAY_MIN_ZOOM,

    /** 外观模式联动地球底图背景与大气环颜色（不改变卫星底图本身）。 */
    setSurface(next) {
      const surf = next === 'dark' ? 'dark' : 'light';
      if (surf === surfaceMode) return;
      surfaceMode = surf;
      applySky();
      map.triggerRepaint();
    },

    /** 地名 / 国界 / 日月直射点图层开关。 */
    setLayerPrefs(prefs = {}) {
      Object.assign(layerPrefs, prefs);
      applyLayerPrefs();
    },
    getLayerPrefs: () => ({ ...layerPrefs }),

    /** 切换底图风格：'satellite' | 'dark' | 'terrain'。 */
    setBaseStyle(key) {
      applyBaseStyle(key);
    },

    getBaseStyle: () => baseStyle,

    /** 把昼夜明暗层同步到某个时刻（时间轴拖动 / 播放时用）。 */
    setTime(date) {
      setSubsolarTime(date);
    },

    /**
     * 画质档位：
     * - power：DPR 1，关闭缓动，适合软件渲染/省电
     * - balanced：DPR 上限 1.5
     * - high：DPR 上限 2
     */
    setQuality(level) {
      const raw = window.devicePixelRatio || 1;
      const dpr = level === 'power' ? 1 : level === 'high' ? Math.min(raw, 2) : Math.min(raw, 1.5);
      try {
        if (typeof map.setPixelRatio === 'function') map.setPixelRatio(dpr);
      } catch { /* 忽略 */ }
      document.documentElement.dataset.quality = level || 'balanced';
    },

    /**
     * 只更新机位圆点，不移动镜头。镜头飞行统一由 main.js 在 loadSite 里调一次 flyTo，
     * 避免旧逻辑 setPoint 无右侧留白飞一次、数据返回后又带留白飞第二次造成画面抖动与旧帧残留。
     * @param {number} lat
     * @param {number} lon
     * @param {number} [_zoom] 兼容旧调用，忽略
     * @param {string} [_label]
     */
    setPoint(lat, lon, _zoom, _label) {
      setData(SRC.pin, [{
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [lon, lat] },
        properties: {},
      }]);
      // 地图上不再叠第二份地名文字：城市本身已有矢量标注，重复标注会挤成一团
      setData(SRC.pinLabel, []);
    },

    /** 画太阳方位虚线与大字标签。 */
    setRay(lat, lon, azimuthDeg, lengthKm = 400) {
      if (!Number.isFinite(azimuthDeg)) return;
      const pts = greatCirclePoints(lat, lon, azimuthDeg, lengthKm);
      setData(SRC.ray, [{
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: pts },
        properties: {},
      }]);
      setData(SRC.rayLabel, [{
        type: 'Feature',
        geometry: { type: 'Point', coordinates: pts[pts.length - 1] },
        properties: { label: `${azimuthDeg.toFixed(1)}° ${compassZh(azimuthDeg)}` },
      }]);
      rayWanted = true;
      syncRayVisibility();
    },

    clearRay() {
      setData(SRC.ray, []);
      setData(SRC.rayLabel, []);
      rayWanted = false;
      syncRayVisibility();
    },

    /** 手动显示或隐藏方位虚线。 */
    setRayEnabled(on) {
      rayWanted = !!on;
      syncRayVisibility();
    },

    rayEnabled: () => rayWanted,

    /**
     * 飞到某点。
     *
     * @param {number} lat
     * @param {number} lon
     * @param {number} [zoom]
     * @param {number} [rightInset] 右侧被面板遮挡的像素
     * @param {Object} [opts] `duration` 单位秒；`zoomOutThenIn` 先拉远再俯冲
     */
    flyTo(lat, lon, zoom = 11, rightInset = 0, opts = {}) {
      cancelZoomSequence();
      padding = {
        right: rightInset > 0 && window.innerWidth > 768 ? rightInset : 0,
        bottom: mobileBottom(),
      };
      const durationMs = Math.round((opts.duration ?? 0.9) * 1000);

      if (opts.zoomOutThenIn && map.getZoom() < 5 && durationMs > 600) {
        const startZoom = map.getZoom();
        const peakZoom = Math.max(0.9, startZoom - 0.7);
        const half = Math.round(durationMs * 0.34);
        cancelZoomSequence();
        zoomSeqTimer = setTimeout(() => {
          zoomSeqTimer = 0;
          map.flyTo({
            center: [lon, lat], zoom, padding, duration: durationMs - half, curve: 1.6, essential: true,
            pitch: 0, bearing: 0,
          });
        }, half);
        map.easeTo({
          center: [lon, lat], zoom: peakZoom, padding, duration: half,
          easing: (t) => t * (2 - t), essential: true,
          pitch: 0, bearing: 0,
        });
        return;
      }

      map.flyTo({
        center: [lon, lat], zoom, padding, duration: durationMs, curve: opts.curve ?? 1.42, essential: true,
        pitch: 0, bearing: 0,
      });
    },

    /** 右侧面板占用的宽度（像素）。 */
    panelInset,

    /** 平滑更新内容区 padding：折叠/展开面板后让地球回到剩余视野正中心。 */
    setInset(rightInset, { animate = true, bottom = null } = {}) {
      const next = {
        right: window.innerWidth > 768 ? Math.max(0, Math.round(rightInset || 0)) : 0,
        bottom: bottom == null ? mobileBottom() : Math.max(0, Math.round(bottom)),
      };
      padding = next;
      try {
        if (animate && map.isStyleLoaded()) {
          map.easeTo({ padding: next, duration: 420, easing: (t) => 1 - Math.pow(1 - t, 3), essential: true });
        } else {
          map.setPadding(next);
        }
      } catch { /* 忽略 */ }
    },

    centerLon: () => map.getCenter().lng,
    centerLat: () => map.getCenter().lat,
    /** 相机中心（地球视盘中心）在视口里的像素坐标；带 padding 时会偏离画布中点。 */
    centerPx: () => {
      try {
        const p = map.project(map.getCenter());
        return { x: p.x, y: p.y };
      } catch {
        return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
      }
    },
    zoom: () => map.getZoom(),
    /** 相机垂直视场角（度）：星空透视投影与地图球面投影保持同一 FOV。 */
    verticalFovDeg: () => {
      try {
        const f = map.getVerticalFieldOfView();
        if (Number.isFinite(f) && f > 0) return f;
      } catch { /* 忽略 */ }
      return 36.87;
    },
    pitchDeg: () => {
      try { return map.getPitch(); } catch { return 0; }
    },
    bearingDeg: () => {
      try { return map.getBearing(); } catch { return 0; }
    },

    /** 尺寸变化后刷新（折叠面板或抽屉拖拽后调用）。 */
    invalidate() {
      map.resize();
    },

    redrawTiles() {
      map.resize();
      map.triggerRepaint();
    },

    setPadding(next) {
      padding = { ...padding, ...next };
      map.setPadding(padding);
    },

    destroy() {
      if (nightPauseTimer) clearTimeout(nightPauseTimer);
      cancelZoomSequence();
      map.remove();
    },
  };
}

/** 地名图层 id（图层开关用）。 */
const PLACE_LABEL_LAYER_IDS = [
  'label-country', 'label-state', 'label-city-major', 'label-city', 'label-city-all',
  'label-town', 'label-village',
];

/** 生成 96×96 的太阳 / 月球小图标（MapLibre addImage 用）。 */
function makeOrbImage(kind) {
  const S = 96;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const cx = S / 2;
  const cy = S / 2;
  if (kind === 'sun') {
    const halo = g.createRadialGradient(cx, cy, 2, cx, cy, S * 0.48);
    halo.addColorStop(0, 'rgba(255, 248, 214, 1)');
    halo.addColorStop(0.25, 'rgba(255, 208, 118, 0.95)');
    halo.addColorStop(0.55, 'rgba(255, 150, 64, 0.34)');
    halo.addColorStop(1, 'rgba(255, 120, 40, 0)');
    g.fillStyle = halo;
    g.fillRect(0, 0, S, S);
    g.fillStyle = '#FFF8DE';
    g.beginPath();
    g.arc(cx, cy, 12, 0, Math.PI * 2);
    g.fill();
  } else {
    const halo = g.createRadialGradient(cx, cy, 8, cx, cy, S * 0.46);
    halo.addColorStop(0, 'rgba(196, 214, 255, 0.42)');
    halo.addColorStop(1, 'rgba(140, 170, 255, 0)');
    g.fillStyle = halo;
    g.fillRect(0, 0, S, S);
    g.save();
    g.beginPath();
    g.arc(cx, cy, 21, 0, Math.PI * 2);
    g.clip();
    const body = g.createRadialGradient(cx - 7, cy - 8, 2, cx, cy, 24);
    body.addColorStop(0, '#FAF8F0');
    body.addColorStop(0.7, '#D5D3CB');
    body.addColorStop(1, '#9D9C98');
    g.fillStyle = body;
    g.fillRect(0, 0, S, S);
    // 暗面月牙，贴地理真实感
    g.fillStyle = 'rgba(10, 16, 30, 0.55)';
    g.beginPath();
    g.arc(cx + 15, cy - 6, 23, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }
  return g.getImageData(0, 0, S, S);
}

/** 国界与省界。 */
function boundaryLayers() {
  return [
    {
      id: LAYER.boundaryCountry,
      type: 'line',
      source: SRC.vector,
      'source-layer': 'boundary',
      minzoom: 1,
      filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
      paint: {
        'line-color': 'rgba(255,255,255,0.62)',
        'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.6, 8, 1.4],
      },
    },
    {
      id: LAYER.boundaryProvince,
      type: 'line',
      source: SRC.vector,
      'source-layer': 'boundary',
      minzoom: 4,
      filter: ['all', ['>=', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
      paint: {
        'line-color': 'rgba(255,255,255,0.3)',
        'line-width': 0.8,
      },
    },
  ];
}

/** 地名标注：中文优先，缺省走内置对照表，台湾地区统一「台湾省」。 */
function placeLabelLayers() {
  // name:zh 里是「俄罗斯 / 俄羅斯」这种简体/繁体双名，直接显示会重复。
  // MapLibre 的 text-field 表达式需要 formatted 类型，split 结果不能直接嵌套，
  // 改用 index-of 找到分隔符位置再取第一段。
  // name:zh 的分隔符不统一：实测有「俄罗斯 / 俄羅斯」（/ 带空格）、
  // 「白俄罗斯/白俄羅斯」（/ 无空格）、「菲律宾;菲律賓」（分号）、
  // 「澳大利亚·澳洲」（中点）。逐个切分，只取第一段简体名。
  const zhRaw = ['coalesce', ['get', 'name:zh'], ['get', 'name:zh-Hans'], ['get', 'name']];
  const firstOf = (sep) => ['at', 0, ['split', ['var', 'zh'], sep]];
  // 英文原名 → 补译对照（match 表达式，MapLibre 原生支持）
  const pairs = [];
  for (const [en, zh] of Object.entries(ZH_FALLBACK)) pairs.push(en, zh);
  const translated = ['match', ['get', 'name'], ...pairs, ''];
  // 台湾地区：不论国家/省/州要素，统一标「台湾省」
  const isTaiwan = ['any',
    ['==', ['get', 'name'], 'Taiwan'],
    ['==', ['get', 'name:en'], 'Taiwan'],
    ['==', ['get', 'name'], 'Taiwan, Province of China'],
    ['==', ['get', 'name:zh'], '台湾'],
    ['==', ['get', 'name:zh'], '臺灣'],
    ['==', ['get', 'name:zh'], '台灣'],
  ];
  const pick = ['case',
    isTaiwan, '台湾省',
    ['has', 'name:zh'],
    ['case',
      ['!=', ['index-of', '/', ['var', 'zh']], -1], firstOf('/'),
      ['!=', ['index-of', ';', ['var', 'zh']], -1], firstOf(';'),
      ['!=', ['index-of', '·', ['var', 'zh']], -1], firstOf('·'),
      ['var', 'zh'],
    ],
    ['!=', translated, ''], translated,
    ['var', 'zh'],
  ];
  const textField = ['format', ['let', 'zh', zhRaw, pick], {}];
  const paint = {
    'text-color': '#F7F5F0',
    'text-halo-color': 'rgba(10,12,20,0.78)',
    'text-halo-width': ['interpolate', ['linear'], ['zoom'], 0, 1.2, 8, 1.6],
  };
  // maxzoom 是图层顶层属性，不能放进 layout（实测报
  // layers[4].layout.maxzoom: unknown property "maxzoom"）。
  const layer = (id, minzoom, filter, size, font, extras = {}, maxzoom) => ({
    id, type: 'symbol', source: SRC.vector, 'source-layer': 'place', minzoom, filter,
    ...(maxzoom ? { maxzoom } : {}),
    layout: {
      'text-field': textField,
      'text-font': [font],
      'text-size': ['interpolate', ['linear'], ['zoom'], minzoom, size, 12, size + 3],
      'text-padding': 5,
      'text-max-width': 7,
      'text-allow-overlap': false,
      ...extras,
    },
    paint,
  });
  return [
    layer('label-country', 0, ['==', ['get', 'class'], 'country'], 11, 'Noto Sans Bold', {}, 6),
    layer('label-state', 3.8, ['==', ['get', 'class'], 'state'], 11, 'Noto Sans Regular', {}, 8),
    // 三层城市标签必须互斥：旧版都匹配 class=city 的全部要素，
    // 同一城市在三个图层各画一遍，低倍率下文字叠成一团（用户截图"名字挤在一起"）。
    // 球面视角只保留大国 + 头部城市，减少旋转时每帧碰撞计算与闪烁。
    layer('label-city-major', 1.6, ['all', ['==', ['get', 'class'], 'city'], ['<=', ['get', 'rank'], 2]], 11, 'Noto Sans Bold'),
    layer('label-city', 4.2, ['all', ['==', ['get', 'class'], 'city'], ['>', ['get', 'rank'], 2], ['<=', ['get', 'rank'], 5]], 11, 'Noto Sans Regular'),
    layer('label-city-all', 7.2, ['all', ['==', ['get', 'class'], 'city'], ['>', ['get', 'rank'], 5]], 11, 'Noto Sans Regular'),
    layer('label-town', 8.2, ['==', ['get', 'class'], 'town'], 11, 'Noto Sans Regular'),
    layer('label-village', 10, ['==', ['get', 'class'], 'village'], 10, 'Noto Sans Regular'),
  ];
}

export { LAYER as MAP_LAYERS, SRC as MAP_SOURCES, RAY_MIN_ZOOM as MAP_RAY_MIN_ZOOM };
