/**
 * 深空 / 天色 / 品牌图标验收脚本（Playwright）。
 *
 * 1) WebGL 天球点云：投影主点与 MapLibre 相机中心一致；拖动期间逐帧更新，
 *    松手后零重建、像素稳定；星点在四角可见（无黑圈）；单帧 JS 绘制 < 8ms。
 * 2) 连续天色：7 个太阳高度角色彩连续；--accent 与 --tint-accent 同步补间，
 *    切时段 100ms 时处于中间值（非 0ms 硬跳）。
 * 3) 新品牌图标：favicon / apple-touch-icon / manifest / 空态 Logo 均为弧线+太阳标。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'smoke', 'deep');
mkdirSync(OUT, { recursive: true });
const URL_ = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8765/';

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};

await page.goto(URL_, { waitUntil: 'load' });
await page.waitForFunction(() => !!window.__afterglow?.mapCtrl, null, { timeout: 60000, polling: 200 });
await page.waitForTimeout(2500);

// 3D 地球：带上右侧面板占位，验证像素主点跟随相机中心
await page.evaluate(() => {
  const a = window.__afterglow;
  a.theme.setMode('dark');
  a.mapCtrl.flyTo(20, 110, 1.6, a.mapCtrl.panelInset(), { duration: 0 });
});
await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(OUT, 'globe-initial.png') });

const api = await page.evaluate(() => {
  const a = window.__afterglow;
  return {
    dbg: a.starfield.getDebugInfo(),
    mc: a.mapCtrl.centerPx(),
    canvasVisible: document.getElementById('starfield')?.classList.contains('is-visible'),
    canvasW: document.getElementById('starfield')?.width || 0,
    canvasH: document.getElementById('starfield')?.height || 0,
  };
});
check('3D 模式 WebGL 星空显示', api.canvasVisible && api.dbg.webgl && api.canvasW > 0, JSON.stringify(api));
check('投影主点跟随 MapLibre 相机中心',
  Math.abs(api.dbg.projCx - api.mc.x) < 0.8 && Math.abs(api.dbg.projCy - api.mc.y) < 0.8,
  `proj=(${api.dbg.projCx},${api.dbg.projCy}) map=(${api.mc.x.toFixed(1)},${api.mc.y.toFixed(1)})`);

// 四角 WebGL 像素读取：确认有星点、背景非死黑
const cornerStats = await page.evaluate(() => {
  const c = document.getElementById('starfield');
  const gl = c.getContext('webgl2') || c.getContext('webgl');
  if (!gl) return { error: 'no-webgl' };
  const w = c.width, h = c.height;
  const read = (x, y, rw, rh) => {
    const buf = new Uint8Array(rw * rh * 4);
    gl.readPixels(x, y, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let bright = 0, sum = 0;
    for (let i = 0; i < buf.length; i += 4) {
      const l = (buf[i] + buf[i + 1] + buf[i + 2]) / 3;
      sum += l;
      if (l > 34) bright += 1;
    }
    return { bright, mean: +(sum / (buf.length / 4)).toFixed(1) };
  };
  return {
    tl: read(20, h - 180, 180, 160),
    tr: read(w - 200, h - 180, 180, 160),
    bl: read(20, 20, 180, 160),
    br: read(w - 200, 20, 180, 160),
  };
});
const starsVisible = !cornerStats.error && [cornerStats.tl, cornerStats.tr, cornerStats.bl, cornerStats.br]
  .filter((p) => p.bright > 0).length >= 3;
check('四角星点存在（无黑洞遮蔽）', starsVisible, JSON.stringify(cornerStats));

// 连续逐帧跟随 + 松手无跳变（像素级 + 帧计数）
const motion = await page.evaluate(async () => {
  const a = window.__afterglow;
  const c = document.getElementById('starfield');
  const gl = c.getContext('webgl2') || c.getContext('webgl');
  const snap = () => {
    const w = c.width, h = c.height;
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let h1 = 0, h2 = 0;
    for (let i = 0; i < buf.length; i += 37) {
      h1 = (h1 * 31 + buf[i]) >>> 0;
      h2 = (h2 * 33 + buf[i + 1]) >>> 0;
    }
    return { h1, h2 };
  };
  const before = snap();
  const f0 = a.starfield.getDebugInfo().frames;
  a.mapCtrl.map.easeTo({ center: [96, 24], zoom: 1.8, duration: 400, easing: (t) => t });
  await new Promise((r) => setTimeout(r, 180));
  const mid = snap();
  const fMid = a.starfield.getDebugInfo().frames;
  await new Promise((r) => setTimeout(r, 320));
  const release = snap();
  const fRel = a.starfield.getDebugInfo().frames;
  await new Promise((r) => setTimeout(r, 600));
  const after = snap();
  const fAfter = a.starfield.getDebugInfo().frames;
  const dbg = a.starfield.getDebugInfo();
  const mc = a.mapCtrl.centerPx();
  return {
    changed: before.h1 !== mid.h1 || before.h2 !== mid.h2,
    sameAtRelease: release.h1 === after.h1 && release.h2 === after.h2,
    frames: { f0, fMid, fRel, fAfter },
    projStillMatched: Math.abs(dbg.projCx - mc.x) < 0.8 && Math.abs(dbg.projCy - mc.y) < 0.8,
    lastDrawMs: dbg.lastDrawMs,
  };
});
check('拖动/飞行期间星空逐帧连续更新', motion.changed && motion.frames.fMid > motion.frames.f0, JSON.stringify(motion.frames));
check('松手后无重建跳变（像素稳定）', motion.sameAtRelease && motion.frames.fAfter === motion.frames.fRel, JSON.stringify(motion));
check('相机移动后投影主点仍对齐', motion.projStillMatched);
check('单帧星空 JS 绘制耗时 < 8ms', motion.lastDrawMs < 8, `${motion.lastDrawMs}ms`);

// ---- 连续天色：同一模式下注入多个高度角，看色值是否连续变化
const samples = [];
for (const h of [-18, -12, -6, -1, 4, 12, 30]) {
  const got = await page.evaluate((h) => {
    const th = window.__afterglow.theme;
    th.setMode('light');
    th.setSun(h, 250, true);
    const root = document.documentElement;
    return {
      h,
      accent: root.style.getPropertyValue('--tint-accent'),
      bgStart: root.style.getPropertyValue('--tint-bg-start'),
      bgEnd: root.style.getPropertyValue('--tint-bg-end'),
      glow: root.style.getPropertyValue('--tint-glow'),
    };
  }, h);
  samples.push(got);
}
const uniq = new Set(samples.map((s) => s.accent));
check('天色令牌随高度角连续变化', uniq.size >= 5, samples.map((s) => `${s.h}:${s.accent}`).join(' | '));
const mid = await page.evaluate(() => {
  const root = document.documentElement;
  const th = window.__afterglow.theme;
  th.setSun(-3, 250, true);
  const a1 = root.style.getPropertyValue('--tint-accent');
  th.setSun(-2.5, 250, true);
  const a2 = root.style.getPropertyValue('--tint-accent');
  return { a1, a2 };
});
check('相邻 0.5° 内仍平滑微调（非档位硬跳）', mid.a1 !== mid.a2, JSON.stringify(mid));

// 别名 --accent 与注册变量同步补间，不能在 0ms 直接跳到终值
const tween = await page.evaluate(async () => {
  const th = window.__afterglow.theme;
  const root = document.documentElement;
  const cs = () => getComputedStyle(root);
  th.setMode('light');
  th.setSun(20, 180, true);
  await new Promise((r) => setTimeout(r, 60));
  const base = cs().getPropertyValue('--tint-accent').trim();
  th.endScrub();
  th.setSun(-10, 180);
  await new Promise((r) => setTimeout(r, 140));
  const early = {
    accent: cs().getPropertyValue('--accent').trim(),
    tint: cs().getPropertyValue('--tint-accent').trim(),
  };
  await new Promise((r) => setTimeout(r, 500));
  const late = {
    accent: cs().getPropertyValue('--accent').trim(),
    tint: cs().getPropertyValue('--tint-accent').trim(),
  };
  return { base, early, late };
});
check('--accent 与 --tint-accent 同步平滑补间',
  tween.early.accent !== tween.base && tween.early.accent === tween.early.tint
  && tween.late.accent === tween.late.tint && tween.late.accent !== tween.early.accent,
  JSON.stringify(tween));

// ---- 品牌图标
const brand = await page.evaluate(async () => {
  const links = [...document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')].map((l) => ({
    rel: l.rel, href: l.href, sizes: l.sizes?.value || '',
  }));
  const manifestHref = document.querySelector('link[rel="manifest"]')?.href;
  let manifest = null;
  try { manifest = await (await fetch(manifestHref)).json(); } catch { /* ignore */ }
  const icon = document.querySelector('.empty-state-icon svg');
  const logoText = await (await fetch('assets/logo.svg')).text();
  const dims = {};
  for (const s of [180, 192, 512]) {
    const img = new Image();
    img.src = `assets/icon-${s}.png?t=${Date.now()}`;
    await img.decode().catch(() => {});
    dims[s] = { w: img.naturalWidth, h: img.naturalHeight };
  }
  return {
    links,
    manifestIcons: manifest?.icons || [],
    emptyHasCircle: !!icon?.querySelector('circle'),
    emptyArcCount: icon?.querySelectorAll('path').length || 0,
    emptyHasLine: !!icon?.querySelector('line'),
    logoText,
    dims,
  };
});
check('favicon 与 apple-touch-icon 指向新资源',
  brand.links.some((l) => l.rel.includes('icon') && /logo\.svg|icon-\d+\.png/.test(l.href))
  && brand.links.some((l) => l.rel === 'apple-touch-icon' && /icon-180\.png/.test(l.href)),
  JSON.stringify(brand.links.map((l) => l.href.split('/').pop())));
