# ASTRONOMY_LAYER_AUDIT_V5 — 坐标框架、银河、月相/视差与 14 个独立图层

- 核对日期：2026-12-17（Asia/Shanghai）
- 代码位置：`web/js/core/astro.js`、`web/js/map/starfield.js`、`web/js/map/controller.js`、`web/js/map/meteor.js`、`web/js/state/settings.js`、`web/js/ui/renderer.js`
- 研究依据：`DESIGN_RESEARCH.md`、`docs/research/astro_*.jpg`（NASA SVS Deep Star Maps 2020、NASA SVS Moon Phase & Libration 2023、NASA MWMW、IAU astroEDU、Stellarium、MapLibre globe/atmosphere 文档）
- 回归：`tests/unit_astronomy_v5.mjs` 10/10、`tests/unit_meteor.mjs` 5/5、`tests/e2e/astronomy-layers.mjs` 9/0、`moon-orientation.mjs` 6/0、`sun.mjs` 7/0、`meteor.mjs` 7/0、`astronomy_stress.mjs`（120.6s）

## 1. 三类“赤道”与参考线分别是什么

| 名称 | 参考系 | 显示位置 | 独立开关 | 默认 |
|---|---|---|---|---|
| 地理赤道 | 地球固定系，纬度 0° | 地图上的 GeoJSON 线图层 `geographic-equator`（`geographic-equator-source`） | `showGeographicEquator` | 关 |
| 天球赤道 | 天球赤道坐标系，赤纬 δ=0° | 星空穹顶绘制（随观测地点投影到地平坐标） | `showCelestialEquator` | 关 |
| 黄道 | 黄道坐标系，黄纬 β=0° | 星空穹顶绘制，按 J2000 平黄赤交角 23.43929111° 转为赤道坐标 | `showEcliptic` | 关 |
| 银道面 | 银道坐标系，银纬 b=0° | 星空穹顶绘制，银河带/银心/银道面共用同一银道—赤道变换 | `showGalacticPlane` | 关 |
| 银河 | 银道坐标，按银经/银纬采样密度与暗尘 | 星空穹顶背景带，默认开启 | `showMilkyWay` | 开 |

说明：地图上的 `geographic-equator` 是地球表面 0° 纬线；“天球赤道”“黄道”“银道面”只绘制在天空穹顶，不贴在地球表面，避免 V3 的“一条线既像地表赤道又像天球参考线”的混淆。

## 2. 坐标变换与验证值

`astro.js` 使用 IAU J2000 银道坐标常数实现赤经赤纬 ↔ 银经银纬互转，并实现 J2000 赤道 ↔ 黄道转换。`tests/unit_astronomy_v5.mjs` 实测断言：

- `galacticToEquatorial(0, 0) = [266.4049948, -28.9361740]`（银心方向，赤经 266.405° / 赤纬 -28.936°）
- `galacticToEquatorial(0, 90) = [192.85948, 27.12825]`（北银极方向；与北天极夹角 62.87°）
- J2000 平黄赤交角：`23.43929111°`
- 2026 年二分二至太阳赤纬（对拍值，误差 ≤ 0.001°）：
  - 春分 03-20T14:46Z：`+0.003°`
  - 夏至 06-21T08:24Z：`+23.438°`
  - 秋分 09-23T00:05Z：`+0.001°`
  - 冬至 12-21T20:50Z：`−23.438°`

银河带、银心与银道面在 `starfield.js` 里都通过同一坐标变换从银道坐标投影到当地地平坐标，因此三者不会出现 V3 那种“银河雾带与银道面各画各的”的错位。参考来源：NASA SVS Deep Star Maps 2020（银河多波段底图）、NASA “Milky Way and More” 教育页、IAU astroEDU 天球坐标系教材、Stellarium 银道/黄道/赤道渲染；访问记录见 `DESIGN_RESEARCH.md`。

## 3. 月亮的真实几何

### 3.1 位置：地心 → 站心（地平坐标）

`starfield.js` 的 `moonPosition(date, lat, lon)`：

1. 用 Meeus 低精度月历计算地心黄经/黄纬/距离；
2. 用站心视差修正（观测点在地表而非地心）；
3. 加大气折射得视高度；
4. 输出 `elevation`、`elevationTrue`、`elevationGeo`、`azimuth`、`parallax` 与 `phase`、`illum`、`waxing`、`elongation`。

实测控制点：

