/**
 * 真实联网视觉验收截图（不 mock 上游；不进 CI）。
 * 用法：node tests/e2e/visual_audit.mjs [输出目录] [代码commit]
 * 默认输出到 docs/screenshots/v3/after；同时写 manifest.json，逐张记录地点/时区/视口/主题/缩放/commit。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'docs', 'screenshots', 'v3', 'after'));
const COMMIT = process.argv[3] || 'working-tree';
const BASE = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8799/';
fs.mkdirSync(OUT, { recursive: true });
const manifest = { capturedAt: new Date().toISOString(), baseUrl: BASE, commit: COMMIT, browser: 'Chromium headless (Playwright)', entries: [] };
const errors = [];
const failed = [];
const writeManifest = () => fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ ...manifest, errors, failed }, null, 2));

const browser = await chromium.launch({ headless: true, args: ['--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-dev-shm-usage'] });
function hook(page, label) {
  page.on('pageerror', (e) => errors.push(`${label}: PAGEERROR ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${label}: console ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) failed.push(`${label}: ${r.status()} ${r.url().slice(0, 140)}`); });
  page.on('requestfailed', (r) => { const t = r.failure()?.errorText || ''; if (t !== 'net::ERR_ABORTED') failed.push(`${label}: FAILED ${r.url().slice(0, 140)} ${t}`); });
}
async function shot(page, file, meta) {
  await page.screenshot({ path: path.join(OUT, file) });
  manifest.entries.push({ file, ...meta });
  writeManifest();
  console.log('saved', file);
}

// ---------------- 桌面浅色 / 深色 / 设置 / 工坊
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'light', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'light', baseStyle: 'satellite', quality: 'high', meteors: false, showLabels: true, showBoundaries: true, showCelestial: true }));
    } catch { /* 忽略 */ }
  });
  const page = await ctx.newPage(); hook(page, 'desktop-light');
  await page.goto(`${BASE}?lat=23.1291&lon=113.2644`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__afterglow?.getVm?.()?.slots?.length === 4, null, { timeout: 45000 });
  await page.waitForFunction(() => window.__afterglow?.mapCtrl?.map?.loaded?.(), null, { timeout: 45000 });
  await page.waitForTimeout(3200);
  await shot(page, 'desktop-light.png', { scenario: '首页首屏', place: '广州越秀区', lat: 23.1291, lon: 113.2644, timezone: 'Asia/Shanghai', viewport: '1440x900', theme: 'light', zoom: 'default 2.2' });
  await page.click('#btn-settings'); await page.waitForTimeout(600);
  await shot(page, 'desktop-light-settings.png', { scenario: '设置中心', place: '广州越秀区', lat: 23.1291, lon: 113.2644, timezone: 'Asia/Shanghai', viewport: '1440x900', theme: 'light', zoom: 'default 2.2' });
  await page.click('#btn-settings-close'); await page.waitForTimeout(350);
  await page.click('#btn-poster'); await page.waitForFunction(() => !document.querySelector('#workshop-overlay').hidden); await page.waitForTimeout(600);
  await shot(page, 'desktop-light-workshop.png', { scenario: '导出工坊', place: '广州越秀区', lat: 23.1291, lon: 113.2644, timezone: 'Asia/Shanghai', viewport: '1440x900', theme: 'light', zoom: 'default 2.2' });
  await ctx.close();
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'dark', baseStyle: 'satellite', quality: 'high', meteors: true, showLabels: true, showBoundaries: true, showCelestial: true }));
    } catch { /* 忽略 */ }
  });
  const page = await ctx.newPage(); hook(page, 'desktop-dark');
  await page.goto(`${BASE}?lat=23.1291&lon=113.2644`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__afterglow?.getVm?.()?.slots?.length === 4, null, { timeout: 45000 });
  await page.waitForFunction(() => window.__afterglow?.mapCtrl?.map?.loaded?.(), null, { timeout: 45000 });
  await page.waitForTimeout(3200);
  await shot(page, 'desktop-dark.png', { scenario: '首页首屏', place: '广州越秀区', lat: 23.1291, lon: 113.2644, timezone: 'Asia/Shanghai', viewport: '1440x900', theme: 'dark', zoom: 'default 2.2' });
  await page.click('#btn-settings'); await page.waitForTimeout(600);
  await shot(page, 'desktop-dark-settings.png', { scenario: '设置中心', place: '广州越秀区', lat: 23.1291, lon: 113.2644, timezone: 'Asia/Shanghai', viewport: '1440x900', theme: 'dark', zoom: 'default 2.2' });
  await page.click('#btn-settings-close'); await page.waitForTimeout(350);
  // 真实等待第一颗流星（首次 55–120 秒），出现即截图
  const start = Date.now();
  let met = null;
  while (Date.now() - start < 135000) {
    met = await page.evaluate(() => {
      const d = window.__afterglow.meteor.getDebugInfo();
      const c = document.querySelector('#meteor-layer');
      const g = c.getContext('2d');
      const data = g.getImageData(0, 0, c.width, c.height).data;
      let n = 0; for (let i = 3; i < data.length; i += 16) if (data[i] > 0) n += 1;
      return { ...d, canvasAlpha: n };
    });
    if (met.active > 0 && met.canvasAlpha > 0) break;
    await page.waitForTimeout(40);
  }
  if (met && met.active > 0) {
    await shot(page, 'meteor-event.png', { scenario: '流星彩蛋实际出现瞬间', place: '广州越秀区', lat: 23.1291, lon: 113.2644, timezone: 'Asia/Shanghai', viewport: '1440x900', theme: 'dark', zoom: 'default 2.2', waitedSec: Math.round((Date.now() - start) / 1000), debug: met });
  } else {
    errors.push(`desktop-dark: 135 秒内未捕获到流星: ${JSON.stringify(met)}`);
  }
  await ctx.close();
}

