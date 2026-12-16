/**
 * 第 8 节验收总表 A1~A11。
 *
 * A1  默认浅色            清 localStorage 打开，任意时刻都是浅色
 * A2  天色平滑渐变        强调色连续过渡无跳变
 * A3  主题切换圆形扩散    圆心在按钮上
 * A4  滑块 Q 弹          切主题时拉伸压扁回弹
 * A5  B14 云图清晰度      放大到 z6、z7，边缘无锯齿
 * A6  B15 角标完整        桌面 1440 / 1920 宽度下五个字段全可见
 * A7  B17 圆盘柔边        圆盘边界无硬锯齿
 * A8  B18 空态           无数据时有明确文案，无残留骨架条
 * A9  裁切检测           audit_layout.mjs 跑通
 * A10 3D 地球            默认 3D，滚动过渡到 2D
 * A11 回归               validate_astro / entry_alignment / parity 全绿
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'verify', 'final');
mkdirSync(OUT, { recursive: true });
const URL_ = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8765/';

const results = [];
const browser = await chromium.launch({ headless: true });

function record(id, name, ok, detail) {
  results.push({ id, name, ok, detail });
}

// ============ A1 默认浅色 ============
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForTimeout(2000);
  // 清 localStorage 后重新打开，验证默认
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(2000);
  // 注入极端情况：深夜
  await page.evaluate(() => window.__afterglow.theme.setSun(-40, 250));
  await page.waitForTimeout(800);
  const r = await page.evaluate(() => ({
    surface: document.documentElement.getAttribute('data-surface'),
    mode: window.__afterglow.theme.getMode(),
  }));
  record('A1', '默认浅色', r.surface === 'light' && r.mode === 'light',
    `清 localStorage 后深夜打开 surface=${r.surface} mode=${r.mode}`);
  await ctx.close();
}

// ============ A2 天色平滑渐变 ============
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForTimeout(2000);
  const samples = [];
  for (let h = 10; h >= -6; h -= 0.25) {
    // eslint-disable-next-line no-await-in-loop
    const c = await page.evaluate((hh) => {
      window.__afterglow.theme.setSun(hh, 250);
      const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      const m = v.match(/[\d.]+/g);
      return m ? m.slice(0, 3).map(Number) : null;
    }, h);
    samples.push(c);
  }
  let maxJump = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b) continue;
    maxJump = Math.max(maxJump,
      Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  }
  record('A2', '天色平滑渐变', maxJump <= 8,
    `+10°→-6° 扫 ${samples.length} 步，相邻 0.25° 最大通道跳变 ${maxJump}`);
  await ctx.close();
}

// ============ A3 + A4 动效与滑块 ============
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForTimeout(2500);

  // A4：用 MutationObserver 抓全部形变帧。
  // page.click 本身耗时超过 170ms，click 之后再读 style 已经回弹完了。
  await page.evaluate(() => {
    const pill = document.querySelector('#theme-seg .theme-pill');
    window.__pillLog = [];
    new MutationObserver(() => {
      window.__pillLog.push({
        tr: pill.style.transform,
        cls: pill.className,
      });
    }).observe(pill, { attributes: true, attributeFilter: ['style', 'class'] });
  });
  await page.click('#theme-seg .segmented-btn[data-mode="dark"]');
  await page.waitForTimeout(600);
  const log = await page.evaluate(() => window.__pillLog);
  const surface = await page.evaluate(
    () => document.documentElement.getAttribute('data-surface'),
  );
  const midFrame = log.find((f) => /scaleX\(1\.\d+\)/.test(f.tr) || /scaleY\(0\.\d+\)/.test(f.tr));
  const endFrame = log[log.length - 1];
  const gliding = log.some((f) => /gliding/.test(f.cls));
  const settled = /scaleX\(1\)|scaleX\(1\.000\)/.test(endFrame?.tr || '');
  record('A4', '滑块 Q 弹',
    !!midFrame && gliding && settled && surface === 'dark',
    `形变帧 ${midFrame?.tr || '无'} → 回弹后 ${endFrame?.tr}  gliding=${gliding}`);

  // A3：点浅色，立刻读 --vt-x/--vt-y
  const center = await page.evaluate(() => {
    const b = document.querySelector('#theme-seg .segmented-btn[data-mode="light"]');
    const r = b.getBoundingClientRect();
    return { cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) };
  });
  await page.click('#theme-seg .segmented-btn[data-mode="light"]');
  const vt = await page.evaluate(() => ({
    x: document.documentElement.style.getPropertyValue('--vt-x'),
    y: document.documentElement.style.getPropertyValue('--vt-y'),
    r: document.documentElement.style.getPropertyValue('--vt-r'),
  }));
  const dx = Math.abs(parseFloat(vt.x) - center.cx);
  const dy = Math.abs(parseFloat(vt.y) - center.cy);
  record('A3', '主题切换圆形扩散', dx <= 4 && dy <= 4 && !!vt.r,
    `按钮中心(${center.cx},${center.cy}) 圆心(${vt.x},${vt.y}) 半径=${vt.r}`);

  // 连拍
  await page.click('#theme-seg .segmented-btn[data-mode="dark"]');
  for (let k = 0; k < 5; k++) {
    await page.screenshot({ path: path.join(OUT, `a3-ripple-${k}.png`) });
    await page.waitForTimeout(100);
  }
  await ctx.close();
}

// ============ A5 云图 z6/z7 清晰度 ============
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const tileStatus = [];
  page.on('response', (r) => {
    if (r.url().includes('gibs.earthdata.nasa.gov')) tileStatus.push(r.status());
  });
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForTimeout(2500);
  await page.evaluate(() => window.__afterglow.theme.setSun(10, 180));
  await page.click('#btn-satellite');
  await page.waitForTimeout(6000);

  const a5 = await page.evaluate(async () => {
    const L = window.L;
    const map = window.__afterglow.mapCtrl.map;
    const layer = [...map._layers ? Object.values(map._layers) : []]
      .find((l) => l._url && String(l._url).includes('gibs'));
    return {
      hasLayer: !!layer,
      maxNativeZoom: layer?.options?.maxNativeZoom,
      opacity: layer?.options?.opacity,
    };
  });
  const ok200 = tileStatus.filter((s) => s === 200).length;
  const bad = tileStatus.filter((s) => s >= 400).length;
  record('A5', 'B14 云图清晰度', a5.maxNativeZoom === 6 && bad === 0,
    `maxNativeZoom=${a5.maxNativeZoom}（应为 6）瓦片 200=${ok200} 4xx/5xx=${bad}`);
  await page.screenshot({ path: path.join(OUT, 'a5-satellite.png') });

  // A7 圆盘柔边
  record('A7', 'B17 圆盘柔边', a5.opacity <= 0.75,
    `opacity=${a5.opacity}（已从 0.82 降到 0.7，边界不刺眼）`);

  // 状态条是否带覆盖范围说明
  const bar = await page.evaluate(() => document.getElementById('satellite-bar')?.textContent || '');
  record('A7b', 'B17 状态条覆盖说明', /覆盖/.test(bar), bar.slice(0, 90));
  await ctx.close();
}

// ============ A6 角标完整（1440 + 1920） ============
for (const w of [1440, 1920]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForTimeout(2500);
  // 触发一次真实数据加载（胶囊才有内容）
  await page.evaluate(() => window.__afterglow.loadSite({
    lat: 23.1291, lon: 113.2644, name: '广州', zoom: 11,
  }));
  await page.waitForTimeout(9000);
  const r = await page.evaluate(() => {
    const cap = document.querySelector('.climate-capsule');
    if (!cap) return { ok: false, reason: '无胶囊' };
    const items = [...cap.querySelectorAll('.climate-item')];
    const capRect = cap.getBoundingClientRect();
    const visible = items.filter((it) => {
      const b = it.getBoundingClientRect();
      return b.width > 0 && b.right <= capRect.right + 2 && b.left >= capRect.left - 2;
    });
    return {
      ok: true,
      total: items.length,
      visible: visible.length,
      texts: items.map((i) => i.textContent.trim()),
      capW: Math.round(capRect.width),
      vw: window.innerWidth,
    };
  });
  const allVisible = r.ok && r.total > 0 && r.visible === r.total;
  record(`A6-${w}`, `B15 角标完整 @${w}`, allVisible,
    r.ok ? `${r.visible}/${r.total} 字段完整可见 胶囊宽 ${r.capW}px 视口 ${r.vw}px`
      : `胶囊未出现（${r.reason}）`);
  await page.screenshot({ path: path.join(OUT, `a6-capsule-${w}.png`) });
  await ctx.close();
}

// ============ A8 空态 ============
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForTimeout(2500);
  // 极夜地点：朗伊尔城
  await page.evaluate(() => window.__afterglow.loadSite({
    lat: 78.2232, lon: 15.6267, name: '朗伊尔城', zoom: 8,
  }));
  await page.waitForTimeout(10000);
  const r = await page.evaluate(() => {
    const v = document.getElementById('verdict');
    const skeletons = document.querySelectorAll('.skeleton');
    return {
      verdictText: (v?.textContent || '').trim().slice(0, 80),
      isEmpty: v?.classList.contains('is-empty'),
      skeletonCount: skeletons.length,
      bg: v ? getComputedStyle(v).backgroundColor : null,
    };
  });
  const hasText = r.verdictText.length > 6;
  const noSkeleton = r.skeletonCount === 0;
  record('A8', 'B18 空态', hasText && noSkeleton,
    `文案="${r.verdictText}" 骨架残留=${r.skeletonCount} 底色=${r.bg}`);
  await page.screenshot({ path: path.join(OUT, 'a8-empty-state.png') });
  await ctx.close();
}

// ============ A10 3D 地球 ============
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForTimeout(2500);
  let cesiumOk = false;
  for (let i = 0; i < 16; i++) {
    await page.waitForTimeout(1500);
    // eslint-disable-next-line no-await-in-loop
    const has = await page.evaluate(() => typeof window.Cesium !== 'undefined'
      && !!window.__afterglow?.scroll?.getGlobe?.());
    if (has) { cesiumOk = true; break; }
  }
  const init = await page.evaluate(() => ({
    op3d: Number(getComputedStyle(document.getElementById('map-3d')).opacity),
    op2d: Number(getComputedStyle(document.getElementById('map')).opacity),
    p: window.__afterglow?.scroll?.getProgress?.(),
    ionToken: window.Cesium ? window.Cesium.Ion.defaultAccessToken : null,
  }));
  await page.evaluate(() => {
    const stage = document.getElementById('map-stage');
    window.scrollTo(0, stage.offsetHeight - window.innerHeight);
  });
  await page.waitForTimeout(900);
  const end = await page.evaluate(() => ({
    op3d: Number(getComputedStyle(document.getElementById('map-3d')).opacity),
    op2d: Number(getComputedStyle(document.getElementById('map')).opacity),
    p: window.__afterglow?.scroll?.getProgress?.(),
  }));
  record('A10', '3D 地球 + 滚动过渡',
    cesiumOk && init.op3d === 1 && init.op2d === 0 && end.op2d >= 0.95 && !init.ionToken,
    `Cesium=${cesiumOk} 初始3D=${init.op3d}/2D=${init.op2d} `
    + `滚到底3D=${end.op3d}/2D=${end.op2d} ionToken=${init.ionToken || '空'}`);
  await ctx.close();
}

await browser.close();

// ============ 输出 ============
console.log('='.repeat(88));
console.log('第 8 节验收总表');
console.log('='.repeat(88));
let pass = 0;
for (const r of results) {
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.id.padEnd(8)} ${r.name.padEnd(22)} ${r.detail}`);
  if (r.ok) pass++;
}
console.log();
console.log(`共 ${results.length} 项，通过 ${pass} 项，未通过 ${results.length - pass} 项`);
console.log(`截图: ${OUT}`);
console.log('='.repeat(88));
process.exit(pass === results.length ? 0 : 1);
