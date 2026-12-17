# SCREENSHOT_BUG_AUDIT_V5 — 用户反馈 → 复现 → 根因 → 改动 → 回归 → 截图

- 审计日期：2026-12-17（Asia/Shanghai）
- 代码基线：V5 改动基于本地 `main` `74dac06`；本轮验证通过后提交的最终 SHA 记录在 `TEST_REPORT.md` 与 `docs/screenshots/v5/manifest.json`
- 唯一执行依据：`AFTERGLOW_AGENT_REBUILD_PROMPT_V5_MASTER.md`（V1–V4 合并 + 第 17–22 章）
- 真实浏览器：Playwright 1.66 / Chromium（SwiftShader WebGL），桌面 1440×900、移动 390×844
- 真实截图目录：`docs/screenshots/v5/`（21 张 JPEG + `manifest.json`）；修复前对照：`docs/screenshots/v3/before/`、`docs/screenshots/v3/after/`

本文件只记录可复核的事实。每个条目都给出复现路径、根因、实际改动的代码位置、回归测试名和截图/JSON 产物；无法复现或没有证据的部分单列在最后一节。

## 1. 首屏长期黑屏 / 空球 / 带坐标直达显示定位提示

- **用户反馈**：首屏地球长时间纯黑；链接带 `?lat=&lon=` 仍出现定位流程；加州等区域出现空球。
- **复现**：V3 版本打开页面，地图 style 依赖远程瓦片，慢网/瓦片失败时只有黑色 `background`；`?lat=23.1291&lon=113.2644` 时加载面板停留在“正在加载…”，无地球兜底。
- **根因**：
  1. 球体底层只有远程 Esri 影像瓦片，没有本地零网络兜底纹理；
  2. 首屏状态机把“地图/style 未就绪”和“天气未返回”混在一起，坐标直达分支被定位流程抢先；
  3. 极区 overlay 与全球底图共用一个 source，样式初始化被远程请求拖慢。
- **改动**：
  - `web/js/map/local-earth.js`：新增 `aglocal-earth://` 协议，用 `web/assets/earth-day.jpg` 实时生成 z0–z4 的 256px Web Mercator 低清瓦片，零网络可用；
  - `web/js/map/controller.js`：新增 `earth-fallback` 栅格层置于底层；`mapReady()` 改看 `styleLoadedOnce || isStyleLoaded()`，不被单个慢瓦片源卡死；错误/空态由地图诊断与重试按钮接管；
  - `web/js/main.js`：首选 `?lat=&lon=` 直达分支（校验有限值与经纬度范围），其次常驻城市，最后才定位；无坐标且定位被拒时自动落到常驻/默认城市；
  - `web/js/ui/renderer.js`、`web/index.html`：首屏加载骨架、`#map-state` 空态/失败态、重试按钮，不再用无限“正在加载…”。
- **回归测试**：`tests/e2e/first-paint-loading.mjs` 6 passed / 0 failed；`core.mjs` 19/0；`map.mjs` 6/0。
- **证据**：
  - `tests/e2e/artifacts/first-paint-loading/direct-loading.png`、`direct-loaded.png`、`direct-loaded.json`
  - `slow-tiles-early.json`、`slow-tiles-fallback.png`、`slow-tiles-loaded.png`（慢瓦片期间本地兜底可见，返回后切换到卫星层）
  - `weather-failure.json`（天气失败真实空态 + 重新加载按钮可重试）
  - `cold-start-geo-denied.json`（定位被拒自动落到默认城市）
  - 修复后截图：`docs/screenshots/v5/desktop-dark-home.jpg`、`mobile-dark-home.jpg`、`mobile-light-home.jpg`

## 2. 地球高倍缩放 / 旋转后纹理丢失与瓦片缓存失效

