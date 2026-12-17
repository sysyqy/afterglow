/**
 * 气象数据服务。
 *
 * 每个地点只使用一个主预报数据源：Open-Meteo 的 ECMWF IFS 025（0.25°）。
 * 四个时段共用同一份三天逐小时数据：
 *   1. 主源观测点全字段 + 东、西两条光路采样云量
 *   2. 主源失败（超时 / 限流 / 缺字段）时才请求备用 GFS，并在结果里明确标注
 *   3. 两条光路的地形高程（失败按平地估算）
 *   4. CAMS 气溶胶光学厚度（首屏最多等 1.2 秒，到了静默补算；缺测按估算值并标记）
 * 主源与备用不混用：一个地点的一次查询只取其中一个源。
 *
 * 请求按「坐标 + 小时」缓存 20 分钟，内存与 localStorage 各存一份；
 * 超过新鲜期但不到 24 小时的缓存先秒出，同时后台刷新并在返回里附 refreshPromise。
 */

import { raymarch } from '../core/raymarch.js?v=202612171437';
import { localParts } from '../core/siteTime.js?v=202612171437';

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const AIR_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const ELEVATION_URL = 'https://api.open-meteo.com/v1/elevation';

/** 主数据源与备用数据源（单次查询只使用其中一个）。 */
export const PRIMARY_MODEL = 'ecmwf_ifs025';
export const BACKUP_MODEL = 'gfs_seamless';
/** 当前产品只使用主源 + 备用两个标识；不再做多模型加权。 */
export const MODELS = [PRIMARY_MODEL, BACKUP_MODEL];

export const MODEL_LABELS = {
  ecmwf_ifs025: 'ECMWF IFS 025',
  gfs_seamless: 'GFS',
};

export const MODEL_SHORT_LABELS = {
  ecmwf_ifs025: 'ECMWF',
  gfs_seamless: 'GFS',
};

/** 数据源元信息：UI 与导出只展示这些固定口径。 */
export const SOURCE_INFO = {
  ecmwf_ifs025: {
    label: 'ECMWF IFS 025',
    short: 'ECMWF',
    resolution: '0.25° 网格（约 25 km）',
    role: '主数据源',
  },
  gfs_seamless: {
    label: 'GFS',
    short: 'GFS',
    resolution: '0.25° 网格（约 25 km）',
    role: '备用数据源',
  },
};

/** 光路采样距离（km），覆盖低云、中云、高云的切线透光走廊。 */
export const RAY_DISTANCES_KM = [0, 35, 85, 150, 225, 310, 395];

/** 地形采样距离（km），含观测点自身。 */
export const TERRAIN_DISTANCES_KM = [0.5, 1.5, 3, 5, 8, 12, 17, 23, 30, 40, 50];

const SITE_VARS = [
  'cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high',
  'visibility', 'relative_humidity_2m',
  'precipitation', 'surface_pressure', 'temperature_2m', 'wind_speed_10m',
];
const RAY_VARS = ['cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'precipitation'];

const AOD_FALLBACK = 0.15;
const CACHE_TTL_MS = 20 * 60 * 1000;
/** SWR 最长可用旧缓存：超过 24 小时视为过期，重新等待网络。 */
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10000;
/** 单模型请求超时：某一家卡住时，其余模型按时出分。 */
const MODEL_TIMEOUT_MS = 7000;
/** 首屏最多等 AOD 这么久；超时先出结果，AOD 到了再静默更新。 */
const AOD_FIRST_PAINT_MS = 1200;
/** AOD 最长等待时间。 */
const AOD_MAX_WAIT_MS = 5000;
const LS_KEY = 'afterglow.site-cache.v4';
const LS_MAX_ENTRIES = 16;

const cache = new Map();
/** 每个地点的请求序列号与当前内部控制器：新请求作废旧请求。 */
const requestSeq = new Map();
const activeCtrl = new Map();

/** 球面大圆反算：从起点沿方位角走 d 公里的终点。 */
export function destinationPoint(lat, lon, azimuthDeg, distanceKm) {
  const R = 6371.0;
  const brng = azimuthDeg * Math.PI / 180;
  const lat1 = lat * Math.PI / 180;
  const lon1 = lon * Math.PI / 180;
  const d = distanceKm / R;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng),
  );
  const lon2 = lon1 + Math.atan2(
    Math.sin(brng) * Math.sin(d) * Math.cos(lat1),
    Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
  );
  return [lat2 * 180 / Math.PI, ((lon2 * 180 / Math.PI) + 540) % 360 - 180];
}

/** 球面距离（haversine，km）。 */
export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371.0;
  const p1 = lat1 * Math.PI / 180;
  const p2 = lat2 * Math.PI / 180;
  const dp = (lat2 - lat1) * Math.PI / 180;
  const dl = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * 带超时的 fetch。遇到 429 退避一次；其余失败把状态码带在错误对象上，
 * 调用方据此区分「限流」与「断网」。
 */
