# VISUAL_AUDIT.md — V5 更新（2026-12-17）

> V5 逐张视觉审计独立成文：见 `VISUAL_AUDIT_V5.md`（21 张真实 JPEG + manifest 对照）；设计研究见 `DESIGN_RESEARCH.md`（15 张 `docs/research/*.jpg`）；缺陷复现与根因见 `SCREENSHOT_BUG_AUDIT_V5.md`。下方保留 V3 视觉审计记录。

- V5 截图目录：`docs/screenshots/v5/`，共 21 张（desktop-dark-home/settings/reference-lines、desktop-light-home/settings、desktop-dark-geo-markers、desktop-dark-sun-noon、moon-waxing-crescent/first-quarter/full/last-quarter、earth-zoom-default/1.5x/2x/3x/11/max/rotated-zoomout、mobile-dark-home/settings、mobile-light-home），最小 71,329 B、最大 265,837 B，全部 ≤300 KB。
- 采集方式：真实 Chromium + 真实 Esri/OpenFreeMap 瓦片（`capture_v5_screenshots.mjs` 只 mock 外围天气/地名）；修复夹具 `lib.mjs` 的 1×1 PNG 替换后移动端深/浅主题不再黑球；`capture_v5_screenshots.mjs` 在移动端段前重启浏览器，避免连续 WebGL 上下文耗尽。
- 已知 manifest 瑕疵：`place`/`meta` 展示字段在洛杉矶/移动端场景仍残留“越秀区 / UTC+8”，`commit` 字段为采集时基线 `74dac06`；不影响真实渲染与时区/月相测试结论，详见 `VISUAL_AUDIT_V5.md` 第 2.4 节。

---

# V3 历史记录（保留，供对照）

# 视觉审计记录（2026-12-17 V3）

视觉审计时间：2026-12-17 02:20–05:35（UTC+8）
代码版本：改造前线上版本 `5cea4d9`；改造后提交 `5ba5879`、`50069fb`、`4714bf9`（`4714bf9` 仅清理收藏标签映射中未使用的“明早/明晚”键与地图 aria-label，不改变截图画面）
截图目录：改造前 `docs/screenshots/v3/before/`；改造后 `docs/screenshots/v3/after/`（29 张 PNG + `manifest.json`，`commit: 50069fb`）
浏览器：Playwright 1.66.0 Chromium headless，桌面 1440×900，手机 390×844（2× DPR 触控）

## 验收方法

1. 先对改造前本地代码与线上站点 `https://sysyqy.github.io/afterglow/` 截图，建立 `before/` 基线。
2. 按第 13 章逐项定位根因：文案与时间标签、太阳、流星、地球底图/边界/极区、UI 设计系统、主题适配。
3. 完成代码修改后，用 `tests/e2e/visual_audit.mjs` 连接真实上游重新截图；脚本不使用 mock，每张图写入 manifest（场景、地点、经纬度、时区、视口、主题、底图样式、缩放、DOM/调试信息）。
4. 不只看默认视图：地图放大到 z11、覆盖中国沿海/日本/欧洲/美国/日界线/南北极；流星真实等待 74 秒捕获；主题在桌面与手机各检查浅色和深色、面板与抽屉；太阳在夜半球边缘与广州日出场景验证。

## 一、问题清单与改造前后对照

### 1. 产品定位、文案与时间逻辑

| 项目 | 改造前（证据） | 根因 | 改造后（证据） | 状态 |
|---|---|---|---|---|
| 首页与元数据仍把产品写成今晚晚霞 | `before/desktop-light.png`、`before/desktop-dark.png`、`before/online-desktop-dark.png`；旧 title 含“晚霞预报 · 朝霞火烧云指数” | 元数据与页面介绍按单一“今晚”场景写死 | `after/desktop-light.png`、`after/desktop-dark.png`、`after/mobile-light.png`；title 为 `Afterglow · 全球霞光观赏预报`，四时段动态显示“今天/明天”与朝霞/晚霞 | 已修复 |
| 四时段标签固定“今早/今晚/明早/明晚” | 旧 `slots.js` 固定字符串 | 未按地点 IANA 时区、当地日历日与事件是否结束计算 | 界面卡片显示地点 IANA 时区与四时段状态；`unit_timezone.mjs` 12/12 | 已修复 |
| 设置中心与导出工坊文案旧 | `before/desktop-light-settings.png`、`before/desktop-light-workshop.png` | 旧组件文案未随定位更新 | `after/desktop-light-settings.png`、`after/desktop-dark-settings.png`、`after/desktop-light-workshop.png`、`after/mobile-light-settings.png`、`after/mobile-dark-settings.png` | 已修复 |

### 2. 太阳视觉

