/**
 * Phase 1 验收脚本。
 *
 * 对照 Phase 1 验收标准逐条实测：
 *   1. 地图瓦片 100% 加载成功且无水印
 *   2. 控件无遮挡（缩放控件 ∩ 搜索框 = 0）
 *   3. 定位失败时不卡死，标题给出下一步
 *   4. 任意点选坐标 2 秒内出计算结果
 *   5. 搜索"广州塔"可用
 *   6. Console 零报错、Network 零 4xx/5xx
 *
 * 用法：node tests/e2e/verify.mjs
 * 环境变量：VERIFY_URL（默认 http://127.0.0.1:8765/）、VERIFY_OUT（截图目录）
 */

import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const URL_ = process.env.VERIFY_URL || 'http://127.0.0.1:8765/';
const OUT = process.env.VERIFY_OUT || path.join(HERE, 'verify');
mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [
  { name: 'desktop-1440x900', width: 1440, height: 900 },
  { name: 'mobile-390x844', width: 390, height: 844 },
];

/** 水印判定：把瓦片画到 canvas 上，看是否接近单色且含成片亮色文字像素。 */
async function inspectTileWatermark(page, tileSrc) {
  return page.evaluate(async (src) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const loaded = await new Promise((res) => {
      img.onload = () => res(true);
      img.onerror = () => res(false);
      img.src = src;
    });
    if (!loaded) return { ok: false, reason: 'tile 加载失败' };
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const { data } = g.getImageData(0, 0, c.width, c.height);
    const seen = new Set();
    let bright = 0;
    for (let i = 0; i < data.length; i += 4) {
      seen.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
      if (Math.max(data[i], data[i + 1], data[i + 2]) > 150) bright++;
    }
    return {
      ok: true, w: c.width, h: c.height,
      uniqueColors: seen.size, brightPixels: bright,
      // Carto 水印图实测：16 种颜色、无亮像素（文字是灰色）
      // 正常底图：数百到数千种颜色
      looksWatermarked: seen.size <= 40,
    };
  }, tileSrc);
}

function overlap(a, b) {
  if (!a || !b) return 0;
  const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y));
  return Math.round(x * y);
}

async function boxOf(page, sel) {
  const b = await page.locator(sel).first().boundingBox().catch(() => null);
  if (!b) return null;
  return { x: b.x, y: b.y, width: b.width, height: b.height, right: b.x + b.width, bottom: b.y + b.height };
}

const report = { url: URL_, when: new Date().toISOString(), viewports: [] };
let allPass = true;

const browser = await chromium.launch({ headless: true });

