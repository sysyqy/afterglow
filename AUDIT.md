# AUDIT.md — V5 更新（2026-12-17）

> 本节记录 V5（V1–V4 合并 + 第 17–22 章）全量整改的审计结论；下方保留 V3 审计作为历史记录。详细复现与证据见 `SCREENSHOT_BUG_AUDIT_V5.md`、`TILE_CACHE_ARCHITECTURE_V5.md`、`ASTRONOMY_LAYER_AUDIT_V5.md`、`VISUAL_AUDIT_V5.md`、`DESIGN_RESEARCH.md` 与 `TEST_REPORT.md`。

V5 基于 `main` `74dac06` 工作区完成，覆盖以下审计项：

1. **产品与文案**：产品统一为 `Afterglow · 全球霞光观赏预报`；清掉元数据/界面中剩余“今晚”表述（`web/manifest.webmanifest` 主题色改 `#FAF9F5`，`index.html` 初始 `theme-color` 同步）；裁决文案由“希望很小/别专程跑”统一为“条件很差/不建议专程前往”等自然表述，并同步 `src/afterglow/physics/consensus.py` 与 `docs/algorithm.md`，修复 Python/JS 同源对拍 2 项失败（复跑 1021/1021）。
2. **月亮与太阳**：拆分“天空月亮本体（`showMoonBody`）”与“月球下点（`showSublunarPoint`，默认关）”、拆分“天空太阳本体（`showSunBody`）”与“太阳直射点（`showSubsolarPoint`，默认关）”；月亮用 Meeus 月历 + 站心视差/折射 + 日月黄经差相位（`>0.9995` 归零）+ 当地太阳 ENU 亮边方向；太阳高缩放 `z>=5.35` 自动隐藏。
3. **天文图层**：14 个独立开关（`LAYER_DEFS` 三组：地球地图 6 / 天空天文 5 / 辅助参考线 3），新增地理赤道、天球赤道、黄道、银道面独立表达；银河/银心/银道面用同一 IAU J2000 银道坐标变换；旧 `showCelestial` 读取时迁移清除。
4. **地球与瓦片缓存**：三套全球底图稳定 URL 常驻，切换只改可见性并在新源 loaded 后隐藏旧层（4.5s 超时回退）；极区夜色拆为独立 `agpolar-*://overlay/{z}/{x}/{y}?d=&l=`，只在跨 bucket 时对 overlay `setTiles()`；新增 `aglocal-earth://` 本地零网络兜底；修复 MapLibre 6.22 `clearMapTileCache()` 只遍历已不存在的 `style.sourceCaches` 导致清全部缓存为空操作的真实缺陷（改用 `style.tileManagers[*].clearTiles()` + 显式 `_updateSources` 重排当前视口），补断言并 6/0 通过。
5. **加载/主题/UI**：新增 `?lat=&lon=` 直达优先与有限值校验、常驻城市/定位兜底；首屏加载/空态/天气失败重试；首帧前预绘制 `skyMode`，去掉 `theme-switching` 全局遮罩；左上控件改同页返回；设置中心七分组可滚动、右侧 2×2 紧凑时段卡与六格天气速览、移动端抽屉；`web/sw.js` 补齐遗漏的 CSS/JS 预缓存；`stamp_assets.mjs` 只校验静态资源扩展名，导航链接 `./` 不再误判。
6. **测试夹具与截图**：修复 `tests/e2e/lib.mjs` 在 `mockTiles:false` 时仍用 `page.route` 把 Esri 瓦片替换为 1×1 透明 PNG 的真实测试缺陷（移动端黑球根因，非渲染 bug）；真实截图 21 张重采全部明亮；新增 6 个 E2E 脚本（tile-cache-persistence / astronomy-layers / moon-orientation / theme-no-flash / first-paint-loading / ui-card-usability）、单元测试 `unit_astronomy_v5.mjs`、真实网络 smoke `real-network-smoke.mjs`、长测脚本 `meteor_long.mjs`/`astronomy_stress.mjs`，并把 10 个核心 E2E 接入 `.github/workflows/ci.yml` 上传 artifacts。

---

# V3 历史记录（保留，供对照）

# Afterglow V3 质量重建审计记录

