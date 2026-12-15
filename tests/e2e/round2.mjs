/**
 * 地图部分验收 A1~A11。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'verify', 'round2');
mkdirSync(OUT, { recursive: true });
const URL_ = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8765/';

const fails = [];
const notes = [];
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errs = [];
const bad = [];
const tiles = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push(`pageerror: ${String(e).slice(0, 160)}`));
page.on('response', (r) => {
  if (r.status() >= 400) bad.push(`${r.status()} ${r.url().slice(0, 90)}`);
  if (r.url().includes('arcgisonline')) tiles.push(r.status());
});

await page.goto(URL_, { waitUntil: 'load' });
// MapLibre 从 CDN 加载 5 MB，线上比本地慢；等到 mapCtrl 就绪再测
await page.waitForFunction(() => !!window.__afterglow?.mapCtrl, { timeout: 45000 });
await page.waitForTimeout(5000);

// ============ A2 双视角形态 ============
const z0 = await page.evaluate(() => {
  const m = window.__afterglow.mapCtrl;
  return {
    zoom: m.zoom(),
    hasMapLibre: !!window.maplibregl || !!m.maplibregl,
    proj: m.map.getProjection ? (() => {
      try { return JSON.stringify(m.map.getProjection()); } catch { return 'n/a'; }
    })() : 'no-api',
    layers: m.map.getStyle().layers.map((l) => l.id),
  };
});
notes.push(`A2 初始: zoom=${z0.zoom.toFixed(2)} MapLibre=${z0.hasMapLibre} 投影=${z0.proj}`);
notes.push(`   图层: ${z0.layers.join(', ')}`);
if (!z0.hasMapLibre) fails.push('A2 没用 MapLibre');
await page.screenshot({ path: path.join(OUT, 'a2-globe-z2.png') });

// 夜半球与晨昏线是否画了（用 queryRenderedFeatures 公开 API，不碰私有 _data）
const term = await page.evaluate(() => {
  const m = window.__afterglow.mapCtrl.map;
  const cnt = (layerId) => {
    try {
      if (!m.getLayer(layerId)) return -1;
      return m.queryRenderedFeatures(undefined, { layers: [layerId] }).length;
    } catch { return -2; }
  };
  // 夜半球格子数：数据源序列化的 MultiPolygon 环数
  let cellCount = 0;
  try {
    const src = m.getSource('night-src');
    const d = src.serialize ? src.serialize().data : null;
    if (d && d.features && d.features[0]) {
      cellCount = d.features[0].geometry.coordinates.length;
    }
  } catch { /* 忽略 */ }
  return {
    night: cnt('night-fill'),
    subpoint: cnt('sun-subpoint'),
    line: cnt('terminator-line'),
    cellCount,
  };
});
notes.push(`A5 晨昏线: 夜半球渲染片=${term.night} 分界线渲染片=${term.line} `
  + `直射点=${term.subpoint}（在背面时为 0，正常） 夜半球格子数=${term.cellCount}`);
// 直射点可能在地背面（当前视野看不到），所以不强制要求 >0；
// 数据源里有它就算画对了。
const hasSubpointData = await page.evaluate(() => {
  try {
    const d = window.__afterglow.mapCtrl.map.getSource('subpoint-src').serialize().data;
    return d && d.features && d.features.length > 0;
  } catch { return false; }
});
if (term.night < 1) fails.push('A5 夜半球暗区没画出来');
if (term.line < 1) fails.push('A5 晨昏线没画出来');
if (!hasSubpointData) fails.push('A5 太阳直射点数据源为空');
if (term.cellCount < 500) fails.push(`A5 夜半球格子只有 ${term.cellCount} 个，应 ≥500`);

// 飞到广州塔 z=11 看 2D 平面
await page.evaluate(() => {
  window.__afterglow.mapCtrl.flyTo(23.1065, 113.3245, 11, 420);
});
await page.waitForTimeout(3500);
const z1 = await page.evaluate(() => {
  const m = window.__afterglow.mapCtrl;
  return {
    zoom: m.zoom(),
    center: m.map.getCenter(),
    starVisible: document.getElementById('starfield')?.classList.contains('is-visible'),
  };
});
notes.push(`A2 广州塔: zoom=${z1.zoom.toFixed(2)} 中心=(${z1.center.lat.toFixed(4)}, ${z1.center.lng.toFixed(4)}) `
  + `星空显示=${z1.starVisible}`);
if (Math.abs(z1.center.lat - 23.1065) > 0.01) {
  fails.push(`A2 经纬度颠倒或偏移：期望 23.1065，实得 ${z1.center.lat}`);
}
if (z1.starVisible) fails.push('A7 2D 模式不该显示星空');
await page.screenshot({ path: path.join(OUT, 'a2-flat-z11.png') });

// 拉远回 3D，星空应出现
await page.evaluate(() => window.__afterglow.mapCtrl.flyTo(20, 110, 2, 0));
await page.waitForTimeout(3000);
const z2 = await page.evaluate(() => ({
  zoom: window.__afterglow.mapCtrl.zoom(),
  starVisible: document.getElementById('starfield')?.classList.contains('is-visible'),
  starCanvas: (() => {
    const c = document.getElementById('starfield');
    return c ? { w: c.width, h: c.height } : null;
  })(),
}));
notes.push(`A7 拉远: zoom=${z2.zoom.toFixed(2)} 星空显示=${z2.starVisible} `
  + `canvas=${JSON.stringify(z2.starCanvas)}`);
