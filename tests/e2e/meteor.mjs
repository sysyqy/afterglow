import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics, installMockRoutes, dumpFailure, startTrace, saveTrace } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(__dirname, 'artifacts', 'meteor');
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
try {
  context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  await startTrace(context);
  await context.addInitScript(() => {
    try {
      localStorage.setItem('afterglow.theme-mode', 'dark');
      localStorage.setItem('afterglow.settings.v1', JSON.stringify({ baseStyle: 'satellite', quality: 'high', meteors: true, showLabels: true, showBoundaries: true, showCelestial: false }));
    } catch { /* 忽略 */ }
  });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
  const stats = await installMockRoutes(page);
  await page.goto(server.url + '?lat=23.1291&lon=113.2644', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => !!window.__afterglow?.meteor && !!window.__afterglow?.mapCtrl?.map?.loaded?.(), null, { timeout: 45000 });
  await page.waitForTimeout(1000);

  const debug = () => page.evaluate(() => window.__afterglow.meteor.getDebugInfo());
  const canvasAlpha = () => page.evaluate(() => {
    const c = document.querySelector('#meteor-layer');
    const g = c.getContext('2d');
    const data = g.getImageData(0, 0, c.width, c.height).data;
    let nonzero = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) nonzero += 1;
    return nonzero;
  });

  await step('默认状态：启用、运行中、无立即爆发，首颗仍在未来', async () => {
    const d = await debug();
    assert.equal(d.enabled, true);
    assert.equal(d.visible, true);
    assert.equal(d.surface, 'dark');
    assert.equal(d.running, true);
    assert.equal(d.active, 0);
    assert.equal(d.totalSpawned, 0);
    assert.equal(d.peakActive, 0);
    // 首颗在初始化时安排 55–120 秒；这里页面加载+地图就绪已经消耗了若干秒，只断言尚未到点
    assert.ok(d.nextInSec > 0 && d.nextInSec <= 121, `剩余首颗间隔 ${d.nextInSec}s`);
  });

  await step('关闭开关：立即清空 active/queue/RAF/canvas，禁用期间不再生成', async () => {
    const before = await debug();
    assert.equal(before.running, true);
    await page.evaluate(() => window.__afterglow.meteor.setEnabled(false));
    await page.waitForTimeout(250);
    const off = await debug();
    assert.equal(off.enabled, false);
    assert.equal(off.running, false);
    assert.equal(off.active, 0);
    assert.equal(off.queued, 0);
    assert.equal(off.nextInSec, null);
    assert.equal(await canvasAlpha(), 0);
    assert.equal(await page.evaluate(() => document.querySelector('#meteor-layer').width > 0), true);
    await page.waitForTimeout(900);
    const still = await debug();
    assert.equal(still.totalSpawned, off.totalSpawned);
    assert.equal(still.running, false);
    await page.evaluate(() => window.__afterglow.meteor.setEnabled(true));
    await page.waitForTimeout(300);
    const on = await debug();
    assert.equal(on.enabled, true);
    assert.equal(on.running, true);
    assert.ok(on.nextInSec >= 54 && on.nextInSec <= 121);
  });

  await step('页面隐藏：取消 RAF、清空活动流星；恢复前台重新安静等待 55–120 秒', async () => {
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(350);
    const hidden = await debug();
    assert.equal(hidden.running, false);
    assert.equal(hidden.active, 0);
    assert.equal(hidden.queued, 0);
    assert.equal(hidden.nextInSec, null);
    assert.equal(await canvasAlpha(), 0);
    await page.waitForTimeout(500);
    assert.equal((await debug()).running, false);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(350);
    const resumed = await debug();
    assert.equal(resumed.running, true);
    assert.ok(resumed.nextInSec >= 54 && resumed.nextInSec <= 121, `恢复后间隔 ${resumed.nextInSec}s`);
    assert.equal(resumed.totalSpawned, 0, '后台期间不得补播流星');
  });

  await step('减少动态效果：系统偏好开启时完全禁用，恢复后重新启用', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForTimeout(350);
    const reduced = await debug();
    assert.equal(reduced.reducedMotion, true);
    assert.equal(reduced.running, false);
    assert.equal(reduced.active, 0);
    assert.equal(reduced.nextInSec, null);
    assert.equal(reduced.totalSpawned, 0);
    assert.equal(await canvasAlpha(), 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForTimeout(350);
    const normal = await debug();
    assert.equal(normal.reducedMotion, false);
    assert.equal(normal.running, true);
    assert.ok(normal.nextInSec >= 54 && normal.nextInSec <= 121);
  });

  await step('浅色主题：流星由独立开关控制，不再被主题强行关闭或重置排期', async () => {
    const before = await debug();
    await page.evaluate(() => window.__afterglow.theme.setMode('light'));
    await page.waitForTimeout(400);
    const light = await debug();
    assert.equal(light.surface, 'light');
    assert.equal(light.enabled, true);
    assert.equal(light.running, true, '浅色下仍按独立开关低频运行');
    assert.equal(light.active, 0);
    assert.ok(light.nextInSec >= 0 && light.nextInSec <= 121, `浅色剩余间隔 ${light.nextInSec}s`);
    assert.equal(light.totalSpawned, before.totalSpawned, '切主题不应触发补播');
    assert.equal(await canvasAlpha(), 0);
    // 浅色模式下关闭开关仍要立即停表清空
    await page.evaluate(() => window.__afterglow.meteor.setEnabled(false));
    await page.waitForTimeout(200);
    const lightOff = await debug();
    assert.equal(lightOff.running, false);
    assert.equal(lightOff.active, 0);
    assert.equal(lightOff.nextInSec, null);
    await page.evaluate(() => window.__afterglow.meteor.setEnabled(true));
    await page.evaluate(() => window.__afterglow.theme.setMode('dark'));
    await page.waitForTimeout(450);
    const dark = await debug();
    assert.equal(dark.surface, 'dark');
    assert.equal(dark.enabled, true);
    assert.equal(dark.running, true);
    assert.ok(dark.nextInSec >= 54 && dark.nextInSec <= 121);
  });

  await step('流星遮罩画布铺满视口且不拦截交互', async () => {
    const info = await page.evaluate(() => {
      const c = document.querySelector('#meteor-layer');
      const s = getComputedStyle(c);
      const r = c.getBoundingClientRect();
      return { pe: s.pointerEvents, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, z: s.zIndex };
    });
    assert.equal(info.pe, 'none');
    assert.ok(Math.abs(info.w - info.vw) < 2 && Math.abs(info.h - info.vh) < 2);
  });

  await step('流星测试期间无控制台错误与失败请求', async () => {
    assert.deepEqual(diag.errors, []);
    assert.deepEqual(diag.failed, []);
    assert.deepEqual(diag.badResponses, []);
  });
} catch (err) {
  if (!failed.some((f) => err.message.includes(f))) failed.push('meteor setup: ' + err.message);
  try { const pages = context?.pages() || []; if (pages.length) await saveTrace(context, ARTIFACTS, 'meteor-trace');
    await dumpFailure(ARTIFACTS, 'meteor-failure', pages[0], { stage: 'meteor' }); } catch { /* 忽略 */ }
  console.error('meteor e2e:', passed, 'passed,', failed.length, 'failed');
  await browser.close(); await server.close(); process.exit(1);
}
await browser.close(); await server.close();
console.log(`\nmeteor e2e: ${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);