for (const vp of VIEWPORTS) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const page = await ctx.newPage();

  const consoleErrors = [];
  const consoleWarnings = [];
  const pageErrors = [];
  const failedRequests = [];
  const expectedAborts = [];
  const badResponses = [];
  const tileRequests = [];

  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
    if (m.type() === 'warning') consoleWarnings.push(m.text());
  });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('requestfailed', (r) => {
    const u = r.url();
    const err = r.failure()?.errorText || '';
    // 空气质量（AOD）是可选增强项，app.js 给它 1.5 秒超时后主动 abort。
    // 那是设计行为不是网络故障：主预报没受影响，AOD 走 0.15 缺省值。
    // 只有「AOD + 主动 abort」这一种组合豁免，其他任何失败照常判 FAIL。
    const isAod = /air-quality-api\.open-meteo\.com/.test(u);
    const isSelfAbort = err === 'net::ERR_ABORTED';
    const line = `${r.method()} ${u} :: ${err}`;
    if (isAod && isSelfAbort) expectedAborts.push(line);
    else failedRequests.push(line);
  });
  page.on('response', (r) => {
    const u = r.url();
    if (r.status() >= 400) badResponses.push(`${r.status()} ${u}`);
    if (/arcgisonline\.com|cartocdn\.com|tile\.openstreetmap/.test(u)) {
      tileRequests.push({ url: u, status: r.status(), ct: r.headers()['content-type'] || '' });
    }
  });

  const R = { name: vp.name, checks: {} };

  // ---- 初始加载：定位被拒的真实状态
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForTimeout(9000);

  R.checks.initial = {
    placeName: (await page.locator('#place-name').textContent())?.trim(),
    placeMeta: (await page.locator('#place-meta').textContent())?.trim(),
    status: (await page.locator('#status').textContent())?.trim(),
    geoPermission: await page.evaluate(async () => {
      try { return (await navigator.permissions.query({ name: 'geolocation' })).state; }
      catch { return 'unknown'; }
    }),
  };

  // ---- 控件是否遮挡
  const zoomBox = await boxOf(page, '.leaflet-control-zoom');
  const searchBox = await boxOf(page, '.search');
  const coordsBox = await boxOf(page, '.coords');
  R.checks.overlap = {
    zoom: zoomBox, search: searchBox, coords: coordsBox,
    zoomVsSearch: overlap(zoomBox, searchBox),
    zoomVsCoords: overlap(zoomBox, coordsBox),
  };

  // ---- 瓦片水印检查（拿一张真实已加载瓦片的 src）
  const loadedTile = await page.evaluate(() => {
    const imgs = [...document.querySelectorAll('.leaflet-tile')]
      .filter((i) => i.complete && i.naturalWidth > 0);
    return { count: imgs.length, src: imgs[0]?.src || null };
  });
  R.checks.tiles = {
    loadedCount: loadedTile.count,
    requestCount: tileRequests.length,
    statuses: [...new Set(tileRequests.map((t) => t.status))].sort(),
    contentTypes: [...new Set(tileRequests.map((t) => t.ct))],
    hosts: [...new Set(tileRequests.map((t) => new URL(t.url).host))],
    anyCarto: tileRequests.some((t) => /cartocdn/.test(t.url)),
  };
  if (loadedTile.src) {
    R.checks.tiles.watermarkProbe = await inspectTileWatermark(page, loadedTile.src);
    R.checks.tiles.sampleSrc = loadedTile.src;
  }

  // ---- 地图是否溢出视口
  const mapBox = await boxOf(page, '#map');
  R.checks.viewport = {
    mapBottom: mapBox?.bottom ?? null,
    viewportHeight: vp.height,
    overflows: (mapBox?.bottom ?? 0) > vp.height + 0.5,
    docScrollHeight: await page.evaluate(() => document.documentElement.scrollHeight),
  };

  await page.screenshot({ path: path.join(OUT, `${vp.name}-initial.png`) });

  // ---- 点选地图：计时到出结果
  const clickTarget = mapBox
    ? { x: mapBox.x + mapBox.width * 0.5, y: mapBox.y + mapBox.height * 0.6 }
    : { x: vp.width * 0.3, y: vp.height * 0.6 };

  const t0 = Date.now();
  await page.mouse.click(clickTarget.x, clickTarget.y);
  let clickMs = null;
  try {
    await page.waitForFunction(
      () => document.querySelectorAll('#cards .card').length > 0,
      null, { timeout: 15000 },
    );
    clickMs = Date.now() - t0;
  } catch { clickMs = null; }
  R.checks.mapClick = {
    ms: clickMs,
    within2s: clickMs !== null && clickMs <= 2000,
    cardCount: await page.locator('#cards .card').count(),
    placeName: (await page.locator('#place-name').textContent())?.trim(),
    status: (await page.locator('#status').textContent())?.trim(),
    firstCard: (await page.locator('#cards .card').first().innerText().catch(() => ''))
      .replace(/\s+/g, ' ').trim(),
  };
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(OUT, `${vp.name}-after-click.png`) });

  // ---- 搜索"广州塔"：计时到出结果
  const t1 = Date.now();
  let searchMs = null;
  let searchPicked = null;
  try {
    await page.fill('#search', '广州塔');
    await page.waitForFunction(
      () => {
        const ul = document.getElementById('search-results');
        return ul && !ul.hidden && ul.querySelectorAll('li').length > 0;
      },
      null, { timeout: 10000 },
    );
    const firstItem = page.locator('#search-results li').first();
    searchPicked = (await firstItem.textContent())?.trim();
    await firstItem.click();
    await page.waitForFunction(
      (prev) => {
        const n = document.getElementById('place-name');
        return n && n.textContent.trim() !== prev
          && document.querySelectorAll('#cards .card').length > 0;
      },
      R.checks.mapClick.placeName, { timeout: 15000 },
    );
    searchMs = Date.now() - t1;
  } catch { searchMs = null; }
  R.checks.search = {
    query: '广州塔',
    picked: searchPicked,
    ms: searchMs,
    within2s: searchMs !== null && searchMs <= 2000,
    placeName: (await page.locator('#place-name').textContent())?.trim(),
    placeMeta: (await page.locator('#place-meta').textContent())?.trim(),
    cardCount: await page.locator('#cards .card').count(),
    status: (await page.locator('#status').textContent())?.trim(),
  };
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(OUT, `${vp.name}-after-search.png`) });

  R.console = {
    errors: consoleErrors, warnings: consoleWarnings,
    pageErrors, failedRequests, badResponses,
    // AOD 主动 abort 单独记录，不进判定，但留痕可查
    expectedAborts,
  };

  // ---- 判定
  const P = {
    瓦片全部200: R.checks.tiles.statuses.length > 0
      && R.checks.tiles.statuses.every((s) => s === 200),
    无Carto水印源: !R.checks.tiles.anyCarto,
    瓦片内容非水印: R.checks.tiles.watermarkProbe?.ok === true
      && R.checks.tiles.watermarkProbe?.looksWatermarked === false,
    缩放不压搜索框: R.checks.overlap.zoomVsSearch === 0,
    缩放不压坐标胶囊: R.checks.overlap.zoomVsCoords === 0,
    定位失败不卡死: R.checks.initial.placeName !== '正在定位…',
    点选2秒出结果: R.checks.mapClick.within2s,
    搜索2秒出结果: R.checks.search.within2s,
    Console零报错: consoleErrors.length === 0 && pageErrors.length === 0,
    Network零4xx5xx: badResponses.length === 0 && failedRequests.length === 0,
    地图不溢出视口: !R.checks.viewport.overflows,
  };
  R.pass = P;
  R.allPass = Object.values(P).every(Boolean);
  if (!R.allPass) allPass = false;

  report.viewports.push(R);
  await ctx.close();
}

