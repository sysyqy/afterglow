# BUGFIX_LOG.md — V5 更新（2026-12-17）

> 本节记录 V5（基于 `main` `74dac06`）的改动，下方保留 V3 修改记录。版本戳最终写入 `202612171437`（`node scripts/stamp_assets.mjs --check` 通过）；最终提交 SHA 与 CI/线上结果见 `TEST_REPORT.md`。

## V5 一、核心代码整改

- **设置与主题**：`web/js/state/settings.js` 单一 `skyMode` 来源 + 14 个独立图层开关（`LAYER_DEFS` map 6 / sky 5 / reference 3），旧键迁移；`theme.js` 移除 `theme-switching` 全局遮罩，只改 surface token，不重建地图/星空；`index.html` 首帧前预绘制主题。
- **加载状态机**：`main.js` 首选有限值校验后的 `?lat=&lon=` 直达，其次常驻城市、定位、默认；`renderer.js` 加载/空态/天气失败重试按钮、当地时间 `#place-clock`、设置中心七分组与 `<details>` 保持、四时段紧凑卡；`index.html`/`v5.css` 承载 `#map-state` 与 V5 组件层。
- **地图底图与缓存**：`polar-tiles.js` 全球底图 URL 固定（Esri Imagery/Dark Gray/Terrain Base），新增 `agpolar-*://overlay/{z}/{x}/{y}?d=&l=` 独立 overlay；`local-earth.js` 新增 `aglocal-earth://tile/{z}/{x}/{y}` 本地兜底；`controller.js` 三套全局 source 常驻、切换 opacity/visibility 并等待新源 loaded（4.5s 超时回退）、极区独立 `setTiles`、地理赤道/直射点/月球下点独立图层、夜半球 CanvasSource 刷新加固；`clearMapTileCache()` 修复 MapLibre 6 `style.tileManagers` + `clearTiles()` + 显式 `_updateSources`，新增诊断字段。
- **月亮/太阳/银河/参考线**：`astro.js` 银道↔赤道、黄道变换；`starfield.js` Meeus 月历 + 站心地平坐标（视差/折射）+ 日月黄经差相位（`>0.9995` 归零）+ 太阳 ENU 亮边方向 + 银河/银心/暗尘 + 天球赤道/黄道/银道面独立绘制 + 太阳高缩放 `z>=5.35` 隐藏。
- **流星**：`meteor.js` 首颗 55–120s、之后 130s–52min、同屏 1 颗、关闭即清空 active/queue/RAF/canvas；浅色主题不暂停仅换配色；`main.js` 同步 `meteor.setSurface`。
- **Service Worker/资源戳**：`sw.js` 补齐 `system.css`、`v5.css`、`compass.js`、`nighttile.js`、`siteTime.js`、`local-earth.js`、`polar-tiles.js` 预缓存；`stamp_assets.mjs` 校验只检查 `.css/.js/.webmanifest/.svg/.png`，忽略导航链接 `./`；最终戳 `202612171437`。

## V5 二、测试中真实发现并修复的问题

1. **对拍文案不一致**：`scripts/validate_astro.py` 23/23 通过后，Python/JS 对拍失败 2 项（旧“希望很小，不建议专程出门” vs 新“条件很差，不建议专程前往”）；同步 `src/afterglow/physics/consensus.py` 与 `docs/algorithm.md` 后 1021/1021 通过。
2. **清全部缓存空操作**：读 vendored MapLibre 6.22 发现 `style.sourceCaches` 已不存在；改 `style.tileManagers` 后仍不重下当前视口，最终加显式 `_updateSources(...)`；`tile-cache-persistence.mjs` 加 `tileCacheClears >= 1` 与清后重新请求断言，6/0 通过。
3. **截图夹具黑球**：`tests/e2e/lib.mjs` 在 `mockTiles:false` 仍 `page.route` 返回 1×1 透明 PNG，读回 GPU 纹理确认 `size=[1,1]`；改为 `route.continue()` 后连续 3 桌面 + 3 移动上下文中心亮度 67.3/85.6/85.6；重采 21 张截图全部正常；`capture_v5_screenshots.mjs` 移动端前重启浏览器避免 WebGL 上下文耗尽。
4. **页面版本戳误判**：`<a href="./">` 品牌链接被 stamp 校验当成本地静态资源；限制扩展名后通过。
5. **首轮完整 E2E 的 `sun.mjs` setup 瞬态 45s 超时**：单独重跑 7/7，随后完整重跑 10 脚本全过；作为观察项如实记录（见 `TEST_REPORT.md`）。

