# afterglow 算法参考

本文是 [README](../README.md) 的算法配套参考：逐个模块给出函数签名、公式推导、常量表与实测数值，覆盖太阳位置、大气光学、400 km 球面光路、单主数据源启发式评估与数据可信度、数据层与三维星空。所有数字来自当前代码与测试输出（2026-12）。

> 约定：角度单位「度」除非另行标注；距离单位 km；时间在内部一律 UTC，展示层才按 `utcOffsetHours` 平移。

---

## 0. 模块依赖图

```text
core/astro.js
  ├─ julianDay / deltaT / nutation / meanObliquity / sunApparent
  ├─ solarPosition(date, lat, lon, opts) → {elevation, azimuth, zenith, declination, hourAngle, ...}
  ├─ solarEvents(localDate, lat, lon, tz) → {sunrise, sunset, solarNoon, goldenHourStart/End,
  │                                         civilDawn/Dusk, nauticalDawn/Dusk, astroDawn/Dusk,
  │                                         blueHourStart/End, blueHourDawnStart/End, polarDay, polarNight}
  └─ litCloudBaseHeight(sunElevDeg, distanceKm)

core/optics.js
  ├─ rayleighOD / aerosolOD / ozoneOD / airMass / pressureAtElevationHpa
  ├─ cieXYZ(wl) / spectrumToRGB(spectrum) / planck(wl, T)
  ├─ earthShadowDistance(heightKm, sunElevDeg)
  ├─ singleScattering(atm, geom, nSteps, maxPathKm) → {spectrum, litFromHeightKm, color}
  └─ cloudLightColor(atm, cloudHeightKm, sunElevDeg) → {r, g, b}

core/raymarch.js
  ├─ rayHeightKm(sunElevDeg, distanceKm, horizonAlphaDeg)
  ├─ segmentTransmittance(cloudLow, cloudMid, cloudHigh, precip, rayHeightKm)
  ├─ raymarch(sunElevDeg, points, horizonAlphaDeg, observerElevationM)
  ├─ raymarchScore(result, aod550)
  ├─ dominantLayer(result, sunElevDeg)
  ├─ buildTimeline({eventTime, latitude, longitude, utcOffsetHours, points, ...})
  └─ summarizeTimeline(frames)

core/scoring.js
  ├─ modelOutcome(model, fields)
  ├─ evaluateDataConfidence(opts) → {level, label, score, reasons}
  ├─ buildAssessment(outcome, opts) → {score, vividness, confidence, confidenceLabel,
  │                                     confidenceReasons, verdict, diagnosis, isClearSky, skyType}
  ├─ verdictSingle(score, confidence, isClear, blocked)
  ├─ blendScore / buildConsensus（旧研究路径，页面不调用）
  └─ sunriseAdvanceMinutes(horizonAlphaDeg, latitudeDeg, sunAzimuthDeg)
```

Python 侧 `src/afterglow/{astro,optics,physics,clouds,scoring,data}` 与 JS 逐式对应；`tests/parity/` 对拍。

---

## 1. 太阳位置（`web/js/core/astro.js` / `src/afterglow/astro/solar.py`）

### 1.1 时间

```text
JD_UT = 367Y − floor(7(Y + floor((M + 9)/12))/4) + floor(275M/9) + D + 1721013.5 + UT/24
（M ≤ 2 时 Y−=1, M+=12；格里高利历修正 b = 2 − A + floor(A/4)，A = floor(Y/100)）
JDE = JD_UT + ΔT/86400
T   = (JDE − 2451545.0)/36525
```

ΔT（Espenak & Meeus 2006）：

| 年份区间 | 公式（秒） |
|---|---|
| 1900–1920 | `−2.79 + 1.494119t − 0.0598939t² + 0.0061966t³ − 0.000197t⁴`，`t = y − 1900` |
| 1920–1941 | `21.20 + 0.84493t − 0.076100t² + 0.0020936t³`，`t = y − 1920` |
| 1941–1961 | `29.07 + 0.407t − t²/233 + t³/2547`，`t = y − 1950` |
| 1961–1986 | `45.45 + 1.067t − t²/260 − t³/718`，`t = y − 1975` |
| 1986–2005 | `63.86 + 0.3345t − 0.060374t² + 0.0017275t³ + 0.000651814t⁴ + 0.00002373599t⁵`，`t = y − 2000` |
| 2005–2050 | `62.92 + 0.32217t + 0.005589t²`，`t = y − 2000` |
| 2050–2150 | `−20 + 32((y−1820)/100)² − 0.5628(2150−y)` |
| > 2150 | `−20 + 32((y−1820)/100)²` |

### 1.2 太阳视位置

```text
L0 = 280.46646 + 36000.76983 T + 0.0003032 T²
M  = 357.52911 + 35999.05029 T − 0.0001537 T²
e  = 0.016708634 − 0.000042037 T − 0.0000001267 T²
C  = (1.914602 − 0.004817 T − 0.000014 T²) sin M
   + (0.019993 − 0.000101 T) sin 2M + 0.000289 sin 3M
λ_true = L0 + C
ν = M + C
R = 1.000001018 (1 − e²) / (1 + e cos ν)
λ_app = λ_true + Δψ − 20.4898″/R
```