check('manifest 图标已换新', brand.manifestIcons.length >= 2 && brand.manifestIcons.some((i) => /icon-512\.png/.test(i.src)), JSON.stringify(brand.manifestIcons.map((i) => i.src)));
check('新 Logo 为弧线+太阳标（无横线）',
  brand.emptyHasCircle && brand.emptyArcCount >= 2 && !brand.emptyHasLine
  && brand.logoText.includes('<circle') && brand.logoText.includes('A176 176') && !brand.logoText.includes('<line'),
  `arcPaths=${brand.emptyArcCount}`);
check('PNG 图标尺寸正确', [180, 192, 512].every((s) => brand.dims[s].w === s && brand.dims[s].h === s), JSON.stringify(brand.dims));
for (const p of ['assets/logo.svg', 'assets/icon-180.png', 'assets/icon-192.png', 'assets/icon-512.png']) {
  const code = await page.evaluate(async (p) => (await fetch(p)).status, p);
  check(`资源可访问 ${p}`, code === 200, String(code));
}

// 移动端：面板变底部抽屉，地球中心与星空主点仍一致
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(900);
await page.evaluate(() => window.__afterglow.mapCtrl.flyTo(20, 110, 1.6, 0, { duration: 0 }));
await page.waitForTimeout(1000);
const mobile = await page.evaluate(() => {
  const a = window.__afterglow;
  return { mc: a.mapCtrl.centerPx(), dbg: a.starfield.getDebugInfo() };
});
check('移动端投影主点对齐', Math.abs(mobile.dbg.projCx - mobile.mc.x) < 0.8 && Math.abs(mobile.dbg.projCy - mobile.mc.y) < 0.8, JSON.stringify(mobile));
await page.screenshot({ path: path.join(OUT, 'mobile-globe.png') });

check('无控制台错误', errors.length === 0, errors.slice(0, 5).join(' | '));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
await browser.close();
process.exit(results.every((r) => r.ok) ? 0 : 1);