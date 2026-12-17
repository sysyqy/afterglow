/**
 * 流星真实浏览器长测。默认 10 分钟；CI 不跑此脚本，验收时手动执行并记录产物。
 * 用法：node tests/e2e/meteor_long.mjs [毫秒数]
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics, installMockRoutes } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, 'artifacts', 'meteor', 'long.json');
fs.mkdirSync(path.dirname(OUT), { recursive: true });
const durationMs = Number(process.argv[2] || process.env.METEOR_LONG_MS || 600000);

const server = await startServer();
const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
await context.addInitScript(() => {
  try {
    localStorage.removeItem('afterglow.theme-mode');
    localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'dark', baseStyle: 'satellite', quality: 'high', meteors: true, showLabels: true, showBoundaries: true, showProvinceBoundaries: true }));
  } catch { /* 忽略 */ }
});
const page = await context.newPage();
const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
const stats = await installMockRoutes(page);
await page.goto(server.url + '?lat=23.1291&lon=113.2644&meteor_long=1', { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForFunction(() => !!window.__afterglow?.meteor && window.__afterglow?.mapCtrl?.getDiagnostics?.().map?.ready === true && !!window.__afterglow?.getVm?.(), null, { timeout: 45000 });
await page.waitForTimeout(800);
const start = Date.now();
let maxActive = 0;
let lastTotal = 0;
let lastPeak = 0;
const events = [];
const samples = [];
while (Date.now() - start < durationMs) {
  const d = await page.evaluate(() => window.__afterglow.meteor.getDebugInfo());
  const t = +( (Date.now() - start) / 1000 ).toFixed(1);
  if (d.active > maxActive) maxActive = d.active;
  if (d.totalSpawned !== lastTotal || d.peakActive !== lastPeak) {
    events.push({ t, total: d.totalSpawned, active: d.active, peak: d.peakActive, nextInSec: d.nextInSec, clusters: d.clusters, queued: d.queued });
    if (d.totalSpawned > lastTotal) {
      try { await page.screenshot({ path: path.join(__dirname, 'artifacts', 'meteor', `long-spawn-${d.totalSpawned}.png`) }); } catch { /* 忽略 */ }
    }
    lastTotal = d.totalSpawned;
    lastPeak = d.peakActive;
  }
  samples.push({ t, active: d.active, peak: d.peakActive, total: d.totalSpawned, nextInSec: d.nextInSec });
  if (samples.length % 80 === 0) {
    fs.writeFileSync(OUT, JSON.stringify({ running: true, elapsedSec: t, durationMs, maxActive, total: d.totalSpawned, peakActive: d.peakActive, clusters: d.clusters, events, sampleCount: samples.length, errors: diag.errors }, null, 2));
  }
  await page.waitForTimeout(250);
}
const end = await page.evaluate(() => window.__afterglow.meteor.getDebugInfo());
const result = {
  durationMs, elapsedSec: Math.round((Date.now() - start) / 1000), maxActive,
  total: end.totalSpawned, peakActive: end.peakActive, clusters: end.clusters,
  events, sampleCount: samples.length, finalDebug: end,
  errors: diag.errors, failed: diag.failed, badResponses: diag.badResponses,
};
fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
const mins = durationMs / 60e3;
const checks = {
  errors: diag.errors.length === 0,
  failed: diag.failed.length === 0,
  badResponses: diag.badResponses.length === 0,
  running: end.running === true,
  maxActive: maxActive <= 1 && (end.peakActive ?? 0) <= 1,
  spawnedWithinExpected: end.totalSpawned <= Math.ceil(mins / 4) + 3,
  nextGapBound: end.nextInSec == null || (end.nextInSec >= 0 && end.nextInSec <= Math.ceil(52 * 60) + 2),
};
console.log(JSON.stringify({ ...result, checks }, null, 2));
await browser.close();
await server.close();
const failedChecks = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
assert.deepEqual(failedChecks, [], `长时流星检查失败: ${failedChecks.join(', ')}`);