if (!z2.starVisible) fails.push('A7 3D 模式应显示星空');
await page.screenshot({ path: path.join(OUT, 'a7-starfield.png') });

// ============ A3 零闪屏切主题 ============
const countFeatures = () => page.evaluate(() => {
  const m = window.__afterglow.mapCtrl.map;
  const cnt = (id) => {
    try {
      if (!m.getLayer(id)) return -1;
      return m.queryRenderedFeatures(undefined, { layers: [id] }).length;
    } catch { return -2; }
  };
  return { ray: cnt('sun-ray'), pin: cnt('site-pin'), term: cnt('night-fill') };
});
const before = await countFeatures();
for (let i = 0; i < 3; i++) {
  await page.click('#theme-seg .segmented-btn[data-mode="dark"]');
  await page.waitForTimeout(400);
  await page.click('#theme-seg .segmented-btn[data-mode="light"]');
  await page.waitForTimeout(400);
}
const after = await page.evaluate(() => {
  const m = window.__afterglow.mapCtrl.map;
  const vis = (id) => {
    try { return m.getLayoutProperty(id, 'visibility'); } catch { return 'err'; }
  };
  const cnt = (id) => {
    try {
      if (!m.getLayer(id)) return -1;
      return m.queryRenderedFeatures(undefined, { layers: [id] }).length;
    } catch { return -2; }
  };
  return {
    ray: cnt('sun-ray'),
    pin: cnt('site-pin'),
    term: cnt('night-fill'),
    lightBase: vis('esri-light-base'),
    darkBase: vis('esri-dark-base'),
    styleId: m.getStyle().layers.length,
  };
});
notes.push(`A3 切主题 3 次: 射线 ${before.ray}→${after.ray}  标点 ${before.pin}→${after.pin}  `
  + `晨昏线 ${before.term}→${after.term}`);
notes.push(`   图层数=${after.styleId} lightBase=${after.lightBase} darkBase=${after.darkBase}`);
if (after.ray !== before.ray || after.pin !== before.pin || after.term !== before.term) {
  fails.push('A3 切主题后覆盖物丢失');
}
const t200 = tiles.filter((s) => s === 200).length;
notes.push(`   瓦片请求 ${tiles.length} 个，200=${t200}`);
await page.screenshot({ path: path.join(OUT, 'a3-after-theme-switch.png') });

// ============ A9 侧边栏折叠 ============
const pre = await page.evaluate(() => ({
  panelW: document.getElementById('panel').offsetWidth,
  mapW: document.getElementById('map').offsetWidth,
}));
await page.click('#btn-collapse');
await page.waitForTimeout(900);
const post = await page.evaluate(() => ({
  panelW: document.getElementById('panel').offsetWidth,
  collapsed: document.getElementById('panel').classList.contains('is-collapsed'),
  saved: localStorage.getItem('afterglow.panel-collapsed'),
  ariaExpanded: document.getElementById('btn-collapse').getAttribute('aria-expanded'),
}));
notes.push(`A9 折叠: 面板宽 ${pre.panelW}→${post.panelW}  collapsed=${post.collapsed} `
  + `localStorage=${post.saved} aria-expanded=${post.ariaExpanded}`);
if (post.panelW !== 56) fails.push(`A9 折叠后面板宽 ${post.panelW}，应为 56`);
if (post.saved !== '1') fails.push('A9 折叠状态没存 localStorage');
await page.screenshot({ path: path.join(OUT, 'a9-collapsed.png') });
await page.click('#btn-collapse');
await page.waitForTimeout(700);

// ============ A11 搜索框文案 ============
const ph = await page.evaluate(() => document.getElementById('search')?.placeholder);
notes.push(`A11 搜索框占位符: "${ph}"`);
if (ph !== '搜索地点') fails.push(`A11 占位符是 "${ph}"，应为"搜索地点"`);

// ============ A1 单引擎 ============
const residue = await page.evaluate(() => ({
  hasL: typeof window.L !== 'undefined',
  hasCesium: typeof window.Cesium !== 'undefined',
  leafletCss: !!document.querySelector('link[href*="leaflet"]'),
  cesiumCss: !!document.querySelector('link[href*="cesium"]'),
}));
notes.push(`A1 单引擎: window.L=${residue.hasL} window.Cesium=${residue.hasCesium} `
  + `leaflet CSS=${residue.leafletCss} cesium CSS=${residue.cesiumCss}`);
if (residue.hasL || residue.hasCesium || residue.leafletCss || residue.cesiumCss) {
  fails.push('A1 仍有 Leaflet/Cesium 残留');
}

notes.push('');
notes.push(`console.error = ${errs.length}`);
for (const e of errs.slice(0, 6)) notes.push(`   ${e}`);
notes.push(`HTTP >= 400 = ${bad.length}`);
for (const b of bad.slice(0, 6)) notes.push(`   ${b}`);

await browser.close();
console.log('='.repeat(80));
console.log('第二轮 A1~A11（地图部分）');
console.log('='.repeat(80));
console.log(notes.join('\n'));
console.log();
console.log(`未通过 ${fails.length} 项`);
for (const f of fails) console.log(`  FAIL ${f}`);
console.log(`截图: ${OUT}`);
console.log('='.repeat(80));
process.exit(fails.length || errs.length ? 1 : 0);