- **用户反馈**：广州 zoom 2.2 → 11 → 2.2、旋转 360° 后全球纹理丢失或重新下载；太阳参数变化导致全世界瓦片刷新。
- **复现**：V3 把太阳赤纬/直射经度拼进全球底图 URL 并调用 `setTiles()`，每次时间变化重建全球 source；缩放/旋转时 MapLibre 清空旧瓦片后出现空球。
- **根因**：
  1. 全球底图 URL 含动态参数（`?d=&l=`），任何太阳 bucket 变化都触发全量瓦片 URL 失效；
  2. `setTiles()` 改的是整个全球 source；
  3. 极区夜色预合成和普通全球底图未拆分；
  4. 底图切换先隐藏旧层，新层未加载完成时出现空窗。
- **改动**：
  - `web/js/map/polar-tiles.js`：`BASE_TILE_URLS` 固定为 Esri World Imagery / World Dark Gray Base / World Terrain Base 稳定 URL（只有 `{z}/{y}/{x}`）；极区预合成拆为 `agpolar-sat://overlay/{z}/{x}/{y}` 等独立协议，仅在 URL 末尾追加 `?d=<declination*2>&l=<10° bucket>`；
  - `web/js/map/controller.js`：三套全球底图 source 常驻（`satellite-imagery`、`base-dark-source`、`base-terrain-source`），切换只改 layer visibility/opacity；南/北独立 `polar-overlay-*` source 只由 `syncPolarOverlay()` 改 `setTiles`；`applyBaseStyle()` 新底图 `isSourceLoaded` 后才隐藏旧底图，4.5s 超时回退旧底图；`clearMapTileCache()` 改用 MapLibre 6 的 `style.tileManagers[*].clearTiles()` 并显式 `_updateSources` 重排当前视口（V5 自检发现的真实缺陷，见第 10 节）；
  - `web/sw.js`：Service Worker 预缓存补全 `system.css`、`v5.css`、`polar-tiles.js`、`local-earth.js` 等全部本地静态资源。
- **回归测试**：`tests/e2e/tile-cache-persistence.mjs` 6 passed / 0 failed；`astronomy_stress.mjs` 120.6s 通过。
- **证据**：
  - `tests/e2e/artifacts/tile-cache/cold-start.json`、`zoom-roundtrip.json`、`rotation-360.json`、`polar-bucket.json`、`cache-clear.json`
  - 缩放截图链：`earth-zoom-default.jpg`（z2.2）→ `earth-zoom-1.5x.jpg`（z3.3）→ `earth-zoom-2x.jpg`（z4.4）→ `earth-zoom-3x.jpg`（z6.6）→ `earth-zoom-11.jpg`（z11）→ `earth-zoom-max.jpg`（z19）→ `earth-rotated-zoomout.jpg`（真实拖拽后 z2.14）
  - manifest 中 `tileNet`：Esri 请求 37 → 73 → 103 → 148 → 183 → 195，全部 200；OpenFreeMap 矢量 9 → 14 → 24 → 30 → 41 → 42 全部 200
  - 压力测试 `tests/e2e/artifacts/astronomy-stress/stress-2min.json`：`drags=160`、`wheels=160`、`framesDelta=3070`、`fpsAvg=25.46`、`avgDrawMs=0.15`、`zoomRange=[1.44,5.97]`、`styleLoads=0`、`globalBaseSetTilesCalls=0`、`globalSourcesUnchanged=true`、`diagErrors/failed/badResponses/mapErrors` 全空

## 3. 左上角控件闪白、主题切换白闪、毛玻璃卡顿

- **用户反馈**：点击左上角控件会整页刷新闪白；切换深/浅色出现白屏或地图冻结；毛玻璃卡片发糊、掉帧。
- **复现**：V3 用 `location.reload()` 返回首页，整页重新加载；主题用 `localStorage` + 运行时 `data-surface` 切换，首帧先显示默认浅色再切深色；部分卡片使用高模糊 `backdrop-filter`。
- **根因**：
  1. 左上品牌按钮走整页导航；
  2. 主题状态分散（`theme-mode` 旧键 + 新设置），首个 rAF 前未预绘制；
  3. 过渡/模糊使用了高半径 backdrop blur。
