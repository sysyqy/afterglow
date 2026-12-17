# VISUAL_AUDIT_V5 — 21 张真实浏览器截图逐张审计

- 截图采集：真实 Chromium（Playwright 1.66），`node tests/e2e/capture_v5_screenshots.mjs`
- 原始记录：`docs/screenshots/v5/manifest.json`（`generatedAt = 2026-12-17T06:21:08.457Z`，`commit = 74dac06`）
- 目录：`docs/screenshots/v5/`，共 21 张 JPEG，最小 71,329 B，最大 265,837 B，全部 ≤300 KB
- 采集条件：瓦片为真实 Esri / OpenFreeMap 网络；外围天气与地名由测试夹具固定（见 `tests/e2e/lib.mjs`），截图未做合成、未做后期绘制
- 采集日志：`C:\Users\18412\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\v5_capture.log`（errors=0）
- 人工目视复核：联系表 `workspace\v5_final_sheet.jpg`，21 张全部明亮正常，无黑球、无空白、无遮罩残留

## 1. 截图清单与实测数据

| 文件 | 场景 | 视口 / 主题 | 地点 | 时区 | zoom | 瓦片请求（成功/总） | 月亮 | 字节 |
|---|---|---|---|---|---|---|---|---|
| `desktop-dark-home.jpg` | 桌面深色首屏 · 广州 · 默认图层 | 1440x900 / dark | 广州 23.1291,113.2644 | Asia/Shanghai | 2.2 | 37/37 200 · OFM 9/9 200 | 可见 (0.2509, il 0.5027) | 134,737 |
| `desktop-dark-settings.jpg` | 桌面深色设置中心 · 七分组 | 1440x900 / dark | 广州 | Asia/Shanghai | 2.2 | — | 可见 (0.2509, il 0.5027) | 91,073 |
| `desktop-dark-reference-lines.jpg` | 桌面深色 · 天球赤道+黄道+银道面三参考线独立开启 | 1440x900 / dark | 广州 | Asia/Shanghai | 2.2 | — | 可见 (0.2509, il 0.5027) | 139,575 |
| `desktop-light-home.jpg` | 桌面浅色首屏 · 广州 · 默认图层 | 1440x900 / light | 广州 23.1291,113.2644 | Asia/Shanghai | 2.2 | 37/37 200 · OFM 1/1 200 | 可见 (0.2509, il 0.5027) | 137,096 |
| `desktop-light-settings.jpg` | 桌面浅色设置中心 | 1440x900 / light | 广州 | Asia/Shanghai | 2.2 | — | 可见 (0.2509, il 0.5027) | 105,733 |
| `desktop-dark-geo-markers.jpg` | 桌面深色 · 地理赤道+太阳直射点+月球下点（地理符号，非天空本体） | 1440x900 / dark | 广州 | Asia/Shanghai | 2.2 | — | 可见 (0.2509, il 0.5027) | 137,442 |
| `desktop-dark-sun-noon.jpg` | 桌面深色 · 广州当地正午太阳本体（天穹）与地图层面区分 | 1440x900 / dark | 广州 | Asia/Shanghai | 2.2 | — | 不可见 elev -1.77° | 129,462 |
| `moon-waxing-crescent.jpg` | 月相 · 蛾眉月（新月后，洛杉矶午后东侧低空） | 1440x900 / dark | 洛杉矶 34.0522,-118.2437 | America/Los_Angeles | 2.2 | — | 可见 (0.0204, il 0.0055) | 115,493 |
| `moon-first-quarter.jpg` | 月相 · 上弦月（洛杉矶傍晚西南天空） | 1440x900 / dark | 洛杉矶 34.0522,-118.2437 | America/Los_Angeles | 2.2 | — | 可见 (0.249, il 0.497) | 96,769 |
| `moon-full.jpg` | 月相 · 满月（洛杉矶晚间东侧天空） | 1440x900 / dark | 洛杉矶 34.0522,-118.2437 | America/Los_Angeles | 2.2 | — | 可见 (0.5025, il 0.9988) | 99,072 |
| `moon-last-quarter.jpg` | 月相 · 下弦月（洛杉矶清晨南侧天空） | 1440x900 / dark | 洛杉矶 34.0522,-118.2437 | America/Los_Angeles | 2.2 | — | 可见 (0.743, il 0.5219) | 108,205 |
| `earth-zoom-default.jpg` | 地球默认视角 zoom 2.2 | 1440x900 / dark | 广州 | Asia/Shanghai | 2.2 | — | 可见 (0.2509, il 0.5028) | 135,011 |
| `earth-zoom-1.5x.jpg` | 地球缩放 · 1.5× 缩放 | 1440x900 / dark | 广州 23.1291,113.2644 | Asia/Shanghai | 3.3 | 73/73 200 · OFM 14/14 200 | 可见 (0.2509, il 0.5028) | 162,461 |
| `earth-zoom-2x.jpg` | 地球缩放 · 2× 缩放 | 1440x900 / dark | 广州 23.1291,113.2644 | Asia/Shanghai | 4.4 | 103/103 200 · OFM 24/24 200 | 可见 (0.2509, il 0.5028) | 188,251 |
| `earth-zoom-3x.jpg` | 地球缩放 · 3× 缩放 | 1440x900 / dark | 广州 23.1291,113.2644 | Asia/Shanghai | 6.6 | 148/148 200 · OFM 30/30 200 | 可见 (0.2509, il 0.5028) | 178,169 |
| `earth-zoom-11.jpg` | 地球缩放 · 城市级缩放 z11 | 1440x900 / dark | 广州 23.1291,113.2644 | Asia/Shanghai | 11 | 183/183 200 · OFM 41/41 200 | 可见 (0.2509, il 0.5028) | 265,837 |
| `earth-zoom-max.jpg` | 地球缩放 · 最大允许缩放 z19 | 1440x900 / dark | 广州 23.1291,113.2644 | Asia/Shanghai | 19 | 195/195 200 · OFM 42/42 200 | 可见 (0.2509, il 0.5028) | 158,646 |
| `earth-rotated-zoomout.jpg` | 地球缩回全球视角后真实拖拽旋转 | 1440x900 / dark | 广州（拖拽后相机中心变化） | Asia/Shanghai | 2.14 | — | 可见 (0.2509, il 0.5028) | 107,601 |
| `mobile-dark-home.jpg` | 移动端深色首屏 · 广州 | 390x844 / dark | 广州 | Asia/Shanghai | 1.25 | 15/15 200 · OFM 5/5 200 | 不可见 elev 26.8° | 117,879 |
| `mobile-dark-settings.jpg` | 移动端深色设置抽屉 | 390x844 / dark | 广州 | Asia/Shanghai | 1.25 | — | 不可见 elev 26.8° | 71,329 |
| `mobile-light-home.jpg` | 移动端浅色首屏 · 广州 | 390x844 / light | 广州 | Asia/Shanghai | 1.25 | 15/15 200 · OFM 5/5 200 | 不可见 elev 26.82° | 123,485 |

