/**
 * NASA GIBS 静止卫星红外云图图层（MapLibre GL JS raster source + raster layer）。
 *
 * 实测结论（Stage 1 探针，2026-12-13）
 * -----------------------------------
 * - 亚太：Himawari_AHI_Band13_Clean_Infrared  可用
 * - 美洲：GOES-East / GOES-West _ABI_Band13_Clean_Infrared  可用
 * - 欧洲/非洲：**没有**实时静止卫星层（Meteosat/MSG/SEVIRI 不可用），
 *   明确提示暂不支持，绝不硬拉空瓦片
 * - 瓦片矩阵 GoogleMapsCompatible_Level6：z ≤ 6 有效，z ≥ 7 返 400
 *   → raster source 的 `maxzoom: 6`（MapLibre 在 z>6 自动拿 z6 瓦片拉伸，
 *     不会越界请求 z7）
 *
 *   2026-12-14 08:45 复测：z6 抽查 y16/x9、y32/x19、y16/x10、y32/x20、y40/x19
 *   五张全部 HTTP 200（35~117 KB，内容不透明）；z7（y64/x39）才真的 400。
 *   旧值 5 会让地图在 z6 以上拿 z5 瓦片硬拉伸，边缘锯齿加模糊。
 *
 * 时间戳
 * ------
 * GIBS 的 `default` 时间段是「最近可用」，但实时层有延迟。
 * 这里先读 Capabilities 的 layer-time-actual 拿到真实成像时刻，
 * 拿不到再按「今天 → 昨天」探测，**绝不硬编码会 404 的死日期**。
 *
 * 默认关闭，按需开关加载，不影响首屏速度。
 */

/** GIBS WMTS 基础路径。 */
const GIBS_BASE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';

/** Capabilities 文档。 */
const CAPABILITIES_URL = `${GIBS_BASE}/1.0.0/WMTSCapabilities.xml`;

/** 瓦片矩阵集。 */
const TILE_MATRIX_SET = 'GoogleMapsCompatible_Level6';

/**
 * 图层定义：按经度选卫星。
 *
 * `latLimit` 是有效数据纬度上限（度，绝对值）。静止卫星挂在赤道上空，
 * 看不到两极；GIBS 把圆盘重投影到 Web Mercator 后高纬度纵向拉伸，
 * 所以是个纵向蛋形——**这是数据特性，不是 bug**。
 *
 * 实测（2026-12-14 08:45，Himawari-9 z5 沿 140.7°E）：
 *   y=26（南纬约 66°）满数据 / y=28（约 76°）残缺 / y=30、31（> 80°）全透明
 */
export const LAYERS = {
  himawari: {
    id: 'Himawari_AHI_Band13_Clean_Infrared',
    label: 'Himawari-9',
    // 覆盖范围：印度洋—西太平洋（含东亚、东南亚、澳洲）。
    // 经度统一归一化到 [-180,180] 后再判断，避免跨日界线（lon>180）误判。
    covers: (lon) => lon >= 60 && lon <= 180 || lon >= -180 && lon < -160,
    lonRange: [60, 180],
    latLimit: 76,
  },
  goesEast: {
    id: 'GOES-East_ABI_Band13_Clean_Infrared',
    label: 'GOES-East',
    covers: (lon) => lon >= -100 && lon < -55,
    lonRange: [-100, -55],
    latLimit: 76,
  },
  goesWest: {
    id: 'GOES-West_ABI_Band13_Clean_Infrared',
    label: 'GOES-West',
    covers: (lon) => lon < -100 || lon >= 160,
    lonRange: [-180, -100],
    latLimit: 76,
  },
};

/** 瓦片请求超时（毫秒）。 */
const TIMEOUT_MS = 10000;

/** Capabilities 文档的独立超时（实测 9.68 秒，10 秒会卡边缘）。 */
const CAPS_TIMEOUT_MS = 25000;

/** Capabilities 缓存（毫秒）。 */
const CAPS_TTL_MS = 30 * 60 * 1000;

let capsCache = null;

/**
 * 按经度挑卫星。
 *
 * @param {number} lon 经度
 * @returns {{key, id, label}|null} 欧洲/非洲返回 null
 */
export function pickLayer(lon) {
  // 归一化到 [-180,180]：地球旋转多圈或跨日界线后 lon 可能 >180 或 <-180
  const n = ((Number(lon) + 180) % 360 + 360) % 360 - 180;
  if (!Number.isFinite(n)) return null;
  for (const [key, def] of Object.entries(LAYERS)) {
    if (def.covers(n)) return { key, ...def };
  }
  return null;
}

