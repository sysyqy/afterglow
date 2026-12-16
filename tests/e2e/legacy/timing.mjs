/**
 * 计时分布实测：同一场景跑多轮，报 min/中位/max。
 * 单次测量受第三方地理编码延迟波动影响，不能作为结论。
 */
import { chromium } from 'playwright';

const URL_ = process.env.VERIFY_URL || 'http://127.0.0.1:8765/';
const ROUNDS = Number(process.env.ROUNDS || 4);

const browser = await chromium.launch({ headless: true });
const rows = [];

for (const vp of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const page = await ctx.newPage();
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForTimeout(4000);

  const sig = () => page.evaluate(() => [...document.querySelectorAll('#cards .card')]
    .map((c) => c.innerText.replace(/\s+/g, ' ').trim()).join(' | '));
  const done = (prev) => page.waitForFunction(
    (p) => {
      const st = document.getElementById('status');
      const cards = [...document.querySelectorAll('#cards .card')];
      const s = cards.map((c) => c.innerText.replace(/\s+/g, ' ').trim()).join(' | ');
      return st && st.textContent.trim() === '' && cards.length > 0 && s !== p;
    },
    prev, { timeout: 25000, polling: 50 },
  );

  for (let i = 0; i < ROUNDS; i++) {
    // ---- 地图点选：每轮换位置，保证真的重新计算
    const mapBox = await page.locator('#map').boundingBox();
    const fx = 0.3 + 0.4 * ((i % 3) / 2);
    const fy = 0.4 + 0.3 * ((i % 2));
    const s0 = await sig();
    const t0 = Date.now();
    await page.mouse.click(mapBox.x + mapBox.width * fx, mapBox.y + mapBox.height * fy);
    let clickMs = null;
    try { await done(s0); clickMs = Date.now() - t0; } catch { /* null */ }

    // ---- 搜索：每轮换一个词，避免命中浏览器/服务端缓存
    const words = ['广州塔', '上海', '杭州西湖', '北京'];
    const word = words[i % words.length];
    const s1 = await sig();
    const t1 = Date.now();
    let geoMs = null;
    let searchMs = null;
    try {
      await page.fill('#search', word);
      const tg = Date.now();
      await page.waitForFunction(() => {
        const ul = document.getElementById('search-results');
        return ul && !ul.hidden && ul.querySelectorAll('li').length > 0;
      }, null, { timeout: 12000, polling: 50 });
      geoMs = Date.now() - tg;
      await page.locator('#search-results li').first().click();
      await done(s1);
      searchMs = Date.now() - t1;
    } catch { /* null */ }

    rows.push({ vp: vp.name, round: i + 1, clickMs, word, geoMs, searchMs });
  }
  await ctx.close();
}
await browser.close();

const stat = (xs) => {
  const v = xs.filter((x) => x != null).sort((a, b) => a - b);
  if (!v.length) return '无数据';
  const med = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return `min=${v[0]} 中位=${med} max=${v[v.length - 1]} (${v.length}/${xs.length} 成功)`;
};

console.log('\n逐轮明细:');
console.log('  视口      轮  点选ms  搜索词      地理编码ms  搜索全程ms');
for (const r of rows) {
  console.log(`  ${r.vp.padEnd(9)} ${r.round}   ${String(r.clickMs).padStart(6)}  `
    + `${r.word.padEnd(10)} ${String(r.geoMs).padStart(8)}   ${String(r.searchMs).padStart(8)}`);
}

console.log('\n汇总:');
for (const vp of ['desktop', 'mobile']) {
  const rs = rows.filter((r) => r.vp === vp);
  console.log(`  ${vp}:`);
  console.log(`    地图点选 → 出结果 : ${stat(rs.map((r) => r.clickMs))}`);
  console.log(`    搜索地理编码       : ${stat(rs.map((r) => r.geoMs))}`);
  console.log(`    搜索 → 出结果      : ${stat(rs.map((r) => r.searchMs))}`);
}
