/**
 * 新版前端冒烟：验证 ES Modules 能加载、核心交互能跑。
 * 这是门禁 B 的自检，不替代门禁 C 的完整验收。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'smoke');
mkdirSync(OUT, { recursive: true });
const URL_ = 'http://127.0.0.1:8765/';

const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext({
  viewport: { width: 1440, height: 900 },
})).newPage();

const errors = [];
const failed = [];
const bad = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e}`));
page.on('requestfailed', (r) => failed.push(`${r.url()} :: ${r.failure()?.errorText}`));
page.on('response', (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`); });

console.log('=== 1. 首屏加载 ===');
await page.goto(URL_, { waitUntil: 'load' });
await page.waitForTimeout(5000);

const init = await page.evaluate(() => ({
  title: document.title,
  surface: document.documentElement.getAttribute('data-surface'),
  sky: document.documentElement.getAttribute('data-sky'),
  placeName: document.getElementById('place-name')?.textContent,
  emptyHidden: document.getElementById('empty-state')?.hidden,
  hasGlobal: typeof window.__afterglow,
  leaflet: typeof window.L,
  themeSeg: document.getElementById('theme-seg')?.children.length,
}));
console.log('  ', JSON.stringify(init, null, 0));
await page.screenshot({ path: path.join(OUT, '01-initial.png') });

console.log('\n=== 2. 点击地图 ===');
const mapBox = await page.locator('#map').boundingBox();
await page.mouse.click(mapBox.x + mapBox.width * 0.45, mapBox.y + mapBox.height * 0.5);
await page.waitForTimeout(1000);
const seq0 = await page.evaluate(() => window.__afterglow?.renderSeq?.() ?? -1);
let clickOk = false;
try {
  await page.waitForFunction(
    (prev) => {
      const s = window.__afterglow?.renderSeq?.() ?? -1;
      const vm = window.__afterglow?.getVm?.();
      return s > 0 && s !== prev && vm && vm.slots && vm.slots.length === 4;
    },
    seq0, { timeout: 20000, polling: 100 },
  );
  clickOk = true;
} catch { clickOk = false; }
await page.waitForTimeout(1500);

const afterClick = await page.evaluate(() => {
  const vm = window.__afterglow?.getVm?.();
  const key = window.__afterglow?.getSlotKey?.();
  if (!vm) return { hasVm: false };
  const slot = vm.slots.find((s) => s.key === key);
  return {
    hasVm: true,
    name: vm.name,
    tz: vm.tzLabel,
    slotCount: vm.slots.length,
    slotKey: key,
    slotEmpty: slot?.empty,
    verdict: slot?.verdict,
    score: slot?.score,
    confidence: slot?.confidence,
    models: (slot?.models || []).map((m) => `${m.label}:${m.score == null ? 'null' : m.score.toFixed(1)}`),
    timelineFrames: slot?.timeline?.length ?? 0,
    marks: slot?.marks?.length ?? 0,
    azimuth: slot?.azimuthDeg,
    peakColor: slot?.peakColor,
    profilePoints: slot?.profilePoints?.length ?? 0,
    canvasNonBlank: (() => {
      const c = document.getElementById('profile-canvas');
      if (!c) return false;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
      return n > 500;
    })(),
    slotsDom: document.querySelectorAll('#slots .slot').length,
    modelsDom: document.querySelectorAll('#models .model-row').length,
    rayLabel: document.querySelector('.ray-label-text')?.textContent ?? null,
  };
});
console.log('  点击收敛:', clickOk);
console.log('  ', JSON.stringify(afterClick, null, 0));
await page.screenshot({ path: path.join(OUT, '02-after-click.png') });

console.log('\n=== 3. 搜索广州塔 ===');
let searchOk = false;
try {
  await page.fill('#search', '广州塔');
  await page.waitForFunction(() => {
    const ul = document.getElementById('search-results');
    return ul && !ul.hidden && ul.querySelectorAll('li').length > 0;
  }, null, { timeout: 12000, polling: 100 });
  await page.locator('#search-results li').first().click();
  await page.waitForFunction(
    () => {
      const vm = window.__afterglow?.getVm?.();
      return vm && vm.name && vm.name.includes('广州塔');
    },
    null, { timeout: 20000, polling: 100 },
  );
  searchOk = true;
} catch { searchOk = false; }
await page.waitForTimeout(2500);
const afterSearch = await page.evaluate(() => {
  const vm = window.__afterglow?.getVm?.();
  const key = window.__afterglow?.getSlotKey?.();
  const slot = vm?.slots?.find((s) => s.key === key);
  return {
    name: vm?.name,
    verdict: slot?.verdict,
    score: slot?.score,
    diagnosis: slot?.diagnosis,
    rayLabel: document.querySelector('.ray-label-text')?.textContent ?? null,
  };
});
console.log('  搜索收敛:', searchOk);
console.log('  ', JSON.stringify(afterSearch, null, 0));
await page.screenshot({ path: path.join(OUT, '03-after-search.png') });

console.log('\n=== 4. 切时段 ===');
let slotSwitchOk = true;
const slotKeys = await page.evaluate(() => (window.__afterglow?.getVm?.()?.slots || []).map((s) => s.key));
for (const k of slotKeys) {
  try {
    await page.click(`#slots .slot[data-key="${k}"]`);
    await page.waitForTimeout(500);
    const cur = await page.evaluate(() => window.__afterglow?.getSlotKey?.());
    if (cur !== k) { slotSwitchOk = false; console.log(`  FAIL 切到 ${k} 后实际是 ${cur}`); }
  } catch (e) {
    slotSwitchOk = false;
    console.log(`  FAIL 切 ${k}: ${e.message.slice(0, 80)}`);
  }
}
console.log('  四时段切换:', slotSwitchOk ? 'PASS' : 'FAIL');

console.log('\n=== 5. 主题切换 ===');
const surfaces = [];
for (const mode of ['light', 'dark']) {
  try {
    await page.click(`#theme-seg .segmented-btn[data-mode="${mode}"]`);
    await page.waitForTimeout(700);
    const s = await page.evaluate(() => ({
      surface: document.documentElement.getAttribute('data-surface'),
      sky: document.documentElement.getAttribute('data-sky'),
      text: getComputedStyle(document.body).color,
    }));
    surfaces.push({ mode, ...s });
    await page.screenshot({ path: path.join(OUT, `04-theme-${mode}.png`) });
  } catch (e) {
    surfaces.push({ mode, error: e.message.slice(0, 80) });
  }
}
for (const s of surfaces) console.log('  ', JSON.stringify(s));

console.log('\n=== 6. 卫星云图开关 ===');
try {
  await page.click('#btn-satellite');
  await page.waitForTimeout(6000);
  const sat = await page.evaluate(() => {
    const bar = document.getElementById('satellite-bar');
    return {
      barHidden: bar?.hidden,
      barText: bar?.textContent,
      isError: bar?.classList.contains('is-error'),
      tiles: document.querySelectorAll('.leaflet-tile').length,
    };
  });
  console.log('  ', JSON.stringify(sat));
  await page.screenshot({ path: path.join(OUT, '05-satellite.png') });
} catch (e) {
  console.log('  FAIL', e.message.slice(0, 100));
}

console.log('\n=== 7. 导出工坊 ===');
try {
  await page.click('#btn-poster');
  await page.waitForTimeout(400);
  const tabs = await page.locator('#workshop-tabs .workshop-tab').count();
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }),
    page.click('#workshop-download'),
  ]);
  const name = dl.suggestedFilename();
  await dl.saveAs(path.join(OUT, name));
  console.log('  导出成功:', name, `模板数=${tabs}`);
  await page.click('#btn-workshop-close');
} catch (e) {
  console.log('  FAIL', e.message.slice(0, 100));
}

console.log('\n=== 8. 移动端 390x844 ===');
const mpage = await (await browser.newContext({
  viewport: { width: 390, height: 844 },
})).newPage();
const merr = [];
mpage.on('console', (m) => { if (m.type() === 'error') merr.push(m.text()); });
mpage.on('pageerror', (e) => merr.push(String(e)));
await mpage.goto(URL_, { waitUntil: 'load' });
await mpage.waitForTimeout(4000);
const mbox = await mpage.locator('#map').boundingBox();
await mpage.mouse.click(mbox.x + mbox.width * 0.5, mbox.y + mbox.height * 0.4);
await mpage.waitForTimeout(6000);
const mob = await mpage.evaluate(() => ({
  scrollW: document.documentElement.scrollWidth,
  clientW: document.documentElement.clientWidth,
  drawerVisible: !!document.getElementById('drawer-handle')
    && getComputedStyle(document.getElementById('drawer-handle')).display !== 'none',
  panelSnap: document.getElementById('panel')?.getAttribute('data-snap'),
  topbarWrap: (() => {
    const el = document.querySelector('.hud-top-right');
    return el ? el.getBoundingClientRect().height : null;
  })(),
}));
console.log('  ', JSON.stringify(mob));
await mpage.screenshot({ path: path.join(OUT, '06-mobile.png') });

console.log('\n=== 9. 报错汇总 ===');
console.log('  desktop console.error:', errors.length, JSON.stringify(errors.slice(0, 6)));
console.log('  desktop requestfailed:', failed.length, JSON.stringify(failed.slice(0, 4)));
console.log('  desktop http>=400:', bad.length, JSON.stringify(bad.slice(0, 4)));
console.log('  mobile console.error:', merr.length, JSON.stringify(merr.slice(0, 4)));

await browser.close();
console.log('\n截图目录:', OUT);
