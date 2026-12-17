/**
 * V5 交付截图：真实 Chromium 渲染当前 web/ 代码，确定性 mock 外围天气/瓦片；
 * 输出 docs/screenshots/v5/*.jpg（每张 ≤300KB）与 manifest.json。
 * 用法：node tests/e2e/capture_v5_screenshots.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics, installMockRoutes } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'docs', 'screenshots', 'v5');
fs.mkdirSync(OUT, { recursive: true });
let commit = 'unknown';
try { commit = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim(); } catch { /* 忽略 */ }
const capturedAt = new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const manifest = [];
const allDiag = [];

const server = await startServer();
let browser = await launchBrowser();
async function openApp({ viewport = { width: 1440, height: 900 }, theme = 'dark', mobile = false, query = '?lat=23.1291&lon=113.2644', timezoneId = 'Asia/Shanghai', realTiles = true }) {
  const ctx = await browser.newContext({
    viewport, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile,
    colorScheme: theme === 'dark' ? 'dark' : 'light', locale: 'zh-CN', timezoneId,
  });
  await ctx.addInitScript((mode) => {
    try {
      if (!localStorage.getItem('afterglow.settings.v1')) {
        localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: mode, baseStyle: 'satellite', quality: 'high', meteors: true }));
      }
      window.__geo = { calls: 0 };
      Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: (ok, err) => { window.__geo.calls += 1; setTimeout(() => err?.({ code: 1 }), 30); } } });
    } catch { /* 忽略 */ }
  }, theme);
  const page = await ctx.newPage();
  const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
  const tileNet = { esriReq: 0, esriResp: 0, esriOk: 0, ofmResp: 0, ofmOk: 0 };
  page.on('request', (r) => { if (/server\.arcgisonline\.com/.test(r.url())) tileNet.esriReq += 1; });
  page.on('response', (r) => {
    const u = r.url();
    if (/server\.arcgisonline\.com/.test(u)) { tileNet.esriResp += 1; if (r.status() === 200) tileNet.esriOk += 1; }
    if (/tiles\.openfreemap\.org/.test(u)) { tileNet.ofmResp += 1; if (r.status() === 200) tileNet.ofmOk += 1; }
  });
  await installMockRoutes(page, { mockTiles: !realTiles });
  await page.goto(server.url + query, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => !!window.__afterglow?.getVm?.() && document.querySelectorAll('#slots .slot').length === 4 && window.__afterglow?.mapCtrl?.getDiagnostics?.().map?.ready === true, null, { timeout: 30000 });
  if (realTiles) {
    let stable = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 22000) {
      await sleep(400);
      const req = tileNet.esriReq, resp = tileNet.esriResp;
      const loaded = await page.evaluate(() => { try { return window.__afterglow.mapCtrl.map.areTilesLoaded(); } catch { return false; } });
      if (req > 0 && req === resp && loaded) {
        if (!stable) stable = Date.now();
        if (Date.now() - stable > 1400) break;
      } else stable = 0;
    }
    await sleep(900);
  } else {
    await sleep(600);
  }
  // 等待首帧夜半球纹理完成上传与重绘，避免在 60ms CanvasSource 更新窗口内截到旧帧
  try {
    await page.waitForFunction(() => {
      const src = window.__afterglow?.mapCtrl?.map?.getSource?.('night-shading');
      if (!src || !src.texture) return false;
      const tiles = src.tiles || {};
      const keys = Object.keys(tiles);
      return keys.length > 0 && keys.every((k) => tiles[k].state === 'loaded') && !src._playing;
    }, null, { timeout: 5000 });
  } catch (err) { console.warn('night texture wait timeout', err.message); }
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))));
  return { ctx, page, diag, tileNet };
}
async function shot(page, file, meta, extra = {}) {
  const target = path.join(OUT, file);
  await page.waitForTimeout(250);
  await page.screenshot({ path: target, type: 'jpeg', quality: 76 });
  const bytes = fs.statSync(target).size;
  const info = await page.evaluate(() => {
    const mc = window.__afterglow.mapCtrl;
    const d = mc.getDiagnostics();
    const star = window.__afterglow.starfield.getDebugInfo();
    return {
      surface: document.documentElement.dataset.surface,
      zoom: +mc.map.getZoom().toFixed(2),
      center: { lng: +mc.map.getCenter().lng.toFixed(2), lat: +mc.map.getCenter().lat.toFixed(2) },
      place: document.querySelector('#place-name')?.textContent?.trim(),
      meta: document.querySelector('#place-meta')?.textContent?.trim(),
      layers: d.layerPrefs,
      starLayers: star.layers,
      moon: { visible: star.moon.visible, x: star.moon.x, y: star.moon.y, radius: star.moon.radius, elevation: star.moon.elevation, azimuth: star.moon.azimuth, phase: star.moon.phase, illumination: star.moon.illumination, theta: star.moon.theta },
      sun: { visible: star.sun.visible, x: star.sun.x, y: star.sun.y, radius: star.sun.radius, elevation: star.sun.elevation, azimuth: star.sun.azimuth },
    };
  });
  const entry = { file: `docs/screenshots/v5/${file}`, bytes, capturedAt, commit, ...meta, ...info, ...extra };
  manifest.push(entry);
  if (bytes > 300 * 1024) console.warn(`WARN ${file} > 300KB: ${bytes}`);
  console.log(`SHOT ${file} ${bytes}B zoom=${info.zoom} moonVisible=${info.moon.visible}`);
  return entry;
}

