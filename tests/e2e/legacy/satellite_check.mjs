/**
 * A4 卫星云图验收：zoom=12 时网络层无任何 z≥7 请求，GIBS 瓦片全 200。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'verify', 'satellite');
mkdirSync(OUT, { recursive: true });
const URL_ = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8765/';

const fails = [];
const notes = [];
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errs = [];
const gibs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push(`pageerror: ${String(e).slice(0, 140)}`));
page.on('response', (r) => {
  if (r.url().includes('gibs.earthdata.nasa.gov')) gibs.push({ status: r.status(), url: r.url() });
});

await page.goto(URL_, { waitUntil: 'load' });
await page.waitForTimeout(3500);

// 先飞到广州塔 z=12（机位视角），再开云图
await page.evaluate(() => window.__afterglow.mapCtrl.flyTo(23.1065, 113.3245, 12, 420));
await page.waitForTimeout(3000);

await page.click('#btn-satellite');
// Capabilities 文档实测可达 10 秒左右：等到状态条出现成像时间再断言，避免固定等待偶发误判
await page.waitForFunction(() => /成像/.test(document.getElementById('satellite-bar')?.textContent || ''), { timeout: 25000 }).catch(() => {});
await page.waitForTimeout(600);

const info = await page.evaluate(() => {
  const m = window.__afterglow.mapCtrl.map;
  const layers = m.getStyle().layers.map((l) => ({ id: l.id, type: l.type }));
  const satLayer = layers.find((l) => l.id === 'gibs-satellite-layer') || layers.find((l) => /gibs|himawari|goes/i.test(l.id));
  let src = null;
  if (satLayer) {
    const s = m.getSource(satLayer.id) || m.getSource('satellite-src');
    if (s && s.serialize) {
      const d = s.serialize();
      src = { maxzoom: d.maxzoom, tileSize: d.tileSize, type: d.type };
    }
  }
  const bar = document.getElementById('satellite-bar');
  return {
    satLayerId: satLayer ? satLayer.id : null,
    src,
    barText: bar ? bar.textContent.trim().slice(0, 110) : null,
    zoom: m.getZoom(),
  };
});

notes.push(`zoom=${info.zoom.toFixed(2)} 卫星图层=${info.satLayerId}`);
notes.push(`数据源: ${JSON.stringify(info.src)}`);
notes.push(`状态条: "${info.barText}"`);

// 解析 GIBS 瓦片 URL 里的 z
const zList = [];
for (const g of gibs) {
  const m = g.url.match(/\/(\d+)\/\d+\/\d+\.(?:png|jpg|jpeg)/i)
    || g.url.match(/[?&]z=(\d+)/i)
    || g.url.match(/Level(\d+)/i);
  if (m) zList.push(Number(m[1]));
}
const zMax = zList.length ? Math.max(...zList) : -1;
const z7plus = zList.filter((z) => z >= 7);
const ok200 = gibs.filter((g) => g.status === 200).length;
const bad = gibs.filter((g) => g.status >= 400);

notes.push(`GIBS 瓦片请求 ${gibs.length} 个：200=${ok200} 4xx/5xx=${bad.length}`);
notes.push(`请求的 z 值: ${[...new Set(zList)].sort((a, b) => a - b).join(', ')}（最大 ${zMax}）`);
notes.push(`z≥7 的请求数: ${z7plus.length}`);

if (z7plus.length > 0) fails.push(`A4 有 ${z7plus.length} 个 z≥7 请求（应严格 maxzoom: 6）`);
if (bad.length > 0) {
  fails.push(`A4 有 ${bad.length} 个 GIBS 瓦片失败`);
  for (const b of bad.slice(0, 3)) notes.push(`   ${b.status} ${b.url.slice(0, 100)}`);
}
if (info.src && info.src.maxzoom !== 6) {
  fails.push(`A4 数据源 maxzoom=${info.src.maxzoom}，应为 6`);
}
if (!info.barText || !/成像/.test(info.barText)) fails.push('A4 状态条没显示成像时间');

await page.screenshot({ path: path.join(OUT, 'satellite-z12.png') });

// 欧洲无覆盖提示
await page.evaluate(() => window.__afterglow.mapCtrl.flyTo(48.8566, 2.3522, 6, 420));
await page.waitForFunction(() => /暂无|不支持/.test(document.getElementById('satellite-bar')?.textContent || ''), { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(600);
const euBar = await page.evaluate(() => document.getElementById('satellite-bar')?.textContent.trim().slice(0, 80));
notes.push(`欧洲提示: "${euBar}"`);
if (!/暂无|不支持/.test(euBar || '')) fails.push('A4 欧洲无覆盖提示缺失');
await page.screenshot({ path: path.join(OUT, 'satellite-europe.png') });

notes.push('');
notes.push(`console.error = ${errs.length}`);
for (const e of errs.slice(0, 4)) notes.push(`   ${e}`);

await browser.close();
console.log('='.repeat(78));
console.log('A4 卫星云图');
console.log('='.repeat(78));
console.log(notes.join('\n'));
console.log();
console.log(`未通过 ${fails.length} 项`);
for (const f of fails) console.log(`  FAIL ${f}`);
console.log('='.repeat(78));
process.exit(fails.length ? 1 : 0);