await browser.close();
report.allPass = allPass;
writeFileSync(path.join(OUT, 'verify-report.json'), JSON.stringify(report, null, 2));

// ---- 打印
for (const R of report.viewports) {
  console.log('\n' + '='.repeat(78));
  console.log(`VIEWPORT ${R.name}`);
  console.log('='.repeat(78));
  console.log('-- 初始状态（定位被拒）--');
  console.log(`  #place-name : ${JSON.stringify(R.checks.initial.placeName)}`);
  console.log(`  #place-meta : ${JSON.stringify(R.checks.initial.placeMeta)}`);
  console.log(`  #status     : ${JSON.stringify(R.checks.initial.status)}`);
  console.log(`  geolocation : ${R.checks.initial.geoPermission}`);
  console.log('-- 控件重叠 --');
  console.log(`  zoom   : ${JSON.stringify(R.checks.overlap.zoom)}`);
  console.log(`  search : ${JSON.stringify(R.checks.overlap.search)}`);
  console.log(`  zoom ∩ search = ${R.checks.overlap.zoomVsSearch} px²`);
  console.log(`  zoom ∩ coords = ${R.checks.overlap.zoomVsCoords} px²`);
  console.log('-- 瓦片 --');
  console.log(`  请求 ${R.checks.tiles.requestCount} 条，已加载 ${R.checks.tiles.loadedCount} 张`);
  console.log(`  状态码 ${JSON.stringify(R.checks.tiles.statuses)}  类型 ${JSON.stringify(R.checks.tiles.contentTypes)}`);
  console.log(`  主机 ${JSON.stringify(R.checks.tiles.hosts)}`);
  console.log(`  含 Carto: ${R.checks.tiles.anyCarto}`);
  if (R.checks.tiles.watermarkProbe) {
    const w = R.checks.tiles.watermarkProbe;
    console.log(`  水印探测: ${w.w}x${w.h} 唯一色=${w.uniqueColors} 亮像素=${w.brightPixels} `
      + `疑似水印=${w.looksWatermarked}`);
    console.log(`  样本 ${R.checks.tiles.sampleSrc}`);
  }
  console.log('-- 视口 --');
  console.log(`  #map bottom=${R.checks.viewport.mapBottom} 视口高=${R.checks.viewport.viewportHeight} `
    + `溢出=${R.checks.viewport.overflows} scrollHeight=${R.checks.viewport.docScrollHeight}`);
  console.log('-- 地图点选 --');
  console.log(`  耗时 ${R.checks.mapClick.ms} ms  (≤2000ms: ${R.checks.mapClick.within2s})`);
  console.log(`  卡片 ${R.checks.mapClick.cardCount} 张  标题 ${JSON.stringify(R.checks.mapClick.placeName)}`);
  console.log(`  首卡 ${R.checks.mapClick.firstCard}`);
  console.log(`  status ${JSON.stringify(R.checks.mapClick.status)}`);
  console.log('-- 搜索"广州塔" --');
  console.log(`  选中 ${JSON.stringify(R.checks.search.picked)}`);
  console.log(`  耗时 ${R.checks.search.ms} ms  (≤2000ms: ${R.checks.search.within2s})`);
  console.log(`  标题 ${JSON.stringify(R.checks.search.placeName)}  副标题 ${JSON.stringify(R.checks.search.placeMeta)}`);
  console.log(`  卡片 ${R.checks.search.cardCount} 张  status ${JSON.stringify(R.checks.search.status)}`);
  console.log('-- Console / Network --');
  console.log(`  console.error=${R.console.errors.length} warning=${R.console.warnings.length} `
    + `pageerror=${R.console.pageErrors.length} requestfailed=${R.console.failedRequests.length} `
    + `http>=400=${R.console.badResponses.length} `
    + `AOD主动abort(豁免)=${R.console.expectedAborts.length}`);
  for (const x of R.console.errors) console.log(`    [console.error] ${x}`);
  for (const x of R.console.warnings) console.log(`    [console.warn]  ${x}`);
  for (const x of R.console.pageErrors) console.log(`    [pageerror]     ${x}`);
  for (const x of R.console.failedRequests) console.log(`    [reqfailed]     ${x}`);
  for (const x of R.console.badResponses) console.log(`    [http>=400]     ${x}`);
  for (const x of R.console.expectedAborts) {
    console.log(`    [AOD 1.5s 超时主动 abort，不判 FAIL] ${x.slice(0, 120)}`);
  }
  console.log('-- 判定 --');
  for (const [k, v] of Object.entries(R.pass)) console.log(`  ${v ? 'PASS' : 'FAIL'}  ${k}`);
  console.log(`  => ${R.name}: ${R.allPass ? '全部通过' : '存在未通过项'}`);
}

console.log('\n' + '#'.repeat(78));
console.log(`总体: ${report.allPass ? '全部通过' : '存在未通过项'}`);
console.log(`截图目录: ${OUT}`);
console.log(`报告: ${path.join(OUT, 'verify-report.json')}`);
console.log('#'.repeat(78));

process.exit(report.allPass ? 0 : 1);
