/**
 * 应用入口与状态编排。
 *
 * 职责
 * ----
 * - 初始化地图、主题、搜索、卫星图层
 * - 定位 → 点选 → 搜索 三条入口都汇到 `loadSite()`
 * - 用 AbortController + 递增 token 保证最后一次操作一定生效
 *
 * 不做默认城市：打开页面先尝试定位，拒绝或失败就优雅提示用户
 * 直接点击地图或搜索任意机位，绝不卡死在"正在定位"。
 */

import { solarPosition } from './core/astro.js?v=202612162306';
import { createMapController } from './map/controller.js?v=202612162306';
import { createStarfield } from './map/starfield.js?v=202612162306';
import { computeSlotsAsync } from './services/compute-client.js?v=202612162306';
import { reverseGeocode, bindSearch, prefetchSite, takePrefetch } from './services/geocoding.js?v=202612162306';
import { createSatelliteLayer } from './services/satellite.js?v=202612162306';
import { deriveAllSlots, fetchAllSlots } from './services/slots.js?v=202612162306';
import { MODELS, clearCache as clearWeatherCache } from './services/weather.js?v=202612162306';
import { createTheme } from './state/theme.js?v=202612162306';
import { createSettings } from './state/settings.js?v=202612162306';
import { createFavorites } from './state/favorites.js?v=202612162306';
import { createRenderer } from './ui/renderer.js?v=202612162306';
import { assembleViewModel, pickDefaultSlot } from './ui/viewmodel.js?v=202612162306';

/** 定位超时（毫秒）。 */
/** 定位硬超时：3 秒。超时立刻落到空态提示，绝不让用户卡在「正在定位」。 */
const LOCATE_TIMEOUT_MS = 3000;

/** 空态唯一提示语：定位中、超时、被拒都用这一句，不附带任何预设城市按钮。 */
const EMPTY_HINT = '点击地球任意位置，或在上方搜索地点查看朝晚霞';

const $ = (id) => document.getElementById(id);