## 2. 分组审计结论

### 2.1 首屏与主题（desktop/mobile dark+light）

- 桌面深色/浅色与移动深色/浅色四张首屏均为真实卫星影像 + 星空 + 月亮/太阳天穹，地球中心区域明亮，纹理完整，无 V3 的移动端黑球。
- 浅色主题为暖白面板 `#FAF9F5` + 深色文字，地球区域保持真实卫星影像与深色夜空，不是纯白底色；左右面板无透明度过高导致文字不可读。
- 移动端 390×844：右侧面板收起为抽屉入口，首屏只保留顶部控件与底部信息，无横向溢出；`mobile-dark-home.jpg`（117,879 B）与 `mobile-light-home.jpg`（123,485 B）均正常。
- 移动端 `moon.visible=false` 是因为 `moon.x=427.5` 超出 390px 视口（月亮在广州当地东侧低空，`elevation=26.8°`、`azimuth=101.83°`），不是月亮丢失；桌面 1440×900 可见（x=885.3 / y=527.8 / radius=18.65）。该行为符合“月亮在天空中，不出屏不绘制”的设计。

### 2.2 设置中心（desktop-dark-settings / desktop-light-settings / mobile-dark-settings）

- 桌面深色设置中心：七分组（外观与显示 / 默认常驻城市 / 地球地图图层 / 天空与天文 / 辅助参考线（默认关闭）/ 单位与时间 / 恢复与缓存），14 个图层开关各自独立，无横向溢出。
- 桌面浅色设置中心：暖白表面 + 清晰边框，字号与对比度可读。
- 移动端深色设置抽屉：390px 宽度下可滚动，开关不折回，抽屉高度不超视口。
- 对应断言：`tests/e2e/ui-card-usability.mjs` 6/0（`settings-desktop.json`、`desktop-cards.json`、`mobile-settings.json` 等）。

