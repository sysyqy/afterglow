/**
 * P0-5：双视口截图 + 遮挡/溢出/对比度机检。
 *
 * 用户明确投诉过"预测报告区域文字被遮挡"，所以每次改布局都要重新截图。
 * 这里除了存图，还做机检：元素重叠、横向溢出、文字被裁、对比度不足。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'verify');
mkdirSync(OUT, { recursive: true });
const URL_ = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8765/';

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
];

const fails = [];
const notes = [];

async function audit(page, tag) {
  const r = await page.evaluate(() => {
    const out = { overlaps: [], overflow: [], clipped: [], contrast: [], scrollW: 0, clientW: 0 };

    out.scrollW = document.documentElement.scrollWidth;
    out.clientW = document.documentElement.clientWidth;

    // ---- 1. 横向溢出
    if (out.scrollW > out.clientW + 1) {
      out.overflow.push(`文档横向溢出 ${out.scrollW} > ${out.clientW}`);
    }

    // ---- 2. 文字被裁（第 6.5 节：遍历全部可见文字元素，不用白名单）
    //
    // B15 能溜过去，是因为旧版只查白名单里的元素，而 `.hud-top-left`
    // 容器本身不在名单里——它把角标硬裁了没人发现。
    // 现在遍历所有直接含文字的可见元素。
    const all = [...document.querySelectorAll('body *')];
    const textEls = all.filter((el) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      if (el.offsetParent === null && cs.position !== 'fixed') return false;
      // 只看直接含文字的元素（不含只包着子元素的容器）
      const hasOwnText = [...el.childNodes].some(
        (n) => n.nodeType === 3 && n.textContent.trim().length > 0,
      );
      if (!hasOwnText) return false;
      // 跳过 Leaflet 内部（瓦片、控件由 Leaflet 自己管）
      if (el.closest('.leaflet-container')) return false;
      return true;
    });

    for (const el of textEls) {
      const cs = getComputedStyle(el);
      // 允许 ellipsis 截断（那是设计），只抓"没有 ellipsis 却被裁"
      const hasEllipsis = cs.textOverflow === 'ellipsis';
      const ov = cs.overflowX;
      if (el.scrollWidth > el.clientWidth + 1 && !hasEllipsis
          && ov !== 'visible' && ov !== 'auto') {
        out.clipped.push(`${el.className || el.tagName}: "${(el.textContent || '').trim().slice(0, 24)}" `
          + `scrollW=${el.scrollWidth} clientW=${el.clientWidth} overflowX=${ov}`);
      }
      // 溢出视口
      const b = el.getBoundingClientRect();
      if (b.width > 0 && (b.right > window.innerWidth + 1 || b.left < -1)) {
        out.overflow.push(`${el.className || el.tagName} 超出视口 [${b.left.toFixed(0)}, ${b.right.toFixed(0)}]`);
      }
    }

    // ---- 3. 元素重叠：预测报告区内的关键块两两不重叠
    const blocks = [...document.querySelectorAll(
      '.verdict, .diagnosis li, .slots, .model-row, .timeline, .profile, .swatches, '
      + '.place-head, .panel-footer, .search, .climate-capsule, .segmented',
    )].filter((el) => {
      const cs = getComputedStyle(el);
      const b = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && b.width > 0 && b.height > 0;
    });

    const rects = blocks.map((el) => ({
      el,
      b: el.getBoundingClientRect(),
      name: el.className.split(' ')[0] || el.tagName,
    }));

    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const A = rects[i];
        const B = rects[j];
        if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
        // footer 浮在滚动内容之上是设计行为，内容滚到它下面不算遮挡
        const isFooter = (x) => x.name === 'panel-footer';
        if (isFooter(A) || isFooter(B)) continue;
        // 抽屉收起态下内容区被裁在可视区外，同样不算遮挡
        if (A.el.closest('.panel-scroll') && B.el.closest('.panel-scroll')
            && A.el !== B.el) {
          const sa = A.el.closest('.panel-scroll');
          const sb = sa.getBoundingClientRect();
          if (A.b.top >= sb.bottom || B.b.top >= sb.bottom) continue;
        }
        // 允许 1px 抗锯齿重叠
        const ox = Math.min(A.b.right, B.b.right) - Math.max(A.b.left, B.b.left);
        const oy = Math.min(A.b.bottom, B.b.bottom) - Math.max(A.b.top, B.b.top);
        if (ox > 2 && oy > 2) {
          out.overlaps.push(`${A.name} × ${B.name} 重叠 ${ox.toFixed(0)}×${oy.toFixed(0)}px`);
        }
      }
    }

    // ---- 4. 对比度（WCAG AA 正文 4.5:1）
    const lum = (c) => {
      const m = c.match(/[\d.]+/g);
      if (!m || m.length < 3) return null;
      const [r, g, b] = m.slice(0, 3).map(Number);
      const f = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    // 背景要**合成**半透明层：直接取第一个非透明色会把
    // rgba(23,22,20,0.72) 当成不透明色，算出 1.00:1 的假失败。
    const parse = (c) => {
      const m = c.match(/[\d.]+/g);
      if (!m) return null;
      return m.slice(0, 3).map(Number).concat(m.length > 3 ? [Number(m[3])] : [1]);
    };
    const bgOf = (el) => {
      const layers = [];
      let n = el;
      while (n && n !== document.documentElement) {
        const c = getComputedStyle(n).backgroundColor;
        const p = parse(c);
        if (p && p[3] > 0) layers.push(p);
        n = n.parentElement;
      }
      const body = parse(getComputedStyle(document.body).backgroundColor);
      if (body) layers.push(body);
      // 自下而上合成
      let acc = [255, 255, 255];
      for (let i = layers.length - 1; i >= 0; i--) {
        const [r, g, b, a] = layers[i];
        acc = [r * a + acc[0] * (1 - a), g * a + acc[1] * (1 - a), b * a + acc[2] * (1 - a)];
      }
      return `rgb(${acc.map((v) => Math.round(v)).join(', ')})`;
    };
    // 溢出检测的样本：排除可横向滚动容器内部的元素
    // （胶囊在窄屏下允许横向滚动，内部元素超出视口是设计行为）
    const inScroller = (el) => {
      const sc = el.closest('.climate-capsule');
      return sc && getComputedStyle(sc).overflowX === 'auto';
    };
    const samples = [...document.querySelectorAll(
      '.verdict-text, .place-name, .diagnosis li, .model-score, .slot-score, '
      + '.section-title, .climate-item',
    )].filter((el) => el.offsetParent !== null && (el.textContent || '').trim()
      && !inScroller(el));

    for (const el of samples.slice(0, 14)) {
      const fg = lum(getComputedStyle(el).color);
      const bg = lum(bgOf(el));
      if (fg === null || bg === null) continue;
      const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
      if (ratio < 4.5) {
        out.contrast.push(`${el.className.split(' ')[0]}: 对比度 ${ratio.toFixed(2)}:1 < 4.5`);
      }
    }

    return out;
  });

  notes.push(`[${tag}] 横向 ${r.scrollW}/${r.clientW}  重叠 ${r.overlaps.length}  `
    + `裁切 ${r.clipped.length}  溢出 ${r.overflow.length}  对比度不足 ${r.contrast.length}`);
  for (const x of r.overlaps) { fails.push(`[${tag}] 重叠: ${x}`); notes.push(`    ! ${x}`); }
  for (const x of r.clipped) { fails.push(`[${tag}] 裁切: ${x}`); notes.push(`    ! ${x}`); }
  for (const x of r.overflow) { fails.push(`[${tag}] 溢出: ${x}`); notes.push(`    ! ${x}`); }
  for (const x of r.contrast) { fails.push(`[${tag}] 对比度: ${x}`); notes.push(`    ! ${x}`); }
  return r;
}

const browser = await chromium.launch({ headless: true });

for (const vp of VIEWPORTS) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));

  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForTimeout(3500);

  // 搜广州塔出完整内容
  try {
    await page.fill('#search', '广州塔');
    await page.waitForFunction(() => {
      const ul = document.getElementById('search-results');
      return ul && !ul.hidden && ul.querySelectorAll('li').length > 0;
    }, null, { timeout: 12000, polling: 100 });
    await page.locator('#search-results li').first().click();
    await page.waitForFunction(() => {
      const vm = window.__afterglow?.getVm?.();
      return vm && vm.name && vm.name.includes('广州塔');
    }, null, { timeout: 20000, polling: 100 });
    await page.waitForTimeout(2500);
  } catch (e) {
    notes.push(`[${vp.name}] 搜索失败: ${e.message.slice(0, 80)}`);
  }

  // 浅色
  try { await page.click('#theme-seg .segmented-btn[data-mode="light"]'); } catch { /* 忽略 */ }
  await page.waitForTimeout(900);
  await audit(page, `${vp.name}-light`);
  await page.screenshot({ path: path.join(OUT, `${vp.name}-light.png`) });

  // 深色
  try { await page.click('#theme-seg .segmented-btn[data-mode="dark"]'); } catch { /* 忽略 */ }
  await page.waitForTimeout(900);
  await audit(page, `${vp.name}-dark`);
  await page.screenshot({ path: path.join(OUT, `${vp.name}-dark.png`) });

  // 搜索框玻璃质感：背景不能是纯黑/纯白不透明
  const searchBg = await page.evaluate(() => {
    const el = document.getElementById('search');
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, bf: cs.backdropFilter || cs.webkitBackdropFilter };
  });
  notes.push(`[${vp.name}-dark] 搜索框 background=${searchBg.bg} backdrop-filter=${searchBg.bf}`);
  if (/rgba\(0, 0, 0, 1\)|rgb\(0, 0, 0\)/.test(searchBg.bg)) {
    fails.push(`[${vp.name}] A1 搜索框是纯黑不透明，玻璃质感丢失`);
  }
  if (!searchBg.bf || searchBg.bf === 'none') {
    fails.push(`[${vp.name}] A1 搜索框没有 backdrop-filter`);
  }

  if (errs.length) {
    fails.push(`[${vp.name}] console.error ${errs.length} 条: ${errs.slice(0, 3).join(' | ')}`);
  }
  notes.push(`[${vp.name}] console.error = ${errs.length}`);

  await ctx.close();
}

await browser.close();

console.log('='.repeat(72));
console.log('P0-5：双视口截图 + 遮挡机检');
console.log('='.repeat(72));
console.log(notes.join('\n'));
console.log();
console.log(`未通过 ${fails.length} 项`);
for (const f of fails) console.log(`  FAIL ${f}`);
console.log(`截图目录: ${OUT}`);
console.log('='.repeat(72));
process.exit(fails.length ? 1 : 0);