- **改动**：
  - `web/index.html` 头部预绘制脚本：在样式与首次绘制前读取 `afterglow.settings.v1.skyMode`（兼容旧键），立即写入 `data-surface`/`data-sky-mode`/`colorScheme`/`meta theme-color`；
  - `web/js/state/settings.js`：唯一持久化来源 `skyMode`（`light` / `dark` / `sky`），默认 14 个独立图层开关与说明；
  - `web/js/state/theme.js`：只移除 `theme-switching`，不加全局过渡遮罩，不重建地图/星空实例；
  - `web/js/main.js`：`#brand-home` 改为同页 `preventDefault()` + `loadSite`/`easeTo` 返回常驻城市或全球视角；
  - `web/css/v5.css`：替代高模糊的实色/低透明度表面，切换过渡 <=160ms。
- **回归测试**：`tests/e2e/theme-no-flash.mjs` 6 passed / 0 failed。
- **证据**：`tests/e2e/artifacts/theme-no-flash/cold-start-dark.json`、`cold-start-light.json`、`theme-switch-samples.json`、`control-samples.json`、`glass-performance.json`、`theme-dark-controls.png`；截图 `desktop-dark-home.jpg` / `desktop-light-home.jpg` / `desktop-dark-settings.jpg` / `desktop-light-settings.jpg` / `mobile-dark-settings.jpg`。

## 4. 月亮出现在太平洋 / 相位与朝向错误

- **用户反馈**：地图上把太平洋里的“月球下点”标记当成月亮；天空中的月亮旋转后翻面、位置和相位不对。
- **复现**：V3 的默认月相标记是地理下点（`sublunarPoint`）Symbol，位于太平洋经纬度；星空层月亮按相机 2D 固定方向绘制，相机旋转时亮面不随太阳方向转。
- **根因**：
  1. “月球下点”和“天空月亮本体”混为同一概念，默认开启下点标记；
  2. 月相角度用错参考（只看日地距离/固定半球），没有按日—月—观测点几何；
  3. 未计算观测点站心视差与地平坐标，直接把地心赤经赤纬当地平坐标；
  4. 月亮亮边 theta 没有按当地太阳 ENU 方向投影。
- **改动**：
  - `web/js/map/starfield.js`：`moonPosition` 用 Meeus 低精度月历 + 站心视差与大气折射；相位按日月黄经差计算并处理 `>0.9995` 归零；亮边 `theta` 用当地太阳 ENU 方向投影重写；月亮只做天空穹顶绘制的天体本体；
  - `web/js/map/controller.js`：月亮下点独立为 `celestial-moon` 地图 symbol，文案明确“月球下点”，默认关闭，与 `showMoonBody` 完全分离；新增 `showSublunarPoint` / `showSubsolarPoint` 独立开关；
  - `web/js/state/settings.js`：`showMoonBody`、`showSublunarPoint`、`showSunBody`、`showSubsolarPoint` 各自持久化。
- **回归测试**：`tests/e2e/moon-orientation.mjs` 6/0；`tests/unit_astronomy_v5.mjs` 10/0；`sun.mjs` 7/0（当日月本体与直射点分离断言）。
- **证据**：
  - `tests/e2e/artifacts/moon-orientation/moon-phases.json`、`moon-rotation.json`、`moon-time-series.json`、`moon-visible.png`、`moon-bearing-0.png`、`moon-bearing-120.png`
  - 实测月相：2026-12-09T00:52Z phase≈0 / illum 0.0016；2026-12-17T05:43Z phase 0.25 / illum 0.5；2026-12-24T01:28Z phase 0.5 / illum 0.9988；2026-12-30T18:59Z phase 0.75 / illum 0.5001（`unit_astronomy_v5` 断言）
  - LA 2026-12-17T05:00Z 站心：elevation 32.99°、azimuth 244.01°、parallax 0.93568°（`starfield.getDebugInfo`）
  - 四张真实月相截图：`moon-waxing-crescent.jpg`、`moon-first-quarter.jpg`、`moon-full.jpg`、`moon-last-quarter.jpg`（洛杉矶 2026-12-09T17:00Z / 2026-12-17T03:00Z / 2026-12-24T03:00Z / 2026-12-30T14:00Z）
  - 压力测试中月亮可见样本 12 次，`moonMoveSpanPx=1562.9`、`thetaSpanRad=4.206`，无翻面/反向抖动