审计与终验时间：2026-12-17 02:20–05:35（UTC+8）
审计对象：`sysyqy/afterglow` 的 `main` 分支、`web/` 前端、`tests/` 自动化、GitHub Actions 与 GitHub Pages 部署
代码基线：V3 改造前线上版本 `5cea4d9`；V3 代码提交 `5ba5879`、`50069fb`、`4714bf9`
验证环境：Windows，Node v22.23.2，Python 3.13.16，Playwright 1.66.0 Chromium headless；本地静态服务 `http://127.0.0.1:8799/`；完整视觉验收记录见 `docs/screenshots/v3/after/manifest.json`

## 结论

本轮按 `AFTERGLOW_AGENT_REBUILD_PROMPT_V3_REPO_AUDITED.md` 第 13、14、15 章执行了完整重建，没有停留在局部修补。已修复的核心问题：

1. 产品定位与全部对外文案统一为“全球霞光观赏预报”，清除写死的“今晚/明早/明晚”标签与元数据。
2. 四时段标签、太阳事件和日期改为按地点 IANA 时区计算，覆盖 DST、跨年跨日、南北半球与极昼极夜。
3. 流星从“2–4 秒必出、最高 18 颗连发”重写为每分钟 0.04 颗量级（均值约 24 分钟、最短 130 秒、最长 52 分钟）的单颗彩蛋，补上同屏单颗硬上限、后台暂停、浅色停用和减少动态停用；修复关闭开关误写 `state.meteor` 导致数组未清空的问题。
4. 太阳不再固定画在屏幕右上角并叠加横向/纵向眩光条，改为按太阳实际方向与 MapLibre 相机投影到地球外侧球缘；被地球遮挡、在相机背后或高缩放局部地图下隐藏，日面改为克制的边缘衰减与短光晕。
5. 地球删除低倍 `earth-day.jpg` 静态球体贴图 + 高倍 Esri 卫星瓦片在 z=4.35 切换的双层结构，三套底图各自只保留一个 Esri 栅格源；行政边界只保留 OpenFreeMap 的 `openmaptiles` 矢量 `boundary` 单源；极区用 `polar-tiles.js` 自定义协议逐像素预合成夜色，取消 canvas 极冠贴片。
6. UI 增加最后加载的 `web/css/system.css`，统一桌面与移动端的字体、字号、间距、圆角、控件高度、配色、面板、设置抽屉和导出工坊。
7. 新增 IANA 时区、流星、极区协议单测与 core/map/sun/meteor 四组 Playwright 回归，并把 Playwright 回归接入 GitHub Actions；修复了审计中发现的 CI 只跑 `unit_meteor`、漏跑 `unit_polar` 的缩进错误。
8. 测试过程中实际复现并修复了两处隐藏问题：极区瓦片协议重复读取已消费的 `Response` 流；Python 参考实现三处旧文案与 JS 对拍不一致。

最终状态：`npm test` 全过，Python/JS 对拍 1021/1021，Playwright core 19/19、map 6/6、sun 8/8、meteor 7/7，真实浏览器视觉验收 29 张图 `errors=[]`、`failed=[]`，10 分钟流星长测 `total=1`、`peakActive=1`、`clusters=0`。未解决问题与残余风险见文末。

## 审计范围与证据来源

- 代码与版本：`git diff 5cea4d9..50069fb --stat` 共 70 余个文件改动；本地 `main` 已提交，未推送前已完成全部本地测试与视觉验收。
- 旧版问题复现：改造前截图保存在 `docs/screenshots/v3/before/`（20 个文件，含线上版 `online-desktop-dark.png`、`online-mobile-light.png`）。
- 真实浏览器验收：`tests/e2e/visual_audit.mjs` 连接真实上游与本地站点，输出 `docs/screenshots/v3/after/` 下 29 张 PNG 与 `manifest.json`。
- 测试日志：`tests/e2e/artifacts/visual_audit.log`、`tests/e2e/artifacts/meteor/long.json`；工作区外保留了本次终验的完整命令输出日志。

## 问题清单、根因与处理结论

### P0：产品定位、术语与时间逻辑

