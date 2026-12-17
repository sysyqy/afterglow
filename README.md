# Afterglow 全球霞光观赏预报

查看全球地点在日出与日落时段的霞光观赏条件。

在线版：<https://sysyqy.github.io/afterglow/>

![Afterglow 桌面端深色首屏](docs/screenshots/v5/desktop-dark-home.jpg)

## 产品做什么

Afterglow 把某个地点在朝霞、晚霞时段的云量、光路透射、地形遮挡、气溶胶和降水放在一起，给出一个 0–100 的启发式观赏指数，以及更值得留意的日期、当地时间和判断依据。它帮助摄影爱好者和普通用户判断“什么时候值得抬头看天”，不预测火烧云一定出现，也不替代官方气象预警。

## 用户能得到什么

- **四个时段**：按所选地点的当地日期与 IANA 时区生成“今天清晨 · 朝霞”“今天傍晚 · 晚霞”“明天清晨 · 朝霞”“明天傍晚 · 晚霞”；已经过去的时段标注“已结束”，日期跨过午夜或夏令时切换时仍按地点当地规则计算。
- **观赏指数与窗口**：0–100 的启发式指数、最值得留意的出片时间窗口、简短结论和判断原因，卡片明确标注“模型估算”。
- **数据依据**：主数据源 ECMWF IFS 025、当地时区、数据时间、预报提前约几小时、光路云量覆盖、气溶胶 AOD、地形遮挡角度，以及是否使用备用源。
- **交互地球**：卫星 / 暗色 / 地形三套全球底图常驻、只切换可见性；OpenFreeMap 国界与省界；`aglocal-earth://` 本地零网络兜底地球；极区夜色走独立 `agpolar-*://overlay`，不重建全球源；支持点击地图、搜索地点、浏览器定位、收藏和带参数直达链接。
- **天空与天文图层**：14 个独立开关，分别控制地名标签、国界、省/州界、地理赤道、太阳直射点、月球下点、星空背景、银河、太阳本体、月亮本体、流星、天球赤道、黄道、银道面；全部独立持久化，只改对应图层，不重建地图 style。
- **真实的月亮与太阳**：月亮画在观测者的天空穹顶（站心高度角/方位角、视差、折射、月相与亮边方向），地图上的“月球下点”是独立默认关闭的地理符号；太阳本体在天空，太阳直射点在地图，两者文案与开关分离。
- **银河与参考线**：银河带、银心与银道面按 IAU J2000 银道坐标投影；天球赤道（δ=0°）、黄道（β=0°）、银道面（b=0°）只在天空穹顶；地理赤道是地球表面 0° 纬线，互不替代。
- **400 km 光路剖面**：查看朝霞或晚霞方向 0–400 km 每一公里的低云、中云、高云、云顶高度与光路衰减。
- **外观与导出**：浅色 / 深色 / 跟随系统三档外观（单一 `skyMode` 来源，首帧前预绘制，无白闪）；右侧紧凑 2×2 时段卡与六格天气速览；设置中心七分组可滚动；手机底部抽屉，PWA 安装；导出海报 PNG、纯文本预报、JSON 和分享链接。

## 如何使用

1. 打开 <https://sysyqy.github.io/afterglow/>，首次进入会尝试定位，也可以直接搜索城市或点击地球任意位置；带 `?lat=&lon=` 的链接会直接定位，不经过定位流程。
2. 在地点卡片选择今天/明天的朝霞或晚霞时段。
3. 看观赏指数、出片时间窗口和简短结论；需要核对时展开“数据与依据”和“400 km 光路剖面”。
4. 需要记录或分享时，打开导出工坊选择海报、纯文本或 JSON；链接会带上当前地点与时段参数。

局部运行：`python -m http.server 8799 --bind 127.0.0.1 --directory web`，浏览器访问 `http://127.0.0.1:8799/`。不需要打包构建。

## 数据与限制