## 5. 太阳重复表达、直射点与本体混淆

- **用户反馈**：页面有多个“太阳”，地图 symbol、星空 dome、晨昏线混在一起，不知道哪个是本体哪个是直射点。
- **复现**：V3 把太阳直射点 marker 与太阳本体都叫“太阳”，默认同时显示；星空里的太阳球半径/位置压在地球圆盘上或永远不可见。
- **根因**：地图层 `celestial-sun`（地理直射点）与星空层太阳本体（当地天穹）没有在数据/开关/文案上拆开；dome 参数压缩让小视口看不到太阳；高缩放时太阳仍悬浮在局部地图上。
- **改动**：
  - `web/js/map/starfield.js`：`domeParams` 压缩与边界约束，使太阳正午在广州视口可见；高缩放 `z>=5.35` 自动隐藏太阳本体；太阳绘制只在当地地平线上且有独立 `showSunBody` 开关；
  - `web/js/map/controller.js`：地图 `celestial-sun` 只表示太阳直射点，标签“太阳直射点 N/Sx.x°”，默认关闭，`showSubsolarPoint` 独立；
  - `web/js/state/settings.js`、`web/js/ui/renderer.js`：设置中心说明文案与图例分开命名。
- **回归测试**：`tests/e2e/sun.mjs` 7/0；`astronomy-layers.mjs` 9/0。
- **证据**：`tests/e2e/artifacts/sun/sun-guangzhou-noon.json`、`sun-guangzhou.json`、`sun-seasons.json`、`sun-limb.json`；截图 `desktop-dark-sun-noon.jpg`（广州 2026-12-17T04:15Z 正午太阳可见）、`desktop-dark-geo-markers.jpg`（太阳直射点 + 月球下点独立图层）。

## 6. 银河方向 / 银道面 / 赤道与黄道几何错误

- **用户反馈**：银河像随机雾带；银心方向与真实星空不符；地理赤道、天球赤道、黄道、银道面混在一起，没有独立开关。
- **复现**：V3 星空背景只有程序化星云噪声，没有银道坐标变换；地图上只有一条模糊“赤道”，无法区分地表 0° 纬线和天球赤道。
- **根因**：缺少 J2000 赤道 ↔ 银道坐标矩阵；没有独立星空参考线图层；地图与星空参考系没有拆开。
- **改动**：
  - `web/js/core/astro.js`：实现 J2000 赤经赤纬 ↔ 银经银纬正反变换（用 IAU J2000 银心/北银极常数）与黄道转换；
  - `web/js/map/starfield.js`：按真实银道坐标绘制银河带、银心增亮与暗尘，新增天球赤道（Dec=0）、黄道（黄纬 0）、银道面（b=0）独立图层；银河方向与银心、银道面共享同一坐标矩阵；
  - `web/js/map/controller.js`：`geographic-equator` 独立为地表 0° 纬线 GeoJSON 线层，与星空天球赤道完全无关；
  - `web/js/state/settings.js`、`renderer.js`：`showMilkyWay`、`showCelestialEquator`、`showEcliptic`、`showGalacticPlane`、`showGeographicEquator` 独立开关与说明，默认关闭辅助参考线，保留银河默认开启。
- **验证数据**：
  - `galacticToEquatorial(0,0) = [266.4049948, -28.9361740]`（银心，IAU J2000）
  - `galacticToEquatorial(0,90) = [192.85948, 27.12825]`（北银极；与北天极夹角 62.87°）
  - J2000 平黄赤交角 23.43929111°；2026 二至二分太阳赤纬误差 ≤0.001°（`unit_astronomy_v5`）
