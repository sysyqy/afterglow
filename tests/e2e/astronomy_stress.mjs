/**
 * V5 月亮 / 星空 / 地球拖动旋转 + 缩放 2 分钟压力测试（真实浏览器交互）。
 * 用法：node tests/e2e/astronomy_stress.mjs [毫秒数，默认 120000]
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics, installMockRoutes } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(__dirname, 'artifacts', 'astronomy-stress');
fs.mkdirSync(ARTIFACTS, { recursive: true });
const durationMs = Number(process.argv[2] || process.env.ASTRONOMY_STRESS_MS || 120000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = await startServer();
const browser = await launchBrowser();
let context;
try {
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'America/Los_Angeles' });
  await context.addInitScript(() => {
    try {
      localStorage.removeItem('afterglow.theme-mode');
      localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'dark', baseStyle: 'satellite', quality: 'high', meteors: false }));
      window.__geo = { calls: 0 };
      Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: (ok, err) => { window.__geo.calls += 1; setTimeout(() => err?.({ code: 1 }), 30); } } });
    } catch { /* 忽略 */ }
  });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
  await installMockRoutes(page);
  await page.goto(server.url + '?lat=34.0522&lon=-118.2437', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => !!window.__afterglow?.starfield && !!window.__afterglow?.mapCtrl?.getDiagnostics?.().map?.ready && !!window.__afterglow?.getVm?.(), null, { timeout: 30000 });
  await page.evaluate(() => {
    const m = window.__afterglow.mapCtrl.map;
    window.__stressStyleLoads = 0;
    m.on('style.load', () => { window.__stressStyleLoads += 1; });
    window.__afterglow.starfield.setTime(new Date('2026-12-17T05:00:00Z'));
  });
  await page.waitForTimeout(900);
  const snap = () => page.evaluate(() => {
    const star = window.__afterglow.starfield.getDebugInfo();
    const mc = window.__afterglow.mapCtrl;
    const d = mc.getDiagnostics();
    const m = mc.map;
    return {
      t: Date.now(),
      frames: star.frames,
      lastDrawMs: star.lastDrawMs,
      webgl: star.webgl,
      visible: star.visible,
      layers: star.layers,
      dome: star.dome,
      moon: star.moon,
      sun: star.sun,
      zoom: +m.getZoom().toFixed(2),
      center: { lng: +m.getCenter().lng.toFixed(3), lat: +m.getCenter().lat.toFixed(3) },
      bearing: +m.getBearing().toFixed(2),
      mapReady: d.map.ready,
      errors: d.errors.slice(0, 5),
      styleLoads: window.__stressStyleLoads,
      globalBaseSetTilesCalls: d.globalBaseSetTilesCalls,
      baseSwitchEvents: d.baseSwitchEvents.length,
      globalSources: Object.fromEntries(Object.entries(m.getStyle().sources).filter(([, v]) => v.type === 'raster').map(([k, v]) => [k, v.tiles])),
    };
  });
  const initial = await snap();
  const styles = initial.globalSources;
  assert.equal(initial.webgl, true, '星空 WebGL 未初始化');
  assert.equal(initial.visible, true, '星空层不可见');
  assert.equal(initial.layers.moonBody, true, '月亮本体默认未开启');
  assert.equal(initial.layers.stars, true, '恒星默认未开启');
  assert.equal(initial.layers.milkyWay, true, '银河默认未开启');
  assert.equal(initial.moon.visible, true, `洛杉矶 2026-12-17T05:00Z 月亮应可见: ${JSON.stringify(initial.moon)}`);
  assert.ok(initial.moon.elevation > 25 && initial.moon.elevation < 45, `月亮高度异常: ${initial.moon.elevation}`);
  assert.ok(initial.moon.radius > 4, `月亮半径过小: ${initial.moon.radius}`);
  await page.screenshot({ path: path.join(ARTIFACTS, 'stress-start.png') });

  let seed = 0x51f15e;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const samples = [];
  const start = Date.now();
  let drags = 0, wheels = 0;
  let shotMid = false;
  while (Date.now() - start < durationMs) {
    // 真实鼠标拖动：在左侧地图可见区域来回旋转地球（不碰右侧面板与左上控件）
    const x1 = 180 + rnd() * 640;
    const y1 = 220 + rnd() * 430;
    const x2 = 180 + rnd() * 640;
    const y2 = 220 + rnd() * 430;
    await page.mouse.move(x1, y1);
    await page.mouse.down();
    await page.mouse.move(x2, y2, { steps: 14 });
    await page.mouse.up();
    drags += 1;
    // 真实滚轮缩放：在 2.0x–6.5x 之间来回，覆盖中高倍
    const s0 = await snap();
    if (s0.zoom > 5.6) {
      await page.mouse.move(620, 450);
      await page.mouse.wheel(0, 420);
    } else if (s0.zoom < 2.6) {
      await page.mouse.move(620, 450);
      await page.mouse.wheel(0, -420);
    } else {
      await page.mouse.move(620, 450);
      await page.mouse.wheel(0, rnd() < 0.5 ? -320 : 320);
    }
    wheels += 1;
    await sleep(420);
    const s = await snap();
    samples.push({
      t: +((s.t - start) / 1000).toFixed(1), frames: s.frames, lastDrawMs: s.lastDrawMs, zoom: s.zoom, center: s.center,
      moon: { visible: s.moon.visible, x: s.moon.x, y: s.moon.y, radius: s.moon.radius, elevation: s.moon.elevation, azimuth: s.moon.azimuth, theta: s.moon.theta, phase: s.moon.phase },
      mapReady: s.mapReady, errors: s.errors.length, styleLoads: s.styleLoads,
    });
    if (!shotMid && Date.now() - start > durationMs * 0.5) {
      shotMid = true;
      await page.screenshot({ path: path.join(ARTIFACTS, 'stress-mid.png') });
    }
    if (samples.length % 25 === 0) {
      fs.writeFileSync(path.join(ARTIFACTS, 'stress-progress.json'), JSON.stringify({ elapsedSec: samples.at(-1).t, drags, wheels, last: samples.at(-1), diagErrors: diag.errors.slice(0, 3) }, null, 2));
    }
  }
  const final = await snap();
  await page.screenshot({ path: path.join(ARTIFACTS, 'stress-end.png') });
  const elapsedSec = (Date.now() - start) / 1000;
  const visibleMoons = samples.filter((s) => s.moon.visible && s.moon.radius > 0);
  const moonXs = visibleMoons.map((s) => s.moon.x);
  const moonYs = visibleMoons.map((s) => s.moon.y);
  const thetas = visibleMoons.map((s) => s.moon.theta);
  const moonMoveSpan = Math.hypot(Math.max(...moonXs) - Math.min(...moonXs), Math.max(...moonYs) - Math.min(...moonYs));
  const thetaSpan = Math.max(...thetas) - Math.min(...thetas);
  const zooms = samples.map((s) => s.zoom);
  const framesDelta = final.frames - initial.frames;
  const avgDrawMs = samples.reduce((a, s) => a + (s.lastDrawMs || 0), 0) / Math.max(1, samples.length);
  const summary = {
    durationMs, elapsedSec: +elapsedSec.toFixed(1), drags, wheels, samples: samples.length,
    framesStart: initial.frames, framesEnd: final.frames, framesDelta,
    fpsAvg: +(framesDelta / elapsedSec).toFixed(2), avgDrawMs: +avgDrawMs.toFixed(2),
    zoomRange: [Math.min(...zooms), Math.max(...zooms)],
    moonVisibleSamples: visibleMoons.length, moonMoveSpanPx: +moonMoveSpan.toFixed(1), thetaSpanRad: +thetaSpan.toFixed(3),
    initialMoon: initial.moon, finalMoon: final.moon,
    diagErrors: diag.errors, failed: diag.failed, badResponses: diag.badResponses,
    mapErrors: final.errors, styleLoads: final.styleLoads,
    globalSourcesUnchanged: JSON.stringify(final.globalSources) === JSON.stringify(styles),
    globalBaseSetTilesCalls: final.globalBaseSetTilesCalls, baseSwitchEvents: final.baseSwitchEvents,
    samplesTail: samples.slice(-8),
  };
  fs.writeFileSync(path.join(ARTIFACTS, 'stress-2min.json'), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(ARTIFACTS, 'stress-samples.json'), JSON.stringify(samples, null, 2));
  console.log(JSON.stringify(summary, null, 2));

  assert.ok(drags >= 6 && wheels >= 6, `交互次数不足: drags=${drags} wheels=${wheels}`);
  assert.ok(zooms.some((z) => z >= 5) && zooms.some((z) => z <= 3), `滚轮缩放未覆盖高/低倍: ${JSON.stringify(summary.zoomRange)}`);
  assert.ok(visibleMoons.length >= Math.ceil(samples.length * 0.05), `月亮可见采样过少: ${visibleMoons.length}/${samples.length}`);
  assert.ok(moonMoveSpan > 12 || thetaSpan > 0.08, `拖动后月亮投影/亮边完全不动: span=${moonMoveSpan} theta=${thetaSpan}`);
  assert.ok(final.frames > initial.frames, '星空帧计数未推进');
  assert.ok(framesDelta / elapsedSec >= 4, `平均帧率过低: ${summary.fpsAvg} fps`);
  assert.equal(JSON.stringify(final.globalSources), JSON.stringify(styles), '拖动/缩放改动了全球底图 source URL');
  assert.equal(final.globalBaseSetTilesCalls, 0, '拖动/缩放重建了全球底图 source');
  assert.equal(final.baseSwitchEvents, 0, '拖动/缩放触发了底图切换');
  assert.ok(final.styleLoads <= 1, `拖动/缩放期间 style 被重建: ${final.styleLoads}`);
  assert.deepEqual(summary.mapErrors, [], `MapLibre 报错: ${JSON.stringify(summary.mapErrors)}`);
  assert.deepEqual(diag.errors, [], `控制台报错: ${JSON.stringify(diag.errors.slice(0, 3))}`);
  assert.deepEqual(diag.failed, [], `失败请求: ${JSON.stringify(diag.failed.slice(0, 3))}`);
  console.log('PASS  astronomy_stress (2min drag/zoom stress)');
  await browser.close();
  await server.close();
} catch (err) {
  console.error('FAIL astronomy_stress:', err.message);
  try { if (context) fs.writeFileSync(path.join(ARTIFACTS, 'stress-failure.json'), JSON.stringify({ error: err.message }, null, 2)); } catch { /* 忽略 */ }
  await browser.close();
  await server.close();
  process.exit(1);
}