- **主数据源**：Open-Meteo `ecmwf_ifs025`，0.25° 网格（约 25 km）。只有主源超时、限流或缺字段时，才整包切换备用 GFS `gfs_seamless` 并在界面标注，不把两个源混在同一次评分里。
- **刷新与缓存**：天气缓存 `afterglow.site-cache.v4`，键 `lat.toFixed(3),lon.toFixed(3)|floor(epochHour)`，新鲜期 20 分钟，20 分钟–24 小时先出旧数据并后台刷新，超过 24 小时过期，最多 16 条；Service Worker 外壳/运行时/瓦片缓存分别为 `afterglow-shell/runtime/tiles-<VERSION>`，瓦片上限 260、运行时 80；设置里可分别“清天气缓存”与“清全部缓存”。
- **指数含义**：观赏指数来自 400 km 光路透射率、可受光云量、地形遮挡与降水的启发式合成，没有用历史实拍做统计校准，不是火烧云出现概率。
- **云图**：NASA GIBS 红外云图只作人工参考，不参与指数计算。
- **地形与气溶胶**：地形取 Open-Meteo Elevation（Copernicus DEM GLO-90，约 90 m）；AOD 取 CAMS 550 nm 预报，缺测时按典型值标出并降低数据可信度。
- **已知限制**：约 25 km 网格会漏报局地小云、山谷雾和海岸细节；90 m DEM 不处理树木、建筑与近处遮挡；气溶胶在沙尘、烟霾事件期间偏差增大；指数不能当作概率、航空天气或出行安全依据。
- **数据可信度**：按光路云量覆盖、气溶胶缺测、地形可用性、预报提前时效和是否使用备用源分级，不代表经过回测的准确率。

## 高级技术

- **光路与评分**：从观测点沿太阳方位取 0–400 km 采样点，计算远方云顶是否仍被太阳照亮、低云是否截断光路，再叠加地形视线高度与 AOD 衰减。公式与常量见 [docs/algorithm.md](docs/algorithm.md)。
- **时区**：事件时间用 `Intl.DateTimeFormat` 与 IANA 时区逐日计算，不依赖固定 UTC 偏移；时区逻辑在 `web/js/core/siteTime.js` 与 `web/js/services/slots.js`，测试见 `tests/unit_timezone.mjs`（12 项）与 `tests/e2e/first-paint-loading.mjs` 的纽约场景。
- **地图与瓦片**：MapLibre GL JS 球面投影；全球底图 URL 固定为 Esri World Imagery、World Dark Gray Base、World Terrain Base（只含 `{z}/{y}/{x}`），不再把太阳参数拼进全球 URL；三套 raster source 常持，切换只改图层可见性并在新源 loaded 后隐藏旧层（4.5 秒超时回退）；极区走独立 `agpolar-*://overlay/{z}/{x}/{y}?d=&l=` 协议，只在跨 bucket 时对 overlay 调用 `setTiles()`；国界与省界来自 OpenFreeMap `boundary` source-layer；本地兜底地球 `aglocal-earth://tile/{z}/{x}/{y}` 零网络可用。
- **瓦片缓存清除**：MapLibre 6.22 使用 `style.tileManagers`，`clearMapTileCache()` 调用各 `TileManager.clearTiles()`，并显式 `map.style._updateSources(...)` 重排当前视口后 `triggerRepaint()`；诊断字段 `tileCacheClears` / `lastTileCacheClearCount`。
- **太阳、月亮与星空**：WebGL 星场按真实坐标投影；月亮以 Meeus 月历 + 站心视差/折射计算地平坐标，相位按日月黄经差并处理 `>0.9995` 归零，亮边方向用当地太阳 ENU 投影；太阳本体仅在天空且 `zoom<5.35` 绘制，广州正午可见；银河/银道面/天球赤道/黄道共用 J2000 赤道↔银道/黄道变换。
- **流星**：低频单颗夜空彩蛋（默认开），首颗等待 55–120 秒，之后间隔 130 秒–52 分钟、均值约 24 分钟、同屏硬上限 1；关闭开关立即清空活动列表/队列/动画帧；后台标签页与 `prefers-reduced-motion` 暂停；浅色主题不暂停，仅切换配色。
- **加载与主题**：`?lat=&lon=` 直达校验有限经纬度后直接进入首选分支；无坐标才走常驻城市/定位；`index.html` 首帧前预绘制主题脚本，`theme.js` 只有一个 `skyMode` 来源，去掉了整页过渡遮罩与 `theme-switching` 覆盖层；`renderer.js` 提供加载/空态/错误重试按钮与当地时间时钟。
- **自动化**：Python/JS 同源对拍 1021 项 + 单测（入口对齐、评估、时区、天文 V5、流星、极区）+ 10 个核心 Playwright 回归脚本；CI 见 `.github/workflows/ci.yml`，包含 verify、e2e（上传 `tests/e2e/artifacts`）与 Pages 构建部署。

## 本地测试

