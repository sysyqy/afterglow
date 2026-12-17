import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics, installMockRoutes, dumpFailure, startTrace, saveTrace } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(__dirname, 'artifacts', 'map');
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
      localStorage.setItem('afterglow.settings.v1', JSON.stringify({ baseStyle: 'satellite', quality: 'high', meteors: false, showLabels: true, showBoundaries: true, showCelestial: true }));
    } catch { /* 忽略 */ }
  });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
  const stats = await installMockRoutes(page);
  await page.goto(server.url + '?lat=23.1291&lon=113.2644', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map && window.__afterglow.mapCtrl.map.loaded?.(), null, { timeout: 45000 });
  await page.waitForTimeout(1200);

  await step('V5 瓦片源拆分：三套稳定全球底图 + 本地兜底 + 独立南北极 overlay', async () => {
    const info = await page.evaluate(() => {
      const m = window.__afterglow.mapCtrl.map;
      const st = m.getStyle();
      const rasterSources = Object.entries(st.sources).filter(([, v]) => v.type === 'raster').map(([k, v]) => ({ id: k, tiles: v.tiles, minzoom: v.minzoom, maxzoom: v.maxzoom }));
      return {
        rasterSources,
        sources: Object.keys(st.sources),
        layers: st.layers.map((l) => ({ id: l.id, type: l.type, source: l.source, visibility: l.layout?.visibility || 'visible' })),
        polarDom: !!document.querySelector('.polar-cap-overlay, #polar-cap-overlay, canvas.polar'),
        diag: window.__afterglow.mapCtrl.getDiagnostics(),
      };
    });
    const byId = Object.fromEntries(info.rasterSources.map((r) => [r.id, r]));
    for (const id of ['earth-fallback', 'satellite-imagery', 'base-dark-source', 'base-terrain-source', 'polar-overlay-north-source', 'polar-overlay-south-source']) {
      assert.ok(byId[id], `缺少 raster source: ${id}`);
    }
    // 普通全球底图 URL 必须稳定：不得带太阳参数/时间戳 query
    for (const id of ['satellite-imagery', 'base-dark-source', 'base-terrain-source']) {
      const u = byId[id].tiles[0];
      assert.match(u, /^https:\/\/server\.arcgisonline\.com\//);
      assert.ok(!/[?&](d|l|t|ts|time)=/.test(u), `${id} 全球底图 URL 含动态参数: ${u}`);
    }
    assert.match(byId['earth-fallback'].tiles[0], /^aglocal-earth:\/\/tile\/\{z\}\/\{x\}\/\{y\}$/);
    for (const id of ['polar-overlay-north-source', 'polar-overlay-south-source']) {
      assert.match(byId[id].tiles[0], /^agpolar-sat:\/\/overlay\/\{z\}\/\{x\}\/\{y\}\?d=-?\d+&l=\d+$/);
    }
    assert.ok(!info.sources.some((s) => /globe|marble|polar-cap/i.test(s)));
    assert.equal(info.polarDom, false);
    const layerMap = Object.fromEntries(info.layers.map((l) => [l.id, l]));
    assert.equal(layerMap['earth-fallback'].type, 'raster');
    assert.equal(layerMap['satellite-imagery'].type, 'raster');
    assert.equal(layerMap['base-dark'].visibility, 'none');
    assert.equal(layerMap['base-terrain'].visibility, 'none');
    assert.ok(!/globe-imagery/.test(info.layers.map((l) => l.id).join(',')));
    assert.equal(info.diag.globalBaseSetTilesCalls, 0);
  });

  await step('行政边界单源：国界/省界同用 openmaptiles boundary source-layer', async () => {
    const info = await page.evaluate(() => {
      const st = window.__afterglow.mapCtrl.map.getStyle();
      return {
        vectorSources: Object.entries(st.sources).filter(([, v]) => v.type === 'vector').map(([k]) => k),
        boundaryLayers: st.layers.filter((l) => l.id.startsWith('boundary')).map((l) => ({ id: l.id, source: l.source, sourceLayer: l['source-layer'], minzoom: l.minzoom })),
      };
    });
    assert.deepEqual(info.vectorSources, ['openmaptiles']);
    assert.equal(info.boundaryLayers.length, 2);
    for (const l of info.boundaryLayers) {
      assert.equal(l.source, 'openmaptiles');
      assert.equal(l.sourceLayer, 'boundary');
    }
    assert.deepEqual(info.boundaryLayers.map((l) => l.id), ['boundary-country', 'boundary-province']);
  });

  await step('底图风格切换：只切图层可见性与极区 overlay，全球底图 source URL 恒定', async () => {
    const before = await page.evaluate(() => window.__afterglow.mapCtrl.map.getStyle().sources);
    for (const kind of ['dark', 'terrain', 'satellite']) {
      const res = await page.evaluate(async (k) => {
        const mc = window.__afterglow.mapCtrl;
        mc.setBaseStyle(k);
        await new Promise((r) => setTimeout(r, 650));
        const m = mc.map;
        const st = m.getStyle();
        return {
          base: mc.getBaseStyle(),
          sources: st.sources,
          visibility: Object.fromEntries(['satellite-imagery', 'base-dark', 'base-terrain'].map((id) => [id, m.getLayoutProperty(id, 'visibility') || 'visible'])),
          polarNorth: m.getSource('polar-overlay-north-source')?.tiles?.[0],
          diag: mc.getDiagnostics(),
        };
      }, kind);
      assert.equal(res.base, kind);
      for (const id of ['satellite-imagery', 'base-dark-source', 'base-terrain-source', 'earth-fallback']) {
        assert.deepEqual(res.sources[id].tiles, before[id].tiles, `${kind} 切换后全球底图 tiles 变化: ${id}`);
      }
      const short = kind === 'satellite' ? 'sat' : kind;
      assert.match(res.polarNorth, new RegExp(`^agpolar-${short}://overlay/\\{z\\}/\\{x\\}/\\{y\\}\\?d=-?\\d+&l=\\d+$`));
      const activeLayer = kind === 'satellite' ? 'satellite-imagery' : `base-${kind}`;
      assert.equal(res.visibility[activeLayer], 'visible');
      assert.equal(res.diag.globalBaseSetTilesCalls, 0);
    }
  });

  await step('缩放阈值前后无底图切换：4.34→4.36 影像层与瓦片源保持不变', async () => {
    const snap = async (zoom) => page.evaluate((z) => {
      const m = window.__afterglow.mapCtrl.map;
      m.jumpTo({ center: [113.2644, 23.1291], zoom: z, bearing: 0, pitch: 0 });
      const st = m.getStyle();
      const layer = st.layers.find((l) => l.id === 'satellite-imagery');
      return {
        zoom: +m.getZoom().toFixed(2),
        layerVisible: layer.layout?.visibility || 'visible',
        tiles: m.getSource('satellite-imagery')?.tiles,
        rasterIds: st.layers.filter((l) => l.type === 'raster').map((l) => l.id),
        proj: m.getProjection?.()?.type || m.getProjection?.()?.name || m.getProjection?.(),
      };
    }, zoom);
    const a = await snap(4.34);
    const b = await snap(4.36);
    assert.equal(a.layerVisible, 'visible');
    assert.equal(b.layerVisible, 'visible');
    assert.deepEqual(a.tiles, b.tiles);
    assert.deepEqual(a.rasterIds, b.rasterIds);
    assert.equal(a.proj, 'globe');
  });

  await step('地图控制点：多区域多缩放 project/unproject 往返误差 < 0.002°', async () => {
    const views = [
      ['广州 z2.2', 113.2644, 23.1291, 2.2],
      ['广州 z4.34', 113.2644, 23.1291, 4.34],
      ['广州 z4.36', 113.2644, 23.1291, 4.36],
      ['广州 z5.5', 113.2644, 23.1291, 5.5],
      ['广州 z6.5', 113.2644, 23.1291, 6.5],
      ['上海 z5.2', 121.4737, 31.2304, 5.2],
      ['东京 z4.3', 139.6917, 35.6895, 4.3],
      ['东京 z5.6', 139.6917, 35.6895, 5.6],
      ['巴黎 z5.4', 2.3522, 48.8566, 5.4],
      ['纽约 z5.4', -74.006, 40.7128, 5.4],
      ['日期线 z3.5', 179.5, 0, 3.5],
      ['北极 z2.2', 10, 78, 2.2],
      ['南极 z2.2', 0, -75, 2.2],
      ['广州 z11', 113.2644, 23.1291, 11],
    ];
    const results = await page.evaluate((views) => {
      const m = window.__afterglow.mapCtrl.map;
      return views.map(([name, lon, lat, zoom]) => {
        m.jumpTo({ center: [lon, lat], zoom, bearing: 0, pitch: 0 });
        const p = m.project([lon, lat]);
        const c = m.getCenter();
        const centerScreen = m.project([c.lng, c.lat]);
        const back = m.unproject(p);
        // 相邻控制点（距中心约 1°）的往返
        const lon2 = ((lon + 1 + 540) % 360) - 180;
        const lat2 = Math.max(-80, Math.min(80, lat + (lat > 0 ? -1 : 1)));
        const p2 = m.project([lon2, lat2]);
        const b2 = m.unproject(p2);
        return {
          name, zoom: +m.getZoom().toFixed(3), center: [c.lng, c.lat],
          projectX: p.x, projectY: p.y,
          dLon: Math.abs(back.lng - lon), dLat: Math.abs(back.lat - lat),
          dLon2: Math.abs(b2.lng - lon2), dLat2: Math.abs(b2.lat - lat2),
          centerX: centerScreen.x, centerY: centerScreen.y,
        };
      });
    }, views);
    fs.writeFileSync(path.join(ARTIFACTS, 'control-points.json'), JSON.stringify({ stats, results }, null, 2));
    for (const r of results) {
      assert.ok(r.dLon < 0.002 && r.dLat < 0.002, `${r.name} 往返误差 ${r.dLon}/${r.dLat}`);
      assert.ok(r.dLon2 < 0.002 && r.dLat2 < 0.002, `${r.name} 邻点误差 ${r.dLon2}/${r.dLat2}`);
      assert.ok(Math.abs(r.projectX - r.centerX) < 0.1 && Math.abs(r.projectY - r.centerY) < 0.1, `${r.name} 控制点投影 (${r.projectX},${r.projectY}) 与地图中心像素 (${r.centerX},${r.centerY}) 不一致`);
      assert.ok(r.centerX > 0 && r.centerX < 1280 && Math.abs(r.centerY - 400) < 1.5, `${r.name} 地图相机中心像素异常 (${r.centerX},${r.centerY})`);
    }
  });

  await step('地图运行期无控制台错误与失败请求', async () => {
    assert.deepEqual(diag.errors, []);
    assert.deepEqual(diag.failed, []);
    assert.deepEqual(diag.badResponses, []);
  });
} catch (err) {
  if (!failed.some((f) => err.message.includes(f) || f.includes(err.message))) failed.push('map setup: ' + err.message);
  try {
    const pages = context?.pages() || [];
    if (pages.length) await saveTrace(context, ARTIFACTS, 'map-trace');
    await dumpFailure(ARTIFACTS, 'map-failure', pages[0], { stage: 'map' });
  } catch { /* 忽略 */ }
  console.error('map e2e:', passed, 'passed,', failed.length, 'failed');
  await browser.close();
  await server.close();
  process.exit(1);
}
await browser.close();
await server.close();
console.log(`\nmap e2e: ${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);


