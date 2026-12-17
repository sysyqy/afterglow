/**
 * 用户设置存储（localStorage）。
 *
 * 主题外观只有一个权威来源：afterglow.settings.v1.skyMode。
 * 旧版 afterglow.theme-mode 仅在缺少 skyMode 时做一次性迁移，不再双写。
 *
 * 图层开关全部独立持久化；只改变对应图层 visibility / opacity，不重建地图 style。
 */

const STORAGE_KEY = 'afterglow.settings.v1';
const LEGACY_THEME_KEY = 'afterglow.theme-mode';

export const DEFAULT_SETTINGS = {
  homeCity: null,
  lastCity: null,
  tempUnit: 'c',
  speedUnit: 'ms',
  timeFormat: '24h',
  baseStyle: 'satellite',
  skyMode: 'sky',
  quality: 'balanced',
  // 地球地图图层
  showLabels: true,
  showBoundaries: true,
  showProvinceBoundaries: true,
  showGeographicEquator: false,
  showSubsolarPoint: false,
  showSublunarPoint: false,
  // 天空与天文图层
  showStarfield: true,
  showMilkyWay: true,
  showSunBody: true,
  showMoonBody: true,
  meteors: true,
  // 辅助参考线
  showCelestialEquator: false,
  showEcliptic: false,
  showGalacticPlane: false,
};

/** 每个图层开关的一句话说明（同时服务设置中心与测试断言）。 */
export const LAYER_DEFS = {
  map: [
    { key: 'showLabels', label: '地名标签', desc: '城市、州省等地图文字。', def: true },
    { key: 'showBoundaries', label: '国界', desc: '国家之间的边界线。', def: true },
    { key: 'showProvinceBoundaries', label: '省 / 州界', desc: '一级行政区边界，数据来自 OpenStreetMap。', def: true },
    { key: 'showGeographicEquator', label: '地理赤道', desc: '地球表面纬度 0° 的线，贴合 globe 地表。', def: false },
    { key: 'showSubsolarPoint', label: '太阳直射点', desc: '此刻太阳正照在地球上的位置，不是天空中的太阳本体。', def: false },
    { key: 'showSublunarPoint', label: '月球下点', desc: '地球上月亮位于头顶的位置（默认关闭，不是天空中的月亮本体）。', def: false },
  ],
  sky: [
    { key: 'showStarfield', label: '星空背景', desc: '围绕地球的当地可见天穹与恒星背景。', def: true },
    { key: 'showMilkyWay', label: '银河', desc: '按 IAU 银道坐标系绘制的银河带与暗尘带（简化星空效果）。', def: true },
    { key: 'showSunBody', label: '太阳本体', desc: '太阳在地平线以上且未被地球遮挡时，画在天空中的日面。', def: true },
    { key: 'showMoonBody', label: '月亮本体', desc: '按所选地点 topocentric 高度角、方位角与月相绘制的天空月亮。', def: true },
    { key: 'meteors', label: '流星', desc: '低频、单颗上限的偶发流星彩蛋。', def: true },
  ],
  reference: [
    { key: 'showCelestialEquator', label: '天球赤道', desc: '星空坐标里的赤纬 0° 大圆，不是地球上的地理赤道。', def: false },
    { key: 'showEcliptic', label: '黄道', desc: '太阳在天球上的视运动路径，与天球赤道倾角约 23.44°。', def: false },
    { key: 'showGalacticPlane', label: '银道面', desc: '银河盘中心参考大圆（银纬 0°），与天球赤道倾角约 62.87°。', def: false },
  ],
};

export const BASE_STYLES = {
  satellite: '卫星写实',
  dark: '暗夜极简',
  terrain: '地形',
};

export const SKY_MODES = {
  sky: '跟随系统',
  dark: '深色',
  light: '浅色',
};

export const QUALITY_LABELS = {
  high: '高画质',
  balanced: '均衡',
  power: '省电',
};

const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);

