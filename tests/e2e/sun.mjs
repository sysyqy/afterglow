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
      localStorage.setItem('afterglow.settings.v1', JSON.stringify({ baseStyle: 'satellite', quality: 'high', meteors: false, showLabels: true, showBoundaries: true }));
    } catch { /* 忽略 */ }
  });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
  await installMockRoutes(page);
  await page.goto(server.url + '?lat=23.1291&lon=113.2644', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map && window.__afterglow.mapCtrl.map.loaded?.(), null, { timeout: 45000 });
  await page.waitForTimeout(900);
  await page.click('#btn-collapse').catch(() => {});
  await page.waitForTimeout(400);

  async function setScene({ iso, lon, lat, zoom = 2.2, wait = 450 }) {
    await page.evaluate(({ iso, lon, lat, zoom }) => {
      const { mapCtrl, starfield } = window.__afterglow;
      mapCtrl.map.jumpTo({ center: [lon, lat], zoom, bearing: 0, pitch: 0 });
      starfield.setTime(new Date(iso));
    }, { iso, lon, lat, zoom });
    await page.waitForTimeout(wait);
    return page.evaluate(() => {
      const d = window.__afterglow.starfield.getDebugInfo();
      const m = window.__afterglow.mapCtrl.map;
      const globeR = 256 * Math.pow(2, m.getZoom()) / Math.PI;
      return {
        sun: d.sun, moon: d.moon, dome: d.dome, cx: d.projCx, cy: d.projCy,
        globeR: +globeR.toFixed(1), frames: d.frames, visible: d.visible, webgl: d.webgl,
        w: innerWidth, h: innerHeight,
      };
    });
  }

  const gz = await page.evaluate(async () => {
    const entries = performance.getEntriesByType('resource').map((e) => e.name);
    const astro = await import(entries.find((u) => /\/core\/astro\.js(\?|$)/.test(u)));
    const ev = astro.solarEvents(new Date(Date.UTC(2026, 11, 17)), 23.1291, 113.2644, 8, 'Asia/Shanghai');
    return { sunrise: ev.sunrise?.toISOString(), sunset: ev.sunset?.toISOString(), noon: ev.solarNoon?.toISOString() };
  });
  assert.ok(gz.sunrise && gz.sunset && gz.noon, '广州日出日落计算失败');

  const subsolar = (iso) => page.evaluate(async (iso) => {
    const entries = performance.getEntriesByType('resource').map((e) => e.name);
    const ctrl = await import(entries.find((u) => /\/map\/controller\.js(\?|$)/.test(u)));
    return ctrl.subsolarPoint(new Date(iso));
  }, iso);

  await step('V5 当地天穹太阳本体：广州正午可见、在视口内且不压在地球圆盘上', async () => {
    const r = await setScene({ iso: gz.noon, lon: 113.2644, lat: 23.1291, zoom: 2.2 });
    fs.writeFileSync(path.join(ARTIFACTS, 'sun-guangzhou-noon.json'), JSON.stringify({ noon: gz.noon, r }, null, 2));
    assert.equal(r.visible, true);
    assert.equal(r.webgl, true);
    assert.equal(r.sun.visible, true, `正午太阳应可见: ${JSON.stringify(r.sun)}`);
    assert.equal(r.sun.reason, '');
    assert.ok(r.sun.elevation > 30 && r.sun.elevation < 55, `12 月广州正午高度角异常: ${r.sun.elevation}`);
    assert.ok(Math.abs(r.sun.azimuth - 180) < 30, `正午方位应偏南: ${r.sun.azimuth}`);
    assert.ok(r.sun.radius >= 3.5 && r.sun.radius <= 10.5, `半径 ${r.sun.radius}`);
    assert.ok(r.sun.radius < Math.min(r.w, r.h) * 0.02, '太阳半径过大');
    assert.ok(r.sun.x > 0 && r.sun.x < r.w && r.sun.y > 0 && r.sun.y < r.h, `太阳出屏 (${r.sun.x},${r.sun.y})`);
    const dist = Math.hypot(r.sun.x - r.cx, r.sun.y - r.cy);
    assert.ok(dist > r.dome.rInner * 0.98, `太阳压在地球圆盘内: dist=${dist}, rInner=${r.dome.rInner}`);
    assert.ok(r.sun.x !== 0 || r.sun.y !== 0);
  });

  await step('广州日出后/日落前太阳可见，午夜落在地平线下不绘制', async () => {
    const before = new Date(Date.parse(gz.sunrise) + 20 * 60e3).toISOString();
    const after = new Date(Date.parse(gz.sunset) - 20 * 60e3).toISOString();
    const midnight = new Date(Date.parse(gz.noon) + 12 * 3600e3).toISOString();
    const r1 = await setScene({ iso: before, lon: 113.2644, lat: 23.1291, zoom: 2.2 });
    const r2 = await setScene({ iso: after, lon: 113.2644, lat: 23.1291, zoom: 2.2 });
    const r3 = await setScene({ iso: gz.noon, lon: 113.2644, lat: 23.1291, zoom: 2.2 });
    const r4 = await setScene({ iso: midnight, lon: 113.2644, lat: 23.1291, zoom: 2.2 });
    for (const [name, r] of [['日出后', r1], ['日落前', r2], ['正午', r3]]) {
      assert.equal(r.sun.visible, true, `${name} 太阳应在当地天空可见: ${JSON.stringify(r.sun)}`);
      assert.ok(r.sun.elevation > 0.15);
      assert.ok(r.visible && r.frames > 0);
    }
    assert.equal(r4.sun.visible, false, `午夜不应显示太阳: ${JSON.stringify(r4.sun)}`);
    assert.equal(r4.sun.reason, 'below-horizon');
    assert.ok(r4.sun.elevation < 0);
    assert.equal(r4.visible, true, '星场画布应继续运行');
    fs.writeFileSync(path.join(ARTIFACTS, 'sun-guangzhou.json'), JSON.stringify({ gz, sunriseAfter: r1.sun, sunsetBefore: r2.sun, noon: r3.sun, midnight: r4.sun }, null, 2));
  });

  await step('太阳方位：上午在屏幕东侧、下午在西侧；相机方向变化只改投影', async () => {
    const noonMs = Date.parse(gz.noon);
    const morning = await setScene({ iso: new Date(noonMs - 3 * 3600e3).toISOString(), lon: 113.2644, lat: 23.1291, zoom: 2.2 });
    const afternoon = await setScene({ iso: new Date(noonMs + 3 * 3600e3).toISOString(), lon: 113.2644, lat: 23.1291, zoom: 2.2 });
    for (const [name, r] of [['上午', morning], ['下午', afternoon]]) {
      assert.equal(r.sun.visible, true, `${name}太阳应可见: ${JSON.stringify(r.sun)}`);
      assert.ok(r.sun.x > 0 && r.sun.x < r.w && r.sun.y > 0 && r.sun.y < r.h, `${name}太阳出屏`);
    }
    assert.ok(morning.sun.azimuth > 90 && morning.sun.azimuth < 180, `上午方位应东南: ${morning.sun.azimuth}`);
    assert.ok(afternoon.sun.azimuth > 180 && afternoon.sun.azimuth < 270, `下午方位应西南: ${afternoon.sun.azimuth}`);
    assert.ok(morning.sun.x > morning.cx + 15, `上午太阳应在屏幕东侧/右侧: x=${morning.sun.x}, cx=${morning.cx}`);
    assert.ok(afternoon.sun.x < afternoon.cx - 15, `下午太阳应在屏幕西侧/左侧: x=${afternoon.sun.x}, cx=${afternoon.cx}`);
  });

  await step('高缩放 z>=5.35：太阳本体自动隐藏，不悬浮在局部地图上', async () => {
    const r = await setScene({ iso: gz.noon, lon: 113.2644, lat: 23.1291, zoom: 5.6 });
    assert.equal(r.sun.visible, false, `z5.6 仍显示太阳: ${JSON.stringify(r.sun)}`);
    assert.equal(r.sun.reason, 'high-zoom');
  });

  await step('南北半球与季节：当地正午太阳可见，对跖点地平线下隐藏', async () => {
    const cases = [
      ['2026-06-21T12:00:00.000Z', 0, 23.44, '北回归线6月'],
      ['2026-12-21T12:00:00.000Z', 0, -23.44, '南回归线12月'],
      ['2026-03-20T12:00:00.000Z', 0, 0, '赤道春分'],
      ['2026-09-22T12:00:00.000Z', 0, 0, '赤道秋分'],
    ];
    const out = [];
    for (const [iso, lon, lat, name] of cases) {
      const r = await setScene({ iso, lon, lat, zoom: 2.2, wait: 420 });
      out.push({ name, iso, lon, lat, sun: r.sun });
      assert.equal(r.sun.visible, true, `${name} 太阳应可见: ${JSON.stringify(r.sun)}`);
      assert.ok(r.sun.elevation > 75, `${name} 当地正午高度角异常: ${r.sun.elevation}`);
      assert.equal(r.sun.occluded, false);
    }
    const anti = await setScene({ iso: '2026-12-17T12:00:00.000Z', lon: 180, lat: 0, zoom: 2.2 });
    assert.equal(anti.sun.visible, false);
    assert.equal(anti.sun.reason, 'below-horizon');
    fs.writeFileSync(path.join(ARTIFACTS, 'sun-seasons.json'), JSON.stringify({ cases: out, anti: anti.sun }, null, 2));
  });

  await step('地图太阳直射点：默认关闭、与 subsolarPoint 坐标一致，文案明确叫直射点', async () => {
    const iso = '2026-12-17T12:00:00.000Z';
    const sub = await subsolar(iso);
    const before = await page.evaluate(() => window.__afterglow.mapCtrl.map.getLayoutProperty('celestial-sun', 'visibility') || 'visible');
    assert.equal(before, 'none', '太阳直射点默认应关闭');
    const moonBefore = await page.evaluate(() => window.__afterglow.mapCtrl.map.getLayoutProperty('celestial-moon', 'visibility') || 'visible');
    assert.equal(moonBefore, 'none', '月球下点默认应关闭');
    await page.evaluate((iso) => {
      const { mapCtrl } = window.__afterglow;
      mapCtrl.map.jumpTo({ center: [0, 0], zoom: 2.2, bearing: 0, pitch: 0 });
      mapCtrl.setTime(new Date(iso));
      mapCtrl.setLayerPrefs({ subsolarPoint: true });
    }, iso);
    await page.waitForTimeout(350);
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
      const sunFeat = feats.find((f) => f?.properties?.label?.includes('太阳直射点')) || data.find((f) => f?.properties?.label?.includes('太阳直射点'));
      let moonFeat = null;
      try {
        moonFeat = m.querySourceFeatures('celestial-moon-src')?.[0] || null;
      } catch { /* 忽略 */ }
      if (!moonFeat) {
        try {
          const src = m.getSource('celestial-moon-src');
          let raw = src?._data || src?.serialize?.()?.data;
          if (typeof raw === 'string') raw = JSON.parse(raw);
          moonFeat = raw?.geojson?.features?.[0] || raw?.features?.[0] || null;
        } catch { /* 忽略 */ }
      }
      return {
        sunVisibility: m.getLayoutProperty('celestial-sun', 'visibility') || 'visible',
        moonVisibility: m.getLayoutProperty('celestial-moon', 'visibility') || 'visible',
        geometry: sunFeat?.geometry || null,
        sunLabel: sunFeat?.properties?.label || '',
        moonLabel: moonFeat?.properties?.label || '',
        layers: m.getStyle().layers.filter((l) => /celestial/.test(l.id)).map((l) => l.id),
      };
    });
    assert.equal(info.sunVisibility, 'visible', '开启后直射点图层应可见');
    assert.equal(info.moonVisibility, 'none', '开启太阳直射点不应联动月球下点');
    assert.ok(info.geometry, `未找到太阳直射点要素: ${JSON.stringify(info)}`);
    const [lon, lat] = info.geometry.coordinates;
    assert.ok(Math.abs(lon - sub.lonDeg) < 0.05, `直射点经度 ${lon} vs ${sub.lonDeg}`);
    assert.ok(Math.abs(lat - sub.declinationDeg) < 0.05, `直射点纬度 ${lat} vs ${sub.declinationDeg}`);
    assert.ok(info.sunLabel.includes('太阳直射点'), `标记文案未说明直射点: ${info.sunLabel}`);
    assert.ok(info.moonLabel.includes('月球下点'), `月球地理标记应明确叫月球下点: ${info.moonLabel}`);
    assert.deepEqual(info.layers, ['celestial-sun', 'celestial-moon']);
    await page.evaluate(() => window.__afterglow.mapCtrl.setLayerPrefs({ subsolarPoint: false }));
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