### 2.3 天文参考线（desktop-dark-reference-lines / desktop-dark-geo-markers / desktop-dark-sun-noon）

- `desktop-dark-reference-lines.jpg`：天球赤道、黄道、银道面三条参考线同时开启，仅在星空穹顶，不贴地表；`manifest` 记录 `toggles=[showCelestialEquator, showEcliptic, showGalacticPlane]`，对应 `starLayers.celestialEquator/ecliptic/galacticPlane=true`。
- `desktop-dark-geo-markers.jpg`：地理赤道（地表 0° 纬线）+ 太阳直射点 + 月球下点同时开启；`layers.geographicEquator/subsolarPoint/sublunarPoint=true`，与星空层 `moonBody=true` 互不替代；文案明确“地理符号，非天空本体”。
- `desktop-dark-sun-noon.jpg`：时间覆盖为 `2026-12-17T04:15:00Z`（广州当地正午附近），`sun.visible=true`（x=527 / y=841.3 / elevation=43.50° / azimuth=177.51°）；同刻 `moon.visible=false`（elevation -1.77°，在地平线下）。证明太阳本体绘制在天空、且与地图直射点分离。

### 2.4 月相四张（moon-waxing-crescent / first-quarter / full / last-quarter）

- 地点均为洛杉矶（`34.0522,-118.2437`，`America/Los_Angeles`），时间分别为 `2026-12-09T17:00Z`、`2026-12-17T05:00Z`、`2026-12-24T03:00Z`、`2026-12-30T14:00Z`。
- 实测月亮：蛾眉月 `phase=0.0204, illum=0.0055, elev=11.96°, theta=2.2128`；上弦月 `phase=0.249, illum=0.497, elev=32.99°, az=244.01°, theta=-1.8409`；满月 `phase=0.5025, illum=0.9988, elev=26.32°, az=74.12°, theta=-1.8608`；下弦月 `phase=0.743, illum=0.5219, elev=49.01°, az=189.84°, theta=0.1419`。
- 四张截图中月亮位于天空（位置分别为 769.3/724.2、162.8/619.3、878.5/345.1、442.5/838.9），亮面方向随 `theta` 变化，无 2D 翻面；对应 `tests/e2e/moon-orientation.mjs` 6/0。
- **manifest 元数据遗留（如实记录）**：四张月相截图与移动端截图的 `location`/`timezone` 已正确写成洛杉矶或广州，但 `place` 字段仍为“越秀区”、`meta` 仍显示 `UTC+8`（采集器初始化占位文本未全部刷新）。这属于截图清单的展示字段瑕疵，不影响时区/月相计算（由 `unit_timezone.mjs` 12/12、`unit_astronomy_v5.mjs` 10/10、`moon-orientation.mjs` 6/0 独立验证）；建议后续采集器刷新 `place/meta` 后再覆盖 manifest。

### 2.5 地球缩放与旋转七张（earth-zoom-* / earth-rotated-zoomout）

