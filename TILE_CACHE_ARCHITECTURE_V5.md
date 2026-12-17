# TILE_CACHE_ARCHITECTURE_V5 — 底图、极区 overlay、本地兜底与缓存架构

- 核对日期：2026-12-17（Asia/Shanghai）
- 代码位置：`web/js/map/polar-tiles.js`、`web/js/map/local-earth.js`、`web/js/map/controller.js`、`web/js/services/weather.js`、`web/sw.js`
- 相关回归：`tests/e2e/tile-cache-persistence.mjs`（6/0）、`tests/e2e/astronomy_stress.mjs`（120.6s）、`tests/e2e/real-network-smoke.mjs`、`tests/e2e/first-paint-loading.mjs`（6/0）

## 1. 问题背景（V3 为什么失效）

V3 把“太阳赤纬 + 直射经度”拼进全球底图的瓦片 URL，并在太阳位置变化时调用 `source.setTiles()`。这造成四个后果：

1. 每次太阳 bucket 变化，全球所有瓦片的 URL 都变了，MapLibre 缓存全部失效，需要重新下载整张地球；
2. 缩放往返、旋转后旧瓦片被释放，新 URL 尚未返回时露出黑色背景，产生“纹理丢失”；
3. 极区夜色是直接压在全球底图 URL 上的，无法只更新极区；
4. 没有本地零网络兜底，远程瓦片慢或失败时首屏只剩黑球。

V5 把“全球稳定底图”与“随时间变化的极区 overlay”彻底拆开，并增加本地兜底与透明的缓存策略。

## 2. V5 分层结构

| 层 | Source ID | 协议 / URL | 用途 | 是否随时间变化 |
|---|---|---|---|---|
| 本地地球兜底 | `earth-fallback-source` | `aglocal-earth://tile/{z}/{x}/{y}` | 首屏零网络低清地球，远程瓦片到达前不黑屏 | 否 |
| 全球卫星影像 | `satellite-imagery-source` | `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}` | 默认底图 | 否 |
| 全球暗色底图 | `base-dark-source` | CARTO Dark Gray 瓦片（`basemaps.cartocdn.com`） | 暗色底图选项 | 否 |
| 全球地形底图 | `base-terrain-source` | Esri World Terrain Base 瓦片 | 地形底图选项 | 否 |
| 极区夜色 overlay（南/北各一份） | `polar-overlay-*` | `agpolar-sat://overlay/{z}/{x}/{y}?d=<decl*2>&l=<lonBucket>` 等 | 只在极区/极夜附近叠加随太阳变化的夜色，不重建全球源 | 仅极区 source `setTiles` |
| 矢量底图 | `vector-source`（OpenFreeMap planet） | `https://tiles.openfreemap.org/planet` | 标注/边界矢量，不承载影像纹理 | 否 |
| 辅助占位协议 | `agvector-empty://` | 空矢量占位，仅用于协议注册 | 避免不必要网络请求 | 否 |

### 2.1 全球底图稳定 URL

`polar-tiles.js` 导出 `BASE_TILE_URLS`：三个底图只保留 MapLibre 标准占位符 `{z}/{y}/{x}`，不含任何时间/太阳参数。`controller.js` 初始化时把三个 raster source 一次注册并保留整个会话，切换底图样式只修改图层 `visibility` / `opacity`，不调用 `setTiles()`、不删除 source。

`applyBaseStyle()` 的切换顺序：

1. 新底图 source 已加载（`isSourceLoaded`）才显示新层并隐藏旧层；
2. 等待期间旧底图保持可见，不出现空窗；
3. 4.5 秒内新 source 未 loaded 则回退旧底图并记录诊断。

### 2.2 极区 overlay 独立

- 南、北半球各维护一个独立 overlay source/图层，URL 以 `agpolar-sat://overlay/{z}/{x}/{y}`（另含 `agpolar-dark://` / `agpolar-terrain://`）开头；
- 只有太阳赤纬 `d`（`declination*2`）或 10° 经度桶 `l` 变化且跨 bucket 时才对该 overlay 调用 `setTiles()`；
- 全球底图 source 的 URL、`setTiles` 计数保持不变；
- 回调用 `agpolar` 自定义协议生成极区预合成瓦片，避免网络请求。