### 1.3 章动（生效项）

```text
Ω  = 125.04452 − 1934.136261 T
L  = 280.4665 + 36000.7698 T      （太阳平黄经）
Lm = 218.3165 + 481267.8813 T     （月亮平黄经）

Δψ = (−17.20 sin Ω − 1.32 sin 2L − 0.23 sin 2Lm + 0.21 sin 2Ω)/3600
Δε = ( 9.20 cos Ω + 0.57 cos 2L + 0.10 cos 2Lm − 0.09 cos 2Ω)/3600
```

> Python 侧 docstring 写「IAU 1980 前 9 项」并计算了 M_sun / M_moon / F_moon / D_moon 四个角，但它们只被 `_ = (...)` 占位，未进入求和；JS 侧 `nutation()` 同样只有这 4 项。Meeus 表 22.A 的其余项需要补齐才能称「9 项」。

### 1.4 黄赤交角

```text
u = T/100
ε0 = 23°26′21.448″ + Σ c_i u^i / 3600
c = [−4680.93, −1.55, 1999.25, −51.38, −249.67, −39.05, 7.12, 27.87, 5.79, 2.45]
ε = ε0 + Δε
```

### 1.5 地平坐标

```text
α = atan2(cos ε sin λ, cos λ)
δ = asin(sin ε sin λ)
GMST = 280.46061837 + 360.98564736629 (JD − 2451545.0) + 0.000387933 T² − T³/38710000
GAST = GMST + Δψ cos ε
H = GAST + λ_obs − α     （归一化到 (−180, 180]）
cos z = sin φ sin δ + cos φ cos δ cos H
parallax = 8.794″ sin z  （太阳地平视差）
h_true = 90° − z − parallax
az = atan2(−sin H cos δ, cos φ sin δ − sin φ cos δ cos H)   （正北 0°，顺时针）
```

### 1.6 折射（Sæmundsson 1986）

```text
h = max(h_true, −0.5°)
R(h) = 1.02 / tan((h + 10.3/(h + 5.11))°) / 60
R'   = R × (P/1010) × 283/(273 + T)
若 h_true < −1°：R' = 0
h_app = h_true + R'
```

**不连续点**：真高度 −1° 处 R' 从 0.5535° 跳回 0。`solarEvents` 求的是视高度穿越 −0.833°，二分收敛到真高度 ≈ −1.0° 的跳变点。广州 2026-12-13：代码日落 09:43:32.988 UTC，真高度 −0.833° 穿越 09:42:45.225 UTC，差约 48 秒。

### 1.7 晨昏事件

阈值 `THRESHOLDS`：

| 名称 | 值 | 字段 |
|---|---|---|
| sunrise | −0.833° | `sunrise`（上升沿）、`sunset`（下降沿） |
| golden | +6.0° | `goldenHourStart`（上升沿）、`goldenHourEnd`（下降沿） |
| civil | −6.0° | `civilDawn` / `civilDusk` |
| nautical | −12.0° | `nauticalDawn` / `nauticalDusk` |
| astro | −18.0° | `astronomicalDawn` / `astronomicalDusk` |
| blueUpper | −4.0° | `blueHourStart`（下降沿）、`blueHourDawnEnd`（上升沿） |
| blueLower | −8.0° | `blueHourEnd`（下降沿）、`blueHourDawnStart`（上升沿） |

`findCrossing(start, end, threshold, lat, lon, rising, tolSec=1)`：10 分钟粗扫找变号区间，再二分到 1 秒容差。`start = 当地午夜 UTC − tz·3600s`，`end = start + 86400s`。极昼 `minE > −0.833°`、极夜 `maxE < −0.833°`，两者都返回 `sunrise = sunset = null`。`solarNoon` 用 5 分钟粗扫 + 三点抛物线插值。

### 1.8 受光云底高度

```text
litCloudBaseHeight(sunElevDeg, distanceKm):
  d = min(|distanceKm|, 0.999 R)
  h' = sunElevDeg + (d/R) × 180/π
  if h' >= 0: return 0
  return R × (1/cos|h'| − 1)
```

`R = 6371.0`。实测值（`distanceKm = 0`）：−1° → 0.97 km；−2° → 3.88 km；−3° → 8.74 km；−4° → 15.56 km；−6° → 35.09 km。

云层落入地影的太阳高度阈值（反解 `litCloudBaseHeight = z`）：低云底 1.5 km → −1.24°；低云顶 3.0 km → −1.76°；中云底 4.5 km → −2.15°；中云顶 7.0 km → −2.69°；高云底 9.0 km → −3.04°；高云顶 12.0 km → −3.51°。

---

## 2. 大气光学（`optics.js` / `optics/*.py`）

### 2.1 波长网格与标高

- `WAVELENGTHS`：380–780 nm，步长 5 nm，共 81 点。
- `TOP_KM = 100`，`P0_HPA = 1013.25`，`MOL_PER_DU = 2.687e16`。
- `SCALES = { air: 8.5, aerosol: 1.2, ozone: 22 }`；臭氧密度 `exp(−0.5·((z−22)/3)²)`。

