/**
 * 应用入口与状态编排。
 *
 * 职责
 * ----
 * - 初始化地图、主题、搜索、卫星图层
 * - 定位 → 点选 → 搜索 三条入口都汇到 `loadSite()`
 * - 用 AbortController + 递增 token 保证最后一次操作一定生效
 *
 * 首屏定位失败（被拒 / 3 秒超时）不再停在空白「请选择位置」：
 * 自动按「默认常驻城市 → 上次访问城市 → 广州」兜底，并温和提示；
 * 定位等待期间先预加载兜底城市，1 秒内即可看到真实晚霞数据，
 * 若随后定位成功再无缝切换到「我的位置」。
 */

import { solarPosition } from './core/astro.js?v=202612171437';
import { createMapController } from './map/controller.js?v=202612171437';
import { createStarfield } from './map/starfield.js?v=202612171437';
import { createMeteors } from './map/meteor.js?v=202612171437';
import { computeSlotsAsync } from './services/compute-client.js?v=202612171437';
import { reverseGeocode, bindSearch, prefetchSite, takePrefetch, cleanPlaceName } from './services/geocoding.js?v=202612171437';
import { createSatelliteLayer } from './services/satellite.js?v=202612171437';
import { deriveAllSlots, fetchAllSlots } from './services/slots.js?v=202612171437';
import { MODELS, clearCache as clearWeatherCache } from './services/weather.js?v=202612171437';
import { createTheme } from './state/theme.js?v=202612171437';
import { createSettings } from './state/settings.js?v=202612171437';
import { createFavorites } from './state/favorites.js?v=202612171437';
import { createRenderer } from './ui/renderer.js?v=202612171437';
import { assembleViewModel, pickDefaultSlot } from './ui/viewmodel.js?v=202612171437';

/** 定位超时（毫秒）。 */
/** 定位硬超时：3 秒。超时立刻落到空态提示，绝不让用户卡在「正在定位」。 */
const LOCATE_TIMEOUT_MS = 3000;

/** 定位失败时最后的默认城市。 */
const DEFAULT_CITY = { name: '广州', lat: 23.1291, lon: 113.2644 };

const $ = (id) => document.getElementById(id);