| 截图 | 实测 zoom | Esri 成功/总 | OpenFreeMap 成功/总 | 结果 |
|---|---|---|---|---|
| earth-zoom-default.jpg | 2.2 | 37/37 | 9/9 | 纹理完整 |
| earth-zoom-1.5x.jpg | 3.3 | 73/73 | 14/14 | 纹理完整 |
| earth-zoom-2x.jpg | 4.4 | 103/103 | 24/24 | 纹理完整 |
| earth-zoom-3x.jpg | 6.6 | 148/148 | 30/30 | 纹理完整 |
| earth-zoom-11.jpg | 11 | 183/183 | 41/41 | 城市级清晰 |
| earth-zoom-max.jpg | 19 | 195/195 | 42/42 | 最大缩放无丢纹理 |
| earth-rotated-zoomout.jpg | 2.14（拖拽后中心 166.71°E, 27.89°N） | 见 manifest | 见 manifest | 真实拖拽后缩回全球，仍明亮无空洞 |

- 所有瓦片响应均为 200（`tileNet` 逐张记录）；高缩放 11 / 19 与拖拽旋转后纹理无丢失。
- `astronomy_stress.mjs` 2 分钟 160 次拖拽 + 160 次滚轮：`zoomRange=[1.44,5.97]`、`framesDelta=3070`、`fpsAvg=25.46`、`avgDrawMs=0.15`、`styleLoads=0`、`globalBaseSetTilesCalls=0`、`globalSourcesUnchanged=true`、`diagErrors/failed/badResponses/mapErrors` 全空；产物 `tests/e2e/artifacts/astronomy-stress/stress-start/mid/end.png`。

## 3. 逐项对照验收

| 验收点 | 证据 | 结论 |
|---|---|---|
| 月亮显示在天空，不是太平洋月球下点 | 4 张月相截图 + `moon-orientation` 6/0 + `sun.mjs` 默认图层断言 | 通过 |
| 太阳/月亮/银河/赤道/黄道/银道面/直射点独立开关 | 14 个开关来自 `LAYER_DEFS`；`desktop-dark-reference-lines.jpg`、`desktop-dark-geo-markers.jpg`、`astronomy-layers.mjs` 9/0、`ui-card-usability.mjs` 6/0 | 通过 |
| 银河对照真实天文资料 | `DESIGN_RESEARCH.md` + `docs/research/astro_*.jpg` + `unit_astronomy_v5` 银心/北银极坐标断言 | 几何依据通过；视觉为程序化简化（见 `ASTRONOMY_LAYER_AUDIT_V5.md` 第 8 节） |
| 地球旋转/缩放纹理不丢 | 7 张缩放旋转截图 + 压力测试 + `tile-cache-persistence.mjs` 6/0 | 通过 |
| 首屏加载/空态/重试 | `first-paint-loading.mjs` 6/0；`docs/screenshots/v5/*home.jpg` | 通过 |
| 左上控件无闪白、过渡与毛玻璃 | `theme-no-flash.mjs` 6/0（`control-samples.json`、`glass-performance.json`） | 通过 |
| 设置中心与右侧天气面板 | `desktop-dark-settings.jpg`、`desktop-light-settings.jpg`、`mobile-dark-settings.jpg`、`tests/e2e/artifacts/ui-card-usability/desktop-cards.png` + `ui-card-usability.mjs` 6/0 | 通过 |
| 21 张截图 ≤300KB、全部明亮 | 本表字节列 + 联系表目视 | 通过 |

## 4. 视觉限制（未覆盖或如实说明）

- 截图均在 Chromium + SwiftShader（软件 WebGL）下采集，未在真实手机 Safari/Firefox 上复测；
- manifest 的 `commit` 字段仍为 `74dac06`（采集时 HEAD 尚未包含 V5 提交）；提交后应把本报告与 `manifest.json` 的实际提交 SHA 对齐，或在 `TEST_REPORT.md` 记录采集基线；
- 所有截图场景固定为 2026-12-17 的时间夹具与特定城市（广州/洛杉矶），不代表全球所有时区、极昼极夜和全部缩放级别；
- `mobile-dark-home`/`mobile-light-home` 当前月亮在视口外，未单独截取移动端月亮可见场景（桌面与月相四张已覆盖月亮渲染）。