| 问题 | 复现与证据 | 根因 | 处理与验证 |
|---|---|---|---|
| 全站把产品写成“晚霞预报/今晚预测” | 改造前 `web/index.html` title 为“晚霞预报 · 朝霞火烧云指数与卫星云图”；OG、manifest 与 README 均含“今晚” | 早期版本按单一“今晚”场景写死元数据与说明 | 统一为“Afterglow · 全球霞光观赏预报 / Sunrise & Sunset Glow Forecast”；改写 title、description、OG、Twitter、JSON-LD、manifest、README、导出海报与 OG 图；`COPY_AUDIT.md` 逐项记录 |
| 四时段写死“今早/今晚/明早/明晚” | 旧 `web/js/services/slots.js` 返回固定中文标签；跨时区或上午打开时“今晚”语义错误 | 未使用地点 IANA 时区，只按设备时间或固定字符串生成 | 新增 `web/js/core/siteTime.js`；`slots.js` 用地点 IANA 时区、当地日历日、当地日出日落时刻与当前时刻生成“今天清晨 · 朝霞/今天傍晚 · 晚霞/明天…/具体日期”，已结束追加“已结束”；12 项时区单测通过 |
| 已结束/未发生事件状态不分 | 旧标签只给名称，不标记已结束 | 无事件状态机 | `when <= now` 判为已结束；`unit_timezone.mjs` 覆盖跨年、DST、美国/日本/夏威夷、极昼极夜、事件已过与未发生 |
| 结论写“没有火烧云”并泄露旧三模型话术 | 旧 `scoring.js`、`consensus.py` 返回“晴空微霞，没有火烧云”“三套模型分歧大” | V2 单主数据源改造后遗漏结论字符串与 Python 对拍副本 | 改为“晴空微霞，缺少成片的受光云层”“预报数据存在分歧”；Python 参考实现同步三处字符串；双端对拍 1021/1021 通过 |

### P0：太阳视觉与时空投影

| 问题 | 复现与证据 | 根因 | 处理与验证 |
|---|---|---|---|
| 太阳位置与视角脱节、光晕像贴纸 | 改造前 `starfield.js` 注释明确写“固定在球体右上方空域”，无条件绘制日盘、日冕以及横向/纵向眩光条 `streakH/streakV`；`docs/screenshots/v3/before/desktop-dark.png` 可见非自然光源 | 太阳没有用 MapLibre 相机做球面投影，也没有判断遮挡与高缩放场景 | 重写背景太阳投影：与地图相机共享中心、FOV、主点；只在太阳方向投影到地球圆盘外侧球缘时显示；高缩放 `z>=5.35` 自动隐藏；被遮挡或位于相机背后时 `visible=false`；日面改为 `smoothstep` 边缘、`pow` 临边明暗与短距离光晕，去掉十字眩光条 |
| 地图直射点标记与背景太阳概念混淆 | 旧文案统称“日月标记” | 未区分地图地理标记与天空视觉光源 | `celestial-sun` 仍为地图直射点标记并写明“太阳直射点（地理标记）”；背景太阳独立由 `starfield` 绘制；`tests/e2e/sun.mjs` 8 项通过 |
| 太阳验证只覆盖默认视图 | 旧测试无太阳投影断言 | 缺回归 | 新增 8 项太阳 E2E：夜半球球缘、正午/午夜、高缩放、南北半球与四季、相机平移、广州日出日落前后；真实截图 `sun-limb-dark.png`（`visible=true, x=1131.3, y=476.6, radius=6.21, occluded=false`）与 `sun-guangzhou-dawn.png`（`visible=false, occluded=true`） |

### P0：流星过量与开关失效

| 问题 | 复现与证据 | 根因 | 处理与验证 |
|---|---|---|---|
| 满天流星、像流星雨 | 旧 `meteor.js` 注释写“2–4 秒内随机出现 1–2 颗”，`pickBurstCount()` 最高 11–18 颗；改造前截图与线上页面可见连续长轨迹 | 高频定时器 + 多颗爆发 | 重写为低频单颗：指数间隔约束在 130 秒–52 分钟，均值 24 分钟；首次等待 55–120 秒；同屏最多 1 颗，新增 `emit` 硬上限检查；持久余迹每会话最多一次 |
| 关闭流星后仍有活动数组残留 | 旧 `meteor.js` 第 185 行 `setEnabled` 写成 `state.meteor = []`，数组真实字段是 `state.meteors` | 属性名单复数写错 | 重写为统一 `clearAll()` 清理 `active/queue/persistent/raf/canvas`；`unit_meteor.mjs` 5/5、`meteor.mjs` 7/7 验证 |
| 后台、浅色、减少动态未完全停用 | 旧逻辑只在开始处隐藏计时器，未统一处理可见性/主题/媒体偏好 | 状态源分散 | `setSurface`、`setVisible`、`visibilitychange`、`matchMedia('(prefers-reduced-motion: reduce)')` 全部走统一 `canRun()` 与 `clearAll()`；E2E 验证隐藏、浅色、减少动态切换 |
| 长测缺失 | 旧测试没有持续采样 | 缺自动化 | `tests/e2e/meteor_long.mjs` 跑 600 秒：`elapsedSec=600, total=1, peakActive=1, maxActive=1, clusters=0, sampleCount=2276, errors=[], failed=[]`；事件 `t=85s` 出现 1 颗，`nextInSec=577`；真实截图 `meteor-event.png` 等待 74 秒捕获，`active=1, peakActive=1, clusters=0` |

