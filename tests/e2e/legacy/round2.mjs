/**
 * 地图部分验收：球面投影、昼夜明暗、机位标点、太阳射线、星空显隐、
 * 主题切换后的图层保持、侧边栏折叠与搜索框。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'verify', 'round2');
mkdirSync(OUT, { recursive: true });
const URL_ = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8000/';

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
// MapLibre 已本地托管在 web/vendor/maplibre/，等地图控制器就绪再测
await page.waitForFunction(() => !!window.__afterglow?.mapCtrl, { timeout: 45000 });
await page.waitForTimeout(4500);

// ============ A2 球面投影与初始图层 ============
const z0 = await page.evaluate(() => {
  const m = window.__afterglow.mapCtrl;
  return {
    zoom: m.zoom(),
    hasMapLibre: !!m.maplibregl,
    proj: m.map.getProjection ? (() => {
      try { return JSON.stringify(m.map.getProjection()); } catch { return 'n/a'; }
    })() : 'no-api',
    layers: m.map.getStyle().layers.map((l) => l.id),
  };
});
notes.push(`A2 初始: zoom=${z0.zoom.toFixed(2)} MapLibre=${z0.hasMapLibre} 投影=${z0.proj}`);
notes.push(`   图层: ${z0.layers.join(', ')}`);
if (!z0.hasMapLibre) fails.push('A2 没用 MapLibre');
if (!/globe/i.test(z0.proj)) fails.push(`A2 投影不是 globe：${z0.proj}`);
for (const id of ['satellite-imagery', 'night-shading', 'site-pin', 'sun-ray']) {
  if (!z0.layers.includes(id)) fails.push(`A2 缺少当前图层 ${id}`);
}
await page.screenshot({ path: path.join(OUT, 'a2-globe-z2.png') });

// ============ A5 昼夜明暗层（1024×512 连续夜半球 CanvasSource） ============
const term = await page.evaluate(() => {
  const m = window.__afterglow.mapCtrl.map;
  const layer = m.getLayer('night-shading');
  const src = m.getStyle().sources['night-shading'];
  const obsolete = ['night-fill', 'terminator-line', 'sun-subpoint', 'night-src', 'subpoint-src',
    'esri-light-base', 'esri-dark-base'].filter((id) => m.getLayer(id) || m.getSource(id));
  return {
    hasLayer: !!layer,
    layerType: layer?.type || '',
    srcType: src?.type || '',
    coordinates: src?.coordinates?.length || 0,
    hasTiles: Array.isArray(src?.tiles) && src.tiles.length > 0,
    obsolete,
  };
});
notes.push(`A5 昼夜明暗: layer=${term.hasLayer} type=${term.layerType} src=${term.srcType} `
  + `coords=${term.coordinates} tiles=${term.hasTiles}`);
if (!term.hasLayer) fails.push('A5 缺少 night-shading 图层');
if (term.layerType !== 'raster') fails.push(`A5 night-shading 图层类型应为 raster，实得 ${term.layerType}`);
if (term.srcType !== 'canvas') fails.push(`A5 夜半球源类型应为 canvas，实得 ${term.srcType}`);
if (term.coordinates !== 4) fails.push(`A5 夜半球全球经纬度角点应为 4 个，实得 ${term.coordinates}`);
if (term.hasTiles) fails.push('A5 不应再使用旧夜半球瓦片协议');
if (term.obsolete.length) fails.push(`A5 仍残留废弃图层/数据源：${term.obsolete.join(', ')}`);

// 飞到广州塔 z=11 看 2D 平面
await page.evaluate(() => {
  window.__afterglow.mapCtrl.flyTo(23.1065, 113.3245, 11, 420);
});
await page.waitForTimeout(3200);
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

// 拉远回 3D，切深色确认星空出现（浅色主题隐藏星空是预期行为）
await page.click('#theme-seg .segmented-btn[data-mode="dark"]');
await page.waitForTimeout(700);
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
if (!z2.starCanvas || z2.starCanvas.w < 1 || z2.starCanvas.h < 1) fails.push('A7 星空画布尺寸异常');
await page.screenshot({ path: path.join(OUT, 'a7-starfield.png') });

// ============ A3 零闪屏切主题：覆盖物与底图状态保持 ============
const snapshotMap = () => page.evaluate(() => {
  const m = window.__afterglow.mapCtrl.map;
  const has = (id) => !!m.getLayer(id);
  const count = (id) => {
    const src = m.getSource(id);
    const d = src?.serialize?.().data;
    return Array.isArray(d?.features) ? d.features.length : -1;
  };
  const nightSrc = m.getStyle().sources['night-shading'];
  return {
    pinLayer: has('site-pin'),
    rayLayer: has('sun-ray'),
    nightLayer: has('night-shading'),
    pinFeatures: count('pin-src'),
    rayFeatures: count('ray-src'),
    nightSourceType: nightSrc?.type || '',
    baseStyle: window.__afterglow.mapCtrl.getBaseStyle(),
    layerCount: m.getStyle().layers.length,
  };
});
const before = await snapshotMap();
for (let i = 0; i < 3; i++) {
  await page.click('#theme-seg .segmented-btn[data-mode="dark"]');
  await page.waitForTimeout(400);
  await page.click('#theme-seg .segmented-btn[data-mode="light"]');
  await page.waitForTimeout(400);
}
const after = await snapshotMap();
notes.push(`A3 切主题 3 次: 标点图层=${before.pinLayer}→${after.pinLayer} `
  + `射线图层=${before.rayLayer}→${after.rayLayer} 昼夜图层=${before.nightLayer}→${after.nightLayer}`);
notes.push(`   要素数 pin=${before.pinFeatures}→${after.pinFeatures} ray=${before.rayFeatures}→${after.rayFeatures} `
  + `底图风格=${before.baseStyle}→${after.baseStyle} 图层数=${before.layerCount}→${after.layerCount}`);
if (!after.pinLayer || !after.rayLayer || !after.nightLayer) fails.push('A3 切主题后覆盖物图层丢失');
if (after.nightSourceType !== 'canvas') fails.push(`A3 切主题后昼夜明暗源丢失：${after.nightSourceType || '无'}`);
if (after.pinFeatures !== before.pinFeatures || after.rayFeatures !== before.rayFeatures) {
  fails.push('A3 切主题后覆盖物要素数量变化');
}
if (after.baseStyle !== before.baseStyle) fails.push('A3 切主题不应改变底图风格');
if (after.layerCount !== before.layerCount) fails.push('A3 切主题后样式图层数量变化');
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
const post = await page.evaluate(() => {
  const panel = document.getElementById('panel');
  const cs = getComputedStyle(panel);
  const exp = document.getElementById('panel-expand');
  return {
    panelW: panel.offsetWidth,
    collapsed: panel.classList.contains('is-collapsed'),
    saved: localStorage.getItem('afterglow.panel-collapsed'),
    ariaExpanded: document.getElementById('btn-collapse').getAttribute('aria-expanded'),
    visibility: cs.visibility,
    opacity: cs.opacity,
    expandVisible: exp ? getComputedStyle(exp).visibility : 'missing',
  };
});
notes.push(`A9 折叠: 面板宽 ${pre.panelW}→${post.panelW} collapsed=${post.collapsed} `
  + `visibility=${post.visibility} opacity=${post.opacity} expand=${post.expandVisible} `
  + `localStorage=${post.saved} aria-expanded=${post.ariaExpanded}`);
// 新版折叠：面板保持原宽整块滑出（不再压成 52px 竖条），右上独立圆形展开钮接管展开
if (!post.collapsed) fails.push('A9 折叠状态 class 未加上');
if (post.visibility !== 'hidden') fails.push(`A9 折叠后面板应隐藏，实得 visibility=${post.visibility}`);
if (post.panelW !== pre.panelW) fails.push(`A9 折叠不应改变面板宽度 ${pre.panelW}→${post.panelW}`);
if (post.expandVisible !== 'visible') fails.push(`A9 折叠后展开按钮不可见：${post.expandVisible}`);
if (post.saved !== '1') fails.push('A9 折叠状态没存 localStorage');
await page.screenshot({ path: path.join(OUT, 'a9-collapsed.png') });
await page.click('#panel-expand');
await page.waitForTimeout(900);
const reopened = await page.evaluate(() => {
  const m = window.__afterglow.mapCtrl.map;
  const c = window.__afterglow.mapCtrl.centerPx();
  return {
    collapsed: document.getElementById('panel').classList.contains('is-collapsed'),
    padRight: m.getPadding().right,
    cx: c.x,
    vw: window.innerWidth,
  };
});
notes.push(`A9 展开恢复: collapsed=${reopened.collapsed} padRight=${reopened.padRight} 地球中心x=${Math.round(reopened.cx)}`);
if (reopened.collapsed) fails.push('A9 点展开钮后面板仍是折叠态');
if (reopened.padRight !== 420) fails.push(`A9 展开后右侧留白应回到 420，实得 ${reopened.padRight}`);
if (Math.abs(reopened.cx - (reopened.vw - reopened.padRight) / 2) > 4) {
  fails.push(`A9 展开后地球中心应在剩余区域中间，实得 x=${Math.round(reopened.cx)}`);
}

// ============ A10 左下角版权浮层零位移 ============
const attrBox = () => page.evaluate(() => {
  const b = document.getElementById('map-attrib-toggle').getBoundingClientRect();
  const p = document.getElementById('map-attrib-panel');
  return {
    x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height),
    open: document.getElementById('map-attrib').classList.contains('is-open'),
    panelOpacity: Number(getComputedStyle(p).opacity),
    oldCtrl: !!document.querySelector('.maplibregl-ctrl-attrib'),
  };
});
const a0 = await attrBox();
await page.click('#map-attrib-toggle');
await page.waitForTimeout(260);
const a1 = await attrBox();
await page.click('#map-attrib-toggle');
await page.waitForTimeout(260);
const a2 = await attrBox();
notes.push(`A10 版权浮层: 展开前后按钮 (${a0.x},${a0.y},${a0.w}×${a0.h})→(${a1.x},${a1.y})→(${a2.x},${a2.y}) open ${a0.open}→${a1.open}→${a2.open} opacity=${a1.panelOpacity}`);
if (a0.oldCtrl) fails.push('A10 旧的 MapLibre 版权控件仍在');
if (a0.x !== a1.x || a0.y !== a1.y || a0.w !== a1.w || a0.h !== a1.h) fails.push('A10 展开后版权按钮发生位移或尺寸变化');
if (a1.x !== a2.x || a1.y !== a2.y) fails.push('A10 折叠后版权按钮发生位移');
if (a0.open || !a1.open || a2.open) fails.push('A10 版权浮层开合状态异常');
if (!(a1.panelOpacity > 0.9)) fails.push(`A10 展开后版权面板未显示完全 opacity=${a1.panelOpacity}`);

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
console.log('地图验收（球面投影 / 昼夜明暗 / 星空 / 主题 / 面板）');
console.log('='.repeat(80));
console.log(notes.join('\n'));
console.log();
console.log(`未通过 ${fails.length} 项`);
for (const f of fails) console.log(`  FAIL ${f}`);
console.log(`截图: ${OUT}`);
console.log('='.repeat(80));
process.exit(fails.length || errs.length ? 1 : 0);
