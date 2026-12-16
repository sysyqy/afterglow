/**
 * 主题切换实测（1440×900 桌面 / 390×844 手机）
 *
 * 默认用新版 headless（channel=chromium）跑在真实 GPU 上（无窗口、不受遮挡影响）；
 * HEADED=1 改为有头窗口；GPU=0 退回 SwiftShader 软件渲染做对照；
 * SCREencast=1 额外用 CDP screencast 逐帧找"球心像素首次变色"的时刻；
 * AFTERGLOW_URL 指向线上地址即可对线上做同一套检查（AFTERGLOW_OUT 指定产物子目录）。
 *
 * 每个视口做同样的流程：
 *   1. 空态：快捷城市按钮数量必须为 0，空态提示文案正确
 *   2. Network：所有本地 JS/CSS/manifest 请求都带 ?v= 版本戳，本地资源无 4xx/5xx
 *   3. 等地图空闲 + 另一套底图预取完成
 *   4. 连续 浅→深→浅：每次真实点击分段按钮，记录
 *      - data-surface / MapLibre 图层显隐落地耗时（页面内 MutationObserver，1ms 精度）
 *      - MapLibre 渲染出新底图的第一帧时刻（render 事件）
 *      - 截图前后球面 5 点像素（证明地球底图真的变了，不是静止旧图）
 *      - 点击后 500ms 内 rAF 帧间隔：最大帧间隔、>25ms 与 >50ms 的掉帧数
 *   5. Console 零报错、零未捕获异常
 *   6. 切换时深色底图瓦片请求数（预取生效则为 0）
 *
 * 产物：tests/e2e/verify/round1/<viewport>-*.png 与 results.json
 * 手机视口额外施加 4 倍 CPU 降速（CDP），模拟中低端机。
 */
import { chromium } from 'playwright';
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'verify', process.env.AFTERGLOW_OUT || 'round1');
mkdirSync(OUT, { recursive: true });
const ORIGIN = process.env.AFTERGLOW_URL || 'http://127.0.0.1:8765/';
const STAMP = process.env.AFTERGLOW_STAMP || '20261214r1';

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900, mobile: false, cpuThrottle: 1 },
  { name: 'mobile', width: 390, height: 844, mobile: true, cpuThrottle: 4 },
];