### P0：地球底图、行政边界、球面与极区

| 问题 | 复现与证据 | 根因 | 处理与验证 |
|---|---|---|---|
| 放大后地球像套了一层皮、底图跳变错位 | 旧 `controller.js` 同时有 `globe-imagery`（本地 `web/assets/earth-day.jpg` 静态球面贴图，`maxzoom=4.35`）和 `satellite-imagery`（Esri 瓦片，`minzoom=4.35`）；跨 z=4.35 时两种数据源、分辨率与投影采样切换；旧截图 `before/globe-china-z32.png`、`before/globe-china-z48.png`、`before/globe-europe-z4.png` | 低倍静态等距柱状贴图与高倍 Web Mercator 瓦片混用；旧版另有 `polarImg` 会把静态图贴到极冠形成双层外壳 | 删除 `earth-day.jpg` 球面源与 `polarImg` 极冠贴片；卫星/暗色/地形三套底图各自只保留一个 Esri 栅格源，所有缩放级别走同一瓦片协议；`map.mjs` 验证 z=4.34→4.36 影像源不变、无旧 Blue Marble/极冠 canvas |
| 暗色底图出现 CARTO 水印/需要 API Key | 早期切换暗色时 CARTO `@2x` 返回 `API KEY REQUIRED`，截图证据保留在工作区 `tiles/dark10.png` | CARTO 公共瓦片限制 | 改用 Esri `Canvas/World_Dark_Gray_Base/MapServer`；README、COPY_AUDIT 清理全部 CARTO 引用 |
| 行政边界双线/错位 | 旧版边界虽然来自 `openmaptiles/boundary`，但低倍静态贴图切换后与高倍瓦片不共面；用户高倍看到边界漂移、双层轮廓 | 边界层与底图源不同尺度/不同几何表面，缩放阈值处切换 | 所有样式共用一个 `openmaptiles` vector source 的 `boundary` source-layer（国界与省界同源）；同一 MapLibre map 实例与 globe 投影，不额外叠加 GeoJSON 边界；`map.mjs` 6/6 验证缩放前后与多区域控制点 `project/unproject` 往返误差 < 0.002° |
| 极区圆盘、白天极冠发青或双层压暗 | 迭代截图与探测记录见工作区 `polar3`–`polar9`；早期方案在北极出现亮青椭圆或 77–80° 暗环 | 单张 2D 夜半球 canvas 在极区投影拉伸，与底图瓦片颜色/夜色重复叠加 | 新增 `web/js/map/polar-tiles.js` 自定义协议 `agpolar-{sat|dark|terrain}://tile/{z}/{x}/{y}?d=<半度>&l=<10度经度桶>`：在极区瓦片逐像素算太阳高度角并预合成夜色；`night-overlay.js` 在 77°–80° 渐退、77° 以上透明，两层按 `(1-a_bake)(1-a_canvas)=1-na` 分配；raster paint 用正/逆变换补偿不引入双暗；同步赤纬与太阳经度桶并在变化时重载当前底图 |
| 极区瓦片协议偶发 `body stream already read` | 最终 E2E 复跑时 `meteor.mjs` 捕获 `processPolarTile` 对同一 Response 先 `blob()` 再 `arrayBuffer()` 报错 | 非极区但 `tileTouchesPolarBand` 为真、实际无 >77° 像素时走到第二处读取 | 一次 `res.arrayBuffer()` 读取后复用 `ArrayBuffer` 创建 Blob 或直接返回；修复提交 `50069fb`，复跑 `unit_polar` 5/5 与全套 E2E 全过 |

### P0：UI 混搭与视觉一致性

