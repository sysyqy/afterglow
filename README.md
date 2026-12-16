# Afterglow 全球霞光观赏预报

查看全球地点在日出与日落时段的霞光观赏条件。

在线版：<https://sysyqy.github.io/afterglow/>

![Afterglow 桌面端深色首屏](docs/screenshots/v3/after/desktop-dark.png)

## 产品做什么

Afterglow 把某个地点在朝霞、晚霞时段的云量、光路透射、地形遮挡、气溶胶和降水放在一起，给出一个 0–100 的启发式观赏指数，以及更值得留意的日期、当地时间和判断依据。它帮助摄影爱好者和普通用户判断“什么时候值得抬头看天”，不预测火烧云一定出现，也不替代官方气象预警。

## 用户能得到什么

- **四个时段**：按所选地点的当地日期与 IANA 时区生成“今天清晨 · 朝霞”“今天傍晚 · 晚霞”“明天清晨 · 朝霞”“明天傍晚 · 晚霞”；已经过去的时段标注“已结束”，日期跨过午夜或夏令时切换时仍按地点当地规则计算。
- **观赏指数与窗口**：0–100 的启发式指数、最值得留意的出片时间窗口、简短结论和判断原因，卡片明确标注“模型估算”。
- **数据依据**：主数据源 ECMWF IFS 025、当地时区、数据时间、预报提前约几小时、光路云量覆盖、气溶胶 AOD、地形遮挡角度，以及是否使用备用源。
- **交互地球**：卫星 / 暗色 / 地形三套底图（每套只保留一个 Esri 栅格源）、OpenFreeMap 国界与省界、随时刻变化的昼夜分界、太阳直射点与月球标记、地名与机位标点；支持点击地图、搜索地点、浏览器定位、收藏和带参数直达链接。
- **400 km 光路剖面**：查看朝霞或晚霞方向 0–400 km 每一公里的低云、中云、高云、云顶高度与光路衰减。
- **外观与导出**：浅色 / 深色 / 跟随系统三档外观，手机底部抽屉，PWA 安装；导出海报 PNG、纯文本预报、JSON 和分享链接。

## 如何使用

1. 打开 <https://sysyqy.github.io/afterglow/>，首次进入会尝试定位，也可以直接搜索城市或点击地球任意位置。
2. 在地点卡片选择今天/明天的朝霞或晚霞时段。
3. 看观赏指数、出片时间窗口和简短结论；需要核对时展开“数据与依据”和“400 km 光路剖面”。
4. 需要记录或分享时，打开导出工坊选择海报、纯文本或 JSON；链接会带上当前地点与时段参数。

局部运行：`python -m http.server 8799 --bind 127.0.0.1 --directory web`，浏览器访问 `http://127.0.0.1:8799/`。不需要打包构建。

## 数据与限制

- **主数据源**：Open-Meteo `ecmwf_ifs025`，0.25° 网格（约 25 km）。只有主源超时、限流或缺字段时，才整包切换备用 GFS `gfs_seamless` 并在界面标注，不把两个源混在同一次评分里。
- **刷新与缓存**：天气缓存 20 分钟，按地点 IANA 时区与当地日期计算事件时间；设置里可以清缓存，手动刷新会强制重新请求。
- **指数含义**：观赏指数来自 400 km 光路透射率、可受光云量、地形遮挡与降水的启发式合成，没有用历史实拍做统计校准，不是火烧云出现概率。
- **云图**：NASA GIBS 红外云图只作人工参考，不参与指数计算。
- **地形与气溶胶**：地形取 Open-Meteo Elevation（Copernicus DEM GLO-90，约 90 m）；AOD 取 CAMS 550 nm 预报，缺测时按典型值标出并降低数据可信度。
- **已知限制**：约 25 km 网格会漏报局地小云、山谷雾和海岸细节；90 m DEM 不处理树木、建筑与近处遮挡；气溶胶在沙尘、烟霾事件期间偏差增大；指数不能当作概率、航空天气或出行安全依据。
- **数据可信度**：按光路云量覆盖、气溶胶缺测、地形可用性、预报提前时效和是否使用备用源分级，不代表经过回测的准确率。

## 高级技术

