# afterglow

![afterglow 站点预览：广州塔今晚晚霞预报，三模型分歧 82 分](docs/preview.png)

**朝霞与晚霞预报引擎。** 点击地图任意机位，实时推演太阳方向 400 公里光路上的云层遮挡，三套数值模型各自独立评分并给出分歧度，告诉你会不会烧、是什么颜色、几点出门。

数据来自 Open-Meteo 聚合的 **ECMWF IFS 0.25° / ICON 全球 / GFS 0.25°** 三套独立模型，加上 **Copernicus CAMS** 气溶胶光学厚度与 **Copernicus 90 m DEM** 地形高程。全部按需实时计算，不预生成任何城市快照。

[![站点](https://img.shields.io/badge/站点-sysyqy.github.io%2Fafterglow-ff8a3d?style=flat-square)](https://sysyqy.github.io/afterglow/)
[![CI](https://github.com/sysyqy/afterglow/actions/workflows/ci.yml/badge.svg)](https://github.com/sysyqy/afterglow/actions/workflows/ci.yml)
[![许可](https://img.shields.io/badge/许可-MIT-6f7588?style=flat-square)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.11%2B-6f7588?style=flat-square)](pyproject.toml)

![为什么高云晚霞只有十二分钟：太阳落到地平线下 2° 后，8.5 km 的高云最先被照亮也最久，1 km 的低云已进入地球阴影](docs/principle.svg)

---

## 它解决什么问题

「今晚有没有晚霞」不是玄学。中国气象局给出的三个必要条件是：

1. **太阳光传输路径上没有降水或低云阻挡**
2. **观测地大气透明度高、能见度好，无雾霾**
3. **观测地有云作为「幕布」，被红橙光主导的阳光照亮**

这三条都能算。afterglow 把它们变成可计算的物理量，而不是靠"云量 30-60% 时最好"这类经验口诀。

在线站点可以直接在地图上点选任意位置，全部计算在浏览器本地完成。

## 核心特性

**几何是算出来的，不是猜的。** 太阳落到地平线下之后，阳光是擦过地球表面去照亮高空云的。用球面几何可以算出受光起始高度：太阳在 −1° 时约 1 km 以上的云仍受光，−2° 时 3.9 km，−3° 时 8.7 km，−4° 时 15.6 km。这直接解释了为什么**高云晚霞的时间窗只有约 12 分钟** —— 不是经验值，是几何决定的。

**颜色来自辐射传输。** 到达云底的阳光要先穿过极长的大气斜程，短波被瑞利散射剥掉，只剩橙红。计算里同时计入气溶胶的 Ångström 消光和**臭氧的 Chappuis 吸收** —— 后者常被忽略，但 Hulburt 1953 年就证明了：日落时天顶的蓝色有三分之二来自臭氧吸收。本项目的模型能复现这个效应（臭氧从 0 到 450 DU，暮光天顶从暖白 `#fff4e6` 变成蓝色 `#d7e7ff`）。

**低云是遮挡，不是画布。** 太阳在 −2° 时，中云（3.5 km）恰好落进地球阴影，高云（8.5 km）仍受光。所以低云越多，画布越少 —— 这条写在代码里，不是靠权重凑出来的。

**不假装准确率。** 模型没有做过本地观测标定，分数只应作为**相对排序**参考。已知局限全部写进 `caveats` 并在页面上显示。

## 快速开始

```bash
pip install -r requirements.txt

# 看天文模块的精度自检（对照 NREL SPA 官方测试点）
python scripts/validate_astro.py

# 跑一个城市的预报（需要联网）
python scripts/build_forecast.py --city 广州

# 只验证流程不联网
python scripts/build_forecast.py --offline
```

浏览器端不需要任何构建步骤：

```bash
python -m http.server 8000 --directory web
```

## 算法

> 算法说明分散在下面各节；文献出处见文末「文献」。
> 评分有界性（总分恒落在 [0, 100]）的形式化证明见 `afterglow-formal` 仓库（Lean 4，规划中）。

模型分三层：**几何与辐射层**（物理，无自由参数）→ **因子层**（每条有文献出处）→ **记忆层**（统计修正）。

### 太阳位置

Meeus《Astronomical Algorithms》第 25 章 + IAU 1980 章动（9 个主项）+ 光行差 + 视差 + Sæmundsson 折射。**对照 NREL SPA 官方测试点的实测误差：高度角 3.3″，方位角 19.8″**，远优于 0.01° 的设计承诺。折合云层 12 km 高度上的水平偏移误差 < 3 m，日出日落时刻误差 < 3 s。

### 大气光学

| 成分 | 公式 | 出处 |
|---|---|---|
| 瑞利散射 | `τ_R(λ) = (P/P₀) × 0.0088 × λ^(-4.05)` | 中国气象行业标准 QX/T 公式(7) |
| 气溶胶 | `τ_a(λ) = β × λ^(-α)`，α 默认 1.3 | Ångström (1929, 1964) |
| 臭氧 | Chappuis 带 400~650 nm，双峰 575/603 nm | Brion et al. (1998)；Serdyuchenko et al. (2014) |
| 斜程路径 | `AM = 1/(cos θz + 0.50572·(96.07995−θz)^(-1.6364))` | Kasten & Young (1989) |

臭氧截面表用 Serdyuchenko (2014) 的积分约束（410~690 nm 积分 6.22×10⁻¹⁹ cm²·nm）标定，**实测积分偏差 −0.4%，两个峰值偏差 0.0%**。

### 天空颜色

单次散射球面分层模型，沿视线数值积分：

```
L(λ) = E☉(λ) ∫ [β_R·P_R(Θ) + β_a·P_a(Θ)] · T_sun(s,λ) · T_view(s,λ) ds
```

阳光光路用数值积分而非经验式 —— 暮光时太阳在地平线下，光路先下降再上升，形状与白天完全不同。地球阴影用解析几何判断。

色度转换用 Wyman, Sloan & Shirley (2013) 的 CIE 1931 解析拟合（论文指出该拟合误差小于 CIE 标准自身聚合的受试者方差），**实测积分 ∫ȳdλ = 106.94，对照标准表 106.86**。

### 云层几何

从观测者沿太阳方位角投射 9 条射线，逐点评估各层云是否受光、是否被更近的云遮挡。

- **射线投射法**：Sunsethue Whitepaper 描述的 ray-based model
- **Cloud Offset 视差法**：US Patent 10459119，本项目用球面几何替代其平面近似

### 评分

**加权几何平均**，不是加权算术平均。霞光的三个必要条件是"同时满足"关系 —— 算术平均会让"万里无云"拿到 60 分（其余因子全满分），这在物理上毫无意义。几何平均与 ChromaSky 的乘法结构 `Final = A × B × C × D` 同源。

| 因子 | 权重 | 方向 | 出处 |
|---|---|---|---|
| 受光画布 | 30% | ∩ 适中最好 | 中国气象局三条件之「云作幕布」；ChromaSky Factor A |
| 光路通透 | 22% | ↑ | 中国气象局三条件之「光路无阻挡」；US 10459119 |
| 大气透明度 | 20% | ↑ | Lin et al. 2026 JAMC |
| 降水 | 10% | ↓ | Lin et al. 2026 JAMC |
| 地面湿度 | 8% | ∩ | Pierson (Stanford) |
| 天气型 | 10% | ↑ | 北京气象局业务模型 |

鲜艳度对齐 SunsetBot 的 0~2.5 分级，便于与业界产品横向比较。

## 数据源

三套独立数值模型 + 两项辅助数据，全部经 Open-Meteo 的公开 API 获取（CC BY 4.0）。

| 用途 | 来源 | 说明 |
|---|---|---|
| 云量（高/中/低）、降水、气压、湿度、风 | ECMWF IFS 0.25° | 主模型，权重 0.45 |
| 同上 | ICON 全球（seamless） | 权重 0.30 |
| 同上 | GFS 0.25°（seamless） | 权重 0.25，另提供能见度 |
| 气溶胶光学厚度 AOD、PM2.5、欧洲 AQI | Copernicus CAMS | 1.5 秒非阻塞，取不到用 0.15 缺省并标注 |
| 地形高程 | Copernicus 90 m DEM | 太阳方位角上 11 个采样点，算遮挡仰角与俯角 |
| 实时红外云图 | NASA GIBS WMTS | Himawari-9 / GOES-East / GOES-West，z ≤ 5 |

**为什么只用这三套模型**：三套模型各自跑完整的 400 km 光路、各自出分，不做「先平均云量再打分」——
那样会产生虚假的一致性。任一模型缺失时对剩余权重归一化，并在诊断里说明。

**能见度不读接口值**：ECMWF 与 ICON 的 `visibility` 字段整段为 null，缺省硬填会掩盖雾霾。
统一用 Koschmieder 关系式由各模型自己的湿度、降水和共享的 CAMS AOD 推算，三家口径一致。

**欧洲与非洲暂无实时卫星云图**：Meteosat / MSG / SEVIRI 静止卫星层在 GIBS 上不可用，
页面明确提示「暂不支持」，不硬拉空瓦片。

**中国气象局 GRAPES 未覆盖** —— 需要实名注册账号，无法进公开 CI。

## 验证

天文模块有可复跑的精度自检：

```bash
$ python scripts/validate_astro.py
=== 1. NREL SPA 官方测试点 ===
    输入 2003-10-17T19:30:30Z  (39.742476N, -105.1786E, 1830.14 m)
    高度角  本模块   39.88747  官方   39.88838  误差  -0.00091 deg (  -3.3")  [OK]
    方位角  本模块  194.33474  官方  194.34024  误差  -0.00550 deg ( -19.8")  [OK]
    天顶角  本模块   50.11253  官方   50.11162  误差  +0.00091 deg (  +3.3")  [OK]
```

JavaScript 移植版与 Python 版逐式对应，实测四项评分、云光颜色、太阳位置全部一致。

## 已知局限

- **单次散射近似**：忽略多次散射，太阳低于 −6° 后亮度估计偏暗（多次散射在暮光末段占主导）。色相影响小，亮度影响大。
- **未做本地观测标定**：分数只应作为相对排序参考。Lin et al. (2026) 的 RF+LightGBM 模型在单站有实测验证，本模型没有。
- **气溶胶相函数**：用单一 Henyey-Greenstein（g=0.7），未做 Mie 精确计算。
- **臭氧标高取常数**：不随纬度与季节变化。
- **卫星云图有延迟**：GIBS 的实时层不是真实时，页面显示的是 `layer-time-actual` 给出的实际成像时刻。

## 文献

- Lin, X.-L., Song, Y.-T., Chan, P.-W., Luo, H.-Y., Li, L. (2026). *A New Twilight Sky Color Prediction Model Based on Machine Learning Methods.* J. Appl. Meteor. Climatol. DOI: [10.1175/JAMC-D-25-0206.1](https://doi.org/10.1175/JAMC-D-25-0206.1)
- Pierson, E. *Detecting and Predicting Beautiful Sunsets Using Social Media Data.* Stanford University. [[PDF]](https://cs.stanford.edu/~emmap1/sunset_paper.pdf)
- Haber, J., Magnor, M., Seidel, H.-P. (2005). *Physically-based simulation of twilight phenomena.* ACM TOG 24(4), 1353–1373. DOI: [10.1145/1095878.1095884](https://doi.org/10.1145/1095878.1095884)
- Hulburt, E. O. (1953). *Explanation of the brightness and color of the sky, particularly the twilight sky.* J. Opt. Soc. Am. 43(2), 113–118.
- Serdyuchenko, A., et al. (2014). *High spectral resolution ozone absorption cross-sections – Part 2.* Atmos. Meas. Tech. 7, 625–636. DOI: [10.5194/amt-7-625-2014](https://doi.org/10.5194/amt-7-625-2014)
- Wyman, C., Sloan, P.-P., Shirley, P. (2013). *Simple Analytic Approximations to the CIE XYZ Color Matching Functions.* JCGT 2(2), 11 pp.
- Reda, I., Andreas, A. (2004). *Solar Position Algorithm for Solar Radiation Applications.* NREL/TP-560-34302.
- Meeus, J. (1998). *Astronomical Algorithms* (2nd ed.). Willmann-Bell.
- US Patent 10459119, *System and method for predicting sunset vibrancy.*
- 北京市气象服务中心等 (2025). 《北京气象景观人工智能识别与预报技术研究与应用》.

**关于引用的一点说明**：网上流传的 "Henriksson et al. 2019 — Predicting Sunset Beauty" 与 "Chen et al. 2022 (Atmospheric Environment) — Feature Importance Analysis for Sunset Color Prediction" 两个文献**查不到任何出处**，被多个开源项目引用。本项目不引用它们。

## 目录

```
src/afterglow/
├── astro/        太阳位置与天文事件（NREL SPA 校验）
├── optics/       大气光学厚度、色度学、单次散射天空色
├── clouds/       云层射线投射、遮挡链、霞光染色
├── scoring/      综合评分（论文驱动的多因子模型）
└── web/js/       前端 ES Modules（core 物理引擎与 Python 逐式对应）
web/              纯静态前端，算法移植到 JS，浏览器本地计算
scripts/          精度自检与批量预报
.github/workflows 每 6 小时拉全量 → 裁剪计算 → 自动刷新 Pages
```

## 许可

MIT