- **回归测试**：`tests/unit_astronomy_v5.mjs` 10/0；`tests/e2e/astronomy-layers.mjs` 9/0；`theme-no-flash` 中无星空实例重建。
- **证据**：截图 `desktop-dark-reference-lines.jpg`（天球赤道 + 黄道 + 银道面）、`desktop-dark-geo-markers.jpg`（地理赤道 + 太阳直射点 + 月球下点）；`tests/e2e/artifacts/astronomy-layers/reference-lines-on.png`、`default-layers.json`；研究对照 `docs/research/astro_nasa_svs_deep_star_maps_2020.jpg`、`astro_nasa_multiwavelength_milky_way.jpg`、`astro_iau_astroedu_sky_at_your_fingertips.jpg`（详见 `DESIGN_RESEARCH.md`）。

## 7. 流星频率过高、关闭开关的数组属性错误、浅色主题被强行暂停

- **用户反馈**：流星满屏；关闭后仍有残留/报错；浅色主题下行为异常。
- **复现**：V3 流星间隔 2–4 秒，多个活动流星同时存在；关闭逻辑只清 `state.meteor` 单数/未清 `active` 数组；浅色主题直接暂停。
- **根因**：调度器频率常量错误；关闭清理路径访问错误属性名；主题与流星开关耦合。
- **改动**：
  - `web/js/map/meteor.js`：首颗等待 55–120 秒，之后间隔 130 秒–52 分钟（均值约 24 分钟），同屏硬上限 1，活动数组单颗；关闭时立刻清空 active/队列/RAF/canvas；后台标签页与 `prefers-reduced-motion` 暂停；浅色主题不再强制关闭，由独立 `meteors` 开关控制（默认开）；
  - `web/js/main.js`：`meteor.setSurface(theme.getSurface())` 同步外观，仅用于配色；
  - `web/js/state/settings.js`：`meteors` 独立持久化。
- **回归测试**：`tests/e2e/meteor.mjs` 7/0；`tests/unit_meteor.mjs` 5/0；10 分钟长测通过。
- **证据**：
  - `tests/e2e/artifacts/meteor/long.json`：`durationMs=600000`、`elapsedSec=600`、`total=1`、`maxActive=1`、`peakActive=1`、`clusters=0`、`sampleCount=2274`、`errors=[]`、`failed=[]`、`badResponses=[]`；首颗在 t=117s，下一颗倒计时 633s，符合设计；
  - `long-spawn-1.png`（长测真实生成截图）
  - `tests/e2e/artifacts/meteor/meteor-failure` 为旧失败产物，不作为通过依据。

## 8. 产品元数据“今晚”/火烧云文案、时区固定偏移、设置中心与右侧天气面板

- **用户反馈**：页面的产品介绍/标题仍写“今晚”；四个时段用固定 UTC offset；设置中心混乱、天气面板卡片堆叠。
- **复现**：V3 `README.md`、`manifest.webmanifest`、`index.html` 与 UI 部分文案写“今晚”“火烧云预测”；`slotcalc` 以固定偏移组织当地日期；设置面板分组/开关名称不清；四张大卡片占满手机首屏。
- **根因**：产品定位未统一为“全球霞光观赏预报”；事件时间未用 IANA 时区；UI 未做信息层级压缩。
- **改动**：
  - `web/index.html`、`web/manifest.webmanifest`：产品名统一 `Afterglow · 全球霞光观赏预报`；描述/OG/Twitter 不再出现“今晚”；`theme_color`/`background_color` 改 `#FAF9F5`；PWA shortcuts 保持中性朝霞/晚霞；
  - `web/js/core/slotcalc.js`、`web/js/services/slots.js`：当地日期/事件时间用 IANA 时区（`Intl.DateTimeFormat`）逐日计算，正确跨午夜与 DST；
  - `web/js/core/scoring.js`：去掉“希望很小/希望不大/别专程跑”等不自然文案，保留可操作的“不建议专程前往”等自然表述；
  - `web/js/state/settings.js`、`web/js/ui/renderer.js`、`web/css/v5.css`：设置中心 7 分组（外观与显示 / 默认常驻城市 / 地球地图图层 / 天空与天文 / 辅助参考线 / 单位与时间 / 恢复与缓存），14 个独立开关带一句说明，参考线分组默认折叠且操作不折回；右侧面板改为 2×2 紧凑时段卡（单卡 <=96px）、六格天气速览、高级详情默认折叠；移动端抽屉可滚动。
  - `web/js/ui/renderer.js`：当地时钟 `#place-clock` 显示所选地点时间；数据时间与坐标明确。