function main() {
  const root = document.documentElement;
  let mapCtrl = null;
  let starfield = null;

  // ---------------------------------------------------------------- 设置与收藏
  const settings = createSettings();
  const favorites = createFavorites();
  const initialSky = settings.get('skyMode');
  const theme = createTheme({
    root,
    initialSkyMode: initialSky === 'dark' || initialSky === 'light' ? initialSky : 'sky',
    onSurfaceChange: (surface) => {
      if (mapCtrl) mapCtrl.setSurface(surface);
      if (starfield?.redraw) starfield.redraw();
    },
    // 主题切换后地图、星空与剖面图都要重绘（它们按 CSS 变量取色）
    onRedraw: () => {
      if (mapCtrl) mapCtrl.redrawTiles();
      if (starfield?.redraw) starfield.redraw();
      if (ui && typeof ui.redrawTheme === 'function') ui.redrawTheme();
    },
  });

  // ---------------------------------------------------------------- 地图
  let pickSeq = 0;
  let pickCtrl = null;
  mapCtrl = createMapController({
    containerId: 'map',
    surface: theme.getSurface(),
    onPick: async (lat, lon) => {
      // 反向地理编码解析真实城市名；请求带 AbortController + 序列号防旧响应覆盖
      const seq = ++pickSeq;
      if (pickCtrl) pickCtrl.abort();
      pickCtrl = new AbortController();
      const coords = `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
      const resolved = await reverseGeocode(lat, lon, { signal: pickCtrl.signal })
        .catch(() => null);
      if (seq !== pickSeq) return;
      loadSite({ lat, lon, name: resolved?.name || coords });
    },
  });

  // ---------------------------------------------------------------- 渲染器
  let lastSite = null;

  const ui = createRenderer({
    onSlotPick: (key) => selectSlot(key),
    onRetry: () => {
      if (lastSite) loadSite(lastSite);
    },
    onThemeSwitch: (mode, btn) => {
      // 点哪档就是哪档。
      // 旧版点在已选中档位上会反转（浅色下点「浅色」→ 变深色），
      // 而滑块已经先移到被点的按钮上，导致控件显示"浅色已选"实际是深色
      // ——这正是真机反馈"选了浅色却是深色"的直接原因。
      theme.switchWithTransition(btn, mode).then(() => {
        settings.set('skyMode', mode);
        ui.syncThemeSeg(theme.getMode());
        // 滑块以 aria-pressed 为准再对齐一次
        const active = document.querySelector('#theme-seg .segmented-btn[aria-pressed="true"]');
        if (active) ui.moveThemePill?.(active);
        // 切换完成后再同步一次地图底图（幂等：图层已是目标状态时不做任何更新）。
        // 旧版在 260ms 后再补一次，是为对冲 isStyleLoaded 排队造成的漂移；
        // 现在 setSurface 不再等瓦片加载，不需要延时补刀。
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
        mapCtrl.setTime(new Date(ms));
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
    onApplySettings: (patch) => applySettings(patch),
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
    onClearCache: () => {
      clearWeatherCache();
      try { sessionStorage.clear(); } catch { /* 忽略 */ }
      if ('caches' in window) {
        caches.keys().then((keys) => keys.forEach((k) => caches.delete(k))).catch(() => {});
      }
      ui.toast('缓存已清空');
    },
    onCopyLink: () => buildShareUrl(),
  });
  ui.renderThemeSeg(theme.getMode());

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

  /** 3D 模式（zoom < 10）显示星空，2D 平面隐藏。 */
  function syncStarfield() {
    const is3D = mapCtrl.zoom() < 10;
    starfield.setVisible(is3D);
    if (is3D) starfield.update();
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
  let satelliteReady = false;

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
    if (satelliteOn) satellite.refreshFor(mapCtrl.centerLon(), mapCtrl.centerLat());
  });

  // ---------------------------------------------------------------- 状态
  let vm = null;
  let slotKey = null;
  let token = 0;
  let currentCtrl = null;
  /** 时间轴拖动选中的帧太阳高度角（null = 未拖动，用时段事件时刻）。 */
  let scrubElev = null;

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
    ui.render(vm, slotKey);
    refreshSky();
    syncUrl();
    const slot = vm.slots.find((s) => s.key === key);
    if (slot && !slot.empty) {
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
      if (slotKey) url.searchParams.set('slot', slotKey);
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

  /** 应用设置项并联动到地图 / 主题 / 界面。 */
  function applySettings(patch) {
    settings.update(patch);
    const s = settings.getAll();
    if ('skyMode' in patch) {
      theme.setSkyMode(s.skyMode);
      ui.syncThemeSeg(theme.getMode());
      const active = document.querySelector('#theme-seg .segmented-btn[aria-pressed="true"]');
      if (active) ui.moveThemePill?.(active);
      mapCtrl.setSurface(theme.getSurface());
    }
    if ('baseStyle' in patch) mapCtrl.setBaseStyle(s.baseStyle);
    if ('quality' in patch) {
      mapCtrl.setQuality(s.quality);
      starfield.setQuality?.(s.quality);
    }
    if ('timeFormat' in patch && vm) ui.render(vm, slotKey);
    ui.refreshSettings();
  }

  /**
   * 加载某地点并渲染。
   *
   * 递增 token + AbortController：连点时旧请求会被 abort，
   * 且即使旧响应晚到也会因 token 不匹配被丢弃，最后一次点选一定生效。
   */
  async function loadSite({ lat, lon, name, zoom, skipFly = false, noPan = false }) {
    lastSite = { lat, lon, name, zoom, skipFly, noPan };
    scrubElev = null;
    const my = ++token;
    if (currentCtrl) currentCtrl.abort();
    currentCtrl = new AbortController();
    const { signal } = currentCtrl;

    ui.renderLoading(name);
    mapCtrl.setPoint(lat, lon, noPan ? undefined : zoom, name);

    try {
      const now = new Date();
      // 新数据层：一次 fetchSiteBundle 拿全（含时区），四个时段共用一份数据包，
      // 每个时段按自己的方位角和时刻 deriveSite。不再需要探针。
      const { slots: slotResults, bundle, utcOffsetHours } = await fetchAllSlots({
        latitude: lat,
        longitude: lon,
        now,
        signal,
      });
      if (my !== token) return;

      const built = assembleViewModel({
        name,
        latitude: lat,
        longitude: lon,
        utcOffsetHours,
        elevationM: bundle?.site?.elevation ?? 0,
        slotResults,
        ...(await computeSlotsAsync(slotResults, utcOffsetHours)),
        now,
      });
      if (my !== token) return;

      vm = built;
      slotKey = pickDefaultSlot(vm, now);
      // URL 带了 slot 参数则优先
      const urlSlot = new URLSearchParams(window.location.search).get('slot');
      if (urlSlot && vm.slots.some((s) => s.key === urlSlot && !s.empty)) slotKey = urlSlot;
      ui.render(vm, slotKey);
      refreshSky();
      syncUrl();
      favorites.updateScores(vm);
      ui.refreshFavorites();

      // AOD/AQI 到位后静默重算四个时段（首屏只等 1.2 秒，到不了就先用缺省值 0.15，
      // 真实值到了再刷新——否则 AQI 永远显示空、AOD 永远走 fallback）。
      if (bundle?.aodReady && bundle.aodPending) {
        const myToken = my;
        bundle.aodReady.then(async () => {
          if (myToken !== token || !vm) return;
          const fresh = deriveAllSlots(bundle, lat, lon, now);
          const parts = await computeSlotsAsync(fresh, utcOffsetHours);
          if (myToken !== token || !vm) return;
          const rebuilt = assembleViewModel({
            name, latitude: lat, longitude: lon, utcOffsetHours,
            elevationM: bundle?.site?.elevation ?? 0,
            slotResults: fresh, ...parts, now,
          });
          vm = rebuilt;
          ui.render(vm, slotKey);
          refreshSky();
        }).catch(() => {});
      }

      const slot = vm.slots.find((s) => s.key === slotKey);
      if (slot && !slot.empty) {
        mapCtrl.setRay(lat, lon, slot.azimuthDeg);
      } else {
        mapCtrl.clearRay();
      }

      // 桌面端把机位放到剩余区域中心，别被右侧面板挡住。
      // 用户主动点选/搜索时飞过去；开局定位已经飞过，不再重复。
      const inset = mapCtrl.panelInset();
      if (inset > 0 && typeof zoom === 'number' && !skipFly) {
        mapCtrl.flyTo(lat, lon, zoom, inset);
      }

      if (vm.warnings?.length) ui.setStatus(vm.warnings[0]);
    } catch (err) {
      if (my !== token) return;
      if (err?.name === 'AbortError') return;
      ui.renderEmpty('数据没取到', `可以重试，或换个点位再点一次（${err.message || err}）`);
      mapCtrl.clearRay();
    }
  }

  // ---------------------------------------------------------------- 定位
  /**
   * 第 4 节：开局先显示整颗地球（相机约 25000 km），拿到定位后再
   * 用 Google Earth 式的"先扬后抑"曲线飞到本地。
   *
   * 不要开局就飞——要等定位结果，否则用户看到的是无意义的飞行。
   */
  function locate() {
    // 重新定位要中止正在进行的点测加载，避免旧请求晚到覆盖新结果
    token++;
    if (currentCtrl) { currentCtrl.abort(); currentCtrl = null; }
    // 首屏：完整 3D 地球。
    // 中心放在亚太（经度 125°E）——Himawari-9 覆盖区，开卫星云图时不会
    // 落在欧洲非洲的无覆盖区。旧值 flyTo(0, 20) 是 (lat=0, lon=20)，
    // 中心在非洲，enable() 直接判定无覆盖返回。
    mapCtrl.flyTo(20, 125, 1.6, mapCtrl.panelInset(), { duration: 0 });
    syncStarfield();

    if (!navigator.geolocation) {
      ui.renderEmpty('请选择位置', EMPTY_HINT);
      return;
    }
    ui.renderEmpty('正在定位…', EMPTY_HINT);
    // 硬超时兜底：geolocation 的 timeout 在 iOS Safari 上不可靠，
    // 自己再设一道 3 秒闸，超时立刻落到空态提示。
    let settled = false;
    const hardTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      ui.renderEmpty('请选择位置', EMPTY_HINT);
    }, LOCATE_TIMEOUT_MS);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        const { latitude, longitude } = pos.coords;
        // 定位来自浏览器（IP/系统定位）。开 VPN 时会被定位到境外，
        // 与浏览器本地时区偏差超过 3 小时就提示，让用户知道可以点地图修正。
        const tzMismatch = (() => {
          try {
            const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
            const now = new Date();
            const browserOffset = -now.getTimezoneOffset() / 60;
            const locOffset = Math.round(longitude / 15);
            // 仅当浏览器时区不是 UTC（UTC 可能是未知）时比较
            const diff = Math.abs(browserOffset - locOffset);
            return diff > 3 && Math.abs(browserOffset) > 0.5;
          } catch { return false; }
        })();
        if (tzMismatch) {
          ui.toast('定位结果与本地时区相差较大（可能受 VPN 影响），可点击地图或搜索地点修正');
        }
        // 先扬后抑：curve 大 → 途中先拉高再俯冲（Google Earth 式 zoom-out-then-zoom-in）
        mapCtrl.flyTo(latitude, longitude, 10, mapCtrl.panelInset(), {
          duration: 3.2,
          curve: 1.75,
          zoomOutThenIn: true,
        });
        // setPoint 不传 zoom：传了会立刻 panTo，把飞行曲线压平
        // （实测第一次采样 zoom 已到 6.19，看不到先扬后抑）。
        loadSite({
          lat: latitude, lon: longitude, name: '我的位置', zoom: 10, skipFly: true,
          noPan: true,
        });
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        // 超时与被拒共用同一句极简提示，不再附带预设城市按钮
        ui.renderEmpty('请选择位置', EMPTY_HINT);
      },
      { timeout: LOCATE_TIMEOUT_MS, maximumAge: 60000, enableHighAccuracy: false },
    );
  }

  // ---------------------------------------------------------------- 侧边栏折叠
  const COLLAPSE_KEY = 'afterglow.panel-collapsed';
  const panelEl = document.getElementById('panel');
  const btnCollapse = document.getElementById('btn-collapse');

  function setCollapsed(on) {
    if (!panelEl || !btnCollapse) return;
    panelEl.classList.toggle('is-collapsed', on);
    btnCollapse.setAttribute('aria-expanded', String(!on));
    btnCollapse.setAttribute('aria-label', on ? '展开面板' : '折叠面板');
    btnCollapse.title = on ? '展开面板' : '折叠面板';
    try {
      localStorage.setItem(COLLAPSE_KEY, on ? '1' : '0');
    } catch {
      /* 忽略 */
    }
    // 折叠时地图可视区变宽，MapLibre 要 resize 并更新 padding；
    // 同时把面板占位宽度写给 CSS（缩放控件用 --panel-inset 让位）。
    requestAnimationFrame(() => {
      const inset = mapCtrl.panelInset();
      document.documentElement.style.setProperty('--panel-inset', `${inset}px`);
      mapCtrl.invalidate();
      mapCtrl.setPadding({ right: inset });
      syncStarfield();
    });
  }

  if (btnCollapse) {
    btnCollapse.addEventListener('click', () => {
      setCollapsed(!panelEl.classList.contains('is-collapsed'));
    });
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

  // ---------------------------------------------------------------- 启动
  // 应用持久化设置：底图风格 / 画质档位
  mapCtrl.setBaseStyle(settings.get('baseStyle'));
  mapCtrl.setQuality(settings.get('quality'));
  starfield.setQuality?.(settings.get('quality'));
  theme.refresh();
  // 每 60 秒检查一次所选地点的太阳高度角，跨档才更新色调。
  // 只在没有选中时段时用"此刻"；选中某个时段后色调跟该事件时刻走，
  // 否则用户切到"今晚晚霞"会被轮询立刻打回当下的白天色调。
  theme.startPolling(() => {
    if (!vm) return null;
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
  // 直达参数：?lat=&lon=&slot= 优先，其次默认常驻城市，最后才走定位
  const bootParams = new URLSearchParams(window.location.search);
  const bootLat = Number(bootParams.get('lat'));
  const bootLon = Number(bootParams.get('lon'));
  const home = settings.get('homeCity');
  if (bootParams.has('lat') && bootParams.has('lon')
    && Number.isFinite(bootLat) && Number.isFinite(bootLon)
    && Math.abs(bootLat) <= 90 && Math.abs(bootLon) <= 180) {
    mapCtrl.flyTo(bootLat, bootLon, 10, 0, { duration: 0 });
    syncStarfield();
    loadSite({ lat: bootLat, lon: bootLon, name: '分享机位', zoom: 10, skipFly: true });
  } else if (home) {
    mapCtrl.flyTo(home.lat, home.lon, 10, 0, { duration: 0 });
    syncStarfield();
    loadSite({ lat: home.lat, lon: home.lon, name: home.name, zoom: 10, skipFly: true });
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
    models: MODELS,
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