| 问题 | 复现与证据 | 根因 | 处理与验证 |
|---|---|---|---|
| Apple/Windows/Material/旧玻璃风混搭 | 旧 `index.html` 依次加载 `tokens/tint/layout/components/motion/upgrade/redesign/v6` 八层样式，后层不断覆盖前层；改造前截图 `before/desktop-light.png`、`before/desktop-dark.png`、`before/desktop-light-settings.png`、`before/desktop-light-workshop.png` | 多轮迭代样式层层叠加，缺统一设计系统 | 新增 `web/css/system.css` 最后加载，统一字体、间距、圆角、阴影、按钮高度、面板、设置抽屉、工坊、移动端抽屉；去除 backdrop-filter 玻璃模糊，改哑光仪器风；桌面与手机深浅色均由 `visual_audit.mjs` 实拍 |
| 桌面/移动布局与控件重叠、移动端抽屉拥挤 | 旧版移动主题胶囊压气候胶囊、搜索下拉被挡（V2 已记录，本轮复验） | 固定定位与 z-index 冲突 | `system.css` 重排 HUD、气候胶囊、地图控件、移动端抽屉；`core.mjs` 19 项验证无横向溢出、无重叠、导出 PNG/JSON 有效 |
| 主题切换文字过渡与测试时序抖动 | 最终 E2E 复跑时核心测试在 500ms 固定等待后读到过渡中的中间色 `rgb(224, 228, 235)` | 测试写死 500ms，未等主题交叉淡化 0.36–0.45 秒完成 | 测试改为 `waitForFunction` 等待目标计算色，容限 3000ms；产品样式本身正确，复跑 core 19/19 通过 |

### P1：缓存、文档、CI 与发布链

| 问题 | 处理与验证 |
|---|---|
| 静态资源仍引用旧版本戳 | `scripts/stamp_assets.mjs` 统一全部本地 JS/CSS/manifest 为 `?v=202612170430`；`--check` 通过 |
| CI 漏跑极区单测 | `.github/workflows/ci.yml` 原 `run: node tests/unit_meteor.mjs` 下一行缩进断裂，实际只执行 `unit_meteor`；已改为 `run: |` 分别执行 `unit_meteor.mjs` 与 `unit_polar.mjs`；YAML 解析校验通过 |
| CI 没有 Playwright 回归与失败证据 | 新增 `e2e` job：安装 Chromium、运行 `npm run test:e2e`（core/map/sun/meteor），失败上传 `tests/e2e/artifacts` 截图/trace；`build`、`deploy` 依赖 `verify` 与 `e2e` |
| 旧 E2E 绑死旧 DOM 或旧底图 | 旧 18 个脚本移到 `tests/e2e/legacy/` 并保留说明；新写 `core/map/sun/meteor/meteor_long/visual_audit` 使用真实设置键 `afterglow.settings.v1`、真实主题 `sky/light/dark` |
| README 仍写 CARTO 与旧 jpg 截图 | 已改为 Esri World Imagery / World Terrain Base / World Dark Gray Base；截图改指 `docs/screenshots/v3/after/desktop-dark.png`；补充 `unit_polar.mjs` 测试命令 |
| 旧 jpg 截图与测试产物混入仓库 | 旧 10 张 jpg 已 `git mv` 到 `docs/screenshots/legacy-v2/`；`.gitignore` 加入 `tests/e2e/artifacts/` |
| 旧报告仍是 V2 内容、缺 VISUAL_AUDIT.md | 已重写 `AUDIT.md`、`BUGFIX_LOG.md`、`TEST_REPORT.md`，更新 `COPY_AUDIT.md`，新增 `VISUAL_AUDIT.md`；根目录报告与截图 manifest 一致 |

## 地图渲染结构清单（V3 最终实现）

所有图层都在同一个 MapLibre GL JS `globe` 投影实例内，共享相机矩阵、球心与缩放，不单独使用 CSS transform 或外层球壳：