### 2.2 光学厚度

```text
τ_R(λ) = (P/1013.25) × 0.0088 × λ^-4.05        （λ 单位 μm）
τ_a(λ) = AOD550 × 0.55^α × λ^-α               （α 缺省 1.3）
τ_O3(λ) = σ_O3(λ) × ozoneDu × 2.687e16
```

实测（AOD 0.2、α 1.3、300 DU、海平面）：

| λ nm | τ_R | τ_a | τ_O3 |
|---|---|---|---|
| 450 | 0.22334 | 0.25961 | 0.00314 |
| 550 | 0.09909 | 0.20000 | 0.02426 |
| 650 | 0.05037 | 0.16096 | 0.01757 |
| 750 | 0.02822 | 0.13364 | 0 |

Chappuis 截面表 380–720 nm 线性插值，峰值 575 nm（4.83e−21）与 603 nm（5.23e−21）；410–690 nm 积分 `6.1989e−19 cm²·molecule⁻¹·nm`，相对 Serdyuchenko 2014 的 6.22e−19 偏差 −0.34%。

### 2.3 空气质量（Kasten & Young 1989）

```text
AM(θz) = 1 / (cos θz + 0.50572 × (96.07995 − θz)^−1.6364)
```

θz = 0° → 0.9997；60° → 1.994；80° → 5.586；89° → 26.31；90° → 37.92。

### 2.4 压力高度公式

```text
pressureAtElevationHpa(E) = 1013.25 × exp(−E / 8400)
```

0 m → 1013.25；1000 m → 899.5；3650 m → 656.2 hPa。JS 侧 `deriveSite` 目前直接传 `surface_pressure`，未在缺测时调用此公式。

### 2.5 色度学

- Planck 5778 K，归一化到 550 nm = 1。
- CIE 1931 2° 配色函数：Wyman/Sloan/Shirley (2013) 解析拟合，`x̄` 3 瓣、`ȳ` 2 瓣、`z̄` 2 瓣。
- 积分 380–780 nm 步长 5 nm：`∫ȳ dλ = 106.945`（标准聚合值 106.86，差 0.08%）。
- XYZ → sRGB 矩阵：`3.2404542, −1.5371385, −0.4985314` / `−0.9692660, 1.8760108, 0.0415560` / `0.0556434, −0.2040259, 1.0572252`。
- sRGB 传递函数：`c ≤ 0.0031308 → 12.92c`，否则 `1.055c^(1/2.4) − 0.055`。
- **归一化**：`peak = max(lin)`，`v = clip(lin/peak, 0, 1)` 后再 gamma；Hex 只保留色相与饱和度，不保留亮度。

### 2.6 单次散射

```text
L(λ) = E☉(λ) ∫ [β_R P_R(Θ) + β_a P_a(Θ)] T_sun(s,λ) T_view(s,λ) ds
```

- `P_R(Θ) = 3/4 (1 + cos²Θ)`；`P_a(Θ) = (1−g²)/(4π (1+g²−2g cosΘ)^1.5)`，g = 0.7。
- `cosΘ = −(cos(90°−h) cos θv + sin(90°−h) sin θv cos Δφ)`。
- 路径 0.05–900 km 对数步长，`nSteps = 120`，`maxPathKm = 900`；`z > 100 km` 停。
- 路径点太阳高度：`h_local = asin(sin h cos(arc) + cos h sin(arc) cos Δφ)`，`arc = s/R`。
- `sunPathOD(z, h_local, τ_R, τ_a, τ_O3)`：60 个对数步长，上限 4000 km；地影内返回 null。
- `earthShadowDistance(heightKm, sunElevDeg)`：

```text
r = R + h
ψ = 90° − h_sun
disc = r² cos²ψ − (r² − R²)
if disc < 0: Infinity
d = −r cosψ + sqrt(disc)   （取正根最小）
```

- 实测（AOD 0.15、α 1.3、300 DU，视线仰角 45°、方位差 180°）：太阳高度 −2° → `#f9fffe`、litFrom 4.20 km；−4° → `#edf6ff`、18.29 km；−6° → `#eff8ff`、44.99 km。臭氧 0 DU 时对应 `#fff6e0` / `#fff3e1` / `#ffefd7`。

### 2.7 云光颜色

```text
cloudLightColor(atm, cloudHeightKm, sunElevDeg):
  tauSun(λ) = 阳光从 cloudHeightKm 沿太阳方向到大气顶的光学厚度（地影内返回黑）
  spectrum(λ) = planck(λ, 5778K) × exp(−tauSun(λ))
  return spectrumToRGB(spectrum)
```

实测（AOD 0.15、α 1.3、300 DU）：低云 1.5 km 在 0° → `#ff5f00`，−1° → `#ff0000`，−1.5° → 黑；中云 4.5 km 在 0° → `#ff9a00`，−2° → `#ff0000`，−2.5° → 黑；高云 9 km 在 0° → `#ffbe56`，−2° → `#ff7900`，−3° → `#ff0000`，−4° → 黑；12 km 在 0° → `#ffcf7f`，−3° → `#ff5200`，−4° → 黑。

