/**
 * 严格计时 + 黑块取证。
 *
 * verify.mjs 的计时有漏洞：它等的是"#cards .card 数量 > 0"，而旧卡片在
 * 新请求返回前不会清空，所以测到的是"发起请求"的时间，不是"出结果"的时间。
 * 这里改为等 status 清空（refresh 完成才 setStatus('')）+ 卡片内容真正换新。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'verify-strict');
mkdirSync(OUT, { recursive: true });
const URL_ = process.env.VERIFY_URL || 'http://127.0.0.1:8765/';

const browser = await chromium.launch({ headless: true });
const results = [];

for (const vp of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const page = await ctx.newPage();
  const tiles = [];
  const errs = [];
  page.on('response', (r) => {
    if (/arcgisonline/.test(r.url())) tiles.push({ u: r.url(), s: r.status() });
  });
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));

  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForTimeout(6000);

  // ---------- 严格计时：地图点选 ----------
  const mapBox = await page.locator('#map').boundingBox();
  const cardSig = () => page.evaluate(() => [...document.querySelectorAll('#cards .card')]
    .map((c) => c.innerText.replace(/\s+/g, ' ').trim()).join(' | '));

  const sig0 = await cardSig();
  const t0 = Date.now();
  await page.mouse.click(mapBox.x + mapBox.width * 0.5, mapBox.y + mapBox.height * 0.6);
  let clickMs = null;
  try {
    await page.waitForFunction(
      (prev) => {
        const st = document.getElementById('status');
        const cards = [...document.querySelectorAll('#cards .card')];
        const sig = cards.map((c) => c.innerText.replace(/\s+/g, ' ').trim()).join(' | ');
        return st && st.textContent.trim() === '' && cards.length > 0 && sig !== prev;
      },
      sig0, { timeout: 20000, polling: 50 },
    );
    clickMs = Date.now() - t0;
  } catch { /* 保持 null */ }

  const afterClick = {
    ms: clickMs,
    name: (await page.locator('#place-name').textContent())?.trim(),
    status: (await page.locator('#status').textContent())?.trim(),
    sig: await cardSig(),
  };

  // ---------- 严格计时：搜索 ----------
  const sig1 = await cardSig();
  const t1 = Date.now();
  let searchMs = null;
  let searchPicked = null;
  let geocodeMs = null;
  try {
    await page.fill('#search', '广州塔');
    const tg = Date.now();
    await page.waitForFunction(
      () => {
        const ul = document.getElementById('search-results');
        return ul && !ul.hidden && ul.querySelectorAll('li').length > 0;
      },
      null, { timeout: 10000, polling: 50 },
    );
    geocodeMs = Date.now() - tg;
    const first = page.locator('#search-results li').first();
    searchPicked = (await first.textContent())?.trim();
    await first.click();
    await page.waitForFunction(
      (prev) => {
        const st = document.getElementById('status');
        const cards = [...document.querySelectorAll('#cards .card')];
        const sig = cards.map((c) => c.innerText.replace(/\s+/g, ' ').trim()).join(' | ');
        return st && st.textContent.trim() === '' && cards.length > 0 && sig !== prev;
      },
      sig1, { timeout: 20000, polling: 50 },
    );
    searchMs = Date.now() - t1;
  } catch { /* 保持 null */ }

  const afterSearch = {
    geocodeMs, ms: searchMs, picked: searchPicked,
    name: (await page.locator('#place-name').textContent())?.trim(),
    meta: (await page.locator('#place-meta').textContent())?.trim(),
    status: (await page.locator('#status').textContent())?.trim(),
    sig: await cardSig(),
  };

  // ---------- 黑块取证：等瓦片彻底加载完再截图 ----------
  await page.waitForTimeout(8000);
  const tileState = await page.evaluate(() => {
    const all = [...document.querySelectorAll('.leaflet-tile')];
    const broken = all.filter((i) => !i.complete || i.naturalWidth === 0);
    return {
      total: all.length,
      loaded: all.length - broken.length,
      broken: broken.map((i) => i.src),
      visible: all.filter((i) => {
        const r = i.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0;
      }).length,
    };
  });
  await page.screenshot({ path: path.join(OUT, `${vp.name}-settled.png`) });

  results.push({
    vp: vp.name,
    afterClick, afterSearch, tileState,
    tileRequests: tiles.length,
    tileStatuses: [...new Set(tiles.map((t) => t.s))].sort(),
    errs,
  });
  await ctx.close();
}

await browser.close();

for (const r of results) {
  console.log('\n' + '='.repeat(76));
  console.log(`VIEWPORT ${r.vp}`);
  console.log('='.repeat(76));
  console.log('-- 严格计时：地图点选 --');
  console.log(`  出结果耗时 ${r.afterClick.ms} ms   标题 ${JSON.stringify(r.afterClick.name)}`);
  console.log(`  status ${JSON.stringify(r.afterClick.status)}`);
  console.log(`  卡片 ${r.afterClick.sig}`);
  console.log('-- 严格计时：搜索"广州塔" --');
  console.log(`  地理编码 ${r.afterSearch.geocodeMs} ms（300ms 防抖之后）`);
  console.log(`  全程耗时 ${r.afterSearch.ms} ms   选中 ${JSON.stringify(r.afterSearch.picked)}`);
  console.log(`  标题 ${JSON.stringify(r.afterSearch.name)}  副标题 ${JSON.stringify(r.afterSearch.meta)}`);
  console.log(`  status ${JSON.stringify(r.afterSearch.status)}`);
  console.log(`  卡片 ${r.afterSearch.sig}`);
  console.log('-- 瓦片（等 8 秒后）--');
  console.log(`  请求 ${r.tileRequests} 条  状态码 ${JSON.stringify(r.tileStatuses)}`);
  console.log(`  DOM 瓦片 ${r.tileState.total} 张，加载成功 ${r.tileState.loaded}，可见 ${r.tileState.visible}`);
  console.log(`  破损 ${r.tileState.broken.length} 张 ${JSON.stringify(r.tileState.broken.slice(0, 3))}`);
  console.log(`  console.error/pageerror: ${r.errs.length} ${JSON.stringify(r.errs.slice(0, 3))}`);
}
console.log('\n截图目录: ' + OUT);
