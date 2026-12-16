/**
 * 用户设置存储（localStorage）。
 *
 * 字段
 * ----
 * - homeCity   默认常驻城市 { name, lat, lon } | null
 * - lastCity   上次成功查看的机位 { name, lat, lon } | null（定位失败兜底用）
 * - tempUnit   温度单位 'c' | 'f'
 * - speedUnit  风速单位 'ms' | 'kmh'
 * - timeFormat 时间格式 '24h' | '12h'
 * - baseStyle  底图风格 'satellite' | 'dark' | 'terrain'
 * - skyMode    外观模式 'sky'（自动，跟随系统深浅色）| 'dark' | 'light'
 * - quality    画质档位 'high' | 'balanced' | 'power'
 */

const STORAGE_KEY = 'afterglow.settings.v1';

export const DEFAULT_SETTINGS = {
  homeCity: null,
  lastCity: null,
  tempUnit: 'c',
  speedUnit: 'ms',
  timeFormat: '24h',
  baseStyle: 'satellite',
  skyMode: 'sky',
  quality: 'balanced',
  showLabels: true,
  showBoundaries: true,
  showCelestial: true,
  meteors: true,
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
  out.showLabels = raw.showLabels !== false;
  out.showBoundaries = raw.showBoundaries !== false;
  out.showCelestial = raw.showCelestial !== false;
  out.meteors = raw.meteors !== false;
  return out;
}

export function createSettings() {
  let state = { ...DEFAULT_SETTINGS };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    state = sanitize(saved);
  } catch {
    /* 隐私模式 / 坏数据：用默认值 */
  }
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
      const next = sanitize({ ...state, [key]: value });
      state = next;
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