---

## 3. 光路与评分（`raymarch.js` / `physics/raymarch.py`）

### 3.1 常量表

| 常量 | 值 | 含义 |
|---|---|---|
| `CLOUD_BASE_KM` | low 1.5 / mid 4.5 / high 9.0 | 云底 |
| `CLOUD_TOP_KM` | low 3.0 / mid 7.0 / high 12.0 | 云顶 |
| `CANVAS_QUALITY` | low 0.0 / mid 0.85 / high 1.0 | 画布质量权重 |
| `CLOUD_EXTINCTION` | low 2.4 / mid 1.4 / high 0.6 | 每 100% 云量每 km 消光 |
| `LOCAL_CANVAS_MAX_KM` / `UPSTREAM_MIN_KM` | 85 | 本地 / 上游分界 |
| `CLEAR_SKY_CANVAS_THRESHOLD` | 0.08 | 晴空阈值 |
| `CLEAR_SKY_SCORE_CAP` | 15.0 | 晴空得分上限 |
| `CANVAS_OPTIMAL_LO` / `HI` | 0.40 / 0.60 | 画布最优区间 |
| `CANVAS_OVERLOAD_SLOPE` / `FLOOR` | 1.25 / 0.10 | 过载斜率与下限 |
| `MID_ONLY_CANVAS_CAP` | 0.78 | 高云 < 15% 时中云画布上限 |
| `HIGH_CLOUD_PRESENT` | 0.15 | 高云存在阈值 |
| `LOW_CLOUD_ATTENUATION` | 0.6 | 低云视线遮挡系数 |
| `LOW_CLOUD_OCCLUSION_THRESHOLD` | 0.65 | 低云严厉衰减阈值 |
| `BLOCKED_TRANSMITTANCE` | 0.35 | 被挡死阈值 |
| `BLOCKED_UPSTREAM_MIN_DROP` | 0.25 | 上游云墙判定跌幅 |
| `OVERCAST_LOCAL_THRESHOLD` | 0.5 | 本地阴天阈值 |
| `PRECIP_EXTINCTION` | 1.2 | 降水消光系数 |
| `AOD_CLEAN_BASELINE` / `AOD_SCORE_PENALTY` | 0.15 / 1.4 | AOD 基线与系数 |
| `TERRAIN_WINDOW_PENALTY` / `FLOOR` | 0.10 / 0.45 | 地形窗口扣分与下限 |
| `HORIZON_ALPHA_MAX_DEG` | 3.0 | 地形角夹取 |
| `PEAK_MAX_SUN_ELEV_DEG` / `PEAK_SWEET_SPOT_DEG` | 0.5 / −1.0 | 峰值筛选 |
| `PRESSURE_SCALE_HEIGHT_M` | 8400 | 气压标高 |
| `REFRACTION_FACTOR` | 1.17 | 等效地球半径系数 |
| `EARTH_RADIUS_KM` | 6371.0 | 地球半径 |

### 3.2 光路采样与球面光束高度

`RAY_DISTANCES_KM = [0, 35, 85, 150, 225, 310, 395]`（7 点）。`TERRAIN_DISTANCES_KM = [0.5, 1.5, 3, 5, 8, 12, 17, 23, 30, 40, 50]`（11 点）。远点由 `destinationPoint(lat, lon, az, d)` 反算（球面大圆终点），`deriveSite` 用接口返回坐标重算 `haversineKm` 后按距离排序。

光束高度使用球面切线公式，不做平面近似。观测点太阳高度角 `h`、地形遮挡仰角 `α`、沿太阳方位距离 `d`：

```text
α' = clamp(α, -HORIZON_ALPHA_MAX_DEG, +HORIZON_ALPHA_MAX_DEG)   HORIZON_ALPHA_MAX_DEG = 3.0°
d' = min(max(d, 0), 0.999 R)                                  R = 6371.0 km
h' = (h - α') + (d' / R) · (180° / π)
rayHeightKm(h, d, α) = 0                                     当 h' ≥ 0
                     = R · (1 / cos|h'| - 1)                 当 h' < 0
```

`σ = 1.17` 的等效地球半径只用于地形俯角与高程投影，云层光束高度保持 `R = 6371.0 km` 与云底/云顶高度同在海平面坐标系；`h' ≥ 0` 时地面已受阳光直射，返回 0 表示不再有云层遮挡。地形仰角 `α > 0` 等效于把太阳高度角降低 `α`，高处观测的负俯角 `α < 0` 则延迟光束离开低空。

### 3.3 单段透射率

```text
cloudTau(f, base, top, rayH, k) =
    0                               if f ≤ 0 或 rayH < base 或 rayH > top
    k · f · (top − base)            否则

tau = cloudTau(low, 1.5, 3.0, rayH, 2.4)
    + cloudTau(mid, 4.5, 7.0, rayH, 1.4)
    + cloudTau(high, 9.0, 12.0, rayH, 0.6)
    + 1.2 · precip · max(0, 1 − rayH/7)    若 precip > 0 且 rayH < 7

T = exp(−tau)
```

### 3.4 主积分 `raymarch`