- Meeus 1992-04-12T00:00Z 样例：`λ=133.17661°`、`β=-3.229786°`、`Δ=368409.005 km`、`RA=134.697498°`、`Dec=13.76512°`；
- 洛杉矶 2026-12-17T05:00Z：`elevation=32.9906°`、`elevationTrue=32.9650°`、`elevationGeo=33.7431°`、`azimuth=244.005°`、`parallax=0.93568°`；
- 四个月相节点（由 `starfield.moonPosition` 返回）：
  - 2026-12-09T00:52Z：phase ≈ 0，illum 0.0016，waxing=false（新月附近）
  - 2026-12-17T05:43Z：phase 0.25，illum 0.5，waxing=true（上弦）
  - 2026-12-24T01:28Z：phase 0.5，illum 0.9988，waxing=true，elong 176.11°（满月）
  - 2026-12-30T18:59Z：phase 0.75，illum 0.5001，waxing=false（下弦）

### 3.2 相位与亮边朝向

- 相位由日月黄经差计算（不是固定半球纹理）；差值 `>0.9995` 归零，避免新月附近浮点绕回显示成满月；
- 亮边方向角 `theta` 用当地太阳 ENU 投影到屏幕，相机旋转时随太阳方向一起旋转，不翻面；
- `moon-orientation.mjs` 6/0：覆盖四个月相节点、相机旋转 0°/120° 的亮边方向、时间序列变化；产物 `tests/e2e/artifacts/moon-orientation/moon-phases.json`、`moon-rotation.json`、`moon-time-series.json`、`moon-visible.json`、`moon-visible.png`、`moon-bearing-0.png`、`moon-bearing-120.png`；
- 真实月相截图：`docs/screenshots/v5/moon-waxing-crescent.jpg`、`moon-first-quarter.jpg`、`moon-full.jpg`、`moon-last-quarter.jpg`；
- 压力测试：`moonVisibleSamples=12`、`moonMoveSpanPx=1562.9`、`thetaSpanRad=4.206`（120.6s 内随拖动/缩放连续变化，无跳变错误）。

### 3.3 “天空中的月亮” vs “月球下点”

- `showMoonBody`：只控制星空穹顶里的月亮本体（以及可见时对应的天空绘制），月亮显示在观测者的天空方向，不在地图上某个经纬度“放一个圆”；
- `showSublunarPoint`：只控制地图 `celestial-moon` Symbol（月球下点，即月球在地球表面的星下点），默认关闭，标签明确写“月球下点”；
- 两者数据源不同：前者用站心地平坐标，后者用地心赤纬/赤经与格林尼治时角算出的星下点经纬度；
- `sun.mjs`、`moon-orientation.mjs`、`ui-card-usability.mjs` 的默认图层断言均验证月球下点默认隐藏、月亮本体可见性只受 `showMoonBody` 控制。

之前把太平洋里的“月球下点”当成月亮本体，是概念混淆；V5 已拆分并在设置中心写明说明。

## 4. 太阳：本体、直射点与晨昏线

- `showSunBody`：星空穹顶里的太阳本体（当地地平坐标，正午时广州可见；高缩放 z≥5.35 自动隐藏，避免局部地图上悬浮大圆）；
- `showSubsolarPoint`：地图 `celestial-sun` Symbol，即太阳直射点，标签“太阳直射点 N/Sx.x°”，默认关闭；
- 晨昏线/夜半球：`night-shading` CanvasSource 夜半球遮罩 + `sun-terminator` 诊断，按太阳直射点经纬度实时更新；与太阳直射点 Symbol 相互独立；
- 真实截图：`docs/screenshots/v5/desktop-dark-sun-noon.jpg`（广州 2026-12-17T04:15Z 正午太阳可见）、`desktop-dark-geo-markers.jpg`（太阳直射点+月球下点+地理赤道同时打开且各自独立）。

## 5. 银河

- 由 `showMilkyWay` 独立控制（默认开启）；只在星空层绘制，不在局部放大的地球表面贴图；
- 采用银道坐标变换把银河带投影到当地天空，并对银心方向提亮、叠加暗尘带；与银道面（`showGalacticPlane`）共享同一矩阵；
- 银河亮度/颜色随当地太阳高度角（`theme.setSun` 与 starfield 自身天色）调整，白天自动淡出，不强行盖过天空；
- 对照资料：NASA SVS Deep Star Maps 2020 的银河带走向与银心位置、NASA MWMW 的银道坐标说明、IAU astroEDU 天球坐标练习；
- 研究截图：`docs/research/astro_nasa_svs_deep_star_maps_2020.jpg`、`astro_nasa_multiwavelength_milky_way.jpg`、`astro_iau_astroedu_sky_at_your_fingertips.jpg`（150 张中选取的 15 张见 `docs/research/`）。

