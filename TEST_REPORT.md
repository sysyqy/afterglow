# 测试报告（2026-12-17 V5 全量整改）

- 测试对象：`sysyqy/afterglow` `main`；V5 主体提交 `2ec3fff`，文档修正提交 `0f4f564`；最终文档/实测记录提交见节末与 `git log`
- 基线：`74dac06`；V5 本地验证在未提交的 V5 工作区上完成（与提交内容一致，提交仅清理了一处本机路径）
- 版本戳：`202612171437`（`web/sw.js` 与全部本地资源 `?v=` 一致，`node scripts/stamp_assets.mjs --check` 通过）
- 环境：Windows 本地主机，PowerShell 7.6.4，Node v22.x，Python 3.13，Playwright 1.66.0 Chromium headless（`--use-gl=angle --enable-unsafe-swiftshader --ignore-gpu-blocklist`）；本地静态服务 `http://127.0.0.1:8799/`
- 唯一执行依据：`AFTERGLOW_AGENT_REBUILD_PROMPT_V5_MASTER.md`

## 一、CI 同等自动检查（本地实跑）

| 命令 | 结果 | 关键输出 |
|---|---|---|
| `python scripts/validate_astro.py` | 通过 | 共 23 项断言，未通过 0 项 |
| `node tests/parity/run_js.mjs` + `python tests/parity/run_py.py` | 通过（修复后） | 共比对 1021 项，未通过 0 项；首轮失败 2 项，根因是 `scoring.js` V5 裁决文案改动未同步到 `src/afterglow/physics/consensus.py`：`PY='希望很小，不建议专程出门'` vs `JS='条件很差，不建议专程前往'`。已同步 Python 4 处与 `docs/algorithm.md` 后复跑 1021/1021 |
| `node scripts/stamp_assets.mjs --check` | 通过 | 所有本地 JS/CSS/manifest 均为 `?v=202612171437` |
| `node tests/parity/entry_alignment.mjs` | 通过 | 共 28 项断言，未通过 0 项 |
| `node tests/unit_assessment.mjs` | 通过 | 单源评估测试 9/9 通过 |
| `node tests/unit_timezone.mjs` | 通过 | 12 passed, 0 failed（DST、跨年、东京 vs 檀香山、南北半球、极昼极夜、天文位置） |
| `node tests/unit_astronomy_v5.mjs` | 通过 | 10 passed, 0 failed（银心/北银极、往返可逆、银道面、黄赤交角四基准点、Meeus 47.a 样例、四月相、相位周期、topocentric 视差/折射） |
| `node tests/unit_meteor.mjs` | 通过 | 5 passed, 0 failed（130s–52min、均值量级、外观分档、关闭清空、源码无旧 `state.meteor` 错误） |
| `node tests/unit_polar.mjs` | 通过 | 5/5 passed（极夜压暗、极昼保留雪白、77°/80° 连续、三底图极冠一致、非法输入钳制） |

`node scripts/stamp_assets.mjs` 把版本戳从 `202612171437` 更新为 `202612171437`，更新了 `web/index.html`、`web/sw.js` 及 18 个 JS 模块的 `?v=` 引用；`--check` 通过后才提交。

## 二、Playwright 核心端到端回归（10 个脚本，全部真实浏览器）

命令：`cd tests && npm run test:e2e`；最终完整执行退出码 0，日志保存在本地工作区 `v5_e2e_final3.log`（未入库）。