```text
points 按 distanceKm 升序 → 每点：
  h = rayHeightKm(sunElev - alpha, d, 0)   # 等价于 3.2 节公式，alpha 先夹到 ±3°
  segT = segmentTransmittance(low, mid, high, precip, h)
  t *= segT；记录 segments[i] = {distanceKm, rayHeightKm, transmittance, cloudLow, cloudMid, cloudHigh, precip}

本地画布：d ≤ 85 的点求 low/mid/high 均值
  canvas = canvasQuality(mid, high)
  isClearSky = (mid + high) < 0.08
  occlusion = 1 − 0.6·low；low > 0.65 时再 max(0.15, occlusion − (low−0.65)·2.5)

blockedReason：
  上游：d > 85 的段中 drop = prevT − T_i 最大且 ≥ 0.25 → blocked_upstream，blockingDistanceKm 取该段
  本地：本地段最后一段累计透射率 < 0.5 → overcast_local
```

`canvasQuality(mid, high)`：

```text
raw = high·1.0 + mid·0.85
raw ≤ 0            → 0
raw < 0.40         → raw/0.40
0.40 ≤ raw ≤ 0.60  → 1.0
raw > 0.60         → max(0.10, 1 − (raw − 0.60)·1.25)
high < 0.15        → min(q, 0.78)
```

### 3.5 评分 `raymarchScore`

```text
isClearSky → min(15.0, T·15.0)

transTerm = (T/0.35)^1.5 · 0.35              若 T < 0.35
          = 0.35 + (T − 0.35)/0.65 · 0.65     否则
transparency = 1 / (1 + 1.4·max(0, AOD − 0.15))
terrainWindow = max(0.45, 1 − 0.10·max(0, alpha))
score = 100 · canvas · transTerm · occlusion · transparency · terrainWindow
```

夹具 8 场景（parity 实测）：

| 场景 | T | canvas | occlusion | score | blockType |
|---|---|---|---|---|---|
| perfect-high-cloud | 0.8353 | 0.879 | 0.970 | 71.25 | — |
| upstream-low-cloud-wall | 0.0345 | 0.853 | 0.925 | 0.86 | blocked_upstream |
| local-overcast | 0.0130 | 0.419 | 0.150 | 0.02 | overcast_local |
| clear-sky-no-canvas | 1.0000 | 0.164 | 1.000 | 15.00 | — |
| heavy-haze | 0.6977 | 0.899 | 0.936 | 30.74 | — |
| mountain-occlusion | 0.4907 | 0.879 | 0.970 | 29.30 | blocked_upstream |
| high-plateau | 1.0000 | 0.966 | 0.964 | 93.17 | — |

### 3.6 主力云层与配色

`dominantLayer(result, sunElev)`：晴空 → `clear_twilight`；`blocked_upstream` → 同名；`overcast_local` → 同名；否则看 `litBase = rayHeightKm(sunElev, 0, alpha)`：≤ 0 取首点云量最大层；≥ 12 → `clear_twilight`；≥ 9 → `high`；≥ 4.5 → `mid`；≥ 1.5 → `low`；否则 `low`。

`glowColorHex(layer, intensity, aod550)`：

```text
BASE = { high:[214,96,140], mid:[255,122,48], low:[255,148,66],
         clear_twilight:[150,120,180], overcast_local:[120,126,138], blocked_upstream:[90,96,110] }
haze = min(1, aod/1.5)
c = base·(1 − haze·0.55) + [140,140,145]·haze·0.55
k = 0.35 + 0.65·intensity
rgb = c·k
```

### 3.7 时间轴 `buildTimeline` / `summarizeTimeline`

- `k = −40…+40`，`stepMinutes = 3` → ±120 分钟；只保留太阳高度 `[−6°, +3°]` 的帧；每帧重新 `raymarch` + `dominantLayer` + `raymarchScore`。
- `summarizeTimeline`：只在太阳高度 ≤ +0.5° 的帧里找峰值；并列时取最接近 −1.0° 的帧；最佳窗口 = `intensity ≥ 0.7·peak` 的首尾；`layerPeaks` 每层取最强帧。

---

## 4. 单主源评估与数据可信度（`scoring.js`）

### 4.1 单主数据源

界面只评估一个预报源：Open-Meteo 的 `ecmwf_ifs025`。主源请求失败、超时、限流或缺字段时，才单独请求备用源 `gfs_seamless`，整个站点 bundle 记录 `sourceModel / isBackup / primaryFailure`。不在两个源之间做加权平均，也不把备用源数值混入主源结果。

`buildConsensus()` 仅保留给旧研究脚本与 Python/JS 对拍，网页渲染不调用。旧权重 `{ ecmwf_ifs025: 0.45, icon_seamless: 0.30, gfs_seamless: 0.25 }` 不再进入产品结果。

### 4.2 观赏指数（0–100 启发式）

观赏指数由 `core/raymarch.js` 的 `raymarchScore()` 给出：把 400 km 光路上 7 个采样点的低/中/高云与光路透射率合成为 0–100 的整数。它衡量“云和光配合得好不好”，没有用历史照片做过统计校准，不解释为出现概率。旧的 `blendScore` 权重平均只保留在研究代码中。