try {
  // 1) 桌面深色 / 浅色首屏（广州）
  {
    const dark = await openApp({ theme: 'dark' });
    await shot(dark.page, 'desktop-dark-home.jpg', { scene: '桌面深色首屏 · 广州 · 默认图层', viewport: '1440x900', theme: 'dark', location: '广州 23.1291,113.2644', timezone: 'Asia/Shanghai', tiles: 'real Esri/OpenFreeMap 网络瓦片' }, { tileNet: { ...dark.tileNet } });
    allDiag.push({ scene: 'desktop-dark-home', errors: dark.diag.errors });
    // 设置中心（深色）
    await dark.page.click('#btn-settings');
    await dark.page.waitForFunction(() => !document.querySelector('#settings-overlay').hidden);
    await sleep(450);
    await shot(dark.page, 'desktop-dark-settings.jpg', { scene: '桌面深色设置中心 · 七分组', viewport: '1440x900', theme: 'dark', location: '广州', timezone: 'Asia/Shanghai' });
    await dark.page.click('#btn-settings-close');
    await dark.page.waitForFunction(() => document.querySelector('#settings-overlay').hidden);
    // 参考线：天球赤道 + 黄道 + 银道面
    await dark.page.click('#btn-settings');
    await dark.page.waitForFunction(() => !document.querySelector('#settings-overlay').hidden);
    await sleep(350);
    await dark.page.click('#set-group-reference > summary');
    for (const k of ['showCelestialEquator', 'showEcliptic', 'showGalacticPlane']) {
      await dark.page.click(`.layer-toggle[data-toggle="${k}"]`);
      await dark.page.waitForFunction((key) => document.querySelector(`.layer-toggle[data-toggle="${key}"]`)?.getAttribute('aria-pressed') === 'true', k);
    }
    await dark.page.click('#btn-settings-close');
    await dark.page.waitForFunction(() => document.querySelector('#settings-overlay').hidden);
    await sleep(550);
    await shot(dark.page, 'desktop-dark-reference-lines.jpg', { scene: '桌面深色 · 天球赤道+黄道+银道面三参考线独立开启', viewport: '1440x900', theme: 'dark', location: '广州', timezone: 'Asia/Shanghai', toggles: ['showCelestialEquator', 'showEcliptic', 'showGalacticPlane'] });
    allDiag.push({ scene: 'desktop-dark-reference', errors: dark.diag.errors });
    await dark.ctx.close();
  }
  {
    const light = await openApp({ theme: 'light' });
    await shot(light.page, 'desktop-light-home.jpg', { scene: '桌面浅色首屏 · 广州 · 默认图层', viewport: '1440x900', theme: 'light', location: '广州 23.1291,113.2644', timezone: 'Asia/Shanghai', tiles: 'real Esri/OpenFreeMap 网络瓦片' }, { tileNet: { ...light.tileNet } });
    await light.page.click('#btn-settings');
    await light.page.waitForFunction(() => !document.querySelector('#settings-overlay').hidden);
    await sleep(450);
    await shot(light.page, 'desktop-light-settings.jpg', { scene: '桌面浅色设置中心', viewport: '1440x900', theme: 'light', location: '广州', timezone: 'Asia/Shanghai' });
    allDiag.push({ scene: 'desktop-light', errors: light.diag.errors });
    await light.ctx.close();
  }

  // 2) 地理赤道 / 太阳直射点 / 月球下点独立开启
  {
    const geo = await openApp({ theme: 'dark' });
    await geo.page.click('#btn-settings');
    await geo.page.waitForFunction(() => !document.querySelector('#settings-overlay').hidden);
    await sleep(350);
    for (const k of ['showGeographicEquator', 'showSubsolarPoint', 'showSublunarPoint']) {
      await geo.page.click(`.layer-toggle[data-toggle="${k}"]`);
      await geo.page.waitForFunction((key) => document.querySelector(`.layer-toggle[data-toggle="${key}"]`)?.getAttribute('aria-pressed') === 'true', k);
    }
    await geo.page.click('#btn-settings-close');
    await geo.page.waitForFunction(() => document.querySelector('#settings-overlay').hidden);
    await sleep(600);
    await shot(geo.page, 'desktop-dark-geo-markers.jpg', { scene: '桌面深色 · 地理赤道+太阳直射点+月球下点（地理符号，非天空本体）', viewport: '1440x900', theme: 'dark', location: '广州', timezone: 'Asia/Shanghai', toggles: ['showGeographicEquator', 'showSubsolarPoint', 'showSublunarPoint'] });
    allDiag.push({ scene: 'desktop-geo-markers', errors: geo.diag.errors });
    await geo.ctx.close();
  }

  // 3) 广州正午太阳本体
  {
    const sun = await openApp({ theme: 'dark' });
    await sun.page.evaluate(() => {
      const t = new Date('2026-12-17T04:15:00Z');
      window.__afterglow.starfield.setTime(t);
      window.__afterglow.mapCtrl.setTime(t);
    });
    await sleep(700);
    await shot(sun.page, 'desktop-dark-sun-noon.jpg', { scene: '桌面深色 · 广州当地正午太阳本体（天穹）与地图层面区分', viewport: '1440x900', theme: 'dark', location: '广州', timezone: 'Asia/Shanghai', timeOverrideUtc: '2026-12-17T04:15:00Z' });
    allDiag.push({ scene: 'desktop-sun-noon', errors: sun.diag.errors });
    await sun.ctx.close();
  }

  // 4) 月相：蛾眉月 / 上弦 / 满月 / 下弦（洛杉矶，均在地平线下以上）
  {
    const moon = await openApp({ theme: 'dark', query: '?lat=34.0522&lon=-118.2437', timezoneId: 'America/Los_Angeles' });
    const phases = [
      ['moon-waxing-crescent.jpg', '2026-12-09T17:00:00Z', '蛾眉月（新月后，洛杉矶午后东侧低空）'],
      ['moon-first-quarter.jpg', '2026-12-17T05:00:00Z', '上弦月（洛杉矶傍晚西南天空）'],
      ['moon-full.jpg', '2026-12-24T03:00:00Z', '满月（洛杉矶晚间东侧天空）'],
      ['moon-last-quarter.jpg', '2026-12-30T14:00:00Z', '下弦月（洛杉矶清晨南侧天空）'],
    ];
    for (const [file, iso, label] of phases) {
      await moon.page.evaluate((t) => {
        const d = new Date(t);
        window.__afterglow.starfield.setTime(d);
        window.__afterglow.mapCtrl.setTime(d);
      }, iso);
      await sleep(700);
      await shot(moon.page, file, { scene: `月相 · ${label}`, viewport: '1440x900', theme: 'dark', location: '洛杉矶 34.0522,-118.2437', timezone: 'America/Los_Angeles', timeOverrideUtc: iso });
    }
    allDiag.push({ scene: 'moon-phases', errors: moon.diag.errors });
    await moon.ctx.close();
  }

  // 5) 地球缩放级别与拖动旋转（广州）
  {
    const earth = await openApp({ theme: 'dark' });
    const z0 = await earth.page.evaluate(() => +window.__afterglow.mapCtrl.map.getZoom().toFixed(2));
    await shot(earth.page, 'earth-zoom-default.jpg', { scene: `地球默认视角 zoom ${z0}`, viewport: '1440x900', theme: 'dark', location: '广州', timezone: 'Asia/Shanghai' });
    const levels = [['earth-zoom-1.5x.jpg', 3.3, '1.5× 缩放'], ['earth-zoom-2x.jpg', 4.4, '2× 缩放'], ['earth-zoom-3x.jpg', 6.6, '3× 缩放'], ['earth-zoom-11.jpg', 11, '城市级缩放 z11'], ['earth-zoom-max.jpg', 19, '最大允许缩放 z19']];
    for (const [file, z, label] of levels) {
      await earth.page.evaluate((zoom) => window.__afterglow.mapCtrl.map.jumpTo({ center: [113.2644, 23.1291], zoom }), z);
      await sleep(650);
      try { await earth.page.waitForFunction(() => window.__afterglow.mapCtrl.map.areTilesLoaded() === true, null, { timeout: 15000 }); } catch { /* 记录实况 */ }
      await sleep(1400);
      await shot(earth.page, file, { scene: `地球缩放 · ${label}`, viewport: '1440x900', theme: 'dark', location: '广州 23.1291,113.2644', timezone: 'Asia/Shanghai', requestedZoom: z, tiles: 'real Esri 网络瓦片' }, { tileNet: { ...earth.tileNet } });
    }
    // 缩回全球并真实拖动旋转
    await earth.page.evaluate(() => window.__afterglow.mapCtrl.map.jumpTo({ center: [113.2644, 23.1291], zoom: 2.2 }));
    await sleep(600);
    await earth.page.mouse.move(760, 460);
    await earth.page.mouse.down();
    await earth.page.mouse.move(340, 500, { steps: 24 });
    await earth.page.mouse.up();
    await sleep(700);
    await shot(earth.page, 'earth-rotated-zoomout.jpg', { scene: '地球缩回全球视角后真实拖拽旋转', viewport: '1440x900', theme: 'dark', location: '广州（拖拽后相机中心变化）', timezone: 'Asia/Shanghai' });
    allDiag.push({ scene: 'earth-zoom-rotation', errors: earth.diag.errors });
    await earth.ctx.close();
  }

  // 6) 移动端深色 / 浅色 + 移动端设置
  // 换新浏览器实例，避免同一 Chromium 进程里 20+ WebGL 上下文（MapLibre+星空双上下文）触顶被回收
  await browser.close();
  browser = await launchBrowser();
  {
    const md = await openApp({ theme: 'dark', mobile: true, viewport: { width: 390, height: 844 } });
    await shot(md.page, 'mobile-dark-home.jpg', { scene: '移动端深色首屏 · 广州', viewport: '390x844', theme: 'dark', location: '广州', timezone: 'Asia/Shanghai', tiles: 'real Esri/OpenFreeMap 网络瓦片' }, { tileNet: { ...md.tileNet } });
    await md.page.click('#btn-settings');
    await md.page.waitForFunction(() => !document.querySelector('#settings-overlay').hidden);
    await sleep(500);
    await shot(md.page, 'mobile-dark-settings.jpg', { scene: '移动端深色设置抽屉', viewport: '390x844', theme: 'dark', location: '广州', timezone: 'Asia/Shanghai' });
    allDiag.push({ scene: 'mobile-dark', errors: md.diag.errors });
    await md.ctx.close();
    const ml = await openApp({ theme: 'light', mobile: true, viewport: { width: 390, height: 844 } });
    await shot(ml.page, 'mobile-light-home.jpg', { scene: '移动端浅色首屏 · 广州', viewport: '390x844', theme: 'light', location: '广州', timezone: 'Asia/Shanghai', tiles: 'real Esri/OpenFreeMap 网络瓦片' }, { tileNet: { ...ml.tileNet } });
    allDiag.push({ scene: 'mobile-light', errors: ml.diag.errors });
    await ml.ctx.close();
  }

  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ generatedAt: capturedAt, commit, note: '真实 Chromium 渲染当前 web/ 代码；瓦片为真实 Esri/OpenFreeMap 网络请求，mock 仅替换外围 Open-Meteo 天气与地名响应；截图未合成、未后期绘制。', screenshots: manifest, diagnostics: allDiag }, null, 2));
  const bad = manifest.filter((m) => m.bytes > 300 * 1024);
  const errors = allDiag.flatMap((d) => d.errors || []);
  console.log(`captured ${manifest.length} screenshots; >300KB=${bad.length}; errors=${errors.length}`);
  if (errors.length) { console.error(errors.slice(0, 5)); process.exitCode = 1; }
  await browser.close();
  await server.close();
} catch (err) {
  console.error('capture failed:', err);
  await browser.close();
  await server.close();
  process.exit(1);
}