/**
 * 色调截图矩阵验收。
 *
 * 12 张：广州 4 个时刻 × 明暗 2 套 + 纽约 2 个时刻 × 明暗 2 套。
 * 每张核对 data-sky 与当时的太阳高度角档位是否一致。
 *
 * 不靠改系统时钟——直接注入太阳高度角与方位角，验证档位映射与 CSS 变量。
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'verify', 'tint-matrix');
mkdirSync(OUT, { recursive: true });
const URL_ = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8765/';

/** 档位中文名。 */
const BAND = {
  night: '深夜', astro: '天文昏影', nautical: '航海昏影', blue: '蓝调时刻',
  civil: '民用昏影', golden: '黄金时刻', day: '白天', noon: '正午',
};

/** 期望档位（按指令 1.2 的表）。 */
function expectBand(h) {
  if (h < -18) return 'night';
  if (h < -12) return 'astro';
  if (h < -6) return 'nautical';
  if (h < -3) return 'blue';
  if (h < 0) return 'civil';
  if (h < 6) return 'golden';
  if (h < 30) return 'day';
  return 'noon';
}

/**
 * 12 个场景：地点 + 当地时刻 + 期望太阳高度角。
 *
 * 太阳高度角按当地时刻与季节估（12 月中旬）：
 * 广州 08:00 ≈ 10°、12:00 ≈ 38°、18:30 ≈ -4°、22:00 ≈ -52°
 * 纽约 12:00 ≈ 26°、19:00 ≈ -12°
 */
const SCENES = [
  { id: 'gz-0800', place: '广州', lat: 23.1291, lon: 113.2644, local: '08:00', h: 10, az: 125 },
  { id: 'gz-1200', place: '广州', lat: 23.1291, lon: 113.2644, local: '12:00', h: 38, az: 180 },
  { id: 'gz-1830', place: '广州', lat: 23.1291, lon: 113.2644, local: '18:30', h: -4, az: 250 },
  { id: 'gz-2200', place: '广州', lat: 23.1291, lon: 113.2644, local: '22:00', h: -52, az: 320 },
  { id: 'ny-1200', place: '纽约', lat: 40.7128, lon: -74.006, local: '12:00', h: 26, az: 185 },
  { id: 'ny-1900', place: '纽约', lat: 40.7128, lon: -74.006, local: '19:00', h: -12, az: 265 },
];

const fails = [];
const rows = [];

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push(String(e)));

await page.goto(URL_, { waitUntil: 'load' });
await page.waitForTimeout(3000);

for (const sc of SCENES) {
  for (const mode of ['light', 'dark']) {
    // 注入：设定地点 + 太阳位置 + 明暗模式
    await page.evaluate(({ sc, mode }) => {
      const th = window.__afterglow.theme;
      th.setMode(mode);
      th.setSun(sc.h, sc.az);
    }, { sc, mode });
    // 等色调过渡（1.2s）走完
    await page.waitForTimeout(1500);

    const got = await page.evaluate(() => {
      const root = document.documentElement;
      const cs = getComputedStyle(root);
      return {
        sky: root.getAttribute('data-sky'),
        surface: root.getAttribute('data-surface'),
        accent: cs.getPropertyValue('--tint-accent').trim(),
        bgStart: cs.getPropertyValue('--tint-bg-start').trim(),
        glow: cs.getPropertyValue('--tint-glow').trim(),
      };
    });

    const band = expectBand(sc.h);
    const skyOk = got.sky === band || got.sky.startsWith(`${band}-`);
    const surfaceOk = got.surface === mode;
    const hasTint = Boolean(got.accent) && Boolean(got.bgStart);

    if (!skyOk) fails.push(`${sc.id}/${mode}: data-sky=${got.sky}，期望 ${band} 档`);
    if (!surfaceOk) fails.push(`${sc.id}/${mode}: surface=${got.surface}，期望 ${mode}`);
    if (!hasTint) fails.push(`${sc.id}/${mode}: 色调变量为空`);

    const file = `${sc.id}-${mode}.png`;
    await page.screenshot({ path: path.join(OUT, file) });
    rows.push({
      scene: `${sc.place} ${sc.local}`, mode, h: sc.h, az: sc.az,
      band: BAND[band], sky: got.sky, accent: got.accent, bg: got.bgStart, file,
    });
  }
}

await browser.close();

// ---- 报告
const lines = [];
lines.push('='.repeat(96));
lines.push('色调截图矩阵（12 张）');
lines.push('='.repeat(96));
lines.push('');
lines.push('地点时刻        模式   高度角  方位角  档位        data-sky         accent    背景起色   截图');
lines.push('-'.repeat(96));
for (const r of rows) {
  lines.push(
    `${r.scene.padEnd(14)}  ${r.mode.padEnd(6)} ${String(r.h).padStart(6)}  ${String(r.az).padStart(5)}  `
    + `${r.band.padEnd(10)}  ${r.sky.padEnd(15)}  ${r.accent.padEnd(9)} ${r.bg.padEnd(10)} ${r.file}`,
  );
}
lines.push('');
lines.push(`共 ${rows.length} 张，未通过 ${fails.length} 项`);
for (const f of fails) lines.push(`  FAIL ${f}`);
lines.push(`console.error = ${errs.length}${errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''}`);
lines.push(`截图目录: ${OUT}`);
lines.push('='.repeat(96));

const text = lines.join('\n');
writeFileSync(path.join(OUT, 'matrix-report.txt'), text, 'utf-8');
console.log(text);
process.exit(fails.length || errs.length ? 1 : 0);