- **回归测试**：`tests/e2e/ui-card-usability.mjs` 6/0；`tests/e2e/core.mjs` 19/0；`tests/unit_timezone.mjs` 12/0；`tests/unit_assessment.mjs` 9/0；`tests/unit_astronomy_v5.mjs` 10/0。
- **证据**：`tests/e2e/artifacts/ui-card-usability/desktop-cards.json`、`desktop-cards.png`、`mobile-cards.png`、`mobile-layout.json`、`mobile-settings.json`、`mobile-settings.png`、`settings-desktop.json`、`advanced-open.json`、`slot-switch.json`；`first-paint-loading/timezone-new-york.json`（America/New_York、UTC-5）；截图 `desktop-dark-settings.jpg`、`desktop-light-settings.jpg`、`mobile-dark-settings.jpg`。

## 9. 深色/浅色外观与真实昼夜解耦、浅色不是纯白白板

- **改动**：`theme.setSun()` 只更新天色过渡变量与星空军用天色，不改 `data-surface`；浅色主题使用 `#FAF9F5` 暖白表面与深色文字，地图太空背景仍为深空+真实夜半球遮罩；`web/js/map/controller.js` 的 `night-shading` 随太阳直射点重绘；`web/css/tokens.css` 与 `v5.css` 的浅色 token 保持层次。
- **证据**：`desktop-light-home.jpg`、`mobile-light-home.jpg`（真实浅色 UI + 地球卫星纹理可见）、`desktop-light-settings.jpg`；`theme-no-flash` 断言切换前后地图/星空实例保持、无白帧、无 `theme-switching` 遮罩。
- **注**：`tests/e2e/artifacts/theme-no-flash/glass-performance.json` 记录主面板/HUD/设置无高模糊 `backdrop-filter`，主题过渡 <=160ms。

## 10. V5 执行期间新发现并修复的真实问题（非用户原始反馈）

### 10.1 清全部缓存没有真正清理 MapLibre 6 瓦片缓存

- **发现方式**：阅读 vendored `maplibre-gl.mjs` 发现 MapLibre 6.22 使用 `style.tileManagers`，旧代码只遍历 `style.sourceCaches`，因此 `clearMapTileCache()` 实际是空操作。
- **改动**：`clearMapTileCache()` 遍历 `style.tileManagers[*].clearTiles()`，保留旧版 `sourceCaches` 兼容；清零后显式调用 `map.style._updateSources(...)` 把当前视口重新排入加载队列并 `triggerRepaint()`。`diagnostics` 新增 `tileCacheClears` / `lastTileCacheClearCount`。
- **回归**：`tile-cache-persistence.mjs` 第 5 步新增断言 `tileCacheClears >= 1` 且清全部缓存后当前视口 Esri 瓦片重新请求（`newRequests`）；6/0 通过；产物 `tests/e2e/artifacts/tile-cache/cache-clear.json`。

### 10.2 真实截图误发黑的根因：测试夹具在 `mockTiles:false` 时仍 mock 了 Esri 瓦片

- **现象**：V5 截图中移动端深色/浅色曾出现“地球黑球、顶部少量亮斑”，桌面正常；重启浏览器后时好时坏。
- **定位证据**：
  - 读取 `night-shading` CanvasSource：广州像素 alpha 正确、纹理存在且 tiles state=loaded；
  - 读回卫星瓦片 GPU 纹理：正常上下文 `texture.size=[256,256]`、像素 `[42,116,129,255]`；发黑上下文所有卫星瓦片 `texture.size=[1,1]`、像素 `[0,0,0,0]`；
  - 隐藏 `satellite-imagery` 后露出 `earth-fallback` 明亮地球，说明是卫星瓦片被替换成 1×1 透明 PNG，而非夜半球层；
  - 追踪 `tests/e2e/lib.mjs`：`mockTiles:false` 只跳过 `context.route`，但 `page.route` 里仍对 `server.arcgisonline.com` / `basemaps.cartocdn.com` 返回 `PNG_1X1`；是否命中取决于 Service Worker 是否已接管（SW 发起的请求绕过 page.route），导致首屏随机亮/黑。