| 脚本 | 结果 | 覆盖重点 |
|---|---|---|
| `core.mjs` | 19 passed, 0 failed | 入口、产品文案、四时段、直达参数、导出、设置等 |
| `map.mjs` | 6 passed, 0 failed | 地图初始化、底图切换、点击/搜索、极区与诊断 |
| `sun.mjs` | 7 passed, 0 failed | 广州正午太阳本体可见且视口内、日出后/日落前/午夜、方位与相机方向、高缩放 z≥5.35 隐藏、南北半球与季节、直射点默认关闭且坐标一致、无错误 |
| `meteor.mjs` | 7 passed, 0 failed | 关闭清理、`prefers-reduced-motion`、浅色主题独立开关不暂停、遮罩不拦截交互、无错误 |
| `tile-cache-persistence.mjs` | 6 passed, 0 failed | 冷启动稳定 URL + 本地兜底、缩放往返 5 轮源 URL/`setTiles` 不变、旋转 360° 不重建、极区跨 bucket 仅 overlay 更新、清天气缓存不碰地图、清全部缓存调用 `TileManager.clearTiles` 且当前视口重新请求、无错误 |
| `astronomy-layers.mjs` | 9 passed, 0 failed | 默认图层全关参考线/开本体、设置说明与折叠分组保持、地理赤道独立、天球赤道/黄道/银道面独立、直射点与下点独立且坐标一致、单项关闭不联动、偏好持久化、窄屏 2.5s 夜半球 CanvasSource 上传并停止播放、无 source 错误 |
| `moon-orientation.mjs` | 6 passed, 0 failed | 四个月相节点、相机 0°/120° 亮边方向、时间序列、月亮可见与无翻面 |
| `theme-no-flash.mjs` | 6 passed, 0 failed | 深/浅冷启动无白帧、`skyMode` 单一源、切换不重建地图/星空、控件采样无闪白、毛玻璃性能（无高模糊 backdrop-filter）、无 `theme-switching` 遮罩 |
| `first-paint-loading.mjs` | 6 passed, 0 failed | `?lat=&lon=` 直达首屏与加载后、慢瓦片本地兜底、天气失败空态与重试、冷启动定位被拒落默认城市、纽约时区 UTC-5 |
| `ui-card-usability.mjs` | 6 passed, 0 failed | 桌面 2×2 时段卡与六格天气速览、移动端抽屉/可滚动、设置中心桌面与移动、参考线分组展开保持、时段切换、无横向溢出与无错误 |

合计：**78 passed, 0 failed**。

### 观察项：首轮完整 E2E 的一次 `sun.mjs` setup 瞬态超时（如实记录）

- 最终全量重跑前，有一轮 `npm run test:e2e` 在 `sun.mjs` setup 阶段 45 秒内未等到 `window.__afterglow` 就绪（artifact `tests/e2e/artifacts/sun/sun-failure.json/png/trace.zip`，`mapDiagnostics:null`，页面停在“正在加载…”）。
- 同代码立即单独重跑 `node e2e/sun.mjs` 得 7/7；随后完整重跑 10 个脚本全部通过（本报告表格即该轮结果）。此后 `clearMapTileCache` 修复后又完整重跑一次仍全部通过（`v5_e2e_final3.log`）。
- 未确认该次 setup 超时的确定根因（可能是软件 WebGL/网络 mock 冷启动抖动）；保留为已知瞬态观察项，不隐瞒、不宣称已根除。

## 三、长时间与压力测试（真实浏览器）

### 1. 10 分钟流星长测

产物：`tests/e2e/artifacts/meteor/long.json`、`long-spawn-1.png`、`long.log`；命令 `node e2e/meteor_long.mjs`。

- `durationMs=600000`、`elapsedSec=600`、`sampleCount=2274`
- `total=1`、`maxActive=1`、`peakActive=1`、`clusters=0`
- 事件：`t=117s` 出现 1 颗（`active=1`、`peak=1`、`nextInSec=633`）；结束时 `finalDebug: {running:true, active:0, peakActive:1, totalSpawned:1, nextInSec:149}`
- `errors=[]`、`failed=[]`、`badResponses=[]`
- 结论：符合“首颗 55–120 秒、之后 130 秒–52 分钟、同屏 1 颗”的设计；没有爆发式流星。

### 2. 2 分钟天文/拖动压力测试

产物：`tests/e2e/artifacts/astronomy-stress/stress-2min.json`、`stress-start.png`、`stress-mid.png`、`stress-end.png`、`stress-samples.json`、`stress-progress.json`；命令 `node e2e/astronomy_stress.mjs`。

- `elapsedSec=120.6`、`drags=160`、`wheels=160`、`samples=160`、`framesDelta=3070`
- `fpsAvg=25.46`、`avgDrawMs=0.15`、`zoomRange=[1.44, 5.97]`
- `moonVisibleSamples=12`、`moonMoveSpanPx=1562.9`、`thetaSpanRad=4.206`
- `diagErrors=[]`、`failed=[]`、`badResponses=[]`、`mapErrors=[]`、`styleLoads=0`
- `globalSourcesUnchanged=true`、`globalBaseSetTilesCalls=0`、`baseSwitchEvents=0`
- 说明：FPS 为 SwiftShader 软渲染数值，不代表实体 GPU 性能；关键指标是 160 次真实拖拽/滚轮下无错误、无 style 重建、无全球底图 `setTiles`。

## 四、真实网络 smoke（本地最终代码复跑）

命令：`cd tests && node e2e/real-network-smoke.mjs`；不调用 `installMockRoutes`，真实访问 Open-Meteo、Esri、OpenFreeMap，输出 `tests/e2e/artifacts/real-network/smoke.json` 与 `real-network-home.jpg`。2026-12-17T06:40:45Z 最终一次输出：