- **光路与评分**：从观测点沿太阳方位取 0–400 km 采样点，计算远方云顶是否仍被太阳照亮、低云是否截断光路，再叠加地形视线高度与 AOD 衰减。公式与常量见 [docs/algorithm.md](docs/algorithm.md)。
- **时区**：事件时间用 `Intl.DateTimeFormat` 与 IANA 时区逐日计算，不依赖固定 UTC 偏移；时区逻辑在 `web/js/core/siteTime.js` 与 `web/js/services/slots.js`。
- **地图**：MapLibre GL JS 球面投影，卫星 / 暗色 / 地形三套底图分别使用 Esri World Imagery、World Dark Gray Base、World Terrain Base，每套只有一个栅格源；国界与省界都来自 OpenFreeMap 的 `boundary` source-layer；极区通过 `web/js/map/polar-tiles.js` 的自定义协议逐像素预合成夜色并平滑过渡，不额外叠加 canvas 极冠。
- **太阳与星空**：WebGL 星场按太阳赤道坐标做真实投影，只在地球外侧视场可见时绘制柔和日面；地图上的太阳标记是太阳直射点地理符号，文案与图例明确区分两者。
- **流星**：低频单颗夜空彩蛋，首颗等待 55–120 秒，间隔最短 130 秒、均值约 24 分钟、最长 52 分钟，同屏硬上限 1；后台标签页、浅色主题与 `prefers-reduced-motion` 下暂停并清空。
- **自动化**：Playwright 核心回归、地图控制点、太阳时空位置、流星运行时测试与单测均在 `tests/`，CI 见 `.github/workflows/ci.yml`。

## 本地测试

```bash
python scripts/validate_astro.py
node tests/parity/entry_alignment.mjs
node tests/unit_assessment.mjs
node tests/unit_timezone.mjs
node tests/unit_meteor.mjs
node tests/unit_polar.mjs
cd tests && npm install && npx playwright install chromium
npm run test:e2e
```

改了 `web/` 里的 JS/CSS 后统一更新版本戳：`node scripts/stamp_assets.mjs YYYYMMDDHHMM`，再用 `node scripts/stamp_assets.mjs --check` 核对。

## 目录结构

```text
web/                    可直接部署的静态站点
  js/core/              天文、时区、光路、评分
  js/services/          天气、搜索、卫星、缓存
  js/map/               MapLibre 地球控制、极边瓦片协议、星空、流星
  js/ui/                渲染、ViewModel、海报导出
  css/                  设计变量与页面样式（system.css 为统一设计系统）
src/afterglow/          Python 参考实现与离线研究代码
tests/                  对拍、单测、Playwright 端到端与视觉回归
scripts/                天文校验、资源版本戳、社交预览图脚本
docs/                   算法说明、架构图、验收截图
```

## 隐私与第三方服务

- 不登录、不收集账号信息，没有广告和统计 SDK。
- 浏览器定位只在定位操作时请求；坐标会发给 Open-Meteo、Nominatim / Photon 用于取天气和地名，也会保存在本地存储里作为上次城市、收藏和常驻城市。
- 本地存储保存偏好设置、收藏、常驻城市与 20 分钟天气缓存；设置里可以一键清缓存，不会删除收藏。
- 第三方：Open-Meteo（预报、空气质量、高程）、OpenFreeMap（矢量边界与地名）、Esri World Imagery / World Terrain Base / World Dark Gray Base（卫星、地形与暗色底图）、NASA GIBS（云图）、Nominatim / Photon（地名搜索）。
- Service Worker 缓存页面外壳与静态资源，不向服务器回传浏览记录。

## 文档与记录

- [AUDIT.md](AUDIT.md) 审计与根因
- [VISUAL_AUDIT.md](VISUAL_AUDIT.md) 视觉问题与截图证据
- [COPY_AUDIT.md](COPY_AUDIT.md) 产品文案逐项对照
- [BUGFIX_LOG.md](BUGFIX_LOG.md) 修改记录
- [TEST_REPORT.md](TEST_REPORT.md) 测试报告与未验证项

## 许可证

[MIT](LICENSE)。数据归各上游服务所有，使用时请遵守 Open-Meteo、NASA GIBS、OpenStreetMap、Esri 等服务的条款。
