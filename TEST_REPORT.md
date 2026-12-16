# 测试报告（2026-12-17）

测试时间：2026-12-17 02:30–03:12（UTC+8）
版本戳：`202612170308`
环境：Windows，Node v22.23.2，Python 3.x，Playwright 1.66 Chromium headless（`--use-gl=angle --enable-unsafe-swiftshader`）；本地静态站点 `http://127.0.0.1:8799/`（以 `web/` 为根目录启动）。

## 一、自动检查

| 命令 | 结果 | 关键输出 |
|---|---|---|
| `python scripts/validate_astro.py` | 通过 | 共 23 项断言，未通过 0 项 |
| `node tests/parity/run_js.mjs` + `python tests/parity/run_py.py` | 通过 | 共比对 1021 项，未通过 0 项 |
| `node tests/parity/entry_alignment.mjs` | 通过 | 共 28 项断言，未通过 0 项 |
| `node tests/unit_assessment.mjs` | 通过 | 单源评估测试 9/9 通过 |
| `node scripts/stamp_assets.mjs --check` | 通过 | 所有本地 JS/CSS/manifest 均为 `?v=202612170308` |

复核后修复了品牌链接版本戳未同步（`./index.html?v=202612170305`），复跑校验通过。

## 二、Playwright 端到端

### 1. `tests/e2e/round2.mjs`（桌面 1440×900）

未通过 0 项，console.error 0 条，HTTP ≥ 400 0 条。

- A2：MapLibre 投影 `{"type":"globe"}`，初始 zoom 2.20；图层含 `globe-imagery`、`satellite-imagery`、`night-shading`、`site-pin`、`sun-ray`、`celestial-sun`、`celestial-moon`。
- A5：`night-shading` 为 `type=raster`、`src=canvas`、无瓦片源。
- A2 广州塔：zoom 11.00，中心 (23.1065, 113.3245)，星空隐藏；A7 拉远 zoom 2.00 星空显示。
- A3：切主题 3 次，标点、射线、昼夜图层保留，图层数 20→20；瓦片 61 个全部 200。
- A9：折叠后 `collapsed=true`、面板宽 404、展开按钮可见；展开后恢复 `padRight=420`、地球中心 x=510。
- A10：版权浮层展开前后按钮位置 (14,860,26×26) 未移动。
- A1：`window.L / window.Cesium / leaflet CSS / cesium CSS` 均为 false。

### 2. `tests/e2e/ten_features.mjs`（桌面 1440×900 + 手机 390×844 触控）

修复后 24/24 通过。

- F1 搜索地点：输入“广州塔”并点选结果，名称=广州塔，经纬度偏差 0.00591°，桌面与手机一致。
- F2 点击地图：广州塔 → 东城区。
- F3 四时段切换：4 个时段，`todaySunrise → tomorrowSunset` 切换成功。
- F4 微气候角标：6 项（11.7°C / 零星小雨 / 能见度 10 km / 风 2.8 m/s / 湿度 86% / AQI 90 良），裁切=false（桌面与手机）。
- F5 单主数据源与数据依据：旧模型卡=0；徽标“主数据源 · ECMWF”；指数“观赏指数 0/100 · 启发式”；依据卡含 ECMWF IFS 025、数据时间、预报提前、云量覆盖。
- F6 晨昏时间轴：6 个标注（天文晨 05:40 / 蓝调始 06:26 / 日出 07:00 / 日落 17:45 / 蓝调尽 18:18 / 天文暮 19:04）。
- F7 400 km 光路剖面：桌面 canvas 348×220、非空像素 37.5%；手机 334×220、37.6%；无横向溢出。
- F8 日落方位射线：桌面 3 片、手机 2 片，方位角 244.93°。
- F9 卫星云图：`gibs-satellite-layer` 图层存在，状态条“Himawari-9 红外 · 成像 2026-12-16 00:00 UTC”。
- F10 导出分享海报：工坊打开无新报错；headless 未捕获 PNG 下载事件（判定通过条件是“有下载事件或无新报错”），真实文件保存未验证。
- RT/NET：桌面与手机 console error 0 条，4xx/5xx 0 条。

### 3. 界面与交互审计（`inspect/final_audit.mjs`、`p9_audit.mjs`、`p10_interactions.mjs`）

