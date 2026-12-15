/**
 * 第 7 节验收：3D 地球 + 滚动过渡。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'verify', 'globe');
mkdirSync(OUT, { recursive: true });
const URL_ = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8765/';

const fails = [];
const notes = [];
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push(String(e)));

await page.goto(URL_, { waitUntil: 'load' });
await page.waitForTimeout(2500);

// ---- 初始：3D 可见，2D 隐藏
const init = await page.evaluate(() => {
  const m3 = document.getElementById('map-3d');
  const m2 = document.getElementById('map');
  return {
    stage: !!document.getElementById('map-stage'),
    stageH: document.getElementById('map-stage')?.offsetHeight,
    vh: window.innerHeight,
    op3d: m3 ? getComputedStyle(m3).opacity : null,
    op2d: m2 ? getComputedStyle(m2).opacity : null,
    vis2d: m2 ? getComputedStyle(m2).visibility : null,
    scrollY: window.scrollY,
    progress: window.__afterglow?.scroll?.getProgress?.(),
  };
});
notes.push(`初始: stage高=${init.stageH} (视口${init.vh}) 3D不透明度=${init.op3d} `
  + `2D不透明度=${init.op2d}/${init.vis2d} 进度=${init.progress}`);
if (init.op3d !== '1') fails.push(`初始 3D 不透明度 ${init.op3d}，应为 1`);
if (init.op2d !== '0') fails.push(`初始 2D 不透明度 ${init.op2d}，应为 0`);
await page.screenshot({ path: path.join(OUT, '01-initial-3d.png') });

// ---- 等 Cesium 加载完（空闲预加载）
let cesiumOk = false;
for (let i = 0; i < 20; i++) {
  await page.waitForTimeout(1500);
  const has = await page.evaluate(() => typeof window.Cesium !== 'undefined'
    && !!window.__afterglow?.scroll?.getGlobe?.());
  if (has) { cesiumOk = true; break; }
}
notes.push(`Cesium 加载: ${cesiumOk ? '成功' : '失败'}`);

if (cesiumOk) {
  const g = await page.evaluate(() => {
    const globe = window.__afterglow.scroll.getGlobe();
    if (!globe) return null;
    const v = globe.viewer;
    return {
      hasViewer: !!v,
      imageryCount: v.imageryLayers.length,
      ionToken: window.Cesium.Ion.defaultAccessToken,
      lighting: v.scene.globe.enableLighting,
      atmosphere: v.scene.globe.showGroundAtmosphere,
      entities: v.entities.values.length,
      cameraHeight: Math.round(globe.height()),
      canvas: (() => {
        const c = v.scene.canvas;
        return { w: c.width, h: c.height };
      })(),
    };
  });
  notes.push(`Globe: ${JSON.stringify(g)}`);
  if (!g || !g.hasViewer) fails.push('Cesium Viewer 未创建');
  if (g && g.imageryCount === 0) fails.push('没有底图图层');
  if (g && g.ionToken) fails.push('用了 ion token，违反约束');
  if (g && !g.lighting) fails.push('没开光照，晨昏线不成立');
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(OUT, '02-globe-loaded.png') });

  // ---- 3D 上画晨昏线 + 射线
  const drawn = await page.evaluate(() => {
    const globe = window.__afterglow.scroll.getGlobe();
    globe.setPoint(23.1291, 113.2644, 5);
    globe.setRay(23.1291, 113.2644, 245.2, 180);
    globe.setTerminator(new Date());
    return globe.viewer.entities.values.length;
  });
  notes.push(`3D 画标记+射线+晨昏线后实体数: ${drawn}`);
  if (drawn < 4) fails.push(`3D 实体数 ${drawn} < 4（标点/射线/标签/晨昏线）`);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(OUT, '03-globe-with-ray.png') });
} else {
  fails.push('Cesium 未能加载，无法验证 3D');
}

// ---- 滚动过渡：逐步滚动采样
const samples = [];
for (const frac of [0, 0.25, 0.5, 0.75, 1.0]) {
  await page.evaluate((f) => {
    const stage = document.getElementById('map-stage');
    const total = stage.offsetHeight - window.innerHeight;
    window.scrollTo(0, Math.round(total * f));
  }, frac);
  await page.waitForTimeout(700);
  const s = await page.evaluate(() => {
    const m3 = document.getElementById('map-3d');
    const m2 = document.getElementById('map');
    return {
      p: window.__afterglow?.scroll?.getProgress?.(),
      op3d: Number(getComputedStyle(m3).opacity),
      op2d: Number(getComputedStyle(m2).opacity),
      is3D: window.__afterglow?.scroll?.is3D?.(),
    };
  });
  samples.push({ frac, ...s });
  await page.screenshot({ path: path.join(OUT, `04-scroll-${Math.round(frac * 100)}.png`) });
}
notes.push('滚动过渡采样:');
for (const s of samples) {
  notes.push(`  滚动 ${Math.round(s.frac * 100)}%  进度=${s.p?.toFixed(2)}  `
    + `3D=${s.op3d.toFixed(2)}  2D=${s.op2d.toFixed(2)}  is3D=${s.is3D}`);
}
// 进度单调、3D 递减、2D 递增
for (let i = 1; i < samples.length; i++) {
  if (samples[i].op3d > samples[i - 1].op3d + 0.01) {
    fails.push(`滚动 ${samples[i].frac} 时 3D 不透明度反增`);
  }
  if (samples[i].op2d < samples[i - 1].op2d - 0.01) {
    fails.push(`滚动 ${samples[i].frac} 时 2D 不透明度反降`);
  }
}
const last = samples[samples.length - 1];
if (last.op2d < 0.95) fails.push(`滚到底 2D 不透明度 ${last.op2d} < 0.95`);

// ---- 移动端：先关掉桌面 context 释放 Cesium 资源
await ctx.close();
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const mpage = await mctx.newPage();
await mpage.goto(URL_, { waitUntil: 'domcontentloaded' });
await mpage.waitForTimeout(3000);
const mob = await mpage.evaluate(() => {
  const m3 = document.getElementById('map-3d');
  const m2 = document.getElementById('map');
  return {
    op3d: getComputedStyle(m3).opacity,
    op2d: getComputedStyle(m2).opacity,
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
  };
});
notes.push(`移动端: 3D=${mob.op3d} 2D=${mob.op2d} 横向 ${mob.scrollW}/${mob.clientW}`);
if (mob.scrollW > mob.clientW + 1) fails.push('移动端有横向滚动条');
// headless 下 WebGL 截图不稳，移动端只做数值断言

if (errs.length) fails.push(`console.error: ${errs.slice(0, 2).join(' | ')}`);
notes.push(`console.error = ${errs.length}`);

await browser.close();
console.log('='.repeat(72));
console.log('第 7 节：3D 地球 + 滚动过渡');
console.log('='.repeat(72));
console.log(notes.join('\n'));
console.log();
console.log(`未通过 ${fails.length} 项`);
for (const f of fails) console.log(`  FAIL ${f}`);
console.log(`截图: ${OUT}`);
console.log('='.repeat(72));
process.exit(fails.length ? 1 : 0);