| 图层 | 来源 | 渲染方式 | 坐标/投影 | 缩放与高度策略 |
|---|---|---|---|---|
| 底图球面 | Esri World Imagery / World Dark Gray Base / World Terrain Base，经 `polar-tiles.js` 协议 | MapLibre `raster` source + raster layer，每个样式只保留一个源 | Web Mercator XYZ 瓦片，运行时由 MapLibre globe 投影到球面 | 全缩放使用同一源，z=4.35 不再切换底图；sat maxzoom 19，dark maxzoom 16，terrain 按 Esri 源 |
| 行政边界 | OpenFreeMap `openmaptiles` vector tiles 的 `boundary` source-layer | MapLibre `line` layer `boundary-country`、`boundary-province` | 与底图相同的 MapLibre 矢量球面坐标 | 国界省界同源，不叠加独立的平面 GeoJSON/贴片 |
| 地名与机位 | OpenFreeMap `place` source-layer；选中点/太阳方向/直射点/月球为 GeoJSON source | MapLibre `symbol/circle/line` layer | 与底图同一 camera | 机位点压在边界与地名之下，避免遮挡文字 |
| 昼夜分界 | `night-overlay.js` 生成 1024×512 canvas | MapLibre `canvas` source + raster layer `night-shading` | 覆盖 `[-180,85.0511]`–`[180,-85.0511]`，极区 77°–80° 渐退 | 极区 77° 以上透明度降到 0，由 `polar-tiles.js` 预合成负责 |
| 极区瓦片 | 三套 Esri 上游 + 本地 `OffscreenCanvas` | 自定义 `addProtocol('agpolar-*')` 返回 PNG ArrayBuffer | XYZ 瓦片内逐像素计算经纬度球面太阳高度角 | `?d=<半度赤纬>&l=<10度经度桶>`；当前底图在赤纬/经度桶变化时 `setTiles` 重载 |
| 卫星云图 | NASA GIBS WMTS 红外云图 | MapLibre `raster` source `gibs-satellite-src` / layer `gibs-satellite-layer` | Web Mercator，z<=6 防止 GIBS 400 | 由用户开关控制，与底图叠加但不同源 |
| 背景星空与太阳 | `starfield.js` WebGL 全屏 canvas | 3D 球面透视 shader，绑定 MapLibre 相机中心/FOV/主点 | J2000 赤道向量投影到屏幕；太阳按实际方向投影 | 仅在 3D 视角（zoom < 10）显示；背景太阳在球缘外侧且未被遮挡时显示，高缩放隐藏；地图直射点是独立 GeoJSON 标记 |

## 未解决、已缓解与未验证项

1. **极区 z2 极冠纹理**：z=2 极区的色冠仍为平滑预合成底色，不是真实海冰卫星纹理；与周边夜色、底图已匹配，正常视图没有亮青圆盘或暗环。
2. **77–80° 过渡弧线**：把北极 terrain/satellite 截图做 2.2× 对比增强后，仍能辨认极淡的同心过渡弧线；正常对比度下几乎不可见。属于已知已缓解问题，未声称彻底消除。
3. **无 ESLint/格式检查**：仓库没有 ESLint 配置，目前依赖 `node --check`、单测和 Playwright；没有新增完整 lint 链路。
4. **桌面分段按钮高度**：桌面 `.segmented-btn` 为 28px，低于部分触控建议的 32–44px；移动端主控件已按抽屉交互重排，该项作为桌面密度取舍保留。
5. **真实设备覆盖有限**：所有浏览器验收在 Chromium headless（Playwright 1.66）完成，桌面 1440×900 与 390×844 触控视口；没有在 Firefox、Safari、iOS 真机、Android 真机执行完整套测试。
6. **外部服务依赖**：预报、云图、底图、地名搜索依赖 Open-Meteo、Esri、OpenFreeMap、NASA GIBS、Nominatim/Photon；接口限流或超时会走备用源或明示失败。真实联网视觉验收脚本不进 CI，CI 用本地 mock fixtures 保证确定性。
7. **评分未经过实拍校准**：观赏指数仍是 0–100 启发式分数，不是统计概率；本轮没有新增观测样本校准。
8. **长测与最终提交差异说明**：600 秒流星长测记录来自核心重写提交 `5ba5879`，最终提交 `50069fb` 只增加了“若仍有活动流星则推迟发射”的硬上限保护、修复极区 Response 流复用与同步测试等待，没有提高流星频率；最终代码已重新通过流星单测、e2e 7/7 与真实浏览器视觉验收 29 张图。
9. **线上部署验证**：`main` 已推送至 `38cd834`，GitHub Actions 运行 `49910716503` 的验证、Playwright 浏览器回归、Pages 构建与部署四个 job 全部 `success`；线上页面抓取确认 `?v=202612170430`、新标题与描述，线上 Playwright 冷启动桌面浅/深色与移动端检查 `errors=[]`、`failed=[]`。详见 `TEST_REPORT.md` 第七节。