function sanitizeHome(v) {
  if (!v || typeof v !== 'object') return null;
  if (!isFiniteNum(v.lat) || !isFiniteNum(v.lon)) return null;
  const lat = Math.max(-90, Math.min(90, v.lat));
  const lon = ((v.lon + 540) % 360) - 180;
  const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim() : `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
  return { name, lat, lon };
}

function sanitize(raw) {
  const out = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object') return out;
  out.homeCity = sanitizeHome(raw.homeCity);
  out.lastCity = sanitizeHome(raw.lastCity);
  if (raw.tempUnit === 'c' || raw.tempUnit === 'f') out.tempUnit = raw.tempUnit;
  if (raw.speedUnit === 'ms' || raw.speedUnit === 'kmh') out.speedUnit = raw.speedUnit;
  if (raw.timeFormat === '24h' || raw.timeFormat === '12h') out.timeFormat = raw.timeFormat;
  if (raw.baseStyle in BASE_STYLES) out.baseStyle = raw.baseStyle;
  if (raw.skyMode in SKY_MODES) out.skyMode = raw.skyMode;
  if (raw.quality in QUALITY_LABELS) out.quality = raw.quality;
  for (const group of Object.values(LAYER_DEFS)) {
    for (const item of group) {
      if (typeof raw[item.key] === 'boolean') out[item.key] = raw[item.key];
    }
  }
  return out;
}

/** 读取持久化设置并迁移旧主题键（只写回统一存储，不保留第二份权威）。 */
export function readStoredSettings() {
  let raw = null;
  try {
    raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  } catch {
    raw = null;
  }
  let legacyTheme = null;
  try {
    legacyTheme = localStorage.getItem(LEGACY_THEME_KEY);
  } catch { /* 隐私模式 */ }
  const migrated = raw && typeof raw === 'object' ? { ...raw } : {};
  let changed = false;
  if (!(migrated.skyMode in SKY_MODES) && (legacyTheme === 'light' || legacyTheme === 'dark')) {
    migrated.skyMode = legacyTheme;
    changed = true;
  }
  if (!migrated || typeof migrated !== 'object' || Array.isArray(raw)) changed = true;
  const state = sanitize(migrated);
  if (changed || (raw && raw.showCelestial !== undefined)) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      localStorage.removeItem(LEGACY_THEME_KEY);
    } catch { /* 忽略配额或隐私模式错误 */ }
  }
  return state;
}

export function createSettings() {
  let state = readStoredSettings();
  const listeners = new Set();

  const persist = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* 忽略配额或隐私模式错误 */
    }
  };

  const notify = (key) => {
    for (const fn of listeners) {
      try { fn(key, state); } catch { /* 单个监听失败不影响其他 */ }
    }
  };

  return {
    getAll: () => ({ ...state }),
    get: (key) => state[key],
    set(key, value) {
      state = sanitize({ ...state, [key]: value });
      persist();
      notify(key);
    },
    update(patch) {
      state = sanitize({ ...state, ...patch });
      persist();
      notify('*');
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** 只复位图层开关，保留单位、城市与外观。 */
    resetLayers() {
      const next = { ...state };
      for (const group of Object.values(LAYER_DEFS)) {
        for (const item of group) next[item.key] = item.def;
      }
      state = sanitize(next);
      persist();
      notify('layers');
    },
    reset() {
      state = { ...DEFAULT_SETTINGS };
      persist();
      notify('*');
    },
  };
}

/** 温度：输入摄氏度。 */
export function formatTemp(celsius, unit = 'c') {
  if (celsius == null || !Number.isFinite(Number(celsius))) return '—';
  const c = Number(celsius);
  const v = unit === 'f' ? c * 9 / 5 + 32 : c;
  return `${v.toFixed(1)}°${unit === 'f' ? 'F' : 'C'}`;
}

/** 风速：输入 m/s。 */
export function formatWind(ms, unit = 'ms') {
  if (ms == null || !Number.isFinite(Number(ms))) return '—';
  const v = Number(ms);
  if (unit === 'kmh') return `${(v * 3.6).toFixed(1)} km/h`;
  return `${v.toFixed(1)} m/s`;
}

/** 把 24 小时制 "HH:MM" 转成目标格式。 */
export function formatClock(hhmm, format = '24h') {
  if (typeof hhmm !== 'string') return hhmm || '';
  if (format !== '12h') return hhmm;
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return hhmm;
  const h = Number(m[1]) % 24;
  const suffix = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]} ${suffix}`;
}

/** 把时段区间 "HH:MM" 格式化，保持与 formatClock 一致。 */
export function formatClockRange(a, b, format = '24h') {
  if (!a && !b) return '—';
  return `${formatClock(a || '—', format)} – ${formatClock(b || '—', format)}`;
}

export { STORAGE_KEY as SETTINGS_STORAGE_KEY };