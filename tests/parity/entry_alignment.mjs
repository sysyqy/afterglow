/**
 * P0-3：入口同源断言 + 四时段数据不同断言。
 *
 * 两个问题（B12 / A4）：
 * - B12：parity 测的是 web/js/core/*.js，页面执行的是不是同一份？
 *   这里直接 import 页面入口 main.js 的依赖链，逐个核对模块路径，
 *   断言 parity 测的四个 core 模块就是页面实际加载的那四个文件。
 * - A4：四个时段必须各抓各的数据，不能共用一份云量。
 *   断言 services/slots.js 的 fetchAllSlots 对每个时段独立调用
 *   fetchSiteData，且传入该时段自己的时刻与方位角。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const rd = (p) => readFileSync(path.join(ROOT, p), 'utf-8');

const fails = [];
const checks = [];
let n = 0;

function check(ok, label, detail = '') {
  n++;
  checks.push(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `\n        ${detail}` : ''}`);
  if (!ok) fails.push(label);
}

// ============================================================ B12 入口同源

const html = rd('web/index.html');
const mainSrc = rd('web/js/main.js');
const runJs = rd('tests/parity/run_js.mjs');

// 1) 页面不再引用旧文件
for (const old of ['js/app.js', 'js/algorithm.js', 'css/style.css']) {
  check(!html.includes(old), `index.html 不再引用 ${old}`);
}

// 2) 页面入口是 main.js（ES Module）
// 入口脚本可能带 ?v= 版本参数（防手机浏览器强缓存旧版），两种都认
check(/<script type="module" src="js\/main\.js(\?v=[^"]*)?">/.test(html),
  'index.html 入口是 js/main.js（type=module）');

// 3) 四份新 CSS 都被加载，且顺序正确
const cssOrder = ['css/tokens.css', 'css/layout.css', 'css/components.css', 'css/motion.css'];
const positions = cssOrder.map((c) => html.indexOf(c));
check(positions.every((p) => p > 0), '四份新 CSS 全部被 index.html 加载',
  cssOrder.join(' → '));
check(positions.every((p, i) => i === 0 || p > positions[i - 1]),
  'CSS 加载顺序：tokens → layout → components → motion');

// 4) main.js 的导入链能追到四个 core 模块
const imported = new Set();
const queue = ['web/js/main.js'];
const seen = new Set();
while (queue.length) {
  const cur = queue.shift();
  if (seen.has(cur)) continue;
  seen.add(cur);
  let src;
  try {
    src = rd(cur);
  } catch {
    continue;
  }
  const re = /from\s+['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) {
    // 导入说明符带统一版本戳（scripts/stamp_assets.mjs 写入的 ?v=...），解析路径前剥掉
    const rel = m[1].replace(/\?v=[^?]*$/, '');
    if (!rel.startsWith('.')) continue;
    const abs = path.posix.normalize(path.posix.join(path.posix.dirname(cur), rel));
    imported.add(abs);
    queue.push(abs);
  }
}
for (const core of ['astro', 'optics', 'raymarch', 'scoring']) {
  const p = `web/js/core/${core}.js`;
  check(imported.has(p), `页面导入链可达 ${p}`);
}

// 5) parity 测的就是这四个文件
const parityImported = [...runJs.matchAll(/imp\('([^']+)'\)/g)].map((m) => m[1]);
for (const core of ['astro', 'optics', 'raymarch', 'scoring']) {
  const p = `web/js/core/${core}.js`;
  check(parityImported.includes(p), `parity 测的是同一个 ${p}`);
}
check(parityImported.every((p) => imported.has(p)),
  'parity 导入的模块全部在页面导入链内',
  `parity: ${parityImported.join(', ')}`);

// ============================================================ A4 四时段独立

const slotsSrc = rd('web/js/services/slots.js');

// 1) 有独立的时段抓取函数
check(/export async function fetchAllSlots/.test(slotsSrc),
  'services/slots.js 提供 fetchAllSlots');

// 2) 四个时段定义齐全
for (const key of ['todaySunrise', 'todaySunset', 'tomorrowSunrise', 'tomorrowSunset']) {
  check(slotsSrc.includes(key), `时段定义含 ${key}`);
}

// 3) 每个时段用自己时刻与方位角抓数据
check(/solarPosition\(s\.when, latitude, longitude\)/.test(slotsSrc),
  '每个时段用它自己的时刻算太阳方位角');
// 新数据层（2026-12-15 重构）：一份 fetchSiteBundle 数据包供四个时段共用，
// 每个时段按自己的方位角 deriveSite —— 不再并发抓四份。
check(/deriveSite\(bundle,\s*\{\s*azimuthDeg:\s*sampled,\s*whenUtc:\s*s\.when/.test(slotsSrc),
  '光路方向用该时段自己的方位角');
check(/whenUtc:\s*s\.when/.test(slotsSrc),
  '云量取该时段自己的时刻');
check(/fetchSiteBundle\(/.test(slotsSrc) && /deriveAllSlots\(bundle/.test(slotsSrc),
  '四时段共用一份数据包（不再并发抓四份）');

// 4) main.js 确实用了 fetchAllSlots，不再单次抓取给四时段共用
// （导入说明符可能带 ?v= 版本戳）
check(/from\s+['"]\.\/services\/slots\.js(\?v=[^'"]*)?['"]/.test(mainSrc), 'main.js 导入 slots.js');
check(/await fetchAllSlots\(/.test(mainSrc), 'main.js 调用 fetchAllSlots');
check(!/whenUtc: new Date\(now\.getTime\(\) \+ 6 \* 3600e3\)[\s\S]{0,400}buildViewModel\(site/.test(mainSrc),
  'main.js 不再"单次抓取 → 四时段共用"');

// 5) viewmodel 按 slot 逐个构建
const vmSrc = rd('web/js/ui/viewmodel.js');
check(/slotResults\.map\(\(r\) =>/.test(vmSrc) || /for \(const r of slotResults\)/.test(vmSrc),
  'viewmodel 按时段逐个构建结果');

// ============================================================ 输出

console.log('='.repeat(72));
console.log('P0-3：入口同源 + 四时段独立 断言');
console.log('='.repeat(72));
console.log(checks.join('\n'));
console.log();
console.log(`共 ${n} 项断言，未通过 ${fails.length} 项`);
for (const f of fails) console.log(`  FAIL ${f}`);
console.log('='.repeat(72));
process.exit(fails.length ? 1 : 0);