| 项目 | 改造前 | 根因 | 改造后（证据与数值） | 状态 |
|---|---|---|---|---|
| 太阳固定在右上方并带十字眩光 | 旧 `starfield.js` 注释“固定在球体右上方空域”；无条件绘制日盘、日冕与 `streakH/streakV` 横向/纵向眩光条 | 未与 MapLibre 相机做真实球面投影，无遮挡判断 | `after/sun-limb-dark.png`：夜半球边缘太阳真实投影可见，`visible=true, x=1131.3, y=476.6, radius=6.21, distToCenter=412.12, occluded=false, f=0.956`；`after/sun-guangzhou-dawn.png`：广州日出后 20 分钟太阳不在地球可见侧，`visible=false, occluded=true` | 已修复 |
| 太阳在局部地图/背面仍可出现 | 旧逻辑没有高缩放隐藏与球面遮挡条件 | 缺少太阳位置与 map 相机、地球遮挡的几何计算 | `sun.mjs` 8/8：正午/午夜、高缩放 z≥5.35 自动隐藏、四季与南北半球、相机平移、广州日出日落前后 | 已修复 |
| 地图直射点与天空太阳概念混用 | 旧 UI 统称“日月标记” | 未区分地理标记与视觉光源 | 设置与图例明确“太阳直射点（地理标记）”；天空太阳由 starfield 独立绘制；`after/desktop-dark-settings.png` 可见说明 | 已修复 |

### 3. 流星彩蛋

| 项目 | 改造前 | 根因 | 改造后（证据与数值） | 状态 |
|---|---|---|---|---|
| 每 2–4 秒出现 1–2 颗，偶发 3–18 颗连发，像流星雨 | 旧 `meteor.js` 注释与 `pickBurstCount()`；旧截图与线上页面呈现连续多轨迹 | 高频定时器 + 多颗爆发队列 | 指数间隔 130 秒–52 分钟；同屏硬上限 1 颗；后台/浅色/减少动态彻底停用 | 已修复 |
| 关闭流星后数组未清空 | 旧 `setEnabled` 写 `state.meteor = []`（真实字段 `state.meteors`） | 属性名单复数写错 | `unit_meteor.mjs` 5/5；`meteor.mjs` 7/7 | 已修复 |
| 真实页面长时间没有出现或出现过多 | 没有真实页面长测证据 | 缺少长时间采样 | `after/meteor-event.png` 真实等待 74 秒捕获单颗：`active=1, peakActive=1, totalSpawned=1, clusters=0, canvasAlpha=97`；600 秒长测 `total=1, peakActive=1, clusters=0`（`tests/e2e/artifacts/meteor/long.json`） | 已修复 |

### 4. 地球底图、行政边界与球面渲染

| 项目 | 改造前（证据） | 根因 | 改造后（证据） | 状态 |
|---|---|---|---|---|
| 放大后底图跳变、像套一层皮 | `before/globe-china-z32.png`、`before/globe-china-z48.png`、`before/globe-europe-z4.png`；旧 `controller.js` 在 z=4.35 把本地 `earth-day.jpg` 球面贴图切成 Esri 瓦片 | 低倍静态等距柱状贴图与高倍 Web Mercator 瓦片混用；另存在 `polarImg` 极冠静态贴片 | 删除 `earth-day.jpg` 球面源与极冠贴片；三套底图各自只有一个 Esri 栅格源；`map.mjs` 验证 z=4.34→4.36 源不变 | 已修复 |
| 行政边界与底图错位、双线 | 旧版边界层与高倍底图在缩放阈值处处于不同球面尺度 | 底图切换导致边界与底图不再共面 | 边界统一来自 OpenFreeMap `openmaptiles` 的 `boundary` source-layer，与底图共享 MapLibre globe 投影；多区域控制点往返误差 <0.002° | 已修复 |
| 中国沿海高倍版图对齐 | `before/globe-china-z32.png`、`before/globe-china-z48.png` | 同上 | `after/map-china-z22.png`、`map-china-z33.png`、`map-china-z44.png`、`map-china-z435.png`、`map-china-z55.png`、`map-china-z66.png`、`map-china-z11-max.png` | 已修复 |
| 其他大陆与日期变更线 | `before/globe-japan-z4.png`、`before/globe-usa-z4.png`、`before/globe-europe-z4.png`、`before/globe-dateline-z35.png` | 同上 | `after/map-japan-z56.png`（35.68, 139.69, z5.6）、`map-europe-z54.png`（50, 10, z5.4）、`map-usa-z54.png`（42, -82.5, z5.4）、`map-dateline-z35.png`（0, 179.5, z3.5） | 已修复 |
| 极区亮青圆盘 / 暗环 / 双层夜半球 | `before/globe-arctic-z22.png`；中间迭代见工作区 `polar3`–`polar9` | 单张 canvas 夜半球在极区拉伸，与底图颜色重复叠加；旧版有 canvas 极冠画板 | `after/map-arctic-z22-satellite.png`、`map-arctic-z22-dark.png`、`map-arctic-z22-terrain.png`；`map-antarctic-z22-{satellite,dark,terrain}.png`；manifest 记录 `agpolar-*://tile/...?d=-47&l=3`、`polarDom=false`、`layers=0` | 已修复（残留见末尾） |
| 极区瓦片偶发读取流错误 | 第一次终验 E2E `meteor.mjs` 捕获 `body stream already read` | `processPolarTile` 在分支路径重复读同一 `Response` | 一次 `arrayBuffer()` 复用；提交 `50069fb` 后 `unit_polar` 5/5、全部 E2E 通过 | 已修复 |