// ---------------- 手机浅色 / 深色
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'light', baseStyle: 'satellite', quality: 'balanced', meteors: false, showLabels: true, showBoundaries: true, showCelestial: true }));
    } catch { /* 忽略 */ }
  });
  const page = await ctx.newPage(); hook(page, 'mobile');
  await page.goto(`${BASE}?lat=23.1291&lon=113.2644`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__afterglow?.getVm?.()?.slots?.length === 4, null, { timeout: 45000 });
  await page.waitForTimeout(3000);
  await shot(page, 'mobile-light.png', { scenario: '手机首屏', place: '广州越秀区', lat: 23.1291, lon: 113.2644, timezone: 'Asia/Shanghai', viewport: '390x844@2x', theme: 'light', zoom: 'default 2.2' });
  await page.click('#btn-settings'); await page.waitForTimeout(600);
  await shot(page, 'mobile-light-settings.png', { scenario: '手机设置抽屉', place: '广州越秀区', lat: 23.1291, lon: 113.2644, timezone: 'Asia/Shanghai', viewport: '390x844@2x', theme: 'light', zoom: 'default 2.2' });
  await page.click('#btn-settings-close'); await page.waitForTimeout(300);
  await page.locator('#theme-seg button', { hasText: '深色' }).click(); await page.waitForTimeout(900);
  await shot(page, 'mobile-dark.png', { scenario: '手机深色首屏', place: '广州越秀区', lat: 23.1291, lon: 113.2644, timezone: 'Asia/Shanghai', viewport: '390x844@2x', theme: 'dark', zoom: 'default 2.2' });
  await page.click('#btn-settings'); await page.waitForTimeout(600);
  await shot(page, 'mobile-dark-settings.png', { scenario: '手机深色设置抽屉', place: '广州越秀区', lat: 23.1291, lon: 113.2644, timezone: 'Asia/Shanghai', viewport: '390x844@2x', theme: 'dark', zoom: 'default 2.2' });
  await ctx.close();
}

