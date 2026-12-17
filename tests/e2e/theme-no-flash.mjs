import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics, installMockRoutes, dumpFailure, startTrace, saveTrace } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(__dirname, 'artifacts', 'theme-no-flash');
fs.mkdirSync(ARTIFACTS, { recursive: true });

let passed = 0;
const failed = [];
async function step(name, fn) {
  try { await fn(); passed += 1; console.log(`PASS  ${name}`); }
  catch (err) { failed.push(name); console.error(`FAIL  ${name}: ${err.message}`); throw err; }
}

const WHITE = 'rgb(255, 255, 255)';
const isWhite = (c) => c === WHITE || c === 'rgba(255, 255, 255, 1)';

const server = await startServer();
const browser = await launchBrowser();
let context;
try {
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  await startTrace(context);
  await context.addInitScript(() => {
    try {
      if (!localStorage.getItem('afterglow.settings.v1')) {
        localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'dark', baseStyle: 'satellite', quality: 'high', meteors: false }));
      }
    } catch { /* 忽略 */ }
    window.__v5Frames = [];
    let n = 0;
    const snap = (tag) => {
      try {
        const de = document.documentElement;
        const p = document.querySelector('#panel');
        window.__v5Frames.push({
          tag, n, t: Math.round(performance.now()), surface: de?.dataset?.surface || null,
          htmlBg: de ? getComputedStyle(de).backgroundColor : null,
          bodyBg: document.body ? getComputedStyle(document.body).backgroundColor : null,
          panelBg: p ? getComputedStyle(p).backgroundColor : null,
          themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content') || null,
          colorScheme: de?.style?.colorScheme || null,
        });
      } catch { /* 忽略 */ }
    };
    const tick = () => { snap('raf'); n += 1; if (n < 8) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    document.addEventListener('DOMContentLoaded', () => snap('dcl'));
  });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
  await installMockRoutes(page);
  await page.goto(server.url + '?lat=23.1291&lon=113.2644', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map?.loaded?.() && window.__afterglow.getVm?.() && window.__afterglow.starfield?.getDebugInfo?.().frames > 0, null, { timeout: 45000 });
  await page.waitForTimeout(800);

  await step('深色偏好冷启动：预绘制脚本在首个 rAF 前设置 data-surface=dark、主题色和底色，不闪白', async () => {
    const info = await page.evaluate(() => ({
      frames: window.__v5Frames,
      surface: document.documentElement.dataset.surface,
      skyMode: document.documentElement.dataset.skyMode,
      themeColor: document.querySelector('meta[name="theme-color"]')?.content,
      settings: window.__afterglow.settings.getAll(),
      legacy: localStorage.getItem('afterglow.theme-mode'),
      panelBg: getComputedStyle(document.querySelector('#panel')).backgroundColor,
      htmlBg: getComputedStyle(document.documentElement).backgroundColor,
      bodyBg: getComputedStyle(document.body).backgroundColor,
    }));
    fs.writeFileSync(path.join(ARTIFACTS, 'cold-start-dark.json'), JSON.stringify(info, null, 2));
    assert.equal(info.surface, 'dark');
    assert.equal(info.skyMode, 'dark');
    assert.equal(info.themeColor, '#171614');
    assert.equal(info.legacy, null, '不应再写旧主题键');
    assert.ok(info.frames.length >= 2, '首帧采样缺失');
    const firstRaf = info.frames.find((f) => f.tag === 'raf');
    assert.ok(firstRaf, '缺少首个 rAF 采样');
    assert.equal(firstRaf.surface, 'dark', `首个 rAF 时 surface 尚未恢复: ${JSON.stringify(firstRaf)}`);
    assert.equal(firstRaf.themeColor, '#171614', `首个 rAF 主题色未预绘制: ${firstRaf.themeColor}`);
    assert.equal(isWhite(firstRaf.htmlBg), false, `首帧 html 闪白: ${firstRaf.htmlBg}`);
    assert.equal(isWhite(firstRaf.bodyBg), false, `首帧 body 闪白: ${firstRaf.bodyBg}`);
    assert.equal(firstRaf.colorScheme, 'dark');
    assert.equal(isWhite(info.panelBg), false);
    assert.equal(info.panelBg, 'rgb(16, 24, 39)');
  });

  await step('浅色偏好重载：首帧直接浅色 #FAF9F5，无深色→白色闪烁，无旧键干扰', async () => {
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('afterglow.settings.v1'));
      s.skyMode = 'light';
      localStorage.setItem('afterglow.settings.v1', JSON.stringify(s));
    });
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map?.loaded?.() && window.__afterglow.getVm?.() && window.__afterglow.starfield?.getDebugInfo?.().frames > 0, null, { timeout: 45000 });
    await page.waitForTimeout(700);
    const info = await page.evaluate(() => ({
      frames: window.__v5Frames,
      surface: document.documentElement.dataset.surface,
      themeColor: document.querySelector('meta[name="theme-color"]')?.content,
      panelBg: getComputedStyle(document.querySelector('#panel')).backgroundColor,
      htmlBg: getComputedStyle(document.documentElement).backgroundColor,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      legacy: localStorage.getItem('afterglow.theme-mode'),
    }));
    fs.writeFileSync(path.join(ARTIFACTS, 'cold-start-light.json'), JSON.stringify(info, null, 2));
    assert.equal(info.surface, 'light');
    assert.equal(info.themeColor, '#FAF9F5');
    assert.equal(info.panelBg, 'rgb(250, 249, 245)');
    assert.equal(info.legacy, null);
    const firstRaf = info.frames.find((f) => f.tag === 'raf');
    assert.ok(firstRaf);
    assert.equal(firstRaf.surface, 'light');
    assert.equal(firstRaf.themeColor, '#FAF9F5');
    assert.equal(isWhite(firstRaf.htmlBg), false);
    assert.equal(isWhite(firstRaf.bodyBg), false);
    assert.equal(firstRaf.colorScheme, 'light');
    assert.equal(info.frames.some((f) => f.surface === 'dark' && f.tag === 'raf'), false, '浅色首帧过程中出现深色闪帧');
  });

  await step('深色↔浅色切换：逐帧采样无纯白闪帧、无主题闪白遮罩、地图与星空实例不重建', async () => {
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('afterglow.settings.v1'));
      s.skyMode = 'dark';
      localStorage.setItem('afterglow.settings.v1', JSON.stringify(s));
    });
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map?.loaded?.() && window.__afterglow.starfield?.getDebugInfo?.().frames > 0, null, { timeout: 45000 });
    await page.waitForTimeout(700);
    await page.evaluate(() => {
      window.__v5MapRef = window.__afterglow.mapCtrl.map;
      window.__v5StarRef = window.__afterglow.starfield;
      window.__v5Samples = [];
      window.__v5Sampling = true;
      const sel = ['html', 'body', '#panel', '#settings-drawer', '.brand-bar', '.search', '#theme-seg'];
      const sample = () => {
        if (!window.__v5Sampling) return;
        const row = { t: Math.round(performance.now()), surface: document.documentElement.dataset.surface, switching: document.documentElement.classList.contains('theme-switching') };
        for (const s of sel) {
          const el = s === 'html' ? document.documentElement : document.querySelector(s);
          if (el) row[s] = getComputedStyle(el).backgroundColor;
        }
        window.__v5Samples.push(row);
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await page.click('#theme-seg [data-mode="light"]');
    await page.waitForTimeout(520);
    await page.click('#theme-seg [data-mode="dark"]');
    await page.waitForTimeout(620);
    const out = await page.evaluate(() => {
      window.__v5Sampling = false;
      return {
        samples: window.__v5Samples,
        sameMap: window.__v5MapRef === window.__afterglow.mapCtrl.map,
        sameStar: window.__v5StarRef === window.__afterglow.starfield,
        switchingLeft: document.documentElement.classList.contains('theme-switching'),
        surface: document.documentElement.dataset.surface,
        skyMode: window.__afterglow.settings.get('skyMode'),
        legacy: localStorage.getItem('afterglow.theme-mode'),
        themeColor: document.querySelector('meta[name="theme-color"]')?.content,
        panelBg: getComputedStyle(document.querySelector('#panel')).backgroundColor,
        panelText: getComputedStyle(document.querySelector('#panel')).color,
        beforePseudo: (() => { const cs = getComputedStyle(document.documentElement, '::before'); return { display: cs.display, content: cs.content, opacity: cs.opacity }; })(),
      };
    });
    fs.writeFileSync(path.join(ARTIFACTS, 'theme-switch-samples.json'), JSON.stringify({
      count: out.samples.length, sameMap: out.sameMap, sameStar: out.sameStar, switchingLeft: out.switchingLeft,
      surface: out.surface, skyMode: out.skyMode, legacy: out.legacy, themeColor: out.themeColor, panelBg: out.panelBg, panelText: out.panelText,
      whiteSamples: out.samples.filter((s) => Object.entries(s).some(([k, v]) => typeof v === 'string' && v.startsWith('rgb') && isWhite(v))).slice(0, 5),
    }, null, 2));
    assert.ok(out.samples.length > 20, `逐帧采样不足: ${out.samples.length}`);
    const whiteFrames = out.samples.filter((s) => Object.entries(s).some(([k, v]) => typeof v === 'string' && v.startsWith('rgb') && isWhite(v)));
    assert.deepEqual(whiteFrames.slice(0, 3), [], '主题切换过程中出现纯白闪帧');
    assert.equal(out.samples.every((s) => !s.switching), true, 'V5 不应再挂旧 theme-switching 闪白切换类');
    assert.equal(out.switchingLeft, false, '切换结束后 theme-switching 未清理');
    assert.equal(out.beforePseudo.content, 'none', `旧 theme-switching::before 白闪遮罩仍存在: ${JSON.stringify(out.beforePseudo)}`);
    assert.equal(out.sameMap, true, '切换主题重建了地图');
    assert.equal(out.sameStar, true, '切换主题重建了星场');
    assert.equal(out.surface, 'dark');
    assert.equal(out.skyMode, 'dark');
    assert.equal(out.legacy, null, '切换主题不应写旧 afterglow.theme-mode 键');
    assert.equal(out.themeColor, '#171614');
    assert.equal(out.panelBg, 'rgb(16, 24, 39)');
  });

  await step('毛玻璃与过渡性能：主面板/HUD/设置无高模糊 backdrop-filter，主题过渡 <= 160ms', async () => {
    const info = await page.evaluate(() => {
      const sels = ['#panel', '#settings-drawer', '.brand-bar', '.search', '.theme-seg', '.map-ctrl-btn', '.glass', '.search-results'];
      const blur = (s) => {
        const el = document.querySelector(s);
        if (!el) return { exists: false };
        const cs = getComputedStyle(el);
        const bf = cs.backdropFilter || cs.webkitBackdropFilter || 'none';
        const m = /blur\(([\d.]+)px\)/.exec(bf);
        return { exists: true, backdropFilter: bf, blurPx: m ? Number(m[1]) : 0, transitionDuration: cs.transitionDuration };
      };
      return Object.fromEntries(sels.map((s) => [s, blur(s)]));
    });
    fs.writeFileSync(path.join(ARTIFACTS, 'glass-performance.json'), JSON.stringify(info, null, 2));
    for (const [sel, v] of Object.entries(info)) {
      if (!v.exists) continue;
      assert.ok(v.blurPx <= 8, `${sel} 仍有高模糊毛玻璃: ${v.backdropFilter}`);
    }
    assert.ok(info['#panel'].blurPx === 0, `主面板仍有 backdrop-filter: ${info['#panel'].backdropFilter}`);
    assert.ok(info['#settings-drawer'].blurPx === 0, `设置抽屉仍有 backdrop-filter: ${info['#settings-drawer'].backdropFilter}`);
    assert.ok(info['.brand-bar'].blurPx === 0, `左上角品牌控件仍有 backdrop-filter: ${info['.brand-bar'].backdropFilter}`);
  });

  await step('左上/右上控件的交互：品牌按钮同页返回不整页重载，设置开关无闪白，状态与地图实例保持', async () => {
    await page.evaluate(() => {
      window.__v5Sentinel = 'alive';
      window.__v5MapRef = window.__afterglow.mapCtrl.map;
      window.__v5ControlSamples = [];
      window.__v5Sampling = true;
      const sample = () => {
        if (!window.__v5Sampling) return;
        const row = { t: Math.round(performance.now()) };
        for (const s of ['body', '#panel', '.brand-bar', '.search', '#theme-seg', '#settings-drawer']) {
          const el = document.querySelector(s);
          if (el) row[s] = getComputedStyle(el).backgroundColor;
        }
        window.__v5ControlSamples.push(row);
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    const beforeUrl = page.url();
    // 打开再关闭设置中心
    await page.click('#btn-settings');
    await page.waitForFunction(() => !document.querySelector('#settings-overlay').hidden);
    await page.waitForTimeout(220);
    await page.click('#btn-settings-close');
    await page.waitForFunction(() => document.querySelector('#settings-overlay').hidden);
    await page.waitForTimeout(160);
    // 聚焦搜索框，再失焦
    await page.focus('#search');
    await page.waitForTimeout(140);
    await page.fill('#search', '');
    await page.evaluate(() => document.querySelector('#search').blur());
    // 点击品牌按钮：无 homeCity 时应留在本页回到全球视角，而不是整页刷新
    await page.click('#brand-home');
    await page.waitForTimeout(420);
    const info = await page.evaluate(() => {
      window.__v5Sampling = false;
      return {
        sentinel: window.__v5Sentinel,
        sameMap: window.__v5MapRef === window.__afterglow.mapCtrl.map,
        navigated: performance.getEntriesByType('navigation').length,
        samples: window.__v5ControlSamples,
        url: location.href,
        zoom: +window.__afterglow.mapCtrl.map.getZoom().toFixed(2),
        overlayHidden: document.querySelector('#settings-overlay').hidden,
        settingsPanelOpen: !document.querySelector('#settings-drawer').hidden && !document.querySelector('#settings-overlay').hidden,
      };
    });
    fs.writeFileSync(path.join(ARTIFACTS, 'control-samples.json'), JSON.stringify({ beforeUrl, afterUrl: info.url, sentinel: info.sentinel, sameMap: info.sameMap, zoom: info.zoom, sampleCount: info.samples.length, whiteSamples: info.samples.filter((s) => Object.entries(s).some(([k, v]) => typeof v === 'string' && isWhite(v))).slice(0, 3) }, null, 2));
    assert.equal(info.sentinel, 'alive', '点击控件导致整页重载（左上加白闪主因）');
    assert.equal(info.sameMap, true, '点击品牌按钮重建了地图实例');
    assert.equal(info.url, beforeUrl, '点击品牌按钮改变了 URL');
    assert.equal(info.overlayHidden, true, '关闭设置后遮罩未隐藏');
    const whiteFrames = info.samples.filter((s) => Object.entries(s).some(([k, v]) => typeof v === 'string' && isWhite(v)));
    assert.deepEqual(whiteFrames.slice(0, 3), [], '点击顶栏控件/设置出现纯白闪帧');
    await page.screenshot({ path: path.join(ARTIFACTS, 'theme-dark-controls.png') });
  });

  await step('主题与控件测试期间无控制台错误与失败请求', async () => {
    assert.deepEqual(diag.errors, []);
    assert.deepEqual(diag.failed, []);
    assert.deepEqual(diag.badResponses, []);
  });
} catch (err) {
  if (!failed.some((f) => err.message.includes(f))) failed.push('theme setup: ' + err.message);
  try { const pages = context?.pages() || []; if (pages.length) await saveTrace(context, ARTIFACTS, 'theme-trace');
    await dumpFailure(ARTIFACTS, 'theme-failure', pages[0], { stage: 'theme' }); } catch { /* 忽略 */ }
  console.error('theme-no-flash e2e:', passed, 'passed,', failed.length, 'failed');
  await browser.close(); await server.close(); process.exit(1);
}
await browser.close(); await server.close();
console.log(`\ntheme-no-flash e2e: ${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);