import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics, installMockRoutes, dumpFailure, startTrace, saveTrace } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(__dirname, 'artifacts', 'moon-orientation');
fs.mkdirSync(ARTIFACTS, { recursive: true });

let passed = 0;
const failed = [];
async function step(name, fn) {
  try { await fn(); passed += 1; console.log(`PASS  ${name}`); }
  catch (err) { failed.push(name); console.error(`FAIL  ${name}: ${err.message}`); throw err; }
}

const normPi = (a) => {
  let x = a;
  while (x > Math.PI) x -= 2 * Math.PI;
  while (x < -Math.PI) x += 2 * Math.PI;
  return x;
};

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
  });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, { ignoreUrl: /\/favicon\.ico$/ });
  await installMockRoutes(page);
  await page.goto(server.url + '?lat=35.1616&lon=-116.3125', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map?.loaded?.() && window.__afterglow.getVm?.() && window.__afterglow.starfield?.getDebugInfo?.().frames > 0, null, { timeout: 45000 });
  await page.waitForTimeout(800);
  await page.click('#btn-collapse').catch(() => {});
  await page.waitForTimeout(300);

  async function setScene(iso, { bearing = 0, zoom = 2.2, wait = 380 } = {}) {
    await page.evaluate(({ iso, bearing, zoom }) => {
      const { mapCtrl, starfield } = window.__afterglow;
      mapCtrl.map.jumpTo({ center: [-116.3125, 35.1616], zoom, bearing, pitch: 0 });
      starfield.setTime(new Date(iso));
    }, { iso, bearing, zoom });
    await page.waitForTimeout(wait);
    return page.evaluate(() => {
      const d = window.__afterglow.starfield.getDebugInfo();
      const m = window.__afterglow.mapCtrl.map;
      return {
        moon: d.moon, sun: d.sun, dome: d.dome, cx: d.projCx, cy: d.projCy,
        moonLayerVis: m.getLayoutProperty('celestial-moon', 'visibility') || 'visible',
        sunLayerVis: m.getLayoutProperty('celestial-sun', 'visibility') || 'visible',
        mapMoonProj: m.project([-116.3125, 35.1616]),
        frames: d.frames, w: innerWidth, h: innerHeight,
      };
    });
  }

  await step('默认直达洛杉矶：月亮本体在天穹可见（上弦月、亮面朝太阳），不是地图上的月球下点', async () => {
    const r = await setScene('2026-12-17T05:00:00.000Z');
    fs.writeFileSync(path.join(ARTIFACTS, 'moon-visible.json'), JSON.stringify({ moon: r.moon, sun: r.sun, dome: r.dome, cx: r.cx, cy: r.cy }, null, 2));
    assert.equal(r.moon.visible, true, `月亮应可见: ${JSON.stringify(r.moon)}`);
    assert.equal(r.moon.reason, '');
    assert.ok(r.moon.elevation > 25 && r.moon.elevation < 40, `LA 当地 21:00 月亮高度角异常: ${r.moon.elevation}`);
    assert.ok(r.moon.azimuth > 230 && r.moon.azimuth < 260, `月亮方位应西南: ${r.moon.azimuth}`);
    assert.ok(r.moon.phase > 0.23 && r.moon.phase < 0.27, `应为上弦月阶段: ${r.moon.phase}`);
    assert.ok(r.moon.illumination > 0.44 && r.moon.illumination < 0.56, `照明比例异常: ${r.moon.illumination}`);
    assert.equal(r.moon.phaseName, '上弦月');
    assert.equal(r.moon.waxing, true);
    assert.ok(r.moon.radius >= 9 && r.moon.radius <= 28, `月面像素半径异常: ${r.moon.radius}`);
    assert.ok(r.moon.x > 0 && r.moon.x < r.w && r.moon.y > 0 && r.moon.y < r.h, `月亮出屏: (${r.moon.x},${r.moon.y})`);
    const distCenter = Math.hypot(r.moon.x - r.cx, r.moon.y - r.cy);
    assert.ok(distCenter > r.dome.rInner * 0.98, `月亮压在地球圆盘内: dist=${distCenter}, rInner=${r.dome.rInner}`);
    assert.notEqual(Math.round(r.moon.theta * 1000), 0, '月面亮边朝向 theta 不应恒为 0');
    // 月球下点标记：默认关闭；打开后是地图独立图层，不替代天空中的月亮本体
    assert.equal(r.moonLayerVis, 'none', '月球下点默认关闭');
    assert.equal(r.sunLayerVis, 'none');
    await page.evaluate(() => window.__afterglow.mapCtrl.setLayerPrefs({ sublunarPoint: true }));
    await page.waitForTimeout(300);
    const marker = await page.evaluate(() => {
      const m = window.__afterglow.mapCtrl.map;
      const src = m.getSource('celestial-moon-src');
      let raw = src?._data || src?.serialize?.()?.data;
      if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { /* 忽略 */ } }
      const feat = raw?.geojson?.features?.[0] || raw?.features?.[0] || null;
      const lonLat = feat?.geometry?.coordinates || null;
      const proj = lonLat ? m.project(lonLat) : null;
      return { vis: m.getLayoutProperty('celestial-moon', 'visibility') || 'visible', label: feat?.properties?.label || '', lonLat, proj };
    });
    assert.equal(marker.vis, 'visible');
    assert.ok(marker.label.includes('月球下点'), `标记文案应明确是下点: ${marker.label}`);
    assert.ok(marker.lonLat, '缺少月球下点坐标');
    assert.ok(marker.proj, '无法投影月球下点');
    const dToMarker = Math.hypot(r.moon.x - marker.proj.x, r.moon.y - marker.proj.y);
    assert.ok(dToMarker > 40, `天空月亮与地图月球下点重合，疑似把下点当月亮: ${dToMarker}`);
    // 标记在太平洋附近（西经/北纬）而月亮本体在本地可见天空
    assert.ok(marker.lonLat[0] < -100 || marker.lonLat[0] > 100, `月球下点经度应在远侧/太平洋附近: ${marker.lonLat}`);
    await page.evaluate(() => window.__afterglow.mapCtrl.setLayerPrefs({ sublunarPoint: false }));
    await page.screenshot({ path: path.join(ARTIFACTS, 'moon-visible.png') });
  });

  await step('四个已知 UTC 月相时刻：相位/照明/名称与天文年历相符', async () => {
    const cases = [
      ['2026-12-09T00:52:00.000Z', 0.0, 0.0, '新月', false],
      ['2026-12-17T05:43:00.000Z', 0.25, 0.5, '上弦月', true],
      ['2026-12-24T01:28:00.000Z', 0.5, 1.0, '满月', true],
      ['2026-12-30T18:59:00.000Z', 0.75, 0.5, '下弦月', false],
    ];
    const out = [];
    for (const [iso, expectPhase, expectIll, name, waxing] of cases) {
      const info = await page.evaluate((iso) => {
        const { starfield } = window.__afterglow;
        starfield.setTime(new Date(iso));
        return starfield.getMoon();
      }, iso);
      out.push({ iso, phase: info.phase, illumination: info.illumination, phaseName: info.phaseName, waxing: info.waxing, elongation: info.elongation, distanceKm: info.distanceKm });
      const circularDiff = Math.min(Math.abs(info.phase - expectPhase), 1 - Math.abs(info.phase - expectPhase));
      assert.ok(circularDiff < 0.012, `${iso} 相位 ${info.phase} 偏离 ${expectPhase}`);
      assert.ok(Math.abs(info.illumination - expectIll) < 0.025, `${iso} 照明 ${info.illumination} 偏离 ${expectIll}`);
      assert.equal(info.phaseName, name, `${iso} 月相名 ${info.phaseName} != ${name}`);
      assert.equal(info.waxing, waxing);
      assert.ok(info.distanceKm > 350000 && info.distanceKm < 410000, `${iso} 地月距离异常: ${info.distanceKm}`);
    }
    fs.writeFileSync(path.join(ARTIFACTS, 'moon-phases.json'), JSON.stringify(out, null, 2));
    // 恢复测试时刻
    await setScene('2026-12-17T05:00:00.000Z');
  });

  await step('相机旋转 0→360°：月亮绕地球中心连续旋转，亮面朝向随相机同步旋转且不翻面跳变', async () => {
    const rows = [];
    for (let b = 0; b <= 360; b += 45) {
      const bearing = b % 360;
      const r = await setScene('2026-12-17T05:00:00.000Z', { bearing, wait: 220 });
      const { moon, cx, cy } = r;
      assert.equal(moon.visible, true, `bearing=${bearing} 月亮不可见: ${JSON.stringify(moon)}`);
      rows.push({ bearing, x: moon.x, y: moon.y, theta: moon.theta, r: Math.hypot(moon.x - cx, moon.y - cy), visible: moon.visible });
    }
    fs.writeFileSync(path.join(ARTIFACTS, 'moon-rotation.json'), JSON.stringify(rows, null, 2));
    const r0 = rows[0].r;
    for (let i = 0; i < rows.length; i += 1) {
      assert.ok(Math.abs(rows[i].r - r0) < 1.2, `旋转后月亮半径漂移: ${rows[i].r} vs ${r0}`);
    }
    for (let i = 1; i < 8; i += 1) {
      const dTheta = normPi(rows[i].theta - rows[i - 1].theta);
      assert.ok(Math.abs(dTheta - Math.PI / 4) < 0.035, `bearing ${rows[i - 1].bearing}->${rows[i].bearing} 亮面角度变化不连续: ${(dTheta * 180 / Math.PI).toFixed(2)}°`);
    }
    const wrap = normPi(rows[8].theta - rows[0].theta);
    assert.ok(Math.abs(wrap) < 1e-3, `旋转 360° 后亮面角度未回到起点: ${wrap}`);
    assert.ok(Math.abs(rows[0].theta - (-1.8288)) < 0.12, `bearing=0 亮面朝向异常: ${rows[0].theta} (预期约 -1.83 rad 指向西南落日方向)`);
    // 拍两张不同朝向截图留档
    await setScene('2026-12-17T05:00:00.000Z', { bearing: 0, wait: 300 });
    await page.screenshot({ path: path.join(ARTIFACTS, 'moon-bearing-0.png') });
    await setScene('2026-12-17T05:00:00.000Z', { bearing: 120, wait: 300 });
    await page.screenshot({ path: path.join(ARTIFACTS, 'moon-bearing-120.png') });
  });

  await step('月亮位置随真实时间移动，日夜地平日落精确切换且无 NaN', async () => {
    const times = ['2026-12-17T01:00:00.000Z', '2026-12-17T05:00:00.000Z', '2026-12-17T07:30:00.000Z', '2026-12-17T12:00:00.000Z'];
    const rows = [];
    for (const iso of times) {
      const r = await setScene(iso, { bearing: 0, wait: 260 });
      rows.push({ iso, ...r.moon });
      assert.equal(Number.isFinite(r.moon.elevation), true);
      assert.equal(Number.isFinite(r.moon.azimuth), true);
      if (r.moon.elevation > 0.15) assert.equal(r.moon.visible, true, `${iso} 月亮在地平线上却未绘制: ${JSON.stringify(r.moon)}`);
      else assert.equal(r.moon.visible, false, `${iso} 月亮在地平线下却仍绘制`);
    }
    fs.writeFileSync(path.join(ARTIFACTS, 'moon-time-series.json'), JSON.stringify(rows, null, 2));
    assert.ok(rows[0].x > 0 && rows[1].x !== rows[0].x, '月亮屏幕位置不应固定');
    assert.equal(rows[rows.length - 1].visible, false, 'LA 04:00 月亮应落在地平线下');
    assert.equal(rows[rows.length - 1].reason, 'below-horizon');
  });

  await step('关闭月亮本体图层：只隐藏月亮本体，不隐藏恒星/太阳/参考线开关', async () => {
    await setScene('2026-12-17T05:00:00.000Z', { bearing: 0, wait: 260 });
    await page.evaluate(() => window.__afterglow.starfield.setLayers({ moonBody: false }));
    await page.waitForTimeout(300);
    const off = await page.evaluate(() => window.__afterglow.starfield.getDebugInfo());
    assert.equal(off.moon.visible, false);
    assert.equal(off.moon.reason, 'layer-off');
    assert.equal(off.layers.moonBody, false);
    assert.equal(off.layers.sunBody, true);
    assert.equal(off.layers.stars, true);
    await page.evaluate(() => window.__afterglow.starfield.setLayers({ moonBody: true }));
    await page.waitForTimeout(300);
    const on = await page.evaluate(() => window.__afterglow.starfield.getDebugInfo());
    assert.equal(on.moon.visible, true);
  });

  await step('月亮测试期间无控制台错误、失败请求或 MapLibre source 错误', async () => {
    assert.deepEqual(diag.errors, []);
    assert.deepEqual(diag.failed, []);
    assert.deepEqual(diag.badResponses, []);
    const errs = await page.evaluate(() => window.__afterglow.mapCtrl.getDiagnostics().errors);
    assert.deepEqual(errs, []);
  });
} catch (err) {
  if (!failed.some((f) => err.message.includes(f))) failed.push('moon setup: ' + err.message);
  try { const pages = context?.pages() || []; if (pages.length) await saveTrace(context, ARTIFACTS, 'moon-trace');
    await dumpFailure(ARTIFACTS, 'moon-failure', pages[0], { stage: 'moon' }); } catch { /* 忽略 */ }
  console.error('moon-orientation e2e:', passed, 'passed,', failed.length, 'failed');
  await browser.close(); await server.close(); process.exit(1);
}
await browser.close(); await server.close();
console.log(`\nmoon-orientation e2e: ${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);