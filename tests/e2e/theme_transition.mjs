/**
 * 主题切换验收。
 *
 * 当前实现不使用 document.startViewTransition（整页截屏会把 WebGL 地球
 * 冻成静态图播完 0.46s，还触发 GPU ReadPixels 卡顿），改为
 * "地图底图同帧切换 + 玻璃层交叉淡化"。本脚本断言：
 * - 切换全程不调用 document.startViewTransition
 * - 点击后 100ms 内 data-surface、MapLibre 底图图层显隐、天空光晕配置同步落地
 * - 连续切 5 次，每次图层状态与 aria-pressed 一致
 *   （旧 bug：第二次点 light 时 darkBase 仍是 visible）
 * - 切换后地球球心像素真实变色（截图采样，不是静止旧图）
 * - 切换后文字颜色与表面同步，theme-switching 类名不残留
 * - prefers-reduced-motion：功能正常、无动效
 * - 截图序列：切换前 / 切换后 0ms / 120ms / 400ms
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'verify', 'theme-transition');
mkdirSync(OUT, { recursive: true });
const URL_ = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8765/';

const fails = [];
const notes = [];

function check(ok, label, detail = '') {
  notes.push(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`);
  if (!ok) fails.push(label);
}

const browser = await chromium.launch({ headless: true });

/** 等地图空闲且另一套底图预取完成。 */
async function ready(page) {
  await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map, null, { timeout: 30000 });
  await page.waitForFunction(() => window.__afterglow.mapCtrl.map.loaded(), null, { timeout: 60000 });
  await page.waitForFunction(() => {
    const w = window.__afterglow.mapCtrl.warmState();
    return w.httpStarted > 0 && w.httpDone + w.httpFailed === w.httpStarted;
  }, null, { timeout: 60000 });
  await page.waitForFunction(() => window.__afterglow.mapCtrl.map.loaded(), null, { timeout: 60000 });
}

/** 在页面里解码截图并采样若干点（CSS 像素坐标）。 */
async function sample(page, buf, pts) {
  const b64 = buf.toString('base64');
  return page.evaluate(async ({ b64, pts }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const dpr = img.width / window.innerWidth;
    return pts.map(([x, y]) => Array.from(g.getImageData(Math.round(x * dpr), Math.round(y * dpr), 1, 1).data).slice(0, 3));
  }, { b64, pts });
}

/** 球面上的 5 个采样点：地图中心 + 四个方向偏 80px。 */
function globePoints(page) {
  return page.evaluate(() => {
    const m = window.__afterglow.mapCtrl.map;
    const p = m.project(m.getCenter());
    return [[p.x, p.y], [p.x - 80, p.y], [p.x + 80, p.y], [p.x, p.y - 80], [p.x, p.y + 80]];
  });
}

function meanDiff(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    for (let k = 0; k < 3; k++) s += Math.abs(a[i][k] - b[i][k]);
  }
  return s / (a.length * 3);
}

/** 真实点击分段按钮，并在页面内同步记录各阶段落地时刻。
 *  surface 用 MutationObserver（属性改动的微任务里取时间）；
 *  图层显隐用包一层的 map.setLayoutProperty 记录目标图层被设为 visible 的时刻。
 *  两者都在点击事件的同一个任务里完成，不受后续渲染帧（headless 软件渲染很慢）影响。 */
