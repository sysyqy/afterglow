/**
 * afterglow 轻量 Service Worker。
 *
 * 目标：断网 / 弱网也能秒开界面并查看最近缓存的机位数据。
 * - 页面导航：网络优先（最多等 3.5 秒），拿到新 HTML 立刻更新缓存；真正断网才回退缓存；
 * - 静态外壳：只复用与当前 VERSION 匹配的缓存；页面请求的 ?v= 版本不一致时直接打网络，
 *   绝不让旧 SW 把旧 JS/CSS 塞给新版本 HTML；
 * - MapLibre 本体已随仓库本地托管（web/vendor/maplibre），与外壳一起预缓存；
 * - 底图瓦片 / 字体：访问过就进运行时缓存，离线时尽量复用；
 * - 气象 / 卫星 / 搜索 API 不在这里缓存（机位数据由 localStorage 缓存负责）。
 * 更新版本号：与 index.html 的 ?v= 静态资源版本保持一致。
 */

const VERSION = '202612171437';
const SHELL_CACHE = `afterglow-shell-${VERSION}`;
const RUNTIME_CACHE = `afterglow-runtime-${VERSION}`;
const TILE_CACHE = `afterglow-tiles-${VERSION}`;
const MAX_TILE_ENTRIES = 260;

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/tokens.css',
  './css/tint.css',
  './css/layout.css',
  './css/components.css',
  './css/motion.css',
  './css/upgrade.css',
  './css/redesign.css',
  './css/v6.css',
  './css/system.css',
  './css/v5.css',
  './js/boot-guard.js',
  './js/main.js',
  './js/core/astro.js',
  './js/core/compass.js',
  './js/core/nighttile.js',
  './js/core/siteTime.js',
  './js/core/optics.js',
  './js/core/raymarch.js',
  './js/core/scoring.js',
  './js/core/slotcalc.js',
  './js/map/controller.js',
  './js/map/local-earth.js',
  './js/map/polar-tiles.js',
  './js/map/starfield.js',
  './js/map/meteor.js',
  './js/map/night-overlay.js',
  './js/services/compute-client.js',
  './js/services/geocoding.js',
  './js/services/satellite.js',
  './js/services/slots.js',
  './js/services/weather.js',
  './js/state/favorites.js',
  './js/state/settings.js',
  './js/state/theme.js',
  './js/ui/poster-export.js',
  './js/ui/profile-canvas.js',
  './js/ui/renderer.js',
  './js/ui/viewmodel.js',
  './js/workers/compute.worker.js',
  './assets/earth-day.jpg',
  './assets/logo.svg',
  './assets/icon-180.png',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/og-image.png',
  './vendor/maplibre/maplibre-gl.css',
  './vendor/maplibre/maplibre-gl.mjs',
  './vendor/maplibre/maplibre-gl-worker.mjs',
];


const TILE_HOSTS = [
  'tiles.openfreemap.org',
  'server.arcgisonline.com',
  'basemaps.cartocdn.com',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    await Promise.all(SHELL_ASSETS.map(async (url) => {
      try {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (res && (res.ok || res.type === 'opaque')) await shell.put(url, res);
      } catch { /* 单文件失败不阻塞安装 */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((k) => k.startsWith('afterglow-') && ![SHELL_CACHE, RUNTIME_CACHE, TILE_CACHE].includes(k))
      .map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

function isTileRequest(url) {
  return TILE_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
}

async function putWithLimit(cacheName, request, response, limit) {
  try {
    const cache = await caches.open(cacheName);
    await cache.put(request, response);
    if (limit && Number.isFinite(limit)) {
      const keys = await cache.keys();
      if (keys.length > limit) {
        await Promise.all(keys.slice(0, keys.length - limit).map((k) => cache.delete(k)));
      }
    }
  } catch { /* quota / opaque 失败忽略 */ }
}

async function handleNavigation(event) {
  const request = event.request;
  const cache = await caches.open(SHELL_CACHE);
  const cached = (await cache.match('./index.html')) || (await cache.match('./'));
  const network = fetch(request, { cache: 'no-store' })
    .then(async (res) => {
      if (res && res.ok) {
        await cache.put('./index.html', res.clone());
      }
      return res;
    })
    .catch(() => null);

  if (!cached) {
    const res = await network;
    if (res) return res;
    return new Response(
      '<!doctype html><meta charset="utf-8"><title>afterglow 离线</title><body style="font-family:system-ui;padding:24px">离线且暂无缓存，连上网络后再试一次。</body>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }
  // 在线时网络优先：等新 HTML 最多 3.5 秒；真断网/极慢才退回缓存壳。
  const fresh = await Promise.race([
    network,
    new Promise((resolve) => setTimeout(() => resolve(null), 3500)),
  ]);
  if (fresh) return fresh;
  event.waitUntil(network.then(() => undefined));
  return cached;
}

async function handleShellAsset(request) {
  const cache = await caches.open(SHELL_CACHE);
  const reqUrl = new URL(request.url);
  const requestedV = reqUrl.searchParams.get('v');
  // 页面带 ?v= 且版本不是这个 SW 的版本：说明页面已被更新的发布接管，
  // 当前旧 SW 绝不能拿自己的旧缓存冒充新资源；直接网络取新文件（离线才退旧缓存）。
  if (requestedV && requestedV !== VERSION) {
    try {
      return await fetch(request, { cache: 'no-store' });
    } catch {
      const fallback = await cache.match(request, { ignoreSearch: true });
      if (fallback) return fallback;
      throw new Error('offline and version mismatch');
    }
  }
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  try {
    const res = await fetch(request);
    if (res && res.ok) {
      const key = new URL(request.url);
      key.search = '';
      await cache.put(key.toString(), res.clone());
    }
    return res;
  } catch {
    const fallback = await cache.match(request, { ignoreSearch: true });
    if (fallback) return fallback;
    throw new Error('offline and not cached');
  }
}

async function refreshRuntime(request, limit) {
  try {
    const res = await fetch(request);
    if (res && (res.ok || res.type === 'opaque')) {
      const cacheName = limit === MAX_TILE_ENTRIES ? TILE_CACHE : RUNTIME_CACHE;
      await putWithLimit(cacheName, request, res.clone(), limit);
    }
    return res;
  } catch {
    return null;
  }
}

async function handleRuntime(request, event) {
  const rt = await caches.open(RUNTIME_CACHE);
  const cached = await rt.match(request);
  if (cached) {
    event.waitUntil(refreshRuntime(request, 80).then(() => undefined).catch(() => {}));
    return cached;
  }
  const res = await refreshRuntime(request, 80);
  if (res) return res;
  throw new Error('runtime offline');
}

async function handleTile(request, event) {
  const cache = await caches.open(TILE_CACHE);
  const cached = await cache.match(request);
  if (cached) {
    event.waitUntil(refreshRuntime(request, MAX_TILE_ENTRIES).then(() => undefined).catch(() => {}));
    return cached;
  }
  const res = await refreshRuntime(request, MAX_TILE_ENTRIES);
  if (res) return res;
  throw new Error('tile offline');
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.pathname.endsWith('/sw.js')) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(event));
    return;
  }

  // 同源应用文件
  if (url.origin === self.location.origin) {
    // API 类（如果有）不缓存；当前全部静态资源走壳缓存
    event.respondWith(handleShellAsset(request));
    return;
  }

  // 地图瓦片 / 字体：访问过就缓存
  if (isTileRequest(url)) {
    event.respondWith(handleTile(request, event));
    return;
  }

  // 气象、搜索、卫星、地形 API 一律直连，不进 SW 缓存
});