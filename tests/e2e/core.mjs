import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  startServer, launchBrowser, installMockRoutes, attachDiagnostics, dumpFailure, startTrace, saveTrace,
} from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(__dirname, 'artifacts', 'core');
const server = await startServer();
const browser = await launchBrowser();
let passed = 0;
const failed = [];

async function step(name, fn) {
  try { await fn(); passed += 1; console.log(`PASS  ${name}`); }
  catch (err) {
    failed.push(name);
    console.error(`FAIL  ${name}: ${err.message}`);
    throw err;
  }
}

async function waitVm(page) {
  await page.waitForFunction(() => !!window.__afterglow?.getVm?.(), null, { timeout: 30000 });
  await page.waitForTimeout(1200);
}

async function poll(fn, timeout = 8000, interval = 120) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, interval));
  }
  return false;
}

try {
  // ---------- 桌面端：浅色 / 深色 / 时段 / 交互 / 刷新 / 分享 / 导出 ----------
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1,
    colorScheme: 'light', locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    acceptDownloads: true,
  });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await startTrace(ctx);
  const page = await ctx.newPage();
  const diag = attachDiagnostics(page);
  let stats = null;
  try {
    stats = await installMockRoutes(page);
    await page.goto(server.url + '?lat=23.1291&lon=113.2644', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await waitVm(page);
    await page.waitForFunction(() => document.documentElement.dataset.surface === 'light');

    await step('首屏加载地点与四个时段（朝霞/晚霞，今天/明天）', async () => {
      const info = await page.evaluate(() => {
        const vm = window.__afterglow.getVm();
        return {
          name: vm.name, title: document.title,
          slots: vm.slots.map((s) => ({ key: s.key, label: s.label, whenLocal: s.whenLocal, status: s.status })),
          bodyText: document.querySelector('#panel').innerText,
          metaTitle: document.querySelector('#place-meta')?.title || '',
          placeClock: document.querySelector('#place-clock')?.textContent || '',
          timeZone: vm.timeZone, tzLabel: vm.tzLabel,
          scrollWidth: document.documentElement.scrollWidth, innerWidth: innerWidth,
        };
      });
      assert.ok(info.name.includes('越秀') || info.name.includes('广州'));
      assert.ok(info.title.includes('全球霞光观赏预报'));
      assert.equal(info.slots.length, 4);
      assert.deepEqual(info.slots.map((s) => s.key), ['todaySunrise', 'todaySunset', 'tomorrowSunrise', 'tomorrowSunset']);
      assert.ok(info.slots[0].label.includes('朝霞'));
      assert.ok(info.slots[1].label.includes('晚霞'));
      assert.ok(info.slots[2].label.includes('明天'));
      assert.ok(info.slots.every((s) => /^\d{2}:\d{2}$/.test(s.whenLocal)));
      assert.ok(info.bodyText.includes('ECMWF'));
      assert.equal(info.timeZone, 'Asia/Shanghai');
      assert.ok(info.metaTitle.includes('Asia/Shanghai'), `地点标题未带 IANA 时区: ${info.metaTitle}`);
      assert.ok(info.bodyText.includes('UTC+8'));
      assert.ok(info.placeClock.includes('当地'), `当地时钟文案异常: ${info.placeClock}`);
      assert.ok(!/今晚的|今晚值得|火烧云概率/.test(info.bodyText));
      assert.equal(info.scrollWidth, info.innerWidth);
    });

    await step('无横向溢出、底部导出按钮与面板在视口内', async () => {
      const m = await page.evaluate(() => {
        const r = (s) => document.querySelector(s)?.getBoundingClientRect();
        const panel = r('#panel'); const footer = r('#panel-footer:not([hidden])');
        const climate = r('#climate'); const hud = r('.hud-top-right'); const search = r('.search');
        const ov = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
          * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        return {
          panel: panel && { top: panel.top, bottom: panel.bottom, left: panel.left, right: panel.right },
          footer: footer && { top: footer.top, bottom: footer.bottom },
          overlapCH: ov(climate, hud), overlapCS: ov(climate, search),
        };
      });
      assert.ok(m.panel && m.panel.right <= 1440 + 1 && m.panel.bottom <= 900 + 1 && m.panel.left >= 0);
      assert.ok(m.footer && m.footer.bottom <= 900 + 1 && m.footer.top >= 0);
      assert.equal(m.overlapCH, 0);
      assert.equal(m.overlapCS, 0);
    });

    await step('切换时段：卡片选中、URL 写入 slot', async () => {
      await page.click('.slot[data-key="tomorrowSunrise"]');
      await page.waitForFunction(() => window.__afterglow.getSlotKey() === 'tomorrowSunrise');
      assert.equal(await page.getAttribute('.slot[data-key="tomorrowSunrise"]', 'aria-selected'), 'true');
      assert.ok(page.url().includes('slot=tomorrowSunrise'));
      await page.click('.slot[data-key="todaySunset"]');
      await page.waitForFunction(() => window.__afterglow.getSlotKey() === 'todaySunset');
    });

    await step('主题连续切换：浅色→深色→浅色→跟随系统→深色', async () => {
      await page.click('#theme-seg [data-mode="dark"]');
      await page.waitForFunction(() => document.documentElement.dataset.surface === 'dark');
      // 主题切换有过渡，等待计算样式到终值而不是读中间帧
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#panel')).backgroundColor === 'rgb(16, 24, 39)', null, { timeout: 3000 });
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#panel')).color === 'rgb(240, 244, 250)', null, { timeout: 3000 });
      const darkBg = await page.evaluate(() => getComputedStyle(document.querySelector('#panel')).backgroundColor);
      assert.equal(darkBg, 'rgb(16, 24, 39)');
      await page.click('#theme-seg [data-mode="light"]');
      await page.waitForFunction(() => document.documentElement.dataset.surface === 'light');
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#panel')).backgroundColor === 'rgb(250, 249, 245)', null, { timeout: 3000 });
      const lightBg = await page.evaluate(() => getComputedStyle(document.querySelector('#panel')).backgroundColor);
      assert.equal(lightBg, 'rgb(250, 249, 245)');
      await page.click('#theme-seg [data-mode="sky"]');
      await page.waitForFunction(() => document.documentElement.dataset.surface === 'light'); // 系统 light
      await page.click('#theme-seg [data-mode="dark"]');
      await page.waitForFunction(() => document.documentElement.dataset.surface === 'dark');
      await page.click('#theme-seg [data-mode="light"]');
      await page.waitForFunction(() => document.documentElement.dataset.surface === 'light');
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#starfield')).opacity), '1');
    });

    await step('面板折叠与展开', async () => {
      await page.click('#btn-collapse');
      await page.waitForFunction(() => document.querySelector('#panel').classList.contains('is-collapsed'));
      assert.equal(await page.getAttribute('#btn-collapse', 'aria-expanded'), 'false');
      await page.click('#panel-expand');
      await page.waitForFunction(() => !document.querySelector('#panel').classList.contains('is-collapsed'));
      assert.equal(await page.getAttribute('#btn-collapse', 'aria-expanded'), 'true');
    });

    await step('地图放大与全屏切换', async () => {
      const z0 = await page.evaluate(() => window.__afterglow.mapCtrl.zoom());
      await page.click('#btn-zoom-in');
      const zoomed = await poll(async () => (await page.evaluate(() => window.__afterglow.mapCtrl.zoom())) > z0 + 0.7, 5000);
      assert.ok(zoomed, 'zoom in did not change zoom');
      await page.click('#btn-fullscreen');
      await page.waitForFunction(() => document.querySelector('#btn-fullscreen').getAttribute('aria-pressed') === 'true');
      assert.equal(await page.evaluate(() => !!document.fullscreenElement), true);
      await page.click('#btn-fullscreen');
      await page.waitForFunction(() => document.querySelector('#btn-fullscreen').getAttribute('aria-pressed') === 'false');
      assert.equal(await page.evaluate(() => !!document.fullscreenElement), false);
    });

    await step('手动刷新强制重新请求数据并更新缓存', async () => {
      const before = stats.forecast;
      await page.click('#btn-refresh');
      const ok = await poll(() => stats.forecast > before, 8000);
      assert.ok(ok, `forecast requests ${before} -> ${stats.forecast}`);
      await page.waitForTimeout(800);
      const cache = await page.evaluate(() => localStorage.getItem('afterglow.site-cache.v4'));
      assert.ok(cache && cache.includes('uv') === false); // 至少存在缓存串
      assert.ok(cache.length > 50);
    });

    await step('设置中心：半透明遮罩、统一文案、关闭按钮', async () => {
      await page.click('#btn-settings');
      await page.waitForFunction(() => !document.querySelector('#settings-overlay').hidden);
      await page.waitForTimeout(550);
      const info = await page.evaluate(() => {
        const ov = document.querySelector('#settings-overlay');
        return {
          bg: getComputedStyle(ov).backgroundColor,
          labels: [...document.querySelectorAll('#settings-body .set-label')].map((e) => e.textContent),
          groups: [...document.querySelectorAll('#settings-body .set-group-title, #settings-body .set-details summary')].map((e) => e.textContent.trim()),
          drawerRight: document.querySelector('#settings-drawer').getBoundingClientRect().right,
        };
      });
      assert.ok(info.bg.startsWith('rgba('));
      assert.deepEqual(info.labels, ['外观模式', '底图风格', '画质档位', '温度单位', '风速单位', '时间格式']);
      for (const g of ['默认常驻城市', '地球地图图层', '天空与天文', '辅助参考线（默认关闭）', '恢复与缓存']) {
        assert.ok(info.groups.some((x) => x.includes(g)), `设置分组缺失: ${g}`);
      }
      assert.ok(info.drawerRight <= 1440);
      await page.click('#btn-settings-close');
      await page.waitForFunction(() => document.querySelector('#settings-overlay').hidden);
    });

    await step('清缓存后本地缓存被移除', async () => {
      await page.click('#btn-settings');
      await page.waitForFunction(() => !document.querySelector('#settings-overlay').hidden);
      await page.click('[data-act="clear-cache"]');
      await page.waitForFunction(() => !localStorage.getItem('afterglow.site-cache.v4'));
      await page.click('#btn-settings-close');
      await page.waitForFunction(() => document.querySelector('#settings-overlay').hidden);
    });

    await step('收藏与取消收藏', async () => {
      const before = await page.getAttribute('#btn-favorite', 'aria-pressed');
      await page.click('#btn-favorite');
      await page.waitForTimeout(300);
      const after = await page.getAttribute('#btn-favorite', 'aria-pressed');
      assert.notEqual(after, before);
      await page.click('#btn-favorite');
      await page.waitForTimeout(300);
      assert.equal(await page.getAttribute('#btn-favorite', 'aria-pressed'), before);
    });

    await step('搜索地点并切换（东京）', async () => {
      const beforeSearch = stats.search;
      await page.fill('#search', '东京');
      await page.waitForFunction(() => !document.querySelector('#search-results').hidden
        && document.querySelectorAll('#search-results li').length > 0, null, { timeout: 6000 });
      assert.ok(stats.search > beforeSearch);
      await page.click('#search-results li');
      await page.waitForFunction(() => window.__afterglow.getVm()?.name?.includes('东京'), null, { timeout: 12000 });
      await page.waitForTimeout(800);
      const t = await page.evaluate(() => ({ name: window.__afterglow.getVm().name, title: document.title }));
      assert.ok(t.name.includes('东京'));
      assert.ok(t.title.includes('东京'));
      const slotTexts = await page.$$eval('.slot', (els) => els.map((e) => e.innerText));
      assert.equal(slotTexts.length, 4);
      assert.ok(slotTexts.some((x) => x.includes('朝霞')));
    });

    await step('分享路径：带 slot 参数重新打开选中该时段', async () => {
      await page.goto(server.url + '?lat=23.1291&lon=113.2644&slot=todaySunset', { waitUntil: 'domcontentloaded' });
      await waitVm(page);
      await page.waitForFunction(() => window.__afterglow.getSlotKey() === 'todaySunset', null, { timeout: 8000 });
      assert.equal(await page.getAttribute('.slot[data-key="todaySunset"]', 'aria-selected'), 'true');
    });

    await step('导出工坊：下载 PNG 校验文件头、尺寸与非空内容', async () => {
      await page.click('#btn-poster');
      await page.waitForFunction(() => !document.querySelector('#workshop-overlay').hidden);
      await page.waitForTimeout(900);
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 15000 }),
        page.click('#workshop-download'),
      ]);
      const outFile = path.join(ARTIFACTS, 'export-check.png');
      fs.mkdirSync(ARTIFACTS, { recursive: true });
      await download.saveAs(outFile);
      const buf = fs.readFileSync(outFile);
      assert.ok(buf.length > 12000, `png too small ${buf.length}`);
      assert.equal(buf.slice(0, 8).toString('hex'), '89504e470d0a1a0a');
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      assert.ok(width >= 600 && height >= 800, `size ${width}x${height}`);
      fs.unlinkSync(outFile);
      await page.click('#btn-workshop-close');
      await page.waitForFunction(() => document.querySelector('#workshop-overlay').hidden);
    });

    await step('导出工坊：复制纯文本与导出 JSON 内容有效', async () => {
      await page.click('#btn-poster');
      await page.waitForFunction(() => !document.querySelector('#workshop-overlay').hidden);
      await page.waitForTimeout(500);
      await page.click('#workshop-copy-text');
      await page.waitForTimeout(300);
      const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
      if (clip) assert.ok(clip.includes('朝霞') || clip.includes('晚霞'));
      const [dl] = await Promise.all([
        page.waitForEvent('download', { timeout: 10000 }),
        page.click('#workshop-export-json'),
      ]);
      const jsonFile = path.join(ARTIFACTS, 'export-check.json');
      await dl.saveAs(jsonFile);
      const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
      assert.ok(data && typeof data === 'object');
      assert.ok(Array.isArray(data.slots) || data.vm || data.name || data.site);
      fs.unlinkSync(jsonFile);
      await page.click('#btn-workshop-close');
      await page.waitForFunction(() => document.querySelector('#workshop-overlay').hidden);
    });

    await step('桌面端无控制台错误、资源失败与控制台 JS 异常', async () => {
      assert.deepEqual(diag.errors, []);
      assert.deepEqual(diag.failed, []);
      assert.deepEqual(diag.badResponses, []);
    });
  } catch (err) {
    if (!failed.includes(err.message)) { failed.push('desktop setup: ' + err.message); console.error('FAIL  desktop setup: ' + err.message); }
    await saveTrace(ctx, ARTIFACTS, 'desktop-trace');
    await dumpFailure(ARTIFACTS, 'desktop-failure', page, { ...diag, stats });
  } finally {
    await ctx.close();
  }

  // ---------- 移动端 390×844：浅/深主题、抽屉、无叠压 ----------
  const mctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true,
    colorScheme: 'light', locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
  });
  await startTrace(mctx);
  const mp = await mctx.newPage();
  const mdiag = attachDiagnostics(mp);
  try {
    await installMockRoutes(mp);
    await mp.goto(server.url + '?lat=23.1291&lon=113.2644', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await waitVm(mp);
    await mp.waitForFunction(() => document.documentElement.dataset.surface === 'light');

    await step('移动端浅色布局：无横向溢出、顶部不叠压、底部按钮在视口内', async () => {
      const m = await mp.evaluate(() => {
        const rect = (s) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
        const ov = (a, b) => a && b ? Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y)) : 0;
        const climate = rect('#climate'), hud = rect('.hud-top-right'), search = rect('.search'), footer = rect('#panel-footer:not([hidden])'), panel = rect('#panel');
        const small = [...document.querySelectorAll('button, input, [role="button"], .slot')].filter((el) => {
          const st = getComputedStyle(el); if (st.display === 'none' || st.visibility === 'hidden' || el.closest('[hidden]')) return false;
          const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.width < 32 || r.height < 32);
        }).length;
        return { scrollWidth: document.documentElement.scrollWidth, innerWidth, panel, footer, ovCH: ov(climate, hud), ovCS: ov(climate, search), small, slots: document.querySelectorAll('.slot').length };
      });
      assert.equal(m.scrollWidth, m.innerWidth);
      assert.ok(m.panel.bottom <= 844 + 1 && m.panel.y >= 0);
      assert.ok(m.footer && m.footer.bottom <= 844 + 1 && m.footer.y >= 0);
      assert.equal(m.ovCH, 0);
      assert.equal(m.ovCS, 0);
      assert.equal(m.small, 0);
      assert.equal(m.slots, 4);
    });

    await step('移动端深色主题与设置抽屉在视口内', async () => {
      await mp.click('#theme-seg [data-mode="dark"]');
      await mp.waitForFunction(() => document.documentElement.dataset.surface === 'dark');
      await mp.waitForFunction(() => getComputedStyle(document.querySelector('#panel')).backgroundColor === 'rgb(16, 24, 39)', null, { timeout: 3000 });
      const bg = await mp.evaluate(() => getComputedStyle(document.querySelector('#panel')).backgroundColor);
      assert.equal(bg, 'rgb(16, 24, 39)');
      await mp.click('#btn-settings');
      await mp.waitForFunction(() => !document.querySelector('#settings-overlay').hidden);
      await mp.waitForTimeout(550);
      const drawer = await mp.evaluate(() => {
        const r = document.querySelector('#settings-drawer').getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, vh: innerHeight, vw: innerWidth };
      });
      assert.ok(drawer.bottom <= drawer.vh + 1 && drawer.top >= 0 && drawer.right <= drawer.vw + 1);
      await mp.click('#btn-settings-close');
      await mp.waitForFunction(() => document.querySelector('#settings-overlay').hidden);
    });

    await step('移动端全屏切换', async () => {
      await mp.click('#btn-fullscreen');
      await mp.waitForFunction(() => document.querySelector('#btn-fullscreen').getAttribute('aria-pressed') === 'true');
      await mp.click('#btn-fullscreen');
      await mp.waitForFunction(() => document.querySelector('#btn-fullscreen').getAttribute('aria-pressed') === 'false');
    });

    await step('移动端无控制台错误与资源失败', async () => {
      assert.deepEqual(mdiag.errors, []);
      assert.deepEqual(mdiag.failed, []);
      assert.deepEqual(mdiag.badResponses, []);
    });
  } catch (err) {
    if (!failed.some((x) => err.message.includes(x))) { failed.push('mobile setup: ' + err.message); console.error('FAIL  mobile setup: ' + err.message); }
    await saveTrace(mctx, ARTIFACTS, 'mobile-trace');
    await dumpFailure(ARTIFACTS, 'mobile-failure', mp, mdiag);
  } finally {
    await mctx.close();
  }
} finally {
  await browser.close();
  await server.close();
}

console.log(`\ncore e2e: ${passed} passed, ${failed.length} failed`);
if (failed.length) {
  console.error('Failed:', failed.join(', '));
  process.exit(1);
}