`verdictSingle(score, confidence, isClear, blocked)` 按以下顺序给出结论：

| 条件 | 结论 |
|---|---|
| `score === null` | 数据不足，无法判断 |
| `isClear` | 晴空微霞，缺少成片的受光云层 |
| `score ≥ 75` | 值得蹲守，云和光都配合 |
| `score ≥ 55` | 值得去看看 |
| `score ≥ 35 && blocked` | 云层挡了一部分，有缝隙可以碰碰运气 |
| `score ≥ 35` | 一般，顺路可以看，专程跑要斟酌 |
| `score ≥ 20 && blocked` | 红光被挡了大半，不建议专程跑，顺路看一眼就行 |
| `score ≥ 20` | 机会不大，只有很窄的窗口 |
| 其他 | 条件很差，不建议专程前往 |

晴空判定：当前源 `isClearSky` 为真时 `isClear = true`、`skyType = '晴空微霞 / 维纳斯带'`，指数封顶 `min(score, 15)`。

### 4.3 数据可信度 `evaluateDataConfidence(opts)`

数据可信度从 100 分起扣，只依据可核查的数据状态，不冒充预测准确率：

| 条件 | 扣分 | 界面说明 |
|---|---|---|
| 光路云量缺测（`cloudCoverage < 0.999` 或 `missingPoints > 0`） | `min(45, max(12, miss × 15))` | 有 N 个光路点云量缺测，已按满云保守估计 |
| AOD 不是来自 CAMS（`aodSource !== 'cams'`） | 15 | 气溶胶数据缺测，当前按典型 AOD 0.15 估算 |
| 地形高程缺测 | 10 | 地形高程缺测，地平线遮挡按平地估算 |
| 使用备用源 GFS | 20 | ECMWF 主数据源不可用，本结果全部来自备用 GFS |
| 预报提前 `> 42 h` / `> 24 h` / `> 12 h` | 25 / 15 / 6 | 预报提前约 N 小时 |

扣分夹在 0–100。阈值：`≥ 95` 为 `high`（数据完整），`≥ 70` 为 `medium`（数据一般），其余为 `low`（数据有限 / 数据不足）。`confidenceReasons` 列出所有触发的降级原因，页面在置信度标签的 `title` 与数据区展示。

### 4.4 diagnosis 优先级

`buildAssessment(outcome, opts)` 按顺序检查，最多保留 4 条：

1. 挡光（`blockedReason`，来自光路透射率最低与被遮云层）
2. 地形（`terrainAlphaDeg ≥ 1.0°` 报东/西侧、距离与提前/推迟分钟；`0.05–1.0°` 报轻微遮挡）
3. 雾霾（`fogRisk && visibilityM < 3000`）
4. 缺测与降级（`confidenceReasons`：云量缺测、AOD 估算、地形缺测、备用源、提前时效）
5. 万里无云（晴空且本地中高云 < 8%）
6. 兜底说明（当地可受光云量与光路透射率）

`sunriseAdvanceMinutes(alpha, lat, az)`：`rate = 0.25·cos(lat)·|sin(az)|`，`minutes = alpha / rate`。实测：3° / 30.5728°N / 242.8° → 15.67 min；1° / 23.1065°N / 245.152° → 4.79 min；2° / 60°N / 270° → 16.00 min。

---

## 5. 数据层（`services/*.js`）

### 5.1 请求

单个站点先只请求主源 ECMWF（观测点 1 次 + 光路远点 1 次），再并行请求地形与 AOD；主源失败才额外发起 GFS 的 2 次请求。旧版多模型并发 6 个预报请求的实现只保留在离线研究代码中，网页首屏不再调用。

| 请求 | 端点 | 数量 | 关键参数 |
|---|---|---|---|
| 观测点 | `api.open-meteo.com/v1/forecast` | 1（主源失败时 +1） | `timezone=auto`, `forecast_days=3`, `current=temperature_2m,relative_humidity_2m,wind_speed_10m`, 10 个 hourly 变量，`models=ecmwf_ifs025`（备用 `gfs_seamless`） |
| 光路远点 | 同上（多坐标） | 1（主源失败时 +1） | 2 个方位 × 6 个远点 = 12 个坐标，`timezone=GMT`, `forecast_days=3`, `cloud_cover_low/mid/high` 与 `precipitation`, `models=<同源>` |
| 地形 | `api.open-meteo.com/v1/elevation` | 1 | 观测点 + 2 个方位 × 11 个地形点 = 23 个坐标（Copernicus DEM GLO-90，约 90 m） |
| AOD | `air-quality-api.open-meteo.com/v1/air-quality` | 1 | `timezone=GMT`, `forecast_days=3`, `aerosol_optical_depth,pm2_5,european_aqi,us_aqi`（CAMS 全球约 0.4° / 45 km） |

