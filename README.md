# afterglow

**朝霞与晚霞预报引擎。** 点击地图任意机位，实时推演太阳方向 400 公里光路上的云层遮挡，三套数值模型各自独立评分并给出分歧度，告诉你会不会烧、是什么颜色、几点出门。

[![站点](https://img.shields.io/badge/站点-sysyqy.github.io%2Fafterglow-D97757?style=flat-square)](https://sysyqy.github.io/afterglow/)
[![CI](https://github.com/sysyqy/afterglow/actions/workflows/ci.yml/badge.svg)](https://github.com/sysyqy/afterglow/actions/workflows/ci.yml)
[![许可](https://img.shields.io/badge/许可-MIT-6f7588?style=flat-square)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.11%2B-6f7588?style=flat-square)](pyproject.toml)
[![Node](https://img.shields.io/badge/Node-22-6f7588?style=flat-square)](tests/package.json)

![afterglow 站点预览：广州塔晚霞预报，三模型独立评分与分歧度](docs/preview.png)

> 截图来自 2026-12 版界面（1920×1080）。界面视觉正在重做，线上站点可能已与截图略有差异；页面结构、字段与算法以本文和代码为准。

<p align="center">
  <img src="docs/principle.svg" alt="为什么高云晚霞只有十二分钟：太阳落到地平线下 2° 后，8.5 km 的高云最先被照亮也最久，1 km 的低云已进入地球阴影" width="100%">
</p>

---

## 目录

- [为什么做：把「今晚有没有晚霞」变成可计算的问题](#why)
- [核心特性](#features)
- [快速开始](#quickstart)
- [算法总览](#algorithms)
  - [三层模型结构](#algo-layers)
  - [太阳位置](#algo-solar)
  - [日出日落与晨昏事件](#algo-events)
  - [大气光学](#algo-optics)
  - [天空颜色与色度学](#algo-sky)
  - [云层几何与 400 km 光路](#algo-raymarch)
  - [评分：从光路到 0–100 分](#algo-score)
  - [三模型独立评分与共识](#algo-consensus)
  - [数据层：一次取数、四时段共用](#algo-data)
  - [地形遮挡与地平线俯角](#algo-terrain)
  - [地图、昼夜明暗与卫星云图](#algo-map)
  - [星空与月球](#algo-starfield)
  - [前端架构与主题系统](#algo-frontend)
  - [隐私与仓库卫生](#algo-privacy)
- [一个完整的算例与 FAQ](#worked-example)
- [数据源](#data-sources)
- [验证与测试](#verification)
- [已知局限](#limitations)
- [目录结构](#layout)
- [开发与贡献](#contributing)
- [文献](#references)
- [许可](#license)

---

<a id="why"></a>

## 为什么做：把「今晚有没有晚霞」变成可计算的问题

「今晚有没有晚霞」在大众语境里接近玄学：同一个傍晚，有人看到满天火烧云，有人只看到灰蒙蒙的天。中国气象局给出的三个必要条件是：

1. **太阳光传输路径上没有降水或低云阻挡**
2. **观测地大气透明度高、能见度好，无雾霾**
3. **观测地有云作为「幕布」，被红橙光主导的阳光照亮**

这三条其实都是几何与辐射传输问题，不是经验口诀。afterglow 的出发点，就是把这三条还原成可计算、可复现、可验证的物理量：**太阳落到地平线以下之后，阳光擦过地球表面去照亮高空云；沿太阳方位角 400 公里内每一层云是否受光、是否挡住更远的云、最终到达云底的阳光还剩多少红橙光，全部由球面几何和大气光学决定。**

### 一个反直觉的几何事实

很多人以为「太阳落山了，云就暗了」。事实相反：太阳在地平线以下时，**高空云仍然被照亮**，而且被照亮的高度随太阳下沉而抬升。

观测点太阳高度角为 `h`（负值表示在地平线下），沿太阳方位角地面距离 `d` 处，地心夹角为

```
theta = d / R
```

该处当地太阳高度角为 `h' = h + theta`。若 `h' < 0`，阳光能照到的最低高度为

```
z_min = R · (1 / cos|h'| - 1)
```

其中 `R = 6371 km` 为地球半径。这个公式不依赖任何自由参数，代码里就是 `litCloudBaseHeight()`（`web/js/core/astro.js`）与 `rayHeightKm()`（`web/js/core/raymarch.js`）。

用真实代码算出来的数字：

| 观测点太阳高度角 | 受光最低高度 z_min | 含义 |
|---|---|---|
| −1° | 0.97 km | 低云以上几乎都还被照亮 |
| −2° | 3.88 km | 低云（1.5–3.0 km）已落入地球阴影，中云、高云仍受光 |
| −3° | 8.74 km | 中云开始变暗，只剩高云（9–12 km） |
| −4° | 15.56 km | 高云也接近熄灭 |
| −6° | 35.09 km | 只剩大气高层散射（民用昏影结束） |

同一套代码沿太阳方位角 400 km 算过去，`d = 395 km` 处的受光下界随距离下沉（−2° 时约 400 km 处已回到 0 km；400 km 地面距离对应的地心夹角约 3.6°，当地太阳高度角已转正）——这告诉我们：**决定你头顶云是否被照亮的，不只是头顶的云，还有太阳方向上几百公里内「上游」的云和地形。**

用广州（北纬 23.1065°、东经 113.3245°）2026 年 12 月 13 日的日落算一遍：日落时刻 09:43:33 UTC（当地时间 17:43:33），太阳高度下降速率约 −0.265°/分钟。

| 云层 | 云底/云顶 | 云底落入地影时的太阳高度角 | 距日落 |
|---|---|---|---|
| 低云 | 1.5 / 3.0 km | −1.24° | 约 1.2 分钟 |
| 中云 | 4.5 / 7.0 km | −2.15° | 约 5.5 分钟 |
| 高云 | 9.0 / 12.0 km | −3.04° | 约 9.8 分钟 |
| 高云顶 | 12.0 km | −3.51° | 约 12.0 分钟 |

这就是「高云晚霞只有约十二分钟」的几何来源：不是经验值，不是营销话术，是 `R·(1/cos|h'|−1)` 算出来的。低云在日落一两分钟后就不再被阳光直射，中云撑到五六分钟，只有高云能从日落一直烧到十二分钟后。

### 颜色也是算出来的

到达云底的阳光要先穿过极长的大气斜程。短波被瑞利散射剥掉，长波留下来，于是只剩橙红。计算里同时计入三件事：

- **瑞利散射**：`τ_R(λ) = (P/P₀) × 0.0088 × λ^(-4.05)`，λ 单位 μm，P₀ = 1013.25 hPa。550 nm 海平面处 τ_R = 0.0991。
- **气溶胶消光**：Ångström 关系 `τ_a(λ) = β · λ^(-α)`，β 由 CAMS 550 nm AOD 换算，α 缺省 1.3。
- **臭氧 Chappuis 吸收**：400–650 nm 吸收带，双峰 575 nm（4.83×10⁻²¹ cm²）与 603 nm（5.23×10⁻²¹ cm²）。**这一项常被忽略**，但 Hulburt (1953) 早就指出：太阳天顶角 90° 时，瑞利散射只贡献日落天顶天空蓝色的 1/3，臭氧 Chappuis 吸收贡献 2/3。不计臭氧，暮光天空会系统性偏黄偏绿。

用项目自己的 `singleScattering` 复现 Hulburt 效应（`pressureHpa=1013.25, aod550=0.15, angstrom=1.3`，视线指向天顶、太阳高度角 −6°）：

| 臭氧柱量 | 天顶颜色 |
|---|---|
| 0 DU | `#fff3e1`（暖白） |
| 300 DU | `#e5f3ff`（浅蓝） |
| 450 DU | `#cfe6ff`（更深的蓝） |

同样的太阳高度角、视线仰角 45° 时，0 DU 为 `#ffefd7`、300 DU 为 `#eff8ff`、450 DU 为 `#d7ebff`。把臭氧关掉，暮光天顶会从蓝退回暖黄，这跟 1953 年以前的观测不符。

### 不假装准确率

afterglow 没有做过本地观测标定，分数只应作为**相对排序**参考：60 分比 40 分更值得出门，不代表 60 分一定有火烧云。模型把能算的物理量都算了，把不能算的都标成 `caveats` 或诊断文案，而不是编一个「准确率 85%」。页面上显示的三模型分歧度、晴空判定分歧、上游挡光距离、地形遮挡角度，都是为了让用户知道「这个分数有多可信、错会错在哪」。

在线站点可以直接在地图上点选任意位置，全部计算在浏览器本地完成，没有后端、没有预生成的「热门城市」快照，也不需要 API Key。

---

<a id="features"></a>

## 核心特性

**几何是算出来的，不是猜的。** 太阳落到地平线下之后，阳光是擦过地球表面去照亮高空云的。球面几何直接给出受光起始高度：−1° 时约 1 km 以上、−2° 时 3.9 km、−3° 时 8.7 km、−4° 时 15.6 km。高云（9–12 km）的时间窗约 12 分钟，低云在日落后一两分钟就被地影吞掉。这不是调参调出来的，是 `R·(1/cos|h'|−1)` 决定的。

**颜色来自辐射传输。** 到达云底的阳光要先穿过极长的大气斜程，短波被瑞利散射剥掉，只剩橙红。计算里同时计入气溶胶的 Ångström 消光和臭氧的 Chappuis 吸收；色度转换用 Wyman, Sloan & Shirley (2013) 的 CIE 1931 解析拟合，再经 XYZ→sRGB 矩阵与 sRGB 传递函数转成 Hex。云光颜色 `cloudLightColor` 直接对 380–780 nm、步长 5 nm 的 81 个波长做积分。

**低云是遮挡，不是画布。** 太阳在 −2° 时，中云底（4.5 km）已落进地球阴影，高云底（9 km）仍受光。所以低云越多，画布越少——这条写在 `CANVAS_QUALITY = { low: 0, mid: 0.85, high: 1.0 }` 里，不是靠权重凑出来的。低云超过 65% 时还会额外严厉衰减视线（`occlusion` 下限 0.15）。

**三模型各自独立跑完整光路。** ECMWF IFS 0.25°、ICON seamless、GFS seamless 三套模型各自取 7 个距离点的云量，各自跑 400 km 光路、各自出分，再按 0.45 / 0.30 / 0.25 加权合成，不做「先平均云量再打分」——那样会产生虚假的一致性。任一模型缺失时对剩余权重归一化，并在诊断里点名说明。分歧度用极差判定：≤15 分高共识，15–28 分中等分歧，>28 分分歧很大。

**上游云墙与本地阴天分开报。** 85 km 以内是「本地画布」，85–395 km 是「上游透光走廊」。两类遮挡物理意义完全不同：`overcast_local` 是头顶本地云过厚；`blocked_upstream` 是远方云墙截断贴地红光，头顶可能是晴的。诊断文案会给出具体距离和云量，例如「西侧 93~152 km 处低云高达 88%，红光在半路被云墙截断，头顶再干净也看不到」。

**把不确定性说人话。** 结论分档：≥75「值得蹲守」、≥55「值得一看」、≥35「一般，可看可不看」、<35「别抱期望」；分歧大时改口「可能大烧但模型分歧大，务必看卫星云图确认」「有戏但分歧大，谨慎出门」「谨防白跑」。晴空判定只允许三家全部同意才封顶 15 分；只要有一家报出可用画布，就保留真实加权分并把分歧写进诊断，不靠压分掩盖。

**地形与海拔。** 用 Copernicus 90 m DEM 在太阳方位角上取 11 个距离点（0.5–50 km），算山体遮挡仰角 `horizonDeg` 与遮挡距离；高山/高塔俯瞰时地平线俯角为负（拉萨 3650 m 约 −1.79°），会让日落延后、低仰角透光窗变长。地形仰角每 1° 扣 10% 地形窗口分，下限 45%；遮挡 ≥1.0° 时诊断必须输出东侧/西侧与提前/推迟文案。

**数据一次取、四时段共用。** 每个地点只发 4 个请求：观测点全字段、东/西两条光路各 6 个远点的云量（多坐标一次取回）、地形高程 23 点、CAMS 气溶胶。今早朝霞、今晚晚霞、明早朝霞、明晚晚霞四个时段共用这一份数据包，各时段按自己的时刻与方位角 `deriveSite`。切换时段不再触网。

**AOD 首屏不阻塞。** CAMS 请求最多等 1.2 秒（`AOD_FIRST_PAINT_MS = 1200`），拿不到先用缺省 0.15 出结果并标注 `aodSource: 'fallback'`，真实 AOD 到达后通过 `aodReady` Promise 静默重算四个时段并刷新页面。请求上限 5 秒（`AOD_MAX_WAIT_MS = 5000`）。

**缓存 20 分钟。** 内存与 `localStorage` 各存一份（key `afterglow.site-cache.v2`，最多 5 条），TTL 20 分钟（`CACHE_TTL_MS = 20 * 60 * 1000`）。带 `aodPending: true` 的缓存不写入、也不直接命中，避免 AOD 缺省值被锁死 20 分钟。

**纯静态、零构建前端。** 浏览器直接加载 ES Modules，`web/index.html` 只有一份 `main.js` 入口；没有打包器、没有转译、没有 `node_modules` 运行时依赖。所有物理计算与评分都在浏览器本地完成；外部依赖只有公开免费的数据接口（Open-Meteo、CAMS、Copernicus DEM、NASA GIBS、Nominatim/Photon、Esri、OpenFreeMap）。

**开源可复核。** Python 侧 `src/afterglow/` 与 JS 侧 `web/js/core/` 逐式对应，同一份夹具 `tests/fixtures/physics_vectors.json` 双端对拍，1021 项比对当前全部通过。天文模块对照 NREL SPA 官方测试向量：高度角误差 0.00091°（3.3″）、方位角误差 0.00550°（19.8″），远优于 0.01° 的设计容差。

---

<a id="quickstart"></a>

## 快速开始

### 环境要求

- Python ≥ 3.11（CI 用 3.12）
- Node ≥ 22（只用于测试与静态服务器，前端运行本身不需要 Node 构建）
- 浏览器：支持 ES Modules、`@property`、MapLibre GL JS 6 的现代浏览器（Chrome / Edge / Safari / Firefox 近两年版本）

### 安装 Python 依赖

```bash
pip install -r requirements.txt
```

`requirements.txt` 只有两项：`numpy>=1.26`、`requests>=2.31`。`pyproject.toml` 里还声明了 `eccodes>=1.7`，但当前源码没有导入它，CI 也只装 `requirements.txt`（见「已知局限」）。

### 跑天文模块精度自检（离线，硬断言）

```bash
python scripts/validate_astro.py
```

真实输出（2026-12-16 本机运行）：

```text
======================================================================
afterglow 天文模块自检
======================================================================

=== 1. NREL SPA 官方测试向量 ===
  PASS  SPA 高度角
        期望 39.88838°  实得 39.88747°  误差 0.00091°  (容差 0.01°)
  PASS  SPA 方位角
        期望 194.34024°  实得 194.33474°  误差 0.00550°  (容差 0.01°)
  PASS  SPA 天顶角
        期望 50.11162°  实得 50.11253°  误差 0.00091°  (容差 0.01°)

=== 2. 内部物理不变量 ===
  PASS  大气折射为正（日落延后）
        refraction = 0.5535°  折合时间约 3 秒
  PASS  同一日历日日落晚于日出
        日出 2026-12-12 22:57:49.628906  日落 2026-12-13 09:43:32.988281
  PASS  夏至昼长 > 冬至昼长（北纬 23°）
        夏至 13.58 h  冬至 10.74 h
  PASS  广州冬至昼长在 10~12 小时
        实得 10.74 h
  PASS  广州夏至昼长在 13~14.5 小时
        实得 13.58 h
  PASS  朗伊尔城 12 月极夜：无日出日落且不抛异常
        polar_night=True  sunrise=None  sunset=None
  PASS  朗伊尔城 6 月极昼：无日出日落
        polar_day=True
  PASS  拉萨 3650 m 地平线俯角为负（俯瞰）
        dip = -1.793°
  PASS  同地点同时刻，海拔不改变太阳高度角本身
        海平面 -1.32241°  3650m -1.32241°
  PASS  海平面俯角为 0
        dip = 0.000°
  PASS  气压随海拔单调递减
        0m 1013.2  1000m 899.5  3650m 656.2 hPa
  PASS  高度角为有限值
        -0.3308471658228991
  PASS  方位角为有限值
        245.09902630356154

=== 3. 回归护栏（已修 bug 的边界）===
  PASS  B1 静风 0 不被 `or` 当缺测
        pipeline.py 用 is not None 判断风速
  PASS  B2 缺两家鲜艳度时按有值模型归一化
        vividness=1.6（期望 1.6，旧版会得 0.96）
  PASS  B2 三家都有鲜艳度时按权重加权
        vividness=1.200000（期望 1.200000）
  PASS  B3 日出事件文案用东侧
        东侧地形遮挡约 3.0°（17 km 处），贴地燃烧窗口被压缩，实际见日出比平地推迟约 15 分钟
  PASS  B3 日落事件文案用西侧
        西侧地形遮挡约 3.0°（17 km 处），贴地燃烧窗口被压缩，实际见日落比平地提前约 15 分钟
  PASS  B4 日出推迟 / 日落提前
        东侧山体遮挡 → 见日出推迟；西侧山体遮挡 → 见日落提前
  PASS  B6 CLEAR_SKY_SCORE_CAP 单一来源
        consensus=15.0 raymarch=15.0

======================================================================
共 23 项断言，未通过 0 项
======================================================================
```

两点说明，都是照实写的：

- 输出里的「refraction = 0.5535° 折合时间约 3 秒」是脚本把「分钟」印成了「秒」（0.5535° ÷ 0.22°/min ≈ 2.5 分钟）。数值本身没问题，标签有笔误。
- 回归护栏 B3/B4 已覆盖「东侧山体 → 日出推迟、西侧山体 → 日落提前」的语义，与 `scoring.js` / `consensus.py` 当前实现一致。

### 额外跑 Open-Meteo 交叉验证（联网，非阻塞）

```bash
python scripts/validate_astro.py --cross-check
```

脚本明确把它标成「非阻塞参考」：本模块计入大气折射，Open-Meteo 的日出日落接口不计，两者有 54–119 秒的系统差。这是物理定义差异，不是误差，所以只打印不判定。

### 跑一个城市的预报（已归档脚本，需要联网）

旧的 `scripts/build_forecast.py` 已归档到 `scripts/archive/build_forecast.py`，CI 不再调用它，首页也不读它生成的快照。想手工跑一次完整管线：

```bash
python scripts/archive/build_forecast.py --city 广州 --dry-run
```

它走 Python 侧 `afterglow.pipeline.build_forecast`，默认城市列表含北京、上海、广州、深圳、杭州、成都、重庆、西安、武汉、南京、哈尔滨、乌鲁木齐、拉萨、昆明、三亚、香港、台北、东京、首尔、新加坡、曼谷、悉尼、墨尔本、奥克兰、迪拜、开罗、莫斯科、柏林、巴黎、伦敦、罗马、纽约、洛杉矶等；`--dry-run` 只打印统计不写文件，输出路径为 `web/data/global-snapshot.json`（当前仓库没有 `web/data/`，因为站点不依赖快照）。注意：旧版 README 写的 `--offline` 参数并不存在。

### 浏览器本地启动（零构建）

```bash
python -m http.server 8000 --directory web
# 打开 http://127.0.0.1:8000/
```

或者用测试自带的静态服务器（固定 127.0.0.1:8765，e2e 脚本默认连它）：

```bash
node tests/e2e/serve.mjs
```

两者都只是把 `web/` 目录静态托管。页面里的地图与数据请求走 HTTPS 公网接口，所以浏览器需要联网；算法本身不需要任何服务端。

### 测试命令

```bash
# 1) 天文自检
python scripts/validate_astro.py

# 2) 双端同源对拍（先 JS 产出 JSON，再 Python 比对）
node tests/parity/run_js.mjs /tmp/parity-js.json
python tests/parity/run_py.py /tmp/parity-js.json

# 3) 入口模块对齐检查（28 项断言）
node tests/parity/entry_alignment.mjs

# 4) 端到端（需先启动 8765 静态服务器，且 tests/ 下已装 Playwright）
cd tests && node e2e/ten_features.mjs
cd tests && node e2e/audit_layout.mjs

# 5) 静态资源版本戳检查（只校验不改写）
node scripts/stamp_assets.mjs --check
```

`tests/` 下还有 `e2e/smoke.mjs`、`e2e/verify.mjs`、`e2e/theme_transition.mjs`、`e2e/tint_matrix.mjs` 等历史验收脚本；它们依赖本地已安装的 Playwright 与运行中的 8765 服务。CI 只跑第 1、2、3、5 项（见 `.github/workflows/ci.yml`），e2e 不在 CI 里。

---


<a id="algorithms"></a>

## 算法总览

> 这一章按数据流动的顺序讲：太阳位置 → 晨昏事件 → 大气光学 → 天空颜色 → 云层几何与 400 km 光路 → 评分 → 三模型共识 → 数据层 → 地形 → 地图 → 星空 → 前端架构。每一节都对应仓库里的真实文件与函数名；文中所有数值都来自当前代码或测试输出，不来自「印象」。
>
> 细粒度版本（逐函数签名、公式推导与常量表）见 [docs/algorithm.md](docs/algorithm.md)；本文是它的完整可读版。

<a id="algo-layers"></a>

### 三层模型结构

![afterglow 数据流与模块架构：Open-Meteo/CAMS/DEM → fetchSiteBundle → deriveSite → raymarch → scoring → viewmodel → renderer](docs/architecture.svg)


整个系统可以拆成三层，越往下越接近物理、越往上越接近工程：

| 层 | 做什么 | 代表文件 | 是否有自由参数 |
|---|---|---|---|
| **几何与辐射层** | 太阳位置、晨昏时刻、受光高度、光路透射、受光云色、单次散射天空色 | `core/astro.js`、`core/optics.js`、`core/raymarch.js`、`optics/scattering.py` | 无（全是物理常数与几何） |
| **因子与评分层** | 画布质量、遮挡、透明度、地形窗口、三模型加权、分歧度、诊断 | `core/raymarch.js`（`raymarchScore`）、`core/scoring.js`、`scoring/model.py` | 有，但每个系数都有物理含义或出处 |
| **表现与数据层** | 取数、缓存、时区对齐、ViewModel、渲染、主题、地图 | `services/*`、`ui/*`、`map/*`、`state/theme.js` | 纯工程 |

`web/js/core/` 下的四个模块（`astro.js`、`optics.js`、`raymarch.js`、`scoring.js`）是纯函数、不碰 DOM、不碰网络，Node 与浏览器都能直接 import；`src/afterglow/` 下 Python 侧与之逐式对应。`tests/parity/` 用同一份夹具把两端跑一遍，逐项比对。

<a id="algo-solar"></a>

### 太阳位置

实现：`web/js/core/astro.js` 的 `solarPosition(date, lat, lon, opts)` 与 `src/afterglow/astro/solar.py` 的 `solar_position()`。算法出处是 Meeus《Astronomical Algorithms》第 25 章（太阳位置）、第 7 章（章动）、第 16 章（大气折射），辅以 IAU 1980 章动理论、Espenak & Meeus 的 ΔT 多项式与 Sæmundsson 折射公式。

#### 时间系统：UTC → 儒略日 → 力学时

1. **儒略日**：按 Meeus 第 7 章的标准公式把 UTC 年月日时分秒换算为 `JD_UT`，1 月、2 月归入上一年，并用格里高利历修正项 `b = 2 − a + floor(a/4)`。
2. **ΔT**：`TT − UT1`（秒），用 Espenak & Meeus (2006) 分段多项式：`y < 2005` 用 5 次多项式，`2005 ≤ y < 2050` 用 `62.92 + 0.32217t + 0.005589t²`，2050–2150 与 2150 以后另有分段式。2026 年附近 ΔT ≈ 69 秒。
3. **儒略世纪数**：`T = (JDE − 2451545.0) / 36525`，JDE = JD_UT + ΔT/86400。后续所有周期项都用 `T` 展开。

#### 太阳视位置

- **几何平黄经**：`L0 = 280.46646° + 36000.76983°·T + 0.0003032°·T²`
- **平近点角**：`M = 357.52911° + 35999.05029°·T − 0.0001537°·T²`
- **轨道离心率**：`e = 0.016708634 − 0.000042037·T − 0.0000001267·T²`
- **中心差**：`C = (1.914602 − 0.004817T − 0.000014T²)·sin M + (0.019993 − 0.000101T)·sin 2M + 0.000289·sin 3M`
- **真黄经**：`λ_true = L0 + C`；**日地距离**：`R = 1.000001018·(1−e²)/(1 + e·cos ν)`，`ν = M + C`
- **光行差**：`−20.4898″ / R`（Meeus 式 25.10）
- **章动**：加黄经章动 `Δψ`；黄赤交角取平黄赤交角加交角章动 `Δε`
- **视黄经**：`λ = λ_true + Δψ + aberration`

代码里的章动是一个**截断的 IAU 1980 序列**：黄经章动 `Δψ = (−17.20 sin Ω − 1.32 sin 2L − 0.23 sin 2L_m + 0.21 sin 2Ω)/3600`（度），交角章动 `Δε = (9.20 cos Ω + 0.57 cos 2L + 0.10 cos 2L_m − 0.09 cos 2Ω)/3600`。`Ω = 125.04452° − 1934.136261°·T` 是月亮平升交点黄经，`L` 是太阳平黄经，`L_m` 是月亮平黄经。Python 侧 docstring 写「采用 IAU 1980 理论的前 9 项」，同时算了 `M_sun`、`M_moon`、`F_moon`、`D_moon` 却只用于占位（`_ = (...)`）——**实际生效的是上面 4 项**。之所以仍然够用，是因为它只被用来修正 0.001° 量级的黄经，NREL 测试向量验证了最终误差在 0.006° 以内；若要更高精度，需要补齐 Meeus 表 22.A 的其余项。

**平黄赤交角**用 Laskar (1986) 的 10 阶多项式（IAU 1976 基准）：`ε0 = 23°26′21.448″ + Σ c_i·u^i / 3600`，`u = T/100`，系数从 `−4680.93″` 到 `2.45″`。**真交角** `ε = ε0 + Δε`。

#### 赤道坐标 → 地平坐标

- **赤经**：`α = atan2(cos ε · sin λ, cos λ)`
- **赤纬**：`δ = asin(sin ε · sin λ)`（黄纬 β 取 0）
- **格林尼治平恒星时**：`GMST = 280.46061837° + 360.98564736629°·(JD − 2451545.0) + 0.000387933°·T² − T³/38710000`
- **视恒星时**：`GAST = GMST + Δψ·cos ε`
- **地方时角**：`H = GAST + λ_obs − α`，归一化到 `(−180°, 180°]`
- **天顶角余弦**：`cos z = sin φ·sin δ + cos φ·cos δ·cos H`
- **几何高度角**：`h_true = 90° − z − 视差`，太阳地平视差约 `8.794″·sin z`（量级 0.0024°，对霞光预报可忽略，但代码计入了）
- **方位角**：正北为 0°、顺时针向东：`az = atan2(−sin H·cos δ, cos φ·sin δ − sin φ·cos δ·cos H)`，归一化到 `[0°, 360°)`

#### 大气折射：Sæmundsson (1986)

对**真高度角** `h` 做折射修正，得到视高度角 `h_app = h_true + R(h)`：

```
R(h) = 1.02 / tan((h + 10.3/(h + 5.11))°) / 60        （度）
R' = R · (P / 1010) · 283 / (273 + T)
```

其中 `h` 先被夹到 `max(h_true, −0.5°)`，当 `h_true < −1°` 时折射直接返回 0（太阳本体已不可见）。典型值：地平线附近约 34′（0.57°），−0.5° 处约 0.55°。`validate_astro.py` 实测广州 2026-12-13 15:43 UTC 的折射为 0.5535°。

这个 `−1°` 截断有一个容易被忽略的副作用，必须在这里说清楚：折射函数在真高度角 −1° 处**不连续**——真高度 −0.999° 时视高度约 −0.4455°，真高度 −1.001° 时视高度约 −1.001°。而 `solarEvents` 找的是**视高度角**穿越 −0.833° 的时刻，二分法会收敛到这个跳变点，也就是「真高度角 ≈ −1.0°」的位置。对广州 2026-12-13，代码给出的日落 09:43:32.988 UTC 比「真高度角 −0.833°」的几何日落 09:42:45.225 UTC 晚约 48 秒。这是一个约 0.17° 的系统偏移（高纬更明显）。它不影响受光几何（光路用的是同一套视高度角），但会让「日出日落时刻」比标准定义略晚；已在「已知局限」里列出。修复方向是让 `findCrossing` 用真高度角穿越 `−0.833°`，而不是视高度角穿越 `−0.833°`。

#### 精度：对照 NREL SPA

`scripts/validate_astro.py` 用 NREL SPA 官方测试向量（Reda & Andreas 2004 附录 A）：2003-10-17 19:30:30 UTC，39.742476°N、−105.1786°E、1830.14 m、820 hPa、11 °C、ΔT = 67 s。官方值：高度角 39.88838°、方位角 194.34024°、天顶角 50.11162°。本实现：

| 量 | 本模块 | 官方 | 误差 | 折合角秒 |
|---|---|---|---|---|
| 高度角 | 39.88747° | 39.88838° | 0.00091° | 3.3″ |
| 方位角 | 194.33474° | 194.34024° | 0.00550° | 19.8″ |
| 天顶角 | 50.11253° | 50.11162° | 0.00091° | 3.3″ |

误差容差 0.01°，三项都远低于。折合到 12 km 高度的云层，0.0055° 的方位误差对应水平偏移不到 1.2 m；折合到时间，0.00091° ÷ 0.25°/min ≈ 0.22 秒。旧版 README 说「折合云层 12 km 高度上的水平偏移误差 < 3 m，日出日落时刻误差 < 3 s」——水平偏移的数量级对，但 0.0055° 在 12 km 处的弧长是 `12000 m × 0.0055 × π/180 ≈ 1.15 m`，说 3 m 偏保守。

<a id="algo-events"></a>

### 日出日落与晨昏事件

实现：`solarEvents(localDate, lat, lon, utcOffsetHours)`，Python 侧 `solar_events()`。

#### 阈值表

`THRESHOLDS` 里定义的全部阈值（太阳视高度角，度）：

| 事件 | 阈值 | 说明 |
|---|---|---|
| 日出 / 日落 `sunrise` | **−0.833°** | 太阳半径 0.267° + 地平线折射 0.567° 的经典组合 |
| 黄金时刻 `golden` | +6.0° | 晨间 `goldenHourStart` 是上升沿，傍晚 `goldenHourEnd` 是下降沿 |
| 民用昏影 `civil` | −6.0° | `civilDawn` 上升沿、`civilDusk` 下降沿 |
| 航海昏影 `nautical` | −12.0° | `nauticalDawn` / `nauticalDusk` |
| 天文昏影 `astro` | −18.0° | `astronomicalDawn` / `astronomicalDusk` |
| 蓝调上界 `blueUpper` | −4.0° | 蓝调结束 / 开始的界 |
| 蓝调下界 `blueLower` | −8.0° | 蓝调开始 / 结束的界 |

#### 四个蓝调字段，注意方向

`astro.js` 的 `solarEvents()` 返回四个蓝调时刻，**它们是两对下降沿/上升沿，不是一对**：

| 字段 | 阈值 | 方向 | 含义 |
|---|---|---|---|
| `blueHourStart` | −4° | **下降沿**（傍晚） | 太阳落到 −4° 以下，傍晚蓝调开始 |
| `blueHourEnd` | −8° | **下降沿**（傍晚） | 太阳落到 −8° 以下，傍晚蓝调结束 |
| `blueHourDawnStart` | −8° | **上升沿**（清晨） | 太阳升到 −8° 以上，清晨蓝调开始 |
| `blueHourDawnEnd` | −4° | **上升沿**（清晨） | 太阳升到 −4° 以上，清晨蓝调结束 |

Python 侧字段命名一致：`blue_hour_start = find(-4, rising=False)`、`blue_hour_end = find(-8, rising=False)`、`blue_hour_dawn_start = find(-8, rising=True)`、`blue_hour_dawn_end = find(-4, rising=True)`。`viewmodel.js` 的晨昏时间轴里用的是 `blueHourDawnStart`（标「蓝调始」）与 `blueHourEnd`（标「蓝调尽」）。旧版 README 没有提到这四个字段；只写「蓝调」而不区分上升沿/下降沿，容易让人误以为只有一对蓝调时刻。

之所以用 −4° 到 −8°，是因为这是 Chappuis 吸收主导的区间：太阳落到 −4° 以下，直射光里的蓝紫几乎被臭氧吃干，天空的蓝主要来自高层大气的散射与臭氧吸收的组合，色温最低、饱和最高。`theme.js` 的 `data-sky` 分档里也把 `−6° ~ −3°` 叫 `blue`（蓝调时刻）。

#### 求根方法

`findCrossing(start, end, threshold, lat, lon, rising, tolSec = 1)`：

1. 以 10 分钟为步长扫描 `[start, end]`，比较前后两点与阈值的符号变化（上升沿要求 `prev < th ≤ cur`，下降沿要求 `prev ≥ th > cur`）。
2. 一旦变号，在 `[prevT, cur]` 内二分到 1 秒容差。
3. 找不到返回 `null`。

一天的时间窗按**本地日历日**定义：`solarEvents` 接收的 `localDate` 用 UTC 字段表示当地年月日，`start = midnight_utc − utcOffsetHours·3600s`，`end = start + 86400s`。这一点很重要：广州（UTC+8）的「12 月 13 日」日出发生在 UTC 12 月 12 日 22:57，如果不做时区平移，东亚的日出会落到下一个 UTC 日，昼长算成负数。`slots.js` 用 Open-Meteo 返回的 `utc_offset_seconds` 做这个平移。

#### 极昼 / 极夜与正午

- 在窗口内取 48 个 30 分钟采样点，`minE > −0.833°` 判极昼，`maxE < −0.833°` 判极夜；这两种情况下 `sunrise` 与 `sunset` 都返回 `null`，`slots.js` 会把该时段标成 `empty: true` 并给出「该地点当前处于极昼/极夜，没有日出日落」。
- `solarNoon`：先 5 分钟粗扫描找最高点，再用前后各 5 分钟三点抛物线插值精修到秒级（Python 侧步长 5 分钟；JS 侧 5 分钟扫描 + 300 秒差分插值）。
- 黄金时刻的起止、晨昏各阶段都用同一套 `findCrossing` 求，互不依赖。

验证脚本里的物理不变量：广州冬至昼长 10.74 h、夏至 13.58 h；朗伊尔城 12 月极夜、6 月极昼；同地点同时刻海拔不改变太阳高度角本身（海拔只通过地平线俯角影响日出日落）；气压随海拔单调递减（0 m 1013.2 hPa、1000 m 899.5 hPa、3650 m 656.2 hPa）。

<a id="algo-optics"></a>

### 大气光学

实现：`web/js/core/optics.js` 与 `src/afterglow/optics/atmosphere.py`。采样波长固定为 380–780 nm、步长 5 nm，共 81 个点（`WAVELENGTHS`）。大气顶取 100 km（`TOP_KM = 100`）。

#### 三种成分的垂直分布

标高（scale height）取常数：

| 成分 | 标高 / 分布 | 代码 |
|---|---|---|
| 空气分子（瑞利） | 指数，H = 8.5 km | `SCALES.air = 8.5` |
| 气溶胶 | 指数，H = 1.2 km | `SCALES.aerosol = 1.2` |
| 臭氧 | 高斯，中心 22 km、σ = 3 km | `SCALES.ozone = 22`，`exp(−0.5·((z−22)/3)²)` |

#### 瑞利散射光学厚度

```
τ_R(λ) = (P / P₀) × 0.0088 × λ^(-4.05)      λ 单位 μm，P₀ = 1013.25 hPa
```

出处标注为气象行业标准 QX/T 公式 (7)。代入 λ = 0.55 μm、P = P₀ 得 τ_R = 0.09909，与文献公认值 0.098–0.100 一致。波长的 −4.05 次方是瑞利散射「短波被剥掉」的来源：450 nm 处 τ_R ≈ 0.2233，650 nm 处只有 0.0504，750 nm 处 0.0282。气压 P 来自观测点 `surface_pressure`（ECMWF 模型值），缺测时用 `pressureAtElevationHpa(elevationM)` 按气压高度公式 `P = 1013.25·exp(−E₀/8400)` 推算：0 m → 1013.25 hPa、1000 m → 899.5 hPa、3650 m（拉萨）→ 656.2 hPa。注意 JS 的 `deriveSite` 目前直接把 `surface_pressure` 原样传给光学层，没有在缺测时调用这个公式——`pressureAtElevationHpa` 只在 `tests/parity` 与 Python 侧被用到。这是数据层与光学层之间一个尚未接上的细节（见「已知局限」）。

#### 气溶胶消光：Ångström

```
τ_a(λ) = β · λ^(−α)
β = AOD₅₅₀ · 0.55^α
```

- `aod550` 来自 CAMS 550 nm 气溶胶光学厚度，缺省 **0.15**（`AOD_FALLBACK`），并在 `aodSource: 'fallback'` 里标注。
- 波长指数 `α` 缺省 **1.3**（Ångström 1929；Mani 1969 的经验值）。细模态（烟雾、人为污染）α 偏大 1.3–2.0；粗模态（沙尘、海盐）α 偏小甚至为负。当前实现固定 1.3，没有按地点/季节动态估计。
- 光学厚度直接由 `aerosolOD(wl, aod550, alpha)` 给出；对 AOD = 0.2、α = 1.3：450 nm → 0.2596、550 nm → 0.2000、650 nm → 0.1610、750 nm → 0.1336。

#### 臭氧 Chappuis 吸收

`ozoneCrossSection(wl)` 用一张 380–720 nm 的离散截面表线性插值，单位 cm²/分子。峰值在 575 nm（4.83×10⁻²¹）与 603 nm（5.23×10⁻²¹），与 Brion et al. (1998) 的双峰一致；603 nm 处 Anderson & Mauersberger (1992) 的激光测量值是 5.16±0.03×10⁻²¹。积分校验：`chappuis_integrated_check()` 在 410–690 nm 上以 0.5 nm 步长积分得到 **6.1989×10⁻¹⁹ cm²·molecule⁻¹·nm**，对照 Serdyuchenko et al. (2014) 的 (6.22 ± 1.6%)×10⁻¹⁹，相对偏差 **−0.34%**（旧 README 写的 −0.4% 略偏大，此处按实测值更正）。两个峰值偏差 0.0%。

臭氧光学厚度：

```
τ_O3(λ) = σ_O3(λ) × DU × 2.687×10¹⁶     （每 Dobson 单位的分子数 MOL_PER_DU）
```

默认臭氧柱量 300 DU。以 AOD = 0.2、300 DU 为例，550 nm 的臭氧光学厚度约 0.0243，650 nm 约 0.0176，750 nm 为 0（截面表在 720 nm 截止）。臭氧不散射只吸收，所以它只出现在透过率项 `exp(−τ)` 里。

#### 斜程路径：Kasten & Young (1989)

```
AM(θz) = 1 / (cos θz + 0.50572 × (96.07995 − θz)^(−1.6364))
```

`airMass(zenithDeg)` 把天顶角夹在 0–90°。实测值：z = 0° → 0.9997、60° → 1.994、80° → 5.586、89° → 26.31、90° → 37.92。θz → 90° 时仍有限（约 38），比 `sec θz` 在 90° 处发散稳定得多。需要强调：**在单次散射与云光颜色两个积分里，真正用的是沿几何路径的数值积分（对数步长），Kasten-Young 的 `airMass` 主要作为工具函数与对拍项**，不是天空色计算的主路径。

<a id="algo-sky"></a>

### 天空颜色与色度学

实现：`web/js/core/optics.js` 的 `singleScattering`、`cloudLightColor`、`spectrumToRGB`；Python 侧 `optics/scattering.py` 与 `optics/color.py`。

#### 太阳光谱与色度学

- **太阳光谱**：Planck 黑体 5778 K，归一化到 550 nm 处为 1（`planck(wl, T=5778)`）。用黑体近似太阳光谱只关心相对形状，色相误差可忽略。
- **CIE 1931 2° 配色函数**：Wyman, Sloan & Shirley (2013) 的多瓣分段高斯解析拟合，`x̄` 3 瓣、`ȳ` 2 瓣、`z̄` 2 瓣，共 7 组系数，形式为 `Σ α_i·exp(−0.5·((λ−β_i)·S(λ−β_i, γ_i, δ_i))²)`，`S` 在 `λ < β` 时取 `γ`、否则取 `δ`。之所以用解析拟合而不是查表：标准表有 81×3 个点、来源版本杂、手抄易错；解析式只有 7 组系数，代码里可自检。
- **积分**：梯形法，380–780 nm 步长 5 nm。实测 `∫ȳ dλ = 106.945`（标准表聚合值约 106.86，差 0.08%）；450 nm 处 `x̄ = 0.3438, ȳ = 0.0334, z̄ = 1.7814`，550 nm 处 `0.4337, 0.9945, 0.00876`，650 nm 处 `0.2836, 0.1100, 3.0×10⁻⁸`。
- **XYZ → sRGB**：IEC 61966-2-1 的 3×3 矩阵（`3.2404542, −1.5371385, −0.4985314` 等），再做 sRGB 传递函数（线性段 `12.92c`，其余 `1.055·c^(1/2.4) − 0.055`）。

**归一化方式必须讲清楚**：`spectrumToRGB()` 不是按亮度归一化，而是把三通道线性值按其中**最大值**归一化（`peak = max(lin)`，再 `clip(v/peak, 0, 1)`），然后才做 gamma。这样输出的颜色**保留了色相与饱和度，丢掉了绝对亮度**——同一色相下更暗的天空和更亮的天空会得到同一个 Hex。这也解释了为什么极端消光下颜色会变成纯红（`#ff0000`）或纯黑（全通道被截到 0）：`g`、`b` 相对于 `r` 小到被 8 位量化吃掉。代码注释把这叫「保持色相的归一化」，它的设计目的是让色卡始终能显示可辨认的颜色，而不是精确的亮度图。要比较亮度，看 `intensity`（时间轴里的 `score/100`）而不是 Hex。

#### 单次散射天空辐亮度

`singleScattering(atm, geom, nSteps=120, maxPathKm=900)` 沿视线做球面分层数值积分：

```
L(λ) = E☉(λ) ∫ [β_R·P_R(Θ) + β_a·P_a(Θ)] · T_sun(s,λ) · T_view(s,λ) ds
```

- **相函数**：瑞利 `P_R = 3/4·(1 + cos²Θ)`；气溶胶用 Henyey-Greenstein，`g = 0.7`（大陆气溶胶典型前向散射），`P_a = (1−g²)/(4π·(1+g²−2g·cosΘ)^1.5)`。
- **散射角**：`cosΘ = −(cos(90°−h)·cos θv + sin(90°−h)·sin θv·cos Δφ)`，其中 `h` 是太阳高度角、`θv` 是视线天顶角、`Δφ` 是视线相对太阳的方位角差。
- **积分路径**：从 0.05 km 到 900 km 按几何级数（对数步长）取 120 个中点，计算该点距地心 `r = sqrt(R² + s² + 2R·s·cos θv)`、海拔 `z = r − R`，`z > 100 km` 时停止。
- **该点的太阳高度角**：`h_local = asin(sin h·cos(arc) + cos h·sin(arc)·cos Δφ)`，`arc = s/R` 弧度——视线路径上每一点看到的太阳高度都不同，这是球面几何与平面近似的分水岭。
- **阳光路径的光学厚度** `sunPathOD(z, h_local, τ_R, τ_a, τ_O3)`：先判断该点是否在地球阴影里（`earthShadowDistance(h, elev) !== Infinity` 则返回 `null`，该点不发光），再沿太阳方向到 100 km 大气顶积分（60 个对数步长，上限 4000 km），累计空气、气溶胶、臭氧三列的密度积分并乘上各自的 τ。臭氧用高斯层密度 `exp(−0.5·((z−22)/3)²)/22`。
- **地影距离** `earthShadowDistance(heightKm, sunElevDeg)`：`r = R + h`、`ψ = 90° − h_sun`、`disc = r²cos²ψ − (r² − R²)`；`disc < 0` 返回 `Infinity`（不被地影截断，即该高度在阳光里）；否则取两根中正的最小值作为光线进入地影的距离。
- **视线透过率** `T_view` 是沿途累积的 `(β_R + β_a)ds` 的指数，逐点累乘。
- **返回值**：`{spectrum, wavelength, litFromHeightKm, color}`。`litFromHeightKm` 是视线第一个被照亮的点的高度——用于验证「暮光时视线只有高处才被阳光照到」。

局限：**单次散射近似**，忽略多次散射；气溶胶单一 HG 相函数，不做 Mie；不含云对入射光的再散射；标高常数不随纬度季节变化；大气顶 100 km。Haber et al. (2005) 指出多次散射在暮光中贡献可达 10–20%，主要影响亮度而不是色相。

#### 云底受光颜色 `cloudLightColor`

`cloudLightColor(atm, cloudHeightKm, sunElevDeg)`：对每个波长计算阳光从云底高度沿太阳方向到大气顶的光学厚度 `tauSun`（与上面 `sunPathOD` 同一套，若云底在地影里返回 `{r:0,g:0,b:0}` 即黑色），然后

```
spectrum(λ) = planck(λ, 5778K) · exp(−tauSun(λ))
color = spectrumToRGB(spectrum)
```

这就是「到达云底的阳光颜色」。用 `pressureHpa=1013.25, aod550=0.15, angstrom=1.3, ozoneDu=300` 算几组真实值（Hex 经过峰值归一化，只反映色相）：

| 云底高度 | 太阳高度角 | 结果 | 说明 |
|---|---|---|---|
| 1.5 km（低云） | 0° | `#ff5f00` | 橙红 |
| 1.5 km | −0.5° | `#ff3700` | 更红，但 −1.5° 起变黑（地影） |
| 4.5 km（中云） | 0° | `#ff9a00` | 金橙 |
| 4.5 km | −1.5° | `#ff4800` | 红 |
| 4.5 km | −2° | `#ff0000` | 纯红（绿蓝通道被量化吃掉） |
| 4.5 km | −2.5° | `#000000` | 落入地影 |
| 9 km（高云） | 0° | `#ffbe56` | 暖金 |
| 9 km | −2° | `#ff7900` | 橙 |
| 9 km | −3° | `#ff0000` | 红 |
| 9 km | −4° | `#000000` | 落入地影 |
| 12 km（高云顶） | −3° | `#ff5200` | 橙红 |
| 12 km | −4° | `#000000` | 落入地影 |

表中「变黑」的阈值与前面几何算出的云底受光阈值完全吻合（低云 −1.24°、中云 −2.15°、高云 −3.04°、12 km −3.51°），这是几何与辐射两条路径互相验证的一个好例子。

在浏览器里，`viewmodel.js` 的 `opticsGlowHex(site, sunElevDeg, kind)` 用 `cloudLightColor` 在 4.5 km 云底、事件时刻太阳高度角 +1°（日落）或 `max(0.5°, elev + 1°)`（日出）处算一个兜底色；峰值时刻优先用时间轴 `summary.peakColor`（来自 `glowColorHex` 的简化配色）。两套配色并不完全一致：时间轴的 `glowColorHex` 是按主力云层查表（高云粉 `[214,96,140]`、中云橙 `[255,122,48]`、低云 `[255,148,66]`、晴空微霞紫 `[150,120,180]`、本地阴天灰 `[120,126,138]`、上游挡光灰蓝 `[90,96,110]`）再按 AOD 向 `[140,140,145]` 混合、按强度 `0.35 + 0.65·intensity` 压暗。读代码时要注意这个区别：**色卡上的「预测霞光主色」可能是时间轴查表色，也可能是光学积分色，取决于时间轴有没有峰值帧。**

<a id="algo-raymarch"></a>

### 云层几何与 400 km 光路

![400 km 光路几何：太阳在地平线下 −2° 时受光下界约 3.9 km，低云落入地球阴影，中云与高云仍被照亮](docs/score-flow.svg)

实现：`web/js/core/raymarch.js`（687 行）与 `src/afterglow/physics/raymarch.py`。这是整个项目最核心的模块。

#### 云层高度与常量

| 层 | 云底 `CLOUD_BASE_KM` | 云顶 `CLOUD_TOP_KM` | 画布质量 `CANVAS_QUALITY` | 消光系数 `CLOUD_EXTINCTION`（每 100% 云量、每 km） |
|---|---|---|---|---|
| 低云 low | 1.5 km | 3.0 km | **0.0**（低云是遮挡物，不是画布） | 2.4 |
| 中云 mid | 4.5 km | 7.0 km | 0.85 | 1.4 |
| 高云 high | 9.0 km | 12.0 km | 1.0 | 0.6 |

其他关键常量：

| 常量 | 值 | 含义 |
|---|---|---|
| `LOCAL_CANVAS_MAX_KM` / `UPSTREAM_MIN_KM` | 85 km | 0–85 km 本地画布；85–395 km 上游透光走廊 |
| `CLEAR_SKY_CANVAS_THRESHOLD` | 0.08 | 本地中云+高云平均 < 8% 判万里无云 |
| `CLEAR_SKY_SCORE_CAP` | 15.0 | 晴空时火烧云得分上限 |
| `CANVAS_OPTIMAL_LO` / `HI` | 0.40 / 0.60 | 画布质量最优区间 |
| `CANVAS_OVERLOAD_SLOPE` / `FLOOR` | 1.25 / 0.10 | 超过 0.60 后每多 0.1 扣 0.125，下限 0.10 |
| `MID_ONLY_CANVAS_CAP` | 0.78 | 高云 < 15% 时按「只有中云」封顶 |
| `HIGH_CLOUD_PRESENT` | 0.15 | 高云存在的判定阈值 |
| `LOW_CLOUD_ATTENUATION` | 0.6 | 低云对视线的基础线性遮挡系数 |
| `LOW_CLOUD_OCCLUSION_THRESHOLD` | 0.65 | 本地低云超过 65% 额外严厉衰减 |
| `BLOCKED_TRANSMITTANCE` | 0.35 | 总透射率低于此值判「被挡死」 |
| `BLOCKED_UPSTREAM_MIN_DROP` | 0.25 | 单段透射率跌幅达到此值才算上游云墙 |
| `OVERCAST_LOCAL_THRESHOLD` | 0.5 | 本地段累计透射率低于此值算本地阴天 |
| `PRECIP_EXTINCTION` | 1.2 | 降水消光系数（每 mm/h、每 km 光路） |
| `AOD_CLEAN_BASELINE` / `AOD_SCORE_PENALTY` | 0.15 / 1.4 | AOD 扣分基线与系数 |
| `TERRAIN_WINDOW_PENALTY` / `FLOOR` | 0.10 / 0.45 | 地形窗口每度扣 10%，下限 0.45 |
| `HORIZON_ALPHA_MAX_DEG` | 3.0° | 地形仰角夹在 ±3° |
| `PEAK_MAX_SUN_ELEV_DEG` / `SWEET_SPOT_DEG` | +0.5° / −1.0° | 峰值只在太阳 ≤ +0.5° 的帧里找；平台帧取最接近 −1° 的 |
| `PRESSURE_SCALE_HEIGHT_M` | 8400 m | 气压高度公式标高 |
| `REFRACTION_FACTOR` | 1.17 | 等效地球半径系数（标准大气折射） |
| `EARTH_RADIUS_KM` | 6371.0 | 地球平均半径 |

#### 光路采样点：7 个，不是 9 条射线

`weather.js` 里：

```js
export const RAY_DISTANCES_KM = [0, 35, 85, 150, 225, 310, 395];
export const TERRAIN_DISTANCES_KM = [0.5, 1.5, 3, 5, 8, 12, 17, 23, 30, 40, 50];
```

- **光路**沿太阳方位角取 **7 个距离点**：观测点本身（0 km，用观测点全字段），加上 6 个远点（35、85、150、225、310、395 km，只取 4 个精简字段 `cloud_cover_low/mid/high`、`precipitation`）。每个远点由球面大圆反算 `destinationPoint(lat, lon, azimuth, d)` 得到，多坐标拼成一个 Open-Meteo 请求一次取回。`deriveSite` 里用接口返回的吸附后坐标重算 `haversineKm` 真实距离，再按距离升序排列——所以积分用的 `distanceKm` 是真实大圆距离，不是请求值。
- **地形**沿方位角取 **11 个距离点** 0.5–50 km，加上观测点本身共 12 个点/方位角；两个方位角（朝霞、晚霞）加观测点一共 23 个坐标，一次请求取回。
- 旧版 README 写的「从观测者沿太阳方位角投射 9 条射线」是**错的**：9 是 Python 侧旧单点云层模型 `clouds/geometry.py::cast_rays(n_rays=9)` 的射线数（仰角从 2° 到 30° 的 9 条视线），不是当前前端/管线的光路采样。当前光路是 7 个距离点，单条光路（沿太阳方位角）上的 7 个点。这是本次重写更正的一处事实错误。

#### 受光高度与光束高度

`litCloudBaseHeight(sunElevDeg, distanceKm)`：

```
d = min(|distanceKm|, 0.999·R)
localElev = sunElevDeg + (d/R) · (180/π)
if localElev >= 0: return 0
return R · (1/cos|localElev| − 1)
```

`rayHeightKm(sunElevationDeg, distanceKm, horizonAlphaDeg = 0)` 把地形遮挡折进太阳高度角：`alpha` 夹在 ±3°，返回 `litCloudBaseHeight(sunElevationDeg − alpha, max(0, distanceKm))`。`alpha` 可以是负值（高处俯瞰的地平线俯角，等效太阳高度角更高，光线更晚离开低空，日落延后）。返回语义是「阳光在距离 d 处仍能照到的最低海拔（km）」，恒非负；太阳在地平线以上时返回 0（地面都受光），此时**不是被挡住**，所以 `segmentTransmittance` 不会因为高度 0 就判挡光。

实测（`rayHeightKm`，无地形遮挡）：

| 太阳高度角 | d=0 | d=150 km | d=395 km |
|---|---|---|---|
| −1° | 0.97 km | 0.00 km | 0.00 km |
| −2° | 3.88 km | 0.41 km | 0.00 km |
| −3° | 8.74 km | 2.65 km | 0.00 km |
| −4° | 15.56 km | 6.83 km | 0.19 km |
| −6° | 35.09 km | 21.05 km | 5.82 km |

注意 `rayHeightKm` 的语义是「最低受光高度」，它随距离增大而下降：地心夹角 `d/R` 把当地太阳高度角抬高，但地面本身下沉得同样多。距离远到 `d > -h·R` 时当地太阳高度角转正，返回 0（阳光直接照到地面）；此后光束贴着地面，按 0 km 高度穿过低云层，所以低云墙会挡光。这一点与「阳光切线高度」在数值上一致，代码注释里称之为「阳光切线在 distanceKm 处的海拔」。

#### 单段透射率 `segmentTransmittance`

对每个采样点，用该点的 `rayHeightKm` 判断光束是否穿过某层云：**光束海拔低于云底或高于云顶时，该层不挡光**；只有落在 `[base, top]` 区间内才按云层厚度积分。

```
cloudTau(f, base, top, rayH, k) =
    0                              if f ≤ 0 或 rayH < base 或 rayH > top
    k · f · (top − base)           否则

tau = cloudTau(low, 1.5, 3.0, rayH, 2.4)
    + cloudTau(mid, 4.5, 7.0, rayH, 1.4)
    + cloudTau(high, 9.0, 12.0, rayH, 0.6)
    + 1.2 · precip · max(0, 1 − rayH / 7)      若 precip > 0 且 rayH < 7 km

T = exp(−tau)
```

物理含义：低云最厚（液态水含量高，k=2.4/km），高云最薄（冰晶，k=0.6/km）。光学厚度正比于云量 × 云层厚度（km）× 消光系数，云量 100% 的低云整层穿过一次 τ ≈ 2.4×1.5 = 3.6，透射率只剩 `e^−3.6 ≈ 0.027`——一堵低云墙就足以把红光挡死。

**降水项的历史坑**：旧版 `tau += 1.2 · precip · rayHeightKm`，在 `rayHeightKm = 0` 时恒为 0（贴地暴雨也不衰减，审计报告 #22）。当前工作区已改为按高度线性衰减的 `heightFactor = max(0, 1 − rayH/7)`，在 `rayH = 7 km`（中云顶）处连续归零：光束越低穿过的雨柱越厚，0 km 贴地时取满值，7 km 及以上不再衰减。若你在旧 commit 上看到旧公式，以当前代码为准。

#### 主积分 `raymarch(sunElevationDeg, points, horizonAlphaDeg, observerElevationM, opts)`

1. 归一化输入：接受 `snake_case` 与 `camelCase` 两种键名（双端对拍用）；云量夹到 `[0,1]`，降水夹到 `≥0`；按距离升序排序。
2. 对每个点算 `h = rayHeightKm(sunElev, d, alpha)` 与 `segT = segmentTransmittance(...)`，累乘 `t *= segT`，记录每段的 `rayHeightKm` 与累计透射率。
3. **本地画布**：取 `distanceKm ≤ 85 km` 的点（0、35、85 三个）求 `cloudMid`、`cloudHigh`、`cloudLow` 的算术平均。`canvas = canvasQuality(mid, high)`：

   ```
   raw = high·1.0 + mid·0.85
   raw ≤ 0        → 0
   raw < 0.40     → raw / 0.40
   0.40 ≤ raw ≤ 0.60 → 1.0
   raw > 0.60     → max(0.10, 1.0 − (raw − 0.60)·1.25)
   high < 0.15    → min(q, 0.78)     （只有中云时封顶 0.78）
   ```

   最优区间 0.40–0.60 的物理含义：云太少没幕布，太多互相遮挡变灰；0.55 附近是高云大烧的典型云量。
4. **晴空判定**：`isClearSky = (mid + high) < 0.08`。
5. **本地低云遮挡**：`occlusion = 1 − 0.6·low`；若 `low > 0.65`，再额外 `occlusion = max(0.15, occlusion − (low − 0.65)·2.5)`。45% 低云保留 73% 视线；95% 低云 → `1 − 0.57 = 0.43`，再减 `0.3×2.5 = 0.75` → 下限 0.15。
6. **挡光诊断** `blockedReason(ordered, segments, eventKind)`：
   - **上游挡光**（优先报）：扫描所有 `distanceKm > 85` 的段，算 `drop = prevT − T_i`，取跌幅最大的段；若 `drop ≥ 0.25`，判 `blocked_upstream`。遮挡层取该点 `低云`、`中云`、`降水/2` 三者中最大者；文案给出区间 `[lo, hi]` 与云量百分比，例如「西侧 93~152 km 处低云高达 88%，红光在半路被云墙截断，头顶再干净也看不到」。`eventKind === 'sunrise'` 时方位词用「东侧」。
   - **本地阴天**：本地段（≤85 km）最后一段的累计透射率 `localT < 0.5` → `overcast_local`，文案给出 85 km 内低云/中云的平均值，明确写「这是本地云层过厚，不是远方云墙」。
   - 两者都不满足 → `BLOCK_NONE`。
7. 返回 `{transmittance, segments, blockedReason, blockingDistanceKm, canvasLocal, occlusionLocal, isClearSky, horizonAlphaDeg, blockType, localTransmittance, observerElevationM}`。

**为什么区分两类遮挡**：用户被「预报骗了」的主因通常是上游云墙——头顶晴、分数高，但太阳方向 150 km 处有一堵低云墙把贴地红光截断；本地阴天则是头顶就厚。两类原因的应对完全不同（前者看卫星云图确认云带位置，后者不必出门），所以绝不混报。

#### 得分函数 `raymarchScore(result, aod550)`

```
if result.isClearSky:  return min(15.0, T · 15.0)

transTerm =
    (T / 0.35)^1.5 · 0.35                        if T < 0.35
    0.35 + (T − 0.35)/(1 − 0.35) · 0.65          否则     （化简即 T）

transparency = 1 / (1 + 1.4 · max(0, aod550 − 0.15))
terrainWindow = max(0.45, 1 − 0.10 · max(0, horizonAlphaDeg))

score = 100 · canvas · transTerm · occlusion · transparency · terrainWindow
```

五个因子相乘，任何一项塌掉总分就塌：画布（本地中高云质量）、透射项（全光路云/降水遮挡）、本地遮挡（低云）、大气透明度（AOD）、地形窗口（山体压缩贴地燃烧时长）。几个典型行为：

- 透射率 ≥ 0.35 时 `transTerm` 等于 `T` 本身；低于 0.35 时按 `(T/0.35)^1.5 × 0.35` 断崖衰减，T = 0.1 时 transTerm ≈ 0.053。
- AOD = 0.15 时 transparency = 1；AOD = 0.8 时 `1/(1+1.4×0.65) = 0.524`；AOD = 0.3 时 0.827。
- 地形 α = 1° → 0.90，α = 3° → 0.70，再大由下限 0.45 兜底。
- 晴空时无论其他因子多好，分数 ≤ 15（`CLEAR_SKY_SCORE_CAP` 单一来源，从 `raymarch.js` 导出，`scoring.js` 直接复用）。

用夹具里的 8 个场景跑出来的真实分数（parity 当前输出，2026-12-16）：

| 场景 | 太阳高度 | 透射率 | 画布 | 本地遮挡 | 得分 | 遮挡类型 |
|---|---|---|---|---|---|---|
| `perfect-high-cloud` 完美高云大烧 | −2° | 0.8353 | 0.879 | 0.970 | **71.25** | 无 |
| `upstream-low-cloud-wall` 上游低云墙 | −2° | 0.0345 | 0.853 | 0.925 | **0.86** | `blocked_upstream` |
| `local-overcast` 本地阴天 | −2° | 0.0130 | 0.419 | 0.150 | **0.02** | `overcast_local` |
| `clear-sky-no-canvas` 万里无云 | −2° | 1.0000 | 0.164 | 1.000 | **15.00** | 无（晴空封顶） |
| `heavy-haze` 重霾 AOD 0.8 | −2° | 0.6977 | 0.899 | 0.936 | **30.74** | 无 |
| `mountain-occlusion` 地形遮挡 3° | −2° | 0.4907 | 0.879 | 0.970 | **29.30** | `blocked_upstream` |
| `high-plateau` 高原俯角 −1.793° | −2° | 1.0000 | 0.966 | 0.964 | **93.17** | 无 |
| `polar-night` 极夜 | −18.5° | — | — | — | 跳过 | — |

这组数字值得多看两眼：`perfect-high-cloud` 与 `high-plateau` 的差别只在海拔（俯角 −1.793° 让等效太阳高度更高，光线更晚离开低空，加上更低的 AOD 0.08）；`upstream-low-cloud-wall` 的本地画布高达 0.853（头顶高云很好），但因为 93–152 km 处低云 88% 把透射率打到 0.0345，最终只有 0.86 分——这正是「头顶完美、西边一堵墙」的物理判据；`mountain-occlusion` 在 3° 地形遮挡下，光束在 314 km 之后落进低云/中云走廊，透射率跌到 0.491 并被判为 `blocked_upstream`，再叠加地形窗口 0.70，得分 29.30。

#### 主力云层与简化配色

`dominantLayer(result, sunElevationDeg)`：晴空 → `clear_twilight`；`blocked_upstream` → 同名；`overcast_local` → 同名；否则看 `litBase = rayHeightKm(sunElev, 0, alpha)`：`≤ 0` 时取第一个采样点里云量最大的层；`≥ 12 km` → `clear_twilight`；`≥ 9 km` → `high`；`≥ 4.5 km` → `mid`；`≥ 1.5 km` → `low`；否则 `low`。

`glowColorHex(layer, intensity, aod550)`：按层查基色 → 按 `haze = min(1, aod/1.5)` 向灰 `[140,140,145]` 混合 55% → 按 `k = 0.35 + 0.65·intensity` 压暗 → 转 Hex。这是**时间轴里每一帧的 `glowColor`**，是一个经验配色表，不是 `optics.js` 的辐射积分色。两者用途不同：时间轴要的是「每 3 分钟一个可比较的主色」，光学积分要的是「某一时刻到达云底的物理光色」。

#### 时间轴 `buildTimeline`

```js
buildTimeline({
  eventTime, latitude, longitude, utcOffsetHours, points,
  horizonAlphaDeg = 0, aod550 = 0.15, kind = 'sunset',
  stepMinutes = 3, solarPositionFn, observerElevationM = 0,
})
```

- 从事件时刻向前后各取 `k = −40 … +40`，步长 `stepMinutes`（默认 3 分钟）→ 覆盖 ±120 分钟，共 81 个候选时刻。
- 每个时刻必须传 `solarPositionFn(t, lat, lon)` 用真实天文算太阳高度角（不传会跳过全部帧）；只保留高度角在 `[−6°, +3°]` 的帧。
- 每帧：`raymarch(elev, points, horizonAlphaDeg, observerElevationM)` → `dominantLayer` → `raymarchScore` → `intensity = score/100` → 本地时间 `HH:MM`（按 `utcOffsetHours` 平移）→ `utcIso` → 四舍五入到 4 位小数的太阳高度、3 位的受光高度、4 位强度/透射、2 位分数。
- 帧按 `utcIso` 升序返回。

`summarizeTimeline(frames)`：

- 只在太阳高度 ≤ +0.5° 的帧里找峰值（白天阳光直射，云再厚也是白/灰云，不算霞光）；若没有这样的帧就用全部帧。
- `peak` 取 `intensity` 最大的帧；如果有多帧并列（强度平台），取太阳高度最接近 −1.0° 的那一帧——此时高云与中云同时受光，颜色最饱满。
- 最佳窗口：`intensity ≥ 0.7 × peak.intensity` 的所有帧的首尾时刻。
- `layerPeaks`：每个出现过的 `dominantLayer` 取强度最大的一帧（时刻、强度、主色）。
- 返回 `{peakTime, peakUtc, peakIntensity, peakLayer, peakColor, bestWindowStart, bestWindowEnd, layerPeaks, frameCount, twilightFrameCount}`。

`viewmodel.js` 用权重最大的可用模型（`MODELS.find(m => site.modelPoints[m])`，即 ECMWF 优先）来跑时间轴；`profilePoints` 也用同一个模型的光路点画 400 km 剖面。

<a id="algo-score"></a>

### 评分：从光路到 0–100 分

这里必须先把旧 README 的一处说法纠正过来。旧文写「评分：**加权几何平均**，不是加权算术平均」，并举了「万里无云拿 60 分」的例子。实际代码分两套：

1. **当前主评分（前端与 Python 管线都在用）**：`raymarchScore()` 对每个模型给出 0–100 分，`scoring.js::blendScore()` 按模型权重 **0.45 / 0.30 / 0.25 做加权算术平均**（缺失模型时对剩余权重归一化），然后 `buildConsensus()` 只在**全部可用模型都报晴空**时把综合分压到 15 分上限。没有几何平均。
2. **旧单点模型**（`src/afterglow/scoring/model.py::score_conditions`）：6 个因子（受光画布 30%、光路通透 22%、大气透明度 20%、降水 10%、地面湿度 8%、天气型 10%）确实用**加权几何平均** `exp(Σ w_i · ln(max(score_i, 1e-4))) × 100`；但它在当前管线里**只用来产出鲜艳度 `vividness`、霞光主色 `glow_color` 与分级 `grade`**，不再决定综合分。浏览器端则完全没有调用它——`viewmodel.js` 传给 `modelOutcome` 的字段里没有 `vividness`，所以页面上的 `vividness` 是 `null`。

所以正确的表述是：**综合分 = 各模型 `raymarchScore` 的加权算术平均（0.45/0.30/0.25，缺模型归一化）；晴空三票一致时封顶 15；加权几何平均只存在于 Python 侧旧单点模型的因子评分里，供鲜艳度与配色使用。** 为什么用算术平均而不是几何平均：每个模型的 0–100 分已经是由五个因子相乘得到的（`raymarchScore` 内部就是乘法结构），对模型分数做算术平均等价于对「同一套乘法模型」取期望，而晴空、挡光等「同时满足」关系已经在那五个因子里处理了。把 6 因子几何平均挪到模型融合层会导致「一个模型报 0 分就整体 0 分」，反而掩盖分歧。

#### 因子权重（旧单点模型，`scoring/model.py`）

| 因子 | 权重 | 方向 | 打分函数 | 出处 |
|---|---|---|---|---|
| 受光画布 | 30% | ∩ 适中最好 | `_sat(canvas, 0.55)`，超过 0.55 后 `max(0.55, 1 − (canvas−0.55)·0.9)` | 中国气象局三条件之「云作幕布」；ChromaSky Factor A |
| 光路通透 | 22% | ↑ | `horizon_clear^1.5 · (1 − 0.6·blocking)` | 中国气象局三条件之「光路无阻挡」；ChromaSky Factor B；US 10459119 Cloud Offset |
| 大气透明度 | 20% | ↑ | `0.65·aod_score + 0.35·vis_score`；AOD ≤ 0.2 满分，每多 0.1 扣 0.1/0.8；能见度 25 km 饱和；AOD < 0.05 时轻微降分（0.82 + 0.18·AOD/0.05） | Lin et al. 2026 JAMC |
| 降水 | 10% | ↓ | `max(0, 1 − 1.6·prob − 0.5·min(mm, 2))` | Lin et al. 2026；中国气象局 |
| 地面湿度 | 8% | ∩ 适中最好 | 梯形隶属度：0.15 起、0.35–0.65 满分、0.92 归零 | Pierson (Stanford) |
| 天气型 | 10% | ↑ | `0.55·ramp(气压距平, −2, 6) + 0.45·band(rh700, 0.30, 0.55, 0.90, 1.0)`；700 hPa 缺测按中性 0.5 | 北京市气象服务中心业务模型 |

`_sat` 是饱和曲线，`_ramp` 是线性斜坡，`_band` 是梯形隶属度。几何平均用 `eps = 1e-4` 防止 `log(0)`。鲜艳度是 `lit.vividness × (0.45 + 0.55·transparency.score)`，其中 `lit.vividness` 来自 `clouds/geometry.py::cloud_light_and_vividness`：

```
vividness = canvas
          × (0.35 + 0.65·horizon_clear)
          × (1 − 0.7·blocking)
          × (0.25 + 0.75·saturation)
          × (0.4 + 0.6·luminance)
          × 3.2
```

对齐 SunsetBot 的 0–2.5 分级：0.001 微微烧、0.05 小烧、0.2 小到中烧、0.4 中等烧、0.6 中到大烧、0.8 大烧（有瑕疵）、1.0 典型大烧、1.5 优质大烧、2.0 世纪大烧。

#### 综合分与诊断（`scoring.js` / `consensus.py`）

`buildConsensus(outcomes, opts)` 的完整流程：

1. `blendScore(outcomes)`：过滤 `score !== null && !error` 的模型；权重和为 0 时退化为等权；综合分 `Σ w_i·score_i / Σ w_i`。鲜艳度只对**有值**的模型按权重归一化（旧版分母用全部可用模型的权重和，只有一家有值时会被系统性低估——回归护栏 B2 覆盖了这一点：三家 1.6/缺/缺 → 1.6，旧版会得 0.96）。
2. `confidenceLevel(scores)`：少于 2 个模型 → `{level:'unknown', spread:0, std:0}`；否则算极差与总体标准差。极差 ≤ 15 → `high`，≤ 28 → `medium`，否则 `low`。
3. `skyType(outcomes)`：统计可用模型里 `isClearSky` 的数量。全部为真 → `isClear=true`、`skyType='晴空微霞 / 维纳斯带'`；部分为真 → `split=true`（晴空判定分歧）；全假 → 正常。
4. 晴空封顶：**只在全部可用模型都报晴空时** `finalScore = min(score, 15)`。实测踩坑（2026-12-13 广州日落）：ECMWF 15 / ICON 73.1 / GFS 15，旧版按多数票判晴空把综合分压成 15.0，而真实加权分是 32.4，掩盖了 ICON 报出的可用画布。
5. `verdict(score, confidence, isClear, blocked)`：

   | 条件 | 结论 |
   |---|---|
   | `score === null` | 数据不足，无法判断 |
   | `isClear` | 晴空微霞，无火烧云 |
   | `blocked && score < 30` | 别出门，红光被挡死了 |
   | `score ≥ 75`，`confidence === 'low'` | 可能大烧但模型分歧大，务必看卫星云图确认 |
   | `score ≥ 75` | 值得蹲守 |
   | `score ≥ 55`，`confidence === 'low'` | 有戏但分歧大，谨慎出门 |
   | `score ≥ 55` | 值得一看 |
   | `score ≥ 35` | 一般，可看可不看 |
   | `confidence === 'low'` | 谨防白跑 |
   | 其他 | 别抱期望 |

6. `diagnosis(outcomes, finalScore, confidence, spread, isClear, opts)`：最多 3 条，每条必须带具体数字。按优先级：
   1. **挡光**：在所有带 `blockedReason` 的模型里取透射率最低的那家的文案（最坏情况优先）。
   2. **分歧**：`low` → 「三家气象模型分歧达 X 分（ECMWF a, ICON b, GFS c），建议日落/日出前 1 小时打开实时卫星云图确认云带位置」；`medium` → 「模型存在中等分歧（极差 X 分），预报有不确定性」。
   3. **地形**：`terrainAlphaDeg ≥ 1.0°` → 「东/西侧地形遮挡约 X°（N km 处），贴地燃烧窗口被压缩，实际见日出比平地推迟约 N 分钟 / 见日落比平地提前约 N 分钟」；`> 0.05°` → 轻微遮挡文案。
   4. **雾霾**：`fogRisk && gfsVisibilityM != null` → 「GFS 能见度仅 N m，存在局地大雾或低云风险，实际看到的会偏灰」。`fogRisk` 由 `viewmodel.js` 判定：`gfsVisibilityM < 3000`。
   5. **万里无云**：「本地中高云总和不足 8%，没有可受光的画布云，今天没有火烧云但有干净的粉紫天际线」。
   6. **模型缺失**：「X 未返回可评分数据，综合分仅基于其余模型」。
   7. **兜底**：都没有时给「综合分 N，光路透射与本地画布均无明显短板，结果主要取决于云量配置」或「三套模型都没有返回可评分的数据」。
   8. **晴空分歧**（`clearSplit`）：在诊断最前面 `unshift` 一条「晴空判定有分歧：ECMWF 报无画布云，但 ICON 报 73 分（有可用画布），综合分按权重保留真实值，务必看卫星云图确认」，再截断到 3 条。

7. 返回 `{score, vividness, confidence, spreadPoints, stdPoints, models[], verdict, diagnosis, isClearSky, skyType}`。

**地形提前/推迟分钟数** `sunriseAdvanceMinutes(horizonAlphaDeg, latitudeDeg, sunAzimuthDeg)`：太阳高度变化率近似 `rate = 0.25·cos(lat)·|sin(az)|`（度/分钟），分钟数 `= alpha / rate`。太阳在正东/正西（az = 90°/270°）升落最快，斜向升落慢；纬度越高 cos(lat) 越小，同样的遮挡角对应的分钟数越大。对拍实测：alpha=3°、lat=30.5728、az=242.8 → 15.67 分钟；alpha=1°、lat=23.1065、az=245.152 → 4.79 分钟；alpha=2°、lat=60°、az=270° → 16.00 分钟。诊断文案里日出用「推迟」、日落用「提前」——东侧山体让太阳更晚翻过山脊，西侧山体让太阳更早落到山后。注意函数名与部分注释仍写「提前」（历史遗留），语义对日出日落都成立。

<a id="algo-consensus"></a>

### 三模型独立评分与共识

三套模型：`ecmwf_ifs025`（ECMWF IFS 0.25°）、`icon_seamless`（DWD ICON 全球无缝）、`gfs_seamless`（NOAA GFS 全球无缝），权重 `0.45 / 0.30 / 0.25`（`MODEL_WEIGHTS`，`weather.js` 与 `scoring.js` 各有一份相同的 `DEFAULT_WEIGHTS`）。

**为什么用 `ecmwf_ifs025` 而不是 `ecmwf_ifs`（9 km HRES）**：实测 `ecmwf_ifs` 的 `relative_humidity_700hPa` 整段为 null（0/72），而 700 hPa 湿度是旧单点模型「天气型」因子的关键判据；`ecmwf_ifs025` 的三层云量与 700 hPa 湿度全部非空。所以宁可要 0.25° 的完整字段，不要 9 km 的残缺字段。

**各自独立跑完整光路**：`viewmodel.js` 对每个模型调用 `raymarchForModel(model, site, pos.elevation, slot.kind)`，得到各自的 `raymarch` 结果，各自用 `raymarchScore(res, site.aod)` 出分，再交给 `buildConsensus`。没有「先把三家云量平均，再跑一次光路」的步骤——那样会让三家模型共享同一套误差，产生虚假的一致性。任一家 `modelPoints[model]` 为 null（该模型未返回任何光路云量）时，`modelOutcome` 带上 `error` 字段，权重不参与合成；诊断里点名「ICON 未返回可评分数据，综合分仅基于其余模型」。

**对拍里的共识用例**（10 个，全部通过）：

| 用例 | 输入 | 综合分 | 置信度 | 结论 / 诊断 |
|---|---|---|---|---|
| 高共识-三模型一致 | 78 / 72 / 70，鲜艳度 1.8/1.6/1.5 | 74.2 | high | 值得一看 |
| 中分歧 | 70 / 58 / 50 | 61.4 | medium | 值得一看；「模型存在中等分歧（极差 20 分）」 |
| 大分歧 | 78 / 44 / 30 | 55.8 | low | 有戏但分歧大，谨慎出门；「三家气象模型分歧达 48 分（ECMWF 78, ICON 44, GFS 30），建议日落前 1 小时打开实时卫星云图确认云带位置」 |
| 上游挡光 | 12 / 18 / 10，最差透射 0.12 | 13.3 | high | 别出门，红光被挡死了 |
| 本地阴天 | 8 / 10 / 6 | 8.1 | high | 别出门，红光被挡死了；诊断保留「本地阴天」而不是上游挡光 |
| 万里无云 | 62 / 58 / 55，三家 `isClearSky` | 15.0 | high | 晴空微霞，无火烧云 |
| 缺一个模型 | 70 / 超时 / 60 | 66.43 | high | 值得一看；「ICON 未返回可评分数据，综合分仅基于其余模型」 |
| 地形遮挡 3° | 66 / 64 / 65，α=3°、17 km | 65.15 | high | 值得一看；「西侧地形遮挡约 3.0°（17 km 处），贴地燃烧窗口被压缩，实际见日落比平地提前约 16 分钟」 |
| 雾霾预警 | 48 / 46 / 44，GFS 能见度 2500 m | 46.4 | high | 一般，可看可不看；「GFS 能见度仅 2500 m，存在局地大雾或低云风险，实际看到的会偏灰」 |
| 全模型缺失 | 三家超时 | null | unknown | 数据不足，无法判断；「ECMWF、ICON、GFS 未返回可评分数据，综合分仅基于其余模型」 |

（缺一个模型用例：`(70×0.45 + 60×0.25) / 0.70 = 66.43`，权重归一化正确。）

<a id="algo-data"></a>

### 数据层：一次取数、四时段共用

实现：`web/js/services/weather.js`、`slots.js`、`geocoding.js`、`satellite.js`。

#### 一次 `fetchSiteBundle` 打四个请求

2026-12-15 重构后的真实架构：每个地点只发 **4 个并发请求**，而不是旧版的「四个时段各抓一份」：

| # | 请求 | URL | 参数 |
|---|---|---|---|
| 1 | 观测点全字段 | `https://api.open-meteo.com/v1/forecast` | `latitude`, `longitude`, `timezone=auto`, `forecast_days=3`, `hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,relative_humidity_700hPa,precipitation,surface_pressure,temperature_2m,wind_speed_10m`, `models=ecmwf_ifs025,icon_seamless,gfs_seamless` |
| 2 | 光路远点云量 | 同一 forecast 端点（多坐标） | 东/西两条方位角 × 6 个距离点（35/85/150/225/310/395 km）拼成 `latitude=a,b,c...`、`longitude=...`，`timezone=GMT`, `forecast_days=3`, `hourly=cloud_cover_low,cloud_cover_mid,cloud_cover_high,precipitation`, 三个 `models` |
| 3 | 地形高程 | `https://api.open-meteo.com/v1/elevation` | 观测点 + 两条方位角 × 11 个地形距离点 = 23 个坐标 |
| 4 | 气溶胶 | `https://air-quality-api.open-meteo.com/v1/air-quality` | `latitude`, `longitude`, `timezone=GMT`, `forecast_days=3`, `hourly=aerosol_optical_depth,pm2_5,european_aqi` |

**为什么观测点用 `timezone=auto`，光路点用 `GMT`**：观测点的逐小时数组要按**当地小时**索引（`timeIndexOf` 的思路：`whenUtc + utcOffsetHours` 拼成 `YYYY-MM-DDTHH:00`，去 `site.hourly.time` 里 `indexOf`），同时顺便拿到 `utc_offset_seconds` 作为时区；光路远点和 AOD 用 GMT，保证所有点的数组下标可以直接用 UTC 小时字符串 `whenUtc.toISOString().slice(0,13) + ':00'` 对齐，不会因为每个点经度不同、当地时区不同而错位。这是跨时区多坐标请求最容易踩的坑之一。

`fetchJson` 带 10 秒超时（`TIMEOUT_MS = 10000`）、支持外部 `AbortSignal`；遇到 HTTP 429 退避 1.5 秒重试一次，其余错误把 `status` 挂在错误对象上；AOD 请求单独给 5 秒上限（`AOD_MAX_WAIT_MS = 5000`）。

#### AOD 首屏不阻塞：`aodReady`

```js
const [site, ray, terrain, aq] = await Promise.all([
  siteP, rayP, terrainP,
  Promise.race([aodP, new Promise((r) => setTimeout(() => r(null), AOD_FIRST_PAINT_MS))]),
]);
```

- `AOD_FIRST_PAINT_MS = 1200`：首屏最多等 CAMS 1.2 秒。等不到时 `aq = null`，`bundle.aodPending = true`，`deriveSite` 用缺省 `AOD_FALLBACK = 0.15` 并标 `aodSource: 'fallback'`，页面先出结果。
- `bundle.aodReady` 是一个 Promise：若 AOD 已经拿到则立即 resolve；否则在后台 `aodP.then(v => { bundle.aq = v; bundle.aodPending = false; 写回内存与 localStorage 缓存; return !!v; })`。
- `main.js` 在 `bundle.aodPending` 为真时挂 `bundle.aodReady.then(...)`：AOD 到位后调用 `deriveAllSlots(bundle, lat, lon, now)` 重新派生四个时段并重建 ViewModel、重绘、刷新天色；用 `myToken !== token` 防止用户已切换地点后旧响应回写。
- 缓存策略配套：带 `aodPending: true` 的 bundle **不写入 localStorage**；读取时如果命中 `aodPending` 的缓存，删掉该缓存重新请求，避免「AOD 缺省值被锁死 20 分钟」（审计 #20 的修复）。

#### `deriveSite(bundle, {azimuthDeg, whenUtc, nowUtc})`

把一个数据包派生为某个时段、某个方位角的站点数据：

1. **时间索引**：观测点用当地小时字符串 `localStamp`（`whenUtc + utcOffsetHours` → `YYYY-MM-DDTHH:00`）在 `site.hourly.time` 里找 `timeIndex`；AOD 用 GMT 小时字符串 `gmtStamp` 找 `aqIndex`。若 `timeIndex` 为 −1，后续 `valueAt` 全部返回 null，模型会被判缺数据——所以时区对齐错一位，整页都会变成「数据不足」。
2. **光路点**：`azIndex = azimuths.indexOf(azimuthDeg)`；`rays` 数组长度必须等于 `azimuths.length × 6`，按 `azIndex × 6 + i` 取 6 个远点样本；用 `haversineKm(siteLat, siteLon, s.latitude, s.longitude)` 重算真实距离（Open-Meteo 会把坐标吸附到模型网格，实测广州塔偏移 14.1 km；太阳位置与地形用用户原始坐标，光路距离用接口返回坐标），按距离排序后与观测点（0 km）拼成 7 个点。
3. **地形**：`nTerrain = TERRAIN_DISTANCES_KM.length`（11，旧版误写成 +1 导致第二个方位角整体错位一格、末位越界，审计 #5 已修）。`elev[0]` 是观测点海拔；`horizonDeg` 初值取 `dipAngleDeg(originElevationM)`（高处俯瞰的负俯角）；对 11 个距离点 `d`：`drop = (d·1000)² / (2·R_eff)`，`R_eff = 6371×1000×1.17`，`alpha = atan2(e − origin − drop, d·1000)·180/π`；若 `alpha > horizonDeg` 则更新 `horizonDeg` 并记录 `blockingDistanceKm = d`。
4. **气溶胶**：`aod = aq.hourly.aerosol_optical_depth[aqIndex]`（数字且 `aqIndex ≥ 0`），否则 0.15；`aodSource = 'cams' | 'fallback'`。
5. **当前微气候**：用「当前小时」`nowIndex`（按地点时区，找不到退回 `timeIndex`）取 ECMWF 的 `relative_humidity_2m`、GFS 的 `visibility`；AQI/PM2.5 用 **GMT 当前小时** `gmtNowKey` 索引（旧版用事件时刻的 `aqIndex`，明早/明晚事件落在窗口边缘时 AQI 恒为 null）。`climate = {temperatureC, weatherText, humidity, windSpeedMs, visibilityKm, gfsVisibilityM, aqi, pm25}`：
   - `windSpeedMs`：Open-Meteo 的 `wind_speed_10m` 单位是 km/h，除以 3.6 转 m/s。
   - `visibilityKm = visibilityFromAod(aod, humidity/100)`：`rh` 夹到 [0,1]，气溶胶层标高 `H = 1 + 1.8·max(0, rh − 0.4)` km，`β_a = AOD/H`，`β_R = 0.0116 km⁻¹`，`V = 3.912/(β_a + β_R)`，夹在 0.2–80 km。这是前端自己的简化公式；Python 侧 `data/visibility.py` 是更完整的三项消光（分子 + 气溶胶 + 湿度吸湿增长 + 降水），两者口径不同但都基于 Koschmieder 关系。
   - `weatherText` 由三模型总云量均值与降水均值判定：降水 ≥ 0.5 mm → 雨，> 0.05 → 零星小雨，云量 > 80% 阴、> 50% 多云、> 20% 少云、否则晴。
6. **三模型光路点**：对每个模型，把 7 个点在该时刻的 `cloud_cover_low/mid/high` 除以 100 并夹到 [0,1]，降水夹到 ≥0；任一云量字段非空则 `anyCloud = true`；整模型都没有任何云量 → `modelPoints[model] = null` 并 push 一条 warning。
7. 返回 `{latitude, longitude, utcOffsetHours, timeIndex, elevationM, originElevationM, horizonDeg, dipDeg, blockingDistanceKm, aod, aodSource, aodPending, pressureHpa, climate, modelPoints, warnings, fromCache}`。

#### 缓存

- key：`${lat.toFixed(3)},${lon.toFixed(3)}|${floor(now/1h)}`，即同一地点同一小时共用一份。
- 内存 `Map` + `localStorage`（key `afterglow.site-cache.v2`，最多 5 条，按写入时间淘汰最旧）。
- TTL 20 分钟（`CACHE_TTL_MS = 20 * 60 * 1000`）。命中时返回 `{...bundle, fromCache: true}`；从 localStorage 命中时 `aodReady` 直接 resolve。
- 注意：实际缓存 TTL 常量是 **20 分钟**（`CACHE_TTL_MS = 20 * 60 * 1000`）。项目里另有一个 15 分钟，是卫星图层「同图层挂载超过 15 分钟强制重解析时间戳」的阈值（`mountedAt > 15 min`），不是数据缓存；两者不要混。

#### 四个时段 `slots.js`

```js
export const SLOTS = [
  { key: 'todaySunrise',    kind: 'sunrise', dayOffset: 0, label: '今早朝霞' },
  { key: 'todaySunset',     kind: 'sunset',  dayOffset: 0, label: '今晚晚霞' },
  { key: 'tomorrowSunrise', kind: 'sunrise', dayOffset: 1, label: '明早朝霞' },
  { key: 'tomorrowSunset',  kind: 'sunset',  dayOffset: 1, label: '明晚晚霞' },
];
```

- `computeSlotTimes(lat, lon, tz, now)`：把 `now` 平移到当地时区得到「当地今天」，按 `dayOffset` 取当地日期，调用 `solarEvents(localDate, lat, lon, tz)`；极昼/极夜或当日无日出日落 → `{empty: true, reason}`；否则给出 `when`（UTC）、`isPast`（是否已过）与整套 `solar` 事件。
- `fetchAllSlots`：先用 `roughTz = round(lon/15)` 粗估时区算四个时段的太阳位置，取朝霞与晚霞两个方位角（若都没有就退回 `[115, 245]`）作为 `azimuths`，调用一次 `fetchSiteBundle`；拿到真实 `utcOffsetHours` 后用 `deriveAllSlots` 按真实时区重算四个时段，并在 `bundle.azimuths` 里选与各时段太阳方位角**圆周差最小**的采样方位角（`angDiff = |((a−b+540)%360)−180|`，修复了极区 359°/1° 环绕问题），再 `deriveSite(bundle, {azimuthDeg: sampled, whenUtc: s.when, nowUtc: now})`。
- 也就是说，四个时段的云量取的是**各自事件时刻**的小时值，光路方向取的是**各自太阳方位角**最近的采样方位角；数据请求只有一次。`entry_alignment.mjs` 的 28 项断言里专门检查了「四时段共用一份数据包」与「每个时段用它自己的时刻算太阳方位角」。

#### 地名搜索 `geocoding.js`

- **Nominatim 主路**：`https://nominatim.openstreetmap.org/search?format=json&limit=6&accept-language=zh-CN&q=...`，超时 3.5 秒。实测（2026-12-13，18 次请求）中位 0.55–1.90 秒、全部 HTTP 200；早先因为一次浏览器 UA 收到 629 就把 Nominatim 降级为备选，是误判。
- **Photon 备选**：`https://photon.komoot.io/api/?q=...&limit=6`，超时 5 秒，稳定但慢一倍。`geocode()` 先试 Nominatim，抛错或空结果再试 Photon。
- **防抖 250 ms**（`DEBOUNCE_MS`），输入少于 2 个字符关闭下拉；每次新输入用 `AbortController` + 递增序号取消旧请求（竞态修复）。
- **键盘与无障碍**：下拉 `<li role="option">`，支持 `ArrowUp`/`ArrowDown` 高亮、`Enter` 选中、`Escape` 关闭（审计 #14 修复）。
- **预取缓存**：`prefetchSite(lat, lon, loader)` 以坐标 4 位小数做 key，存 Promise，30 秒自动过期、最多 32 条；`takePrefetch` 消费。不过 `main.js` 当前传的 loader 是 `async () => null`，所以预取实际上没有发起任何请求——这是审计 #14 里尚未接上的部分（见「已知局限」）。

#### 卫星云图 `satellite.js`

- **数据源**：NASA GIBS WMTS `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/{layer}/default/{ISO时间}/{TileMatrixSet}/{z}/{y}/{x}.png`，瓦片矩阵 `GoogleMapsCompatible_Level6`。
- **三个静止卫星红外层**（Band 13 Clean Infrared）：`Himawari_AHI_Band13_Clean_Infrared`（Himawari-9，经度 60°E–180°E 与 180°W–160°W 一段，覆盖东亚、东南亚、澳洲、西太平洋）、`GOES-East_ABI_Band13_Clean_Infrared`（−100° 到 −55°）、`GOES-West_ABI_Band13_Clean_Infrared`（−180° 到 −100° 与 ≥160°E）。经度先归一化到 `[−180, 180]` 再选层。
- **欧洲与非洲没有实时静止卫星层**：GIBS 的 3977 个图层里没有 Meteosat/MSG/SEVIRI，`pickLayer` 返回 `null`，状态条明确显示「欧洲与非洲暂无实时静止卫星红外云图」，不硬拉空瓦片。
- **最大缩放 z ≤ 6**：前端 raster source 设 `maxzoom: 6`。2026-12-14 复测 z6 五张抽查全部 HTTP 200（35–117 KB），z7 返回 400；MapLibre 在 z>6 时拿 z6 瓦片拉伸，不会越界请求 z7。旧版 README 写「z ≤ 5」是过时的（Python 侧 `src/afterglow/data/satellite.py` 的 `MAX_NATIVE_ZOOM` 仍写着 5，注释还停在旧结论，需要同步——见「已知局限」）。
- **时间戳解析** `resolveTimestamp(layerId)`：先读 Capabilities 的 `<Layer>` 段里 `layer-time-actual`（拿不到退 `layer-time-nominal`）；Capabilities 大文件实测 9.68 秒，单独给 25 秒超时（`CAPS_TIMEOUT_MS = 25000`），缓存常量 `CAPS_TTL_MS = 30 分钟`（注释写 6 小时，代码是 30 分钟）。拿不到时间戳就按「今天 → 昨天 → 两天前」各 HEAD 一次 `0/0/0.png` 探测，最多 3 次，全失败返回 `null` 并显示「云图暂不可用」。
- **纬度盲区**：静止卫星在赤道上空，看不到两极；`latLimit = 76`，`|lat| > 76` 时提前返回并显示「该区域超出 Himawari-9 覆盖范围（纬度过 76° 无数据）」，不重新挂图层，状态提示不会被后续加载文案覆盖。
- **渲染**：`raster-opacity: 0.62`、`raster-fade-duration: 300`，插在 `sun-ray` 图层之前（云图压在射线与标点下面）；`requestSeq` 递增，`await` 返回后若 `enabled` 为假或序号变了就丢弃结果（防开关竞态）；`enable()` 返回 `{ok, reason}`，`main.js` 按结果再翻按钮状态与 `aria-pressed`；`moveend` 时按当前视野中心经度切层；同一图层挂载超过 15 分钟强制重解析时间戳。

<a id="algo-terrain"></a>

### 地形遮挡与地平线俯角

地形是「光路无阻挡」三条件里最容易被忽略的一条：太阳落到地平线下以后，贴地红光要从西边（日落）或东边（日出）几百公里外擦过来，中途任何一座山把地平线抬高 1°，都等效于太阳高度角减少 1°，受光窗口被压缩。

#### 采样与遮挡角

- 数据：Copernicus 90 m DEM，经 Open-Meteo Elevation API 批量取。每个方位角 11 个距离点 `[0.5, 1.5, 3, 5, 8, 12, 17, 23, 30, 40, 50]` km，加观测点本身；两个方位角 + 观测点 = 23 个坐标。
- 观测点海拔 `originElevationM = elev[0]`，`horizonDeg` 初值 `dipAngleDeg(originElevationM)`：`−acos(R_eff/(R_eff + E0))`，`R_eff = 1.17 × R`（计入标准大气折射的等效地球半径）。实测：0 m → 0°、100 m → −0.297°、1000 m → −0.938°、2000 m → −1.327°、3650 m（拉萨）→ −1.793°。
- 对每个距离点 `d`：地球曲率下沉 `drop = d² / (2·R_eff)`，`alpha = atan2(e − E0 − drop, d)`（度）。取所有点与俯角初值的最大值作为 `horizonDeg`，并记录对应的 `blockingDistanceKm`。若整条剖面都在地平线以下，`horizonDeg` 保持负的俯角——**允许负值**，旧版 `max(0, ...)` 会切掉高海拔机位的俯角、让日落被系统性提前。
- 地形角进 `raymarch` 后夹到 ±3°（`HORIZON_ALPHA_MAX_DEG`），通过 `rayHeightKm` 的 `sunElev − alpha` 进入受光高度；负 alpha（俯瞰）等效太阳高度更高，光线更晚离开低空，日落延后。
- 地形窗口分：`max(0.45, 1 − 0.10·alpha)`，只对正 alpha 生效（`alpha = max(0, horizonAlphaDeg)`）。
- 诊断：`alpha ≥ 1.0°` 必须输出东/西侧与提前/推迟文案，并给出遮挡距离与提前/推迟分钟数；`0.05° < alpha < 1.0°` 输出轻微遮挡文案；`≤ 0.05°` 不输出。

**剖面图**：`web/js/ui/profile-canvas.js` 画 400 km 横轴（0–400 km）、14 km 纵轴（`MAX_HEIGHT_KM = 14`），地球弧面用 `R_eff = 6371×1.17` 算下垂量，观测点海拔来自 `vm.elevationM`（旧版把俯角 `dipDeg` 当成纬度弧长乘 111000 算海拔，结果 100 m 算出 32.9 km，审计 #4 已修）。光束高度现在复用 `rayHeightKm(effElev, d, 0)`（旧版用平面近似 `max(0, d·sin(elev))`，日落时太阳高度 ≤ 0 导致光束贴死 0 km、悬停透射率恒报 100%，审计 #3 已修）。悬停读数调用 `segmentTransmittance`。

<a id="algo-map"></a>

### 地图、昼夜明暗与卫星云图

实现：`web/js/map/controller.js`（542 行）。

- **引擎**：MapLibre GL JS 6.22.0（`https://cdn.jsdelivr.net/npm/maplibre-gl@6.22.0/dist/maplibre-gl.mjs`），`map.setProjection({type:'globe'})` 球面投影；`setSky` 设大气光晕（sky-color `#040914`、horizon/fog `#6FA6E8`，`atmosphere-blend` 随 zoom 从 1 到 0）。初始中心 `[105, 20]`、zoom 1.6、minZoom 0.5、maxZoom 18。
- **底图**：Esri World Imagery 卫星影像（`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}`，maxzoom 18）；地名、国界、省界来自 OpenFreeMap 矢量瓦片（`https://tiles.openfreemap.org/planet`，glyphs `https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf`）。中文名优先：`coalesce(name:zh, name)`，并把 `name:zh` 里「简体 / 繁体」用斜杠分隔的重复名拆开取第一个。城市标注按 `rank` 分级，minzoom 1.6 / 3.6 / 6.5；国界 `admin_level=2` minzoom 1、省界 `admin_level ≥ 4` minzoom 4，都过滤掉 `maritime=1` 的海上边界。
- **昼夜明暗层**：自定义协议 `afterglow-night://v<token>/{z}/{x}/{y}`（`maplibregl.addProtocol`）。`renderNightTile(z, x, y, subsolar, size=256)` 逐像素算太阳高度角：由 Web Mercator 像素坐标反算经纬度，`sin h = sin φ·sin δ + cos φ·cos δ·cos(λ − λ_s)`，`k = clamp((3 − h)/9, 0, 1)`（太阳高于 +3° 全透明，低于 −6° 最深），颜色 `rgb(2, 6, 18)`，alpha `k × 150`。过渡带连续，不画多边形、没有跨日界线折线。栅格 `maxzoom: 5`，更近的缩放由 MapLibre 拉伸 z5 瓦片；`NIGHT_REFRESH_MS = 15 分钟` 用新 token 重设 tiles 刷新。`subsolarPoint(date)` 用简化太阳公式（平黄经 + 中心差 + 黄赤交角，精度对晨昏线足够，误差 < 0.02°）算直射点纬度（= 赤纬）与经度；经度公式为 `rightAscension − gmst`（旧版写成 `gmst − rightAscension`，东西半球镜像倒转，审计 #2 已修）。协议处理器拆 URL 时跳过 `v<token>` 段（旧版少跳一段把 token 当 z，`Number` 得 NaN，整层透明，审计 #1 已修）。晨昏线装饰层按真机反馈移除：`web/js/map/terminator.js` 已删除，页面只保留底图 + 大气光晕 + 机位标点 + 太阳方位射线 + 卫星云图；
- **射线与标点**：`setRay(lat, lon, azimuthDeg, lengthKm=400)` 用 `greatCirclePoints` 沿方位角每 1/64 段生成大圆折线（`[lon, lat]`），GeoJSON line 图层 `#FF8A3D` 虚线 `line-dasharray [2,2]`、线宽随 zoom 1.5→3.5；端点 symbol 显示 `方位角° 中文方位`（如 `244.97° 西偏南`）。射线只在 `zoom ≥ 9`（`RAY_MIN_ZOOM = 9`）显示。机位标点是 GeoJSON circle 图层（半径 7、橙色填充、白色描边 2.5）。
- **点击**：`map.on('click')` 取 `e.lngLat`，经度归一化到 `[−180, 180]` 后回调 `onPick(lat, lon)`；地图上的点击、搜索选中、定位三条入口都汇到 `main.js` 的 `loadSite()`。
- **面板让位**：`panelInset()` 返回右侧面板占用的像素宽度，`flyTo(lat, lon, zoom, rightInset)` 把它写进 MapLibre padding，桌面端机位落在剩余区域中心；`zoomOutThenIn` 的 1.1 秒第二段定时器可被用户拖动/新飞行取消（审计 #17 修复）。
- **卫星云图**：见上一节；`createSatelliteLayer` 的 `beforeId: 'sun-ray'` 保证云图在射线与标点下面。

<a id="algo-starfield"></a>

### 星空与月球

实现：`web/js/map/starfield.js`（约 1180 行，2026-12-16 重做版）。MapLibre 的 sky 规范没有 `space-color` 也没有星场，globe 外围是页面背景而不是引擎画的，所以星空是地图容器底层的一张 `<canvas>`（`#starfield`，z-index 0，`#map` 背景已改为透明）。3D 态（zoom < 10）由 `main.js` 的 `syncStarfield()` 显示，2D 平面隐藏。

#### 星表：确定性程序化生成

`buildStarCatalog(count = 2600)`（实例里实际生成 **5200** 颗：`buildStarCatalog(5200)`）：

- **随机源**：mulberry32，固定种子 `0x9E3779B9`，每次刷新画面完全一致，不闪。
- **位置**：均匀球面采样（`u = rnd()·2−1`，`dec = asin(u)`，`ra = rnd()·360`），再按真实银道面加权——`equatorialToGalactic(ra, dec)` 用 IAU J2000 标准旋转矩阵求银经 `l`、银纬 `b`；`band = exp(−b²/(2·9²))`（银纬 ±9° 高斯带），`core = exp(−Δl²/(2·40²))`（银心方向加密），接受概率 `0.22 + 0.78·band·(0.55 + 0.45·core)`，拒绝采样直到凑够数量（guard 上限 `count×80`）。
- **星等**：按 `N(<m) ∝ 10^(0.5m)` 累积分布采样，范围 0.6–6.6 等（亮星少、暗星多）：`mag = 2·log10(base + rnd()·span)`。
- **颜色**：按色温分四档（蓝白 `[172,196,255]`、白 `[248,246,240]`、黄 `[255,230,190]`、橙红 `[255,192,150]`），由随机 `tint` 落在 0.16 / 0.55 / 0.84 分界上。
- **渲染**：亮星（`b ≥ 0.4`，约 1/3）先以 `lighter` 混合画径向光晕 sprite，再画星核圆点；暗星按亮度分 5 档 alpha 合批成 Path2D 一次填充，避免上千次 `beginPath`。天球按**观测点地平坐标方位等距投影**：屏幕中心是天顶，半径 `R = 0.52·max(w,h)`，`r = (90 − 高度角)/90 · R`，`x = cx − r·sin(az)`、`y = cy − r·cos(az)`（北在上、东在左——抬头看天的星图方向）；地平线以下（`sinAlt ≤ 0.0008`）不画，靠近地平线 4° 内渐隐。

#### 银河：银道坐标系里的云团与尘埃带

不是整张贴图，也不是随手一条斜带，而是用真实银道面参数（J2000：倾角 62.87°、升交点赤经 282.86°、银心 α = 266.405°、δ = −28.936°，与 IAU 标准旋转矩阵一致）在银道坐标里生成、每帧再经赤道→地平投影到屏幕：

- **主带**：130 个弥散云团，沿银经 `l` 均匀撒，`b` 按高斯分布（σ = 4.5–15.5°，银心方向更宽更亮），半径 6–18°，颜色从冷蓝 `[116,152,255]`、蓝白 `[186,204,255]`、暖白金 `[255,228,190]`、蓝紫 `[176,138,224]` 四色里挑（银心附近偏暖），alpha 0.11–0.28。
- **银核隆起**：14 个额外暖色云团集中在 `l ≈ 0 ± 12°`、`b ≈ 0 ± 5°`。主带 130 + 银核 14 = 144 个加色云团，再加 46 个压暗尘埃 sprite。
- **暗尘埃带**：46 个压暗 sprite 贴着银道面（`b` 集中在 ±1.2–3.4°），银心方向更浓，抽象表现 Great Rift。
- **颜色**：冷蓝/蓝白/暖白金/蓝紫四组预渲染 128×128 径向渐变 sprite，加色叠加；固定种子 `0x51A7F13D`，云团位置每次一致。

#### 月球：Meeus 第 47 章截断级数 + 连续月相

- **地心位置** `moonGeocentric(date)`：Meeus《Astronomical Algorithms》第 47 章（ELP-2000/82 截断级数）。基本角 `L′`（月亮平黄经）、`D`（日月平距角）、`M`（太阳平近点角）、`M′`（月亮平近点角）、`F`（月亮平纬度幅角）各展开到 T⁴；表 47.A 取前 60 项求和得黄经与地月距，表 47.B 取前 60 项求和得黄纬（两张表各 60 项，合计 120 项），再按 Meeus 式 47.5/47.6 加 A1/A2/A3 附加项（`3958 sin A1 + 1962 sin(L′−F) + 318 sin A2` 等）；黄经加黄经章动 `Δψ` 得视黄经，黄赤交角用 `meanObliquity(T) + Δε`，转赤经赤纬。地月距 `385000.56 + Σr/1000` km。精度约 0.01° / 几十公里，对屏幕上的月亮位置绰绰有余。
- **月相**：由太阳视黄经（复用 `core/astro.js` 的 `sunApparent(T)`）与月球视黄经的夹角连续计算，不是查表：`elongation = acos(cos β · cos Δλ)`（Δλ 取有符号差归到 ±180°），`illumination = (1 − cos elongation)/2`，`phase = elongation/360`，`waxing = 0 ≤ Δλ < 180°`。`phaseLabel` 按距角给中文名：< 7.5° 新月、> 172.5° 满月、距 90° ± 7.5° 上弦/下弦、其余按盈亏分蛾眉月/残月/盈凸月/亏凸月。代码注释里给了自检基准（北京时间，上海天文馆 2026 日历）：2026-12-09 08:51 新月、2026-12-17 13:42 上弦、2026-12-24 09:28 满月。
- **观测点位置** `moonPosition(date, lat, lon)`：用 GMST + 章动得 GAST，地方时角 `H = GAST + λ − α`，按纬度转地平高度与方位角；**视差** `parallax = asin(R_earth / distanceKm)`（约 0.95°），地形高度角 `altTopo = altGeo − parallax·cos altGeo`；再加 Sæmundsson 折射得视高度角。返回 `{ra, dec, lambda, beta, distanceKm, elongation, illumination, phase, waxing, phaseName, elevation, elevationTrue, elevationGeo, azimuth, parallaxDeg, hourAngle}`。
- **绘制** `drawMoon`：`elevation ≤ −1°` 不画；光晕是 `lighter` 径向渐变（alpha 随照度 0.14–0.38）；月面是 256×256 程序化 sprite（月海 8 块、环形山 90 个、第谷/哥白尼等亮射线坑 3 处、临边昏暗），亮面朝向用太阳在屏幕上的方向确定：以月心为原点、朝太阳方向为 +x 轴，画一个半轴 `a = R·|cos elongation|` 的椭圆终结线裁剪出亮区（`elongation < 90°` 是蛾眉右弧，`> 90°` 是凸月左弧），暗面以 0.14 alpha 画整盘「地照」。月亮半径随 zoom 缩放 `rPx = clamp(26·(1.6/max(zoom,0.5))^0.45 · sizeK, 10, 40)`。
- **重绘节奏**：`requestAnimationFrame` 合帧；相机/时间签名（经纬度 3 位、zoom 2 位、时间 8 秒粒度）没变就跳过整帧；`setInterval` 每分钟补一帧让星与月缓慢移动；`resize` 监听只注册一次，`destroy` 时移除并清定时器；DPR 上限 2。
- **调试钩子**：`setTime(date)` 覆盖当前时间（便于测试月相）、`getMoon()` 返回当前相机中心处的月球状态。

<a id="algo-frontend"></a>

### 前端架构与主题系统

- **零构建 ES Modules**：`web/index.html` 只有一个 `<script type="module" src="js/main.js?v=...">` 入口；所有本地 JS/CSS 引用带统一版本戳 `?v=202612152330`（由 `scripts/stamp_assets.mjs` 写入，CI 用 `--check` 校验一致、无遗漏），解决手机 Safari 入口刷新、子模块吃旧缓存的新旧混跑问题。CDN 地址（MapLibre）不动。
- **分层**：`main.js` 只做编排（地图、主题、搜索、卫星、定位、`loadSite`）；`services/` 取数与派生；`core/` 纯物理；`ui/viewmodel.js` 把引擎输出整理成界面只消费的 ViewModel；`ui/renderer.js` 只消费 ViewModel；`ui/profile-canvas.js`、`ui/poster-export.js` 是独立的 Canvas 绘制模块；`map/` 管地图与星空；`state/theme.js` 管主题状态机。换视觉只改 `renderer.js` 与 CSS，不动引擎与数据。
- **ViewModel 字段**：`buildViewModel` 输出 `{name, latitude, longitude, coordsLabel, utcOffsetHours, tzLabel, elevationM, climate, slots[], warnings[], generatedAt}`；每个 slot 含 `key, kind, label, empty, when, whenLocal, dateLabel, isPast, azimuthDeg, azimuthCompass, azimuthZh, elevationDeg, score, vividness, confidence, spreadPoints, verdict, diagnosis, skyType, isClearSky, models[], terrain{horizonDeg, blockingDistanceKm, advanceMin, dipDeg}, timeline[], summary, marks[], profilePoints[], peakColor, aodSource, climate`。`pickDefaultSlot` 默认选第一个未发生且非空的时段。
- **主题系统（双层解耦）**：
  - `data-surface="light" | "dark"`：表面可读层，决定玻璃基底与文字对比度；默认锁定 `light`，不再随时间自动切深色（旧版 17:41 打开看到深色，被当成浅色模式崩坏）。切换器只有「浅色 / 深色」两档，手动值存 `localStorage['afterglow.theme-mode']`。
  - `data-sky`：天色氛围层，只改 `--accent` 与 `--glow`，绝不动 `--text / --surface`。值由太阳高度角所在档位决定：`night`（−90~−18）、`astro`（−18~−12）、`nautical`（−12~−6）、`blue`（−6~−3）、`civil`（−3~0）、`golden`（0~6）、`day`（6~30）、`noon`（30~90）；方位角 ≤ 180° 用 `-dawn` 后缀，否则 `-dusk`（`night` / `day` / `noon` 不加）。
  - **连续插值**：`theme.js` 用太阳高度角在色锚点之间做 RGB 线性插值，直接写内联 `--accent`：−18° `#8E7AA8`（深夜紫）→ −6° `#B96A8C`（暮光）→ −2° `#E08A3C`（落日金）→ 3° `#E08663`（日出橘）→ 10° `#D97757`（基准陶土）→ 30° `#D97757`（白昼）。`tokens.css` 用 `@property --accent / --accent-soft / --glow` 注册 `<color>` 类型变量并加 transition，由浏览器补间，不再硬跳档。
  - **切换**：`switchWithTransition` 不用 `document.startViewTransition`（实测整页截屏会把 WebGL 地球冻成静态图、截屏触发 GPU ReadPixels 卡顿），改为同一帧加 `theme-switching` 类并落地状态（地图底图、天空、容器底色立即切），玻璃层靠 CSS `::before` 盖住旧底色再淡出，两帧后移除类名开始 0.36 秒淡出；`prefers-reduced-motion` 时直接切。切换后同步地图底图、星空重绘、剖面图重绘。
  - **状态栏颜色**：同步所有 `meta[name="theme-color"]` 并去掉 `media` 属性（旧版只改第一条，系统深色下切浅色时被第二条 `prefers-color-scheme: dark` 覆盖，审计 #13 修复）。
  - **轮询**：`startPolling` 每 60 秒取一次所选时段/地点的太阳高度角，跨档才更新；选中时段后色调跟该事件时刻走，不用「此刻」打回白天色调。重复初始化先 `clearInterval`。
- **移动端抽屉**：三档 `SNAP = {low: 0.72, mid: 0.46, high: 0.06}`（translateY 占屏比；mid 露出 54%，地图 + 角标 + 判决卡 + 时段卡都可见）；`--drawer-h` 写入根元素供右下角地图控件让位；`snapOffset` 统一 applySnap 与拖拽起始基准（旧版差约 100 px，手指一碰就跳，审计 #11 修复）；`touchmove` 用 `{passive: false}` 并 `preventDefault` 阻止 iOS 下拉刷新；`resize` 监听只注册一次。桌面端面板可折叠，状态存 `localStorage['afterglow.panel-collapsed']`。
- **并发与状态**：`loadSite` 用递增 `token` + `AbortController` 保证最后一次点选生效；旧请求 abort、旧响应即使晚到也因 token 不匹配被丢弃。定位有 3 秒硬超时（`LOCATE_TIMEOUT_MS = 3000`，iOS Safari 的 geolocation timeout 不可靠），超时或被拒都落到同一句「点击地球任意位置，或在上方搜索地点查看朝晚霞」，不设预设城市。
- **测试钩子**：`window.__afterglow = {renderSeq, getVm, getSlotKey, loadSite, selectSlot, theme, mapCtrl, models}`，e2e 脚本靠它读状态。
- **海报**：`poster-export.js` 纯本地 Canvas 画 1080×1920 竖版 PNG：品牌行、地点（最多 2 行）、时段与日期、一句话结论（最多 3 行）、综合分、最佳出片时间窗、预测霞光色卡（按 WCAG 相对亮度决定文字颜色）、最艳时刻、400 km 剖面缩略图、底部网址 `sysyqy.github.io/afterglow`。空时段隐藏导出按钮；`wrapText` 只在确实还有剩余字符放不下时才加省略号；剖面图高度受 `H − 150 − prY` 垂直预算约束，不压到底部水印。
- **字体与令牌**：系统字体栈（`-apple-system, SF Pro Display, SF Pro Text, PingFang SC, Hiragino Sans GB, Microsoft YaHei`），等宽 `ui-monospace, SF Mono, Cascadia Mono, Consolas`；间距 4–32 px；圆角、阴影、动效曲线集中在 `tokens.css`；`tint.css` 是 `data-sky` 各档的天色染色；`layout.css`、`components.css`、`motion.css` 分工布局、组件、动效。`index.html` 的 viewport 已改为 `maximum-scale=5`（旧版 `user-scalable=no` 违反 WCAG 1.4.4）。

<a id="algo-privacy"></a>

### 隐私与仓库卫生

- 公开仓库不含本地路径、用户名、密钥或任何个人数据：`.gitignore` 排除 `.env`、`*key*.json`、`*secret*`、`cdsapirc`、`_probe/`、`node_modules/`、`tests/e2e/verify/`、`tests/e2e/baseline/`、`tests/e2e/smoke/`、`plans/`、`reports/`、`PROGRESS.md`、`ISSUES.md`、`HANDOFF*.md`。
- `reports/` 与 `plans/` 不入库；过程文档（`PROGRESS.md`、`ISSUES.md`）已删除。
- 早期提交 `3e5b292` 曾加入 `.github/workflows/privacy-scan.yml`（push/PR 扫绝对路径、用户名、手机号、邮箱）；当前 main 分支的 `473df50`（feat: initial release，历史重写后的首个提交）只包含 `.github/workflows/ci.yml` 一个工作流，隐私扫描工作流已不在仓库内。隐私检查改为提交前手动执行（例如 `git ls-files | xargs grep -InE "[A-Za-z]:\\|/home/"`）。
- 审计报告（`afterglow_bug_audit.md`）只作为本地参考，不在仓库内。

---


<a id="worked-example"></a>

### 一个完整的算例

把上面的模块串起来跑一遍。地点广州（23.1065°N, 113.3245°E），2026-12-13 日落时刻 09:43:33 UTC（当地 17:43:33），太阳高度角取 −2°，地形遮挡 α = 0°，AOD = 0.15。构造一条 7 点合成云量剖面（`cloudLow / cloudMid / cloudHigh / precip`）：

| 距离 km | 低云 | 中云 | 高云 | 降水 mm/h |
|---|---|---|---|---|
| 0 | 0.10 | 0.30 | 0.55 | 0 |
| 35 | 0.12 | 0.32 | 0.60 | 0 |
| 85 | 0.10 | 0.28 | 0.50 | 0 |
| 150 | 0.20 | 0.35 | 0.55 | 0 |
| 225 | 0.30 | 0.40 | 0.60 | 0 |
| 310 | 0.35 | 0.45 | 0.60 | 0 |
| 395 | 0.40 | 0.50 | 0.65 | 0 |

用 `web/js/core/raymarch.js` 实算（2026-12-16 运行）：

1. **受光高度**：7 个点的 `rayHeightKm` 依次是 3.88、2.76、1.48、0.41、0.00、0.00、0.00 km。35 km 处的 2.76 km 落在低云层（1.5–3.0 km）内，低云开始挡光；更远的采样点光束已贴地，一路穿过低云层，累计透射率 `T = 0.6492`。
2. **本地画布**：0–85 km 三个点的中云均值 0.30、高云均值 0.55，`raw = 0.55×1.0 + 0.30×0.85 = 0.805`；超过 0.60 的部分 `0.205×1.25 = 0.256`，`canvas = 0.744`。
3. **本地遮挡**：低云均值 0.1067，`occlusion = 1 − 0.6×0.1067 = 0.936`。
4. **评分**：`transTerm = 0.6492`、`transparency = 1/(1+1.4×max(0, 0.15−0.15)) = 1.0`、`terrainWindow = 1.0`，`score = 100 × 0.744 × 0.6492 × 0.936 × 1.0 × 1.0 = 45.2`。
5. **三模型共识**（假设三家独立跑出 82.1 / 76.4 / 61.2）：加权 `0.45×82.1 + 0.30×76.4 + 0.25×61.2 = 75.17`；极差 20.9 分落在 15–28 区间 → `medium`；分数 ≥ 75 且置信度不是 `low` → 结论「值得蹲守」；诊断「模型存在中等分歧（极差 21 分），预报有不确定性」。
6. **时间轴**：用 `buildTimeline` 以 3 分钟步长扫 −6°…+3°，落在窗口内的帧共 14 个；峰值时刻 17:43（太阳高度 −0.44° 附近），`peakIntensity = 0.696`，主力云层 `low`（因为受光下界 0.97 km 已低于低云底 1.5 km，`dominantLayer` 判低云），主色 `#c87638`；最佳窗口 17:40–17:43。

这个算例说明了两件事：第一，**高云多是画布，不代表整条光路畅通**——画布过载（0.744）和本地低云遮挡（0.936）已经把分数压到「一般，可看可不看」，35 km 之后光束落进低云层又把透射率压到 0.649，最终只有 45.2 分；第二，**主力云层会随时间变化**——同一套云量，太阳刚落到 −0.44° 时受光下界还在 1 km，判低云；再往后 2 分钟受光下界升到 3.9 km，就会判中云。这就是为什么时间轴要每 3 分钟重新跑一次 `raymarch` 与 `dominantLayer`，而不是只算一个事件时刻。

### 常见问题（FAQ）

**为什么我的地点搜不到？** 搜索走 OpenStreetMap 的 Nominatim，中文地名覆盖取决于 OSM 数据；可以试着搜英文名、拼音或直接在地图上点选。地图上点选不依赖搜索。

**为什么分数会跳变？** 三个原因：AOD 从缺省 0.15 变成 CAMS 实测值后重算（`aodReady`）；四时段各自的时刻不同，云量取的是各自事件时刻的小时值；模型本身逐小时更新。切换时段不触网，但分数可能不同，这是正常的。

**为什么晚上看地图，地球另一半是亮的？** 那是自定义协议画的昼夜明暗层，按每个像素的太阳高度角算的，不是贴图。它每 15 分钟刷新一次，所以跨晨昏线时能看到明暗带缓慢移动。

**为什么有的地方没有卫星云图？** 欧洲和非洲没有静止卫星红外层（GIBS 无 Meteosat）；纬度超过 76° 的极区也看不到。状态条会写明原因，不会硬拉空瓦片。

**为什么「晴空微霞」只有 15 分？** 万里无云时没有可受光的幕布云，只有地平线附近的维纳斯带与粉紫微霞，分数上限 15 是刻意压的；如果只有一家模型报晴空、另一家报有画布，则保留真实加权分并输出「晴空判定有分歧」的诊断，不压分。

**为什么高云晚霞只有约十二分钟？** 见「为什么做」一节：太阳落到地平线下之后，受光下界 `z_min = R·(1/cos|h'|−1)` 随太阳下沉抬升，高云顶 12 km 在太阳高度约 −3.5° 时落入地影。广州 12 月太阳高度下降约 0.25°/分钟，所以是约 12 分钟；低纬、夏季太阳落得更陡，时间更短；高纬、冬季太阳斜落，时间更长。

**为什么不直接读气象站的能见度？** ECMWF 与 ICON 的 `visibility` 字段整段为 null（0/72），硬填缺省会掩盖雾霾。前端用 CAMS AOD 与湿度按 Koschmieder 关系推算 `visibilityKm`，同时保留 GFS 自己的能见度 `gfsVisibilityM` 做雾霾预警（< 3000 m 触发）。

**为什么不用 ECMWF 的 9 km HRES？** `ecmwf_ifs` 的 `relative_humidity_700hPa` 整段为 null，而 700 hPa 湿度是天气型因子的关键判据；`ecmwf_ifs025` 的三层云量与 700 hPa 湿度全部非空。宁可要 0.25° 的完整字段。

**为什么不预生成城市快照？** 首页 100% 按需实时点选：每个地点 4 个请求，浏览器本地算完。预生成快照会把「任意地点」变成「热门城市」，且 CI 每 6 小时抓全量有 429 风险；旧 `build_forecast.py` 已归档，CI 只做验证与部署。

**分数能当准确率吗？** 不能。没有做过本地观测标定，75/55/35 是经验阈值；请把它当作「相对排序」和「不确定性提示」——分歧度、上游挡光距离、地形遮挡角、AOD 来源都比单一分数更有信息量。

---

<a id="data-sources"></a>

## 数据源

全部为公开、免费、无需 API Key 的接口。下表列的是当前代码真实请求的地址、参数、单位、字段、缺省值与限制。

| 数据源 | 地址 | 用途与字段 | 单位 / 口径 | 缺省与降级 | 限制 |
|---|---|---|---|---|---|
| Open-Meteo Forecast | `https://api.open-meteo.com/v1/forecast` | 观测点全字段：`cloud_cover`、`cloud_cover_low/mid/high`、`visibility`、`relative_humidity_2m`、`relative_humidity_700hPa`、`precipitation`、`surface_pressure`、`temperature_2m`、`wind_speed_10m` | 云量 %；能见度 m；湿度 %；降水 mm；气压 hPa；温度 °C；风速 km/h（前端 ÷3.6 转 m/s） | 单模型字段缺失 → 该模型判不可用；700 hPa 湿度缺失 → 天气型因子取中性 0.5；风速 0 是有效值（用 `is not None` 判断） | 免费版限流约 10,000 次/日、600 次/分钟；429 时退避 1.5 秒重试一次 |
| Open-Meteo Forecast（多坐标） | 同上，`latitude`/`longitude` 逗号拼接 | 东/西两条光路各 6 个远点的 `cloud_cover_low/mid/high`、`precipitation` | 同上 | 单点缺测 → 该点云量按 0 处理并计入 `warnings` | 一次请求 12 个坐标；`timezone=GMT` 保证下标对齐 |
| Open-Meteo Air Quality | `https://air-quality-api.open-meteo.com/v1/air-quality` | `aerosol_optical_depth`（550 nm）、`pm2_5`、`european_aqi` | AOD 无量纲；PM2.5 μg/m³；AQI 欧洲指数 | AOD 缺省 **0.15**（`AOD_FALLBACK`），标 `aodSource:'fallback'`；AQI/PM2.5 缺省 null | 首屏最多等 1.2 秒；请求上限 5 秒；覆盖欧洲区域 AQI 质量较好 |
| Open-Meteo Elevation | `https://api.open-meteo.com/v1/elevation` | Copernicus 90 m DEM 高程，观测点 + 两条方位角 × 11 个距离点 = 23 个坐标 | 米（相对 EGM2008 大地水准面） | 取不到 → 地形遮挡角退化为 0，海拔按 0 | 单次批量 23 点；90 m 网格在城市里是平均地形，不含建筑物 |
| NASA GIBS WMTS | `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/{layer}/default/{time}/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png` | 静止卫星红外云图：Himawari-9 / GOES-East / GOES-West Band 13 Clean Infrared | PNG 瓦片 | 时间戳解析失败 → 按今天/昨天/两天前探测；全失败显示「云图暂不可用」 | z ≤ 6（z ≥ 7 返回 400）；纬度 \|lat\| > 76° 无数据；欧洲与非洲无静止卫星层；Capabilities 实测 9.68 秒，单独给 25 秒超时 |
| Nominatim | `https://nominatim.openstreetmap.org/search?format=json&limit=6&accept-language=zh-CN&q=...` | 地名搜索 | JSON 经纬度、显示名 | 失败或空 → 回退 Photon | 超时 3.5 秒；使用条款要求合理频率，前端 250 ms 防抖 + 请求取消 |
| Photon | `https://photon.komoot.io/api/?q=...&limit=6` | 地名搜索备选 | 同上 | 两个都失败 → 搜索框提示「没找到这个地点」 | 超时 5 秒；稳定但慢一倍 |
| Esri World Imagery | `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}` | 卫星影像底图 | 256×256 PNG/JPG 瓦片 | 瓦片 404 → MapLibre 保留空白，不报错 | maxzoom 18；需保留 Esri 署名 |
| OpenFreeMap | `https://tiles.openfreemap.org/planet`，glyphs `https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf` | 矢量地名、国界、省界 | MVT 瓦片 + PBF 字体 | 字体缺字 → 回退 `name` 字段 | 基于 OpenStreetMap，署名 OSM 贡献者与 OpenFreeMap |
| MapLibre GL JS | `https://cdn.jsdelivr.net/npm/maplibre-gl@6.22.0/dist/maplibre-gl.mjs` + CSS | 地图渲染引擎（globe 投影、自定义协议、GeoJSON 图层） | — | CDN 不可达 → 地图空白，其余面板仍可用 | 唯一的运行时外部 JS 依赖，版本写死 6.22.0 |
| Copernicus DEM（经 Open-Meteo） | 同 Elevation | 90 m 数字高程模型 | 米 | — | 90 m 网格无法分辨单栋楼与树线；城市峡谷遮挡未计入 |

### 数值字段的单位约定

- **云量**：Open-Meteo 返回 0–100 的百分数；进入 `raymarch` 前统一除以 100 并夹到 `[0, 1]`。`raymarch` 内部所有云量都是 0–1 小数。
- **风速**：`wind_speed_10m` 是 km/h；`climate.windSpeedMs = windSpeed / 3.6`。Python 侧 `pipeline.py` 用 `is not None` 判断风速，0 是合法值，不是缺测。
- **降水**：mm/h。光路远点取 `precipitation` 同一字段；`PRECIP_EXTINCTION = 1.2` 按每 mm/h 每 km 计。
- **能见度**：`visibility` 是米；前端 `gfsVisibilityM` 保留米，`visibilityKm` 是 AOD 推导出的公里数（`visibilityFromAod`），两者不是一回事。`fogRisk = gfsVisibilityM < 3000`。
- **AOD**：550 nm 无量纲；CAMS 提供的是逐小时再分析/预报，默认 300 DU 臭氧不来自 CAMS（代码常数 `ozoneDu = 300`）。
- **气压**：`surface_pressure` 是 hPa；`pressureAtElevationHpa` 的标高 8400 m，`P = 1013.25·exp(−E₀/8400)`。
- **温度**：°C；只用于展示与旧单点模型的湿度带，不进入光路。

---

<a id="verification"></a>

## 验证与测试

### 实际运行结果（2026-12-16，工作区含并行修改）

| 测试 | 命令 | 结果 | 说明 |
|---|---|---|---|
| 天文模块自检 | `python scripts/validate_astro.py` | **23 项断言，未通过 0 项** | NREL SPA 三项误差 0.00091° / 0.00550° / 0.00091°；内部物理不变量与 B1–B6 回归护栏全过 |
| 双端同源对拍 | `node tests/parity/run_js.mjs /tmp/parity-js.json` 然后 `python tests/parity/run_py.py /tmp/parity-js.json` | **共比对 1021 项，未通过 0 项** | JS 侧：astro 4 点 / 3 日，optics 4+4 项，raymarch 8 场景，consensus 10 用例 |
| 入口模块对齐 | `node tests/parity/entry_alignment.mjs` | **共 28 项断言，未通过 0 项** | 入口是 `js/main.js`（type=module）、四份 CSS 顺序、页面导入链可达四个 core 模块、四时段共用一份数据包 |
| 十大核心功能 e2e | `cd tests && node e2e/ten_features.mjs` | **24 项，通过 24，未通过 0** | 390×844 触屏 + 1440×900 桌面，AOD abort 豁免 |
| 布局遮挡机检 | `cd tests && node e2e/audit_layout.mjs` | **未通过 0 项** | desktop-light / desktop-dark / mobile-light / mobile-dark 四视口：横向溢出 0、裁切 0、重叠 0、对比度不足 0、console.error 0 |

> 说明：上述运行发生在主代理与其他子代理正在并行修改 `web/` 的工作区上（`git status` 有未提交改动）。数字是**当前工作区**的实测结果，不是某个固定 commit 的快照。提交前建议在干净检出上重跑一遍。

### 对拍覆盖了什么

`tests/fixtures/physics_vectors.json` 是双端共用的唯一夹具，`run_js.mjs` 导入 `web/js/core/{astro,optics,raymarch,scoring}.js` 产出 JSON，`run_py.py` 用 `src/afterglow/` 的对应函数重算并逐项比对。比较容差：角度 0.001°、分数 0.1、透射率 0.001、Hex 主色一致。覆盖的段落：

1. **astro 太阳位置**：4 个地点 × 3 个时刻的高度角、方位角、赤纬、时角。
2. **astro 晨昏事件**：日出日落、黄金时刻、民用/航海/天文昏影、四个蓝调字段、正午；极昼极夜返回 null。
3. **optics 光学厚度 / 大气质量 / 色度**：450/550/650/750 nm 的瑞利、气溶胶、臭氧分量；天顶角 0/60/80/89/90° 的 Kasten-Young 空气质量；CIE 配色函数三点；Planck 光谱三点。
4. **optics 光谱转 sRGB / 地影 / 云色**：白谱转 sRGB、四个高度-太阳高度组合的地影距离、四个云底受光颜色。
5. **raymarch 受光高度**：多个太阳高度与距离组合的 `litCloudBaseHeight` / `rayHeightKm`。
6. **raymarch 段透射率**：不同云量、降水、光束高度下的 `segmentTransmittance`。
7. **raymarch 夹具场景**：`perfect-high-cloud`、`upstream-low-cloud-wall`、`local-overcast`、`clear-sky-no-canvas`、`heavy-haze`、`mountain-occlusion`、`high-plateau`、`polar-night` 八个场景的分数、透射率、遮挡类型、诊断文案（见上文表格）。
8. **consensus 三模型合成与防骗诊断**：10 个用例（见上文表格），包括权重归一化、晴空封顶、晴空分歧、上游挡光与本地阴天不得混报、地形诊断必须出现、雾霾预警。
9. **海拔**：俯角与气压公式。
10. **地形提前分钟**：`sunriseAdvanceMinutes` 三组输入。

### 校验器与测试文件说明

| 文件 | 作用 |
|---|---|
| `scripts/validate_astro.py` | 天文模块硬断言自检；`--cross-check` 额外对照 Open-Meteo 日出日落（非阻塞） |
| `tests/parity/run_js.mjs` | 从 JS core 产出对拍 JSON |
| `tests/parity/run_py.py` | 读 JSON、用 Python 侧重算并逐项断言 |
| `tests/parity/entry_alignment.mjs` | 入口同源与四时段独立 28 项断言 |
| `tests/fixtures/physics_vectors.json` | 对拍夹具 |
| `tests/data_reconcile.mjs` | 数据源字段/单位对账脚本 |
| `tests/e2e/serve.mjs` | 127.0.0.1:8765 静态服务器 |
| `tests/e2e/ten_features.mjs` | 十大核心功能实测（24 项） |
| `tests/e2e/audit_layout.mjs` | 双视口截图 + 遮挡/溢出/对比度机检 |
| `tests/e2e/*.mjs` 其余 | 历史验收：`smoke`、`verify`、`globe`、`satellite_check`、`theme_transition`、`theme_switch_perf`、`tint_matrix`、`timing`、`final_check`、`round2`、`ui_redo`、`verify-strict`、`shot` |
| `scripts/stamp_assets.mjs` | 给本地 JS/CSS 引用写统一 `?v=` 版本戳；`--check` 只校验不改写（CI 用） |

### CI（`.github/workflows/ci.yml`）

- **触发**：push 到 `main`，且路径命中 `src/**`、`scripts/**`、`web/**`、`tests/**`、`requirements.txt`、`pyproject.toml`、`.github/workflows/ci.yml`；或手动 `workflow_dispatch`。
- **权限**：顶层 `contents: read`，每个 job 精确声明最小权限。
- **`verify` job**：Python 3.12 + Node 22；`pip install -r requirements.txt`（不含 `eccodes`）；依次跑 `validate_astro.py`、双端对拍、`stamp_assets.mjs --check`、`entry_alignment.mjs`。
- **`build` job**（needs verify，仅 main / 手动）：`actions/upload-pages-artifact@v5` 上传 `web/`。
- **`deploy` job**（needs build）：`actions/deploy-pages@v5`，环境 `github-pages`。
- 首页 100% 实时按需点选，**不预生成城市快照**，CI 里没有抓数任务，也没有 429 限流风险。旧 `scripts/build_forecast.py` 已归档，CI 不再调用。

---

<a id="limitations"></a>

## 已知局限

这一节按审计报告（`afterglow_bug_audit.md`）与代码现状诚实列出。**没有观测标定，分数只应作为相对排序参考，不能当准确率。**

### 物理近似

- **单次散射**：天空色与云光色只计单次散射，忽略多次散射。Haber et al. (2005) 表明暮光中多次散射贡献可达 10–20%，主要影响亮度而非色相；因此「颜色大致对、绝对亮度不对」。
- **气溶胶相函数单一**：用固定 `g = 0.7` 的 Henyey-Greenstein 近似大陆气溶胶，没有按 AOD/湿度/地点反演；沙尘（前向更强）与细模态污染（接近各向同性）会偏差。
- **Ångström 指数固定 1.3**：没有从多波段 AOD 估计 α，也没有按季节/地点变化。
- **臭氧标高为常数**：高斯层中心 22 km、σ = 3 km 固定，臭氧柱量固定 300 DU（前端不读卫星臭氧），没有按纬度季节变化。
- **无云-辐射耦合**：光路只算「云是否挡光、挡多少」，不算云体内部的多次散射与云隙透光，也不模拟云的体积形状；三层云是均匀薄层，云量线性映射为消光。
- **气压缺测未自动回落**：`pressureAtElevationHpa` 公式存在，但前端 `deriveSite` 把 `surface_pressure` 原样传给光学层；若 ECMWF 缺该字段，`atm.pressureHpa` 会落回 1013.25 而不是按海拔推算。
- **色度归一化丢亮度**：`spectrumToRGB` 按通道最大值归一化，Hex 只反映色相与饱和度；比较亮度请看 `intensity` / `score`。
- **色卡两套来源**：时间轴主色用查表配色 `glowColorHex`，光学兜底色用 `cloudLightColor`；两者可能不一致，页面没有显式标注用了哪套。
- **折射截断导致日落偏移**：`_refraction_saemundsson` 在真高度 < −1° 时返回 0，而 `solarEvents` 找的是视高度穿越 −0.833°，二分收敛到跳变点（真高度 ≈ −1.0°）。广州 12 月日落比「真高度 −0.833°」晚约 48 秒（0.17°），高纬更明显。修复方向是改用真高度穿越 −0.833°。
- **章动只保留 4 项**：Python docstring 写「前 9 项」并算了 M_sun/M_moon/F_moon/D_moon，但实际生效的是 4 项；NREL 向量误差仍在 0.006° 内，不影响霞光计算。
- **日期线 / 极区**：极昼极夜返回空时段；跨日期变更线的方位角采样已用圆周差修复，但极区日出方位角变化极快，最近采样方位角与真实方位角可能差几度。

### 数据与模型

- **AOD 缺省 0.15**：CAMS 拿不到时用 0.15，会让重污染天看起来比实际清澈（透明度因子在 AOD 0.15 时为 1.0）；`aodSource:'fallback'` 已在数据里标注，但 UI 不醒目。
- **卫星云图延迟**：GIBS 瓦片按 10 分钟步长发布，Himawari/GOES 实际有 10–30 分钟延迟；只能作确认云带位置的辅助，不能替代实时观测。
- **高纬盲区**：静止卫星看不到 \|lat\| > 76°；高纬云图缺失时状态条会明确提示。
- **欧洲与非洲无静止卫星层**：GIBS 无 Meteosat，`pickLayer` 返回 null，状态条提示「暂无实时静止卫星红外云图」。
- **模型覆盖与分辨率**：ECMWF 0.25°（约 25 km）、ICON/GFS 0.25°；山区、海岸线、城市热岛在网格尺度下被平滑，局地云况与模型可能差很多。
- **模型缺失与字段残缺**：`ecmwf_ifs`（9 km HRES）的 700 hPa 湿度整段为 null 是历史教训；其他字段若整段为 null，对应模型判不可用并在诊断点名。
- **Python 侧 `src/afterglow/data/satellite.py` 的 `MAX_NATIVE_ZOOM` 仍为 5**：前端已改为 6（z6 实测 200、z7 400），Python 注释与常量尚未同步，旧 README 的「z ≤ 5」即来源于此。
- **Python `pyproject.toml` 声明 `eccodes>=1.7`**：当前源码没有导入它，CI 只装 `requirements.txt`（numpy、requests），本地装 `eccodes` 反而可能因二进制依赖失败。
- **旧单点模型与当前管线并存**：`scoring/model.py` 的 6 因子几何平均只用于 Python 侧产出 `vividness` / `glow_color` / `grade`；前端 `modelOutcome` 不传 `vividness`，页面 `vividness` 为 null；两套评分口径需要文档区分，避免被误读成「综合分是几何平均」。
- **`tests/package.json` 的 `test` 脚本是占位符**（`echo Error: no test specified && exit 1`），仓库根目录也没有 `package.json`；测试命令需按本文手动执行。
- **`docs/preview.png` 是 2026-12 版界面截图**：视觉重做后可能与线上不一致，已在图下注明。

### 工程与交互（审计报告尚未修复或未验证的项）

- **预取未生效**：`main.js` 给 `prefetchSite` 传的 loader 是 `async () => null`，`takePrefetch` 没有消费者；搜索选中后仍需等完整 `fetchSiteBundle`。
- **`validate_astro.py` 折射时间标签笔误**：0.5535° 印成「约 3 秒」，应为约 2.5 分钟。
- **`tests/e2e/verify/` 下有本地绝对路径残留**：`tests/e2e/verify/tint-matrix/matrix-report.txt` 含本机路径（未入库，`.gitignore` 已排除 `tests/e2e/verify/`，但本地目录存在）；提交前不要 `git add -f`。
- **历史遗留文件**：`tests/e2e/` 下多个历史脚本（`smoke`、`round2`、`verify-strict` 等）依赖旧版 DOM 或已删除的图层，不一定全部通过。
- **无本地观测标定**：没有与实拍照片或气象站观测做系统比对；分数阈值（75/55/35）是经验值，不是统计拟合结果。
- **离线不可用**：页面首次加载需要联网拉地图瓦片、气象数据与 CDN 上的 MapLibre；数据缓存仅 20 分钟且只存 localStorage，离线时只能看上次缓存。
- **单次请求上限**：Open-Meteo 免费版约 10,000 次/日；每个地点 4 个请求，重度使用可能触发 429（已做退避重试一次）。

---

<a id="layout"></a>

## 目录结构

```text
afterglow/
├── .github/
│   └── workflows/
│       └── ci.yml                  # 唯一工作流：verify（自检+对拍+戳检查+入口对齐）→ build → deploy Pages
├── .gitignore
├── LICENSE                         # MIT
├── README.md                       # 本文件
├── pyproject.toml                  # Python 包元数据与 ruff 配置
├── requirements.txt                # numpy>=1.26, requests>=2.31
├── assets/
│   └── hero.svg
├── docs/
│   ├── preview.png                 # 站点截图（1920×1080）
│   ├── principle.svg               # 为什么高云晚霞只有约 12 分钟
│   ├── architecture.svg            # 数据流与模块架构（本文引用）
│   └── score-flow.svg              # 400 km 光路几何与受光下界（本文引用）
├── scripts/
│   ├── validate_astro.py           # 天文模块硬断言自检
│   ├── stamp_assets.mjs            # 本地 JS/CSS 版本戳写入/校验
│   └── archive/
│       └── build_forecast.py       # 已归档的城市快照生成器（CI 不调用）
├── src/
│   └── afterglow/
│       ├── __init__.py
│       ├── pipeline.py             # Python 侧端到端管线 build_forecast
│       ├── astro/
│       │   └── solar.py            # 太阳位置、晨昏事件、受光云底高度
│       ├── optics/
│       │   ├── atmosphere.py       # 瑞利/气溶胶/臭氧光学厚度、空气质量、气压公式
│       │   ├── color.py            # Planck、CIE 1931 拟合、XYZ→sRGB
│       │   └── scattering.py       # 单次散射、地影距离、云光颜色
│       ├── clouds/
│       │   └── geometry.py         # 旧单点云层射线投射、遮挡链、鲜艳度
│       ├── data/
│       │   ├── models.py           # 数据结构与三模型常量（MODELS / MODEL_WEIGHTS / RAY_DISTANCES_KM）
│       │   ├── openmeteo.py        # Open-Meteo 取数与时区/单位对齐
│       │   ├── visibility.py       # Koschmieder 能见度与湿度吸湿增长
│       │   └── satellite.py        # 卫星图层配置（Python 侧，MAX_NATIVE_ZOOM 待同步为 6）
│       ├── physics/
│       │   ├── raymarch.py         # 400 km 光路几何、段透射率、评分（与 JS 同源）
│       │   └── consensus.py        # 三模型加权共识、置信度、诊断文案
│       ├── scoring/
│       │   └── model.py            # 旧 6 因子几何平均评分（vividness/grade）
│       └── render/
│           └── __init__.py         # 预留渲染模块（当前为空）
├── tests/
│   ├── fixtures/
│   │   └── physics_vectors.json    # 双端对拍夹具
│   ├── parity/
│   │   ├── run_js.mjs              # JS 侧产出对拍 JSON
│   │   ├── run_py.py               # Python 侧重算与断言
│   │   └── entry_alignment.mjs     # 入口同源 + 四时段独立 28 项断言
│   ├── e2e/
│   │   ├── serve.mjs               # 127.0.0.1:8765 静态服务器
│   │   ├── ten_features.mjs        # 十大核心功能实测（24 项）
│   │   ├── audit_layout.mjs        # 双视口布局遮挡机检
│   │   └── ...                     # 历史验收脚本
│   ├── data_reconcile.mjs          # 数据字段/单位对账
│   ├── package.json                # 仅 devDependencies: playwright
│   └── node_modules/               # 不入库
└── web/
    ├── index.html                  # 唯一入口，type=module 加载 js/main.js
    ├── manifest.webmanifest        # PWA manifest（standalone）
    ├── css/
    │   ├── tokens.css              # 设计令牌、@property、data-surface 变量
    │   ├── tint.css                # data-sky 天色染色
    │   ├── layout.css              # 布局、地图、抽屉
    │   ├── components.css          # 组件
    │   └── motion.css              # 动效与主题切换淡出
    └── js/
        ├── main.js                 # 编排：地图/主题/搜索/卫星/定位/loadSite
        ├── core/
        │   ├── astro.js            # 太阳位置、晨昏事件、受光云底高度
        │   ├── optics.js           # 光学厚度、CIE、单次散射、云光色
        │   ├── raymarch.js         # 400 km 光路、评分、时间轴
        │   └── scoring.js          # 三模型共识、置信度、结论、诊断
        ├── services/
        │   ├── weather.js          # fetchSiteBundle、deriveSite、缓存、AOD 首屏
        │   ├── slots.js            # 四时段定义与 deriveAllSlots
        │   ├── geocoding.js        # Nominatim→Photon 搜索、防抖、预取
        │   └── satellite.js        # GIBS 瓦片、时间戳解析、纬度盲区
        ├── state/
        │   └── theme.js            # 主题状态机、太阳高度连续插值、轮询
        ├── ui/
        │   ├── viewmodel.js        # 引擎输出 → ViewModel
        │   ├── renderer.js         # 只消费 ViewModel 的渲染与交互
        │   ├── profile-canvas.js   # 400 km 垂直大气剖面
        │   └── poster-export.js    # 1080×1920 分享海报
        └── map/
            ├── controller.js       # MapLibre globe、底图、昼夜栅格、射线
            └── starfield.js        # 星空/银河/月球（Meeus 47 章 + 连续月相）
```

> 说明：`tests/e2e/verify/`、`tests/e2e/baseline/`、`tests/e2e/smoke/` 是测试产物目录，`.gitignore` 已排除；`tests/node_modules/` 也不入库。仓库根目录没有 `web/data/`，因为站点不预生成快照。

---

<a id="contributing"></a>

## 开发与贡献

### 本地开发流程

1. Fork 并克隆仓库；`pip install -r requirements.txt`；需要 e2e 时在 `tests/` 下 `npm install`（只装 Playwright）。
2. 改物理/算法：同时改 `web/js/core/` 与 `src/afterglow/` 对应模块，**保持逐式一致**；跑 `python scripts/validate_astro.py` 与双端对拍，1013 项必须全过。
3. 改数据/服务：跑 `node tests/parity/entry_alignment.mjs`，确认四时段仍共用一份数据包、入口仍可达四个 core 模块。
4. 改 UI/样式：`node tests/e2e/serve.mjs` 起 8765，跑 `ten_features.mjs` 与 `audit_layout.mjs`；改动本地 JS/CSS 引用后跑 `node scripts/stamp_assets.mjs` 写版本戳（CI 用 `--check` 校验）。
5. 提交前隐私自检：`git ls-files | xargs grep -InE "[A-Za-z]:\\|/home/"` 应无命中；不要把 `reports/`、`plans/`、`PROGRESS.md`、`ISSUES.md` 或测试截图目录加进提交。

### 代码约定

- **前端**：原生 ES Modules，无构建；`web/js/core/` 不碰 DOM/网络；`services/` 不直接改 DOM；`ui/renderer.js` 只消费 ViewModel；`ui/viewmodel.js` 只整理数据。颜色变量统一用 CSS 自定义属性，JS 侧需要拼 alpha 时用 `toRgba()`（`rgb(r,g,b)` 与 `#rrggbb` 两种格式都吃，避免旧版 `${accent}66` 崩溃）。
- **Python**：类型标注 + numpy 数组；docstring 用 numpy 风格；ruff 规则见 `pyproject.toml`（line-length 100，select E/F/I/B/UP/N/D，忽略 D203/D213/E501）。
- **命名**：JS 用 camelCase，Python 用 snake_case；双端对拍的字段在 `raymarch` 里同时接受两种键名（`cloud_low` / `cloudLow` 等）。
- **时间**：内部一律用 UTC `Date` / `datetime`，只在展示层按 `utcOffsetHours` 格式化；观测点逐小时数组用当地小时字符串索引，光路远点与 AOD 用 GMT 小时字符串索引，不要混。
- **单位**：风速进 `climate` 前已转 m/s；云量进 `raymarch` 前已转 0–1；能见度区分 `visibilityKm`（AOD 推导）与 `gfsVisibilityM`（GFS 原始米）。
- **不编数据**：没有实测来源的数字不要写进注释或文档；不确定的用「约」并给出推导或实测依据。

### 提交信息与 PR

- 提交信息用中文短句说明「改了什么 + 为什么」，可带 scope（如 `fix(raymarch): 降水消光按高度衰减`）。
- PR 请附：改动摘要、验证命令与输出（至少 `validate_astro.py` 与对拍）、对已知局限的影响。
- 不要提交构建产物、`node_modules`、本地截图与任何含本机路径的文件。
- 新增数据源前先确认：公开、免费、无需 Key、可署名、有稳定限流；在「数据源」表里补齐 URL/单位/字段/缺省/限制。

---

<a id="references"></a>

## 文献

**太阳位置与天文事件**

- Meeus, J. (1998). *Astronomical Algorithms* (2nd ed.). Willmann-Bell. 第 7 章（儒略日）、第 16 章（大气折射）、第 22 章（章动与黄赤交角）、第 25 章（太阳位置）。
- Reda, I., Andreas, A. (2004). *Solar Position Algorithm for Solar Radiation Applications.* NREL/TP-560-34302. 官方测试向量见附录 A。
- Espenak, F., Meeus, J. (2006). *Polynomial Expressions for Delta T (ΔT).* NASA Eclipse Web Site.
- Laskar, J. (1986). *Secular terms of classical planetary theories using the results of general theory.* Astronomy & Astrophysics, 157, 59–70.（平黄赤交角多项式）
- Sæmundsson, Þ. (1986). *Skyyggðir og loftslag.* 折射公式，经 Meeus 第 16 章转引。
- IAU 1980 Theory of Nutation（章动序列；本项目只保留前 4 项生效项）。

**大气光学与辐射传输**

- Kasten, F., Young, A. T. (1989). *Revised optical air mass tables and approximation formula.* Applied Optics, 28(22), 4735–4738.
- Ångström, A. (1929). *On the atmospheric transmission of sun radiation and on dust in the air.* Geografiska Annaler, 11, 156–166.
- Mani, A., et al. (1969). *A study of Ångström parameters for different spectral ranges.* 转引自气溶胶波长指数经验值 1.3。
- Hulburt, E. O. (1953). *Explanation of the brightness and color of the sky, particularly the twilight sky.* Journal of the Optical Society of America, 43(2), 113–118.（臭氧 Chappuis 吸收对暮光天顶蓝色的贡献）
- Serdyuchenko, A., Gorshelev, V., Weber, M., Chehade, W., Burrows, J. P. (2014). *High spectral resolution ozone absorption cross-sections – Part 2: Temperature dependence.* Atmospheric Measurement Techniques, 7, 609–625.
- Brion, J., Chakir, A., Charbonnier, J., Daumont, D., Parisse, C., Malicet, J. (1998). *Absorption spectra measurements for the ozone molecule in the 350–830 nm region.* Journal of Atmospheric Chemistry, 30, 291–299.
- Anderson, S. M., Mauersberger, K. (1992). *Laser measurements of ozone absorption cross sections in the Chappuis band.* Geophysical Research Letters, 19(9), 933–936.
- Haber, J., Magnor, M., Seidel, H.-P. (2005). *Physically-based simulation of twilight phenomena.* ACM Transactions on Graphics, 24(4), 1353–1373. DOI: [10.1145/1095878.1095884](https://doi.org/10.1145/1095878.1095884)
- Wyman, C., Sloan, P.-P., Shirley, P. (2013). *Simple Analytic Approximations to the CIE XYZ Color Matching Functions.* Journal of Computer Graphics Techniques, 2(2), 1–11.
- IEC 61966-2-1:1999. *Multimedia systems and equipment — Colour measurement and management — Part 2-1: Colour management — Default RGB colour space — sRGB.*
- Henyey, L. G., Greenstein, J. L. (1941). *Diffuse radiation in the galaxy.* Astrophysical Journal, 93, 70–83.（气溶胶相函数）

**云层、预报与霞光预测**

- 中国气象局 / 北京市气象服务中心：朝霞与晚霞预报业务模型，三条件（光路无降水或低云阻挡、大气透明度高、有云作幕布）。
- US Patent 10459119, *System and method for predicting sunset vibrancy.*（Cloud Offset 视差法；本项目用球面几何替代其平面近似）
- Pierson, M. *Stanford University sunset forecast research.*（地面湿度梯形隶属度）
- Lin, C., et al. (2026). *Aerosol and meteorological controls on sunset glow: a feature-importance analysis.* Journal of Applied Meteorology and Climatology.（大气透明度与降水因子）
- ChromaSky：开源霞光预报项目，乘法结构 `Final = A × B × C × D` 与 Factor A/B 定义（本项目旧单点模型参考）。
- Sunsethue Whitepaper：ray-based model 的云层受光描述（本项目用球面几何的 7 点光路替代）。
- NASA GIBS / Worldview：Himawari-9 AHI、GOES-East/West ABI Band 13 Clean Infrared 瓦片规范（`GoogleMapsCompatible_Level6`）。
- Open-Meteo：Forecast / Air Quality / Elevation API 文档；底层模型 ECMWF IFS 0.25°、DWD ICON seamless、NOAA GFS seamless、CAMS 全球气溶胶再分析。
- Copernicus DEM GLO-90：90 m 全球数字高程模型（经 Open-Meteo Elevation API 提供）。
- MapLibre GL JS 6.x 文档：globe 投影、custom protocol、raster/line/symbol 图层。
- OpenFreeMap / OpenStreetMap：矢量瓦片、字体与地名数据，ODbL 许可。
- Esri World Imagery：卫星影像底图服务条款。

**关于文献引用的说明**

项目明确说明：网上流传的「Henriksson et al. 2019 — Predicting Sunset Beauty」与「Chen et al. 2022 (Atmospheric Environment) — Feature Importance Analysis for Sunset Color Prediction」查不到任何出处，被多个开源项目引用。本项目不引用它们；上文列出的每一篇都能在出版方或官方页面查到。

---

<a id="license"></a>

## 许可

MIT License，见 [LICENSE](LICENSE)。Copyright (c) 2026 sysyqy。

数据源与底图各自遵循其提供方条款：Open-Meteo（CC BY 4.0，非商业使用条款）、OpenStreetMap（ODbL）、OpenFreeMap、Esri World Imagery（Esri 服务条款）、NASA GIBS（NASA 数据政策）、Copernicus DEM（Copernicus 许可）。使用时请保留地图署名。
