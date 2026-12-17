/**
 * 真实网络烟雾测试（不接受任何网络 mock）：
 * - 本地静态服务器加载 web/，或 AFTERGLOW_URL 指向线上页面；
 * - 真实请求 Open-Meteo 天气/光路 + Esri/OpenFreeMap 瓦片；
 * - 记录 HTTP 状态、地图诊断、页面文案并保存截图。
 * 用法：node e2e/real-network-smoke.mjs [--url=...]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, 'artifacts', 'real-network');
fs.mkdirSync(OUT, { recursive: true });
const argUrl = process.argv.find((a) => a.startsWith('--url='));
const targetUrl = argUrl ? argUrl.slice(6) : process.env.AFTERGLOW_URL || '';

const local = targetUrl ? null : await startServer();
const base = targetUrl || local.url;
const browser = await launchBrowser();
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1,
  colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
});
await ctx.addInitScript(() => {
  try { localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'dark', baseStyle: 'satellite', quality: 'high', meteors: true, homeCity: null, lastCity: null })); } catch { /* 忽略 */ }
});
const page = await ctx.newPage();
const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
const net = { openMeteo: [], esri: [], openFreeMap: [] };
const record = (r, bucket) => {
  try {
    const u = new URL(r.url());
    if (!bucket || bucket.includes(u.hostname)) {
      return { url: u.href.slice(0, 180), status: r.status(), ct: r.headers()['content-type'] || '' };
    }
  } catch { /* 忽略 */ }
  return null;
};
page.on('response', (r) => {
  const u0 = r.url();
  if (/api\.open-meteo\.com|air-quality-api\.open-meteo\.com/.test(u0)) net.openMeteo.push({ url: u0.slice(0, 160), status: r.status() });
  if (/server\.arcgisonline\.com/.test(u0)) net.esri.push(r.status());
  if (/tiles\.openfreemap\.org/.test(u0)) net.openFreeMap.push(r.status());
});

let result = null; let error = null;
try {
  const url = base + (base.includes('?') ? '&' : '?') + 'lat=23.1291&lon=113.2644';
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => {
    const mc = window.__afterglow?.mapCtrl;
    const d = mc?.getDiagnostics?.();
    return !!window.__afterglow?.getVm?.()
      && document.querySelectorAll('#slots .slot').length === 4
      && !document.querySelector('.loading-note.is-slots')
      && d?.map?.ready === true
      && d?.sourceLoaded?.['satellite-imagery'] === true;
  }, null, { timeout: 45000 });
  // 等天气面板文本稳定（真实 Open-Meteo 返回）
  await page.waitForFunction(() => {
    const vals = [...document.querySelectorAll('#weather-overview .weather-cell-value')].map((e) => e.textContent.trim());
    return vals.length > 0 && vals.every((v) => v && v !== '加载中' && v !== '—');
  }, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const info = await page.evaluate(() => {
    const mc = window.__afterglow.mapCtrl;
    const d = mc.getDiagnostics();
    return {
      title: document.title,
      href: location.href,
      place: document.querySelector('#place-name')?.textContent?.trim(),
      clock: document.querySelector('#place-clock')?.textContent?.trim(),
      timeZone: window.__afterglow.getVm?.()?.timeZone,
      slots: [...document.querySelectorAll('#slots .slot')].map((el) => el.innerText.replace(/\s+/g, ' ').trim().slice(0, 100)),
      weather: [...document.querySelectorAll('#weather-overview .weather-cell-value')].map((e) => e.textContent.trim()),
      summary: document.querySelector('#summary-title')?.textContent?.trim() || document.querySelector('.summary-title')?.textContent?.trim(),
      map: d.map, baseStyle: d.baseStyle, errors: d.errors,
      sourceLoaded: d.sourceLoaded,
      tileStats: { esri: { n: 0, ok: 0 }, openFreeMap: { n: 0, ok: 0 } },
      tileLayers: ['satellite-imagery', 'earth-fallback', 'night-shading', 'base-dark', 'base-terrain'].map((id) => ({ id, vis: mc.map.getLayoutProperty(id, 'visibility') || 'visible' })),
      version: document.querySelector('script[type="module"]')?.getAttribute('src') || '',
    };
  });
  info.tileStats.esri = { n: net.esri.length, ok: net.esri.filter((s) => s === 200 || s === 206).length, statuses: [...new Set(net.esri)] };
  info.tileStats.openFreeMap = { n: net.openFreeMap.length, ok: net.openFreeMap.filter((s) => s === 200).length, statuses: [...new Set(net.openFreeMap)] };
  const shot = path.join(OUT, 'real-network-home.jpg');
  await page.screenshot({ path: shot, type: 'jpeg', quality: 82 });
  result = {
    target: base, testedAt: new Date().toISOString(), elapsedMs: Date.now() - t0,
    screenshot: path.relative(path.resolve(__dirname, '..', '..'), shot).replaceAll('\\', '/'),
    info,
    network: {
      openMeteo: { n: net.openMeteo.length, ok: net.openMeteo.filter((x) => x.status === 200).length, statuses: [...new Set(net.openMeteo.map((x) => x.status))] },
      esri: info.tileStats.esri, openFreeMap: info.tileStats.openFreeMap,
    },
    diagnostics: diag,
  };
  fs.writeFileSync(path.join(OUT, 'smoke.json'), JSON.stringify(result, null, 2));
} catch (err) {
  error = String(err?.stack || err);
  try { await page.screenshot({ path: path.join(OUT, 'real-network-failure.jpg'), type: 'jpeg', quality: 82 }); } catch { /* 忽略 */ }
  fs.writeFileSync(path.join(OUT, 'failure.json'), JSON.stringify({ target: base, error, diagnostics: diag }, null, 2));
} finally {
  await browser.close();
  if (local) await local.close();
}
if (error) { console.error('FAIL', error); process.exit(1); }
const ok = result.network.openMeteo.ok >= 1 && result.info.weather.length > 0
  && result.network.esri.ok >= 3 && result.diagnostics.errors.length === 0
  && result.diagnostics.failed.length === 0 && result.diagnostics.badResponses.length === 0;
console.log(JSON.stringify({
  target: result.target, elapsedMs: result.elapsedMs,
  place: result.info.place, weather: result.info.weather, slots: result.info.slots.length,
  network: result.network,
  errors: result.diagnostics.errors, failed: result.diagnostics.failed, badResponses: result.diagnostics.badResponses,
  screenshot: result.screenshot, ok,
}, null, 2));
if (!ok) process.exit(1);
