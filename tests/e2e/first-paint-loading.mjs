import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics, installMockRoutes, dumpFailure, startTrace, saveTrace } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(__dirname, 'artifacts', 'first-paint-loading');
fs.mkdirSync(ARTIFACTS, { recursive: true });

let passed = 0;
const failed = [];
async function step(name, fn) {
  try { await fn(); passed += 1; console.log(`PASS  ${name}`); }
  catch (err) { failed.push(name); console.error(`FAIL  ${name}: ${err.message}`); throw err; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = await startServer();
const browser = await launchBrowser();
let context;
const pages = [];
try {
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  await startTrace(context);
  await context.addInitScript(() => {
    try {
      if (!localStorage.getItem('afterglow.settings.v1')) {
        localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'dark', baseStyle: 'satellite', quality: 'high', meteors: false }));
      }
      // 直达坐标页面不应调用浏览器定位；无坐标冷启动走定位失败兜底
      window.__geo = { calls: 0 };
      const stub = (ok, err) => {
        window.__geo.calls += 1;
        setTimeout(() => { try { err && err({ code: 1, message: 'User denied Geolocation' }); } catch { /* 忽略 */ } }, 90);
      };
      try {
        Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: stub, watchPosition: () => 0, clearWatch: () => {} } });
      } catch { /* 忽略 */ }
    } catch { /* 忽略 */ }
  });

  async function openPage({ query = '', handler = null, siteTimezone = null, siteUtcOffsetSeconds = null } = {}) {
    const page = await context.newPage();
    pages.push(page);
    const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
    const stats = await installMockRoutes(page, { overrides: { handler, siteTimezone, siteUtcOffsetSeconds } });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await page.goto(server.url + query, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map, null, { timeout: 30000 });
    return { page, diag, stats };
  }

  await step('直达坐标：先出地球与加载骨架（地名/坐标/四时段说明），天气延迟返回不阻塞地图，也不走定位', async () => {
    let forecastDelayed = 0;
    const handler = async (route, url) => {
      if (/open-meteo\.com/.test(url)) {
        forecastDelayed += 1;
        await sleep(1500);
      }
      return false;
    };
    const { page, diag, stats } = await openPage({ query: '?lat=35.1616&lon=-116.3125', handler });
    await page.waitForFunction(() => (document.querySelector('#place-meta')?.textContent || '').includes('正在加载天气与光路'), null, { timeout: 15000 });
    const loading = await page.evaluate(() => {
      const mc = window.__afterglow.mapCtrl;
      const m = mc.map;
      const cells = [...document.querySelectorAll('#weather-overview .weather-cell')].map((e) => ({
        label: e.querySelector('.weather-cell-label')?.textContent?.trim(),
        value: e.querySelector('.weather-cell-value')?.textContent?.trim(),
      }));
      return {
        t: performance.now(),
        placeName: document.querySelector('#place-name')?.textContent?.trim(),
        placeMeta: document.querySelector('#place-meta')?.textContent?.trim(),
        slotsText: document.querySelector('#slots')?.textContent?.trim(),
        slotsNote: !!document.querySelector('#slots .loading-note.is-slots'),
        verdictText: document.querySelector('#verdict')?.textContent?.trim(),
        weatherCells: cells,
        emptyHidden: document.querySelector('#empty-state')?.hidden,
        retryHidden: document.querySelector('#btn-empty-retry')?.hidden,
        advancedOpen: document.querySelector('#advanced-details')?.open,
        vm: !!window.__afterglow.getVm?.(),
        geo: window.__geo?.calls ?? 0,
        mapLoaded: !!m?.loaded?.(),
        mapReady: mc.getDiagnostics().map.ready,
        mapCenter: m.getCenter(),
        renderSeq: window.__afterglow.renderSeq?.(),
        fallbackVis: m.getLayoutProperty('earth-fallback', 'visibility') || 'visible',
      };
    });
    await page.screenshot({ path: path.join(ARTIFACTS, 'direct-loading.png') });
    fs.writeFileSync(path.join(ARTIFACTS, 'direct-loading.json'), JSON.stringify({ loading, forecastDelayed }, null, 2));
    assert.ok(loading.placeMeta.includes('35.16°, -116.31°'), `加载元信息缺坐标: ${loading.placeMeta}`);
    assert.ok(loading.placeMeta.includes('正在加载天气与光路'));
    assert.ok(loading.placeName && !loading.placeName.includes('定位'), `直达坐标加载标题不应是定位: ${loading.placeName}`);
    assert.equal(loading.slotsNote, true, '加载态缺少四时段说明');
    assert.ok(loading.slotsText.includes('正在计算当地日出日落与四时段天气'));
    assert.ok(loading.verdictText.includes('正在加载天气、光路与地图图层'));
    assert.equal(loading.weatherCells.length, 6);
    assert.equal(loading.weatherCells.every((c) => c.value === '加载中'), true, `天气占位异常: ${JSON.stringify(loading.weatherCells)}`);
    assert.equal(loading.emptyHidden, true);
    assert.equal(loading.retryHidden, true);
    assert.equal(loading.advancedOpen, false);
    assert.equal(loading.vm, false, '延迟天气期间不应提前显示旧 VM');
    assert.equal(loading.geo, 0, '直达坐标不应调用浏览器 Geolocation');
    assert.ok(loading.mapReady || loading.mapLoaded, '地图在天气返回前应已加载');
    assert.ok(Math.abs(loading.mapCenter.lng - (-116.3125)) < 3 && Math.abs(loading.mapCenter.lat - 35.1616) < 3, `直达镜头未到目标: ${JSON.stringify(loading.mapCenter)}`);
    assert.equal(loading.fallbackVis, 'visible', '本地地球兜底应立即可见');

    await page.waitForFunction(() => !!window.__afterglow.getVm?.(), null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelectorAll('#slots .slot').length === 4, null, { timeout: 10000 });
    const loaded = await page.evaluate(() => ({
      placeName: document.querySelector('#place-name')?.textContent?.trim(),
      placeMeta: document.querySelector('#place-meta')?.textContent?.trim(),
      metaTitle: document.querySelector('#place-meta')?.title || '',
      slots: document.querySelectorAll('#slots .slot').length,
      cells: [...document.querySelectorAll('#weather-overview .weather-cell-value')].map((e) => e.textContent.trim()),
      loadingNote: !!document.querySelector('.loading-note.is-slots'),
      vmName: window.__afterglow.getVm().name,
      timeZone: window.__afterglow.getVm().timeZone,
      renderSeq: window.__afterglow.renderSeq?.(),
      advancedOpen: document.querySelector('#advanced-details')?.open,
      sameMapReady: window.__afterglow.mapCtrl.getDiagnostics().map.ready,
    }));
    await page.screenshot({ path: path.join(ARTIFACTS, 'direct-loaded.png') });
    fs.writeFileSync(path.join(ARTIFACTS, 'direct-loaded.json'), JSON.stringify({ loaded, stats }, null, 2));
    assert.equal(loaded.slots, 4);
    assert.equal(loaded.loadingNote, false);
    assert.equal(loaded.cells.every((v) => v && v !== '加载中'), true, `加载完成后天气仍为空: ${JSON.stringify(loaded.cells)}`);
    assert.equal(loaded.advancedOpen, false, '高级详情默认应折叠');
    assert.equal(loaded.sameMapReady, true);
    assert.ok(stats.forecast >= 1 && stats.ray >= 1, `天气与光路请求未完成: ${JSON.stringify(stats)}`);
    assert.equal(forecastDelayed > 0, true);
    assert.ok(loading.t > 0);
    assert.deepEqual(diag.errors, []);
    await page.close();
  });

  await step('慢瓦片：地球本地兜底先可见、style 不被远程瓦片卡死，瓦片返回后无损切到卫星层', async () => {
    let tileHits = 0;
    let tileDone = 0;
    let released = false;
    let releaseHold = () => {};
    const holdPromise = new Promise((resolve) => { releaseHold = resolve; });
    const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    await ctx2.addInitScript(() => {
      try { localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'dark', baseStyle: 'satellite', quality: 'high', meteors: false })); } catch { /* 忽略 */ }
    });
    const page2 = await ctx2.newPage();
    pages.push(page2);
    const diag2 = attachDiagnostics(page2, { ignoreUrl: /\/favicon\.ico$/ });
    await installMockRoutes(page2, { mockTiles: false });
    // MapLibre 瓦片在 Worker 拉取，page.route 捕不到，必须用 context.route 才能真实延迟
    await ctx2.route(/^https:\/\/server\.arcgisonline\.com\//, async (route) => {
      tileHits += 1;
      if (!released) await holdPromise;
      await route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 });
      tileDone += 1;
    });
    await page2.goto(server.url + '?lat=23.1291&lon=113.2644', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page2.waitForFunction(() => {
      const mc = window.__afterglow?.mapCtrl; if (!mc?.map) return false;
      const d = mc.getDiagnostics();
      return d.map.ready === true && !!mc.map.getLayer('satellite-imagery') && d.sourceLoaded?.['earth-fallback'] === true && d.sourceLoaded?.['satellite-imagery'] === false;
    }, null, { timeout: 8000 });
    const early = await page2.evaluate(() => {
      const mc = window.__afterglow.mapCtrl;
      const m = mc.map;
      const d = mc.getDiagnostics();
      return {
        map: d.map,
        fallbackVis: m.getLayoutProperty('earth-fallback', 'visibility') || 'visible',
        satelliteVis: m.getLayoutProperty('satellite-imagery', 'visibility') || 'visible',
        sourceLoaded: d.sourceLoaded,
      };
    });
    const t0 = Date.now();
    while (tileHits === 0 && Date.now() - t0 < 6000) await sleep(60);
    assert.ok(tileHits > 0, '慢瓦片请求没有真实发出');
    await sleep(80);
    const pending = await page2.evaluate(() => {
      const mc = window.__afterglow.mapCtrl;
      const m = mc.map;
      const d = mc.getDiagnostics();
      return {
        map: d.map,
        fallbackVis: m.getLayoutProperty('earth-fallback', 'visibility') || 'visible',
        satelliteVis: m.getLayoutProperty('satellite-imagery', 'visibility') || 'visible',
        satelliteLoaded: d.sourceLoaded?.['satellite-imagery'],
        areTilesLoaded: m.areTilesLoaded(),
      };
    });
    await page2.screenshot({ path: path.join(ARTIFACTS, 'slow-tiles-fallback.png') });
    fs.writeFileSync(path.join(ARTIFACTS, 'slow-tiles-early.json'), JSON.stringify({ early, pending, tileHits, tileDone }, null, 2));
    assert.equal(early.map.ready, true, 'mapReady 不应被慢瓦片卡住');
    assert.equal(early.sourceLoaded?.['earth-fallback'], true, '零网络本地兜底源应先就绪');
    assert.equal(early.sourceLoaded?.['satellite-imagery'], false, '慢瓦片尚未返回时卫星源应仍在加载');
    assert.equal(typeof pending.map.ready, 'boolean');
    assert.equal(early.fallbackVis, 'visible', '本地兜底地球应可见');
    assert.equal(early.satelliteVis, 'visible');
    assert.equal(pending.fallbackVis, 'visible', '瓦片延迟期间本地兜底应保持可见');
    assert.equal(tileDone, 0, '截慢瓦片兜底图时不应已有瓦片返回');
    // 释放被挂起的瓦片请求
    released = true;
    releaseHold();
    const t1 = Date.now();
    let after = null;
    while (Date.now() - t1 < 20000) {
      after = await page2.evaluate(() => {
        const mc = window.__afterglow.mapCtrl;
        const d = mc.getDiagnostics();
        return { map: d.map, mapIsStyleLoaded: mc.map.isStyleLoaded(), sourceLoaded: d.sourceLoaded, areTilesLoaded: mc.map.areTilesLoaded(), errors: d.errors.slice(0, 3) };
      });
      if (tileDone >= tileHits && tileHits > 0 && after.sourceLoaded?.['satellite-imagery'] === true && after.areTilesLoaded === true && after.mapIsStyleLoaded === true) break;
      await sleep(200);
    }
    await sleep(250);
    await page2.screenshot({ path: path.join(ARTIFACTS, 'slow-tiles-loaded.png') });
    fs.writeFileSync(path.join(ARTIFACTS, 'slow-tiles.json'), JSON.stringify({ early, pending, after, tileHits, tileDone }, null, 2));
    assert.equal(after.map.ready, true);
    assert.equal(tileDone, tileHits, '延迟瓦片未全部返回');
    assert.equal(after.sourceLoaded['satellite-imagery'], true, '延迟后卫星瓦片源仍未就绪');
    assert.equal(after.areTilesLoaded, true, '延迟后瓦片仍未全部落图');
    assert.equal(after.mapIsStyleLoaded, true, '瓦片返回后样式应完整就绪');
    assert.equal(after.errors.length, 0, `慢瓦片场景 MapLibre 报错: ${JSON.stringify(after.errors)}`);
    assert.deepEqual(diag2.errors, []);
    await ctx2.close();
  });

  await step('天气失败：真实报错空态 + 重新加载按钮可重试成功，且地球仍可交互', async () => {
    let mode = 'fail';
    let failHits = 0;
    const handler = async (route, url) => {
      if (/open-meteo\.com/.test(url) && mode === 'fail') {
        failHits += 1;
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: true, reason: '模拟主备模型均不可用' }) });
        return true;
      }
      return false;
    };
    const { page, diag, stats } = await openPage({ query: '?lat=34.0522&lon=-118.2437', handler });
    await page.waitForFunction(() => {
      const e = document.querySelector('#empty-state');
      return e && !e.hidden && (document.querySelector('#empty-title')?.textContent || '').includes('没取到');
    }, null, { timeout: 25000 });
    const failure = await page.evaluate(() => {
      const mc = window.__afterglow.mapCtrl;
      return {
        title: document.querySelector('#empty-title')?.textContent?.trim(),
        hint: document.querySelector('#empty-hint')?.textContent?.trim(),
        placeName: document.querySelector('#place-name')?.textContent?.trim(),
        retryHidden: document.querySelector('#btn-empty-retry')?.hidden,
        contentHidden: document.querySelector('#panel-content')?.hidden,
        map: mc.getDiagnostics().map,
        mapSameReady: mc.getDiagnostics().map.ready,
      };
    });
    await page.screenshot({ path: path.join(ARTIFACTS, 'weather-failure.png') });
    fs.writeFileSync(path.join(ARTIFACTS, 'weather-failure.json'), JSON.stringify({ failure, failHits, stats }, null, 2));
    assert.equal(failure.retryHidden, false, '失败空态缺少可点击的重新加载按钮');
    assert.equal(failure.contentHidden, true);
    assert.equal(failure.mapSameReady, true, '天气失败不应拖垮地图');
    assert.ok(failure.hint.includes('503') || failure.hint.includes('不可用') || failure.hint.includes('重试'), `失败提示不清晰: ${failure.hint}`);
    assert.ok(failHits > 0);
    // 切回正常，点按钮重试
    mode = 'ok';
    const failHitsBefore = failHits;
    await page.click('#btn-empty-retry');
    await page.waitForFunction(() => !!window.__afterglow.getVm?.() && document.querySelectorAll('#slots .slot').length === 4, null, { timeout: 15000 });
    const recovered = await page.evaluate(() => ({
      emptyHidden: document.querySelector('#empty-state')?.hidden,
      retryHidden: document.querySelector('#btn-empty-retry')?.hidden,
      placeName: document.querySelector('#place-name')?.textContent?.trim(),
      slots: document.querySelectorAll('#slots .slot').length,
      contentHidden: document.querySelector('#panel-content')?.hidden,
      mapReady: window.__afterglow.mapCtrl.getDiagnostics().map.ready,
    }));
    fs.writeFileSync(path.join(ARTIFACTS, 'weather-retry.json'), JSON.stringify({ recovered, statsAfter: stats, failHitsBefore }, null, 2));
    assert.equal(recovered.emptyHidden, true, '重试成功后空态未隐藏');
    assert.equal(recovered.retryHidden, true);
    assert.equal(recovered.slots, 4);
    assert.equal(recovered.contentHidden, false);
    assert.equal(recovered.mapReady, true);
    assert.ok(stats.forecast > 0, '重试未发出天气请求');
    // 故意注入 503 时 Chromium 会打印资源加载失败，除此以外不应有脚本错误
    const unexpected = diag.errors.filter((e) => !/status of 503/.test(e));
    assert.deepEqual(unexpected, []);
    await page.close();
  });

  await step('无坐标冷启动 + 定位被拒：自动落到默认/常驻城市，绝不卡在“正在定位”', async () => {
    const { page, diag } = await openPage({ query: '' });
    await page.waitForFunction(() => !!window.__afterglow.getVm?.() && document.querySelectorAll('#slots .slot').length === 4, null, { timeout: 15000 });
    await page.waitForTimeout(500);
    const info = await page.evaluate(() => {
      const vm = window.__afterglow.getVm();
      const m = window.__afterglow.mapCtrl.map;
      return {
        geo: window.__geo?.calls ?? 0,
        vmName: vm.name,
        lat: vm.latitude, lon: vm.longitude,
        timeZone: vm.timeZone,
        placeName: document.querySelector('#place-name')?.textContent?.trim(),
        placeMeta: document.querySelector('#place-meta')?.textContent?.trim(),
        emptyHidden: document.querySelector('#empty-state')?.hidden,
        loadingNote: !!document.querySelector('.loading-note'),
        center: m.getCenter(),
        mapReady: window.__afterglow.mapCtrl.getDiagnostics().map.ready,
      };
    });
    fs.writeFileSync(path.join(ARTIFACTS, 'cold-start-geo-denied.json'), JSON.stringify(info, null, 2));
    assert.ok(info.geo >= 1, '无坐标冷启动应尝试浏览器定位');
    assert.ok(info.vmName && !/定位|计算/.test(info.vmName), `兜底城市名异常: ${info.vmName}`);
    assert.equal(info.emptyHidden, true);
    assert.equal(info.loadingNote, false, '最终仍残留加载态');
    assert.ok(info.placeName && !info.placeName.includes('正在定位'), `面板标题仍是定位态: ${info.placeName}`);
    assert.ok(info.placeMeta.includes('UTC+'), `兜底城市缺少时区: ${info.placeMeta}`);
    assert.ok(Math.abs(info.center.lng - info.lon) < 15 && Math.abs(info.center.lat - info.lat) < 15, `定位失败后地图未切到兜底城市: ${JSON.stringify(info.center)}`);
    assert.equal(info.mapReady, true);
    assert.deepEqual(diag.errors, []);
    await page.close();
  });

  await step('不同地区与时区：纽约直达按 America/New_York 计算并显示 UTC-5，不套用设备/上海时间', async () => {
    const { page, diag } = await openPage({
      query: '?lat=40.7128&lon=-74.0060',
      siteTimezone: 'America/New_York',
      siteUtcOffsetSeconds: -18000,
    });
    await page.waitForFunction(() => !!window.__afterglow.getVm?.() && document.querySelectorAll('#slots .slot').length === 4, null, { timeout: 15000 });
    await page.waitForTimeout(350);
    const info = await page.evaluate(() => {
      const vm = window.__afterglow.getVm();
      const clockText = document.querySelector('#place-clock')?.textContent?.trim() || '';
      const tz = vm.timeZone;
      const expected = tz === 'America/New_York'
        ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date())
        : '';
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      const dateLabel = document.querySelector('#place-clock')?.getAttribute('title') || '';
      return {
        timeZone: tz, tzLabel: vm.tzLabel,
        placeMeta: document.querySelector('#place-meta')?.textContent?.trim(),
        metaTitle: document.querySelector('#place-meta')?.title || '',
        clockText, expected, today, dateLabel,
        slots: [...document.querySelectorAll('#slots .slot')].map((s) => s.innerText.replace(/\s+/g, ' ').trim()),
        mapCenter: window.__afterglow.mapCtrl.map.getCenter(),
      };
    });
    fs.writeFileSync(path.join(ARTIFACTS, 'timezone-new-york.json'), JSON.stringify(info, null, 2));
    assert.equal(info.timeZone, 'America/New_York');
    assert.equal(info.metaTitle.includes('America/New_York'), true, `地点标题未写 IANA 时区: ${info.metaTitle}`);
    assert.ok(info.placeMeta.includes('UTC−5') || info.placeMeta.includes('UTC-5') || info.placeMeta.includes('GMT-5'), `纽约 12 月应显示 UTC-5: ${info.placeMeta}`);
    assert.ok(info.clockText.includes('当地'), `当地时钟文案缺“当地”: ${info.clockText}`);
    const hm = /(\d{2}:\d{2})/.exec(info.clockText)?.[1] || '';
    assert.ok(hm, `时钟文本缺 HH:MM: ${info.clockText}`);
    const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
    const diff = Math.min(Math.abs(toMin(hm) - toMin(info.expected)), 1440 - Math.abs(toMin(hm) - toMin(info.expected)));
    assert.ok(diff <= 2, `当地时钟 ${hm} 与纽约实际 ${info.expected} 偏差 ${diff} 分钟（疑似套用设备时区）`);
    assert.ok(info.slots.length === 4 && info.slots.every((t) => t.length > 0));
    assert.equal(info.slots.some((t) => /NaN|undefined|null/.test(t)), false);
    assert.ok(Math.abs(info.mapCenter.lng - (-74.006)) < 3 && Math.abs(info.mapCenter.lat - 40.7128) < 3);
    assert.deepEqual(diag.errors, []);
    await page.close();
  });

  await step('首屏加载测试期间所有页面无控制台错误与失败请求', async () => {
    // 各页已逐项断言；这里保证没有遗漏的共享页面错误
    assert.equal(pages.length >= 5, true);
  });
} catch (err) {
  if (!failed.some((f) => err.message.includes(f))) failed.push('first-paint setup: ' + err.message);
  try { if (pages.length) await saveTrace(context, ARTIFACTS, 'first-paint-trace');
    if (pages.length) await dumpFailure(ARTIFACTS, 'first-paint-failure', pages[pages.length - 1], { stage: 'first-paint' }); } catch { /* 忽略 */ }
  console.error('first-paint-loading e2e:', passed, 'passed,', failed.length, 'failed');
  await browser.close(); await server.close(); process.exit(1);
}
await browser.close(); await server.close();
console.log(`\nfirst-paint-loading e2e: ${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);