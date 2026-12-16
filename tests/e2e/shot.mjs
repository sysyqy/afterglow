// 基线截图脚本：打开本地静态站点，两个视口各截一张，同时收集 console / pageerror / 失败请求 / 4xx-5xx / 瓦片请求。
// 用法：node tests/e2e/shot.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUT_DIR = path.join(__dirname, 'baseline');
const URL_ = process.env.SHOT_URL || 'http://127.0.0.1:8765/';
const WAIT_MS = Number(process.env.SHOT_WAIT_MS || 12000);
function findSystemChrome() {
  const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  for (const root of roots) {
    const candidate = path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}
const SYSTEM_CHROME = findSystemChrome();

const VIEWPORTS = [
  { name: 'desktop-1440x900', width: 1440, height: 900 },
  { name: 'mobile-390x844', width: 390, height: 844 },
];

fs.mkdirSync(OUT_DIR, { recursive: true });

function rect(b) {
  if (!b) return null;
  return {
    x: Math.round(b.x * 100) / 100,
    y: Math.round(b.y * 100) / 100,
    width: Math.round(b.width * 100) / 100,
    height: Math.round(b.height * 100) / 100,
    right: Math.round((b.x + b.width) * 100) / 100,
    bottom: Math.round((b.y + b.height) * 100) / 100,
  };
}

function overlapArea(a, b) {
  if (!a || !b) return null;
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return Math.round(w * h * 100) / 100;
}

async function launchBrowser() {
  // 优先用 Playwright 自带 chromium；失败则退回本机 Chrome。
  try {
    const browser = await chromium.launch({ headless: true });
    return { browser, kind: 'playwright bundled chromium', executablePath: '(playwright managed)' };
  } catch (err) {
    console.log(`[launch] bundled chromium 失败：${err.message.split('\n')[0]}`);
    if (!SYSTEM_CHROME) throw err;
    console.log('[launch] 退回系统 Chrome');
    const browser = await chromium.launch({ executablePath: SYSTEM_CHROME, headless: true });
    return { browser, kind: 'system Google Chrome (executablePath)', executablePath: SYSTEM_CHROME };
  }
}

async function runViewport(browser, vp) {
  const report = {
    viewport: vp.name,
    consoleErrors: [],
    consoleWarnings: [],
    pageErrors: [],
    failedRequests: [],
    badResponses: [],
    tiles: [],
  };

  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    // 不授予 geolocation 权限、不设置坐标 —— 让定位自然被拒绝
    permissions: [],
  });
  const page = await context.newPage();
  const bodyJobs = [];

  page.on('console', (msg) => {
    const type = msg.type();
    const entry = `[${type}] ${msg.text()}`;
    if (type === 'error') report.consoleErrors.push(entry);
    else if (type === 'warning') report.consoleWarnings.push(entry);
  });
  page.on('pageerror', (err) => {
    report.pageErrors.push(`${err.name}: ${err.message}`);
  });
  page.on('requestfailed', (req) => {
    const f = req.failure();
    report.failedRequests.push(`${req.method()} ${req.url()} :: ${f ? f.errorText : 'unknown'}`);
  });
  page.on('response', (res) => {
    const url = res.url();
    const status = res.status();
    const ct = res.headers()['content-type'] || '(none)';
    if (status >= 400) {
      report.badResponses.push(`${status} ${url} (content-type: ${ct})`);
    }
    if (url.includes('cartocdn')) {
      const tile = { url, status, contentType: ct };
      report.tiles.push(tile);
      // 取第一张瓦片的响应体留证（写到 baseline/ 下）
      if (report.tiles.length === 1) {
        bodyJobs.push(
          res.body().then((buf) => {
            const file = path.join(OUT_DIR, 'tile-sample.png');
            fs.writeFileSync(file, buf);
            tile.bodyBytes = buf.length;
            tile.savedTo = file;
          }).catch((e) => { tile.bodyError = e.message; }),
        );
      }
    }
  });

  let gotoError = null;
  try {
    await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } catch (err) {
    gotoError = err.message;
  }

  await page.waitForTimeout(WAIT_MS);
  await Promise.allSettled(bodyJobs);

  const geoPerm = await page.evaluate(async () => {
    try {
      const s = await navigator.permissions.query({ name: 'geolocation' });
      return s.state;
    } catch (e) { return `query failed: ${e.message}`; }
  }).catch((e) => `evaluate failed: ${e.message}`);

  const boxes = {
    map: rect(await page.locator('#map').boundingBox().catch(() => null)),
    zoom: rect(await page.locator('.leaflet-control-zoom').boundingBox().catch(() => null)),
    search: rect(await page.locator('.search').boundingBox().catch(() => null)),
  };
  const overlap = overlapArea(boxes.zoom, boxes.search);

  const texts = await page.evaluate(() => ({
    placeName: document.getElementById('place-name')?.textContent ?? '(missing)',
    status: document.getElementById('status')?.textContent ?? '(missing)',
    title: document.title,
    coords: document.getElementById('coords')?.textContent ?? '(missing)',
    tileImgCount: document.querySelectorAll('.leaflet-tile').length,
    tileImgLoaded: Array.from(document.querySelectorAll('.leaflet-tile')).filter((i) => i.complete && i.naturalWidth > 0).length,
  })).catch((e) => ({ error: e.message }));

  const shotPath = path.join(OUT_DIR, `${vp.name}.png`);
  await page.screenshot({ path: shotPath, fullPage: false });

  await context.close();

  return { report, boxes, overlap, texts, geoPerm, gotoError, shotPath };
}