---

# V3 历史记录（保留，供对照）

# 修改记录（2026-12-17 V3 质量重建）

版本戳：`202612170430`（`web/sw.js` 与全部本地资源 `?v=` 同步，`node scripts/stamp_assets.mjs --check` 通过）
代码提交：`5ba5879`（V3 主体重建）、`50069fb`（极区 Response 流修复、流星同屏硬上限、Python 对拍文案同步、E2E 时序稳定化）、`4714bf9`（收藏标签与地图无障碍文案残留清理）
文档与截图提交：见 `git log -3 --oneline`（报告、视觉验收截图与 manifest 在代码提交之后落库）
验证范围：`npm test`、Python/JS 对拍、`python scripts/validate_astro.py`、`npm run test:e2e`、10 分钟流星长测、真实浏览器 29 张截图验收

## 一、定位、文案与 IANA 时区（提交 `5ba5879`）

- **统一产品定位**：`web/index.html` 的 title 改为 `Afterglow · 全球霞光观赏预报`；description、keywords、OG、Twitter、JSON-LD、`web/manifest.webmanifest` 的 name/short_name/description/shortcuts、`README.md`、`pyproject.toml`、`tests/package.json`、导出纯文本与 OG 图统一为“全球霞光观赏预报 / Sunrise & Sunset Glow Forecast”，清除写死的“今晚/今早/明早/明晚”和“火烧云指数”。
- **四时段标签按地点 IANA 时区动态生成**：新增 `web/js/core/siteTime.js`，封装 `Intl.DateTimeFormat` 的 IANA 时区校验、当地日历日、UTC 偏移标签、日历日差、DST 感知的 UTC 时刻计算；`web/js/services/slots.js` 用它生成 `今天清晨 · 朝霞 / 今天傍晚 · 晚霞 / 明天… / 具体当地日期`，事件已结束追加 `已结束`，当前窗口标 `观赏时段进行中`；`viewmodel.js` 补数据卡当地时区标签。
- **修复跨时区与边界条件**：浏览器时区与地点时区不同、当地凌晨/正午/傍晚/午夜、事件已过/未发生、跨日跨月跨年、DST 开始/结束日、南北半球季节相反、特罗姆瑟极昼与极夜、时区数据库缺失回退。新增 `tests/unit_timezone.mjs`，12 项全部通过。
- **清理结论中的旧模型与概率暗示**：`web/js/core/scoring.js` 删除“没有火烧云”“三模型分歧大”等表述，改为“晴空微霞，缺少成片的受光云层”“预报数据存在分歧”“霞光以干净的粉紫天际线为主”；`src/afterglow/physics/consensus.py` 三处对应字符串同步，Python/JS 对拍由 3 项失败恢复为 1021/1021 全过。
- **修复 GitHub About 之外的文档口径**：`README.md` 去掉 CARTO、旧 jpg 截图链接与过时描述，补充三套 Esri 底图、极区协议与 `unit_polar.mjs` 测试命令；`COPY_AUDIT.md` 记录逐项修改与全仓残留复核。

## 二、太阳视觉与投影（提交 `5ba5879`）

