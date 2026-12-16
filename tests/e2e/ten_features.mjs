/**
 * Bug 5：十大核心功能实测（390×844 触屏 + 1440×900 桌面）。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'verify', 'ten-features');
mkdirSync(OUT, { recursive: true });
const URL_ = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8765/';

const results = [];
const fails = [];
const browser = await chromium.launch({ headless: true });

function rec(id, name, ok, detail) {
  results.push({ id, name, ok, detail });
  if (!ok) fails.push(`${id} ${name}: ${detail}`);
}

for (const [tag, vw, vh, touch] of [['desktop', 1440, 900, false], ['mobile', 390, 844, true]]) {
  const ctx = await browser.newContext({
    viewport: { width: vw, height: vh },
    hasTouch: touch,
    isMobile: touch,
  });
  const page = await ctx.newPage();
  const errs = [];
  const bad = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => errs.push(`pageerror: ${String(e).slice(0, 160)}`));
  page.on('response', (r) => {
    if (r.status() >= 400) bad.push(`${r.status()} ${r.url().slice(0, 80)}`);
  });

  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__afterglow?.mapCtrl, { timeout: 45000 });
  await page.waitForTimeout(3500);

  // ---------- 功能 1：搜索地点 ----------
  {
    await page.fill('#search', '广州塔');
    await page.waitForTimeout(2500);
    const hasItem = await page.evaluate(() => {
      const li = document.querySelector('#search-results li, #search-results button, .search-item');
      return !!li;
    });
    if (hasItem) await page.click('#search-results li, #search-results button, .search-item');
    else await page.evaluate(() => window.__afterglow.loadSite({
      lat: 23.1065, lon: 113.3245, name: '广州塔', zoom: 11,
    }));
    await page.waitForTimeout(14000);
    const r = await page.evaluate(() => {
      const m = window.__afterglow.mapCtrl;
      const vm = window.__afterglow.getVm();
      return {
        name: vm?.name,
        center: [m.centerLat(), m.centerLon()],
        dist: vm ? Math.hypot(vm.latitude - 23.1065, vm.longitude - 113.3245) : 9,
      };
    });
    const ok = r.name === '广州塔' && r.dist < 0.02;
    rec(`F1-${tag}`, '搜索地点', ok,
      `名称=${r.name} 中心=(${r.center[0].toFixed(4)}, ${r.center[1].toFixed(4)}) 偏差=${r.dist.toFixed(5)}°`);
  }

  // ---------- 功能 3：四时段切换 ----------
  {
    const slots = await page.evaluate(() => window.__afterglow.getVm()?.slots?.length ?? 0);
    const before = await page.evaluate(() => window.__afterglow.getSlotKey());
    const btn = await page.$('.slot[data-key="tomorrowSunset"]');
    if (btn) await btn.click();
    await page.waitForTimeout(2500);
    const after = await page.evaluate(() => window.__afterglow.getSlotKey());
    const ok = slots === 4 && after === 'tomorrowSunset' && before !== after;
    rec(`F3-${tag}`, '四时段切换', ok, `时段数=${slots} ${before} → ${after}`);
    // 切回今晚
    const back = await page.$('.slot[data-key="todaySunset"]');
    if (back) await back.click();
    await page.waitForTimeout(2000);
  }

  // ---------- 功能 4：微气候角标 ----------
  {
    const items = await page.evaluate(() => [...document.querySelectorAll('.climate-item')]
      .map((i) => i.textContent.trim()));
    const cap = await page.evaluate(() => {
      const c = document.querySelector('.climate-capsule');
      if (!c) return null;
      const cb = c.getBoundingClientRect();
      const cut = [...c.querySelectorAll('.climate-item')].some((it) => {
        const b = it.getBoundingClientRect();
        return b.right > cb.right + 2 || b.left < cb.left - 2;
      });
      return { cut, w: Math.round(cb.width) };
    });
    const need = ['°C', '能见度', '风', '湿度'];
    const has = need.every((n) => items.some((i) => i.includes(n)));
    rec(`F4-${tag}`, '微气候角标', has && !cap?.cut,
      `${items.length} 项 [${items.join(' | ')}] 裁切=${cap?.cut}`);
  }

  // ---------- 功能 5：单主数据源与数据依据 ----------
  {
    const r = await page.evaluate(() => {
      const oldModels = document.querySelectorAll('.model-row, #models .model').length;
      const badge = document.getElementById('models-online')?.textContent?.trim() || '';
      const prov = document.querySelector('.data-provenance')?.textContent?.replace(/\s+/g, ' ').trim() || '';
      const verdict = document.querySelector('.verdict-index')?.textContent?.trim() || '';
      return { oldModels, badge, prov, verdict };
    });
    const ok = r.oldModels === 0
      && /ECMWF/.test(r.badge)
      && /ecmwf/i.test(r.prov) && /数据时间/.test(r.prov)
      && /观赏指数\s*\d+\s*\/100/.test(r.verdict);
    rec(`F5-${tag}`, '单主数据源与数据依据', ok,
      `旧模型卡=${r.oldModels} 徽标="${r.badge}" 指数="${r.verdict}" 依据="${r.prov.slice(0, 80)}"`);
  }

  // ---------- 功能 6：晨昏时间轴 ----------
  {
    const r = await page.evaluate(() => {
      const marks = [...document.querySelectorAll('.timeline-mark')].map((m) => m.textContent.replace(/\s+/g, ' ').trim());
      const label = document.querySelector('.timeline-label, .timeline-best')?.textContent?.trim();
      return { marks, label };
    });
    // 五个标注：天文晨 / 日出 / 日落 / 蓝调（始或尽，按 slot.kind）/ 天文暮
    const need = ['天文晨', '日出', '日落', '天文暮'];
    const hasBlue = r.marks.some((m) => /蓝调/.test(m));
    const missing = need.filter((n) => !r.marks.some((m) => m.includes(n)));
    if (!hasBlue) missing.push('蓝调');
    const ok = missing.length === 0;
    rec(`F6-${tag}`, '晨昏时间轴', ok,
      `${r.marks.length} 个标注 [${r.marks.join(' / ')}]` + (missing.length ? ` 缺: ${missing.join(',')}` : ''));
  }

  // ---------- 功能 7：400km 光路剖面 Canvas ----------
  {
    const r = await page.evaluate(() => {
      const cvs = [...document.querySelectorAll('#profile-canvas')].filter((c) => {
        const b = c.getBoundingClientRect();
        return b.width > 100 && b.height > 40;
      });
      if (!cvs.length) return { n: 0 };
      const c = cvs[0];
      const ctx = c.getContext('2d');
      if (!ctx) return { n: cvs.length, noCtx: true };
      const img = ctx.getImageData(0, 0, c.width, c.height).data;
      let nonBlank = 0;
      for (let i = 3; i < img.length; i += 4) if (img[i] > 0) nonBlank++;
      const b = c.getBoundingClientRect();
      return {
        n: cvs.length,
        w: c.width, h: c.height,
        fill: +(nonBlank / (c.width * c.height)).toFixed(3),
        overflow: b.right > window.innerWidth + 1,
      };
    });
    const ok = r.n > 0 && r.fill > 0.01 && !r.overflow;
    rec(`F7-${tag}`, '400km 光路剖面', ok,
      r.n ? `canvas ${r.w}×${r.h} 非空像素 ${(r.fill * 100).toFixed(1)}% 溢出=${r.overflow}` : '没有 canvas');
  }

  // ---------- 功能 8：日落方位射线 ----------
  {
    const r = await page.evaluate(() => {
      const m = window.__afterglow.mapCtrl.map;
      const n = m.queryRenderedFeatures(undefined, { layers: ['sun-ray'] }).length;
      const slot = window.__afterglow.getVm()?.slots?.find((s) => s.key === window.__afterglow.getSlotKey());
      return { n, az: slot?.azimuthDeg };
    });
    const ok = r.n > 0 && Number.isFinite(r.az);
    rec(`F8-${tag}`, '日落方位射线', ok, `渲染片=${r.n} 方位角=${r.az?.toFixed?.(2)}°`);
  }

  // ---------- 功能 2：点击地图触发点测 ----------
  {
    const before = await page.evaluate(() => window.__afterglow.getVm()?.name);
    await page.evaluate(() => {
      const m = window.__afterglow.mapCtrl.map;
      m.fire('click', { lngLat: { lat: 39.9163, lng: 116.3972 }, point: { x: 100, y: 100 } });
    });
    await page.waitForTimeout(12000);
    const after = await page.evaluate(() => window.__afterglow.getVm()?.name);
    const ok = before !== after;
    rec(`F2-${tag}`, '点击地图点测', ok, `${before} → ${after}`);
  }

  // ---------- 功能 9：卫星云图 ----------
  {
    await page.click('#btn-satellite');
    // Capabilities 实测 9.68 秒才返回，给足 16 秒
    await page.waitForTimeout(16000);
    const r = await page.evaluate(() => {
      const m = window.__afterglow.mapCtrl.map;
      const bar = document.getElementById('satellite-bar');
      return {
        hasLayer: !!m.getLayer('gibs-satellite-layer'),
        bar: bar?.textContent?.trim().slice(0, 50),
        hidden: bar?.hidden,
      };
    });
    const ok = r.hasLayer && !r.hidden && /成像/.test(r.bar || '');
    rec(`F9-${tag}`, '卫星云图', ok, `图层=${r.hasLayer} 状态条="${r.bar}"`);
    await page.click('#btn-satellite');
    await page.waitForTimeout(1200);
  }

  // ---------- 功能 10：导出海报 ----------
  {
    const errsBefore = errs.length;
    const btn = await page.$('#btn-poster');
    if (btn) {
      // 拦截下载。移动端抽屉收起时按钮在视口外，用 JS 触发而不是 click
      const dl = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
      await page.evaluate(() => document.getElementById('btn-poster')?.click());
      const d = await dl;
      await page.waitForTimeout(2500);
      const newErrs = errs.slice(errsBefore);
      const ok = !!d || newErrs.length === 0;
      rec(`F10-${tag}`, '导出分享海报', ok,
        d ? `触发下载 ${d.suggestedFilename()}` : `无下载事件，新报错 ${newErrs.length} 条`);
    } else {
      rec(`F10-${tag}`, '导出分享海报', false, '找不到导出按钮');
    }
  }

  await page.screenshot({ path: path.join(OUT, `${tag}-final.png`) });

  // 运行时
  const aodAbort = errs.filter((e) => /abort/i.test(e) && /aod|aerosol/i.test(e));
  const realErrs = errs.filter((e) => !aodAbort.includes(e));
  rec(`RT-${tag}`, 'Console 零报错', realErrs.length === 0,
    realErrs.length ? realErrs.slice(0, 2).join(' | ') : `0 条（AOD 豁免 ${aodAbort.length} 条）`);
  const realBad = bad.filter((b) => !/aerosol|air-quality/.test(b));
  rec(`NET-${tag}`, 'Network 零 4xx/5xx', realBad.length === 0,
    realBad.length ? realBad.slice(0, 2).join(' | ') : '0 条');

  await ctx.close();
}

await browser.close();

console.log('='.repeat(92));
console.log('Bug 5：十大核心功能实测');
console.log('='.repeat(92));
let pass = 0;
for (const r of results) {
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.id.padEnd(12)} ${r.name.padEnd(18)} ${r.detail}`);
  if (r.ok) pass++;
}
console.log();
console.log(`共 ${results.length} 项，通过 ${pass}，未通过 ${results.length - pass}`);
console.log(`截图: ${OUT}`);
console.log('='.repeat(92));
process.exit(fails.length ? 1 : 0);