function dump(result) {
  const { report, boxes, overlap, texts, geoPerm, gotoError, shotPath } = result;
  console.log('');
  console.log('='.repeat(78));
  console.log(`VIEWPORT: ${report.viewport}`);
  console.log('='.repeat(78));
  if (gotoError) console.log(`[goto] ERROR: ${gotoError}`);
  console.log(`geolocation permission state: ${geoPerm}`);
  console.log('');
  console.log('-- boundingBox --');
  console.log(`#map                  : ${JSON.stringify(boxes.map)}`);
  console.log(`.leaflet-control-zoom : ${JSON.stringify(boxes.zoom)}`);
  console.log(`.search               : ${JSON.stringify(boxes.search)}`);
  console.log(`zoom ∩ search 重叠面积 : ${overlap === null ? 'N/A（元素缺失）' : overlap + ' px²'}`);
  console.log('');
  console.log('-- textContent --');
  console.log(`#place-name : ${JSON.stringify(texts.placeName)}`);
  console.log(`#status     : ${JSON.stringify(texts.status)}`);
  console.log(`#coords     : ${JSON.stringify(texts.coords)}`);
  console.log(`document.title : ${JSON.stringify(texts.title)}`);
  console.log(`.leaflet-tile 数量 : ${texts.tileImgCount}（naturalWidth>0 的 ${texts.tileImgLoaded}）`);
  console.log('');
  console.log(`-- cartocdn 瓦片请求（共 ${report.tiles.length} 条）--`);
  for (const t of report.tiles) {
    console.log(`  status=${t.status} content-type=${t.contentType}${t.bodyBytes ? ` bytes=${t.bodyBytes}` : ''} ${t.url}`);
  }
  if (report.tiles.length === 0) console.log('  (无)');
  console.log('');
  console.log(`-- console error（共 ${report.consoleErrors.length} 条）--`);
  for (const e of report.consoleErrors) console.log(`  ${e}`);
  if (report.consoleErrors.length === 0) console.log('  (无)');
  console.log('');
  console.log(`-- console warning（共 ${report.consoleWarnings.length} 条）--`);
  for (const e of report.consoleWarnings) console.log(`  ${e}`);
  if (report.consoleWarnings.length === 0) console.log('  (无)');
  console.log('');
  console.log(`-- pageerror（共 ${report.pageErrors.length} 条）--`);
  for (const e of report.pageErrors) console.log(`  ${e}`);
  if (report.pageErrors.length === 0) console.log('  (无)');
  console.log('');
  console.log(`-- requestfailed（共 ${report.failedRequests.length} 条）--`);
  for (const e of report.failedRequests) console.log(`  ${e}`);
  if (report.failedRequests.length === 0) console.log('  (无)');
  console.log('');
  console.log(`-- response status >= 400（共 ${report.badResponses.length} 条）--`);
  for (const e of report.badResponses) console.log(`  ${e}`);
  if (report.badResponses.length === 0) console.log('  (无)');
  console.log('');
  console.log(`screenshot -> ${shotPath}`);
}

const { browser, kind, executablePath } = await launchBrowser();
console.log(`[launch] browser = ${kind}`);
console.log(`[launch] executablePath = ${executablePath}`);
console.log(`[launch] version = ${browser.version()}`);
console.log(`[shot] url = ${URL_}`);
console.log(`[shot] wait = ${WAIT_MS} ms`);
console.log(`[shot] outDir = ${OUT_DIR}`);

const results = [];
for (const vp of VIEWPORTS) {
  const r = await runViewport(browser, vp);
  results.push(r);
  dump(r);
}

await browser.close();

console.log('');
console.log('#'.repeat(78));
console.log('汇总');
console.log('#'.repeat(78));
for (const r of results) {
  console.log(
    `${r.report.viewport}: console.error=${r.report.consoleErrors.length} ` +
    `console.warn=${r.report.consoleWarnings.length} pageerror=${r.report.pageErrors.length} ` +
    `requestfailed=${r.report.failedRequests.length} http>=400=${r.report.badResponses.length} ` +
    `tiles=${r.report.tiles.length} zoom∩search=${r.overlap}px² ` +
    `place-name=${JSON.stringify(r.texts.placeName)} status=${JSON.stringify(r.texts.status)}`,
  );
}
console.log('DONE');
