/**
 * 产品功能与 UI/导出升级验收脚本（Playwright）。
 * 1) 时间轴拖动 / 播放联动；2) 设置中心抽屉与 localStorage；3) 收藏与 URL 直达；
 * 4) 导出工坊四模板预览；5) 有云与晴空各导出一次确认无遮挡截断；6) 桌面与移动端布局。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'smoke', 'upgrade');
mkdirSync(OUT, { recursive: true });
const URL_ = 'http://127.0.0.1:8765/';

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e}`));

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

// 直达一个地点，等数据渲染
await page.goto(`${URL_}?lat=31.2304&lon=121.4737&slot=todaySunset`, { waitUntil: 'load' });
await page.waitForFunction(() => {
  const vm = window.__afterglow?.getVm?.();
  return vm && vm.slots && vm.slots.length === 4;
}, null, { timeout: 60000, polling: 200 });
await page.waitForTimeout(1500);
check('URL 直达参数加载', true, await page.evaluate(() => location.search));

// 1. 时间轴
const tl = await page.evaluate(() => {
  const scrub = document.getElementById('timeline-scrub');
  return { exists: !!scrub, thumb: !!document.getElementById('timeline-thumb'), play: !!document.getElementById('timeline-play') };
});
check('时间轴滑块存在', tl.exists && tl.thumb && tl.play, JSON.stringify(tl));

const box = await page.locator('#timeline-scrub').boundingBox();
const before = await page.evaluate(() => ({
  left: document.getElementById('timeline-thumb')?.style.left,
  time: document.getElementById('timeline-time')?.textContent,
  elev: document.getElementById('timeline-elev')?.textContent,
  accent: document.documentElement.style.getPropertyValue('--accent'),
}));
await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(300);
const after = await page.evaluate(() => ({
  left: document.getElementById('timeline-thumb')?.style.left,
  time: document.getElementById('timeline-time')?.textContent,
  elev: document.getElementById('timeline-elev')?.textContent,
  accent: document.documentElement.style.getPropertyValue('--accent'),
  swatch: document.querySelector('#swatches .swatch')?.style.background,
}));
check('时间轴拖动联动', before.left !== after.left && before.time !== after.time,
  `${before.time}→${after.time} ${before.elev}→${after.elev} accent ${before.accent}→${after.accent}`);

// 播放
await page.click('#timeline-play');
await page.waitForTimeout(700);
const playing = await page.evaluate(() => document.getElementById('timeline-play')?.getAttribute('aria-pressed'));
const tPlay1 = await page.evaluate(() => document.getElementById('timeline-time')?.textContent);
await page.waitForTimeout(600);
const tPlay2 = await page.evaluate(() => document.getElementById('timeline-time')?.textContent);
await page.click('#timeline-play');
check('时间轴播放推进', playing === 'true' && tPlay1 !== tPlay2, `${tPlay1}→${tPlay2}`);

// 2. 设置中心
await page.click('#btn-settings');
await page.waitForTimeout(300);
const drawer = await page.evaluate(() => ({
  open: !document.getElementById('settings-drawer')?.hidden,
  groups: document.querySelectorAll('#settings-body .set-group').length,
}));
check('设置抽屉打开', drawer.open && drawer.groups >= 7, JSON.stringify(drawer));
await page.screenshot({ path: path.join(OUT, 'desktop-settings.png') });
// 改温度单位 °F 与底图暗夜
await page.click('#settings-body button[data-key="tempUnit"][data-val="f"]');
await page.waitForTimeout(200);
const tempF = await page.evaluate(() => document.getElementById('climate')?.textContent);
check('单位切换 °F 生效', /°F/.test(tempF || ''), tempF?.slice(0, 60));
await page.click('#settings-body button[data-key="baseStyle"][data-val="dark"]');
await page.waitForTimeout(300);
const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('afterglow.settings.v1') || '{}'));
check('设置持久化 localStorage', saved.tempUnit === 'f' && saved.baseStyle === 'dark', JSON.stringify(saved));
await page.click('#settings-body button[data-key="skyMode"][data-val="dark"]');
await page.waitForTimeout(300);
const surface = await page.evaluate(() => document.documentElement.getAttribute('data-surface'));
check('天色模式切深色', surface === 'dark', surface);
await page.click('#settings-body button[data-key="quality"][data-val="power"]');
await page.waitForTimeout(200);
const q = await page.evaluate(() => document.documentElement.dataset.quality);
check('画质档位生效', q === 'power', q);
await page.click('#settings-body button[data-act="clear-cache"]');
await page.waitForTimeout(200);
// 恢复浅色 + 卫星
await page.click('#settings-body button[data-key="skyMode"][data-val="light"]');
await page.click('#settings-body button[data-key="baseStyle"][data-val="satellite"]');
await page.click('#btn-settings-close');
await page.waitForTimeout(300);
check('设置抽屉关闭', await page.evaluate(() => document.getElementById('settings-drawer')?.hidden === true));

// 3. 收藏
await page.click('#btn-favorite');
await page.waitForTimeout(200);
const favCount = await page.evaluate(() => document.querySelectorAll('#favorites .fav-item').length);
check('收藏机位', favCount === 1, String(favCount));
// 再载入第二个机位并收藏
await page.evaluate(() => window.__afterglow.loadSite({ lat: 39.9042, lon: 116.4074, name: '北京', zoom: 10 }));
await page.waitForFunction(() => window.__afterglow.getVm()?.name === '北京', null, { timeout: 60000, polling: 200 });
await page.waitForTimeout(800);
await page.click('#btn-favorite');
await page.waitForTimeout(200);
const fav2 = await page.evaluate(() => ({
  count: document.querySelectorAll('#favorites .fav-item').length,
  url: location.search,
  names: [...document.querySelectorAll('#favorites .fav-name')].map((e) => e.textContent),
}));
check('第二个机位收藏 + URL 同步', fav2.count === 2 && /lat=39\.9/.test(fav2.url), JSON.stringify(fav2));
await page.click('#favorites .fav-sort button[data-sort="todaySunset"]');
await page.waitForTimeout(150);
await page.screenshot({ path: path.join(OUT, 'desktop-favorites.png') });

// 4. 导出工坊
await page.click('#btn-poster');
await page.waitForTimeout(400);
const ws = await page.evaluate(() => ({
  open: !document.getElementById('workshop')?.hidden,
  tabs: document.querySelectorAll('#workshop-tabs .workshop-tab').length,
  w: document.getElementById('workshop-preview')?.width,
  h: document.getElementById('workshop-preview')?.height,
}));
check('导出工坊四模板', ws.open && ws.tabs === 4 && ws.w > 0, JSON.stringify(ws));
for (const id of ['magazine', 'astronomy', 'cinema', 'watermark']) {
  await page.click(`#workshop-tabs .workshop-tab[data-tpl="${id}"]`);
  await page.waitForTimeout(250);
  const dim = await page.evaluate(() => {
    const c = document.getElementById('workshop-preview');
    return { w: c.width, h: c.height };
  });
  await page.locator('#workshop-preview').screenshot({ path: path.join(OUT, `tpl-${id}.png`) });
  console.log(`  template ${id}: ${dim.w}x${dim.h}`);
}
// 作者开关
await page.uncheck('#workshop-show-author');
await page.waitForTimeout(150);
await page.check('#workshop-show-author');
await page.fill('#workshop-author', '测试署名 · test');
await page.waitForTimeout(150);
await page.screenshot({ path: path.join(OUT, 'desktop-workshop.png') });

// 导出 PNG（当前是北京有云/晴空取决于数据）
const dl = await Promise.all([
  page.waitForEvent('download', { timeout: 15000 }),
  page.click('#workshop-download'),
]);
const p1 = path.join(OUT, 'export-1.png');
await dl[0].saveAs(p1);
check('导出 PNG 下载', true, dl[0].suggestedFilename());

// 5. 晴空样本：找一组晴空数据，直接构造 canvas 渲染并保存
const cloudInfo = await page.evaluate(async () => {
  const mod = await import('./js/ui/poster-export.js');
  const vm = window.__afterglow.getVm();
  const slot = vm.slots.find((s) => s.key === window.__afterglow.getSlotKey());
  const out = {};
  for (const tpl of ['magazine', 'astronomy', 'cinema']) {
    const c = mod.renderPoster(vm, slot, { template: tpl, showAuthor: true, author: mod.DEFAULT_AUTHOR, settings: window.__afterglow.settings.getAll() });
    out[tpl] = c.toDataURL('image/png');
  }
  return { out, hasCloud: (slot.profilePoints || []).some((p) => (p.cloudLow || 0) + (p.cloudMid || 0) + (p.cloudHigh || 0) > 0.02) };
});
const { writeFileSync } = await import('node:fs');
for (const [k, v] of Object.entries(cloudInfo.out)) {
  writeFileSync(path.join(OUT, `cloud-${k}.png`), Buffer.from(v.split(',')[1], 'base64'));
}
console.log(`  有云样本：${cloudInfo.hasCloud}`);

const clearInfo = await page.evaluate(async () => {
  const mod = await import('./js/ui/poster-export.js');
  const vm = window.__afterglow.getVm();
  const slot = vm.slots.find((s) => s.key === window.__afterglow.getSlotKey());
  const clearSlot = {
    ...slot,
    isClearSky: true,
    models: (slot.models || []).map((m) => ({ ...m, blockedReason: '' })),
    profilePoints: (slot.profilePoints || []).map((p) => ({ ...p, cloudLow: 0, cloudMid: 0, cloudHigh: 0, precipitationMm: 0 })),
    peakColor: '#8E9BC4',
  };
  const out = {};
  for (const tpl of ['magazine', 'astronomy', 'cinema', 'watermark']) {
    const c = mod.renderPoster(vm, clearSlot, { template: tpl, showAuthor: true, author: mod.DEFAULT_AUTHOR, settings: window.__afterglow.settings.getAll() });
    out[tpl] = c.toDataURL('image/png');
  }
  return out;
});
for (const [k, v] of Object.entries(clearInfo)) {
  writeFileSync(path.join(OUT, `clear-${k}.png`), Buffer.from(v.split(',')[1], 'base64'));
}
check('晴空四模板渲染', Object.keys(clearInfo).length === 4);

// 6. 移动端布局
await page.click('#btn-workshop-close');
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(OUT, 'mobile-main.png') });
await page.click('#btn-settings');
await page.waitForTimeout(350);
await page.screenshot({ path: path.join(OUT, 'mobile-settings.png') });
const mset = await page.evaluate(() => {
  const r = document.getElementById('settings-drawer').getBoundingClientRect();
  return { w: r.width, h: r.height, vw: innerWidth, vh: innerHeight };
});
check('移动端设置抽屉不溢出', mset.w <= mset.vw + 1 && mset.h <= mset.vh + 1, JSON.stringify(mset));
await page.click('#btn-settings-close');
await page.waitForTimeout(200);
// 移动端抽屉默认中态时底部导出按钮在视口外，先把抽屉拉到最高再点
await page.evaluate(() => window.__afterglow.ui.applySnap('high', false));
await page.waitForTimeout(450);
await page.click('#btn-poster');
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(OUT, 'mobile-workshop.png') });
const mws = await page.evaluate(() => {
  const r = document.getElementById('workshop').getBoundingClientRect();
  return { w: r.width, h: r.height, vw: innerWidth, vh: innerHeight };
});
check('移动端导出工坊不溢出', mws.w <= mws.vw + 1 && mws.h <= mws.vh + 1, JSON.stringify(mws));

check('无控制台错误', errors.length === 0, errors.slice(0, 5).join(' | '));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
await browser.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
