/**
 * 流星真实浏览器长测。默认 10 分钟；CI 不跑此脚本，验收时手动执行并记录产物。
 * 用法：node tests/e2e/meteor_long.mjs [毫秒数]
 */
import fs from 'node:fs';
import path from 'node:path';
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
    localStorage.setItem('afterglow.theme-mode', 'dark');
    localStorage.setItem('afterglow.settings.v1', JSON.stringify({ baseStyle: 'satellite', quality: 'high', meteors: true, showLabels: true, showBoundaries: true, showCelestial: false }));
  } catch { /* 忽略 */ }
});
const page = await context.newPage();
const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
const stats = await installMockRoutes(page);
await page.goto(server.url + '?lat=23.1291&lon=113.2644&meteor_long=1', { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForFunction(() => !!window.__afterglow?.meteor && !!window.__afterglow?.mapCtrl?.map?.loaded?.(), null, { timeout: 45000 });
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
console.log(JSON.stringify(result, null, 2));
await browser.close();
await server.close();
