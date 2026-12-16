/**
 * NASA GIBS 静止卫星红外云图图层（MapLibre GL JS raster source + raster layer）。
 *
 * 实测结论（Stage 1 探针，2026-12-13）
 * -----------------------------------
 * - 亚太：Himawari_AHI_Band13_Clean_Infrared  可用
 * - 美洲：GOES-East / GOES-West _ABI_Band13_Clean_Infrared  可用
 * - 欧洲/非洲：**没有**实时静止卫星层（Meteosat/MSG/SEVIRI 不可用），
 *   改用 Open-Meteo 实时云量格点兜底 + 清晰文字说明，绝不硬拉空瓦片
 * - 瓦片矩阵 GoogleMapsCompatible_Level6：z ≤ 6 有效，z ≥ 7 返 400
 *   → raster source 的 `maxzoom: 6`（MapLibre 在 z>6 自动拿 z6 瓦片拉伸）
 *
 * 动态趋势回放 + 透明度
 * ----------------------
 * - 最新成像时刻来自 Capabilities 的 layer-time-actual；以 30 分钟步长
 *   生成最近 2 小时 5 帧（-120/-90/-60/-30/0 min），点 ▶ 循环播放。
 * - 状态条内置 20%–100% 透明度滑块，直接改 raster / 云量格点 paint opacity。
 * - 帧切换优先用 RasterTileSource.setTiles() 原地换模板；老引擎退回重挂。
 *
 * 默认关闭，按需开关加载，不影响首屏速度。
 */

/** GIBS WMTS 基础路径。 */
const GIBS_BASE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';

/** Capabilities 文档。 */
const CAPABILITIES_URL = `${GIBS_BASE}/1.0.0/WMTSCapabilities.xml`;

/** 瓦片矩阵集。 */
const TILE_MATRIX_SET = 'GoogleMapsCompatible_Level6';