async function switchTo(page, mode) {
  const sel = `#theme-seg .segmented-btn[data-mode="${mode}"]`;
  await page.evaluate(({ s, m }) => {
    const btn = document.querySelector(s);
    const map = window.__afterglow.mapCtrl.map;
    const target = m === 'dark' ? 'esri-dark-base' : 'esri-light-base';
    window.__sw = { click: 0, surface: 0, layers: 0 };
    btn.addEventListener('click', () => { window.__sw.click = performance.now(); }, { capture: true, once: true });
    const mo = new MutationObserver(() => {
      if (window.__sw.click && !window.__sw.surface && document.documentElement.getAttribute('data-surface') === m) {
        window.__sw.surface = performance.now();
      }
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-surface'] });
    const orig = map.setLayoutProperty.bind(map);
    map.setLayoutProperty = (id, name, value) => {
      const r = orig(id, name, value);
      if (window.__sw.click && !window.__sw.layers && id === target && name === 'visibility' && value === 'visible') {
        window.__sw.layers = performance.now();
      }
      return r;
    };
    window.__swCleanup = () => { mo.disconnect(); map.setLayoutProperty = orig; };
  }, { s: sel, m: mode });
  await page.click(sel);
  await page.waitForTimeout(250);
  const t = await page.evaluate(() => { window.__swCleanup(); return { ...window.__sw }; });
  return { surfaceMs: t.surface ? Math.round(t.surface - t.click) : null, layersMs: t.layers ? Math.round(t.layers - t.click) : null };
}

// ============================================================ 1. 连续切 5 次 + 像素 + 文字
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(`[console.error] ${m.text()}`); });
  await page.goto(URL_, { waitUntil: 'load' });
  await ready(page);

  // 监视 startViewTransition：切换全程必须为 0 次
  await page.evaluate(() => {
    window.__vtCalls = 0;
    const orig = document.startViewTransition?.bind(document);
    if (orig) {
      document.startViewTransition = (...a) => { window.__vtCalls += 1; return orig(...a); };
    }
  });

  const pts = await globePoints(page);
  const lightPx = await sample(page, await page.screenshot({ path: path.join(OUT, '1-light-before.png') }), pts);

  const timings = [];
  for (let i = 0; i < 5; i++) {
    const mode = i % 2 === 0 ? 'dark' : 'light';
    const r = await switchTo(page, mode);
    timings.push(r);
    const shot0 = await page.screenshot({ path: path.join(OUT, `2-switch-${i + 1}-0ms.png`) });
    await page.waitForTimeout(120);
    await page.screenshot({ path: path.join(OUT, `3-switch-${i + 1}-120ms.png`) });
    await page.waitForTimeout(280);
    const shot400 = await page.screenshot({ path: path.join(OUT, `4-switch-${i + 1}-400ms.png`) });
    const px = await sample(page, shot400, pts);
    const px0 = await sample(page, shot0, pts);
    const state = await page.evaluate(() => {
      const m = window.__afterglow.mapCtrl.map;
      const title = document.querySelector('#empty-title');
      return {
        surface: document.documentElement.getAttribute('data-surface'),
        mode: window.__afterglow.theme.getMode(),
        pressed: document.querySelector('#theme-seg .segmented-btn[aria-pressed="true"]')?.dataset.mode,
        dark: m.getLayoutProperty('esri-dark-base', 'visibility'),
        light: m.getLayoutProperty('esri-light-base', 'visibility'),
        darkLabels: m.getLayoutProperty('esri-dark-labels', 'visibility'),
        sky: m.getSky()?.['horizon-color'],
        titleColor: title ? getComputedStyle(title).color : null,
        switching: document.documentElement.classList.contains('theme-switching'),
      };
    });
    check(state.surface === mode && state.mode === mode && state.pressed === mode,
      `第 ${i + 1} 次：surface/mode/aria-pressed 都是 ${mode}`, JSON.stringify(state));
    check((mode === 'dark' && state.dark === 'visible' && state.light === 'none' && state.darkLabels === 'visible')
      || (mode === 'light' && state.light === 'visible' && state.dark === 'none'),
      `第 ${i + 1} 次：MapLibre 底图图层显隐与 ${mode} 一致`);
    check(state.sky === (mode === 'dark' ? '#9C6242' : '#E8A07A'),
      `第 ${i + 1} 次：天空光晕配置已切到 ${mode}`, String(state.sky));
    check(state.titleColor === (mode === 'dark' ? 'rgb(244, 242, 236)' : 'rgb(29, 28, 26)'),
      `第 ${i + 1} 次：标题文字颜色与表面同步`, String(state.titleColor));
    check(!state.switching, `第 ${i + 1} 次：theme-switching 类名已移除`);
    check(r.surfaceMs !== null && r.surfaceMs < 100, `第 ${i + 1} 次：surface 100ms 内落地`, `${r.surfaceMs}ms`);
    check(r.layersMs !== null && r.layersMs < 100, `第 ${i + 1} 次：图层显隐 100ms 内落地`, `${r.layersMs}ms`);
    const d = meanDiff(px, lightPx);
    notes.push(`        球面采样 ${JSON.stringify(px)}  与初始浅色差 ${d.toFixed(1)}`);
    if (mode === 'dark') {
      check(d > 60, `第 ${i + 1} 次：切到深色后球面像素明显变化（Δ=${d.toFixed(1)}）`);
      check(meanDiff(px0, lightPx) > 60, `第 ${i + 1} 次：点击后第一张截图球面已是深色（Δ=${meanDiff(px0, lightPx).toFixed(1)}）`);
    } else {
      check(d < 40, `第 ${i + 1} 次：切回浅色后球面像素回到浅色（Δ=${d.toFixed(1)}）`);
    }
  }
  const vtCalls = await page.evaluate(() => window.__vtCalls);
  check(vtCalls === 0, '切换全程未调用 document.startViewTransition', `${vtCalls} 次`);
  check(errs.length === 0, '无 pageerror / console.error', errs.slice(0, 5).join(' | '));
  await ctx.close();
}

// ============================================================ 2. 减少动效
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map, null, { timeout: 30000 });
  await page.waitForFunction(() => window.__afterglow.mapCtrl.map.loaded(), null, { timeout: 60000 });
  const r = await switchTo(page, 'dark');
  await page.waitForTimeout(100);
  const state = await page.evaluate(() => ({
    surface: document.documentElement.getAttribute('data-surface'),
    dur: getComputedStyle(document.documentElement).getPropertyValue('--dur-switch').trim(),
    beforeDisplay: getComputedStyle(document.querySelector('#panel'), '::before').display,
    switching: document.documentElement.classList.contains('theme-switching'),
  }));
  check(state.surface === 'dark' && r.layersMs !== null, 'reduced-motion：切换功能正常', JSON.stringify(r));
  check(state.dur === '0.01s' && state.beforeDisplay === 'none', 'reduced-motion：交叉淡化关闭', JSON.stringify(state));
  check(!state.switching, 'reduced-motion：theme-switching 类名已移除');
  await page.screenshot({ path: path.join(OUT, '5-reduced-dark.png') });
  await ctx.close();
}

await browser.close();

console.log('='.repeat(72));
console.log('主题切换验收（同帧切换 + 交叉淡化）');
console.log('='.repeat(72));
console.log(notes.join('\n'));
console.log(`截图目录：${OUT}`);
console.log(`未通过 ${fails.length} 项`);
for (const f of fails) console.log(`  FAIL ${f}`);
console.log('='.repeat(72));
process.exit(fails.length ? 1 : 0);