const fails = [];
const check = (ok, label, detail = '') => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`);
  if (!ok) fails.push(label);
};
const info = (label, detail = '') => console.log(`  INFO  ${label}${detail ? `  ${detail}` : ''}`);

// HEADED=1：有头窗口（同一块 GPU）。有头窗口被其他窗口盖住时 Chrome 会停掉 rAF，帧记录失真，
// 所以默认用无窗口的新版 headless 跑真实 GPU。
// BASELINE=1：对旧版代码做同口径测量（跳过预热等待与新版专属断言）。
const HEADED = process.env.HEADED === '1';
const BASELINE = process.env.BASELINE === '1';
const SCREencast = process.env.SCREencast === '1';
const OUT_DIR = BASELINE ? path.join(OUT, 'baseline') : OUT;
mkdirSync(OUT_DIR, { recursive: true });
// 每次运行先清掉上一次的截图与结果，避免不同轮次的图混在一个目录里
for (const f of readdirSync(OUT_DIR)) {
  if (f.endsWith('.png') || f === 'results.json') unlinkSync(path.join(OUT_DIR, f));
}

// GPU=0 退回 Playwright 自带的 headless shell（SwiftShader 软件渲染），只在需要软件渲染对照时用
const SOFTWARE = process.env.GPU === '0';
const browser = SOFTWARE
  ? await chromium.launch({ headless: true })
  : await chromium.launch({
    channel: 'chromium',
    headless: !HEADED,
    // 新版 headless（channel=chromium）走真实 GPU：本机实测 WebGL 渲染器为
    // ANGLE (AMD Radeon Graphics Direct3D11)，与有头窗口同一块显卡，但不受窗口遮挡影响
    args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu', '--enable-gpu-rasterization', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
  });
const gpuName = await (async () => {
  const p = await browser.newPage();
  try {
    return await p.evaluate(() => {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    });
  } finally { await p.close(); }
})();
console.log(`WebGL 渲染器：${gpuName}`);
// 页面初始化会自动定位；定位成功会去请求天气接口，取证脚本不需要这一步，
// 统一把 geolocation 权限设为拒绝，让空态稳定落在提示语上
const browserCdp = await browser.newBrowserCDPSession();
await browserCdp.send('Browser.setPermission', { origin: ORIGIN, permission: { name: 'geolocation' }, setting: 'denied' });
const results = { origin: ORIGIN, stamp: STAMP, headed: HEADED, software: SOFTWARE, gpu: gpuName, baseline: BASELINE, viewports: {} };

async function sample(page, buf, pts) {
  const b64 = buf.toString('base64');
  return page.evaluate(async ({ b64, pts }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const s = img.width / window.innerWidth;
    return { w: img.width, h: img.height, px: pts.map(([x, y]) => Array.from(g.getImageData(Math.round(x * s), Math.round(y * s), 1, 1).data).slice(0, 3)) };
  }, { b64, pts });
}

function meanDiff(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) for (let k = 0; k < 3; k++) s += Math.abs(a[i][k] - b[i][k]);
  return s / (a.length * 3);
}

for (const vp of VIEWPORTS) {
  console.log(`\n===== 视口 ${vp.name} ${vp.width}×${vp.height}${vp.cpuThrottle > 1 ? `（${vp.cpuThrottle}× CPU 降速）` : ''} =====`);
  const ctx = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.mobile ? 3 : 1,
    isMobile: vp.mobile,
    hasTouch: vp.mobile,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text().slice(0, 200)}`); });

  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  if (vp.cpuThrottle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: vp.cpuThrottle });
  const net = [];
  const reqUrl = new Map();
  const reqBytes = new Map();
  cdp.on('Network.requestWillBeSent', (e) => reqUrl.set(e.requestId, e.request.url));
  cdp.on('Network.loadingFinished', (e) => reqBytes.set(e.requestId, e.encodedDataLength));
  cdp.on('Network.responseReceived', (e) => {
    net.push({ url: e.response.url, status: e.response.status, disk: !!e.response.fromDiskCache, prefetch: !!e.response.fromPrefetchCache, type: e.type });
  });

  await page.goto(ORIGIN, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__afterglow?.mapCtrl?.map, null, { timeout: 60000 });
  await page.waitForFunction(() => window.__afterglow.mapCtrl.map.loaded(), null, { timeout: 90000 });
  if (BASELINE) {
    await page.waitForTimeout(2500);
  } else {
    // 预取：另一套底图 z=0~2 进 HTTP 缓存 + 当前视野进纹理缓存
    await page.waitForFunction(() => {
      const w = window.__afterglow.mapCtrl.warmState();
      return w.httpStarted > 0 && w.httpDone + w.httpFailed === w.httpStarted && w.tileManager.length > 0;
    }, null, { timeout: 90000 });
    await page.waitForFunction(() => window.__afterglow.mapCtrl.map.loaded(), null, { timeout: 90000 });
    await page.waitForTimeout(500);
  }

  // 1. 空态
  const empty = await page.evaluate(() => ({
    quick: document.querySelectorAll('.quick-pick').length,
    quickWrap: !!document.getElementById('quick-picks'),
    hint: document.getElementById('empty-hint')?.textContent.trim(),
    title: document.getElementById('empty-title')?.textContent.trim(),
    warm: window.__afterglow.mapCtrl.warmState?.() || null,
  }));
  if (!BASELINE) {
    check(empty.quick === 0 && !empty.quickWrap, '快捷城市按钮已彻底移除（DOM 中无 .quick-pick / #quick-picks）');
    check((empty.hint || '').includes('点击地球任意位置'), '空态提示文案', JSON.stringify(empty.hint));
    const esriBytes = [...reqUrl.entries()].filter(([, u]) => u.includes('arcgisonline.com')).reduce((s, [id]) => s + (reqBytes.get(id) || 0), 0);
    console.log(`  预取：HTTP ${empty.warm.httpDone}/${empty.warm.httpStarted} 张成功（失败 ${empty.warm.httpFailed}），纹理缓存预热 ${JSON.stringify(empty.warm.tileManager)}；Esri 瓦片累计传输 ${(esriBytes / 1024).toFixed(0)} KB`);
  } else {
    info(`基线：快捷按钮 ${empty.quick} 个，提示「${empty.hint}」`);
  }

  // 2. Network 版本戳
  const localAssets = net.filter((n) => n.url.startsWith(ORIGIN) && /\.(js|css|webmanifest)(\?|$)/.test(n.url));
  const stamped = localAssets.filter((n) => n.url.includes(`?v=${STAMP}`));
  const unstamped = localAssets.filter((n) => !n.url.includes('?v='));
  const bad = net.filter((n) => n.status >= 400 && n.url.startsWith(ORIGIN));
  const thirdPartyBad = net.filter((n) => n.status >= 400 && !n.url.startsWith(ORIGIN));
  if (!BASELINE) {
    check(localAssets.length >= 8 && stamped.length === localAssets.length,
      `本地 JS/CSS/manifest 全部命中 ?v=${STAMP}`, `${stamped.length}/${localAssets.length}${unstamped.length ? `，未带戳：${unstamped.map((n) => n.url).join(', ')}` : ''}`);
  }
  check(bad.length === 0, '本地资源无 4xx/5xx', bad.map((n) => `${n.status} ${n.url}`).join(', '));
  if (thirdPartyBad.length) info('第三方接口非 2xx（天气/瓦片服务的限流或故障，不计入本站资源）', [...new Set(thirdPartyBad.map((n) => `${n.status} ${new URL(n.url).host}`))].join(', '));
  console.log(`  本地资源清单（${localAssets.length} 个）：${localAssets.map((n) => n.url.replace(ORIGIN, '')).join('  ')}`);

  // 3. 像素采样点：地图中心 + 四向 80px
  const pts = await page.evaluate(() => {
    const m = window.__afterglow.mapCtrl.map;
    const p = m.project(m.getCenter());
    return [[p.x, p.y], [p.x - 80, p.y], [p.x + 80, p.y], [p.x, p.y - 80], [p.x, p.y + 80]];
  });
  const before = await sample(page, await page.screenshot({ path: path.join(OUT_DIR, `${vp.name}-1-light-before.png`) }), pts);
  console.log(`  切换前（浅色）球面像素：${JSON.stringify(before.px)}`);

  // rAF 帧记录器
  await page.evaluate(() => {
    window.__fr = [];
    window.__frRun = true;
    const loop = (ts) => { window.__fr.push(ts); if (window.__frRun) requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  });

  // screencast：逐帧抓屏幕，看球心何时变色
  const frames = [];
  if (SCREencast) {
    cdp.on('Page.screencastFrame', async (ev) => {
      frames.push({ t: ev.metadata.timestamp * 1000, data: ev.data });
      await cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
    await page.waitForTimeout(400);
  }

  const switches = [];
  const netMarkBeforeSwitch = net.length;
  const SEQ = (process.env.SEQ || 'dark,light').split(',');
  for (const [i, mode] of SEQ.entries()) {
    const sel = `#theme-seg .segmented-btn[data-mode="${mode}"]`;
    await page.evaluate(({ s, m }) => {
      const btn = document.querySelector(s);
      const map = window.__afterglow.mapCtrl.map;
      const target = m === 'dark' ? 'esri-dark-base' : 'esri-light-base';
      window.__sw = { click: 0, surface: 0, layers: 0, render: 0 };
      btn.addEventListener('click', () => {
        window.__sw.click = performance.now();
        // MapLibre 切换后的第一帧 render 事件（style 更新完、开始绘制）
        map.once('render', () => { window.__sw.render = performance.now(); });
      }, { capture: true, once: true });
      const mo = new MutationObserver(() => {
        if (window.__sw.click && !window.__sw.surface && document.documentElement.getAttribute('data-surface') === m) {
          window.__sw.surface = performance.now();
        }
      });
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-surface'] });
      const orig = map.setLayoutProperty.bind(map);
      map.setLayoutProperty = (id, name, value) => {
        const r = orig(id, name, value);
        if (window.__sw.click && !window.__sw.layers && id === target && name === 'visibility' && value === 'visible') {
          window.__sw.layers = performance.now();
        }
        return r;
      };
      window.__swCleanup = () => { mo.disconnect(); map.setLayoutProperty = orig; };
    }, { s: sel, m: mode });
    await page.click(sel);
    // 点击后 650ms 内不做任何截图/读屏（截图会回读 GPU，把帧间隔测歪），让 rAF 帧记录器干净地跑
    await page.waitForTimeout(650);
    const t = await page.evaluate(() => { window.__swCleanup(); return { ...window.__sw, done: performance.now() }; });
    const promiseMs = Math.round(t.done - t.click);
    const shot = await page.screenshot({ path: path.join(OUT_DIR, `${vp.name}-${i + 2}-${mode}-after.png`) });
    const px = await sample(page, shot, pts);
    switches.push({
      to: mode,
      surfaceMs: Math.round(t.surface - t.click),
      layersMs: Math.round(t.layers - t.click),
      renderMs: t.render ? Math.round(t.render - t.click) : null,
      promiseMs,
      clickPerf: t.click,
      px: px.px,
    });
  }
  await page.evaluate(() => { window.__frRun = false; });
  if (SCREencast) {
    await cdp.send('Page.stopScreencast');
    await page.waitForTimeout(300);
  }

  // 帧统计：每次点击后 500ms 窗口；另取首次点击前 500ms 的空闲帧率作对照（看切换是否比空闲更卡）
  const fr = await page.evaluate(() => window.__fr.slice());
  const firstClick = switches[0].clickPerf;
  const idleWin = fr.filter((ts) => ts < firstClick - 50 && ts >= firstClick - 550);
  const idleGaps = idleWin.slice(1).map((ts, i) => ts - idleWin[i]);
  const idle = { frames500ms: idleWin.length, maxFrameGapMs: idleGaps.length ? Math.round(Math.max(...idleGaps)) : 0 };
  for (const s of switches) {
    const win = fr.filter((ts) => ts >= s.clickPerf && ts <= s.clickPerf + 500);
    const gaps = win.slice(1).map((ts, i) => ts - win[i]);
    s.frames500ms = win.length;
    s.maxFrameGapMs = gaps.length ? Math.round(Math.max(...gaps)) : 0;
    s.dropped25 = gaps.filter((g) => g > 25).length;
    s.dropped50 = gaps.filter((g) => g > 50).length;
  }

  // screencast：球心像素首次变色距点击的毫秒数（仅 SCREencast 模式）
  if (SCREencast) {
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    const framePx = [];
    for (const f of frames) {
      const s = await sample(page, Buffer.from(f.data, 'base64'), [pts[0]]);
      framePx.push({ t: f.t, px: s.px[0] });
    }
    const clickWalls = switches.map((s) => timeOrigin + s.clickPerf);
    const refs = [before.px[0], switches[0].px[0]]; // 每次切换前的球心颜色
    for (let i = 0; i < switches.length; i++) {
      const first = framePx.find((f) => f.t >= clickWalls[i] && meanDiff([f.px], [refs[i]]) > 60);
      switches[i].firstChangedFrameMs = first ? Math.round(first.t - clickWalls[i]) : null;
    }
  }
  for (const s of switches) s.firstChangedFrameMs = s.firstChangedFrameMs ?? null;

  check(meanDiff(switches[0].px, before.px) > 60, '浅→深：切换后球面像素明显变化', `Δ=${meanDiff(switches[0].px, before.px).toFixed(1)}`);
  check(meanDiff(switches[1].px, before.px) < 40, '深→浅：切回后球面像素回到浅色', `Δ=${meanDiff(switches[1].px, before.px).toFixed(1)}`);
  if (!BASELINE) check(switches.every((s) => s.surfaceMs < 100 && s.layersMs < 100), '两次切换 surface 与图层显隐均在 100ms 内落地', JSON.stringify(switches.map((s) => [s.surfaceMs, s.layersMs])));
  // 屏幕上真正变色的时间：headless 用 screencast 帧像素；有头 + 真实 GPU 用 MapLibre 首帧 render 时刻
  if (!BASELINE && !SOFTWARE && !SCREencast) {
    // 手机视口是 4× CPU 降速 + DPR 3 的压力口径，数值随本机负载波动大（实测 43~188ms），
    // 门槛放到 250ms：旧实现冻结 300ms 以上会在这里被拦住
    const limit = vp.name === 'desktop' ? 100 : 250;
    const label = vp.name === 'desktop' ? '两次切换：点击后 100ms 内 MapLibre 已渲染新底图的第一帧（真实 GPU）' : '两次切换：4× 降速压力口径下 250ms 内 MapLibre 已渲染新底图的第一帧（真实 GPU）';
    check(switches.every((s) => s.renderMs !== null && s.renderMs < limit), label, JSON.stringify(switches.map((s) => s.renderMs)));
  } else if (SCREencast && !BASELINE) {
    // 软件渲染（SwiftShader）下手机视口还要叠 4× CPU 降速与逐帧 PNG 编码，屏幕变色时刻不代表真机；
    // 手机视口只记录，不设门槛，真机口径看有头 + 真实 GPU 的 renderMs
    if (vp.name === 'desktop') {
      check(switches.every((s) => s.firstChangedFrameMs !== null && s.firstChangedFrameMs < 120), '两次切换：点击后 120ms 内屏幕上球心像素已变色', JSON.stringify(switches.map((s) => s.firstChangedFrameMs)));
    } else {
      info('屏幕上球心首次变色耗时（软件渲染 + 4× 降速 + 逐帧编码，仅记录）', JSON.stringify(switches.map((s) => s.firstChangedFrameMs)));
    }
  } else {
    info('屏幕上球心首次变色耗时（软件渲染，仅记录）', JSON.stringify(switches.map((s) => s.firstChangedFrameMs)));
  }
  // 浏览器对失败的资源请求会打一行 console.error "Failed to load resource"，那属于网络层，
  // 已由上面的 Network 检查覆盖；这里只对脚本异常与非资源类 console.error 设门槛
  const resourceLines = errors.filter((e) => e.startsWith('console.error: Failed to load resource'));
  const jsErrors = errors.filter((e) => !e.startsWith('console.error: Failed to load resource'));
  if (resourceLines.length) info('资源加载失败的 console 行（对应上面第三方接口状态）', `${resourceLines.length} 条`);
  check(jsErrors.length === 0, 'Console 零脚本报错 / 零未捕获异常', jsErrors.slice(0, 3).join(' | '));

  const darkTiles = net.slice(netMarkBeforeSwitch).filter((n) => n.url.includes('World_Dark_Gray'));
  const darkFromDisk = darkTiles.filter((n) => n.disk).length;
  console.log(`  切换期间深色底图瓦片请求 ${darkTiles.length} 个，其中命中 HTTP 磁盘缓存 ${darkFromDisk} 个`);
  console.log(`  空闲对照（首次点击前 500ms）：${idle.frames500ms} 帧，最大帧间隔 ${idle.maxFrameGapMs}ms`);
  console.log(`  切换记录：${JSON.stringify(switches.map((s) => ({ to: s.to, surfaceMs: s.surfaceMs, layersMs: s.layersMs, renderMs: s.renderMs, promiseMs: s.promiseMs, firstChangedFrameMs: s.firstChangedFrameMs, frames500ms: s.frames500ms, maxFrameGapMs: s.maxFrameGapMs, dropped25: s.dropped25, dropped50: s.dropped50 })))}`);

  results.viewports[vp.name] = {
    empty,
    idle,
    localAssets: localAssets.map((n) => n.url.replace(ORIGIN, '')),
    switches: switches.map(({ clickPerf, ...rest }) => rest),
    darkTileRequests: darkTiles.length,
    darkTilesFromDiskCache: darkFromDisk,
    errors,
    pixelBefore: before.px,
    pixelAfterDark: switches[0].px,
    pixelAfterLight: switches[1].px,
  };
  await ctx.close();
}

await browser.close();
writeFileSync(path.join(OUT_DIR, 'results.json'), JSON.stringify(results, null, 2));
console.log(`\n结果文件：${path.join(OUT_DIR, 'results.json')}`);
console.log(`未通过 ${fails.length} 项`);
for (const f of fails) console.log(`  FAIL ${f}`);
process.exit(fails.length ? 1 : 0);