## 6. 14 个独立显示开关（`settings.js`，localStorage 单一来源）

| 分组（设置中心） | 开关字段 | 说明 | 默认 |
|---|---|---|---|
| 天空与天文 | `showStarfield` | 星空底色与星星 | 开 |
| 天空与天文 | `showMilkyWay` | 银河（银道坐标投影） | 开 |
| 天空与天文 | `showMoonBody` | 天空中的月亮本体 | 开 |
| 天空与天文 | `showSunBody` | 天空中的太阳本体 | 开 |
| 天空与天文 | `meteors` | 低频单颗流星彩蛋（浅色主题不暂停） | 开 |
| 辅助参考线 | `showCelestialEquator` | 天球赤道（δ=0°） | 关 |
| 辅助参考线 | `showEcliptic` | 黄道（β=0°） | 关 |
| 辅助参考线 | `showGalacticPlane` | 银道面（b=0°） | 关 |
| 地理与标记（地球地图图层组） | `showSubsolarPoint` | 太阳直射点标记 | 关 |
| 地理与标记（地球地图图层组） | `showSublunarPoint` | 月球下点标记 | 关 |
| 地理与标记（地球地图图层组） | `showGeographicEquator` | 地理赤道（地表 0° 纬线） | 关 |
| 地球地图图层 | `showLabels` | 地名标签 | 开 |
| 地球地图图层 | `showBoundaries` | 国界线 | 开 |
| 地球地图图层 | `showProvinceBoundaries` | 省界线 | 开 |

- 14 个开关全部来自 `LAYER_DEFS` 的 `map`（6 个）、`sky`（5 个）、`reference`（3 个）三组，由 `renderer.js` 的设置中心渲染成 checkbox + 一句说明；参考线分组使用 `<details>` 默认折叠，但点击开关后分组保持展开（`details`/滚动位置保持由 `ui-card-usability.mjs` 断言）；旧版 `showCelestial` 字段在读取设置时迁移清除，不再作为独立开关存在；
- `mapCtrl.setLayerPrefs(layerPrefs)` 同步地图图层；`starfield.setOptions` 同步星空层；两者互不覆盖；
- 设置写入 `afterglow.settings.v1`，`theme` 为单一 `skyMode` 源（`light`/`dark`/`sky`）；14 个开关与主题不耦合；
- 截图：`desktop-dark-reference-lines.jpg`（天球赤道+黄道+银道面全开）、`desktop-dark-geo-markers.jpg`（地理赤道+太阳直射点+月球下点）、`desktop-dark-settings.jpg`（设置中心分组）。

## 7. 流星系统（天文彩蛋）

- 首颗等待 55–120 秒；之后每颗间隔 130 秒–52 分钟，均值约 24 分钟；同屏活动上限 1 颗；
- 关闭开关（`meteors`）立即清空活动数组、取消 RAF、清空 canvas，不再有残留流星；修复了 V3 关闭时清理错误数组属性导致的残留/报错；
- 浅色主题不暂停：只切换流星配色，是否显示由独立 `meteors` 开关与 `prefers-reduced-motion`/页面可见性决定；
- 10 分钟真实浏览器长测（`tests/e2e/artifacts/meteor/long.json`）：
  - `durationMs=600000`、`elapsedSec=600`、`samples=2274`
  - `total=1`、`maxActive=1`、`peakActive=1`、`clusters=0`
  - 事件：t=117s 出现 1 颗；下一次倒计时 633s（至 t=600s 时 `nextInSec=149`）
  - `errors=[]`、`failed=[]`、`badResponses=[]`、`finalDebug.running=true`
  - 产物 `long-spawn-1.png`

## 8. 未验证 / 限制

- USNO 站心月球控制点在线不可达（`DESIGN_RESEARCH.md` 已记录），站心结果用 Meeus 47.a 样例与内部一致性校验，未与 USNO 实测网页对照；
- 极区极夜颜色参考 NASA Worldview/Blue Marble 夜间灯光与极区影像，未做逐像素卫星对拍；
- 银河为程序化绘制而非加载 NASA 真实星图纹理（为保证离线可用与体积），方向/银心/银道面几何与 NASA/IAU 坐标一致，但视觉细节不等同于天文摄影底图；
- Safari/Firefox 真机未跑，仅 Chromium；月相/银河截图只覆盖 4 个代表日期与默认广州/洛杉矶，不覆盖全部 365 天。