### 5. 整体 UI 与主题

| 项目 | 改造前（证据） | 根因 | 改造后（证据） | 状态 |
|---|---|---|---|---|
| 多种设计语言混搭（Apple/Windows/Material/旧玻璃风） | `before/desktop-light.png`、`before/desktop-dark.png`、`before/desktop-light-settings.png`、`before/desktop-light-workshop.png`；旧页面加载 8 层样式逐步覆盖 | 多轮局部修补层层叠加，无统一设计系统 | 新增最后加载的 `web/css/system.css`，统一字体/间距/圆角/阴影/控件高度/配色；去除背景模糊玻璃，改哑光仪器风；`after/desktop-light.png`、`desktop-dark.png`、`desktop-light-settings.png`、`desktop-dark-settings.png`、`desktop-light-workshop.png` | 已修复 |
| 移动端布局与抽屉 | `before/mobile-light.png`、`before/mobile-dark.png`、`before/mobile-light-full.png`、`before/mobile-dark-full.png` | 固定定位与 z-index 冲突，控件叠压 | `after/mobile-light.png`、`mobile-dark.png`、`mobile-light-settings.png`、`mobile-dark-settings.png`；390×844 无横向溢出、无叠压、抽屉在视口内 | 已修复 |
| 主题切换/浅色白板 | 旧版多次切换与浅色主题边界情况由旧 E2E 记录；本轮复验桌面/手机浅深色 | 主题状态机与过渡时序测试不稳 | `core.mjs` 验证浅→深→浅→跟随系统→深，等待过渡完成后计算色正确；`visual_audit` 桌面/手机深浅色实际截图正常 | 已修复 |
| 导出工坊、设置中心视觉 | `before/desktop-light-settings.png`、`before/desktop-light-workshop.png` | 组件样式不统一 | `after/desktop-light-settings.png`、`after/desktop-dark-settings.png`、`after/desktop-light-workshop.png`；精确导出 PNG/JSON 由 core E2E 验证 | 已修复 |

## 二、改造后截图清单与元数据（`docs/screenshots/v3/after/`）

完整逐张元数据见 `manifest.json`；关键分组：

| 分组 | 文件 | 场景/地点 | 视口/主题/缩放 |
|---|---|---|---|
| 首页 | `desktop-light.png`、`desktop-dark.png` | 广州越秀区 23.1291, 113.2644，`Asia/Shanghai` | 1440×900，light/dark，默认 z2.2 |
| 设置与工坊 | `desktop-light-settings.png`、`desktop-dark-settings.png`、`desktop-light-workshop.png` | 同上 | 1440×900 |
| 移动端 | `mobile-light.png`、`mobile-dark.png`、`mobile-light-settings.png`、`mobile-dark-settings.png` | 同上 | 390×844 @2x，light/dark |
| 中国多级缩放 | `map-china-z22.png`、`z33`、`z44`、`z435`、`z55`、`z66`、`z11-max.png` | 广州/中国沿海 | 1440×900，dark，z2.2–z11 |
| 其他大陆 | `map-japan-z56.png`、`map-europe-z54.png`、`map-usa-z54.png`、`map-dateline-z35.png` | 东京、中欧、美国东部、日界线 | 1440×900，dark，z3.5–z5.6 |
| 极区 | `map-arctic-z22-{satellite,dark,terrain}.png`、`map-antarctic-z22-{satellite,dark,terrain}.png` | 北极 78,10；南极 -75,0 | 1440×900，dark，z2.2，三套底图 |
| 太阳 | `sun-limb-dark.png`、`sun-guangzhou-dawn.png` | 2026-12-17 12:00 UTC 夜半球边缘模拟；广州日出后 20 分钟 | 1440×900，dark，z2.2 |
| 流星 | `meteor-event.png` | 广州越秀区，等待 74 秒捕获 | 1440×900，dark，单颗 `active=1` |

## 三、已缓解但仍需说明的视觉问题

1. **北极 77–80° 过渡弧线**：对 `map-arctic-z22-terrain.png` 与 `map-arctic-z22-satellite.png` 做 2.2× 对比增强后，仍可看到极淡的同心过渡弧线；在正常对比度截图中不明显。根因是 77–80° 夜色 canvas 透明度渐退与瓦片预合成之间的有限过渡带；未声称彻底消失。
2. **z2 极冠纹理**：当前 z2 极冠使用与周围夜色/底图匹配的预合成底色，不是真实海冰纹理；无亮青圆盘或暗环，但不是卫星海冰细节。
3. **桌面分段按钮密度**：桌面 `.segmented-btn` 高度 28px，低于触控设备的 32–44px 建议值；移动端抽屉与触控按钮另做了适配。
4. **真实设备**：视觉验收只在 Chromium headless 桌面 1440×900 与手机 390×844 完成，没有 Safari/Firefox/iOS/Android 真机截图。
5. **外部瓦片与云图**：视觉截图来自真实网络；底图服务偶发限流或延迟可能影响实时截图，重复验收需要本地服务 `127.0.0.1:8799` 与外网同时可用。