import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startServer, launchBrowser, attachDiagnostics, installMockRoutes, dumpFailure, startTrace, saveTrace } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(__dirname, 'artifacts', 'astronomy-layers');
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

  const readState = () => page.evaluate(() => {
    const { mapCtrl, starfield, settings } = window.__afterglow;
    const m = mapCtrl.map;
    const vis = (id) => m.getLayoutProperty(id, 'visibility') || 'visible';
    const srcData = (id) => {
      const src = m.getSource(id);
      let raw = src?._data || src?.serialize?.()?.data;
      if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { /* 忽略 */ } }
      return raw?.geojson || raw || null;
    };
    const equator = srcData('geographic-equator-source');
    const sunSrc = srcData('celestial-sun-src');
    const moonSrc = srcData('celestial-moon-src');
    const sd = starfield.getDebugInfo();
    return {
      settings: settings.getAll(),
      mapVisibility: {
        geographicEquator: vis('geographic-equator'),
        subsolar: vis('celestial-sun'),
        sublunar: vis('celestial-moon'),
        boundaries: vis('boundary-country'),
        labels: vis('label-country'),
      },
      equatorGeometry: equator?.features?.[0]?.geometry || equator?.geometry || null,
      subsolarFeature: (sunSrc?.features || [])[0] || null,
      sublunarFeature: (moonSrc?.features || [])[0] || null,
      starLayers: sd.layers,
      starMoon: sd.moon,
      starSun: sd.sun,
      starFrames: sd.frames,
      diag: mapCtrl.getDiagnostics(),
      styleLoads: window.__v5StyleLoads || 0,
      sourceDiag: mapCtrl.map.getStyle().sources,
    };
  });

  const clickToggle = async (key, openReference = false) => {
    if (openReference) {
      await page.evaluate(() => {
        const d = document.querySelector('#set-group-reference');
        if (d && !d.open) d.open = true;
      });
      await page.waitForTimeout(100);
    }
    await page.click(`button.layer-toggle[data-toggle="${key}"]`);
    await page.waitForTimeout(260);
  };

  await step('默认状态：参考线、赤道、直射点、下点全关；星空/银河/日月本体默认开且彼此独立', async () => {
    const s = await readState();
    for (const k of ['showGeographicEquator', 'showSubsolarPoint', 'showSublunarPoint', 'showCelestialEquator', 'showEcliptic', 'showGalacticPlane']) {
      assert.equal(s.settings[k], false, `参考图层 ${k} 默认应关闭`);
    }
    for (const k of ['showStarfield', 'showMilkyWay', 'showSunBody', 'showMoonBody']) {
      assert.equal(s.settings[k], true, `主天文图层 ${k} 默认应开启`);
    }
    assert.equal(s.mapVisibility.geographicEquator, 'none');
    assert.equal(s.mapVisibility.subsolar, 'none');
    assert.equal(s.mapVisibility.sublunar, 'none');
    assert.equal(s.starLayers.stars, true);
    assert.equal(s.starLayers.milkyWay, true);
    assert.equal(s.starLayers.sunBody, true);
    assert.equal(s.starLayers.moonBody, true);
    assert.equal(s.starLayers.celestialEquator, false);
    assert.equal(s.starLayers.ecliptic, false);
    assert.equal(s.starLayers.galacticPlane, false);
    fs.writeFileSync(path.join(ARTIFACTS, 'default-layers.json'), JSON.stringify({ settings: s.settings, mapVisibility: s.mapVisibility, starLayers: s.starLayers, starMoon: s.starMoon }, null, 2));
  });

  await step('设置中心：每个独立开关都有一句说明，参考线折叠分组不会因点击重写而折叠', async () => {
    await page.click('#btn-settings');
    await page.waitForFunction(() => !document.querySelector('#settings-overlay').hidden);
    await page.waitForTimeout(250);
    const info = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#settings-body .layer-row')].map((row) => {
        const btn = row.querySelector('.layer-toggle');
        return {
          key: btn?.dataset.toggle, label: btn?.querySelector('.layer-toggle-label')?.textContent?.trim(),
          desc: btn?.querySelector('.layer-toggle-desc')?.textContent?.trim(),
          pressed: btn?.getAttribute('aria-pressed'), role: btn?.getAttribute('role'),
        };
      });
      const ref = document.querySelector('#set-group-reference');
      return { rows, refOpen: ref?.open, refInside: ref?.querySelectorAll('.layer-toggle').length || 0, scrollTop: document.querySelector('#settings-body').scrollTop };
    });
    assert.equal(info.refOpen, false, '辅助参考线分组默认应折叠');
    assert.ok(info.refInside >= 3);
    const required = ['showStarfield', 'showMilkyWay', 'showSunBody', 'showMoonBody', 'meteors', 'showGeographicEquator', 'showSubsolarPoint', 'showSublunarPoint', 'showCelestialEquator', 'showEcliptic', 'showGalacticPlane'];
    for (const key of required) {
      const row = info.rows.find((r) => r.key === key);
      assert.ok(row, `设置中心缺少图层开关: ${key}`);
      assert.equal(row.role, 'switch');
      assert.ok(row.label && row.desc && row.desc.length >= 6, `开关 ${key} 缺少名称或一句说明: ${JSON.stringify(row)}`);
    }
    const eqDesc = info.rows.find((r) => r.key === 'showGeographicEquator').desc;
    assert.ok(/赤道|0°/.test(eqDesc), `地理赤道说明不明确: ${eqDesc}`);
    const galDesc = info.rows.find((r) => r.key === 'showGalacticPlane').desc;
    assert.ok(/银|Milky|银河/.test(galDesc), `银道面说明不明确: ${galDesc}`);
    // 展开参考线后连续点三个开关，details 不应折回
    await page.evaluate(() => { document.querySelector('#set-group-reference').open = true; });
    await clickToggle('showCelestialEquator');
    const refStillOpen = await page.evaluate(() => document.querySelector('#set-group-reference')?.open);
    assert.equal(refStillOpen, true, '点击参考线开关后 details 被重写折叠');
  });

  await step('地理赤道：只切换地表 0° 纬线，与天球赤道完全独立，且不重建 style/瓦片', async () => {
    const before = await readState();
    await clickToggle('showGeographicEquator');
    const after = await readState();
    assert.equal(after.settings.showGeographicEquator, true);
    assert.equal(after.mapVisibility.geographicEquator, 'visible');
    assert.equal(after.settings.showCelestialEquator, true, '天球赤道保持先前状态');
    assert.equal(after.starLayers.celestialEquator, true);
    assert.equal(after.diag.globalBaseSetTilesCalls, 0);
    assert.deepEqual(after.sourceDiag['satellite-imagery'].tiles, before.sourceDiag['satellite-imagery'].tiles);
    // 几何必须是地表赤道：所有折点纬度 0，经度覆盖全球
    const geom = after.equatorGeometry;
    assert.ok(geom && geom.type === 'LineString', `地理赤道几何异常: ${JSON.stringify(geom)?.slice(0, 100)}`);
    const lats = geom.coordinates.map((c) => c[1]);
    const lons = geom.coordinates.map((c) => c[0]);
    assert.equal(lats.every((v) => Math.abs(v) < 1e-9), true, '地理赤道折点纬度不是 0');
    assert.ok(Math.min(...lons) <= -180 && Math.max(...lons) >= 180, '地理赤道经度未覆盖全球');
  });

  await step('天球赤道/黄道/银道面三者各自独立切换，只改星空图层位，不影响地图层', async () => {
    const mapBefore = (await readState()).mapVisibility;
    await clickToggle('showEcliptic', true);
    let s = await readState();
    assert.equal(s.starLayers.celestialEquator, true);
    assert.equal(s.starLayers.ecliptic, true);
    assert.equal(s.starLayers.galacticPlane, false, '开黄道不应联动银道面');
    assert.deepEqual(s.mapVisibility, mapBefore, '星空参考线不应改变地图图层');
    await clickToggle('showGalacticPlane', true);
    s = await readState();
    assert.equal(s.starLayers.galacticPlane, true);
    assert.equal(s.starLayers.celestialEquator, true);
    assert.equal(s.starLayers.ecliptic, true);
    assert.deepEqual(s.mapVisibility, mapBefore);
    assert.equal(s.diag.globalBaseSetTilesCalls, 0);
    await page.screenshot({ path: path.join(ARTIFACTS, 'reference-lines-on.png') });
    // 关掉天球赤道只影响自己
    await clickToggle('showCelestialEquator', true);
    s = await readState();
    assert.equal(s.starLayers.celestialEquator, false);
    assert.equal(s.starLayers.ecliptic, true, '关天球赤道不应带掉黄道');
    assert.equal(s.starLayers.galacticPlane, true, '关天球赤道不应带掉银道面');
  });

  await step('太阳直射点与月球下点：地图标记各自独立，坐标与真实天体下点一致', async () => {
    const before = await readState();
    await clickToggle('showSubsolarPoint');
    let s = await readState();
    assert.equal(s.mapVisibility.subsolar, 'visible');
    assert.equal(s.mapVisibility.sublunar, 'none', '开太阳直射点不应联动月球下点');
    assert.equal(s.starLayers.sunBody, true);
    assert.equal(s.starLayers.moonBody, true);
    assert.ok(s.subsolarFeature?.properties?.label?.includes('太阳直射点'));
    await clickToggle('showSublunarPoint');
    s = await readState();
    assert.equal(s.mapVisibility.sublunar, 'visible');
    assert.ok(s.sublunarFeature?.properties?.label?.includes('月球下点'));
    const subLonLat = s.subsolarFeature.geometry.coordinates;
    const moonLonLat = s.sublunarFeature.geometry.coordinates;
    assert.ok(Math.abs(subLonLat[0] - s.diag.celestial.sun.lonDeg) < 0.05 && Math.abs(subLonLat[1] - s.diag.celestial.sun.declinationDeg) < 0.05, '直射点坐标与 subsolar 不一致');
    assert.ok(Math.abs(moonLonLat[0] - s.diag.celestial.moon.lonDeg) < 0.05 && Math.abs(moonLonLat[1] - s.diag.celestial.moon.latDeg) < 0.05, '月球下点坐标与月下点不一致');
    assert.ok(Math.hypot(subLonLat[0] - moonLonLat[0], subLonLat[1] - moonLonLat[1]) > 5, '太阳直射点与月球下点不应重合');
    assert.deepEqual(s.mapVisibility.geographicEquator, before.mapVisibility.geographicEquator);
    assert.equal(s.diag.globalBaseSetTilesCalls, 0);
  });

  await step('星空/银河/太阳本体/月亮本体：关闭单项不联动其它项', async () => {
    await clickToggle('showMilkyWay');
    let s = await readState();
    assert.equal(s.starLayers.milkyWay, false);
    assert.equal(s.starLayers.stars, true, '关银河不应关恒星');
    assert.equal(s.starLayers.sunBody, true);
    assert.equal(s.starLayers.moonBody, true);
    await clickToggle('showSunBody');
    s = await readState();
    assert.equal(s.starLayers.sunBody, false);
    assert.equal(s.starLayers.moonBody, true, '关太阳本体不应关月亮本体');
    assert.equal(s.starLayers.stars, true);
    await clickToggle('showMoonBody');
    s = await readState();
    assert.equal(s.starLayers.moonBody, false);
    assert.equal(s.starLayers.stars, true);
    assert.equal(s.starLayers.milkyWay, false);
    await clickToggle('showStarfield');
    s = await readState();
    assert.equal(s.starLayers.stars, false);
    assert.equal(await page.evaluate(() => document.querySelector('#starfield')?.dataset.stars), 'off');
    // 恢复主图层，保留参考线改动以验证持久化
    await clickToggle('showStarfield');
    await clickToggle('showMilkyWay');
    await clickToggle('showSunBody');
    await clickToggle('showMoonBody');
  });

  await step('刷新后图层偏好持久化；恢复默认图层只重置图层，不改单位偏好', async () => {
    await clickToggle('showMoonBody'); // 故意留一个非默认值
    await clickToggle('showMoonBody'); // 还原
    await clickToggle('showMilkyWay'); // 关闭银河留作刷新验证（地理赤道在第 3 步已打开）
    const preReloadGeo = (await readState()).settings.showGeographicEquator;
    assert.equal(preReloadGeo, true, '刷新前地理赤道应为开启');
    // 改一个非图层偏好
    await page.click('#settings-body button[data-key="tempUnit"][data-val="f"]');
    await page.waitForTimeout(250);
    const beforeReload = (await readState()).settings;
    assert.equal(beforeReload.showMilkyWay, false);
    assert.equal(beforeReload.showGeographicEquator, true);
    assert.equal(beforeReload.tempUnit, 'f');
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map?.loaded?.() && window.__afterglow.getVm?.() && window.__afterglow.starfield?.getDebugInfo?.().frames > 0, null, { timeout: 45000 });
    await page.waitForTimeout(900);
    const afterReload = await readState();
    assert.equal(afterReload.settings.showMilkyWay, false, '刷新后银河开关丢失');
    assert.equal(afterReload.settings.showGeographicEquator, true, '刷新后地理赤道开关丢失');
    assert.equal(afterReload.starLayers.milkyWay, false);
    assert.equal(afterReload.mapVisibility.geographicEquator, 'visible');
    assert.equal(afterReload.settings.tempUnit, 'f');
    await page.click('#btn-settings');
    await page.waitForFunction(() => !document.querySelector('#settings-overlay').hidden);
    await page.click('[data-act="reset-layers"]');
    await page.waitForTimeout(350);
    const reset = await readState();
    assert.equal(reset.settings.showMilkyWay, true);
    assert.equal(reset.settings.showGeographicEquator, false);
    assert.equal(reset.settings.tempUnit, 'f', '恢复默认图层不应修改温度单位');
    assert.equal(reset.starLayers.milkyWay, true);
    assert.equal(reset.mapVisibility.geographicEquator, 'none');
    await page.click('#btn-settings-close');
  });

  await step('窄屏首屏 2.5 秒内夜半球 CanvasSource 纹理完成上传并停止播放（V5 首帧黑球竞态回归）', async () => {
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
    try {
      await ctx2.addInitScript(() => {
        try { localStorage.setItem('afterglow.settings.v1', JSON.stringify({ skyMode: 'dark', baseStyle: 'satellite', quality: 'high', meteors: false })); } catch { /* 忽略 */ }
      });
      const p2 = await ctx2.newPage();
      const d2 = attachDiagnostics(p2, { ignoreUrl: /\/favicon\.ico$/ });
      await installMockRoutes(p2);
      await p2.goto(server.url + '?lat=23.1291&lon=113.2644', { waitUntil: 'domcontentloaded', timeout: 45000 });
      await p2.waitForFunction(() => !!window.__afterglow?.getVm?.() && document.querySelectorAll('#slots .slot').length === 4 && window.__afterglow?.mapCtrl?.getDiagnostics?.().map?.ready === true, null, { timeout: 30000 });
      const t0 = Date.now();
      await p2.waitForFunction(() => {
        const src = window.__afterglow?.mapCtrl?.map?.getSource?.('night-shading');
        if (!src || !src.texture) return false;
        const tiles = src.tiles || {};
        const keys = Object.keys(tiles);
        return keys.length > 0 && keys.every((k) => tiles[k].state === 'loaded') && !src._playing;
      }, null, { timeout: 2500 });
      const readyMs = Date.now() - t0;
      const state = await p2.evaluate(() => {
        const src = window.__afterglow.mapCtrl.map.getSource('night-shading');
        const c = src.canvas; const x = c.getContext('2d');
        // 全图等间隔抽样验证 canvas 可读且同时包含透明日照区与遮蔽夜区，不依赖测试运行时刻
        const data = x.getImageData(0, 0, c.width, c.height).data;
        let transparent = 0; let opaque = 0;
        for (let i = 3; i < data.length; i += 4 * 97) { if (data[i] < 16) transparent += 1; else if (data[i] > 120) opaque += 1; }
        return { hasTexture: !!src.texture, tileStates: Object.values(src.tiles || {}).map((t) => t.state), playing: !!src._playing, dims: [c.width, c.height], transparent, opaque };
      });
      assert.equal(state.hasTexture, true, 'night-shading 未创建 GPU 纹理');
      assert.ok(state.tileStates.length > 0 && state.tileStates.every((t) => t === 'loaded'), `night-shading tile 未 loaded: ${state.tileStates}`);
      assert.equal(state.playing, false, '纹理刷新后 CanvasSource 仍在播放，会持续占用渲染');
      assert.ok(state.transparent > 0 && state.opaque > 0, `夜半球 canvas 应同时包含透明日照区与遮蔽夜区: ${JSON.stringify(state)}`);
      assert.deepEqual(d2.errors, []);
      fs.writeFileSync(path.join(ARTIFACTS, 'night-texture-startup.json'), JSON.stringify({ readyMs, ...state, viewport: '390x844' }, null, 2));
      await p2.screenshot({ path: path.join(ARTIFACTS, 'night-startup-mobile.png') });
    } finally {
      await ctx2.close();
    }
  });

  await step('天文图层测试期间无控制台错误、失败请求或 MapLibre source 错误', async () => {
    assert.deepEqual(diag.errors, []);
    assert.deepEqual(diag.failed, []);
    assert.deepEqual(diag.badResponses, []);
    const mapErr = await page.evaluate(() => window.__afterglow.mapCtrl.getDiagnostics().errors);
    assert.deepEqual(mapErr, []);
  });
} catch (err) {
  if (!failed.some((f) => err.message.includes(f))) failed.push('astronomy setup: ' + err.message);
  try { const pages = context?.pages() || []; if (pages.length) await saveTrace(context, ARTIFACTS, 'astronomy-trace');
    await dumpFailure(ARTIFACTS, 'astronomy-failure', pages[0], { stage: 'astronomy' }); } catch { /* 忽略 */ }
  console.error('astronomy-layers e2e:', passed, 'passed,', failed.length, 'failed');
  await browser.close(); await server.close(); process.exit(1);
}
await browser.close(); await server.close();
console.log(`\nastronomy-layers e2e: ${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);