- `target=http://127.0.0.1:55867/`、`elapsedMs=6913`
- 页面标题：`越秀区 · 全球霞光观赏预报 | Afterglow`；`place=越秀区`、`clock=当地 14:40`、`timeZone=Asia/Shanghai`
- 四时段：`今天 · 已结束 朝霞 07:00 1` / `今天 晚霞 17:45 3` / `明天 朝霞 07:01 6` / `明天 晚霞 17:45 0`
- 天气速览：`15.1°C / 阴 / 2.6 m/s / 72% / 9 km / 71 良`
- 地图：`loaded=true, styleLoaded=true, ready=true, contextLost=false`；所有列出的 source `sourceLoaded=true`；可见栅格为 `satellite-imagery` + `earth-fallback` + `night-shading`，暗色/地形底图 `none`
- 网络统计：`openMeteo 4/4 200`、`esri 37/37 200`、`openFreeMap 10/10 200`
- `errors=[]`、`failed=[]`、`badResponses=[]`
- 静态资源版本：`js/main.js?v=202612171437`

> 说明：此前另一次本地 smoke 记录 `elapsedMs=4291`、`place="分享机位"`、同样全 200；本报告以最终代码复跑数据为准。

## 五、21 张真实截图与视觉审计

- 采集脚本：`tests/e2e/capture_v5_screenshots.mjs`；采集时瓦片走真实 Esri/OpenFreeMap 网络，仅 mock 外围 Open-Meteo 天气与地名；日志本地工作区 `v5_capture.log`（errors=0）。
- 产物：`docs/screenshots/v5/` 21 张 JPEG + `manifest.json`，总计 2,836,296 B，最大 265,837 B、最小 71,329 B，全部 ≤300 KB；`docs/research/` 15 张研究图最大 289,611 B。
- 逐张表、场景、月相/缩放/瓦片状态码与限制见 `VISUAL_AUDIT_V5.md`；人工联系表已目视确认 21 张全部明亮（本地工作区 `v5_final_sheet.jpg`，未入库）。
- manifest 已知瑕疵：`place`/`meta` 展示字段在洛杉矶/移动端场景残留“越秀区 / UTC+8”；`commit` 在采集时为基线 `74dac06`（本报告记录为采集基线，提交后对齐值见 manifest 的最终更新提交）。
- 真实黑球根因与修复见 `SCREENSHOT_BUG_AUDIT_V5.md` 第 10.2 节：夹具 `lib.mjs` 在 `mockTiles:false` 仍把 Esri 瓦片替换成 1×1 透明 PNG（GPU 纹理读回 `size=[1,1]`、像素 `[0,0,0,0]`），不是夜半球 CanvasSource 渲染 bug。

## 六、GitHub Actions 与线上 smoke

### GitHub Actions 实测（run 49993974322）

- 触发提交：`0f4f564`（`2ec3fff` V5 主体 + 移除文档本机路径）；推送时间 `2026-12-17T06:40:27Z`。
- 最终状态：**completed / success**；四个 job 全部成功：`验证`（validate_astro、Python/JS 对拍 1021 项、stamp check、entry_alignment、unit_assessment、unit_timezone、unit_astronomy_v5、unit_meteor、unit_polar）→ `浏览器回归（Playwright）`（10 个核心脚本，`npm run test:e2e`，上传 `tests/e2e/artifacts`）→ `构建 Pages 产物` → `部署`。
- 说明：CI 里的 Playwright 使用离线 mock 瓦片（`mockTiles:true`）保证确定性；真实网络瓦片由本报告第四、五节的本地 smoke 与截图验证。
- 查询命令：`gh run view 49993974322 --repo sysyqy/afterglow --json status,conclusion,jobs` 返回 `completed success`。

### GitHub Pages 线上 smoke（真实网络）

部署完成后运行 `node e2e/real-network-smoke.mjs --url=https://sysyqy.github.io/afterglow/`（不调用任何 mock；输出覆盖到 `tests/e2e/artifacts/real-network/smoke.json` 与 `real-network-home.jpg`，未入库），`testedAt=2026-12-17T06:48:48.903Z`：