async function fetchJson(url, { timeoutMs = TIMEOUT_MS, signal } = {}) {
  const attempt = async (ctrlSignal, ms) => {
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort(ctrlSignal.reason);
    if (ctrlSignal) {
      if (ctrlSignal.aborted) throw new DOMException('已取消', 'AbortError');
      ctrlSignal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => ctrl.abort(new Error('超时')), ms);
    try {
      const resp = await fetch(url, { signal: ctrl.signal });
      if (!resp.ok) {
        const err = new Error(`HTTP ${resp.status}`);
        err.status = resp.status;
        throw err;
      }
      return await resp.json();
    } catch (err) {
      if (err.status === 429) err.rateLimited = true;
      throw err;
    } finally {
      clearTimeout(timer);
      if (ctrlSignal) ctrlSignal.removeEventListener('abort', onAbort);
    }
  };
  try {
    return await attempt(signal, timeoutMs);
  } catch (err) {
    if (!err.rateLimited || signal?.aborted) throw err;
    await new Promise((r) => setTimeout(r, 1500));
    return attempt(signal, timeoutMs);
  }
}

function multiCoordUrl(base, coords, params) {
  const u = new URL(base);
  u.searchParams.set('latitude', coords.map((c) => c[0].toFixed(5)).join(','));
  u.searchParams.set('longitude', coords.map((c) => c[1].toFixed(5)).join(','));
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

function siteUrl(lat, lon, models = [PRIMARY_MODEL]) {
  const u = new URL(FORECAST_URL);
  u.searchParams.set('latitude', lat.toFixed(5));
  u.searchParams.set('longitude', lon.toFixed(5));
  // 观测点用当地时区请求，是为了拿到 utc_offset_seconds
  u.searchParams.set('timezone', 'auto');
  u.searchParams.set('forecast_days', '3');
  // 实况接口：温度/湿度/风速优先用 current，而不是模型逐小时值
  u.searchParams.set('current', 'temperature_2m,relative_humidity_2m,wind_speed_10m');
  u.searchParams.set('hourly', SITE_VARS.join(','));
  u.searchParams.set('models', models.join(','));
  return u.toString();
}

function rayUrl(coords, models = [PRIMARY_MODEL]) {
  // 光路点统一用 GMT，保证所有点的时间轴下标一致
  return multiCoordUrl(FORECAST_URL, coords, {
    timezone: 'GMT',
    forecast_days: '3',
    hourly: RAY_VARS.join(','),
    models: models.join(','),
  });
}

/** 把单模型响应里的数组按统一时间轴对齐；时间轴不一致时按时间戳映射。 */
function alignToAxis(axis, sample, baseVar) {
  const arr = sample?.hourly?.[baseVar];
  if (!Array.isArray(arr)) return null;
  const times = sample.hourly.time;
  if (Array.isArray(times) && times.length === axis.length
    && times.every((t, i) => t === axis[i])) {
    return arr;
  }
  if (Array.isArray(times)) {
    const byTime = new Map();
    for (let i = 0; i < times.length; i++) byTime.set(times[i], arr[i]);
    return axis.map((t) => (byTime.has(t) ? byTime.get(t) : null));
  }
  return null;
}

/** 合并多套独立请求的观测点响应为原 hourly[var_model] 结构。 */
function mergeSiteModels(parts) {
  const base = parts[0]?.data;
  const axis = base?.hourly?.time;
  if (!Array.isArray(axis)) throw new Error('气象接口没有返回逐小时数据');
  const merged = {
    latitude: base.latitude ?? null,
    longitude: base.longitude ?? null,
    utc_offset_seconds: base.utc_offset_seconds,
    timezone: base.timezone ?? 'GMT',
    elevation: base.elevation ?? null,
    current: {},
    hourly: { time: [...axis] },
  };
  for (const { model, data } of parts) {
    if (typeof merged.utc_offset_seconds !== 'number' && typeof data.utc_offset_seconds === 'number') {
      merged.utc_offset_seconds = data.utc_offset_seconds;
    }
    if (merged.elevation == null && data.elevation != null) merged.elevation = data.elevation;
    if (data.current && typeof data.current === 'object') {
      for (const [k, v] of Object.entries(data.current)) {
        if (merged.current[k] == null && typeof v === 'number' && Number.isFinite(v)) {
          merged.current[k] = v;
        }
      }
    }
    const hourly = data.hourly || {};
    for (const [key, val] of Object.entries(hourly)) {
      if (key === 'time' || !Array.isArray(val)) continue;
      merged.hourly[`${key}_${model}`] = alignToAxis(axis, data, key);
    }
  }
  return merged;
}

/** 合并多套独立请求的光路多坐标响应，保留每份响应自己的模型后缀。 */
function mergeRayModels(parts, coords) {
  let axis = null;
  for (const { data } of parts) {
    const first = Array.isArray(data) ? data[0] : null;
    if (Array.isArray(first?.hourly?.time)) { axis = first.hourly.time; break; }
  }
  if (!axis) return [];
  const out = [];
  for (let i = 0; i < coords.length; i++) {
    const row = {
      latitude: coords[i][0],
      longitude: coords[i][1],
      hourly: { time: [...axis] },
    };
    for (const { model, data } of parts) {
      const item = Array.isArray(data) ? data[i] : null;
      if (!item?.hourly) continue;
      if (item.latitude != null) row.latitude = item.latitude;
      if (item.longitude != null) row.longitude = item.longitude;
      for (const [key, val] of Object.entries(item.hourly)) {
        if (key === 'time' || !Array.isArray(val)) continue;
        row.hourly[`${key}_${model}`] = alignToAxis(axis, item, key);
      }
    }
    out.push(row);
  }
  return out;
}

function aodUrl(lat, lon) {
  const u = new URL(AIR_URL);
  u.searchParams.set('latitude', lat.toFixed(5));
  u.searchParams.set('longitude', lon.toFixed(5));
  u.searchParams.set('timezone', 'GMT');
  u.searchParams.set('forecast_days', '3');
  u.searchParams.set('hourly', 'aerosol_optical_depth,pm2_5,european_aqi,us_aqi');
  return u.toString();
}

function valueAt(sample, baseVar, model, timeIndex) {
  if (!sample || !sample.hourly) return null;
  const h = sample.hourly;
  const arr = h[`${baseVar}_${model}`] || h[baseVar];
  if (!Array.isArray(arr)) return null;
  const v = arr[timeIndex];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** 取单一数据源在某个时刻的字段值；不跨模型平均。 */
function sourceValue(sample, baseVar, model, timeIndex) {
  return valueAt(sample, baseVar, model, timeIndex);
}

/** 在方位角表里按容差找最近下标，避免浮点误差让整条光路被静默丢弃。 */
export function findAzimuthIndex(azimuths, azimuthDeg, toleranceDeg = 0.01) {
  let best = -1;
  let bestDiff = Infinity;
  for (let i = 0; i < azimuths.length; i++) {
    const diff = Math.abs(azimuths[i] - azimuthDeg);
    if (diff < bestDiff) { bestDiff = diff; best = i; }
  }
  return bestDiff <= toleranceDeg ? best : -1;
}

function gmtIndex(sample, whenUtc) {
  const times = sample?.hourly?.time;
  if (!Array.isArray(times)) return -1;
  const key = whenUtc.toISOString().slice(0, 13) + ':00';
  return times.indexOf(key);
}

/** 高处俯瞰的地平线俯角（度，负值）。 */
export function dipAngleDeg(elevationM) {
  const e = Math.max(0, elevationM);
  if (e <= 0) return 0;
  const rEff = 6371.0 * 1000 * 1.17;
  return -Math.acos(rEff / (rEff + e)) * 180 / Math.PI;
}

/**
 * 由气溶胶光学厚度与湿度估算水平能见度（km）。
 *
 * 消光系数 β = AOD / H，气溶胶层标高 H 随湿度吸湿增长；
 * 能见度按 Koschmieder 关系 V = 3.912 / β，并受瑞利散射上限约束。
 */
export function visibilityFromAod(aod550, relativeHumidity) {
  const rh = Math.max(0, Math.min(1, relativeHumidity ?? 0.5));
  // 吸湿增长：相对湿度越高，气溶胶粒径与消光系数越大，能见度越低。
  // 旧版把增长因子乘在分母（气层厚度）上，方向反了——高湿反而看得更远。
  const hygroscopicGrowth = 1 + 1.8 * Math.max(0, rh - 0.4);
  const layerKm = 1.0;
  const betaAerosol = Math.max(0, aod550) * hygroscopicGrowth / layerKm;
  const betaRayleigh = 0.0116;
  const vis = 3.912 / (betaAerosol + betaRayleigh);
  return Math.max(0.2, Math.min(80, vis));
}

/**
 * 当前天气的中文描述，只使用主数据源（或本次实际使用的备用源）。
 * 云量 > 80% 阴，50%~80% 多云，20%~50% 少云，< 20% 晴。
 */
export function weatherTextForModel(sample, timeIndex, model = PRIMARY_MODEL) {
  const cloud = valueAt(sample, 'cloud_cover', model, timeIndex);
  const rain = valueAt(sample, 'precipitation', model, timeIndex) ?? 0;
  if (cloud === null) return null;
  if (rain >= 0.5) return '雨';
  if (rain > 0.05) return '零星小雨';
  if (cloud > 80) return '阴';
  if (cloud > 50) return '多云';
  if (cloud > 20) return '少云';
  return '晴';
}

// ------------------------------------------------------------------ 缓存

function cacheKey(lat, lon, now) {
  return `${lat.toFixed(3)},${lon.toFixed(3)}|${Math.floor(now.getTime() / 3600e3)}`;
}

/** 与 cacheKey 同维度、但不含小时的稳定键：用于取 SWR 旧值（上一小时也算命中）。 */
function siteCacheKey(lat, lon) {
  return `${lat.toFixed(3)},${lon.toFixed(3)}`;
}

function readLocal(key) {
  try {
    const all = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    const hit = all[key];
    if (!hit) return null;
    const age = Date.now() - hit.at;
    if (age > CACHE_MAX_AGE_MS) {
      delete all[key];
      localStorage.setItem(LS_KEY, JSON.stringify(all));
      return null;
    }
    return hit.bundle;
  } catch {
    return null;
  }
}

function removeLocal(key) {
  try {
    const all = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    if (Object.prototype.hasOwnProperty.call(all, key)) {
      delete all[key];
      localStorage.setItem(LS_KEY, JSON.stringify(all));
    }
  } catch {
    /* 存储已满或被禁用：只留内存缓存 */
  }
}

function writeLocal(key, bundle) {
  try {
    const all = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    all[key] = { at: Date.now(), bundle };
    const keys = Object.keys(all).sort((a, b) => all[a].at - all[b].at);
    while (keys.length > LS_MAX_ENTRIES) delete all[keys.shift()];
    localStorage.setItem(LS_KEY, JSON.stringify(all));
  } catch {
    /* 存储已满或被禁用：只留内存缓存 */
  }
}

/** 清空内存与本地缓存。 */
export function clearCache() {
  cache.clear();
  for (const c of activeCtrl.values()) { try { c.abort(); } catch { /* 忽略 */ } }
  activeCtrl.clear();
  requestSeq.clear();
  try { localStorage.removeItem(LS_KEY); } catch { /* 忽略 */ }
}

/** 从内存 / localStorage 找该地点最近的已完整缓存（含上一小时的旧值，供 SWR 秒出）。 */
function findSiteCache(latitude, longitude, now) {
  const prefix = `${siteCacheKey(latitude, longitude)}|`;
  let best = null;
  for (const [k, v] of cache) {
    if (!k.startsWith(prefix)) continue;
    if (v.bundle?.aodPending) continue;
    if (!best || v.at > best.at) best = { key: k, at: v.at, bundle: v.bundle };
  }
  // localStorage：扫描该地点 24h 内的全部小时条目（刷新页面后仍能秒出旧缓存，不再只查当前与上一小时）
  try {
    const all = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    for (const k of Object.keys(all)) {
      if (!k.startsWith(prefix)) continue;
      const entry = all[k];
      if (!entry || !entry.bundle || entry.bundle.aodPending) continue;
      const at = Number(entry.at) || 0;
      if (!best || at > best.at) best = { key: k, at, bundle: entry.bundle };
    }
  } catch { /* 忽略 */ }
  return best;
}

/**
 * 拉取一个地点的完整数据包（SWR：新鲜命中直接返回；旧缓存秒出 + 后台静默刷新）。
 *
 * 同一地点的旧请求会被 AbortController 中止，且序列号保证晚到的旧响应写不进缓存。
 *
 * @param {Object} opts
 * @param {number} opts.latitude
 * @param {number} opts.longitude
 * @param {number[]} opts.azimuths 需要采样的光路方位角（朝霞向东、晚霞向西）
 * @param {Date} opts.now
 * @param {AbortSignal} [opts.signal]
 * @param {boolean} [opts.force] 跳过缓存
 * @returns {Promise<Object>} 数据包，含 `aodReady` Promise（真实 AOD 到位后兑现）
 */
export async function fetchSiteBundle({ latitude, longitude, azimuths, now, signal, force = false }) {
  const key = cacheKey(latitude, longitude, now);
  const siteKey = siteCacheKey(latitude, longitude);

  // ---- 请求防竞态：同一地点只留最新请求
  const seq = (requestSeq.get(siteKey) || 0) + 1;
  requestSeq.set(siteKey, seq);
  const prevCtrl = activeCtrl.get(siteKey);
  if (prevCtrl) { try { prevCtrl.abort(); } catch { /* 忽略 */ } }
  const ctrl = new AbortController();
  activeCtrl.set(siteKey, ctrl);
  const onAbort = () => ctrl.abort(signal.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const cleanup = () => {
    if (signal) signal.removeEventListener('abort', onAbort);
    if (activeCtrl.get(siteKey) === ctrl) activeCtrl.delete(siteKey);
  };

  let staleHit = null;
  if (!force) {
    const hit = cache.get(key);
    // aodPending 的缓存不直接用：它锁死了 AOD=fallback 状态 20 分钟，
    // 后续每次命中都不会重试补拉。改成重新请求一次（AOD 到位后写回的缓存才是完整的）。
    if (hit && !hit.bundle?.aodPending) {
      const age = Date.now() - hit.at;
      if (age < CACHE_TTL_MS) {
        cleanup();
        return { ...hit.bundle, fromCache: true };
      }
      if (age < CACHE_MAX_AGE_MS) staleHit = { ...hit.bundle };
    }
    if (hit?.bundle?.aodPending) cache.delete(key);
    if (!staleHit) {
      const found = findSiteCache(latitude, longitude, now);
      if (found) {
        const age = Date.now() - found.at;
        // 刷新页面后 localStorage 命中且仍在 20 分钟新鲜期内：直接秒出，不再打网
        if (age < CACHE_TTL_MS && !found.bundle?.aodPending) {
          cleanup();
          return { ...found.bundle, fromCache: true, aodReady: Promise.resolve(true) };
        }
        if (age < CACHE_MAX_AGE_MS) staleHit = { ...found.bundle };
      }
    }
  }

  const network = async () => {
    const azList = [...new Set(azimuths.filter(Number.isFinite))];
    const rayCoords = [];
    for (const az of azList) {
      for (const d of RAY_DISTANCES_KM.slice(1)) {
        rayCoords.push(destinationPoint(latitude, longitude, az, d));
      }
    }
    const terrainCoords = [[latitude, longitude]];
    for (const az of azList) {
      for (const d of TERRAIN_DISTANCES_KM) {
        terrainCoords.push(destinationPoint(latitude, longitude, az, d));
      }
    }

    const terrainP = fetchJson(multiCoordUrl(ELEVATION_URL, terrainCoords, {}), { signal: ctrl.signal })
      .catch(() => null);
    const aodP = fetchJson(aodUrl(latitude, longitude), { timeoutMs: AOD_MAX_WAIT_MS, signal: ctrl.signal })
      .catch(() => null);

    // 主数据源：ECMWF IFS 025。观测点与光路都取同一源、同一时刻；
    // 只有主源失败时才单独请求备用 GFS，绝不混合两个源的数据。
    const fetchOneModel = async (model) => {
      const [siteRes, rayRes] = await Promise.all([
        fetchJson(siteUrl(latitude, longitude, [model]), {
          signal: ctrl.signal, timeoutMs: MODEL_TIMEOUT_MS,
        }),
        rayCoords.length
          ? fetchJson(rayUrl(rayCoords, [model]), {
            signal: ctrl.signal, timeoutMs: MODEL_TIMEOUT_MS,
          })
          : Promise.resolve([]),
      ]);
      if (typeof siteRes?.utc_offset_seconds !== 'number' || !Array.isArray(siteRes?.hourly?.time)) {
        throw new Error(`${MODEL_LABELS[model]} 没有返回逐小时数据`);
      }
      const h = siteRes?.hourly || {};
      if (!Array.isArray(h.cloud_cover_low) || !Array.isArray(h.cloud_cover_mid) || !Array.isArray(h.cloud_cover_high)) {
        throw new Error(`${MODEL_LABELS[model]} 缺少分层云量字段`);
      }
      if (rayCoords.length && !Array.isArray(rayRes)) {
        throw new Error(`${MODEL_LABELS[model]} 没有返回光路数据`);
      }
      return { model, site: siteRes, ray: rayRes };
    };

    const modelP = (async () => {
      let primaryError = null;
      try {
        const primary = await fetchOneModel(PRIMARY_MODEL);
        return { ...primary, isBackup: false, primaryError: null };
      } catch (err) {
        if (ctrl.signal.aborted) throw err;
        primaryError = err;
      }
      try {
        const backup = await fetchOneModel(BACKUP_MODEL);
        return { ...backup, isBackup: true, primaryError };
      } catch (err) {
        if (ctrl.signal.aborted) throw err;
        const msg = primaryError?.message || err?.message || '未知错误';
        throw new Error(`主数据源 ECMWF 与备用 GFS 都不可用（${msg}）`);
      }
    })();

    const [modelResult, terrain, aq] = await Promise.all([
      modelP, terrainP,
      Promise.race([aodP, new Promise((r) => setTimeout(() => r(null), AOD_FIRST_PAINT_MS))]),
    ]);

    if (ctrl.signal.aborted) {
      const err = new Error('已取消');
      err.name = 'AbortError';
      throw err;
    }
    const { model, site: siteRes, ray: rayRes, isBackup, primaryError } = modelResult;

    const site = mergeSiteModels([{ model, data: siteRes }]);
    const ray = rayCoords.length
      ? mergeRayModels([{ model, data: rayRes }], rayCoords)
      : [];
    if (typeof site?.utc_offset_seconds !== 'number' || !Array.isArray(site?.hourly?.time)) {
      throw new Error('气象接口没有返回逐小时数据');
    }

    const bundle = {
      latitude, longitude,
      utcOffsetHours: site.utc_offset_seconds / 3600,
      timezone: typeof site.timezone === 'string' ? site.timezone : null,
      azimuths: azList,
      site,
      rays: Array.isArray(ray) ? ray : [],
      terrain,
      terrainCoords,
      aq,
      sourceModel: model,
      sourceLabel: MODEL_LABELS[model],
      isBackup: !!isBackup,
      primaryFailure: primaryError ? String(primaryError.message || primaryError) : null,
      availableModels: [model],
      failedModels: isBackup ? [PRIMARY_MODEL] : [],
      aodPending: !aq,
      fromCache: false,
      fetchedAt: Date.now(),
    };
    /** 真实 AOD 到位后兑现；首屏等不及时先按缺省值出结果，再静默替换并写回缓存。 */
    bundle.aodReady = aq
      ? Promise.resolve(true)
      : aodP.then((v) => {
        bundle.aq = v;
        bundle.aodPending = false;
        const hit = cache.get(key);
        if (hit && requestSeq.get(siteKey) === seq) {
          hit.bundle.aq = v;
          hit.bundle.aodPending = false;
          writeLocal(key, hit.bundle);
        }
        return !!v;
      });

    // 旧请求晚到：绝不覆盖新数据
    if (requestSeq.get(siteKey) === seq) {
      cache.set(key, { at: Date.now(), bundle });
      if (!bundle.aodPending) writeLocal(key, bundle);
    }
    return bundle;
  };

  if (staleHit) {
    // 断网时不再发起后台刷新，避免控制台刷出无意义的网络失败；联网后再做 SWR 静默更新
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      cleanup();
      return { ...staleHit, fromCache: true, aodReady: Promise.resolve(true) };
    }
    // 秒出旧缓存；后台静默刷新，并把刷新结果通过 refreshPromise 交给界面更新。
    const refreshPromise = network();
    refreshPromise.catch(() => {}).finally(() => {
      if (activeCtrl.get(siteKey) === ctrl) activeCtrl.delete(siteKey);
      if (signal) signal.removeEventListener('abort', onAbort);
    });
    return {
      ...staleHit,
      fromCache: true,
      aodReady: Promise.resolve(true),
      refreshPromise: refreshPromise.catch(() => null),
    };
  }

  try {
    return await network();
  } finally {
    cleanup();
  }
}

/**
 * 从数据包导出某个时段的站点数据（光路、地形、AOD 都按该时段的方位角与时刻取）。
 */
export function deriveSite(bundle, { azimuthDeg, whenUtc, nowUtc }) {
  const { site, rays, terrain, terrainCoords, azimuths, utcOffsetHours } = bundle;
  const timeZone = typeof bundle.timezone === 'string' ? bundle.timezone : null;
  const sourceModel = bundle.sourceModel && bundle.site?.hourly?.[`cloud_cover_low_${bundle.sourceModel}`]
    ? bundle.sourceModel
    : PRIMARY_MODEL;
  const sourceLabel = MODEL_LABELS[sourceModel] || sourceModel;
  const warnings = [];
  if (bundle.isBackup) {
    const why = bundle.primaryFailure ? `（${bundle.primaryFailure}）` : '';
    warnings.push(`ECMWF 主数据源不可用${why}，本时段全部使用备用 GFS 数据，仅供参考`);
  }

  // 观测点的时间轴是地点当地时间（按 IANA 时区随夏令时变化），光路点与 AOD 是 GMT
  const pad = (n) => String(n).padStart(2, '0');
  const hourStamp = (d) => {
    const p = localParts(d, timeZone);
    if (p) return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:00`;
    const local = new Date(d.getTime() + utcOffsetHours * 3600e3);
    return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-`
      + `${pad(local.getUTCDate())}T${pad(local.getUTCHours())}:00`;
  };
  const localStamp = hourStamp(whenUtc);
  const timeIndex = site.hourly.time.indexOf(localStamp);
  const gmtStamp = whenUtc.toISOString().slice(0, 13) + ':00';
  const aqIndex = bundle.aq?.hourly?.time?.indexOf(gmtStamp) ?? -1;

  const azIndex = findAzimuthIndex(azimuths, azimuthDeg);
  const nRay = RAY_DISTANCES_KM.length - 1;
  const siteLat = site.latitude ?? bundle.latitude;
  const siteLon = site.longitude ?? bundle.longitude;

  const points = [{
    lat: siteLat, lon: siteLon, distanceKm: 0, sample: site,
  }];
  const raySamples = [];
  if (azIndex < 0 && rays.length > 0) {
    warnings.push('光路采样方位角与当前事件不匹配，上游云量未纳入');
  } else if (rays.length !== azimuths.length * nRay) {
    warnings.push('上游光路采样不完整，仅按观测点云量估算');
  }
  if (azIndex >= 0 && rays.length === azimuths.length * nRay) {
    for (let i = 0; i < nRay; i++) {
      const s = rays[azIndex * nRay + i];
      raySamples.push({
        lat: s.latitude, lon: s.longitude, sample: s,
        distanceKm: haversineKm(siteLat, siteLon, s.latitude, s.longitude),
      });
    }
    raySamples.sort((a, b) => a.distanceKm - b.distanceKm);
    points.push(...raySamples);
  }

  // ---- 地形仰角
  let horizonDeg = 0;
  let blockingDistanceKm = null;
  let originElevationM = site.elevation ?? 0;
  // 每个方位角在 terrainCoords 里占 TERRAIN_DISTANCES_KM.length 个点（下标 0 是观测点本身）。
  // 旧版 +1 让第二个方位角整体错位 1 格、末位越界 undefined。
  const nTerrain = TERRAIN_DISTANCES_KM.length;
  const elev = terrain?.elevation;
  if (!Array.isArray(elev) || elev.length !== terrainCoords.length) {
    warnings.push('地形高程未取到，地平线按平地估算');
  }
  if (Array.isArray(elev) && elev.length === terrainCoords.length) {
    originElevationM = elev[0] ?? originElevationM;
    horizonDeg = dipAngleDeg(originElevationM);
    const R_EFF = 6371.0 * 1000 * 1.17;
    const base = azIndex >= 0 ? azIndex * nTerrain + 1 : 1;
    for (let i = 0; i < TERRAIN_DISTANCES_KM.length; i++) {
      const e = elev[base + i];
      if (e === null || e === undefined) continue;
      const d = TERRAIN_DISTANCES_KM[i];
      const drop = (d * 1000) ** 2 / (2 * R_EFF);
      const alpha = Math.atan2(e - originElevationM - drop, d * 1000) * 180 / Math.PI;
      if (alpha > horizonDeg) {
        horizonDeg = alpha;
        blockingDistanceKm = d;
      }
    }
  }

  // ---- 气溶胶
  let aod = AOD_FALLBACK;
  let aodSource = 'fallback';
  const aodArr = bundle.aq?.hourly?.aerosol_optical_depth;
  if (Array.isArray(aodArr) && aqIndex >= 0 && typeof aodArr[aqIndex] === 'number') {
    aod = aodArr[aqIndex];
    aodSource = 'cams';
  }
  // 微气候（当前小时）的能见度要用当前小时的 AOD，不能拿事件时刻的 aod
  // 配当前湿度（审计 #20：两套时间混用，能见度与 AQI 口径不一致）。
  const gmtNowKey = nowUtc.toISOString().slice(0, 13) + ':00';
  const aqCi = bundle.aq?.hourly?.time?.indexOf(gmtNowKey) ?? -1;
  let aodNow = AOD_FALLBACK;
  if (Array.isArray(aodArr) && aqCi >= 0 && typeof aodArr[aqCi] === 'number') {
    aodNow = aodArr[aqCi];
  } else if (aodSource === 'cams') {
    aodNow = aod;
  }

  // ---- 当前小时的微气候
  const nowKey = hourStamp(nowUtc);
  const nowIndex = site.hourly.time.indexOf(nowKey);
  const ci = nowIndex >= 0 ? nowIndex : timeIndex;
  const cur = site.current || {};
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const curTemp = num(cur.temperature_2m);
  const curHumidity = num(cur.relative_humidity_2m);
  const curWindKmh = num(cur.wind_speed_10m);
  const humidity = curHumidity ?? sourceValue(site, 'relative_humidity_2m', sourceModel, ci);
  const modelVisibilityM = sourceValue(site, 'visibility', sourceModel, ci);
  // AQI 用美国 EPA 指数（us_aqi），欧洲指数（european_aqi）的 44 不能标成「中等」。
  const aqNow = bundle.aq?.hourly?.us_aqi;
  const pmNow = bundle.aq?.hourly?.pm2_5;
  // AQI 与微气候的其它字段都取「当前小时」；AQ 时间轴是 GMT，用 GMT 当前小时索引。
  const estimatedVisibilityKm = visibilityFromAod(aodNow, humidity === null ? null : humidity / 100);
  const climate = {
    temperatureC: curTemp ?? sourceValue(site, 'temperature_2m', sourceModel, ci),
    weatherText: weatherTextForModel(site, ci, sourceModel),
    humidity,
    windSpeedMs: (() => {
      const v = curWindKmh ?? sourceValue(site, 'wind_speed_10m', sourceModel, ci);
      return v === null ? null : v / 3.6;
    })(),
    visibilityKm: modelVisibilityM !== null ? modelVisibilityM / 1000 : estimatedVisibilityKm,
    visibilitySource: modelVisibilityM !== null ? 'model' : 'aod-estimate',
    gfsVisibilityM: modelVisibilityM,
    aqi: Array.isArray(aqNow) && aqCi >= 0 && typeof aqNow[aqCi] === 'number' ? aqNow[aqCi] : null,
    pm25: Array.isArray(pmNow) && aqCi >= 0 && typeof pmNow[aqCi] === 'number' ? pmNow[aqCi] : null,
  };

  // ---- 当前使用的单一数据源的光路点
  const modelPoints = {};
  let missingPoints = 0;
  {
    let anyCloud = false;
    const model = sourceModel;
    const pts = points.map((p) => {
      const idx = p.sample === site ? timeIndex : gmtIndex(p.sample, whenUtc);
      const cl = idx >= 0 ? valueAt(p.sample, 'cloud_cover_low', model, idx) : null;
      const cm = idx >= 0 ? valueAt(p.sample, 'cloud_cover_mid', model, idx) : null;
      const ch = idx >= 0 ? valueAt(p.sample, 'cloud_cover_high', model, idx) : null;
      if (cl !== null || cm !== null || ch !== null) anyCloud = true;
      // 缺测点不能当 0（无云透光）：缺的层按满云保守代入，并明确标记降级。
      const degraded = cl === null || cm === null || ch === null;
      if (degraded) missingPoints += 1;
      const pct = (v) => Math.max(0, Math.min(1, (v ?? 100) / 100));
      return {
        distanceKm: p.distanceKm,
        cloudLow: pct(cl),
        cloudMid: pct(cm),
        cloudHigh: pct(ch),
        precipitationMm: (idx >= 0 ? valueAt(p.sample, 'precipitation', model, idx) : null) ?? 0,
        degraded,
      };
    });
    modelPoints[model] = anyCloud ? pts : null;
    if (!anyCloud) {
      warnings.push(`${sourceLabel} 未返回可用的光路云量`);
    } else if (missingPoints > 0) {
      warnings.push(`${sourceLabel} 有 ${missingPoints} 个光路点云量缺测，已按满云保守估计`);
    }
  }
  const availableModels = modelPoints[sourceModel] ? [sourceModel] : [];
  const unavailableModels = modelPoints[sourceModel] ? [] : [sourceModel];
  const totalPoints = points.length;
  const cloudCoverage = modelPoints[sourceModel]
    ? Math.max(0, Math.min(1, 1 - missingPoints / Math.max(1, totalPoints)))
    : 0;
  const terrainAvailable = Array.isArray(elev) && elev.length === terrainCoords.length;
  if (aodSource !== 'cams') {
    warnings.push(bundle.aodPending
      ? '气溶胶数据仍在加载，当前按典型 AOD 0.15 估算，颜色与能见度参考性下降'
      : '气溶胶数据未取到，当前按典型 AOD 0.15 估算，颜色与能见度参考性下降');
  }

  return {
    latitude: bundle.latitude,
    longitude: bundle.longitude,
    utcOffsetHours,
    timeZone,
    timeIndex,
    sourceModel,
    sourceLabel,
    sourceShortLabel: MODEL_SHORT_LABELS[sourceModel] || sourceModel,
    sourceResolution: SOURCE_INFO[sourceModel]?.resolution || '',
    isBackup: !!bundle.isBackup,
    primaryFailure: bundle.primaryFailure || null,
    elevationM: site.elevation ?? originElevationM,
    originElevationM,
    horizonDeg,
    dipDeg: dipAngleDeg(originElevationM),
    blockingDistanceKm,
    terrainAvailable,
    aod,
    aodSource,
    aodPending: bundle.aodPending,
    pressureHpa: valueAt(site, 'surface_pressure', sourceModel, timeIndex),
    climate,
    modelPoints,
    availableModels,
    unavailableModels,
    dataQuality: {
      cloudCoverage,
      missingPoints,
      totalPoints,
      aodAvailable: aodSource === 'cams',
      terrainAvailable,
      isBackup: !!bundle.isBackup,
    },
    warnings,
    fromCache: !!bundle.fromCache,
    fetchedAt: bundle.fetchedAt || Date.now(),
    refreshPromise: bundle.refreshPromise || null,
  };
}

/** 对单个模型跑光路积分；该模型无数据时返回 null。 */
export function raymarchForModel(model, site, sunElevationDeg, eventKind = 'sunset') {
  const pts = site.modelPoints?.[model];
  if (!pts) return null;
  return raymarch(sunElevationDeg, pts, site.horizonDeg, site.originElevationM, { eventKind });
}