超时：普通 10 s，单源预报 7 s，AOD 最长 5 s，Capabilities 25 s，Nominatim 3.5 s，Photon 5 s；429 退避 1.5 s 重试一次。主源失败后独立请求备用源，两源都失败才抛错，错误文案写“主数据源 ECMWF 与备用 GFS 都没有返回可用数据”。`AOD_FIRST_PAINT_MS = 1200`，AOD 未返回时先按典型值 0.15 出分并标 `aodPending`，到位后通过 `applyRebuilt()` 静默重算并 toast 提示。缓存 TTL 20 分钟，SWR 最长旧缓存 24 小时，localStorage 最多 5 条，key `afterglow.site-cache.v4`（bundle 带 IANA 时区 `timezone` 与 `utcOffsetHours`）；命中旧缓存时返回 `refreshPromise`，界面在后台拉取新数据后自动替换。手动刷新通过 `loadSite({ soft: true, force: true })` 跳过缓存并保留当前面板，失败时保留旧结果并提示。

### 5.2 时区索引

- 观测点：`localStamp = formatLocal(whenUtc + utcOffsetHours)` → `site.hourly.time.indexOf(localStamp)`。
- 光路点 / AOD：`gmtStamp = whenUtc.toISOString().slice(0,13) + ':00'` → `indexOf`。
- 当前微气候：`nowIndex` 按地点时区取湿度/能见度；AQI/PM2.5 用 `gmtNowKey`。

### 5.3 `deriveSite` 字段

返回 `{latitude, longitude, utcOffsetHours, timeIndex, elevationM, originElevationM, horizonDeg, dipDeg, blockingDistanceKm, aod, aodSource, aodPending, pressureHpa, climate, modelPoints, warnings, fromCache, sourceModel, sourceLabel, sourceShortLabel, sourceResolution, isBackup, primaryFailure, terrainAvailable, dataQuality, fetchedAt, refreshPromise}`。

`dataQuality` 包含 `{cloudCoverage, missingPoints, totalPoints, aodAvailable, terrainAvailable, isBackup}`；`modelPoints` 只含当前数据源的点位。能见度优先用模型自身 `visibility`，缺失时由 `visibilityFromAod(aod, rh)` 估算并记录 `visibilitySource`。AOD 未到或缺失时 `warnings` 明示按典型值 0.15 估算。

### 5.4 地形与俯角

```text
dipAngleDeg(E) = −acos(R_eff/(R_eff + E))，R_eff = 6371×1000×1.17
drop = d²/(2 R_eff)
alpha = atan2(e − E0 − drop, d)
horizonDeg = max(dipDeg, max_i alpha_i)
```

`visibilityFromAod(aod, rh)`：`H = 1 + 1.8·max(0, rh − 0.4)`；`β_a = aod/H`；`β_R = 0.0116`；`V = 3.912/(β_a + β_R)`，夹 0.2–80 km。

### 5.5 四时段

`SLOTS = todaySunrise / todaySunset / tomorrowSunrise / tomorrowSunset`。`fetchAllSlots`：粗估时区 → 两个方位角（缺省 `[115, 245]`）→ 一次 `fetchSiteBundle` → 真实时区重算四时段 → 各取圆周差最小的采样方位角 → `deriveSite`。`deriveAllSlots` 只对当前 `sourceModel` 跑 `raymarch` 与 `buildAssessment`，并记录 `nowMs`、`leadHours = (slotTime − nowMs)/3600000`。

---

## 6. 地图、天色与星空