/** 图层定义：按经度选卫星。 */
export const LAYERS = {
  himawari: {
    id: 'Himawari_AHI_Band13_Clean_Infrared',
    label: 'Himawari-9',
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

/** 透明度范围（20%–100%）。 */
export const MIN_OPACITY = 0.2;
export const MAX_OPACITY = 1.0;
const DEFAULT_OPACITY = 0.62;

/** 回放参数：最近 2 小时 5 帧。 */
const FRAME_COUNT = 5;
const FRAME_SPAN_MIN = 120;
const FRAME_INTERVAL_MS = 900;

const SOURCE_ID = 'gibs-satellite-src';
const LAYER_ID = 'gibs-satellite-layer';
const GRID_SOURCE_ID = 'openmeteo-cloud-src';
const GRID_LAYER_ID = 'openmeteo-cloud-layer';
const GRID_URL = 'https://api.open-meteo.com/v1/forecast';

/** 按经度挑卫星；欧洲/非洲返回 null。 */
export function pickLayer(lon) {
  const n = ((Number(lon) + 180) % 360 + 360) % 360 - 180;
  if (!Number.isFinite(n)) return null;
  for (const [key, def] of Object.entries(LAYERS)) {
    if (def.covers(n)) return { key, ...def };
  }
  return null;
}

/** 从最新成像时刻生成最近 N 分钟的回放帧（旧 → 新）。 */
export function buildFrameTimes(latest, { count = FRAME_COUNT, spanMin = FRAME_SPAN_MIN } = {}) {
  const n = Math.max(2, Math.min(6, Math.round(count)));
  const stepMs = (spanMin * 60000) / (n - 1);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    out.push(new Date(latest.getTime() - i * stepMs));
  }
  return out;
}

/** 拉 Capabilities 文档（带缓存）。 */
async function fetchCapabilities() {
  if (capsCache && Date.now() - capsCache.at < CAPS_TTL_MS) {
    return capsCache.xml;
  }
  const ctrl = new AbortController();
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

/** 从 Capabilities 里读某图层的真实成像时刻。 */
export async function layerTimeActual(layerId) {
  let xml;
  try {
    xml = await fetchCapabilities();
  } catch {
    return null;
  }

  const layerRe = new RegExp(
    `<Layer>\\s*<ows:Identifier>${layerId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
    + '</ows:Identifier>([\\s\\S]*?)</Layer>',
  );
  const m = xml.match(layerRe);
  if (!m) return null;

  const body = m[1];
  const t = body.match(/layer-time-actual[^>]*>([^<]+)</)
    || body.match(/layer-time-nominal[^>]*>([^<]+)</);
  if (!t) return null;

  const d = new Date(t[1].trim());
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 探测某图层某时刻的瓦片是否真能取到（HEAD 左上角瓦片）。 */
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

/** 解析某图层可用的时间戳（Capabilities → 今天 → 昨天 → 两天前）。 */
export async function resolveTimestamp(layerId) {
  const actual = await layerTimeActual(layerId);
  if (actual) return { when: actual, source: 'layer-time-actual' };

  const now = new Date();
  for (let back = 0; back < 3; back++) {
    const d = new Date(now.getTime() - back * 86400e3);
    d.setUTCHours(0, 0, 0, 0);
    // eslint-disable-next-line no-await-in-loop
    if (await probeTile(layerId, d)) {
      return { when: d, source: back === 0 ? 'today' : `today-${back}d` };
    }
  }
  return null;
}

/** 构造 WMTS 瓦片 URL 模板（GIBS 路径顺序 z/y/x）。 */
export function tileUrlTemplate(layerId, when) {
  const iso = when.toISOString().replace(/\.\d+Z$/, 'Z');
  return `${GIBS_BASE}/${layerId}/default/${iso}/${TILE_MATRIX_SET}/{z}/{y}/{x}.png`;
}

/** 把 0..1 透明度写成 Open-Meteo 云量格点的 circle-opacity 表达式。 */
function gridOpacityExpr(op) {
  return [
    '*', op,
    ['interpolate', ['linear'], ['get', 'cloud'], 0, 0.18, 50, 0.42, 100, 0.78],
  ];
}

/**
 * 创建卫星图层控制器。
 */
export function createSatelliteLayer({ maplibregl, map, statusEl, beforeId }) {
  let enabled = false;
  let currentKey = null;
  let requestSeq = 0;
  let mountedAt = 0;
  let lastRender = null;

  // 回放 / 透明度状态
  let opacity = DEFAULT_OPACITY;
  let frames = [];
  let frameIndex = 0;
  let playing = false;
  let playTimer = 0;
  let currentDef = null;
  let currentMode = 'none'; // none | raster | grid | blind
  let lastGridCenter = null;

  // 状态条 DOM
  let infoEl = null;
  let controlsEl = null;
  let playBtn = null;
  let frameEl = null;
  let opacityInput = null;
  let opacityOut = null;

  if (!map || !maplibregl) {
    return {
      isEnabled: () => false,
      async refreshFor() { return { ok: false, reason: 'no-map' }; },
      async enable() { return { ok: false, reason: 'no-map' }; },
      disable() {},
      setOpacity() {},
      togglePlayback() {},
      getSnapshot() { return { enabled: false, mode: 'none' }; },
    };
  }

  const fmt = (d) => {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} `
      + `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
  };

  const clampOpacity = (v) => Math.max(MIN_OPACITY, Math.min(MAX_OPACITY, Number.isFinite(v) ? v : DEFAULT_OPACITY));

  const ensureControls = () => {
    if (!statusEl) return;
    if (infoEl && statusEl.contains(infoEl)) return;
    statusEl.innerHTML = '';
    statusEl.classList.add('has-controls');

    infoEl = document.createElement('span');
    infoEl.className = 'sat-info';

    controlsEl = document.createElement('div');
    controlsEl.className = 'sat-controls';

    playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'sat-play';
    playBtn.textContent = '▶ 2h 回放';
    playBtn.disabled = true;
    playBtn.title = '循环回放最近 2 小时云图（5 帧）';
    playBtn.setAttribute('aria-label', '循环回放最近 2 小时卫星云图');
    playBtn.setAttribute('aria-pressed', 'false');

    frameEl = document.createElement('span');
    frameEl.className = 'sat-frame tnum';
    frameEl.setAttribute('aria-live', 'off');

    const opLabel = document.createElement('label');
    opLabel.className = 'sat-opacity';
    const opText = document.createElement('span');
    opText.textContent = '透明度';
    opacityInput = document.createElement('input');
    opacityInput.type = 'range';
    opacityInput.min = String(Math.round(MIN_OPACITY * 100));
    opacityInput.max = String(Math.round(MAX_OPACITY * 100));
    opacityInput.step = '1';
    opacityInput.value = String(Math.round(opacity * 100));
    opacityInput.setAttribute('aria-label', '卫星云图透明度');
    opacityOut = document.createElement('output');
    opacityOut.textContent = `${Math.round(opacity * 100)}%`;
    opLabel.append(opText, opacityInput, opacityOut);

    controlsEl.append(playBtn, frameEl, opLabel);

    const stop = (e) => e.stopPropagation();
    for (const ev of ['pointerdown', 'mousedown', 'touchstart', 'click', 'dblclick', 'wheel']) {
      controlsEl.addEventListener(ev, stop, { passive: ev === 'wheel' || ev === 'touchstart' ? false : undefined });
    }

    opacityInput.addEventListener('input', () => {
      setOpacity(Number(opacityInput.value) / 100);
    });
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePlayback();
    });

    statusEl.append(infoEl, controlsEl);
  };

  const setInfo = (text, isError = false) => {
    if (!statusEl) return;
    ensureControls();
    statusEl.hidden = false;
    statusEl.classList.toggle('is-error', isError);
    infoEl.textContent = text;
  };

  const syncPlayButton = () => {
    if (!playBtn) return;
    const canPlay = currentMode === 'raster' && frames.length >= 2;
    playBtn.disabled = !canPlay;
    playBtn.setAttribute('aria-pressed', String(playing));
    playBtn.textContent = playing ? '⏸ 暂停' : '▶ 2h 回放';
    if (statusEl) statusEl.classList.toggle('is-playing', playing);
    if (frameEl) {
      if (currentMode === 'grid') frameEl.textContent = '云量格点';
      else if (currentMode === 'blind') frameEl.textContent = '无数据';
      else frameEl.textContent = canPlay ? `${frameIndex + 1}/${frames.length}` : '';
    }
  };

  const applyLayerOpacity = () => {
    try {
      if (map.getLayer(LAYER_ID)) map.setPaintProperty(LAYER_ID, 'raster-opacity', opacity);
      if (map.getLayer(GRID_LAYER_ID)) {
        map.setPaintProperty(GRID_LAYER_ID, 'circle-opacity', gridOpacityExpr(opacity));
      }
    } catch { /* style 尚未加载完时忽略，挂载时会读到最新 opacity */ }
  };

  const setOpacity = (v) => {
    opacity = clampOpacity(v);
    if (opacityInput) opacityInput.value = String(Math.round(opacity * 100));
    if (opacityOut) opacityOut.textContent = `${Math.round(opacity * 100)}%`;
    applyLayerOpacity();
  };

  // MapLibre 6 的 map.isStyleLoaded() 在瓦片加载/飞行动画期间会返回 false，
  // 不能用它判断「样式是否曾经加载完成」，否则在 flyTo 后开卫星云图会永远挂起。
  let styleLoaded = false;
  try {
    map.on('style.load', () => { styleLoaded = true; });
    if (map.isStyleLoaded()) styleLoaded = true;
  } catch { /* ignore */ }

  /** style 加载完才能 addSource / addLayer。 */
  const whenStyleReady = () => {
    if (styleLoaded || map.isStyleLoaded()) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        styleLoaded = true;
        map.off('load', done);
        map.off('style.load', done);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, 6000);
      map.on('load', done);
      map.on('style.load', done);
    });
  };

  const removeGridLayer = () => {
    if (map.getLayer(GRID_LAYER_ID)) map.removeLayer(GRID_LAYER_ID);
    if (map.getSource(GRID_SOURCE_ID)) map.removeSource(GRID_SOURCE_ID);
    lastGridCenter = null;
    if (currentMode === 'grid') currentMode = 'none';
  };

  const stopPlayback = ({ resetToLatest = false } = {}) => {
    if (playTimer) {
      clearInterval(playTimer);
      playTimer = 0;
    }
    playing = false;
    if (resetToLatest && currentMode === 'raster' && frames.length
      && frameIndex !== frames.length - 1) {
      showFrame(frames.length - 1);
    }
    syncPlayButton();
  };

  /** 拆掉云图图层与瓦片源。 */
  const removeRasterLayer = () => {
    stopPlayback();
    if (map.getLayer(LAYER_ID)) map.removeLayer(LAYER_ID);
    if (map.getSource(SOURCE_ID)) map.removeSource(SOURCE_ID);
    currentKey = null;
    mountedAt = 0;
    lastRender = null;
    currentDef = null;
    frames = [];
    frameIndex = 0;
    if (currentMode === 'raster') currentMode = 'none';
    syncPlayButton();
  };

  /** 挂上云图图层：先拆旧的，再 addSource + addLayer。 */
  const mountRasterLayer = (layerId, when) => {
    if (map.getLayer(LAYER_ID)) map.removeLayer(LAYER_ID);
    if (map.getSource(SOURCE_ID)) map.removeSource(SOURCE_ID);

    map.addSource(SOURCE_ID, {
      type: 'raster',
      tiles: [tileUrlTemplate(layerId, when)],
      tileSize: 256,
      // 严格 6：GIBS z≥7 返回 400，MapLibre 在 z>6 自动拿 z6 瓦片拉伸
      maxzoom: 6,
      attribution: 'NASA GIBS',
    });

    map.addLayer({
      id: LAYER_ID,
      type: 'raster',
      source: SOURCE_ID,
      paint: {
        'raster-opacity': opacity,
        'raster-fade-duration': 280,
      },
      layout: { visibility: 'visible' },
    }, beforeId && map.getLayer(beforeId) ? beforeId : undefined);
    mountedAt = Date.now();
    currentMode = 'raster';
  };

  /** 显示回放中的某一帧。 */
  const showFrame = (idx) => {
    if (!currentDef || !frames.length) return;
    const n = frames.length;
    frameIndex = ((idx % n) + n) % n;
    const when = frames[frameIndex];
    if (currentMode === 'raster') {
      const template = tileUrlTemplate(currentDef.id, when);
      const src = map.getSource(SOURCE_ID);
      let swapped = false;
      if (src && typeof src.setTiles === 'function') {
        try {
          src.setTiles([template]);
          map.setLayoutProperty(LAYER_ID, 'visibility', 'visible');
          swapped = true;
        } catch { swapped = false; }
      }
      if (!swapped) mountRasterLayer(currentDef.id, when);
      lastRender = { def: currentDef, when };
      renderInfo(currentDef, when, frameIndex);
    }
    syncPlayButton();
  };

  const startPlayback = () => {
    if (playing || currentMode !== 'raster' || frames.length < 2) return;
    playing = true;
    if (frameIndex >= frames.length - 1) {
      showFrame(0);
    }
    syncPlayButton();
    playTimer = setInterval(() => {
      if (!enabled || currentMode !== 'raster') {
        stopPlayback();
        return;
      }
      showFrame(frameIndex + 1);
    }, FRAME_INTERVAL_MS);
  };

  const togglePlayback = () => {
    if (playing) stopPlayback();
    else startPlayback();
  };

  /** 状态条：卫星名 + 成像时间 + 覆盖范围。 */
  const renderInfo = (def, when, fi = frameIndex) => {
    if (!statusEl) return;
    ensureControls();
    const lonTxt = def.lonRange
      ? `${Math.abs(def.lonRange[0])}°${def.lonRange[0] >= 0 ? 'E' : 'W'}`
        + `–${Math.abs(def.lonRange[1])}°${def.lonRange[1] >= 0 ? 'E' : 'W'}`
      : '';
    const latTxt = def.latLimit ? `，纬度过 ${def.latLimit}° 无数据` : '';
    const cov = lonTxt ? ` · 覆盖 ${lonTxt}${latTxt}` : '';
    infoEl.textContent = `${def.label} 红外 · 成像 ${fmt(when)}${cov}`;
    statusEl.classList.remove('is-error');
    statusEl.hidden = false;
    frameIndex = fi;
    syncPlayButton();
  };

  const l2dist = (a, b) => Math.hypot(a.lat - b.lat, a.lon - b.lon);

  /**
   * 欧洲/非洲无静止卫星：用 Open-Meteo 实时云量格点兜底。
   */
  const loadCloudGrid = async (lat, lon, seq) => {
    setInfo('欧洲与非洲暂无静止卫星红外云图 · 正在获取 Open-Meteo 实时云量格点…');
    syncPlayButton();
    const centerLon = ((Number(lon) + 180) % 360 + 360) % 360 - 180;
    const offsets = [-2, -1, 0, 1, 2];
    const lats = [];
    const lons = [];
    for (const dj of offsets) {
      for (const di of offsets) {
        lats.push(Math.max(-85, Math.min(85, lat + dj * 3)));
        lons.push(((centerLon + di * 5 + 180) % 360 + 360) % 360 - 180);
      }
    }
    const url = new URL(GRID_URL);
    url.searchParams.set('latitude', lats.map((v) => v.toFixed(3)).join(','));
    url.searchParams.set('longitude', lons.map((v) => v.toFixed(3)).join(','));
    url.searchParams.set('current', 'cloud_cover');
    url.searchParams.set('timezone', 'GMT');
    url.searchParams.set('forecast_days', '1');

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error('超时')), 9000);
    try {
      const resp = await fetch(url.toString(), { signal: ctrl.signal });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const raw = await resp.json();
      const arr = Array.isArray(raw) ? raw : [raw];
      const features = [];
      let centerCloud = null;
      for (let i = 0; i < lats.length; i++) {
        const item = arr[i];
        const cloud = item?.current?.cloud_cover;
        if (typeof cloud !== 'number' || !Number.isFinite(cloud)) continue;
        if (i === 12) centerCloud = cloud;
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [lons[i], lats[i]] },
          properties: { cloud: Math.max(0, Math.min(100, cloud)) },
        });
      }
      if (!enabled || seq !== requestSeq) return { ok: false, reason: 'stale' };
      if (!features.length) {
        setInfo('欧洲与非洲暂无静止卫星红外云图 · Open-Meteo 云量格点暂不可用，可参考右侧数值预报');
        currentMode = 'blind';
        syncPlayButton();
        return { ok: true, fallback: 'explanation' };
      }

      await whenStyleReady();
      if (!enabled || seq !== requestSeq) return { ok: false, reason: 'stale' };
      removeGridLayer();
      map.addSource(GRID_SOURCE_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features },
      });
      map.addLayer({
        id: GRID_LAYER_ID,
        type: 'circle',
        source: GRID_SOURCE_ID,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['get', 'cloud'], 0, 4, 40, 12, 80, 22, 100, 28],
          'circle-color': ['interpolate', ['linear'], ['get', 'cloud'], 0, '#5A7CA8', 45, '#98AEC8', 75, '#DCE3ED', 100, '#FFFFFF'],
          'circle-opacity': gridOpacityExpr(opacity),
          'circle-blur': 0.5,
          'circle-stroke-color': '#FFFFFF',
          'circle-stroke-opacity': 0.24,
          'circle-stroke-width': 0.8,
        },
      }, beforeId && map.getLayer(beforeId) ? beforeId : undefined);
      currentMode = 'grid';
      currentDef = null;
      lastRender = null;
      frames = [];
      frameIndex = 0;
      lastGridCenter = { lat, lon: centerLon, at: Date.now() };
      const pctText = centerCloud == null
        ? '中心点位暂无数据'
        : `中心点位云量 ${Math.round(centerCloud)}%`;
      setInfo(`欧洲与非洲暂无静止卫星红外云图 · Open-Meteo 实时云量格点（${pctText}）`);
      syncPlayButton();
      return { ok: true, fallback: 'open-meteo-grid' };
    } catch {
      if (!enabled || seq !== requestSeq) return { ok: false, reason: 'stale' };
      setInfo('欧洲与非洲暂无静止卫星红外云图 · Open-Meteo 云量格点暂不可用，可参考右侧数值预报');
      currentMode = 'blind';
      syncPlayButton();
      return { ok: true, fallback: 'explanation' };
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    isEnabled: () => enabled,
    setOpacity,
    togglePlayback,
    getSnapshot: () => ({
      enabled,
      mode: currentMode,
      opacity: Number(opacity.toFixed(2)),
      playing,
      frames: frames.map((d) => d.toISOString()),
      frameIndex,
      frameCount: frames.length,
      key: currentKey,
      gridCenter: lastGridCenter ? { lat: lastGridCenter.lat, lon: lastGridCenter.lon } : null,
      status: infoEl?.textContent || '',
    }),

    /** 按当前视野中心经纬度切图层 / 回放帧 / 云量格点。 */
    async refreshFor(lon, lat, force = false) {
      if (!enabled) return { ok: false, reason: '未启用' };
      const seq = ++requestSeq;

      const def = pickLayer(lon);
      if (!def) {
        stopPlayback();
        removeRasterLayer();
        const freshGrid = !force && map.getLayer(GRID_LAYER_ID)
          && lastGridCenter && l2dist(lastGridCenter, { lat, lon }) < 2.5
          && Date.now() - lastGridCenter.at < 10 * 60 * 1000;
        if (freshGrid) return { ok: true, fallback: 'open-meteo-grid' };
        return loadCloudGrid(lat, lon, seq);
      }

      // 从欧洲云量格点切回卫星覆盖区：先清掉格点
      if (currentMode === 'grid' || map.getLayer(GRID_LAYER_ID)) {
        stopPlayback();
        removeGridLayer();
      }

      // 视野中心进了纬度盲区，明确提示而不是静默留一片空白
      const inBlindZone = Number.isFinite(lat) && def.latLimit && Math.abs(lat) > def.latLimit;
      if (inBlindZone) {
        stopPlayback();
        if (lastRender) {
          mountRasterLayer(lastRender.def.id, lastRender.when);
          currentKey = lastRender.def.key;
          currentDef = lastRender.def;
        }
        currentMode = 'blind';
        setInfo(`该区域超出 ${def.label} 覆盖范围（纬度过 ${def.latLimit}° 无数据）`, true);
        syncPlayButton();
        return { ok: true, blindZone: true };
      }

      // 同一颗卫星且图层还在：不重建
      if (!force && def.key === currentKey && map.getLayer(LAYER_ID) && currentMode === 'raster') {
        if (!playing && currentDef && frames.length) {
          renderInfo(currentDef, frames[frameIndex], frameIndex);
        }
        syncPlayButton();
        return { ok: true };
      }

      setInfo(`正在加载 ${def.label} 红外云图…`);
      if (playBtn) playBtn.disabled = true;
      const ts = await resolveTimestamp(def.id);
      if (!enabled || seq !== requestSeq) return { ok: false, reason: 'stale' };
      if (!ts) {
        removeRasterLayer();
        setInfo(`${def.label} 云图暂不可用`, true);
        return { ok: false, reason: 'no-timestamp' };
      }

      await whenStyleReady();
      if (!enabled || seq !== requestSeq) return { ok: false, reason: 'stale' };

      stopPlayback();
      currentDef = def;
      frames = buildFrameTimes(ts.when, { count: FRAME_COUNT, spanMin: FRAME_SPAN_MIN });
      frameIndex = frames.length - 1;
      mountRasterLayer(def.id, ts.when);
      currentKey = def.key;
      lastRender = { def, when: ts.when };
      renderInfo(def, ts.when, frameIndex);

      return { ok: true };
    },

    async enable() {
      enabled = true;
      await whenStyleReady();
      if (currentMode === 'raster' && map.getLayer(LAYER_ID)) {
        map.setLayoutProperty(LAYER_ID, 'visibility', 'visible');
      }
      if (currentMode === 'grid' && map.getLayer(GRID_LAYER_ID)) {
        map.setLayoutProperty(GRID_LAYER_ID, 'visibility', 'visible');
      }
      const c = map.getCenter();
      const stale = Date.now() - mountedAt > 15 * 60 * 1000;
      const hadLayer = !!map.getLayer(LAYER_ID);
      const res = await this.refreshFor(c.lng, c.lat, hadLayer && stale);
      // 加载期间用户把地图飞到了别处：moveend 已发起更新的一次 refreshFor，
      // 以那次为准，本次旧结果返回 superseded，避免按钮状态被旧请求打回。
      if (res && res.reason === 'stale' && enabled) return { ok: true, superseded: true };
      return res;
    },

    disable() {
      enabled = false;
      requestSeq++;
      stopPlayback({ resetToLatest: true });
      if (map.getLayer(LAYER_ID)) {
        map.setLayoutProperty(LAYER_ID, 'visibility', 'none');
      }
      if (map.getLayer(GRID_LAYER_ID)) {
        map.setLayoutProperty(GRID_LAYER_ID, 'visibility', 'none');
      }
      if (statusEl) statusEl.hidden = true;
      if (statusEl) statusEl.classList.remove('is-playing');
    },
  };
}