### 2.3 本地零网络兜底

`local-earth.js` 注册 `aglocal-earth://tile/{z}/{x}/{y}` 自定义协议：

- 从 `web/assets/earth-day.jpg` 按需裁切并绘制到 256×256 canvas，生成 Web Mercator z0–z4 低清瓦片；
- 首次加载不依赖网络、不依赖 Service Worker 是否接管；
- 置于最底层，远程卫星/底图到达后自然覆盖；失败时仍保留可见地球。

## 3. 缓存分层与清除行为

### 3.1 浏览器与 Service Worker（`web/sw.js`）

| 缓存 | 名称 | 内容 | 淘汰策略 |
|---|---|---|---|
| 静态外壳 | `afterglow-shell-${VERSION}` | `SHELL_ASSETS`：HTML/CSS/JS/字体/本地兜底图等（已补齐 `system.css`、`v5.css`、`compass.js`、`nighttile.js`、`siteTime.js`、`local-earth.js`、`polar-tiles.js`） | activate 时删除旧 `afterglow-` 前缀缓存；版本不匹配直接走网络 |
| 运行时 | `afterglow-runtime-${VERSION}` | 动态 GET 请求（非瓦片主机） | 上限 80 条，超出淘汰最旧 |
| 瓦片 | `afterglow-tiles-${VERSION}` | 远程栅格/矢量瓦片 GET | 上限 260 条，超出淘汰最旧 |

- `VERSION` 由 `scripts/stamp_assets.mjs` 统一写入 `sw.js` 与 `index.html` 所有本地 `?v=` 查询串。最终仓库戳为 `202612171437`（`stamp_assets.mjs --check` 通过，提交为 `2ec3fff`）。
- 页面 `?v=` 与 SW `VERSION` 不一致时，SW 对静态外壳直接走网络，避免旧 HTML 引用新 JS 的混搭。
- 瓦片请求只缓存成功响应（`res.ok` 或 opaque），网络失败不写入缓存。
- 缓存清除：页面的“清全部缓存”向 SW 发送消息删除 `afterglow-tiles-*` 与 `afterglow-runtime-*`（不动 `afterglow-shell-*`），同时清理 MapLibre 内存瓦片缓存。

### 3.2 MapLibre 内存瓦片缓存（`controller.js`）

MapLibre 6.22 把瓦片缓存挂在 `map.style.tileManagers`（`TileManager` 实例），旧版 `style.sourceCaches` 已不存在。V5 修复后的 `clearMapTileCache()`（V5 自检发现的真实缺陷）：

1. 遍历 `map.style.tileManagers`（兼容 `.values()` 与 `Object.values`），逐个调用 `clearTiles()`，计数；
2. 保留 `style.sourceCaches` / `_sourceCaches` 兼容分支；
3. 仅调用 `triggerRepaint()` 不会把当前视口重新排入加载队列；因此清零后显式调用 `map.style._updateSources(map._camera.projectedCamera, map._camera.context.worldCoordinateHelper)`，再 `triggerRepaint()`；
4. 写诊断：`diagnostics.tileCacheClears` 累加、`diagnostics.lastTileCacheClearCount` 记录本次清理的 manager 数。

回归 `tests/e2e/tile-cache-persistence.mjs` 第 5 步验证：

- 调用 `mapCtrl.clearMapTileCache()` 后 `diag.tileCacheClears >= 1`；
- 当前视口在 900ms 内重新发出 Esri 瓦片请求（`esriImagery(beforeAllReq).length > 0`）；
- 用户设置（常驻城市、14 个图层开关等）仍存在；
- 清天气缓存（`afterglow.site-cache.v4`）不会触发地图瓦片重下。

产物：`tests/e2e/artifacts/tile-cache/cache-clear.json` 及同目录 `cold-start.json`、`zoom-roundtrip.json`、`rotation-360.json`、`polar-bucket.json`。

### 3.3 天气数据缓存（`weather.js`）