// ---------------- 地图多区域 / 缩放 / 极区 / 底图 / 太阳
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'dark', baseStyle: 'satellite', quality: 'high', meteors: false, showLabels: true, showBoundaries: true, showCelestial: true }));
    } catch { /* 忽略 */ }
  });
  const page = await ctx.newPage(); hook(page, 'map');
  await page.goto(`${BASE}?lat=23.1291&lon=113.2644`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__afterglow?.mapCtrl?.map?.loaded?.(), null, { timeout: 45000 });
  await page.waitForTimeout(3500);
  await page.click('#btn-collapse').catch(() => {});
  await page.waitForTimeout(700);
  const views = [
    ['map-china-z22.png', '中国默认 2.2×', 23.13, 113.26, 2.2],
    ['map-china-z33.png', '中国 1.5× 3.3', 23.13, 113.26, 3.3],
    ['map-china-z44.png', '中国 2× 4.4', 23.13, 113.26, 4.4],
    ['map-china-z435.png', '中国旧阈值 4.35', 23.13, 113.26, 4.35],
    ['map-china-z55.png', '中国沿海 5.5', 23.30, 113.60, 5.5],
    ['map-china-z66.png', '中国 3× 6.6', 23.13, 113.26, 6.6],
    ['map-china-z11-max.png', '中国最大允许缩放 11', 23.13, 113.26, 11],
    ['map-japan-z56.png', '日本 5.6', 35.68, 139.69, 5.6],
    ['map-europe-z54.png', '欧洲 5.4', 50.0, 10.0, 5.4],
    ['map-usa-z54.png', '美国 5.4', 42.0, -82.5, 5.4],
    ['map-dateline-z35.png', '日期变更线 3.5', 0.0, 179.5, 3.5],
  ];
  for (const [file, scenario, lat, lon, zoom] of views) {
    await page.evaluate(({ lat, lon, zoom }) => window.__afterglow.mapCtrl.map.jumpTo({ center: [lon, lat], zoom, bearing: 0, pitch: 0 }), { lat, lon, zoom });
    await page.waitForTimeout(2600);
    const info = await page.evaluate(({ lat, lon }) => {
      const m = window.__afterglow.mapCtrl.map;
      const p = m.project([lon, lat]);
      const c = m.getCenter();
      return { zoom: +m.getZoom().toFixed(3), center: [+c.lng.toFixed(3), +c.lat.toFixed(3)], project: [Math.round(p.x), Math.round(p.y)], bearing: m.getBearing(), pitch: m.getPitch() };
    }, { lat, lon });
    await shot(page, file, { scenario, place: '地图视图', lat, lon, timezone: 'UTC+8 设备时区', viewport: '1440x900', theme: 'dark', baseStyle: 'satellite', zoom, ...info });
  }
  // 极区三底图
  const polarViews = [
    ['arctic', 78, 10, 2.2], ['antarctic', -75, 0, 2.2],
  ];
  for (const kind of ['satellite', 'dark', 'terrain']) {
    await page.evaluate((kind) => window.__afterglow.mapCtrl.setBaseStyle(kind), kind);
    await page.waitForTimeout(500);
    for (const [name, lat, lon, zoom] of polarViews) {
      await page.evaluate(({ lat, lon, zoom }) => window.__afterglow.mapCtrl.map.jumpTo({ center: [lon, lat], zoom, bearing: 0, pitch: 0 }), { lat, lon, zoom });
      await page.waitForTimeout(3200);
      const info = await page.evaluate(() => {
        const m = window.__afterglow.mapCtrl.map;
        const st = m.getStyle();
        return { raster: st.sources['satellite-imagery']?.tiles?.[0], polarDom: !!document.querySelector('.polar-cap-overlay'), layers: st.layers.filter((l) => /polar/.test(l.id)).length };
      });
      await shot(page, `map-${name}-z22-${kind}.png`, { scenario: `${name === 'arctic' ? '北极' : '南极'} 2.2 · ${kind}`, place: name === 'arctic' ? '北极点附近' : '南极点附近', lat, lon, timezone: 'UTC+8 设备时区', viewport: '1440x900', theme: 'dark', baseStyle: kind, zoom, ...info });
    }
  }
  await page.evaluate(() => window.__afterglow.mapCtrl.setBaseStyle('satellite'));
  await page.waitForTimeout(500);
  // 太阳真实投影：夜半球边缘（可见）与广州清晨（地球晨昏线，天空太阳不在视场）
  const sun = await page.evaluate(async () => {
    const { mapCtrl, starfield } = window.__afterglow;
    const entries = performance.getEntriesByType('resource').map((e) => e.name);
    const ctrl = await import(entries.find((u) => /\/map\/controller\.js(\?|$)/.test(u)));
    const iso = '2026-12-17T12:00:00.000Z';
    const sub = ctrl.subsolarPoint(new Date(iso));
    const antiLon = ((sub.lonDeg + 180 + 540) % 360) - 180;
    const lon = ((antiLon + 18.5 + 540) % 360) - 180;
    const lat = -sub.declinationDeg;
    mapCtrl.map.jumpTo({ center: [lon, lat], zoom: 2.2, bearing: 0, pitch: 0 });
    mapCtrl.setTime(new Date(iso));
    starfield.setTime(new Date(iso));
    return { iso, sub, lon, lat };
  });
  await page.waitForTimeout(1200);
  const sunDebug = await page.evaluate(() => window.__afterglow.starfield.getDebugInfo());
  manifest.sunLimbDebug = sunDebug.sun;
  await shot(page, 'sun-limb-dark.png', { scenario: '夜半球边缘真实太阳投影（模拟时刻）', place: '模拟 2026-12-17 12:00 UTC 夜半球边缘', lat: sun.lat, lon: sun.lon, timezone: 'UTC', viewport: '1440x900', theme: 'dark', baseStyle: 'satellite', zoom: 2.2, simulatedTime: sun.iso, sun: sunDebug.sun });
  const gz = await page.evaluate(async () => {
    const { mapCtrl, starfield } = window.__afterglow;
    const entries = performance.getEntriesByType('resource').map((e) => e.name);
    const astro = await import(entries.find((u) => /\/core\/astro\.js(\?|$)/.test(u)));
    const ev = astro.solarEvents(new Date(Date.UTC(2026, 11, 17)), 23.1291, 113.2644, 8, 'Asia/Shanghai');
    const t = new Date(ev.sunrise.getTime() + 20 * 60e3);
    mapCtrl.map.jumpTo({ center: [113.2644, 23.1291], zoom: 2.2, bearing: 0, pitch: 0 });
    mapCtrl.setTime(t);
    starfield.setTime(t);
    return { iso: t.toISOString(), sunrise: ev.sunrise.toISOString() };
  });
  await page.waitForTimeout(1200);
  const gzDebug = await page.evaluate(() => window.__afterglow.starfield.getDebugInfo());
  manifest.sunGuangzhouDebug = gzDebug.sun;
  await shot(page, 'sun-guangzhou-dawn.png', { scenario: '广州日出后 20 分钟地球晨昏线（背景太阳按几何不出现在当前视角）', place: '广州越秀区', lat: 23.1291, lon: 113.2644, timezone: 'Asia/Shanghai', viewport: '1440x900', theme: 'dark', baseStyle: 'satellite', zoom: 2.2, simulatedTime: gz.iso, sun: gzDebug.sun });
  await ctx.close();
}
manifest.errors = errors; manifest.failed = failed;
writeManifest();
await browser.close();
console.log(JSON.stringify({ out: OUT, entries: manifest.entries.length, errors, failed }, null, 2));
if (errors.length || failed.length) process.exit(1);