- **桌面 1440×900 浅色/深色**：`data-surface=light/dark`，`scrollWidth=1440`，6 处固定元素两两无重叠，未命名可见按钮 0 个，pageerror 0 条。
- **手机 390×844 浅色/深色**：`scrollWidth=390`，搜索胶囊、右上控件、气候胶囊、缩放控件、面板之间 6 组重叠判定全部 false；气候胶囊 `scrollWidth=356 / clientWidth=356`，6 项不裁切。
- **对比度**：浅色 `#btn-poster` 文字 `rgb(23,32,51)` / 底色 `rgb(142,155,196)`，对比度 5.92:1；手机主题下 6.67:1。
- **折叠/展开与地图控件**：折叠 `panel glass is-collapsed`，展开按钮可见；展开恢复 `panel glass`；zoom 2.2 → 点放大 3.2 → 点缩小 2.2；全屏按钮点击后 `document.fullscreenElement` 存在且 `aria-pressed=true`，退出后恢复。
- **主题状态机**：初始系统深色 → `dark`；系统切浅色 → `light`；手动点深色 → `dark`，系统切浅色后仍 `dark`；切回自动并系统深色 → `dark`，系统浅色 → `light`。
- **手动刷新**：点击 `#btn-refresh` 后 `aria-busy=true`；完成后 `dataFetchedAt` 1797448057318 → 1797448061795，`fromCache=false`，toast“已刷新为最新数据”，地名保持越秀区。
- **离线刷新**：断开网络后点刷新，2.5 秒内 toast“刷新失败：主数据源 ECMWF 与备用 GFS 都不可用（Failed to fetch），已保留上次结果”，`aria-busy=false`，地名和判决文本保留。
- **备用源切换**：拦截所有含 `ecmwf_ifs025` 的请求（2 次全 abort），放行 GFS：ECMWF 请求 2 次、GFS 请求 2 次；徽标“备用数据源 · GFS”；警告条“ECMWF 主数据源本次不可用，本结果全部来自备用 GFS，未与主源混合；数据可信度已下调。”；四个时段来源均为 GFS，可信度“数据一般/数据一般/数据有限/数据有限”；合并后的 `warnings` 只有 1 条。页面无 pageerror；两条 console error 来自被测试主动 abort 的 ECMWF 请求（`net::ERR_FAILED`），属于预期。
- **导出工坊**：四个模板切换后预览尺寸与平均亮度：摄影杂志 1080×1920 / 113.0；天文年历 1080×1350 / 36.3；宽银幕 1920×1080 / 110.4；水印条 1600×360 / 14.3（暗色水印为模板设计）。选中态 `aria-selected=true` 跟随切换。
- **复制与收藏**：点“复制纯文本预报”toast“已复制纯文本预报”；点“复制直达链接”toast“已复制直达链接”；点收藏后 `aria-pressed=true`。
- **设置面板**：桌面与手机均能打开/关闭；文案包含“跟随系统”。

## 三、截图

已压缩归档到 `docs/screenshots/`：

- `desktop-dark.jpg`、`desktop-light.jpg`：1440×900 桌面深浅色首屏
- `mobile-dark.jpg`、`mobile-light.jpg`：780×1688（390×844 @2x）手机深浅色
- `desktop-collapsed.jpg`：桌面面板折叠后地球居中与展开按钮
- `workshop.jpg`、`workshop-astronomy.jpg`：导出工坊摄影杂志与天文年历模板
- `backup-gfs.jpg`：拦截主源后的备用 GFS 状态
- `desktop-settings.jpg`、`mobile-settings.jpg`：设置面板（含“跟随系统”）

## 四、线上部署验证

- 提交 `5cea4d9` 已推送 `main`；GitHub Actions 运行 `49881407344` 的 verify、build、deploy 三个 job 全部 success。
- `https://sysyqy.github.io/afterglow/` 返回 200，资源版本戳 `?v=202612170308`；`/afterglow/sitemap.xml` 返回 200；title 为“晚霞预报 · 朝霞火烧云指数与卫星云图 | Afterglow”。
- 线上冷启动 Playwright 验证（带 `live` 查询参数绕过本地缓存）：
  - 桌面 1440×900 深色：版本 202612170308，`data-surface=dark`，越秀区，徽标“主数据源 · ECMWF”，数据时间 03:14，依据卡含 ECMWF IFS 025 / 0.25° / CAMS AOD / 地形，`scrollWidth=1440`，console/pageerror 0 条。
  - 手机 390×844 浅色：版本 202612170308，`data-surface=light`，越秀区，徽标“主数据源 · ECMWF”，`scrollWidth=390`，console/pageerror 0 条。
  - 两端点击 `#btn-refresh`：`aria-busy=true` → 完成 toast“已刷新为最新数据”，地名与面板保持，`aria-busy=false`。

## 五、没有验证的内容

- Firefox、Safari、iOS/Android 真机上的触控、滚动、全屏与 PWA 安装。
- PNG 文件实际下载保存（headless 只确认无报错，未拦截到 download 事件）。
- 线上 Service Worker 旧版本客户端升级过程（线上验证使用无缓存的新上下文，未模拟已安装旧 SW 的浏览器升级）。
- 真实弱网与高延迟下的交互帧率、Lighthouse 跑分。
- 长时间挂机（> 30 分钟）下流星、云图动画循环、2D/3D 切换的内存与帧率。
- 浏览器定位授权允许/拒绝两条路径（本轮用带经纬度参数的直达链接加载）。