- **根因**：旧 `web/js/map/starfield.js` 的背景太阳固定在屏幕右上方空域，用平面圆盘 + 日冕 + 横向/纵向眩光条绘制，既不随 MapLibre 相机方位/缩放变化，也不判断是否被地球遮挡。
- **重写投影**：太阳方向按日期计算后，与 MapLibre globe 相机共享中心、FOV、主点做 3D 球面透视投影；仅当太阳投影落在地球圆盘外侧球缘时显示，被地球遮挡、位于相机背后或 `zoom >= 5.35` 局部地图视图中隐藏。
- **重写外观**：删除 `streakH/streakV` 十字眩光；日面采用更紧的边缘 `smoothstep`、临边亮度 `pow` 与短距离双层光晕，降低过曝；保留地图上的 `celestial-sun` 直射点地理标记并在文案中区分“直射点标记”与“天空太阳本体”。
- **验证**：`tests/e2e/sun.mjs` 8 项通过（夜半球球缘、正午/午夜、高缩放、南北半球与四季、平移相机、广州日出日落前后、直射点坐标一致、无控制台错误）；`visual_audit.mjs` 实拍 `sun-limb-dark.png`（`visible=true, x=1131.3, y=476.6, radius=6.21, occluded=false, f=0.956`）与 `sun-guangzhou-dawn.png`（`visible=false, occluded=true`）。

## 三、流星系统重写（提交 `5ba5879`、`50069fb`）

- **根因**：旧 `web/js/map/meteor.js` 每 2–4 秒随机生成 1–2 颗，并有概率一次生成 3–18 颗，形成满屏流星雨；`setEnabled(false)` 写成 `state.meteor = []`，真实数组 `state.meteors` 没有清空，关闭后仍会残留活动流星。
- **频率与数量**：新实现使用指数分布间隔并钳制在 130 秒–52 分钟（均值约 24 分钟），首次出现等待 55–120 秒；`emit` 前增加 `if (state.active.length >= 1)` 硬性保护，若仍有活动流星就推迟到下一轮；`pickMeteorStyle` 分淡/中/亮/火流星，持久余迹每会话最多一次。
- **生命周期与暂停**：统一 `canRun()` 与 `clearAll()`；`setEnabled(false)`、`setSurface('light')`、页面 `hidden`、`prefers-reduced-motion: reduce` 都会取消 RAF、清空 active/queue/persistent 与画布；恢复后重新安排 55–120 秒安静窗口。
- **验证**：`tests/unit_meteor.mjs` 5/5；`tests/e2e/meteor.mjs` 7/7；`tests/e2e/meteor_long.mjs` 600 秒长测记录 `total=1, peakActive=1, maxActive=1, clusters=0, sampleCount=2276, errors=[], failed=[]`；真实浏览器 `meteor-event.png` 等待 74 秒捕获 `active=1, peakActive=1, totalSpawned=1, clusters=0`，此前错误报“关闭后残留”的清理断言已通过。

## 四、地球底图、边界、极区与单源渲染（提交 `5ba5879`、`50069fb`）

- **删除双底图结构与静态球壳**：移除 `web/assets/earth-day.jpg` 在 `web/js/map/controller.js` 中的低倍 `globe-imagery` 球面贴图源和旧 `polarImg` 极冠贴片；z=4.35 不再进行“静态全球图 → Esri 瓦片”切换。卫星/暗色/地形三套底图各只有一个栅格源：Esri World Imagery、World Dark Gray Base、World Terrain Base。
- **暗色底图去 CARTO**：CARTO `@2x` 返回 `API KEY REQUIRED`，更换为 Esri `Canvas/World_Dark_Gray_Base/MapServer`（maxzoom 16，署名 `Dark Gray Canvas © Esri`）；README 与文案审校同步清理。
- **行政边界单源贴合球面**：国界与省界都来自 OpenFreeMap `openmaptiles` 矢量源 `boundary` source-layer，使用同一 MapLibre globe camera；不额外叠 GeoJSON 平面边界；`tests/e2e/map.mjs` 验证缩放 z=4.34→4.36 影像源不变、三套底图都走极区协议、多区域多缩放 `project/unproject` 往返误差 < 0.002°。
- **极区逐像素预合成**：新增 `web/js/map/polar-tiles.js`，注册 `agpolar-sat://`、`agpolar-dark://`、`agpolar-terrain://` 自定义协议；在任意与 `|lat| > 77°` 相交的极区瓦片逐像素按太阳高度角预合成夜色，并用 raster shader 正/逆变换补偿 raster paint，避免双重压暗。
- **极区交接与色冠**：`night-overlay.js` 导出 `POLAR_BAKE_LAT=77`、`POLAR_FULL_LAT=80`、`polarNightKeep`，77–80° 渐退，77° 以上夜色 canvas 透明；`controller.js` 增加 10° 经度桶参数 `l` 与半度赤纬桶 `d`，`syncPolarDeclination` 在桶变化时对当前底图 `setTiles` 重载；极冠代表色在 83.5°–84.5° 平滑过渡，避开格陵兰 83.6°N 陆地。
- **修复 Response 流复用**：最终 E2E 复跑暴露 `processPolarTile` 先 `res.blob()` 后 `res.arrayBuffer()` 造成 `body stream already read`；改为一次 `res.arrayBuffer()` 复用 buffer，按 `content-type` 创建 Blob 解码；`unit_polar.mjs` 5/5 与全套 E2E 通过。

