import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics, installMockRoutes, dumpFailure, startTrace, saveTrace } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(__dirname, 'artifacts', 'sun');
fs.mkdirSync(ARTIFACTS, { recursive: true });

let passed = 0;
const failed = [];
async function step(name, fn) {
  try { await fn(); passed += 1; console.log(`PASS  ${name}`); }
  catch (err) { failed.push(name); console.error(`FAIL  ${name}: ${err.message}`); throw err; }
}

const server = await startServer();
const browser = await launchBrowser();
let context;
try {
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  await startTrace(context);
  await context.addInitScript(() => {
    try {
      localStorage.setItem('afterglow.theme-mode', 'dark');
      localStorage.setItem('afterglow.settings.v1', JSON.stringify({ baseStyle: 'satellite', quality: 'high', meteors: false, showLabels: true, showBoundaries: true, showCelestial: true }));
    } catch { /* 忽略 */ }
  });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
  const stats = await installMockRoutes(page);
  await page.goto(server.url + '?lat=23.1291&lon=113.2644', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map && window.__afterglow.mapCtrl.map.loaded?.(), null, { timeout: 45000 });
  await page.waitForTimeout(900);
  await page.click('#btn-collapse').catch(() => {});
  await page.waitForTimeout(500);

  async function setScene({ iso, lon, lat, zoom = 2.2, wait = 550, mapTime = false }) {
    await page.evaluate(({ iso, lon, lat, zoom, mapTime }) => {
      const { mapCtrl, starfield } = window.__afterglow;
      mapCtrl.map.jumpTo({ center: [lon, lat], zoom, bearing: 0, pitch: 0 });
      starfield.setTime(new Date(iso));
      if (mapTime) mapCtrl.setTime(new Date(iso));
    }, { iso, lon, lat, zoom, mapTime });
    await page.waitForTimeout(wait);
    return page.evaluate(() => {
      const d = window.__afterglow.starfield.getDebugInfo();
      const m = window.__afterglow.mapCtrl.map;
      const globeR = 256 * Math.pow(2, m.getZoom()) / Math.PI;
      return { sun: d.sun, globeR: +globeR.toFixed(1), frames: d.frames, visible: d.visible, webgl: d.webgl, w: innerWidth, h: innerHeight };
    });
  }
  const helpers = await page.evaluate(async () => {
    const entries = performance.getEntriesByType('resource').map((e) => e.name);
    const ctrlUrl = entries.find((u) => /\/map\/controller\.js(\?|$)/.test(u));
    const astroUrl = entries.find((u) => /\/core\/astro\.js(\?|$)/.test(u));
    if (!ctrlUrl || !astroUrl) return { ok: false };
    const ctrl = await import(ctrlUrl);
    const astro = await import(astroUrl);
    return { ok: !!(ctrl.subsolarPoint && astro.solarEvents) };
  });
  assert.equal(helpers.ok, true, '页面未加载 controller/astro 模块');

  const subsolar = (iso) => page.evaluate(async (iso) => {
    const entries = performance.getEntriesByType('resource').map((e) => e.name);
    const ctrl = await import(entries.find((u) => /\/map\/controller\.js(\?|$)/.test(u)));
    return ctrl.subsolarPoint(new Date(iso));
  }, iso);

  await step('夜半球边缘相机：背景太阳真实投影到地球外侧球缘，尺寸克制且不出屏', async () => {
    const iso = '2026-12-17T12:00:00.000Z';
    const sub = await subsolar(iso);
    const antiLon = ((sub.lonDeg + 180 + 540) % 360) - 180;
    const lon = ((antiLon + 17.5 + 540) % 360) - 180;
    const r = await setScene({ iso, lon, lat: -sub.declinationDeg, zoom: 2.2 });
    fs.writeFileSync(path.join(ARTIFACTS, 'sun-limb.json'), JSON.stringify({ iso, sub, lon, r }, null, 2));
    assert.equal(r.visible, true);
    assert.equal(r.sun.visible, true, `太阳应可见: ${JSON.stringify(r.sun)}`);
    assert.equal(r.sun.occluded, false);
    assert.ok(r.sun.distToCenter > r.globeR * 1.01, `太阳未落在地球外侧: dist=${r.sun.distToCenter}, globeR=${r.globeR}`);
    assert.ok(r.sun.distToCenter - r.globeR < 45, `太阳离球缘过远: ${r.sun.distToCenter - r.globeR}`);
    assert.ok(r.sun.radius >= 3.5 && r.sun.radius <= 10.5, `半径 ${r.sun.radius}`);
    assert.ok(r.sun.radius < Math.min(r.w, r.h) * 0.02, '太阳半径过大');
    assert.ok(r.sun.x > 0 && r.sun.x < r.w && r.sun.y > 0 && r.sun.y < r.h, `太阳出屏 (${r.sun.x},${r.sun.y})`);
  });

  await step('太阳直射点（正午）与对跖点（午夜）：背景太阳隐藏且在数学上被遮挡/在相机背后', async () => {
    const iso = '2026-12-17T12:00:00.000Z';
    const sub = await subsolar(iso);
    const noon = await setScene({ iso, lon: sub.lonDeg, lat: sub.declinationDeg, zoom: 2.2 });
    assert.equal(noon.sun.visible, false, `正午不应显示背景太阳: ${JSON.stringify(noon.sun)}`);
    assert.equal(noon.sun.f, 0, '正午太阳方向应位于相机背后');
    const antiLon = ((sub.lonDeg + 180 + 540) % 360) - 180;
    const midnight = await setScene({ iso, lon: antiLon, lat: -sub.declinationDeg, zoom: 2.2 });
    assert.equal(midnight.sun.visible, false, `午夜不应显示背景太阳: ${JSON.stringify(midnight.sun)}`);
    assert.equal(midnight.sun.occluded, true);
    assert.ok(midnight.sun.f > 0.9);
  });

  await step('高缩放 z>=5.35：背景太阳自动隐藏，不悬浮在局部地图上', async () => {
    const iso = '2026-12-17T12:00:00.000Z';
    const sub = await subsolar(iso);
    const antiLon = ((sub.lonDeg + 180 + 540) % 360) - 180;
    const lon = ((antiLon + 17.5 + 540) % 360) - 180;
    const r = await setScene({ iso, lon, lat: -sub.declinationDeg, zoom: 5.6 });
    assert.equal(r.sun.visible, false, `z5.6 仍显示太阳: ${JSON.stringify(r.sun)}`);
  });

  await step('南北半球与季节：6月/12月/3月/9月夜半球球缘太阳均可见且位置合理', async () => {
    const cases = [
      ['2026-06-21T12:00:00.000Z', 17.5],
      ['2026-12-21T12:00:00.000Z', 17.5],
      ['2026-03-20T12:00:00.000Z', 17.5],
      ['2026-09-22T12:00:00.000Z', 17.5],
      ['2026-06-21T00:00:00.000Z', 17.5],
      ['2026-12-21T00:00:00.000Z', 17.5],
    ];
    const out = [];
    for (const [iso, delta] of cases) {
      const sub = await subsolar(iso);
      const antiLon = ((sub.lonDeg + 180 + 540) % 360) - 180;
      const lon = ((antiLon + delta + 540) % 360) - 180;
      const lat = -sub.declinationDeg;
      const r = await setScene({ iso, lon, lat, zoom: 2.2, wait: 500 });
      out.push({ iso, lat, lon, sub, sun: r.sun, globeR: r.globeR });
      assert.equal(r.sun.visible, true, `${iso} 太阳应可见: ${JSON.stringify(r.sun)}`);
      assert.equal(r.sun.occluded, false);
      assert.ok(r.sun.distToCenter > r.globeR * 1.01);
      assert.ok(r.sun.x > 0 && r.sun.x < r.w && r.sun.y > 0 && r.sun.y < r.h);
    }
    fs.writeFileSync(path.join(ARTIFACTS, 'sun-seasons.json'), JSON.stringify(out, null, 2));
  });

  await step('相机方向变化：同一时刻平移相机，太阳屏幕位置与遮挡关系随几何变化', async () => {
    const iso = '2026-12-17T12:00:00.000Z';
    const sub = await subsolar(iso);
    const antiLon = ((sub.lonDeg + 180 + 540) % 360) - 180;
    const lat = -sub.declinationDeg;
    const a = await setScene({ iso, lon: ((antiLon + 17.5 + 540) % 360) - 180, lat, zoom: 2.2, wait: 450 });
    const b = await setScene({ iso, lon: ((antiLon - 17.5 + 540) % 360) - 180, lat, zoom: 2.2, wait: 450 });
    assert.equal(a.sun.visible, true);
    assert.equal(b.sun.visible, true);
    assert.ok(Math.abs(a.sun.x - a.w / 2) > 250 && Math.abs(b.sun.x - b.w / 2) > 250);
    assert.ok((a.sun.x - a.w / 2) * (b.sun.x - b.w / 2) < 0, '东西平移后太阳应出现在相反两侧');
  });

  await step('广州真实日出/日落前后与正午/午夜：背景太阳不出现在不应有的位置，星场正常运行', async () => {
    const info = await page.evaluate(async () => {
      const entries = performance.getEntriesByType('resource').map((e) => e.name);
      const astro = await import(entries.find((u) => /\/core\/astro\.js(\?|$)/.test(u)));
      const ev = astro.solarEvents(new Date(Date.UTC(2026, 11, 17)), 23.1291, 113.2644, 8, 'Asia/Shanghai');
      return { sunrise: ev.sunrise?.toISOString(), sunset: ev.sunset?.toISOString(), noon: ev.solarNoon?.toISOString() };
    });
    assert.ok(info.sunrise && info.sunset && info.noon, '广州日出日落计算失败');
    const before = new Date(Date.parse(info.sunrise) + 20 * 60e3).toISOString();
    const after = new Date(Date.parse(info.sunset) - 20 * 60e3).toISOString();
    const midnight = new Date(Date.parse(info.noon) + 12 * 3600e3).toISOString();
    const r1 = await setScene({ iso: before, lon: 113.2644, lat: 23.1291, zoom: 2.2 });
    const r2 = await setScene({ iso: after, lon: 113.2644, lat: 23.1291, zoom: 2.2 });
    const r3 = await setScene({ iso: info.noon, lon: 113.2644, lat: 23.1291, zoom: 2.2 });
    const r4 = await setScene({ iso: midnight, lon: 113.2644, lat: 23.1291, zoom: 2.2 });
    for (const [name, r] of [['日出后', r1], ['日落前', r2], ['正午', r3], ['午夜', r4]]) {
      assert.equal(r.sun.visible, false, `${name} 背景太阳不应出现在当前视角: ${JSON.stringify(r.sun)}`);
      assert.equal(r.visible, true, `${name} 星场不可见`);
      assert.ok(r.frames > 0);
    }
    fs.writeFileSync(path.join(ARTIFACTS, 'sun-guangzhou.json'), JSON.stringify({ info, sunriseAfter: r1.sun, sunsetBefore: r2.sun, noon: r3.sun, midnight: r4.sun }, null, 2));
  });

  await step('地图太阳直射点：与 subsolarPoint 坐标一致，文案明确为地理标记', async () => {
    const iso = '2026-12-17T12:00:00.000Z';
    const sub = await subsolar(iso);
    await page.evaluate((iso) => {
      const { mapCtrl } = window.__afterglow;
      mapCtrl.map.jumpTo({ center: [0, 0], zoom: 2.2, bearing: 0, pitch: 0 });
      mapCtrl.setTime(new Date(iso));
    }, iso);
    await page.waitForTimeout(500);
    const info = await page.evaluate(() => {
      const m = window.__afterglow.mapCtrl.map;
      let feats = [];
      try { feats = m.querySourceFeatures('celestial-sun-src'); } catch { feats = []; }
      let data = [];
      try {
        const src = m.getSource('celestial-sun-src');
        const raw = src?._data || src?.serialize?.()?.data;
        data = raw?.features || [];
      } catch { data = []; }
      const f = feats[0] || data[0];
      return { geometry: f?.geometry || null, label: f?.properties?.label || '', layers: m.getStyle().layers.filter((l) => /celestial/.test(l.id)).map((l) => l.id) };
    });
    assert.ok(info.geometry, `未找到太阳直射点要素: ${JSON.stringify(info)}`);
    const [lon, lat] = info.geometry.coordinates;
    assert.ok(Math.abs(lon - sub.lonDeg) < 0.05, `直射点经度 ${lon} vs ${sub.lonDeg}`);
    assert.ok(Math.abs(lat - sub.declinationDeg) < 0.05, `直射点纬度 ${lat} vs ${sub.declinationDeg}`);
    assert.ok(info.label.includes('太阳直射点'), `标记文案未说明直射点: ${info.label}`);
    assert.deepEqual(info.layers, ['celestial-sun', 'celestial-moon']);
  });

  await step('太阳测试期间无控制台错误与失败请求', async () => {
    assert.deepEqual(diag.errors, []);
    assert.deepEqual(diag.failed, []);
    assert.deepEqual(diag.badResponses, []);
  });
} catch (err) {
  if (!failed.some((f) => err.message.includes(f))) failed.push('sun setup: ' + err.message);
  try { const pages = context?.pages() || []; if (pages.length) await saveTrace(context, ARTIFACTS, 'sun-trace');
    await dumpFailure(ARTIFACTS, 'sun-failure', pages[0], { stage: 'sun' }); } catch { /* 忽略 */ }
  console.error('sun e2e:', passed, 'passed,', failed.length, 'failed');
  await browser.close(); await server.close(); process.exit(1);
}
await browser.close(); await server.close();
console.log(`\nsun e2e: ${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);