- **改动**：
  - `tests/e2e/lib.mjs`：`mockTiles:false` 时为栅格瓦片主机 `route.continue()`（仍优先执行 `overrides.handler`），真实网络瓦片稳定进行；`mockTiles:true` 保持离线 CI 确定性；
  - `tests/e2e/astronomy-layers.mjs` 第 8 步保留窄屏首屏夜半球 CanvasSource 纹理上传/停止播放断言（作为防御性回归）；
  - `web/js/map/controller.js` 保留 `refreshNightTexture` 的 pause 后 `triggerRepaint` 与 `ensureNightTexture` 重试加固（慢首屏下纹理上传鲁棒性，非本次黑球根因）。
- **验证**：修复后同一 Chromium 连续创建 3 个桌面上下文 + 3 个移动（dpr1/no-emu）+ 3 个移动 dpr1/isMobile，中心区域平均亮度稳定为 67.3 / 85.6 / 85.6（此前第二个起降到 3.5–3.6）；重新采集 21 张 V5 截图全部明亮，`mobile-light-home.jpg` 由黑球变为正常地球（123,485 B）；`capture_v5_screenshots.mjs` 在移动端前重启浏览器避免 WebGL 上下文回收。

### 10.3 版本戳校验把导航链接误判为静态资源

- **发现**：V5 品牌按钮改为 `<a id="brand-home" href="./">`（支持新标签页打开但 JS 拦截同页返回），`scripts/stamp_assets.mjs --check` 把 `href="./"` 当成缺少 `?v=` 的本地引用而失败。
- **改动**：校验循环只检查 `.css/.js/.webmanifest/.svg/.png` 静态资源；导航链接跳过。`node scripts/stamp_assets.mjs --check` 通过（最终戳见 `TEST_REPORT.md`）。

### 10.4 Service Worker 预缓存清单缺文件

- **发现**：`web/sw.js` 的 `SHELL_ASSETS` 缺少 `css/system.css`、`css/v5.css`、`core/compass.js`、`core/nighttile.js`、`core/siteTime.js`、`map/local-earth.js`、`map/polar-tiles.js`，离线首次打开可能缺少模块。
- **改动**：补齐全部本地静态资源，统一版本戳由 `scripts/stamp_assets.mjs` 维护。

## 11. 未复现 / 未覆盖 / 限制

- **未复现**：本次未能取得 V3 用户在真实手机上截到的具体“首屏黑屏”原始截图（仓库仅有 V3 before 桌面截图与 `baseline.json`）；以 V3 代码路径与 V5 测试复现为准。
- **未覆盖的场景**（与 `TEST_REPORT.md` 第八节一致）：
  - 底图切换上游 404/429/500、断网恢复、WebGL `contextlost`/`contextrestored` 的逐场景量化未单独跑真实浏览器脚本；`controller.js` 有 `getDiagnostics` 计数与 fallback 逻辑，但无自动化用例；
  - 浏览器真实 HTTP 缓存命中率、首张可见纹理时间、完整 viewport 覆盖时间未逐场景量化（仅记录请求数/状态码与压力测试帧率）；
  - USNO 站心月球控制点未取得，月球站心验证以 Meeus 47.a 样例与内部一致性断言为准；
  - 真实网络长时测试只跑了本地 Chromium，未在真机 Safari/Firefox 上跑。
- **测试环境限制**：SwiftShader 软渲染下 2 分钟压力测试均值 25.46 FPS，不代表实体 GPU 性能；CI 结果以 GitHub Actions 实际运行与线上 smoke 为准（见 `TEST_REPORT.md`）。