/** 拉 Capabilities 文档（带缓存）。 */
async function fetchCapabilities() {
  if (capsCache && Date.now() - capsCache.at < CAPS_TTL_MS) {
    return capsCache.xml;
  }
  const ctrl = new AbortController();
  // Capabilities 是一次性大文件（实测 9.68 秒才返回），缓存 6 小时；
  // 用 10 秒的瓦片超时会卡在边缘一直失败。单独给 25 秒。
  const timer = setTimeout(() => ctrl.abort(new Error('超时')), CAPS_TIMEOUT_MS);
  try {
    const resp = await fetch(CAPABILITIES_URL, { signal: ctrl.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const xml = await resp.text();
    capsCache = { at: Date.now(), xml };
    return xml;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 从 Capabilities 里读某图层的真实成像时刻。
 *
 * GIBS 在 `<ows:Metadata xlink:role="http://earthdata.nasa.gov/gibs/metadata/.../layer-time-actual">`
 * 里给出该图层当前实际可用的最新时间。
 *
 * @param {string} layerId
 * @returns {Promise<Date|null>}
 */
export async function layerTimeActual(layerId) {
  let xml;
  try {
    xml = await fetchCapabilities();
  } catch {
    return null;
  }

  // 定位到该 Layer 段
  const layerRe = new RegExp(
    `<Layer>\\s*<ows:Identifier>${layerId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
    + '</ows:Identifier>([\\s\\S]*?)</Layer>',
  );
  const m = xml.match(layerRe);
  if (!m) return null;

  const body = m[1];
  // layer-time-actual 优先，其次 layer-time-nominal
  const t = body.match(/layer-time-actual[^>]*>([^<]+)</)
    || body.match(/layer-time-nominal[^>]*>([^<]+)</);
  if (!t) return null;

  const d = new Date(t[1].trim());
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * 探测某图层某时刻的瓦片是否真能取到（HEAD 一次左上角瓦片）。
 *
 * @param {string} layerId
 * @param {Date} when
 * @returns {Promise<boolean>}
 */
async function probeTile(layerId, when) {
  const iso = when.toISOString().replace(/\.\d+Z$/, 'Z');
  const url = `${GIBS_BASE}/${layerId}/default/${iso}/${TILE_MATRIX_SET}/0/0/0.png`;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error('超时')), TIMEOUT_MS);
    const resp = await fetch(url, { method: 'HEAD', signal: ctrl.signal });
    clearTimeout(timer);
    return resp.ok;
  } catch {
    return false;
  }
}

/**
 * 解析出某图层可用的时间戳。
 *
 * 顺序：Capabilities 的 layer-time-actual → 今天 → 昨天 → 两天前。
 * 最多试 4 次，全部失败返回 null（不硬试、不死循环）。
 *
 * @param {string} layerId
 * @returns {Promise<{when: Date, source: string}|null>}
 */
export async function resolveTimestamp(layerId) {
  const actual = await layerTimeActual(layerId);
  if (actual) return { when: actual, source: 'layer-time-actual' };

  const now = new Date();
  for (let back = 0; back < 3; back++) {
    const d = new Date(now.getTime() - back * 86400e3);
    // GIBS 的 default 时间段按天取整
    d.setUTCHours(0, 0, 0, 0);
    // eslint-disable-next-line no-await-in-loop
    if (await probeTile(layerId, d)) {
      return { when: d, source: back === 0 ? 'today' : `today-${back}d` };
    }
  }
  return null;
}

/**
 * 构造 WMTS 瓦片 URL 模板（MapLibre raster source 的 `tiles` 用）。
 *
 * GIBS 的路径顺序是 `z / y / x`（TileMatrix / TileRow / TileCol），
 * MapLibre 按占位符名替换，所以 `{y}` 在前 `{x}` 在后正好对上。
 */
export function tileUrlTemplate(layerId, when) {
  const iso = when.toISOString().replace(/\.\d+Z$/, 'Z');
  return `${GIBS_BASE}/${layerId}/default/${iso}/${TILE_MATRIX_SET}/{z}/{y}/{x}.png`;
}

/**
 * MapLibre 的 source id 与 layer id（固定值，换卫星时原地重建）。
 */
const SOURCE_ID = 'gibs-satellite-src';
const LAYER_ID = 'gibs-satellite-layer';

/**
 * 创建卫星图层控制器。
 *
 * @param {Object} opts
 * @param {Object} opts.maplibregl MapLibre 命名空间（`import * as maplibregl`）
 * @param {Object} opts.map MapLibre Map 实例
 * @param {HTMLElement} opts.statusEl 状态条元素
 * @param {string} [opts.beforeId] 云图要插到谁之前（射线/标点图层 id），保证云图在它们下面
 * @returns {{enable, disable, isEnabled, refreshFor}}
 */
export function createSatelliteLayer({ maplibregl, map, statusEl, beforeId }) {
  let enabled = false;
  let currentKey = null;
  // 每次刷新递增；await 返回后若 seq 变了（用户又点了一次/关了），丢弃旧结果。
  let requestSeq = 0;
  // 上次挂载的墙钟时刻：关掉很久再开时要重新解析时间戳，否则瓦片 URL 里
  // 烧的还是几小时前那份云图（旧的 Leaflet 版 disable 会拆图层，重开必然是新的）
  let mountedAt = 0;
  // 当前已挂载的卫星与成像时刻：图层留着不拆（disable 只切 visibility），
  // 重开或盲区提示退出后要靠它把状态条恢复回来
  let lastRender = null;

  // 地图或引擎没起来：给一组空实现，调用方不用到处判空
  if (!map || !maplibregl) {
    return {
      isEnabled: () => false,
      async refreshFor() { return { ok: false, reason: 'no-map' }; },
      async enable() { return { ok: false, reason: 'no-map' }; },
      disable() {},
    };
  }

  const setStatus = (text, isError = false) => {
    if (!statusEl) return;
    statusEl.hidden = false;
    statusEl.classList.toggle('is-error', isError);
    statusEl.innerHTML = '';
    if (isError) {
      statusEl.textContent = text;
    } else {
      const span = document.createElement('span');
      span.textContent = text;
      statusEl.appendChild(span);
    }
  };

  const fmt = (d) => {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} `
      + `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
  };

  /** style 加载完才能 addSource / addLayer。 */
  const whenStyleReady = () => {
    if (map.isStyleLoaded()) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        map.off('load', done);
        map.off('style.load', done);
        resolve();
      };
      map.on('load', done);
      map.on('style.load', done);
    });
  };

  /** 拆掉云图图层与瓦片源（换卫星 / 无覆盖 / 不可用时用）。 */
  const removeRasterLayer = () => {
    if (map.getLayer(LAYER_ID)) map.removeLayer(LAYER_ID);
    if (map.getSource(SOURCE_ID)) map.removeSource(SOURCE_ID);
    currentKey = null;
    mountedAt = 0;
    lastRender = null;
  };

  /** 挂上云图图层：先拆旧的（卫星变了瓦片源也变了），再 addSource + addLayer。 */
  const mountRasterLayer = (layerId, when) => {
    if (map.getLayer(LAYER_ID)) map.removeLayer(LAYER_ID);
    if (map.getSource(SOURCE_ID)) map.removeSource(SOURCE_ID);

    // 数据源：WMTS 瓦片模板
    map.addSource(SOURCE_ID, {
      type: 'raster',
      tiles: [tileUrlTemplate(layerId, when)],
      tileSize: 256,
      // 严格 6！实测 z6 返回 HTTP 200（y16/x9、y32/x19、y16/x10、y32/x20、y40/x19
      // 五张全 200，35~117 KB），z7（y64/x39）返回 400。
      // MapLibre 在 z>6 时拿 z6 瓦片拉伸，不会越界请求 z7。
      maxzoom: 6,
      attribution: 'NASA GIBS',
    });

    map.addLayer({
      id: LAYER_ID,
      type: 'raster',
      source: SOURCE_ID,
      paint: {
        // 圆盘边界是 GIBS 重投影的物理边界（硬锯齿），不是 bug。
        // 0.7 时边缘仍偏刺眼，降到 0.62 + 300ms 淡入让边界柔和一些。
        'raster-opacity': 0.62,
        'raster-fade-duration': 300,
      },
      layout: { visibility: 'visible' },
    }, beforeId && map.getLayer(beforeId) ? beforeId : undefined);
    mountedAt = Date.now();
  };

  /** 状态条：卫星名 + 成像时间 + 覆盖范围（B17：空白时用户能分辨是盲区不是加载失败）。 */
  const renderInfo = (def, when) => {
    if (!statusEl) return;
    const lonTxt = def.lonRange
      ? `${Math.abs(def.lonRange[0])}°${def.lonRange[0] >= 0 ? 'E' : 'W'}`
        + `–${Math.abs(def.lonRange[1])}°${def.lonRange[1] >= 0 ? 'E' : 'W'}`
      : '';
    const latTxt = def.latLimit ? `，纬度过 ${def.latLimit}° 无数据` : '';

    statusEl.innerHTML = '';
    const label = document.createElement('span');
    label.textContent = `${def.label} 红外 · 成像 `;
    const time = document.createElement('time');
    time.dateTime = when.toISOString();
    time.textContent = fmt(when);
    statusEl.appendChild(label);
    statusEl.appendChild(time);
    if (lonTxt) {
      const cov = document.createElement('span');
      cov.textContent = ` · 覆盖 ${lonTxt}${latTxt}`;
      statusEl.appendChild(cov);
    }
    statusEl.classList.remove('is-error');
    statusEl.hidden = false;
  };

  return {
    isEnabled: () => enabled,

    /**
     * 按当前视野中心经度切图层。
     *
     * @param {number} lon 经度
     * @param {number} lat 纬度
     * @param {boolean} [force] true=同一颗卫星也重新解析时间戳并重挂
     * @returns {Promise<{ok: boolean, reason?: string}>}
     */
    async refreshFor(lon, lat, force = false) {
      if (!enabled) return { ok: false, reason: '未启用' };
      const seq = ++requestSeq;

      const def = pickLayer(lon);
      if (!def) {
        removeRasterLayer();
        setStatus('欧洲与非洲暂无实时静止卫星红外云图', true);
        return { ok: false, reason: 'unsupported-region' };
      }

      // B17：视野中心进了纬度盲区，明确提示而不是静默留一片空白。
      // 盲区提示要持久，不能被后面的「正在加载」/ renderInfo 覆盖：
      // 这里直接提前返回，不重新挂图层。
      const inBlindZone = Number.isFinite(lat) && def.latLimit && Math.abs(lat) > def.latLimit;
      if (inBlindZone) {
        if (lastRender) {
          mountRasterLayer(lastRender.def.id, lastRender.when);
          currentKey = lastRender.def.key;
        }
        setStatus(`该区域超出 ${def.label} 覆盖范围（纬度过 ${def.latLimit}° 无数据）`, true);
        return { ok: true, blindZone: true };
      }

      // 同一颗卫星且图层还在：不重建
      if (!force && def.key === currentKey && map.getLayer(LAYER_ID)) {
        if (lastRender) renderInfo(lastRender.def, lastRender.when);
        return { ok: true };
      }

      setStatus(`正在加载 ${def.label} 红外云图…`);
      const ts = await resolveTimestamp(def.id);
      // 等的时间可能很长（Capabilities 实测 9.68 秒），期间用户可能关了云图或换到别的卫星
      if (!enabled || seq !== requestSeq) return { ok: false, reason: 'stale' };
      if (!ts) {
        removeRasterLayer();
        setStatus(`${def.label} 云图暂不可用`, true);
        return { ok: false, reason: 'no-timestamp' };
      }

      await whenStyleReady();
      if (!enabled || seq !== requestSeq) return { ok: false, reason: 'stale' };
      // 换卫星：removeLayer 再 addLayer（瓦片源跟着变）
      mountRasterLayer(def.id, ts.when);
      currentKey = def.key;
      lastRender = { def, when: ts.when };
      renderInfo(def, ts.when);

      return { ok: true };
    },

    async enable() {
      enabled = true;
      await whenStyleReady();
      // 上次关掉只是切了 visibility，图层还在：直接放出来，不重建
      const hadLayer = !!map.getLayer(LAYER_ID);
      if (hadLayer) {
        map.setLayoutProperty(LAYER_ID, 'visibility', 'visible');
      }
      const c = map.getCenter();
      // 关了超过 15 分钟再开：云图该换了，强制重解析时间戳；
      // 刚关又开则沿用原图层，零重建
      const stale = Date.now() - mountedAt > 15 * 60 * 1000;
      return this.refreshFor(c.lng, c.lat, hadLayer && stale);
    },

    disable() {
      enabled = false;
      requestSeq++;
      // 只切 visibility，不 removeLayer：下次开启免重建，图层顺序也不变
      if (map.getLayer(LAYER_ID)) {
        map.setLayoutProperty(LAYER_ID, 'visibility', 'none');
      }
      if (statusEl) statusEl.hidden = true;
    },
  };
}
