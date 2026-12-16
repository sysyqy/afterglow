import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..', 'web');
const FIXTURES = path.join(__dirname, 'fixtures');
const require = createRequire(import.meta.url);
export const { chromium } = require('playwright');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

/** 启动测试用静态服务器（临时端口）。 */
export function startServer() {
  const server = http.createServer((req, res) => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); }
    catch { res.writeHead(400); return res.end('bad request'); }
    if (pathname.endsWith('/')) pathname += 'index.html';
    const filePath = path.resolve(ROOT, '.' + pathname);
    if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
      res.writeHead(403); return res.end('forbidden');
    }
    fs.stat(filePath, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('not found');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(filePath).pipe(res);
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}/`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

export async function launchBrowser() {
  return chromium.launch({
    headless: true,
    args: ['--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-dev-shm-usage'],
  });
}

export function attachDiagnostics(page, { ignoreUrl = null } = {}) {
  const errors = [];
  const failed = [];
  const badResponses = [];
  page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  page.on('requestfailed', (r) => {
    const u = r.url();
    if (ignoreUrl && ignoreUrl.test(u)) return;
    const t = r.failure()?.errorText || '';
    if (t === 'net::ERR_ABORTED') return;
    failed.push(`${u.slice(0, 180)} :: ${t}`);
  });
  page.on('response', (r) => {
    const u = r.url();
    if (ignoreUrl && ignoreUrl.test(u)) return;
    if (r.status() >= 400) badResponses.push(`${r.status()} ${u.slice(0, 180)}`);
  });
  return { errors, failed, badResponses };
}

export async function startTrace(context) {
  try { await context.tracing.start({ screenshots: true, snapshots: true, sources: false }); } catch { /* 忽略 */ }
}

export async function saveTrace(context, outDir, name) {
  try {
    fs.mkdirSync(outDir, { recursive: true });
    await context.tracing.stop({ path: path.join(outDir, `${name}.zip`) });
  } catch { /* 忽略 */ }
}

export async function dumpFailure(outDir, name, page, diag) {
  fs.mkdirSync(outDir, { recursive: true });
  try { await page.screenshot({ path: path.join(outDir, `${name}.png`), fullPage: false }); } catch { /* 忽略 */ }
  try {
    const info = await page.evaluate(() => ({
      title: document.title, url: location.href,
      surface: document.documentElement.dataset.surface,
      panelText: document.querySelector('#panel')?.innerText?.slice(0, 1000),
    }));
    fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify({ diagnostic: diag, page: info }, null, 2));
  } catch { /* 忽略 */ }
}

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function dateShift(baseDate, currentDate) {
  const a = Date.parse(baseDate + 'T00:00:00Z');
  const b = Date.parse(currentDate + 'T00:00:00Z');
  return Math.round((b - a) / 86400e3);
}
function shiftTimeString(s, deltaDays) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(.*)$/.exec(s);
  if (!m) return s;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + deltaDays));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}${m[4]}`;
}
function shiftTimes(obj, deltaDays) {
  const clone = structuredClone(obj);
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    for (const k of Object.keys(node)) {
      if (k === 'time' && Array.isArray(node[k])) node[k] = node[k].map((x) => typeof x === 'string' ? shiftTimeString(x, deltaDays) : x);
      else if ((k === 'time' || k === 'current') && typeof node[k] === 'string') node[k] = shiftTimeString(node[k], deltaDays);
      else if (k === 'current' && node[k] && typeof node[k] === 'object') walk(node[k]);
      else if (typeof node[k] === 'object') walk(node[k]);
    }
  };
  walk(clone);
  return clone;
}
function localDateIn(timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

/**
 * 可控外部服务 mock：天气/反查/矢量/栅格瓦片全部本地回放，测试不依赖外网。
 * 返回 stats 供断言请求发生与缓存刷新。
 */
export async function installMockRoutes(page, { overrides = {} } = {}) {
  const siteRaw = fixture('forecast-site.json');
  const rayRaw = fixture('forecast-ray.json');
  const airRaw = fixture('air-quality.json');
  const revRaw = fixture('reverse.json');
  const searchRaw = fixture('search.json');
  const stats = { forecast: 0, ray: 0, air: 0, elevation: 0, reverse: 0, search: 0 };
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    const urlObj = new URL(url);
    try {
      if (urlObj.hostname === 'api.open-meteo.com' && urlObj.pathname === '/v1/forecast') {
        const latParam = urlObj.searchParams.get('latitude') || '';
        if (latParam.includes(',')) {
          const n = latParam.split(',').length;
          stats.ray += 1;
          const delta = dateShift('2026-12-16', new Date().toISOString().slice(0, 10));
          const item = shiftTimes(rayRaw, delta);
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(Array.from({ length: n }, () => item)) });
        }
        stats.forecast += 1;
        const delta = dateShift('2026-12-17', localDateIn('Asia/Shanghai'));
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(shiftTimes(siteRaw, delta)) });
      }
      if (urlObj.hostname === 'air-quality-api.open-meteo.com') {
        stats.air += 1;
        const delta = dateShift('2026-12-16', new Date().toISOString().slice(0, 10));
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(shiftTimes(airRaw, delta)) });
      }
      if (urlObj.hostname === 'api.open-meteo.com' && urlObj.pathname === '/v1/elevation') {
        stats.elevation += 1;
        const n = (urlObj.searchParams.get('latitude') || '').split(',').length;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ elevation: Array(n).fill(18) }) });
      }
      if (urlObj.hostname === 'nominatim.openstreetmap.org' && urlObj.pathname === '/reverse') {
        stats.reverse += 1;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(revRaw) });
      }
      if (urlObj.hostname === 'nominatim.openstreetmap.org' && urlObj.pathname === '/search') {
        stats.search += 1;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(searchRaw) });
      }
      if (urlObj.hostname === 'photon.komoot.io') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ features: [] }) });
      }
      if (urlObj.hostname === 'api.bigdatacloud.net') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ city: '越秀区' }) });
      }
      if (urlObj.hostname === 'server.arcgisonline.com' || urlObj.hostname === 'basemaps.cartocdn.com') {
        return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 });
      }
      if (urlObj.hostname === 'gibs.earthdata.nasa.gov') {
        return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 });
      }
      if (urlObj.hostname === 'tiles.openfreemap.org' && urlObj.pathname === '/planet') {
        return route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({
            tilejson: '3.0.0', tiles: ['https://tiles.openfreemap.org/planet/{z}/{x}/{y}'],
            minzoom: 0, maxzoom: 14,
            vector_layers: [{ id: 'boundary', fields: {} }, { id: 'place', fields: {} }],
          }),
        });
      }
      if (urlObj.hostname === 'tiles.openfreemap.org' && urlObj.pathname.startsWith('/planet/')) {
        return route.fulfill({ status: 200, contentType: 'application/x-protobuf', body: Buffer.alloc(0) });
      }
      if (urlObj.hostname === 'tiles.openfreemap.org' && urlObj.pathname.startsWith('/fonts/')) {
        return route.fulfill({ status: 200, contentType: 'application/x-protobuf', body: Buffer.alloc(0) });
      }
    } catch (err) {
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: String(err) }) });
    }
    if (overrides.handler) {
      const done = await overrides.handler(route, url, stats);
      if (done) return;
    }
    if (urlObj.hostname === '127.0.0.1' || urlObj.hostname === 'localhost') return route.continue();
    return route.abort();
  });
  return stats;
}

export function readFixture(name) { return fixture(name); }