function main() {
  const root = document.documentElement;
  let mapCtrl = null;
  let starfield = null;
  let meteor = null;
  let ui = null;

  // ---------------------------------------------------------------- 设置与收藏
  const settings = createSettings();
  const favorites = createFavorites();
  const initialSky = settings.get('skyMode');
  const theme = createTheme({
    root,
    initialSkyMode: initialSky === 'dark' || initialSky === 'light' ? initialSky : 'sky',
    onSurfaceChange: (surface) => {
      // 主题只影响界面表面色、地图大气环与读数取色；不重载地图 style/source/瓦片，也不重绘星空。
      if (mapCtrl) mapCtrl.setSurface(surface);
      if (meteor) meteor.setSurface?.(surface);
      if (ui) ui.syncThemeSeg?.(theme.getSkyMode?.() ?? surface);
      try {
        document.querySelector('meta[name="theme-color"]')
          ?.setAttribute('content', surface === 'dark' ? '#171614' : '#FAF9F5');
      } catch { /* 忽略 */ }
    },
    // 仅面板剖面/色卡按 CSS 变量重取色；地图瓦片与星空渲染完全不受主题切换影响。
    onRedraw: () => {
      if (ui && typeof ui.redrawTheme === 'function') ui.redrawTheme();
      if (ui) ui.updateLocalClock?.();
    },
  });

  // ---------------------------------------------------------------- 地图
  let pickSeq = 0;
  let pickCtrl = null;
  function showMapStatus(text) {
    const el = document.getElementById('map-state');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }
  mapCtrl = createMapController({
    containerId: 'map',
    surface: theme.getSurface(),
    onBaseStyleSettled: (styleKey, ok) => {
      if (ok) {
        showMapStatus('');
        ui?.toast?.(`底图已切换：${{ satellite: '卫星写实', dark: '暗夜极简', terrain: '地形' }[styleKey] || styleKey}`);
      } else {
        ui?.toast?.('新底图加载超时，已保留原底图');
      }
    },
    onPick: async (lat, lon) => {
      // 反向地理编码解析真实城市名；请求带 AbortController + 序列号防旧响应覆盖
      const seq = ++pickSeq;
      const tokenAtPick = token;
      if (pickCtrl) pickCtrl.abort();
      pickCtrl = new AbortController();
      const coords = `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
      const resolved = await reverseGeocode(lat, lon, { signal: pickCtrl.signal })
        .catch(() => null);
      // 等反查地名期间如果用户已经搜索/点了别处（token 已递增），这次点选必须作废，
      // 否则旧反查结果晚到会把新地点覆盖回旧坐标。
      if (seq !== pickSeq || token !== tokenAtPick) return;
      loadSite({ lat, lon, name: resolved?.name || coords });
    },
  });

  // ---------------------------------------------------------------- 地图缩放与全屏
  const btnZoomIn = $('btn-zoom-in');
  const btnZoomOut = $('btn-zoom-out');
  const btnFullscreen = $('btn-fullscreen');
  btnZoomIn?.addEventListener('click', () => {
    const m = mapCtrl.map;
    if (m?.easeTo) m.easeTo({ zoom: Math.min(18, m.getZoom() + 1), duration: 260 });
  });
  btnZoomOut?.addEventListener('click', () => {
    const m = mapCtrl.map;
    if (m?.easeTo) m.easeTo({ zoom: Math.max(0.5, m.getZoom() - 1), duration: 260 });
  });
  const syncFullscreenBtn = () => {
    const on = !!document.fullscreenElement;
    btnFullscreen?.setAttribute('aria-pressed', on ? 'true' : 'false');
    btnFullscreen?.setAttribute('aria-label', on ? '退出全屏' : '全屏显示地图');
    if (btnFullscreen) btnFullscreen.title = on ? '退出全屏' : '全屏显示地图';
    setTimeout(() => mapCtrl.invalidate?.(), 120);
  };
  btnFullscreen?.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen?.();
    } catch {
      ui.toast('当前浏览器不允许进入全屏');
    }
  });
  document.addEventListener('fullscreenchange', syncFullscreenBtn);

  // ---------------------------------------------------------------- 渲染器
  let lastSite = null;

  ui = createRenderer({
    onSlotPick: (key) => selectSlot(key),
    onRetry: () => {
      if (lastSite) loadSite(lastSite);
    },
    onThemeSwitch: (mode, btn) => {
      // 点哪档就是哪档。
      // 旧版点在已选中档位上会反转（浅色下点「浅色」→ 变深色），
      // 而滑块已经先移到被点的按钮上，导致控件显示"浅色已选"实际是深色
      // ——这正是真机反馈"选了浅色却是深色"的直接原因。
      const selected = mode === 'light' || mode === 'dark' || mode === 'sky' ? mode : 'sky';
      theme.switchWithTransition(btn, selected).then((applied) => {
        // 唯一权威存储：settings.skyMode（不再写 afterglow.theme-mode）
        settings.set('skyMode', applied || selected);
        ui.syncThemeSeg(applied || selected);
        ui.refreshSettings();
        mapCtrl.setSurface(theme.getSurface());
      });
    },
    onLocate: () => locate(),
    onSatelliteToggle: () => toggleSatellite(),
    onSearchPick: (item) => loadSite({ lat: item.lat, lon: item.lon, name: item.name, zoom: 11 }),
    onTimeScrub: ({ ms, frame, azimuthDeg }) => {
      // 拖动时间轴：地球晨昏线跟到该时刻，太阳射线跟方位角走，
      // 天色渐变（毛玻璃强调色 / 柔光）跟该帧太阳高度角走
      if (mapCtrl && Number.isFinite(ms)) {
        timeMode = 'scrub';
        mapCtrl.setTime(new Date(ms));
        starfield?.setTime?.(new Date(ms));
        if (vm && Number.isFinite(azimuthDeg)) {
          mapCtrl.setRay(vm.latitude, vm.longitude, azimuthDeg);
        }
        if (frame && Number.isFinite(frame.sunElevationDeg)) {
          scrubElev = frame.sunElevationDeg;
          theme.setSun(frame.sunElevationDeg, Number.isFinite(azimuthDeg) ? azimuthDeg : 180, true);
        }
      }
    },
    onScrubEnd: () => theme.endScrub?.(),
    onFavoriteToggle: (site) => {
      const added = favorites.toggle(site);
      ui.refreshFavorites();
      ui.toast(added ? `已收藏：${site.name}` : '已取消收藏');
      if (added && vm) favorites.updateScores(vm);
      ui.refreshFavorites();
    },
    onFavoritePick: (fav) => loadSite({ lat: fav.lat, lon: fav.lon, name: fav.name, zoom: 10 }),
    onFavoriteRemove: (id) => {
      favorites.remove(id);
      ui.refreshFavorites();
    },
    favorites,
    getSettings: () => settings.getAll(),
    getHome: () => settings.get('homeCity'),
    getMoonInfo: () => {
      try { return starfield?.getMoon ? starfield.getMoon() : null; } catch { return null; }
    },
    onApplySettings: (patch) => applySettings(patch),
    onResetLayers: () => {
      settings.resetLayers();
      const s = settings.getAll();
      syncAllLayerSettings(s);
      ui.refreshSettings();
    },
    onClearAllCaches: async () => {
      clearWeatherCache();
      mapCtrl?.clearMapTileCache?.();
      try { sessionStorage.clear(); } catch { /* 忽略 */ }
      if ('caches' in window) {
        const keys = await caches.keys().catch(() => []);
        await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
      }
      try {
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
        }
      } catch { /* 忽略 */ }
      ui.toast('已清空天气、地图瓦片与站点缓存');
    },
    onSetHome: () => {
      if (!vm) { ui.toast('还没有选中的机位'); return; }
      settings.set('homeCity', { name: vm.name, lat: vm.latitude, lon: vm.longitude });
      ui.refreshSettings();
      ui.toast(`常驻城市已设为：${vm.name}`);
    },
    onUseHome: () => {
      const home = settings.get('homeCity');
      if (home) loadSite({ lat: home.lat, lon: home.lon, name: home.name, zoom: 10 });
    },
    onClearCache: (kind = 'weather') => {
      if (kind === 'weather') {
        // 只清天气数据缓存（内存 + afterglow.site-cache.v4），地图瓦片 / SW / 收藏 / 偏好保持不动
        clearWeatherCache();
        ui.toast('天气缓存已清除，地图瓦片与偏好保留');
        return;
      }
      clearWeatherCache();
      mapCtrl?.clearMapTileCache?.();
    },
    onCopyLink: () => buildShareUrl(),
    onRefresh: () => refreshCurrent(),
  });
  ui.renderThemeSeg(theme.getSkyMode?.() ?? settings.get('skyMode') ?? 'sky');

  // 气候条留在左上角 HUD（用户反馈“天气系统没了”：上一版被收进面板信息流）
  // 移动端抽屉切换档位时，地球中心跟着剩余可视区平滑上移/回落。
  document.addEventListener('afterglow:drawer', (e) => {
    if (window.innerWidth > 768) return;
    const shown = Number(e.detail?.shown);
    if (!Number.isFinite(shown)) return;
    const bottom = Math.max(0, Math.min(shown, Math.round(window.innerHeight * 0.48)));
    mapCtrl.setInset(0, { bottom, animate: true });
  });

  // ---------------------------------------------------------------- 卫星图层
  // ---- 星空（3D 显示、2D 隐藏；跟着相机视角走）
  starfield = createStarfield(document.getElementById('starfield'), {
    getCamera: () => {
      const center = mapCtrl.centerPx();
      return {
        lon: mapCtrl.centerLon(),
        lat: mapCtrl.centerLat(),
        zoom: mapCtrl.zoom(),
        fov: mapCtrl.verticalFovDeg(),
        pitch: mapCtrl.pitchDeg(),
        bearing: mapCtrl.bearingDeg(),
        // 主点跟随 MapLibre 相机中心：面板占位时地球视盘中心在 ~502px 而非 720px
        cx: center.x,
        cy: center.y,
      };
    },
  });

  meteor = createMeteors(document.getElementById('meteor-layer'), {
    enabled: settings.get('meteors') !== false,
    surface: theme.getSurface(),
  });
  syncAllLayerSettings(settings.getAll());

  /** 把设置里的每个天空独立开关映射为星空调用的 layers，不重建地图与样式。 */
  function syncAllLayerSettings(s = settings.getAll()) {
    mapCtrl?.setLayerPrefs?.({
      labels: s.showLabels !== false,
      boundaries: s.showBoundaries !== false,
      provinces: s.showProvinceBoundaries !== false,
      geographicEquator: s.showGeographicEquator === true,
      subsolarPoint: s.showSubsolarPoint === true,
      sublunarPoint: s.showSublunarPoint === true,
    });
    starfield?.setLayers?.({
      // 星空背景开关独立于太阳/月亮/参考线；关闭时只隐藏恒星点，深空底与其它开关继续各自生效
      stars: s.showStarfield !== false,
      milkyWay: s.showMilkyWay !== false,
      celestialEquator: s.showCelestialEquator === true,
      ecliptic: s.showEcliptic === true,
      galacticPlane: s.showGalacticPlane === true,
      sunBody: s.showSunBody !== false,
      moonBody: s.showMoonBody !== false,
    });
    meteor?.setEnabled?.(s.meteors !== false);
    const rootEl = document.getElementById('starfield');
    if (rootEl) rootEl.dataset.stars = s.showStarfield === false ? 'off' : 'on';
  }

  /** 3D 模式（zoom < 9.6）显示当地天穹、太阳、月亮、银河与流星；各图层开关独立生效。 */
  let starfieldRaf = 0;
  function syncStarfieldNow() {
    const is3D = mapCtrl.zoom() < 9.6;
    starfield.setVisible(is3D);
    if (is3D) starfield.update();
    meteor?.setVisible(is3D);
  }
  /** 地图一帧可能连续触发 move/zoom/rotate 多个事件，合并到 rAF 里只画一次，拖拽更顺。 */
  function syncStarfield() {
    if (starfieldRaf) return;
    starfieldRaf = requestAnimationFrame(() => {
      starfieldRaf = 0;
      syncStarfieldNow();
    });
  }
  for (const ev of ['move', 'zoom', 'rotate', 'pitch', 'resize', 'load', 'style.load']) {
    mapCtrl.map.on(ev, syncStarfield);
  }

  // 晨昏线装饰层已按真机反馈移除（锯齿黑影 + 跨日界线折角橙线）。
  // 地球只留：底图 + 大气光晕 + 机位标点 + 太阳方位射线 + 卫星云图。

  // 声明必须在 onStyleLoad 回调注册**之前**——`let` 有暂时性死区，
  // 回调里引用尚未声明的变量会抛 ReferenceError，导致 satelliteReady 永远是 false，
  // 卫星图层永远挂不上（实测 gibs-satellite-layer 不在图层列表里）。
  let satelliteOn = false;
  let satelliteReady = Boolean(mapCtrl.map.isStyleLoaded && mapCtrl.map.isStyleLoaded());

  const satellite = createSatelliteLayer({
    maplibregl: mapCtrl.maplibregl,
    map: mapCtrl.map,
    statusEl: ui.getSatelliteBar(),
    // 云图压在射线与标点下面（旧 beforeId 'night-fill' 已随夜半球图层移除）
    beforeId: 'sun-ray',
  });
  // 卫星图层要在 style 加载完才能挂。新 controller 不再暴露 onStyleLoad，
  // 直接监听 MapLibre 的 style.load。
  mapCtrl.map.on('style.load', () => { satelliteReady = true; });

  async function toggleSatellite() {
    if (!satelliteReady) {
      ui.toast('地图还在加载，请稍候');
      return;
    }
    const btn = $('btn-satellite');
    if (satelliteOn) {
      satellite.disable();
      satelliteOn = false;
      btn?.classList.remove('is-active');
      btn?.setAttribute('aria-pressed', 'false');
      return;
    }
    // 先等 enable() 的结果再翻状态：旧版先翻 UI，失败（无覆盖/无时间戳）后
    // 按钮仍亮着，用户以为云图开着其实没有。
    const res = await satellite.enable();
    if (res && res.ok) {
      satelliteOn = true;
      btn?.classList.add('is-active');
      btn?.setAttribute('aria-pressed', 'true');
    } else {
      satelliteOn = false;
      btn?.classList.remove('is-active');
      btn?.setAttribute('aria-pressed', 'false');
      if (res && res.reason && res.reason !== 'unsupported-region' && res.reason !== 'no-timestamp') {
        ui.toast('云图暂不可用');
      }
    }
  }

  mapCtrl.map.on('moveend', () => {
    if (satellite.isEnabled()) satellite.refreshFor(mapCtrl.centerLon(), mapCtrl.centerLat());
  });

  // ---------------------------------------------------------------- 状态
  let vm = null;
  let slotKey = null;
  let token = 0;
  let currentCtrl = null;
  /** 时间轴拖动选中的帧太阳高度角（null = 未拖动，用时段事件时刻）。 */
  let scrubElev = null;
  /**
   * 地球/天色跟随谁：
   * - 'now'  首屏默认跟随所选地点此刻（午夜打开就是黑夜，早晨打开就是朝霞色调）
   * - 'slot' 用户点了今朝/今晚/明朝/明晚，地球跟到该时段事件时刻
   * - 'scrub' 用户拖动时间轴/播放
   */
  let timeMode = 'now';

  /**
   * 刷新色调。
   *
   * 用**所选地点此刻**的太阳高度角与方位角，不是用户设备时间——
   * 选广州按广州的天色，切纽约立刻变成纽约的天色。
   *
   * @param {boolean} [useEvent] true=用所选时段的事件时刻；false=用此刻
   */
  function refreshSky(useEvent = true) {
    if (!vm) {
      theme.setSun(12, 180);
      return;
    }
    if (useEvent && slotKey) {
      const slot = vm.slots.find((s) => s.key === slotKey);
      if (slot && !slot.empty && Number.isFinite(slot.elevationDeg)) {
        theme.setSun(slot.elevationDeg, slot.azimuthDeg);
        return;
      }
    }
    // 用所选地点此刻的太阳位置
    const now = solarPosition(new Date(), vm.latitude, vm.longitude);
    if (now && Number.isFinite(now.elevation)) {
      theme.setSun(now.elevation, now.azimuth);
    } else {
      theme.setSun(12, 180);
    }
  }

  /** 切换时段。 */
  function selectSlot(key) {
    if (!vm) return;
    slotKey = key;
    scrubElev = null;
    timeMode = 'slot';
    ui.render(vm, slotKey);
    refreshSky(true);
    syncUrl();
    const slot = vm.slots.find((s) => s.key === key);
    if (slot && !slot.empty) {
      if (slot.when instanceof Date) {
        mapCtrl.setTime(slot.when);
        starfield?.setTime?.(slot.when);
      }
      mapCtrl.setRay(vm.latitude, vm.longitude, slot.azimuthDeg);
    } else {
      mapCtrl.clearRay();
    }
  }

  /** 当前机位的直达分享链接。 */
  function buildShareUrl() {
    const url = new URL(window.location.href);
    url.hash = '';
    url.search = '';
    if (vm) {
      url.searchParams.set('lat', vm.latitude.toFixed(4));
      url.searchParams.set('lon', vm.longitude.toFixed(4));
      // 只在用户主动选了时段时写 slot；默认“此刻”模式不写，否则换城市会污染晨昏线
      if (slotKey && timeMode === 'slot') url.searchParams.set('slot', slotKey);
    }
    return url.toString();
  }

  /** 把当前机位与时段同步进地址栏（history.replaceState，不刷新）。 */
  function syncUrl() {
    if (!vm) return;
    try {
      const url = buildShareUrl();
      window.history.replaceState(null, '', url);
    } catch {
      /* 忽略 */
    }
  }

  /** 应用设置项并联动到主题 / 地图图层 / 天空图层 / 界面。 */
  function applySettings(patch = {}) {
    if (patch && Object.keys(patch).length) settings.update(patch);
    const s = settings.getAll();
    if ('skyMode' in patch) {
      theme.setSkyMode(s.skyMode);
      ui.syncThemeSeg(theme.getSkyMode?.() ?? s.skyMode);
      const active = document.querySelector('#theme-seg .segmented-btn[aria-pressed="true"]');
      if (active) ui.moveThemePill?.(active);
      mapCtrl.setSurface(theme.getSurface());
    }
    if ('baseStyle' in patch) mapCtrl.setBaseStyle(s.baseStyle);
    if ('quality' in patch) {
      mapCtrl.setQuality(s.quality);
      starfield.setQuality?.(s.quality);
    }
    // 所有图层开关只改 visibility / 着色 uniform（或 canvas 开关），不重建 style/source，不重载全球瓦片
    syncAllLayerSettings(s);
    if ('timeFormat' in patch && vm) ui.render(vm, slotKey);
    ui.refreshSettings();
  }

  // 首屏 URL 的 slot 只生效一次（见 loadSite 内的 bootSlotUsed）
  const bootSlotParam = new URLSearchParams(window.location.search).get('slot');
  let bootSlotUsed = false;

  /**
   * 加载某地点并渲染。
   *
   * 递增 token + AbortController：连点时旧请求会被 abort，
   * 且即使旧响应晚到也会因 token 不匹配被丢弃，最后一次点选一定生效。
   */
  /** 面板刷新按钮：保留当前画面与结论，只重新拉取数据；失败时保留旧结果并提示。 */
  function refreshCurrent() {
    if (!lastSite) return;
    // 失败后没有 vm 也允许点“重新加载”；有 vm 时静默刷新并保留旧结果
    loadSite({ ...lastSite, soft: Boolean(vm), force: true });
  }

  async function loadSite({ lat, lon, name: rawName, zoom, skipFly = false, noPan = false, force = false, soft = false }) {
    // 旧缓存里的城市名可能带「简体;繁體」双写，入口统一压成单名，面板标题才不会被挤爆
    const name = cleanPlaceName(rawName) || rawName;
    lastSite = { lat, lon, name, zoom, skipFly, noPan };
    scrubElev = null;
    const my = ++token;
    if (currentCtrl) currentCtrl.abort();
    currentCtrl = new AbortController();
    const { signal } = currentCtrl;

    if (soft) {
      ui.setRefreshBusy?.(true);
    } else {
      ui.renderLoading(name, `${lat.toFixed(2)}°, ${lon.toFixed(2)}° · 正在加载天气与光路`);
      mapCtrl.setPoint(lat, lon, undefined, name);
      // 只在用户主动点选/搜索/收藏时飞一次，带上面板右侧留白；
      // 开局定位（skipFly）与带坐标直达（skipFly）已由启动流程摆好镜头，不再重复飞。
      if (!skipFly && !noPan && typeof zoom === 'number') {
        mapCtrl.flyTo(lat, lon, zoom, mapCtrl.panelInset());
      }
    }

    try {
      const now = new Date();
      // 新数据层：一次 fetchSiteBundle 拿全（含时区），四个时段共用一份数据包，
      // 每个时段按自己的方位角和时刻 deriveSite。不再需要探针。
      const { slots: slotResults, bundle, utcOffsetHours, timezone } = await fetchAllSlots({
        latitude: lat,
        longitude: lon,
        now,
        signal,
        force,
      });
      if (my !== token) return;

      const built = assembleViewModel({
        name,
        latitude: lat,
        longitude: lon,
        utcOffsetHours,
        timeZone: timezone,
        elevationM: bundle?.site?.elevation ?? 0,
        slotResults,
        ...(await computeSlotsAsync(slotResults, utcOffsetHours, [], timezone)),
        now,
      });
      if (my !== token) return;
      if (my !== token) return;
      const needPlaceName = !built.name || built.name === '分享机位';
      vm = built;
      slotKey = pickDefaultSlot(vm, now);
      // 只有首次打开页面时才读取一次 URL 里的 slot；之后换地点一律回到“此刻”，
      // 旧版每次都读地址栏 slot，导致换城市后晨昏线被锁到该城市新时段时刻。
      let forcedSlot = null;
      if (!bootSlotUsed) {
        bootSlotUsed = true;
        const urlSlot = bootSlotParam;
        forcedSlot = urlSlot && vm.slots.some((s) => s.key === urlSlot && !s.empty) ? urlSlot : null;
      }
      if (forcedSlot) {
        selectSlot(forcedSlot);
      } else {
        timeMode = 'now';
        scrubElev = null;
        ui.render(vm, slotKey);
        mapCtrl.setTime(now);
        starfield?.setTime?.(now);
        refreshSky(false);
        syncUrl();
      }
      // 地名反查异步进行，不再阻塞首屏渲染
      if (needPlaceName) {
        reverseGeocode(lat, lon, { signal }).then((rev) => {
          if (my !== token || !rev?.name || !vm) return;
          vm.name = rev.name;
          try { document.title = `${vm.name} · 全球霞光观赏预报 | Afterglow`; } catch { /* 忽略 */ }
          ui.render(vm, slotKey);
        }).catch(() => {});
      }
      try {
        document.title = `${vm.name} · 全球霞光观赏预报 | Afterglow`;
      } catch { /* 忽略 */ }
      favorites.updateScores(vm);
      ui.refreshFavorites();

      // 记住最近一次成功查看的机位，供定位失败时兜底
      if (name && name !== '分享机位' && name !== '我的位置') {
        const prev = settings.get('lastCity');
        if (!prev || prev.name !== name
          || Math.abs(prev.lat - lat) > 1e-4 || Math.abs(prev.lon - lon) > 1e-4) {
          settings.set('lastCity', { name, lat, lon });
        }
      }

      // 同一地点在同一 token 下静默换入新数据包（AOD 补全 / 后台刷新完成都会走这里）。
      const applyRebuilt = async (freshBundle, toastMsg = '') => {
        if (my !== token || !vm) return;
        const fresh = deriveAllSlots(freshBundle, lat, lon, now);
        const freshZone = typeof freshBundle?.timezone === 'string' ? freshBundle.timezone : timezone;
        const parts = await computeSlotsAsync(fresh, utcOffsetHours, [], freshZone);
        if (my !== token || !vm) return;
        const rebuilt = assembleViewModel({
          name: vm.name || name, latitude: lat, longitude: lon, utcOffsetHours,
          timeZone: freshZone,
          elevationM: freshBundle?.site?.elevation ?? 0,
          slotResults: fresh, ...parts, now,
        });
        vm = rebuilt;
        ui.render(vm, slotKey);
        refreshSky(timeMode !== 'now');
        if (timeMode === 'now') {
          const nowFresh = new Date();
          mapCtrl.setTime(nowFresh);
          starfield?.setTime?.(nowFresh);
        }
        const curSlot = vm.slots.find((s) => s.key === slotKey);
        if (curSlot && !curSlot.empty) mapCtrl.setRay(lat, lon, curSlot.azimuthDeg);
        favorites.updateScores(vm);
        ui.refreshFavorites();
        if (toastMsg) ui.toast(toastMsg);
      };

      // AOD/AQI 到位后静默重算四个时段（首屏只等 1.2 秒，到不了就先用缺省值 0.15，
      // 真实值到了再刷新——否则 AQI 永远显示空、AOD 永远走 fallback）。
      if (bundle?.aodReady && bundle.aodPending) {
        bundle.aodReady.then(async () => {
          await applyRebuilt(bundle, '气溶胶数据已补全，结果已更新');
        }).catch(() => {});
      }
      // 秒出的旧缓存会带一个后台刷新 Promise；新数据回来直接静默替换界面。
      if (bundle?.refreshPromise) {
        bundle.refreshPromise.then(async (freshBundle) => {
          if (!freshBundle) return;
          await applyRebuilt(freshBundle, '已更新为最新数据');
        }).catch(() => {});
      }

      const slot = vm.slots.find((s) => s.key === slotKey);
      if (slot && !slot.empty) {
        mapCtrl.setRay(lat, lon, slot.azimuthDeg);
      } else {
        mapCtrl.clearRay();
      }

      if (vm.warnings?.length) ui.setStatus(vm.warnings[0]);
      if (soft) ui.toast('已刷新为最新数据');
      return true;
    } catch (err) {
      if (my !== token) return false;
      if (err?.name === 'AbortError') return false;
      if (soft) {
        ui.toast(`刷新失败：${err?.message || err}，已保留上次结果`);
        return false;
      }
      ui.renderEmpty('数据没取到', `可以重试，或换个点位再点一次（${err.message || err}）`);
      mapCtrl.clearRay();
      return false;
    } finally {
      if (soft) ui.setRefreshBusy?.(false);
    }
  }

  // ---------------------------------------------------------------- 定位
  /** 定位失败兜底顺序：默认常驻城市 → 上次访问城市 → 广州。 */
  function resolveFallbackCity() {
    const home = settings.get('homeCity');
    if (home) return { ...home, source: 'home', sourceLabel: '常驻城市' };
    const last = settings.get('lastCity');
    if (last) return { ...last, source: 'last', sourceLabel: '上次查看的城市' };
    return { ...DEFAULT_CITY, source: 'default', sourceLabel: '默认城市' };
  }

  /** 首屏球面缩放：桌面 2.2、窄屏 1.25（2.2 时拖拽角速度适中，接近谷歌地球手感）。 */
  function globeBootZoom() {
    return window.innerWidth <= 768 ? 1.25 : 2.2;
  }

  /**
   * 首屏定位：先预加载兜底城市让 1 秒内有真实数据，同时并行请求浏览器定位。
   * 定位成功 → 无缝切到「我的位置」；被拒 / 3 秒超时 → 保留兜底城市并温和提示。
   */
  function locate() {
    token++;
    if (currentCtrl) { currentCtrl.abort(); currentCtrl = null; }
    // 首屏：完整 3D 地球，中心放在亚太（Himawari-9 覆盖区）
    mapCtrl.flyTo(20, 125, globeBootZoom(), mapCtrl.panelInset(), { duration: 0 });
    syncStarfield();

    const fallback = resolveFallbackCity();
    let fallbackStarted = false;
    let fallbackPromise = null;
    let settled = false;
    let hardTimer = 0;
    let previewHintTimer = 0;

    const startFallback = () => {
      if (fallbackStarted) return;
      fallbackStarted = true;
      // 先只更新面板与标点，不移动地球；确认定位失败后再把地球飞过去
      fallbackPromise = loadSite({
        lat: fallback.lat,
        lon: fallback.lon,
        name: fallback.name,
        zoom: 10,
        skipFly: true,
        noPan: true,
      });
    };

    const finishFallback = (reason) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      clearTimeout(previewHintTimer);
      if (!fallbackStarted) startFallback();
      const why = reason === 'denied' ? '定位被拒绝'
        : reason === 'timeout' ? '定位超时'
          : reason === 'unsupported' ? '设备不支持定位' : '暂时无法定位';
      const label = fallback.sourceLabel;
      ui.toast(`${why}，已为你展示${label}：${fallback.name}`);
      // 定位失败确认后，把地球飞到兜底城市
      mapCtrl.flyTo(fallback.lat, fallback.lon, globeBootZoom(), mapCtrl.panelInset(), { duration: 1.1 });
      Promise.resolve(fallbackPromise).then((ok) => {
        if (ok === false) return;
        if (vm && vm.name === fallback.name) {
          ui.setStatus(`${why}，已展示${label}：${fallback.name}`);
        }
      });
    };

    // 立即并行预加载兜底城市，保证首屏 1 秒内看到真实数据
    startFallback();

    if (!navigator.geolocation) {
      finishFallback('unsupported');
      return;
    }

    // 定位请求发出后稍等片刻再提示「先展示」，避免秒成功的定位也弹提示
    previewHintTimer = setTimeout(() => {
      if (settled) return;
      ui.toast(`正在定位，先展示${fallback.sourceLabel}：${fallback.name}`);
    }, 450);

    // 硬超时兜底：geolocation 的 timeout 在 iOS Safari 上不可靠，自己再设一道 3 秒闸
    hardTimer = setTimeout(() => finishFallback('timeout'), LOCATE_TIMEOUT_MS);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        clearTimeout(previewHintTimer);
        const { latitude, longitude } = pos.coords;
        // 定位来自浏览器（IP/系统定位）。开 VPN 时会被定位到境外，
        // 与浏览器本地时区偏差超过 3 小时就提示，让用户知道可以点地图修正。
        const tzMismatch = (() => {
          try {
            const now = new Date();
            const browserOffset = -now.getTimezoneOffset() / 60;
            const locOffset = Math.round(longitude / 15);
            const diff = Math.abs(browserOffset - locOffset);
            return diff > 3 && Math.abs(browserOffset) > 0.5;
          } catch { return false; }
        })();
        if (tzMismatch) {
          ui.toast('定位结果与本地时区相差较大（可能受 VPN 影响），可点击地图或搜索地点修正');
        }
        // 定位成功也保持在 3D 地球视角，不再直接拉到 zoom10 平面街道图
        mapCtrl.flyTo(latitude, longitude, globeBootZoom(), mapCtrl.panelInset(), {
          duration: 1.2,
        });
        loadSite({
          lat: latitude, lon: longitude, name: '我的位置', zoom: 10, skipFly: true,
          noPan: true,
        });
      },
      (err) => {
        finishFallback(err?.code === 1 ? 'denied' : (err?.code === 3 ? 'timeout' : 'failed'));
      },
      { timeout: LOCATE_TIMEOUT_MS, maximumAge: 60000, enableHighAccuracy: false },
    );
  }

  // ---------------------------------------------------------------- 侧边栏折叠
  const COLLAPSE_KEY = 'afterglow.panel-collapsed';
  const panelEl = document.getElementById('panel');
  const btnCollapse = document.getElementById('btn-collapse');

  const btnExpand = document.getElementById('panel-expand');

  function setCollapsed(on) {
    if (!panelEl || !btnCollapse) return;
    panelEl.classList.toggle('is-collapsed', on);
    document.body.classList.toggle('panel-collapsed', on);
    btnCollapse.setAttribute('aria-expanded', String(!on));
    btnCollapse.setAttribute('aria-label', on ? '展开面板' : '折叠面板');
    btnCollapse.title = on ? '展开面板' : '折叠面板';
    if (btnExpand) btnExpand.setAttribute('aria-hidden', String(!on));
    try {
      localStorage.setItem(COLLAPSE_KEY, on ? '1' : '0');
    } catch {
      /* 忽略 */
    }
    // 面板宽度固定、只用 transform 滑出：同步读一次占位宽（无过渡宽度），
    // 直接算终态 inset 交给 MapLibre 做 260ms easeTo，不再 resize() 整张地图。
    const inset = on ? 0 : mapCtrl.panelInset();
    document.documentElement.style.setProperty('--panel-inset', `${inset}px`);
    mapCtrl.setInset(inset, { animate: true });
    syncStarfield();
  }

  if (btnCollapse) {
    btnCollapse.addEventListener('click', () => {
      setCollapsed(!panelEl.classList.contains('is-collapsed'));
    });
    btnExpand?.addEventListener('click', () => setCollapsed(false));
    // 恢复上次状态（桌面端才折叠，移动端用抽屉）
    try {
      if (localStorage.getItem(COLLAPSE_KEY) === '1' && window.innerWidth > 768) {
        setCollapsed(true);
      }
    } catch {
      /* 忽略 */
    }
  }

  // ---------------------------------------------------------------- 搜索
  const { input, list } = ui.getSearchEls();
  bindSearch({
    input,
    list,
    onPick: (item) => loadSite({ lat: item.lat, lon: item.lon, name: item.name, zoom: 11 }),
    onPrefetch: (lat, lon) => prefetchSite(lat, lon, async () => null),
  });

  // ---------------------------------------------------------------- 快捷键
  function isTypingTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const active = document.activeElement;
    const typing = isTypingTarget(active);

    if (e.key === 'Escape') {
      if (typing) active.blur();
      if (list) list.hidden = true;
      return;
    }
    if (typing) return;
    if (ui.hasOpenOverlay?.()) return;

    if (e.key === '/') {
      e.preventDefault();
      if (input) {
        input.focus();
        input.select?.();
      }
      return;
    }
    if (e.code === 'Space' || e.key === ' ') {
      // 空格始终控制时光滑块播放/暂停；焦点正停在播放按钮上时走原生点击（结果相同）
      if (active && active.id === 'timeline-play') return;
      e.preventDefault();
      ui.toggleTimelinePlay?.();
      return;
    }
    if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      toggleSatellite();
      return;
    }
    if (['1', '2', '3', '4'].includes(e.key)) {
      if (!vm) return;
      const target = vm.slots?.[Number(e.key) - 1];
      if (target) {
        e.preventDefault();
        selectSlot(target.key);
      }
    }
  });

  // ---------------------------------------------------------------- 左下角版权信息浮层
  // 按钮固定 26×26 不动，面板绝对定位只做 opacity/transform，不触发重排、不推地图。
  const attribRoot = document.getElementById('map-attrib');
  const attribToggle = document.getElementById('map-attrib-toggle');
  const attribPanel = document.getElementById('map-attrib-panel');
  const setAttribOpen = (open) => {
    if (!attribRoot || !attribToggle || !attribPanel) return;
    attribRoot.classList.toggle('is-open', open);
    attribToggle.setAttribute('aria-expanded', String(open));
    attribPanel.setAttribute('aria-hidden', String(!open));
  };
  attribToggle?.addEventListener('click', (e) => {
    e.stopPropagation();
    setAttribOpen(!attribRoot.classList.contains('is-open'));
  });
  let attribDismissAt = 0;
  document.addEventListener('pointerdown', (e) => {
    if (attribRoot?.classList.contains('is-open') && !attribRoot.contains(e.target)) {
      setAttribOpen(false);
      attribDismissAt = performance.now();
    }
  }, true);
  // 点击地图空白处只负责收起版权浮层，不让同一击穿透去改选地图点位。
  document.addEventListener('click', (e) => {
    if (!attribDismissAt) return;
    const expired = performance.now() - attribDismissAt > 400;
    attribDismissAt = 0;
    if (expired || attribRoot?.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && attribRoot?.classList.contains('is-open')) setAttribOpen(false);
  });

  // ---------------------------------------------------------------- 启动
  // 应用持久化设置：底图风格 / 画质档位
  mapCtrl.setBaseStyle(settings.get('baseStyle'));
  mapCtrl.setQuality(settings.get('quality'));
  syncAllLayerSettings(settings.getAll());
  starfield.setQuality?.(settings.get('quality'));
  theme.refresh();
  // 每 60 秒检查一次所选地点的太阳高度角，跨档才更新色调。
  // 只在没有选中时段时用"此刻"；选中某个时段后色调跟该事件时刻走，
  // 否则用户切到"今晚晚霞"会被轮询立刻打回当下的白天色调。
  theme.startPolling(() => {
    if (!vm) return null;
    if (timeMode === 'now' && !Number.isFinite(scrubElev)) {
      const pNow = solarPosition(new Date(), vm.latitude, vm.longitude);
      return pNow ? { elevation: pNow.elevation, azimuth: pNow.azimuth } : null;
    }
    if (Number.isFinite(scrubElev)) {
      const slot = vm.slots.find((s) => s.key === slotKey);
      return { elevation: scrubElev, azimuth: slot?.azimuthDeg };
    }
    if (slotKey) {
      const slot = vm.slots.find((s) => s.key === slotKey);
      if (slot && !slot.empty && Number.isFinite(slot.elevationDeg)) {
        return { elevation: slot.elevationDeg, azimuth: slot.azimuthDeg };
      }
    }
    const p = solarPosition(new Date(), vm.latitude, vm.longitude);
    return p ? { elevation: p.elevation, azimuth: p.azimuth } : null;
  });
  /** 刷新页面 / 打开直链时，用已记住的常驻、上次城市或收藏还原地名，别把自家机位叫成「分享机位」。 */
  function knownPlaceName(lat, lon) {
    const candidates = [
      settings.get('homeCity'),
      settings.get('lastCity'),
      ...(favorites.getAll?.() || []),
    ];
    for (const c of candidates) {
      if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) continue;
      if (Math.abs(c.lat - lat) <= 0.01 && Math.abs(c.lon - lon) <= 0.01 && c.name) return c.name;
    }
    return '分享机位';
  }

  // 首屏先用兜底地点此刻的太阳高度角把天色定下来，避免夜里先闪一下白底再转深色。
  try {
    const gLat = Number(new URLSearchParams(window.location.search).get('lat'));
    const gLon = Number(new URLSearchParams(window.location.search).get('lon'));
    const guess = (Number.isFinite(gLat) && Number.isFinite(gLon))
      ? { lat: gLat, lon: gLon }
      : (settings.get('homeCity') || settings.get('lastCity') || DEFAULT_CITY);
    const p0 = solarPosition(new Date(), guess.lat, guess.lon);
    if (p0 && Number.isFinite(p0.elevation)) {
      theme.setSun(p0.elevation, p0.azimuth, true);
      mapCtrl.setTime(new Date());
      starfield?.setTime?.(new Date());
      mapCtrl.setSurface(theme.getSurface());
    }
  } catch { /* 忽略，等真实数据回来后校正 */ }

  // 直达参数：?lat=&lon=&slot= 优先，其次默认常驻城市，最后才走定位
  const bootParams = new URLSearchParams(window.location.search);
  const bootLat = Number(bootParams.get('lat'));
  const bootLon = Number(bootParams.get('lon'));
  const home = settings.get('homeCity');
  if (bootParams.has('lat') && bootParams.has('lon')
    && Number.isFinite(bootLat) && Number.isFinite(bootLon)
    && Math.abs(bootLat) <= 90 && Math.abs(bootLon) <= 180) {
    mapCtrl.flyTo(bootLat, bootLon, globeBootZoom(), mapCtrl.panelInset(), { duration: 0 });
    syncStarfield();
    loadSite({ lat: bootLat, lon: bootLon, name: knownPlaceName(bootLat, bootLon), zoom: globeBootZoom(), skipFly: true });
  } else if (home) {
    mapCtrl.flyTo(home.lat, home.lon, globeBootZoom(), mapCtrl.panelInset(), { duration: 0 });
    syncStarfield();
    loadSite({ lat: home.lat, lon: home.lon, name: home.name, zoom: globeBootZoom(), skipFly: true });
  } else {
    locate();
  }

  // 窗口变化时刷新地图尺寸（抽屉拖拽会改可视区）
  window.addEventListener('resize', () => {
    document.documentElement.style.setProperty('--panel-inset', `${mapCtrl.panelInset()}px`);
    mapCtrl.invalidate();
  });
  // 启动时初始化一次（面板可见）
  document.documentElement.style.setProperty('--panel-inset', `${mapCtrl.panelInset()}px`);

  // 左上角品牌按钮：同页返回（不整页重载，避免左上控件闪白）；有常驻城市则回常驻，否则回全球视角
  document.getElementById('brand-home')?.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    const homeCity = settings.get('homeCity');
    if (homeCity) loadSite({ lat: homeCity.lat, lon: homeCity.lon, name: homeCity.name, zoom: globeBootZoom(), skipFly: true });
    const m = mapCtrl.map;
    if (m && typeof m.easeTo === 'function') {
      m.easeTo({ center: [homeCity?.lon ?? 105, homeCity?.lat ?? 20], zoom: globeBootZoom(), bearing: 0, pitch: 0, duration: 240 });
    }
    ui.toast(homeCity ? `回到常驻城市：${homeCity.name}` : '已回到全球视角');
  });

  // 暴露给测试脚本（渲染序号 + 状态）
  window.__afterglow = {
    renderSeq: () => ui.renderSeq(),
    getVm: () => vm,
    getSlotKey: () => slotKey,
    loadSite,
    selectSlot,
    theme,
    mapCtrl,
    starfield,
    meteor,
    models: MODELS,
    satellite,
    locate,
    settings,
    favorites,
    ui,
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', main);
} else {
  main();
}