- localStorage 键：`afterglow.site-cache.v4`；
- 键格式：`${lat.toFixed(3)},${lon.toFixed(3)}|${Math.floor(now/3600e3)}`（按整点小时分桶）；
- 新鲜期 `CACHE_TTL_MS = 20 分钟`：命中直接返回且不发网络；
- 20 分钟–24 小时：stale-while-revalidate，先秒出旧数据并后台刷新；`AOD_MAX_WAIT_MS = 5000` 控制气溶胶请求最长等待；
- 超过 24 小时视为过期，重新等待网络；
- 最多保留 `LS_MAX_ENTRIES = 16` 条，超出清理最旧；
- “清天气缓存”只清内存与 `afterglow.site-cache.v4`，不碰地图、偏好、收藏与 Service Worker 缓存。

## 4. 真实网络验证（本地 Chromium，2026-12-17）

`tests/e2e/real-network-smoke.mjs` 不安装 mock，真实访问 Open-Meteo、Esri、OpenFreeMap，输出 `tests/e2e/artifacts/real-network/smoke.json` 与 `real-network-home.jpg`：

- 最终一次本地复跑：`elapsedMs = 6913`、`place = "越秀区"`、`clock = "当地 14:40"`、`timeZone = "Asia/Shanghai"`
- 天气速览：`15.1°C / 阴 / 2.6 m/s / 72% / 9 km / 71 良`
- 四时段 4 张卡；静态资源版本 `js/main.js?v=202612171437`
- 请求统计：`openMeteo 4/4 200`、`esri 37/37 200`、`openFreeMap 10/10 200`
- `errors = []`、`failed = []`、`badResponses = []`、`ok = true`
- 线上 `https://sysyqy.github.io/afterglow/` 复跑见 `TEST_REPORT.md` 第六节：`elapsedMs=11645`，三类请求均 200，`ok=true`。

端点本机实测均为 200：

- `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/2/1/6`
- `https://tiles.openfreemap.org/planet`
- `https://api.open-meteo.com/v1/forecast?latitude=23.1291&longitude=113.2644&current=temperature_2m&timezone=auto`

真实截图 manifest 中逐场景瓦片网络全部 200：

| 场景 | Esri | OpenFreeMap |
|---|---|---|
| desktop-dark-home | 37/37 | 9/9 |
| desktop-light-home | 37/37 | 1/1 |
| earth-zoom-1.5x | 73/73 | 14/14 |
| earth-zoom-2x | 103/103 | 24/24 |
| earth-zoom-3x | 148/148 | 30/30 |
| earth-zoom-11 | 183/183 | 41/41 |
| earth-zoom-max | 195/195 | 42/42 |
| mobile-dark-home | 15/15 | 5/5 |
| mobile-light-home | 15/15 | — |

> 注：`capture_v5_screenshots.mjs` 只 mock 外围天气/地名请求，瓦片走真实网络（Esri/OpenFreeMap）。V5 过程中发现旧测试夹具 `lib.mjs` 在 `mockTiles:false` 时仍把 Esri 瓦片替换为 1×1 透明 PNG，造成移动端随机黑球；已修复为 `route.continue()`，详见 `SCREENSHOT_BUG_AUDIT_V5.md` 第 10.2 节。离线 CI E2E 默认 `mockTiles:true`，管线不变，确保 Actions 网络波动不影响回归确定性。

## 5. 已知限制 / 未验证项

- 底图切换上游 404/429/500、断网恢复、WebGL `contextlost`/`contextrestored` 的真实浏览器脚本未单独覆盖；`controller.js` 有 `getDiagnostics` 错误计数与 4.5s 回退逻辑，但没有对应 E2E 断言。
- 未量化真实 HTTP 缓存命中率与首张可见纹理时间；目前证据是请求计数、状态码、压力测试帧率（`avgDrawMs=0.15`、`fpsAvg=25.46` 在 SwiftShader 下）与 21 张真实截图。
- Service Worker 的离线冷启动未单独做断网自动化测试；`first-paint-loading.mjs` 覆盖了慢瓦片与天气失败兜底，`tile-cache` 覆盖了清缓存与 URL 稳定性。
- 线上 `https://sysyqy.github.io/afterglow/` 的 `real-network-smoke --url=...` 结果以 `TEST_REPORT.md` 提交后的最终记录为准。