## 五、统一 UI 与响应式（提交 `5ba5879`）

- 新增 `web/css/system.css`（在旧样式之后最后加载），重新定义 matte instrument 设计系统：统一字体栈、12/14/16px 圆角和 4/8/12/16/20/24px 间距，统一按钮/分段控件/输入框/卡片/抽屉/弹窗规格，去除 `backdrop-filter` 玻璃模糊，浅色纯白底 + 深蓝灰字，深色 `#101827` 底 + `#f0f4fa` 字。
- 统一面板、设置中心抽屉、导出工坊、搜索下拉、地图缩放/全屏控件、移动端底部抽屉的层级与对齐；清理重复阴影、渐变和发光。
- 复验发现 E2E 中主题切换固定等待 500ms 会在慢帧时读到过渡中间色，测试改为 `waitForFunction` 等待目标样式；`core.mjs` 19 项全过，包含桌面/手机浅色与深色、无横向溢出、无重叠、抽屉、导出 PNG 与 JSON、复制与分享路径。

## 六、缓存、Service Worker 与 CI（提交 `5ba5879`、`50069fb`）

- 版本戳统一为 `202612170430`，`web/sw.js` 缓存键与页面资源 URL 同步；`node scripts/stamp_assets.mjs --check` 通过。
- 数据缓存键 `afterglow.site-cache.v4`，旧 SWR 缓存刷新后会重绘四时段与当前卡片；`core.mjs` 验证手动刷新会重新请求并更新缓存、清缓存后 localStorage 被移除。
- 测试产物目录 `tests/e2e/artifacts/` 加入 `.gitignore`；旧 18 个 E2E 脚本移入 `tests/e2e/legacy/`，新回归拆分为 `core.mjs`、`map.mjs`、`sun.mjs`、`meteor.mjs`、`meteor_long.mjs`、`visual_audit.mjs`，公共工具与离线 fixtures 放在 `tests/e2e/lib.mjs`、`tests/e2e/fixtures/`。
- 修复 `.github/workflows/ci.yml` 中 `unit_meteor` 与 `unit_polar` 的缩进错误；新增 `e2e` job 安装 Chromium 并运行 `npm run test:e2e`，失败上传 `tests/e2e/artifacts` 截图与 trace；`build`、`deploy` 依赖 `verify` 与 `e2e`。

## 七、文档、截图与归档（本轮最终提交）

- `AUDIT.md`、`BUGFIX_LOG.md`、`TEST_REPORT.md` 按 V3 最终实测重写；新增 `VISUAL_AUDIT.md`；更新 `COPY_AUDIT.md`。
- 旧根目录 `docs/screenshots/*.jpg` 10 张移入 `docs/screenshots/legacy-v2/` 保留历史；V3 改造前 20 张基线图在 `docs/screenshots/v3/before/`，改造后 29 张真实截图与 `manifest.json` 在 `docs/screenshots/v3/after/`。
- 视觉验收 manifest 记录 `commit: 50069fb`、每张图的地点/经纬度/IANA 时区/视口/主题/缩放/场景，`errors: []`、`failed: []`。

## 未改动项

- 未改 `src/afterglow` 物理算法本体（只在 `consensus.py` 同步三处结论/诊断文案以通过双端对拍）；未改预报、地形、气溶胶（AOD）数据接口或评分公式。
- 未新增后端、统计、广告或追踪 SDK。
- 未在 Firefox、Safari、iOS/Android 真机执行完整回归，相关边界见 `AUDIT.md` 与 `TEST_REPORT.md`。