```bash
python scripts/validate_astro.py
node tests/parity/run_js.mjs /tmp/parity-js.json
python tests/parity/run_py.py /tmp/parity-js.json
node tests/parity/entry_alignment.mjs
node tests/unit_assessment.mjs
node tests/unit_timezone.mjs
node tests/unit_astronomy_v5.mjs
node tests/unit_meteor.mjs
node tests/unit_polar.mjs
cd tests && npm install && npx playwright install chromium
npm run test:e2e        # 10 个核心脚本：core/map/sun/meteor/tile-cache/astronomy-layers/moon-orientation/theme-no-flash/first-paint-loading/ui-card-usability
npm run test:e2e:long   # 长时流星与 2 分钟天文/拖动压力（可选，手动跑）
node e2e/real-network-smoke.mjs                       # 本地真实网络 smoke
node e2e/real-network-smoke.mjs --url=https://sysyqy.github.io/afterglow/  # 线上 smoke
node e2e/capture_v5_screenshots.mjs                   # 重新采集 docs/screenshots/v5 与 manifest
```

改了 `web/` 里的 JS/CSS 后统一更新版本戳：`node scripts/stamp_assets.mjs`（写入当前 `YYYYMMDDHHMM`），再用 `node scripts/stamp_assets.mjs --check` 核对；脚本只检查 `.css/.js/.webmanifest/.svg/.png` 静态资源，导航链接 `./` 不误判。

## 目录结构

```text
web/                    可直接部署的静态站点
  js/core/              天文、时区、光路、评分
  js/services/          天气、搜索、卫星、缓存
  js/map/               MapLibre 地球控制、极区/本地兜底协议、星空、流星
  js/state/             单一来源设置、主题
  js/ui/                渲染、ViewModel、海报导出
  css/                  设计变量与页面样式（v5.css 为 V5 组件层）
src/afterglow/          Python 参考实现与离线研究代码
tests/                  对拍、单测、Playwright 端到端与真实网络 smoke
scripts/                天文校验、资源版本戳、社交预览图脚本
docs/                   算法说明、架构图、研究图、V3/V5 截图
```

## 隐私与第三方服务

- 不登录、不收集账号信息，没有广告和统计 SDK。
- 浏览器定位只在定位操作时请求；坐标会发给 Open-Meteo、Nominatim / Photon 用于取天气和地名，也会保存在本地存储里作为上次城市、收藏和常驻城市。
- 本地存储保存偏好设置、收藏、常驻城市、天气缓存与设置中心 14 个开关；设置里可以清天气缓存或全部缓存，不会删除收藏与偏好。
- 第三方：Open-Meteo（预报、空气质量、高程）、OpenFreeMap（矢量边界与地名）、Esri World Imagery / World Terrain Base / World Dark Gray Base（卫星、地形与暗色底图）、NASA GIBS（云图）、Nominatim / Photon（地名搜索）。
- Service Worker 缓存页面外壳与静态资源，不向服务器回传浏览记录。

## 文档与记录

- [DESIGN_RESEARCH.md](DESIGN_RESEARCH.md) V5 竞品与天文资料研究（Windy / meteoblue / Ventusky / WeatherKit / MapLibre / NASA / IAU / Stellarium）
- [SCREENSHOT_BUG_AUDIT_V5.md](SCREENSHOT_BUG_AUDIT_V5.md) 用户反馈逐项复现、根因、修复与回归
- [VISUAL_AUDIT_V5.md](VISUAL_AUDIT_V5.md) 21 张真实浏览器截图逐张审计与 manifest 对照
- [TILE_CACHE_ARCHITECTURE_V5.md](TILE_CACHE_ARCHITECTURE_V5.md) 全球底图、极区 overlay、本地兜底与缓存分层
- [ASTRONOMY_LAYER_AUDIT_V5.md](ASTRONOMY_LAYER_AUDIT_V5.md) 坐标框架、银河、月相/视差与 14 个独立开关
- [AUDIT.md](AUDIT.md) / [VISUAL_AUDIT.md](VISUAL_AUDIT.md) / [COPY_AUDIT.md](COPY_AUDIT.md) / [BUGFIX_LOG.md](BUGFIX_LOG.md) 历史 V3 审计与 V5 更新记录
- [TEST_REPORT.md](TEST_REPORT.md) 测试报告、CI/线上验证与未解决问题清单

## 许可证

[MIT](LICENSE)。数据归各上游服务所有，使用时请遵守 Open-Meteo、NASA GIBS、OpenStreetMap、Esri 等服务的条款。