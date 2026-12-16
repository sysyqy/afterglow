# afterglow

朝霞与晚霞物理预报引擎。它把 ECMWF、ICON、GFS 三套数值模式的云层与湿度数据代入 400 km 球面大气光路，分别计算每个时段的霞光得分、遮挡原因与最佳观赏时间，再用交互式三维地球展示结果。

[在线站点](https://sysyqy.github.io/afterglow/) · [算法参考](docs/algorithm.md) · [MIT 许可](LICENSE)

![afterglow 界面预览：广州实时卫星云图、三模型评分与 400 km 光路](docs/preview.png)

## 做什么

输入任意地点，页面同时回答四件事：

- 今朝、今晚、明朝、明晚四个时段分别有多少霞光，0–100 分；
- 三套气象模型各自算出的分数、分歧与综合结论；
- 400 km 光路剖面里每一公里的低云、中云、高云、降水、光束海拔、透射率与衰减；
- 卫星云图、太阳方位、昼夜明暗与地形遮挡如何影响这次朝霞或晚霞。

没有后端服务。所有计算在浏览器中完成，气象与卫星数据由浏览器直接向公开数据接口请求。

## 一次查询发生什么

1. 解析地点经纬度与当地时区，预取常驻城市或上次访问城市，再校正到四个时段的精确方位角。
2. 三套数值模式分别请求观测点三天逐小时数据与 400 km 光路采样点数据，任一套失败不影响其余两套。
3. 每套模型独立计算太阳位置、受光云层高度、云层透射率、地形遮挡与 0–100 分，再合成共识分与置信度。
4. 浏览器绘制三维地球、昼夜明暗、400 km 光路剖面与连续天色；卫星云图按需开关，不阻塞首屏。
5. 结果与参数写入本地缓存，20 分钟内再次打开直接秒出，联网时后台刷新。

## 核心功能

- **三模型独立评分**：ECMWF IFS 025、ICON seamless、GFS seamless 各自请求观测点与光路数据，各自完成 400 km 球面光路计算，再按 `0.45 / 0.30 / 0.25` 权重合成；模型分歧写入置信度与诊断文案。单个模型超时、限流或字段缺失时其余模型继续出分，界面显示「2/3 模型在线」并标出失败模型。
- **400 km 球面光路**：沿朝霞/晚霞太阳方位取 7 个距离采样点，计算太阳切线高度与分段透射率；区分头顶 85 km 本地阴天与 85–395 km 上游云墙。地形用两条方位各 11 个高程点计算遮挡角与观测点俯角。
- **三维地球与星空**：MapLibre GL JS 6.22.0（仓库本地托管）球面投影，Esri World Imagery 卫星底图与 OpenFreeMap 中文地名/边界；1024×512 连续夜半球 Canvas 纹理按太阳高度角逐像素计算晨昏过渡，外缘只保留极细的瑞利散射蓝色薄环。背景是 WebGL 天球，使用球面透视投影直接绑定地图相机的经纬度、俯仰角、方位角与视场角，包含 5600 颗程序化恒星、约 1.8 万颗银河微粒、银心暖光与双层暗尘带；月球按地心赤经赤纬真实投影，深色模式带随机流星（2–4 秒间隔，最多 18 颗）。
- **连续天色**：界面强调色、背景渐变与光晕按太阳高度角 `h ∈ [-18°, +30°]` 做 PCHIP 单调三次 Hermite 插值，通过 CSS `@property` 变量连续补间；提供「自动 / 浅色 / 深色」三档，自动档按 `h ≤ -5.5°` 切换深色地表，滑时间轴、切城市不跳档。
- **卫星云图**：NASA GIBS Himawari-9 / GOES-East / GOES-West Band 13 Clean Infrared，最近 2 小时 5 帧（30 分钟步长）循环回放，透明度 20%–100% 无级调节；欧洲与非洲无静止卫星层时切换为 Open-Meteo 5×5 实时云量格点并给出说明。
- **400 km 剖面交互**：桌面鼠标与移动端手指均可连续拖动，按公里读取低/中/高云、降水、光束海拔、透射率与衰减；移动端底部抽屉支持收起/半屏/全屏三档吸附与安全区适配。
- **PWA 与分享**：Service Worker 预缓存静态外壳，弱网或断网可秒开并查看最近缓存机位；完整 manifest、maskable 图标、apple-touch-icon 与 1200×630 OG/Twitter 分享图。
- **效率与可达性**：`/` 聚焦搜索、`Esc` 关闭弹层、`1–4` 切换四时段、`Space` 播放/暂停时间轴、`S` 开关卫星；定位拒绝或 3 秒超时时按常驻城市 → 上次访问城市 → 广州兜底并给出提示。
- **导出与收藏**：可把当前时段评分、诊断与光路导出为海报；支持收藏常驻地与最近地点，设置保存在浏览器本地。

### 分数与结论

| 综合分 | 置信度 | 页面结论 |
|---|---|---|
| 任意 | 三模型一致晴空 | 晴空微霞，没有火烧云（封顶 15 分） |
| `≥ 75` | 低 | 有机会烧起来，但三套模型分歧大，出门前看一眼卫星云图 |
| `≥ 75` | 高/中 | 值得蹲守，云和光都配合 |
| `55–74` | 低 | 有希望，模型意见不一，出发前先看云图 |
| `55–74` | 高/中 | 值得去看看 |
| `35–54` | 任意 | 有遮挡时提示云层挡了一部分、有缝隙可以碰碰运气；否则为一般、顺路可以看、专程要斟酌 |
| `20–34` | 任意 | 有遮挡时提示红光被挡了大半；否则提示希望不大、只有很窄的窗口 |
| `< 20` | 低 | 按模型数据看希望很小，别白跑 |
| `< 20` | 高/中 | 希望很小，不建议专程出门 |

## 权威数据来源

| 来源 | 用途 | 关键字段与口径 |
|---|---|---|
| [Open-Meteo Forecast](https://open-meteo.com/en/docs) | 观测点与光路气象 | `ecmwf_ifs025`、`icon_seamless`、`gfs_seamless` 三模型分别请求；观测点取云量、分层云量、能见度、湿度、降水、气压、温度、风速，当前温湿度风速取 `current`；光路远点取分层云量与降水，统一 GMT 时间轴 |
| [Open-Meteo Air Quality](https://open-meteo.com/en/docs/air-quality-api) | 气溶胶与 AQI | 550 nm `aerosol_optical_depth`、`pm2_5`、`european_aqi`；首屏最多等 1.2 秒，未返回先按 `AOD=0.15` 出分，到达后静默补算 |
| [Open-Meteo Elevation](https://open-meteo.com/en/docs/elevation-api) | 地形遮挡 | Copernicus DEM 90 m，观测点加两条方位共 23 个坐标；失败时地形遮挡角退化为 0 |
| [NASA GIBS WMTS](https://nasa-gibs.github.io/gibs-api-docs/) | 静止卫星红外云图 | Himawari-9、GOES-East、GOES-West Band 13 Clean Infrared；`GoogleMapsCompatible_Level6` 瓦片，`z ≤ 6`，纬度 `|lat| > 76°` 无数据 |
| Open-Meteo Forecast 当前云量 | 欧洲/非洲卫星兜底 | 5×5 经纬格点 `current=cloud_cover`，作为云量分布参考，不冒充卫星红外图 |
| [Nominatim](https://nominatim.openstreetmap.org/) / [Photon](https://photon.komoot.io/) | 地名搜索 | Nominatim 超时 3.5 秒；失败或空结果回退 Photon（5 秒） |
| [Esri World Imagery](https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer) | 卫星影像底图 | 256 像素栅格瓦片，`maxzoom 18`；页面保留 Esri、Maxar、Earthstar Geographics 署名 |
| [NASA Blue Marble](https://visibleearth.nasa.gov/collection/1484/blue-marble) | 低缩放地球昼面贴图 | 公有领域；`web/assets/earth-day.jpg` 4096×2048 等距圆柱投影，`zoom ≤ 4.35` 的 3D 球面与 85° 以上极冠补片共用，页面保留 NASA Blue Marble 署名 |
| [OpenFreeMap](https://openfreemap.org/) | 矢量地名与国界/省界 | `tiles.openfreemap.org/planet` MVT 瓦片与 PBF 字体；中文名优先 `name:zh`，基于 OpenStreetMap 贡献者数据 |
| [MapLibre GL JS 6.22.0](web/vendor/maplibre/) | 地图渲染引擎 | 本地托管 `maplibre-gl.mjs`、`maplibre-gl-worker.mjs`、`maplibre-gl.css`，不依赖外部 CDN |

所有接口都不需要 API Key。请求频率受上游服务条款约束，页面已做 250 ms 搜索防抖、取消旧请求与 20 分钟本地缓存。

## 400 km 球面光路与三模型评分

观测点太阳高度角为 `h`，地形遮挡仰角为 `α`，沿太阳方位距离 `d` 处的光束高度按球面几何计算：

```text
α'  = clamp(α, -3°, +3°)
h'  = h - α' + (d / R) · (180° / π)        R = 6371.0 km
z(d)= 0                                     当 h' ≥ 0
    = R · (1 / cos|h'| - 1)                 当 h' < 0
```

光束穿过云层区间时按 `τ = k × 云量 × (云顶 - 云底)` 累积消光，低/中/高云消光系数为 `2.4 / 1.4 / 0.6`，降水按 `1.2 × precip × max(0, 1 - z / 7)` 计入；段透射率为 `T = exp(-τ)`。本地 0–85 km 负责「受光画布」与低云遮挡，上游 85–395 km 负责判断远方云墙是否截断红光。

综合分由五项相乘：受光画布质量、透射率项、本地低云遮挡项、AOD 透明度项与地形窗口项；本地中高云总量低于 8% 时判定晴空微霞，得分封顶 15 分。三套模型分别完成上述全过程后，按权重合成综合分，并用极差判定置信度：`≤15` 高、`≤28` 中、`>28` 低。详细推导、常量表与数值算例见 [docs/algorithm.md](docs/algorithm.md)。

## 客观边界

- 分数没有经过观测标定，用途是同一地点不同时段、不同方位的相对排序，不能当作准确率或保证出现火烧云。
- 单次散射与云层三档几何是简化物理模型，不替代完整辐射传输与云微物理模拟。
- 云量、云层高度与降水来自数值模式网格参数化，网格尺度内的局地云况与模式输出存在偏差；三模型分歧大时页面会明确提示。
- 地形使用 90 m DEM，不含建筑、树木等遮挡物；天气与卫星接口不可达时展示错误或兜底状态，不编造缺失数据。
- 航空、航海、摄影安全决策需以现场天气、官方预警与自身判断为准。

## 快速运行

环境：Python 3.11+、Node 22+。

```bash
pip install -r requirements.txt

# 天文与物理自检（离线）
python scripts/validate_astro.py

# 本地静态服务，浏览器打开 http://127.0.0.1:8000/
python -m http.server 8000 --directory web
```

页面零构建：浏览器直接加载 `web/js/main.js` ES Module。修改静态资源后运行 `node scripts/stamp_assets.mjs <版本戳>` 统一所有本地资源与 Service Worker 版本，再执行 `node scripts/stamp_assets.mjs --check` 校验。

## 测试

```bash
node tests/parity/run_js.mjs parity-js.json
python tests/parity/run_py.py parity-js.json
node tests/parity/entry_alignment.mjs
node scripts/stamp_assets.mjs --check

# 测试入口
cd tests
npm test                 # 入口模块对齐检查（28 项断言）
```

浏览器端到端检查需要先启动静态服务与 `tests/` 下的 Playwright：

```bash
python -m http.server 8000 --directory web
cd tests
npm install
AFTERGLOW_URL=http://127.0.0.1:8000/ npm run test:e2e
```

`npm run test:e2e` 运行 `tests/e2e/round2.mjs`，检查球面投影、昼夜明暗层、机位标点、太阳射线、星空显隐、主题切换后的图层保持、侧边栏折叠与搜索占位等。其余单主题脚本位于 `tests/e2e/`，通过 `AFTERGLOW_URL` 指向任意本地或线上地址。

## 目录结构

```text
.
├── web/                    前端静态站点（零构建）
│   ├── index.html          页面结构与 OG/Twitter/Apple 元信息
│   ├── css/                主题令牌、布局与组件样式
│   ├── js/core/            天文、光学、光路、评分与四时段计算
│   ├── js/services/        气象、地形、地名、卫星、Worker 通信
│   ├── js/map/             MapLibre 控制器与 WebGL 星空
│   ├── js/ui/              渲染器、400 km 剖面、海报导出
│   ├── js/state/           偏好设置、收藏与连续天色
│   ├── assets/             Logo、PWA 图标与 OG 预览图
│   ├── vendor/maplibre/    MapLibre GL JS 6.22.0 本地文件
│   ├── sw.js               Service Worker 静态外壳与运行时缓存
│   └── manifest.webmanifest
├── src/afterglow/          Python 同源实现（天文、光学、光路、共识）
├── scripts/                天文校验、资源版本戳、OG 图生成
├── tests/                  Python/JS 对拍、入口对齐与 Playwright 检查
├── docs/                   算法参考、预览图与架构示意
└── assets/                 仓库展示图
```

## 隐私与仓库卫生

- 页面不设后端与账号体系；定位、搜索与偏好只保存在浏览器本地，外部请求仅携带查询坐标与地名关键词。
- 提交前 `.git/hooks/pre-push` 会扫描全部已跟踪文件，命中本机绝对路径、用户目录、系统用户名或过程文档关键词时直接中止推送。
- `reports/`、`plans/`、`PROGRESS.md`、`ISSUES.md`、`HANDOFF*.md` 与测试截图都不入库，只保存在仓库外的工作目录。
- 提交信息使用中性的 `feat:`、`fix:`、`chore:`，不写个人环境信息与过程描述。

## 许可

MIT License，详见 [LICENSE](LICENSE)。数据与底图版权归各上游来源所有。