- `target=https://sysyqy.github.io/afterglow/`、`elapsedMs=11645`
- 标题：`越秀区 · 全球霞光观赏预报 | Afterglow`；`place=越秀区`、`clock=当地 14:48`、`timeZone=Asia/Shanghai`
- 四时段：`今天 · 已结束 朝霞 07:00 1` / `今天 晚霞 17:45 3` / `明天 朝霞 07:01 6` / `明天 晚霞 17:45 0`
- 天气速览：`15.2°C / 阴 / 2.5 m/s / 72% / 16 km / 暂无`
- 地图：`loaded=true, styleLoaded=true, ready=true, contextLost=false`；所有 source `sourceLoaded=true`；可见栅格 `satellite-imagery` + `earth-fallback` + `night-shading`，暗色/地形底图 `none`
- 网络：`openMeteo 4/4 200`、`esri 37/37 200`、`openFreeMap 10/10 200`
- `errors=[]`、`failed=[]`、`badResponses=[]`、`ok=true`
- 静态资源版本：`js/main.js?v=202612171437`（与本次提交版本戳一致）

## 七、未解决问题、观察项与未覆盖范围

1. **观察项**：第一轮完整 E2E 的 `sun.mjs` setup 45 秒瞬态超时（见第二节）；独立与后续全量重跑均通过，根因未完全定位，可能为软件 WebGL/网络 mock 冷启动抖动。
2. **未覆盖的浏览器场景**：底图切换上游 404/429/500、断网恢复、WebGL `contextlost`/`contextrestored` 没有单独的真实浏览器脚本；`controller.js` 有 4.5 秒回退与诊断计数，但无 E2E 断言。
3. **未量化指标**：真实 HTTP 缓存命中率、首张可见纹理时间、完整视口覆盖时间未逐场景量化；证据为请求计数/状态码、压力测试帧率/绘制耗时与 21 张截图。
4. **manifest 元数据瑕疵**：`place`/`meta` 在洛杉矶/移动端截图记录中未刷新；截图渲染与 `unit_timezone` 测试不受影响，后续重采可刷新。
5. **PWA shortcut `?slot=`**：`web/manifest.webmanifest` 保留了 `todaySunrise/todaySunset/tomorrowSunset` 快捷入口，但 `main.js` 当前不读取 `slot` 查询参数作为初始选中；本轮未改产品行为，列为待决定项（补实现或删除 shortcuts）。
6. **天文控制点**：USNO 站心月球数据不可达（`DESIGN_RESEARCH.md` 有记录），月球站心用 Meeus 47.a 样例与物理关系断言；银河为程序化简化绘制（IAU 银道坐标几何正确，但视觉不等同 NASA 真实星图纹理）。
7. **未在真机/其他浏览器验证**：只跑 Chromium + SwiftShader；Safari/Firefox 真机未覆盖。
8. **DESIGN_RESEARCH 不可访问站点**：weather.apple.com 403、USNO 不可达、Stellarium Web 超时、meteoblue/ventusky terms 403，已在研究文档中如实记录并改用可访问的 Apple Support、NASA SVS、IAU astroEDU 等来源。
9. **线上 CI 的 `real-network-smoke` 不进入 CI**：外部 Open-Meteo/Esri/OpenFreeMap 依赖网络，CI 的 Playwright 用离线 mock 保证确定性；线上 smoke 由本地手动 `--url=` 验证并记录在第六节。

## 八、交付清单

- 代码：`web/js/state/settings.js`、`theme.js`、`main.js`、`renderer.js`、`v5.css`、`index.html`、`manifest.webmanifest`、`sw.js`、`map/{controller,local-earth,polar-tiles,starfield,meteor}.js`、`core/{astro,scoring}.js`、`services/{weather,slots}.js` 等（提交 `2ec3fff`）
- 测试与 CI：`tests/unit_astronomy_v5.mjs`、`tests/e2e/{tile-cache-persistence,astronomy-layers,moon-orientation,theme-no-flash,first-paint-loading,ui-card-usability,meteor_long,astronomy_stress,real-network-smoke,capture_v5_screenshots}.mjs`、更新后的 10 脚本 `test:e2e`、`.github/workflows/ci.yml`、`tests/package.json`
- 截图与研究：`docs/screenshots/v5/`（21 张 + manifest）、`docs/research/`（15 张）、`DESIGN_RESEARCH.md`
- 报告：`SCREENSHOT_BUG_AUDIT_V5.md`、`TILE_CACHE_ARCHITECTURE_V5.md`、`ASTRONOMY_LAYER_AUDIT_V5.md`、`VISUAL_AUDIT_V5.md`、`TEST_REPORT.md`、更新后的 `AUDIT.md`/`VISUAL_AUDIT.md`/`COPY_AUDIT.md`/`BUGFIX_LOG.md`/`README.md`