- **地图引擎**：MapLibre GL JS 6.22.0 本地托管于 `web/vendor/maplibre/`（`maplibre-gl.mjs` + `maplibre-gl-worker.mjs` + CSS），不依赖外部 CDN；`setProjection({type:'globe'})`，初始中心 `[105, 20]`、zoom 1.6，`minZoom 0.5`、`maxZoom 18`，俯仰上限 52°。地图左下角提供放大、缩小、全屏三个按钮；`--panel-inset` 随面板折叠/展开同步更新控件位置。
- **底图**：Esri World Imagery 卫星影像 `maxzoom 18`；OpenFreeMap 矢量地名/边界；中文名优先 `name:zh`，按 `/`、`;`、`·` 取首段并用内置对照表补译，过滤 `maritime=1` 海上边界。底图风格支持 `satellite / dark / terrain`，只改影像瓦片与栅格调色。
- **大气边缘**：`setSky` 的 `sky-color` 透明（`rgba(6,11,24,0)`），`horizon-color` 浅色 `rgba(126,178,245,0.20)` / 深色 `rgba(92,154,255,0.26)`，`fog-color` 0.04–0.05，`atmosphere-blend` 随 zoom `0→0.15, 4→0.07, 7→0.02, 9→0`，不把背景星空遮成暗色黑圈。
- **昼夜明暗**：`web/js/map/night-overlay.js` 在 1024×512 等距柱状 Canvas 上逐像素计算 `sin h = sin φ sin δ + cos φ cos δ cos(λ − λ_s)`，用 2048 档太阳高度角 LUT 生成带民用暮光暖带与紫带的连续夜半球，作为 MapLibre `type:'canvas'` 的全球 CanvasSource 叠加，直射点变化超过 0.002° 时重绘（`play()` 触发上传，80 ms 后 `pause()`），无瓦片协议、无 15 分钟定时器。
- **射线**：`setRay(lat, lon, az, 400)` 沿大圆生成 64 段折线，`RAY_MIN_ZOOM = 9`，线 `#FF8A3D`，虚线 `[2,2]`。
- **卫星云图**：GIBS WMTS Band 13 Clean Infrared，Himawari-9 / GOES-East / GOES-West 按经度择一，`z ≤ 6`、`latLimit = 76°`、默认透明度 0.62；Capabilities 缓存 30 分钟，成像时刻生成最近 2 小时 5 帧（30 分钟步长），每 900 ms 循环播放；透明度滑块范围 20%–100%，同时作用于栅格层与欧洲/非洲 Open-Meteo 5×5 云量格点兜底层。欧洲与非洲无静止卫星层时显示明确说明，不请求空瓦片。
- **连续天色**：`tintAt(h, surface)` 在 8 个锚点（`h = -18, -12, -6, -3, 0, 4, 10, 30`）上对 `accent / bgStart / bgEnd / glow` 各通道做单调三次 Hermite（PCHIP）插值，写出 `--tint-accent / --tint-bg-start / --tint-bg-end / --tint-glow` 四个 CSS 注册变量；`--accent / --glow / --accent-soft` 为别名，由 `tint.css` 的 `@property` 过渡负责平滑。
- **主题**：`theme.js` 的 `skyMode` 有 `auto / light / dark` 三档，`auto` 用 `matchMedia('(prefers-color-scheme: dark)')` 跟随系统并在 `change` 时切换；手动选择写入 localStorage 并优先于系统。浅色模式写 `data-surface="light"`，地图与面板使用中性冷白，不叠粉色；深色模式 `data-surface="dark"` 保持深空背景。地图 Canvas 强制深空兜底，避免浅色出现灰白“蛋壳底”。`controller.js` 的 `setSurface()` 在地图上按表面切换栅格调色/边界对比度。
- **WebGL 星空**：固定种子程序化星表 5600 颗（星等累积分布 `N(<m) ∝ 10^(0.5m)`）、约 1.8 万银河微粒、3000 银心暖光粒子与 4000 暗尘粒子；片元着色器再用视线基向量计算银道面（北银极 J2000）的宽冷银河带、银心暖亮与双层暗尘带。顶点着色器用银道坐标旋转矩阵与 MapLibre 真实相机经纬度、缩放、俯仰、方位、垂直 FOV、主点 `centerPx()` 做球面透视投影，逐帧跟随拖动/缩放，无等距方位鱼眼、无松手重建。`zoom ≥ 10` 或浅色主题隐藏星空与流星并停止渲染。
- **流星**：`web/js/map/meteor.js` 独立 2D Canvas，仅深色 3D 模式启用；每 2–4 秒随机一轮，72% 为 1–2 颗、19% 为 3–5 颗、7.5% 为 6–10 颗、1.5% 为 11–18 颗，随机起点、方向、长度与寿命，空闲时清空画布并停止 rAF。
- **月球**：Meeus 第 47 章截断级数（表 47.A/47.B 各前 60 项 + A1/A2/A3 附加项）；`elongation = acos(cos β cos Δλ)`，`illumination = (1 − cos elongation)/2`，`phase = elongation/360`；视差 `asin(R/d)`；折射 Sæmundsson；亮面朝向太阳屏幕方向，终结线椭圆半轴 `R·|cos elongation|`。

---

## 7. 旧单点模型（`scoring/model.py`）

6 因子加权几何平均：

```text
score = 100 × exp(Σ w_i ln(max(f_i, 1e-4)))
```

| 因子 | 权重 | 打分 |
|---|---|---|
| 受光画布 | 0.30 | `_sat(canvas, 0.55)`，过 0.55 后 `max(0.55, 1 − (c−0.55)·0.9)` |
| 光路通透 | 0.22 | `horizon_clear^1.5 · (1 − 0.6·blocking)` |
| 大气透明度 | 0.20 | `0.65·aod_score + 0.35·vis_score` |
| 降水 | 0.10 | `max(0, 1 − 1.6·prob − 0.5·min(mm, 2))` |
| 地面湿度 | 0.08 | 梯形 0.15 / 0.35–0.65 / 0.92 |
| 天气型 | 0.10 | `0.55·ramp(Δp, −2, 6) + 0.45·band(rh700, 0.30, 0.55, 0.90, 1.0)` |

鲜艳度：`lit.vividness × (0.45 + 0.55·transparency.score)`；`clouds/geometry.py` 给出 `vividness` 的完整实现。该模型用于 Python 侧 `vividness / glow_color / grade`，前端综合分由 `core/raymarch.js` + `core/scoring.js` 计算。

---

## 8. 复现命令

```bash
python scripts/validate_astro.py
node tests/parity/run_js.mjs parity-js.json
python tests/parity/run_py.py parity-js.json
node tests/parity/entry_alignment.mjs
node scripts/stamp_assets.mjs --check
node tests/unit_assessment.mjs
cd tests && npm test
```

2026-12-17 实测：天文自检 23 项全过、Python/JS 对拍 1021 项全过、入口对齐 28 项全过、单源评估与可信度单测 9 项全过、资源版本戳校验通过。
