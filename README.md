# Afterglow 朝霞晚霞预报

打开地图点一个位置，就能看到今天早上、今晚、明早、明晚四次的朝霞和晚霞观赏指数、最佳时段，以及出门值不值得。

在线版：<https://sysyqy.github.io/afterglow/>

![Afterglow 桌面端界面](docs/screenshots/desktop-dark.jpg)

## 它解决什么

拍晚霞最难的不是看云多不多，是不知道西边 400 公里外有没有云、云会不会挡住太阳、太阳落下去时能不能被点亮。Afterglow 把这些拆成三步：

1. 取你所在位置朝霞 / 晚霞方向的 0–400 公里光路，读取低云、中云、高云的云量。
2. 算太阳光线从远方云层到地平线的高度变化，判断云能不能被照亮、会不会被低云截胡。
3. 叠加地形遮挡、气溶胶透明度、降水与能见度，给出 0–100 的观赏指数、最佳窗口和白话诊断。

网页是纯静态 PWA，计算在你的浏览器里完成，没有账号，也没有后端服务器。

## 功能

- **四个时段**：今早、今晚、明早、明晚，各带时间、观赏指数、最佳时段与诊断。
- **交互地球**：3D 地球与 2D 地图平滑缩放，支持点选、搜索、定位、收藏和分享直达链接。
- **400 km 光路剖面**：拖动查看每一公里处的云层高度、云量和光线衰减。
- **卫星云图**：NASA GIBS 红外云图（Himawari-9 / GOES-East / GOES-West，按经度自动选源），可切透明度、回放最近两小时。
- **地形遮挡**：按太阳方向读取沿程高程，给出实际见太阳提前或推迟的分钟数。
- **数据透明度**：标注实际使用的数据源、抓取时间、预报提前小时、光路云量覆盖、气溶胶与地形是否缺测；支持手动刷新。
- **导出与分享**：海报工坊、纯文本预报、JSON、带参数直达链接。
- **外观与移动端**：自动跟随系统深浅色（也可手动锁定），手机端底部抽屉、安全区与触控适配，PWA 可安装。

## 数据与算法口径

- **主数据源**：Open-Meteo 的 ECMWF IFS 025 预报。网格 0.25°（约 25 km），逐 3 小时，接口插值到逐小时。
- **备用数据源**：只有在主源超时、限流或缺字段时，才一次性切换到 GFS，并在界面里明确标成“备用数据源”。两个源不会混在同一次评分里。
- **云图**：NASA GIBS Band 13 洁净红外，最新成像时间单独显示，和数值预报不是同一个时刻。
- **气溶胶**：CAMS 全球预报的 AOD（550 nm）。没取到时按典型值 0.15 估算并标出，同时下调数据可信度。
- **地形**：Open-Meteo Elevation API，Copernicus DEM GLO-90，约 90 米分辨率。
- **观赏指数**：0–100 的启发式指数，由 400 公里光路透射率、可受光云量、遮挡和降水算出来；它表示“观赏条件有多好”，不是统计校准后的出现概率。
- **数据可信度**：按光路云量覆盖率、气溶胶是否缺测、地形是否可用、预报提前时效和是否使用备用源扣分，分为“数据完整 / 数据一般 / 数据有限 / 数据不足”，不代表经过回测的预测准确率。

详细公式、常量与数据层说明见 [docs/algorithm.md](docs/algorithm.md)。

## 已知限制

- ECMWF IFS 025 是约 25 公里的网格，局地小范围云、山谷雾和海岸线细节会漏报；卫星云图只做人工参考，不进入指数计算。
- 地形只用 90 米 DEM 算太阳方向轮廓，不处理树木、建筑和近处遮挡。
- 指数没有用历史实拍照片做过统计校准，不能当作概率、航空天气或出行安全依据。
- 高层卷云很薄时，实拍会比指数更淡；低云缝隙比网格小的时候，指数会低估。
- 气溶胶用的是全球 CAMS 网格，空气质量事件（沙尘、烟霾）期间误差会明显增大。

## 本地运行

需要 Node.js 20+、Python 3.11+（仅测试脚本需要 Python）。

```bash
# 本地预览前端
python -m http.server 8799 --bind 127.0.0.1 --directory web
# 浏览器打开 http://127.0.0.1:8799/
```

不需要打包构建。`web/` 目录就是完整站点。

## 测试

```bash
python scripts/validate_astro.py
node tests/parity/run_js.mjs parity-js.json
python tests/parity/run_py.py parity-js.json
node scripts/stamp_assets.mjs --check
node tests/parity/entry_alignment.mjs
node tests/unit_assessment.mjs
cd tests && npm install && npm run test:e2e
```

改了 `web/` 里的 JS/CSS 后，发布前统一更新版本戳：

```bash
node scripts/stamp_assets.mjs YYYYMMDDHHMM
```

## 目录结构

```text
web/                    可直接部署的静态站点
  js/core/              天文、光学、光路、评分、时段计算
  js/services/          天气、搜索、卫星、缓存
  js/map/                MapLibre 地球控制、星空、流星
  js/ui/                渲染、ViewModel、海报导出
  css/                  设计变量与页面样式
src/afterglow/          Python 参考实现与离线研究代码
tests/                  Python/JS 对拍、单测、Playwright 端到端
scripts/                天文校验、资源版本戳等脚本
docs/                   算法说明、截图与架构示意
```

## 隐私与第三方服务

- 不登录、不收集账号信息，没有广告和统计 SDK。
- 浏览器定位只在你首次打开或点“重新定位”时请求；坐标会发给 Open-Meteo、Nominatim / Photon 用于取天气和地名，也会保存在本地存储里作为“上次城市 / 收藏 / 常驻城市”。
- 本地存储：偏好设置、收藏、常驻城市、20 分钟天气缓存。设置里可以一键清缓存，不会退出收藏。
- 第三方：Open-Meteo（预报、空气质量、高程）、OpenFreeMap（矢量底图）、Esri World Imagery（卫星影像）、NASA GIBS（云图与 Blue Marble）、Nominatim / Photon（地名搜索）。
- Service Worker 缓存页面外壳与瓦片以便离线打开，不向任何服务器回传浏览记录。

## 更新记录

见 [BUGFIX_LOG.md](BUGFIX_LOG.md)、[AUDIT.md](AUDIT.md)、[TEST_REPORT.md](TEST_REPORT.md)。

## 许可证

[MIT](LICENSE)。数据归各上游服务所有，使用时请遵守 Open-Meteo、NASA GIBS、OpenStreetMap、Esri 等服务的条款。