import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics, installMockRoutes, dumpFailure, startTrace, saveTrace } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(__dirname, 'artifacts', 'tile-cache');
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
      localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'dark', baseStyle: 'satellite', quality: 'high', meteors: false }));
      localStorage.setItem('afterglow.site-cache.v4', JSON.stringify({ probe: { savedAt: Date.now(), data: { keep: true } } }));
    } catch { /* 忽略 */ }
  });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
  const stats = await installMockRoutes(page);
  const requests = [];
  page.on('request', (r) => { requests.push({ url: r.url(), t: Date.now(), type: r.resourceType() }); });
  const esriImagery = (from = 0) => requests.slice(from).filter((r) => /server\.arcgisonline\.com\/.*World_Imagery\/MapServer\/tile\//.test(r.url));
  const tileSourceEvents = [];
  await page.goto(server.url + '?lat=23.1291&lon=113.2644', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map && window.__afterglow.mapCtrl.map.loaded?.() && window.__afterglow.getVm?.(), null, { timeout: 45000 });
  await page.evaluate(() => {
    const m = window.__afterglow.mapCtrl.map;
    window.__v5TileEvents = [];
    window.__v5StyleLoads = 0;
    m.on('style.load', () => { window.__v5StyleLoads += 1; });
    m.on('sourcedata', (e) => {
      if (e?.tile && e?.sourceId) {
        window.__v5TileEvents.push({ sourceId: e.sourceId, coord: e.coord ? [e.coord.canonical.z, e.coord.canonical.x, e.coord.canonical.y] : null, loaded: !!e.tile.loaded, ts: Date.now() });
      }
    });
  });
  await page.waitForTimeout(1400);

  const snap = () => page.evaluate(() => {
    const mc = window.__afterglow.mapCtrl;
    const m = mc.map;
    const st = m.getStyle();
    const sources = Object.fromEntries(Object.entries(st.sources).filter(([, v]) => v.type === 'raster').map(([k, v]) => [k, v.tiles]));
    return {
      zoom: +m.getZoom().toFixed(2), bearing: +m.getBearing().toFixed(1), center: m.getCenter(),
      sources, diag: mc.getDiagnostics(), styleLoads: window.__v5StyleLoads,
      events: window.__v5TileEvents.slice(-80),
    };
  });

  await step('冷启动：全球底图使用稳定 URL，首屏由本地地球兜底与卫星层共同覆盖', async () => {
    const s = await snap();
    fs.writeFileSync(path.join(ARTIFACTS, 'cold-start.json'), JSON.stringify({ s, esriRequests: esriImagery().length, stats }, null, 2));
    for (const id of ['satellite-imagery', 'base-dark-source', 'base-terrain-source']) {
      const u = s.sources[id]?.[0] || '';
      assert.ok(u.startsWith('https://server.arcgisonline.com/'), `${id} 不是稳定 Esri URL: ${u}`);
      assert.ok(!/[?&](d|l|t|ts|time)=/.test(u), `${id} URL 含动态太阳参数: ${u}`);
    }
    assert.equal(s.diag.globalBaseSetTilesCalls, 0);
    assert.equal(s.diag.vectorSource === 'ready' || s.diag.vectorSource === 'offline', true);
    assert.ok(esriImagery().length > 0, '首屏没有任何 Esri 全球瓦片请求');
    const fallback = s.diag.layers?.['earth-fallback']?.visibility ?? s.diag.layers?.['earth-fallback'];
    assert.ok(fallback === undefined || fallback === 'visible' || fallback === 'none');
  });

  await step('缩放往返 5 轮：源 URL 与 setTiles 计数不变，返回全球不全量重取', async () => {
    let firstReturn = null;
    let allReturnRequests = [];
    for (let i = 0; i < 5; i += 1) {
      const marks = [];
      for (const z of [5.5, 11, 2.2]) {
        await page.evaluate((z) => {
          const m = window.__afterglow.mapCtrl.map;
          m.jumpTo({ center: [113.2644, 23.1291], zoom: z, bearing: 0, pitch: 0 });
        }, z);
        await page.waitForTimeout(420);
        marks.push(z);
      }
      const before = requests.length;
      await page.waitForTimeout(260);
      const returnReqs = esriImagery(before).filter((r) => /\/tile\/2\//.test(r.url)).length;
      // 在回到 z2.2 后统计这段时间内 z2 层级全球瓦片请求
      allReturnRequests.push(returnReqs);
      if (i === 0) firstReturn = returnReqs;
    }
    const s = await snap();
    fs.writeFileSync(path.join(ARTIFACTS, 'zoom-roundtrip.json'), JSON.stringify({ returnZ2Requests: allReturnRequests, styles: s.sources, diag: s.diag, styleLoads: s.styleLoads }, null, 2));
    assert.equal(s.diag.globalBaseSetTilesCalls, 0, '缩放触发了全球底图 setTiles');
    assert.equal(s.diag.globalBaseSetTilesCalls, 0);
    assert.equal(s.styleLoads, 0, '缩放触发了 style.load 重建');
    const z2After = allReturnRequests.reduce((a, b) => a + b, 0);
    assert.ok(z2After <= 6, `返回 z2.2 后 z2 瓦片重取过多: ${JSON.stringify(allReturnRequests)}`);
    assert.ok(esriImagery().length > 0);
    const nonDyn = requests.slice(0, 2000).filter((r) => /server\.arcgisonline\.com/.test(r.url)).every((r) => !/[?&](d|l)=/.test(r.url));
    assert.equal(nonDyn, true, '真实网络请求出现带 d/l 的全球底图 URL');
  });

  await step('旋转 360°：只更新相机，不重建 source 或清空全球瓦片', async () => {
    const beforeReq = requests.length;
    const beforeSnap = await snap();
    for (let deg = 45; deg <= 360; deg += 45) {
      await page.evaluate((bearing) => {
        const m = window.__afterglow.mapCtrl.map;
        m.jumpTo({ center: [113.2644, 23.1291], zoom: 2.2, bearing, pitch: 0 });
      }, deg % 360);
      await page.waitForTimeout(180);
    }
    await page.waitForTimeout(500);
    const afterSnap = await snap();
    fs.writeFileSync(path.join(ARTIFACTS, 'rotation-360.json'), JSON.stringify({ before: beforeSnap.diag, after: afterSnap.diag, newEsri: esriImagery(beforeReq).length }, null, 2));
    assert.equal(afterSnap.diag.globalBaseSetTilesCalls, 0);
    assert.deepEqual(afterSnap.sources['satellite-imagery'], beforeSnap.sources['satellite-imagery']);
    assert.equal(afterSnap.styleLoads, 0);
    assert.ok(esriImagery(beforeReq).length <= 24, `纯旋转触发了过多全球瓦片请求: ${esriImagery(beforeReq).length}`);
    const afterRot = await page.evaluate(() => window.__afterglow.mapCtrl.getDiagnostics());
    fs.writeFileSync(path.join(ARTIFACTS, 'rotation-map-errors.json'), JSON.stringify({ errors: afterRot.errors }, null, 2));
    assert.deepEqual(afterRot.errors, [], `旋转期间 MapLibre 记录了 source 错误: ${JSON.stringify(afterRot.errors.slice(0, 2))}`);
  });

  await step('太阳跨极区 bucket：仅极区 overlay 更新，全球源 URL 与请求保持稳定', async () => {
    await page.evaluate(() => {
      const mc = window.__afterglow.mapCtrl;
      mc.map.jumpTo({ center: [10, 80], zoom: 2.2, bearing: 0, pitch: 0 });
    });
    await page.waitForTimeout(1400);
    const before = await snap();
    const beforeReq = requests.length;
    await page.evaluate(() => window.__afterglow.mapCtrl.map.once('idle', () => { window.__v5PolarIdle = true; }));
    const target = new Date(Date.now() + 22 * 86400e3);
    await page.evaluate((iso) => {
      const mc = window.__afterglow.mapCtrl;
      mc.setTime(new Date(iso));
      window.__v5EventsMark = window.__v5TileEvents.length;
    }, target.toISOString());
    await page.waitForTimeout(1800);
    const after = await snap();
    const eventsAfter = await page.evaluate(() => window.__v5TileEvents.slice(window.__v5EventsMark || 0));
    const newRequests = requests.slice(beforeReq).map((r) => r.url);
    const newEsri = newRequests.filter((u) => /server\.arcgisonline\.com/.test(u));
    const polarUrlChanged = before.diag.polarUrl !== after.diag.polarUrl;
    const updatedSources = [...new Set(eventsAfter.filter((e) => e.loaded).map((e) => e.sourceId))];
    fs.writeFileSync(path.join(ARTIFACTS, 'polar-bucket.json'), JSON.stringify({
      beforeDiag: before.diag, afterDiag: after.diag, beforeReq, beforeUrl: before.diag.polarUrl, afterUrl: after.diag.polarUrl,
      newRequests: newRequests.slice(0, 80), newEsriCount: newEsri.length, eventsAfter: eventsAfter.slice(0, 120), updatedSources,
    }, null, 2));
    assert.equal(after.diag.globalBaseSetTilesCalls, 0, '跨太阳 bucket 调用了全球底图 setTiles');
    assert.equal(polarUrlChanged || after.diag.polarUpdates > before.diag.polarUpdates, true, `极区 overlay 未更新: ${before.diag.polarUrl} -> ${after.diag.polarUrl}`);
    assert.deepEqual(after.sources['satellite-imagery'], before.sources['satellite-imagery']);
    assert.deepEqual(after.sources['base-dark-source'], before.sources['base-dark-source']);
    assert.deepEqual(after.sources['base-terrain-source'], before.sources['base-terrain-source']);
    const globalSources = new Set(['satellite-imagery', 'base-dark-source', 'base-terrain-source', 'earth-fallback']);
    const globalTileUpdates = eventsAfter.filter((e) => globalSources.has(e.sourceId));
    assert.equal(globalTileUpdates.length, 0, `跨 bucket 后全球 source 仍有瓦片事件: ${JSON.stringify(globalTileUpdates.slice(0, 4))}`);
    const polarSourceIds = new Set(['polar-overlay-north-source', 'polar-overlay-south-source']);
    const polarUpdated = updatedSources.some((id) => polarSourceIds.has(id));
    assert.ok(polarUpdated || eventsAfter.some((e) => polarSourceIds.has(e.sourceId)), '极区 overlay 未触发新瓦片事件');
  });

  await step('清天气缓存不碰地图瓦片；清全部缓存明确重置地图瓦片缓存', async () => {
    const before = await snap();
    const beforeMapRef = await page.evaluate(() => {
      window.__v5MapRef = window.__afterglow.mapCtrl.map;
      window.__v5StyleDigest = JSON.stringify(window.__afterglow.mapCtrl.map.getStyle().sources);
      return true;
    });
    assert.equal(beforeMapRef, true);
    await page.click('#btn-settings');
    await page.waitForFunction(() => !document.querySelector('#settings-overlay').hidden);
    await page.click('[data-act="clear-weather-cache"]');
    await page.waitForTimeout(300);
    const weatherCleared = await page.evaluate(() => ({
      weatherCache: localStorage.getItem('afterglow.site-cache.v4'),
      sameMap: window.__v5MapRef === window.__afterglow.mapCtrl.map,
      sameStyle: window.__v5StyleDigest === JSON.stringify(window.__afterglow.mapCtrl.map.getStyle().sources),
      diag: window.__afterglow.mapCtrl.getDiagnostics(),
    }));
    assert.equal(weatherCleared.weatherCache, null, '清天气缓存未移除天气业务缓存');
    assert.equal(weatherCleared.sameMap, true, '清天气缓存重建了地图实例');
    assert.equal(weatherCleared.sameStyle, true, '清天气缓存重建了地图 style');
    assert.equal(weatherCleared.diag.globalBaseSetTilesCalls, 0);
    const beforeAllReq = requests.length;
    await page.click('[data-act="clear-cache"]');
    await page.waitForTimeout(900);
    const afterAll = await page.evaluate(() => ({
      sameMap: window.__v5MapRef === window.__afterglow.mapCtrl.map,
      sources: Object.fromEntries(Object.entries(window.__afterglow.mapCtrl.map.getStyle().sources).filter(([, v]) => v.type === 'raster').map(([k, v]) => [k, v.tiles])),
      diag: window.__afterglow.mapCtrl.getDiagnostics(),
      settingsStill: !!localStorage.getItem('afterglow.settings.v1'),
    }));
    fs.writeFileSync(path.join(ARTIFACTS, 'cache-clear.json'), JSON.stringify({ weatherCleared, afterAll, newRequests: requests.slice(beforeAllReq).length }, null, 2));
    assert.equal(afterAll.sameMap, true, '清全部缓存不应销毁地图实例');
    assert.deepEqual(afterAll.sources['satellite-imagery'], before.sources['satellite-imagery'], '清全部缓存不应改全球 URL');
    assert.equal(afterAll.diag.globalBaseSetTilesCalls, 0);
    assert.equal(afterAll.settingsStill, true, '清全部缓存不应删用户偏好');
    assert.ok((afterAll.diag.tileCacheClears || 0) >= 1, '清全部缓存没有调用 TileManager.clearTiles');
    assert.ok(esriImagery(beforeAllReq).length > 0, '清全部缓存后当前视口瓦片应重新请求');
    await page.click('#btn-settings-close');
  });

  await step('瓦片缓存测试期间无控制台错误与失败请求', async () => {
    assert.deepEqual(diag.errors, []);
    assert.deepEqual(diag.failed, []);
    assert.deepEqual(diag.badResponses, []);
  });
} catch (err) {
  if (!failed.some((f) => err.message.includes(f))) failed.push('tile-cache setup: ' + err.message);
  try { const pages = context?.pages() || []; if (pages.length) await saveTrace(context, ARTIFACTS, 'tile-cache-trace');
    await dumpFailure(ARTIFACTS, 'tile-cache-failure', pages[0], { stage: 'tile-cache' }); } catch { /* 忽略 */ }
  console.error('tile-cache e2e:', passed, 'passed,', failed.length, 'failed');
  await browser.close(); await server.close(); process.exit(1);
}
await browser.close(); await server.close();
console.log(`\ntile-cache e2e: ${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);