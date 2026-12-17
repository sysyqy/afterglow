import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics, installMockRoutes, dumpFailure, startTrace, saveTrace } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(__dirname, 'artifacts', 'ui-card-usability');
fs.mkdirSync(ARTIFACTS, { recursive: true });

let passed = 0;
const failed = [];
async function step(name, fn) {
  try { await fn(); passed += 1; console.log(`PASS  ${name}`); }
  catch (err) { failed.push(name); console.error(`FAIL  ${name}: ${err.message}`); throw err; }
}

const server = await startServer();
const browser = await launchBrowser();
let context;
let mobileContext;
const pages = [];
try {
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  await startTrace(context);
  const initScript = () => {
    try {
      if (!localStorage.getItem('afterglow.settings.v1')) {
        localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'dark', baseStyle: 'satellite', quality: 'high', meteors: false }));
      }
      window.__geo = { calls: 0 };
      Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: (ok, err) => { window.__geo.calls += 1; setTimeout(() => err?.({ code: 1 }), 30); } } });
    } catch { /* 忽略 */ }
  };
  await context.addInitScript(initScript);

  const page = await context.newPage();
  pages.push(page);
  const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
  const stats = await installMockRoutes(page);
  const requests = [];
  page.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith(server.url) && !/^(data|blob|aglocal|agpolar|agvector)/.test(u) && !/server\.arcgisonline\.com|basemaps\.cartocdn|gibs\.earthdata/.test(u)) requests.push(u);
  });
  await page.goto(server.url + '?lat=23.1291&lon=113.2644', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => !!window.__afterglow?.getVm?.() && document.querySelectorAll('#slots .slot').length === 4, null, { timeout: 25000 });
  await page.waitForTimeout(700);

  const snapshot = () => page.evaluate(() => {
    const mc = window.__afterglow.mapCtrl;
    const d = mc.getDiagnostics();
    const st = mc.map.getStyle();
    return {
      map: { globalBaseSetTilesCalls: d.globalBaseSetTilesCalls, polarSetTilesCalls: d.polarSetTilesCalls, polarUpdates: d.polarUpdates, baseSwitchEvents: d.baseSwitchEvents.length, sourceTiles: Object.fromEntries(Object.entries(st.sources).filter(([, v]) => v.type === 'raster').map(([k, v]) => [k, v.tiles])) },
      slots: [...document.querySelectorAll('#slots .slot')].map((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return { key: el.dataset.key, text: el.innerText.replace(/\s+/g, ' ').trim(), x: r.x, y: r.y, w: r.width, h: r.height, display: cs.display };
      }),
      slotsGrid: (() => { const el = document.querySelector('#slots'); const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { x: r.x, y: r.y, w: r.width, columns: cs.gridTemplateColumns.split(' ').length }; })(),
      verdict: document.querySelector('#verdict')?.innerText.replace(/\s+/g, ' ').trim() || '',
      diagnosis: [...document.querySelectorAll('#diagnosis li')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()),
      panelText: document.querySelector('#panel')?.innerText || '',
      panel: (() => { const r = document.querySelector('#panel').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; })(),
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      weather: [...document.querySelectorAll('#weather-overview .weather-cell')].map((e) => ({
        label: e.querySelector('.weather-cell-label')?.textContent?.trim(),
        value: e.querySelector('.weather-cell-value')?.textContent?.trim(),
        missing: e.querySelector('.weather-cell-value')?.classList.contains('is-missing') || false,
      })),
      advancedOpen: document.querySelector('#advanced-details')?.open,
      detailsContentVisible: (() => { const d = document.querySelector('#advanced-details'); const el = document.querySelector('.advanced-body'); if (!el || !d?.open) return false; const r = el.getBoundingClientRect(); return r.height > 0 && el.checkVisibility(); })(),
      models: document.querySelector('#models')?.innerText.replace(/\s+/g, ' ').trim() || '',
    };
  });

  let baseSnap;
  await step('桌面四时段紧凑卡：2 列网格、单卡高度 ≤96px、四张卡文案完整且无原始枚举/NaN/undefined', async () => {
    baseSnap = await snapshot();
    await page.screenshot({ path: path.join(ARTIFACTS, 'desktop-cards.png') });
    fs.writeFileSync(path.join(ARTIFACTS, 'desktop-cards.json'), JSON.stringify({ baseSnap, stats }, null, 2));
    assert.equal(baseSnap.slots.length, 4);
    assert.equal(baseSnap.slotsGrid.columns, 2, '四时段不是 2 列网格');
    for (let i = 0; i < 4; i += 2) {
      assert.ok(Math.abs(baseSnap.slots[i].y - baseSnap.slots[i + 1].y) < 1.5, `第 ${i / 2 + 1} 行两张卡不在同一水平线`);
      assert.ok(baseSnap.slots[i].w >= 150 && baseSnap.slots[i].w <= 300, `时段卡宽度异常: ${baseSnap.slots[i].w}`);
      assert.ok(baseSnap.slots[i].h >= 56 && baseSnap.slots[i].h <= 96, `时段卡不够紧凑或异常高: ${baseSnap.slots[i].h}`);
    }
    for (const s of baseSnap.slots) {
      assert.ok(s.text.includes('霞'), `时段卡缺朝/晚霞标签: ${s.text}`);
      assert.ok(/\d{2}:\d{2}/.test(s.text), `时段卡缺 HH:MM: ${s.text}`);
      assert.ok(!/undefined|NaN|null|\[object|todaySunrise|todaySunset|tomorrowSunrise|tomorrowSunset/.test(s.text), `时段卡存在原始值泄漏: ${s.text}`);
    }
    assert.ok(!/undefined|NaN|null|\[object/.test(baseSnap.panelText), '面板文本存在原始值泄漏');
    assert.ok(!/undefined|NaN|null|\[object/.test(baseSnap.verdict), `结论存在原始值泄漏: ${baseSnap.verdict}`);
    assert.ok(!/希望很小|希望不大|别专程跑/.test(baseSnap.panelText), `残留旧版劝退文案: ${baseSnap.panelText.slice(0, 300)}`);
    assert.ok(baseSnap.diagnosis.length >= 1, '缺少结论依据条目');
    assert.ok(baseSnap.diagnosis.every((t) => t.length >= 6 && !/undefined|NaN|null/.test(t)), `依据条目异常: ${JSON.stringify(baseSnap.diagnosis)}`);
    assert.ok(baseSnap.scrollWidth <= baseSnap.innerWidth + 1, `桌面横向溢出: ${baseSnap.scrollWidth}`);
    assert.ok(baseSnap.panel.right <= 1440 && baseSnap.panel.bottom <= 900, '右侧面板超出视口');
  });

  await step('天气速览：6 格标签齐全、数值非占位；高级详情默认折叠，展开不触发网络与地图重载', async () => {
    assert.equal(baseSnap.advancedOpen, false, '高级详情默认应折叠');
    assert.equal(baseSnap.detailsContentVisible, false, '高级详情内容默认不应占位');
    const labels = baseSnap.weather.map((w) => w.label);
    assert.deepEqual(labels, ['气温', '天气', '风速', '湿度', '能见度', 'AQI']);
    assert.ok(baseSnap.weather.every((w) => w.value && w.value !== '加载中'), `天气格有空值: ${JSON.stringify(baseSnap.weather)}`);
    assert.ok(baseSnap.weather.every((w) => !/undefined|NaN|null/.test(w.value)), `天气格有原始值: ${JSON.stringify(baseSnap.weather)}`);
    const reqBefore = requests.length;
    const before = await snapshot();
    await page.click('#advanced-details summary');
    await page.waitForFunction(() => document.querySelector('#advanced-details')?.open === true);
    await page.waitForTimeout(500);
    const opened = await snapshot();
    await page.screenshot({ path: path.join(ARTIFACTS, 'desktop-advanced-open.png') });
    fs.writeFileSync(path.join(ARTIFACTS, 'advanced-open.json'), JSON.stringify({ before: before.map, opened: opened.map, requestsBefore: reqBefore, requestsAfter: requests.length, stats }, null, 2));
    assert.equal(opened.advancedOpen, true);
    assert.equal(opened.detailsContentVisible, true, '高级详情展开后内容不可见');
    assert.ok(opened.models.includes('ECMWF') || opened.models.includes('GFS'), `数据源说明缺失: ${opened.models}`);
    assert.equal(requests.length, reqBefore, `展开高级详情触发了额外网络请求: ${requests.slice(reqBefore).join(', ')}`);
    assert.deepEqual(opened.map, before.map, '展开高级详情改动了地图源/瓦片');
    assert.equal(stats.forecast, 1, '展开详情不应重新请求天气');
    assert.deepEqual(diag.errors, []);
  });

  await step('点击时段卡切换：选中态、结论与地图镜头联动，不重新请求天气也不重建地图', async () => {
    const reqBefore = requests.length;
    const before = await snapshot();
    await page.click('.slot[data-key="tomorrowSunrise"]');
    await page.waitForFunction(() => document.querySelector('.slot[data-key="tomorrowSunrise"]')?.getAttribute('aria-selected') === 'true');
    await page.waitForTimeout(300);
    const after = await snapshot();
    const sel = await page.evaluate(() => ({
      selected: document.querySelector('.slot[aria-selected="true"]')?.dataset.key,
      count: document.querySelectorAll('.slot[aria-selected="true"]').length,
      url: location.search,
    }));
    fs.writeFileSync(path.join(ARTIFACTS, 'slot-switch.json'), JSON.stringify({ sel, beforeVerdict: before.verdict, afterVerdict: after.verdict, requestsBefore: reqBefore, requestsAfter: requests.length }, null, 2));
    assert.equal(sel.count, 1);
    assert.equal(sel.selected, 'tomorrowSunrise');
    assert.ok(sel.url.includes('slot=tomorrowSunrise'));
    assert.equal(requests.length, reqBefore, `切换时段触发了网络请求: ${requests.slice(reqBefore).join(', ')}`);
    const globalTiles = (m) => Object.fromEntries(Object.entries(m.sourceTiles).filter(([k]) => !k.includes('polar')));
    assert.deepEqual(globalTiles(after.map), globalTiles(before.map), '切换时段改动了全球底图 source URL');
    assert.equal(after.map.globalBaseSetTilesCalls, before.map.globalBaseSetTilesCalls, '切换时段重建了全球底图 source');
    assert.equal(after.map.baseSwitchEvents, before.map.baseSwitchEvents, '切换时段触发了底图切换');
    assert.ok(after.verdict.length > 0 && !/undefined|NaN/.test(after.verdict));
    await page.click('.slot[data-key="todaySunset"]');
    await page.waitForFunction(() => document.querySelector('.slot[data-key="todaySunset"]')?.getAttribute('aria-selected') === 'true');
  });

  await step('设置中心：7 个分组顺序正确、每个图层开关带说明、参考线展开后连续操作不折回且不触发地图重建', async () => {
    const reqBefore = requests.length;
    const diagBefore = await page.evaluate(() => window.__afterglow.mapCtrl.getDiagnostics());
    await page.click('#btn-settings');
    await page.waitForFunction(() => document.querySelector('#settings-overlay') && !document.querySelector('#settings-overlay').hidden);
    await page.waitForTimeout(420);
    const settings = await page.evaluate(() => {
      const drawer = document.querySelector('#settings-drawer').getBoundingClientRect();
      const body = document.querySelector('#settings-body');
      return {
        drawer: { x: drawer.x, y: drawer.y, w: drawer.width, h: drawer.height, right: drawer.right, bottom: drawer.bottom },
        groups: [...body.querySelectorAll('.set-group-title, .set-details > summary')].map((e) => e.textContent.trim()),
        toggleCount: body.querySelectorAll('.layer-toggle').length,
        toggles: [...body.querySelectorAll('.layer-toggle')].map((b) => ({
          key: b.dataset.toggle,
          role: b.getAttribute('role'), checked: b.getAttribute('aria-checked'), pressed: b.getAttribute('aria-pressed'),
          label: b.querySelector('.layer-toggle-label')?.textContent?.trim() || '',
          desc: b.querySelector('.layer-toggle-desc')?.textContent?.trim() || '',
          rowText: (b.textContent || '').replace(/\s+/g, ' ').trim(),
          h: b.getBoundingClientRect().height,
        })),
        refOpen: body.querySelector('#set-group-reference')?.open,
        scrollable: body.scrollHeight > body.clientHeight,
        bodyOverflowX: body.scrollWidth - body.clientWidth,
        segs: [...body.querySelectorAll('.set-seg')].map((s) => ({ w: s.getBoundingClientRect().width, h: s.getBoundingClientRect().height, scrollW: s.scrollWidth })),
        headings: [...body.querySelectorAll('.set-group-desc')].map((e) => e.textContent.trim()),
      };
    });
    await page.screenshot({ path: path.join(ARTIFACTS, 'settings-desktop.png') });
    fs.writeFileSync(path.join(ARTIFACTS, 'settings-desktop.json'), JSON.stringify(settings, null, 2));
    assert.deepEqual(settings.groups, ['外观与显示', '默认常驻城市', '地球地图图层', '天空与天文', '辅助参考线（默认关闭）', '单位与时间', '恢复与缓存']);
    assert.equal(settings.toggleCount, 14, `图层开关数量变化: ${settings.toggleCount}`);
    assert.equal(settings.refOpen, false, '参考线分组应默认折叠');
    assert.ok(settings.drawer.right <= 1440 && settings.drawer.bottom <= 900 && settings.drawer.x >= 0 && settings.drawer.y >= 0, '设置抽屉超出桌面视口');
    assert.ok(settings.bodyOverflowX <= 1, `设置内容横向溢出: ${settings.bodyOverflowX}`);
    for (const t of settings.toggles) {
      assert.equal(t.role, 'switch');
      assert.equal(t.checked, t.pressed, `开关 aria 状态不一致: ${t.key}`);
      assert.ok(t.label && t.label.length >= 1, `图层开关缺标签: ${t.key}`);
      assert.ok(t.desc && t.desc.length >= 6, `图层开关缺说明文字: ${t.key} => "${t.desc}"`);
      assert.ok(t.rowText.length >= 8 && !/undefined/.test(t.rowText), `开关行文案异常: ${t.rowText}`);
      assert.ok(t.h >= 44 && t.h <= 90, `开关整行高度异常: ${t.key} ${t.h}`);
    }
    for (const s of settings.segs) assert.ok(s.scrollW <= s.w + 2, `分段控件文字溢出: ${JSON.stringify(s)}`);
    assert.ok(settings.headings.length >= 3, '缺少分组说明');
    // 展开辅助参考线，连续点击两个开关后分组应保持展开、滚动不跳顶
    await page.click('#set-group-reference > summary');
    await page.waitForFunction(() => document.querySelector('#set-group-reference')?.open === true);
    await page.click('.layer-toggle[data-toggle="showCelestialEquator"]');
    await page.waitForFunction(() => document.querySelector('#set-group-reference')?.open === true && document.querySelector('.layer-toggle[data-toggle="showCelestialEquator"]')?.getAttribute('aria-pressed') === 'true');
    await page.waitForTimeout(120);
    const scrollBefore = await page.evaluate(() => document.querySelector('#settings-body').scrollTop);
    await page.click('.layer-toggle[data-toggle="showEcliptic"]');
    await page.waitForFunction(() => document.querySelector('#set-group-reference')?.open === true && document.querySelector('.layer-toggle[data-toggle="showEcliptic"]')?.getAttribute('aria-pressed') === 'true');
    const afterToggles = await page.evaluate(() => ({
      refOpen: document.querySelector('#set-group-reference')?.open,
      scrollTop: document.querySelector('#settings-body').scrollTop,
      eq: document.querySelector('.layer-toggle[data-toggle="showCelestialEquator"]')?.getAttribute('aria-pressed'),
      ec: document.querySelector('.layer-toggle[data-toggle="showEcliptic"]')?.getAttribute('aria-pressed'),
      reqCount: 0,
    }));
    await page.screenshot({ path: path.join(ARTIFACTS, 'settings-reference-open.png') });
    const diagAfter = await page.evaluate(() => window.__afterglow.mapCtrl.getDiagnostics());
    assert.equal(afterToggles.refOpen, true, '点击开关后参考线分组折回');
    assert.equal(afterToggles.eq, 'true');
    assert.equal(afterToggles.ec, 'true');
    assert.ok(Math.abs(afterToggles.scrollTop - scrollBefore) <= 4, `设置内容滚动位置跳动: ${scrollBefore} -> ${afterToggles.scrollTop}`);
    assert.equal(requests.length, reqBefore, `开关图层触发了外网请求: ${requests.slice(reqBefore).join(', ')}`);
    assert.equal(diagAfter.globalBaseSetTilesCalls, diagBefore.globalBaseSetTilesCalls, '开关图层改动了全球底图 source');
    assert.equal(diagAfter.baseSwitchEvents.length, diagBefore.baseSwitchEvents.length, '开关图层触发了底图切换');
    assert.equal(diagAfter.errors.length, 0);
    // 关闭设置（点关闭按钮）
    await page.click('#btn-settings-close');
    await page.waitForFunction(() => document.querySelector('#settings-overlay')?.hidden === true);
    await page.close();
    assert.deepEqual(diag.errors, []);
  });

  await step('天气字段缺失时明确显示“暂无”而非空白/NaN，且不拖垮主预报', async () => {
    const p2 = await context.newPage();
    pages.push(p2);
    const diag2 = attachDiagnostics(p2, { ignoreUrl: /\/favicon\.ico$/ });
    await installMockRoutes(p2, {
      overrides: {
        handler: async (route, url) => {
          if (/air-quality-api\.open-meteo\.com/.test(url)) {
            await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: true }) });
            return true;
          }
          return false;
        },
      },
    });
    await p2.goto(server.url + '?lat=30.5728&lon=104.0668', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await p2.waitForFunction(() => !!window.__afterglow?.getVm?.() && document.querySelectorAll('#slots .slot').length === 4, null, { timeout: 25000 });
    await p2.waitForTimeout(500);
    const cells = await p2.evaluate(() => [...document.querySelectorAll('#weather-overview .weather-cell')].map((e) => ({
      label: e.querySelector('.weather-cell-label')?.textContent?.trim(),
      value: e.querySelector('.weather-cell-value')?.textContent?.trim(),
      missing: e.querySelector('.weather-cell-value')?.classList.contains('is-missing') || false,
    })));
    await p2.screenshot({ path: path.join(ARTIFACTS, 'weather-missing.png') });
    fs.writeFileSync(path.join(ARTIFACTS, 'weather-missing.json'), JSON.stringify({ cells }, null, 2));
    assert.equal(cells.length, 6);
    const aqi = cells.find((c) => c.label === 'AQI');
    assert.equal(aqi.value, '暂无', `AQI 缺失时未显示暂无: ${JSON.stringify(aqi)}`);
    assert.equal(aqi.missing, true, 'AQI 暂无未带 is-missing 样式');
    assert.ok(cells.filter((c) => c.label !== 'AQI').every((c) => c.value && c.value !== '加载中' && c.value !== '暂无' || c.label === 'AQI'), `其它天气格受 AQI 缺失影响: ${JSON.stringify(cells)}`);
    assert.equal(await p2.evaluate(() => !document.querySelector('#panel-content')?.hidden), true, 'AQI 缺失不应让整块面板进入空态');
    const unexpected = diag2.errors.filter((e) => !/status of 503/.test(e));
    assert.deepEqual(unexpected, []);
    await p2.close();
  });

  await step('移动端 390×844：四时段仍为 2 列且无横向溢出，设置抽屉完整可滚动、开关可点、可正常关闭', async () => {
    mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    await mobileContext.addInitScript(initScript);
    const mp = await mobileContext.newPage();
    pages.push(mp);
    const mdiag = attachDiagnostics(mp, { ignoreUrl: /\/favicon\.ico$/ });
    await installMockRoutes(mp);
    await mp.goto(server.url + '?lat=23.1291&lon=113.2644', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await mp.waitForFunction(() => !!window.__afterglow?.getVm?.() && document.querySelectorAll('#slots .slot').length === 4, null, { timeout: 25000 });
    await mp.waitForTimeout(600);
    const layout = await mp.evaluate(() => {
      const slots = [...document.querySelectorAll('#slots .slot')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right }; });
      const grid = getComputedStyle(document.querySelector('#slots')).gridTemplateColumns.split(' ').length;
      const panel = document.querySelector('#panel').getBoundingClientRect();
      return { slots, grid, panel: { top: panel.top, bottom: panel.bottom, w: panel.width }, scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, weatherCols: getComputedStyle(document.querySelector('#weather-overview')).gridTemplateColumns.split(' ').length };
    });
    await mp.screenshot({ path: path.join(ARTIFACTS, 'mobile-cards.png') });
    fs.writeFileSync(path.join(ARTIFACTS, 'mobile-layout.json'), JSON.stringify(layout, null, 2));
    assert.equal(layout.grid, 2, '移动端四时段应保持 2 列紧凑网格');
    assert.equal(layout.weatherCols, 3, '移动端天气速览应保持 3 列');
    assert.ok(layout.scrollWidth <= layout.innerWidth + 1, `移动端横向溢出: ${layout.scrollWidth} > ${layout.innerWidth}`);
    for (const s of layout.slots) {
      assert.ok(s.x >= -1 && s.right <= 390 + 1, `移动端时段卡出屏: ${JSON.stringify(s)}`);
      assert.ok(s.h <= 96, `移动端时段卡过高: ${s.h}`);
    }
    // 打开设置抽屉
    await mp.click('#btn-settings');
    await mp.waitForFunction(() => document.querySelector('#settings-overlay') && !document.querySelector('#settings-overlay').hidden);
    await mp.waitForTimeout(450);
    const drawer = await mp.evaluate(() => {
      const d = document.querySelector('#settings-drawer').getBoundingClientRect();
      const body = document.querySelector('#settings-body');
      const toggle = document.querySelector('.layer-toggle[data-toggle="showMoonBody"]');
      const tr = toggle?.getBoundingClientRect();
      const track = toggle?.querySelector('.switch-track')?.getBoundingClientRect();
      return {
        drawer: { x: d.x, y: d.y, w: d.width, h: d.height, right: d.right, bottom: d.bottom },
        vw: window.innerWidth, vh: window.innerHeight,
        bodyScrollH: body.scrollHeight, bodyClientH: body.clientHeight,
        bodyOverflowX: body.scrollWidth - body.clientWidth,
        toggle: tr ? { x: tr.x, y: tr.y, w: tr.width, h: tr.height, trackW: track?.width || 0, trackH: track?.height || 0 } : null,
        toggleVisible: toggle ? (() => { toggle.scrollIntoView({ block: 'center' }); const r = toggle.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; })() : false,
        closeVisible: (() => { const r = document.querySelector('#btn-settings-close').getBoundingClientRect(); return r.width > 0 && r.right <= window.innerWidth + 1; })(),
      };
    });
    await mp.screenshot({ path: path.join(ARTIFACTS, 'mobile-settings.png') });
    fs.writeFileSync(path.join(ARTIFACTS, 'mobile-settings.json'), JSON.stringify(drawer, null, 2));
    assert.ok(drawer.drawer.x >= -1 && drawer.drawer.right <= drawer.vw + 1, '移动端设置抽屉左右出屏');
    assert.ok(drawer.drawer.y >= -1 && drawer.drawer.bottom <= drawer.vh + 1, '移动端设置抽屉上下出屏');
    assert.ok(drawer.bodyOverflowX <= 1, `移动端设置内容横向溢出: ${drawer.bodyOverflowX}`);
    assert.ok(drawer.toggle && drawer.toggle.trackW >= 32 && drawer.toggle.trackW <= 64 && drawer.toggle.trackH >= 16 && drawer.toggle.trackH <= 40, `移动端开关轨道尺寸异常: ${JSON.stringify(drawer.toggle)}`);
    assert.ok(drawer.toggle.w <= drawer.drawer.w + 1 && drawer.toggle.h >= 44 && drawer.toggle.h <= 110, `移动端开关整行尺寸异常: ${JSON.stringify(drawer.toggle)}`);
    assert.equal(drawer.toggleVisible, true, '移动端设置开关滚动后不可见');
    assert.equal(drawer.closeVisible, true, '移动端设置关闭按钮不可见');
    // 移动端点开关并关闭
    await mp.click('.layer-toggle[data-toggle="showMoonBody"]');
    await mp.waitForFunction(() => document.querySelector('.layer-toggle[data-toggle="showMoonBody"]')?.getAttribute('aria-pressed') === 'false');
    await mp.click('#btn-settings-close');
    await mp.waitForFunction(() => document.querySelector('#settings-overlay')?.hidden === true);
    assert.deepEqual(mdiag.errors, []);
  });
} catch (err) {
  if (!failed.some((f) => err.message.includes(f))) failed.push('ui-card setup: ' + err.message);
  try { if (pages.length) await saveTrace(context, ARTIFACTS, 'ui-card-trace');
    if (pages.length) await dumpFailure(ARTIFACTS, 'ui-card-failure', pages[pages.length - 1], { stage: 'ui-card' }); } catch { /* 忽略 */ }
  console.error('ui-card-usability e2e:', passed, 'passed,', failed.length, 'failed');
  await browser.close(); await server.close(); process.exit(1);
}
await browser.close(); await server.close();
console.log(`\nui-card-usability e2e: ${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);