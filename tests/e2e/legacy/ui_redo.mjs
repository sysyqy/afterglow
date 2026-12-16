/**
 * 第 1~4 节验收：默认浅色 + 连续插值 + 扩散动效 + 玻璃滑块。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'verify', 'ui-redo');
mkdirSync(OUT, { recursive: true });
const URL_ = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8765/';

const fails = [];
const notes = [];
const browser = await chromium.launch({ headless: true });

// ================= A1 默认浅色 =================
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));

  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForTimeout(2500);

  // 模拟"傍晚打开"：注入很低的太阳高度角
  await page.evaluate(() => window.__afterglow.theme.setSun(-20, 250));
  await page.waitForTimeout(1500);
  const a1 = await page.evaluate(() => ({
    surface: document.documentElement.getAttribute('data-surface'),
    mode: window.__afterglow.theme.getMode(),
    segButtons: [...document.querySelectorAll('#theme-seg .segmented-btn')]
      .map((b) => b.dataset.mode),
    pill: !!document.querySelector('#theme-seg .theme-pill'),
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
  }));
  notes.push(`A1 傍晚(h=-20)打开: surface=${a1.surface} mode=${a1.mode} `
    + `档位=[${a1.segButtons.join(',')}] 滑块=${a1.pill} accent=${a1.accent}`);
  if (a1.surface !== 'light') fails.push(`A1 傍晚打开不是浅色（surface=${a1.surface}）`);
  if (a1.segButtons.includes('auto')) fails.push('A1 切换器仍含 auto 档');
  if (a1.segButtons.length !== 2) fails.push(`A1 切换器档位数 ${a1.segButtons.length}，应为 2`);
  if (!a1.pill) fails.push('A1 没有液态玻璃滑块');
  // 深夜紫 #8e7aa8 = rgb(142,122,168)
  if (!/142/.test(a1.accent)) fails.push(`A1 h=-20 时 accent 应为深夜紫，实得 ${a1.accent}`);
  await page.screenshot({ path: path.join(OUT, 'a1-default-light.png') });

  // ================= A2 连续插值 =================
  const samples = [];
  for (let h = 10; h >= -6; h -= 0.5) {
    // eslint-disable-next-line no-await-in-loop
    const c = await page.evaluate((hh) => {
      window.__afterglow.theme.setSun(hh, 250);
      const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      const m = v.match(/[\d.]+/g);
      return m ? m.slice(0, 3).map(Number) : null;
    }, h);
    samples.push({ h, c });
  }
  let maxJump = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1].c;
    const b = samples[i].c;
    if (!a || !b) continue;
    const d = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
    if (d > maxJump) maxJump = d;
  }
  notes.push(`A2 从 +10° 扫到 -6°（${samples.length} 步）: 相邻最大通道跳变 ${maxJump}`);
  if (maxJump > 14) fails.push(`A2 色调跳变 ${maxJump} > 14，不够平滑`);

  // ================= A4 滑块 Q 弹 =================
  await page.evaluate(() => window.__afterglow.theme.setSun(10, 180));
  await page.waitForTimeout(800);
  const before = await page.evaluate(() => {
    const p = document.querySelector('#theme-seg .theme-pill');
    return { ready: p?.classList.contains('ready'), w: p?.offsetWidth, x: p?.style.transform };
  });
  await page.click('#theme-seg .segmented-btn[data-mode="dark"]');
  await page.waitForTimeout(60);
  const mid = await page.evaluate(() => {
    const p = document.querySelector('#theme-seg .theme-pill');
    return {
      gliding: p?.classList.contains('gliding'),
      transform: p?.style.transform,
      hasScale: /scaleX/.test(p?.style.transform || ''),
    };
  });
  await page.waitForTimeout(400);
  const after = await page.evaluate(() => {
    const p = document.querySelector('#theme-seg .theme-pill');
    return {
      gliding: p?.classList.contains('gliding'),
      transform: p?.style.transform,
      surface: document.documentElement.getAttribute('data-surface'),
    };
  });
  notes.push(`A4 滑块: 就位=${before.ready} 点击后gliding=${mid.gliding} `
    + `拉伸=${mid.hasScale} 回弹后=${after.transform}`);
  if (!before.ready) fails.push('A4 滑块未就位（缺 ready 类）');
  if (!mid.hasScale) fails.push('A4 点击后滑块没有拉伸形变');
  if (/scaleX\(1\.000\)/.test(after.transform) === false
      && /scaleX\(1\)/.test(after.transform) === false) {
    fails.push(`A4 回弹后应回到 scaleX(1)，实得 ${after.transform}`);
  }
  if (after.surface !== 'dark') fails.push(`A4 点击深色后 surface=${after.surface}`);
  await page.screenshot({ path: path.join(OUT, 'a4-pill-dark.png') });

  // ================= A3 扩散圆心在按钮上 =================
  // 必须在点击**之后**读：--vt-x 记的是最近一次切换的圆心
  const btnCenter = await page.evaluate(() => {
    const btn = document.querySelector('#theme-seg .segmented-btn[data-mode="light"]');
    const r = btn.getBoundingClientRect();
    return { cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) };
  });
  await page.click('#theme-seg .segmented-btn[data-mode="light"]');
  const vt = await page.evaluate((bc) => ({
    cx: bc.cx,
    cy: bc.cy,
    vtX: document.documentElement.style.getPropertyValue('--vt-x'),
    vtY: document.documentElement.style.getPropertyValue('--vt-y'),
    vtR: document.documentElement.style.getPropertyValue('--vt-r'),
  }), btnCenter);
  notes.push(`A3 圆心: 按钮中心=(${vt.cx},${vt.cy}) --vt-x=${vt.vtX} --vt-y=${vt.vtY} --vt-r=${vt.vtR}`);
  if (!vt.vtX || !vt.vtY) fails.push('A3 没有写 --vt-x / --vt-y');
  const vx = parseFloat(vt.vtX);
  const vy = parseFloat(vt.vtY);
  if (Number.isFinite(vx) && Math.abs(vx - vt.cx) > 4) {
    fails.push(`A3 圆心 x=${vx} 不在按钮中心 ${vt.cx}`);
  }
  if (Number.isFinite(vy) && Math.abs(vy - vt.cy) > 4) {
    fails.push(`A3 圆心 y=${vy} 不在按钮中心 ${vt.cy}`);
  }
  if (vt.cx < window_innerWidth(page) * 0.5) {
    // 圆心应在右上角
    notes.push('  （提示：按钮不在右上角）');
  }

  // 连拍序列
  await page.click('#theme-seg .segmented-btn[data-mode="dark"]');
  for (let k = 0; k < 5; k++) {
    await page.screenshot({ path: path.join(OUT, `a3-ripple-${k}.png`) });
    await page.waitForTimeout(100);
  }

  if (errs.length) fails.push(`console.error: ${errs.slice(0, 2).join(' | ')}`);
  notes.push(`console.error = ${errs.length}`);
  await ctx.close();
}

function window_innerWidth() { return 1440; }

await browser.close();

console.log('='.repeat(72));
console.log('第 1~4 节验收');
console.log('='.repeat(72));
console.log(notes.join('\n'));
console.log();
console.log(`未通过 ${fails.length} 项`);
for (const f of fails) console.log(`  FAIL ${f}`);
console.log(`截图: ${OUT}`);
console.log('='.repeat(72));
process.exit(fails.length ? 1 : 0);
