"""综合评分：把物理量与论文结论合成一个可解释的霞光预报。

模型结构
--------
本模型是**物理驱动 + 经验修正**的混合结构，分三层：

1. **几何与辐射层**（物理，无自由参数）
   :mod:`afterglow.clouds.geometry` 的射线投射给出受光画布量、遮挡链与
   到达云底的阳光颜色；:mod:`afterglow.optics.scattering` 的单次散射给出
   天空基色。这一层不需要调参，因为它是算出来的。

2. **因子层**（每条都有文献出处）
   =========================  ==========  ============================
   因子                       方向        出处
   =========================  ==========  ============================
   画布（中高云受光量）        ↑          中国气象局；ChromaSky Factor A
   光路通透（太阳侧低云）      ↑          中国气象局；ChromaSky Factor B
   大气透明度（能见度/AOD）    ↑          Lin et al. 2026 JAMC
   降水                        ↓          Lin et al. 2026；ChromaSky
   地面湿度                    适中最好    Pierson (Stanford)
   天气型（地面高压+高空湿）   ↑          北京气象局业务模型
   =========================  ==========  ============================

刻意不做的事
------------
* **不用"高云越多越好"的线性规则**。高云是画布，但超过 60% 后云层互相
  遮挡，紫外线穿不透反而变灰。画布因子用带上限的饱和曲线。
* **不用编造的文献**。网上流传的 "Henriksson et al. 2019" 与
  "Chen et al. 2022 (Atmospheric Environment)" 查不到任何出处，本模型不引用。
* **不假装准确率**。Lin et al. 2026 的 RF+LightGBM 模型在单站有实测验证，
  本模型没有做本地观测标定，分数只应作为**相对排序**参考。
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime

import numpy as np

from ..astro.solar import SolarEvents, solar_position
from ..clouds.geometry import CloudField, LitCloud, cloud_light_and_vividness
from ..optics.atmosphere import Atmosphere
from ..optics.color import RGB

__all__ = [
    "Conditions",
    "Factor",
    "GlowForecast",
    "VIVIDNESS_GRADES",
    "score_conditions",
    "grade_vividness",
    "photography_advice",
]


#: SunsetBot 的鲜艳度分级（业界通用标尺，便于横向比较）。
VIVIDNESS_GRADES = [
    (0.001, "微微烧", "几乎看不出来"),
    (0.05, "小烧", "大气很通透时才勉强能看"),
    (0.2, "小到中烧", "有一定色彩，不算惊艳"),
    (0.4, "中等烧", "比较值得出门"),
    (0.6, "中到大烧", "值得专程去拍"),
    (0.8, "大烧（有瑕疵）", "云量不满、大气偏污或持续时间偏短"),
    (1.0, "典型大烧", "色彩饱满、范围广"),
    (1.5, "优质大烧", "范围广、云量大、颜色明亮、持续时间长"),
    (2.0, "世纪大烧", "接近满云量、颜色极其鲜艳、持续时间长"),
]


def grade_vividness(vividness: float) -> tuple[str, str]:
    """把鲜艳度映射到 SunsetBot 分级。"""
    label, desc = "无", "没有可看的霞光"
    for threshold, lab, d in VIVIDNESS_GRADES:
        if vividness >= threshold:
            label, desc = lab, d
    return label, desc


@dataclass
class Conditions:
    """一次预报所需的全部输入。

    Attributes
    ----------
    latitude, longitude : float
        观测点经纬度。
    when : datetime
        事件时刻（UTC），通常是日出或日落时刻。
    cloud_low, cloud_mid, cloud_high : float
        三层云量（0~1 或百分数）。
    aod_550 : float
        550 nm 气溶胶光学厚度。
    visibility_km : float
        地面能见度（km）。
    humidity : float
        相对湿度（0~1）。
    precipitation_prob : float
        降水概率（0~1）。
    precipitation_mm : float
        降水量（mm/h）。
    pressure_hpa : float
        地面气压（hPa）。
    pressure_anomaly_hpa : float
        地面气压距平（hPa）。正距平对应地面高压控制。
    rh_700 : float | None
        700 hPa 相对湿度（0~1）。北京气象局模型的高湿区判据。
    angstrom : float
        气溶胶波长指数。
    ozone_du : float
        臭氧柱量（DU）。
    wind_speed_ms : float
        地面风速（m/s）。
    """

    latitude: float
    longitude: float
    when: datetime
    cloud_low: float
    cloud_mid: float
    cloud_high: float
    aod_550: float = 0.15
    visibility_km: float = 20.0
    humidity: float = 0.6
    precipitation_prob: float = 0.0
    precipitation_mm: float = 0.0
    pressure_hpa: float = 1013.25
    pressure_anomaly_hpa: float = 0.0
    rh_700: float | None = None
    angstrom: float = 1.3
    ozone_du: float = 300.0
    wind_speed_ms: float = 3.0


@dataclass
class Factor:
    """评分中的单个因子。"""

    key: str
    name: str
    value: float          # 原始值
    score: float          # 0~1 的得分
    weight: float         # 权重
    direction: str        # "↑" 越高越好 / "↓" 越低越好 / "∩" 适中最好
    detail: str
    source: str           # 文献出处

    @property
    def contribution(self) -> float:
        return self.score * self.weight


@dataclass
class GlowForecast:
    """一次霞光预报的完整结果。"""

    when: datetime
    latitude: float
    longitude: float
    kind: str                      # "sunset" / "sunrise"
    sun_elevation_deg: float
    sun_azimuth_deg: float
    score: float                   # 0~100
    vividness: float               # 0~2.5+
    grade: str
    grade_desc: str
    glow_color: RGB                # 霞光主色
    sky_color: RGB                 # 天空基色
    factors: list[Factor]
    lit: LitCloud
    atmosphere: Atmosphere
    events: SolarEvents | None = None
    golden_window: tuple[datetime, datetime] | None = None
    advice: list[str] = field(default_factory=list)
    caveats: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "when": self.when.isoformat() + "Z",
            "latitude": round(self.latitude, 4),
            "longitude": round(self.longitude, 4),
            "kind": self.kind,
            "sun_elevation_deg": round(self.sun_elevation_deg, 2),
            "sun_azimuth_deg": round(self.sun_azimuth_deg, 1),
            "score": round(self.score, 1),
            "vividness": round(self.vividness, 3),
            "grade": self.grade,
            "grade_desc": self.grade_desc,
            "glow_color": self.glow_color.hex,
            "sky_color": self.sky_color.hex,
            "factors": [
                {
                    "key": f.key, "name": f.name, "value": round(f.value, 3),
                    "score": round(f.score, 3), "weight": f.weight,
                    "direction": f.direction, "detail": f.detail, "source": f.source,
                }
                for f in self.factors
            ],
            "golden_window": (
                [self.golden_window[0].isoformat() + "Z", self.golden_window[1].isoformat() + "Z"]
                if self.golden_window else None
            ),
            "advice": self.advice,
            "caveats": self.caveats,
            "atmosphere": self.atmosphere.describe(),
            "diagnostics": self.lit.diagnostics,
        }


# ---------------------------------------------------------------------------
# 因子打分函数（全部映射到 0~1）
# ---------------------------------------------------------------------------

def _sat(x: float, knee: float, plateau: float = 1.0) -> float:
    """饱和曲线：x 从 0 到 knee 线性升到 plateau，之后保持 plateau。"""
    if x <= 0:
        return 0.0
    if x >= knee:
        return plateau
    return x / knee * plateau


def _ramp(x: float, lo: float, hi: float) -> float:
    """线性斜坡：x <= lo 为 0，x >= hi 为 1，中间线性。"""
    if x <= lo:
        return 0.0
    if x >= hi:
        return 1.0
    return (x - lo) / (hi - lo)


def _band(x: float, lo: float, opt_lo: float, opt_hi: float, hi: float) -> float:
    """梯形隶属度：lo~opt_lo 上升，opt_lo~opt_hi 为 1，opt_hi~hi 下降。"""
    if x <= lo or x >= hi:
        return 0.0
    if x < opt_lo:
        return (x - lo) / (opt_lo - lo)
    if x <= opt_hi:
        return 1.0
    return (hi - x) / (hi - opt_hi)


def _factor_canvas(canvas: float) -> Factor:
    """画布因子：中高云受光量。

    带上限的饱和曲线 —— 云太少没东西染，太多互相遮挡反而发灰。
    """
    s = _sat(canvas, 0.55)
    if canvas > 0.55:
        # 超过 0.55 后缓慢回落，模拟云层过厚时紫外线穿不透
        s = max(0.55, 1.0 - (canvas - 0.55) * 0.9)
    return Factor(
        key="canvas", name="受光画布", value=canvas, score=s, weight=0.30,
        direction="∩",
        detail=f"中高云被照亮且未被遮挡的量 {canvas:.2f}（峰值在 0.40~0.55，超过 0.55 后回落）",
        source="中国气象局三条件之'云作幕布'；ChromaSky Factor A",
    )


def _factor_light_path(horizon_clear: float, blocking: float) -> Factor:
    """光路因子：太阳方向地平线是否通透。

    ChromaSky 用 ((100 - tcc)/100)² 的二次递减；这里用 1.5 次幂
    （B9：旧注释写"平方"与实现的 ``** 1.5`` 不符，已按实现改正）。
    直接用射线算出的地平通透度与遮挡量，物理上更直接。
    """
    s = max(0.0, min(1.0, horizon_clear ** 1.5 * (1.0 - 0.6 * blocking)))
    return Factor(
        key="light_path", name="光路通透", value=horizon_clear, score=s, weight=0.22,
        direction="↑",
        detail=f"太阳方向地平线通透度 {horizon_clear:.2f}，上游遮挡 {blocking:.2f}",
        source="中国气象局三条件之'光路无阻挡'；ChromaSky Factor B；US 10459119 Cloud Offset",
    )


def _factor_transparency(aod: float, visibility_km: float) -> Factor:
    """大气透明度因子。

    Lin et al. (2026) 的结论：火烧云类 ↔ 高能见度 + 低 AOD。
    这里把两者合成：AOD 为主，能见度为辅（能见度是 AOD 的代理）。
    """
    aod_score = 1.0 if aod <= 0.2 else max(0.0, 1.0 - (aod - 0.2) / 0.8)
    vis_score = _sat(visibility_km, 25.0)
    # AOD 极低时颜色偏平淡（气溶胶太少散射不出暖色），轻微降分
    if aod < 0.05:
        aod_score = 0.82 + 0.18 * (aod / 0.05)
    s = 0.65 * aod_score + 0.35 * vis_score
    return Factor(
        key="transparency", name="大气透明度", value=aod, score=s, weight=0.20,
        direction="↑",
        detail=f"AOD(550nm) {aod:.2f}，能见度 {visibility_km:.1f} km",
        source="Lin et al. 2026 JAMC（高能见度、低 AOD 与火烧云类强相关）",
    )


def _factor_precip(prob: float, mm: float) -> Factor:
    """降水惩罚。"""
    s = max(0.0, 1.0 - 1.6 * prob - 0.5 * min(mm, 2.0))
    return Factor(
        key="precipitation", name="降水", value=prob, score=s, weight=0.10,
        direction="↓",
        detail=f"降水概率 {prob * 100:.0f}%，降水量 {mm:.1f} mm/h",
        source="Lin et al. 2026 JAMC（低对流降水）；中国气象局'光路无降水'",
    )


def _factor_humidity(humidity: float) -> Factor:
    """地面湿度因子。

    Pierson (Stanford) 发现湿度是最强单一天气因子之一，低湿度与好看的
    晚霞正相关。但极干时气溶胶也少，颜色偏淡，所以用带状而非单调。
    """
    s = _band(humidity, 0.15, 0.35, 0.65, 0.92)
    return Factor(
        key="humidity", name="地面湿度", value=humidity, score=s, weight=0.08,
        direction="∩",
        detail=f"相对湿度 {humidity * 100:.0f}%（最优 35%~65%）",
        source="Pierson (Stanford) 湿度是最强单一天气因子之一",
    )


def _factor_synoptic(pressure_anomaly: float, rh_700: float | None) -> Factor:
    """天气型因子。

    北京气象局业务模型：朝霞晚霞 ↔ 地面高压控制 + 700 hPa 以上存在高湿区
    （典型为后倾槽结构），预报准确率 85%。这里把它做成可计算的两个子项。
    """
    p_score = _ramp(pressure_anomaly, -2.0, 6.0)
    if rh_700 is None:
        h_score = 0.5
        h_detail = "700 hPa 湿度缺测，按中性 0.5 处理"
    else:
        h_score = _band(rh_700, 0.30, 0.55, 0.90, 1.00)
        h_detail = f"700 hPa 湿度 {rh_700 * 100:.0f}%"
    s = 0.55 * p_score + 0.45 * h_score
    return Factor(
        key="synoptic", name="天气型", value=pressure_anomaly, score=s, weight=0.10,
        direction="↑",
        detail=f"地面气压距平 {pressure_anomaly:+.1f} hPa；{h_detail}",
        source="北京气象局《北京气象景观人工智能识别与预报技术研究与应用》",
    )


# ---------------------------------------------------------------------------
# 主评分
# ---------------------------------------------------------------------------

def score_conditions(conditions: Conditions, *, kind: str = "sunset") -> GlowForecast:
    """对一组气象条件打分。

    Parameters
    ----------
    conditions : Conditions
    kind : str
        ``"sunset"`` 或 ``"sunrise"``，只影响摄影建议文案。

    Returns
    -------
    GlowForecast
    """
    pos = solar_position(conditions.when, conditions.latitude, conditions.longitude)

    field_cloud = CloudField.from_covers(
        conditions.cloud_low, conditions.cloud_mid, conditions.cloud_high
    )
    atmosphere = Atmosphere(
        pressure_hpa=conditions.pressure_hpa,
        aod_550=conditions.aod_550,
        angstrom=conditions.angstrom,
        ozone_du=conditions.ozone_du,
        humidity=conditions.humidity,
        visibility_km=conditions.visibility_km,
    )

    lit = cloud_light_and_vividness(
        field_cloud, atmosphere, pos.elevation_deg, pos.azimuth_deg
    )

    factors = [
        _factor_canvas(lit.canvas),
        _factor_light_path(lit.horizon_clear, lit.blocking),
        _factor_transparency(conditions.aod_550, conditions.visibility_km),
        _factor_precip(conditions.precipitation_prob, conditions.precipitation_mm),
        _factor_humidity(conditions.humidity),
        _factor_synoptic(conditions.pressure_anomaly_hpa, conditions.rh_700),
    ]

    # 加权几何平均，而不是加权算术平均。
    #
    # 霞光的三个必要条件（中国气象局）是"同时满足"关系：没云就没有画布，
    # 再通透再干净的空气也没东西可染。算术平均会让"万里无云"拿到 60 分
    # （其余因子全满分），这在物理上毫无意义。
    #
    # 几何平均与 ChromaSky 的乘法结构 Final = A × B × C × D 同源：
    # 任一必要条件为 0，总分即为 0；次要条件差只按比例拉低，不会互相掩盖。
    eps = 1e-4
    log_sum = 0.0
    for f in factors:
        log_sum += f.weight * math.log(max(f.score, eps))
    base = math.exp(log_sum)
    score = base * 100.0

    vividness = lit.vividness
    # 鲜艳度是几何层算出的**物理强度**，还要乘上大气透明度修正：
    # 云再多、颜色再饱和，雾霾天实际看到的也是灰蒙蒙的一片。
    # Lin et al. (2026) 的结论正是"低 AOD、高能见度"与火烧云类强相关。
    transp = next(f for f in factors if f.key == "transparency")
    vividness = vividness * (0.45 + 0.55 * transp.score)
    grade, grade_desc = grade_vividness(vividness)

    # 天空基色（天顶方向，45° 仰角）
    from ..optics.scattering import ViewGeometry, single_scattering
    sky_rad = single_scattering(
        atmosphere,
        ViewGeometry(pos.elevation_deg, 45.0, 180.0),
    )

    caveats: list[str] = []
    if pos.elevation_deg < -6.0:
        caveats.append(
            "太阳高度角低于 -6°，单次散射模型对亮度的估计偏暗（多次散射占主导）"
        )
    if conditions.aod_550 > 0.8:
        caveats.append("AOD 偏高，散射光会降低对比度，实际观感可能偏灰")
    if conditions.rh_700 is None:
        caveats.append("缺 700 hPa 湿度，天气型因子按中性处理")

    advice = photography_advice(conditions, lit, pos.elevation_deg, kind)

    return GlowForecast(
        when=conditions.when,
        latitude=conditions.latitude,
        longitude=conditions.longitude,
        kind=kind,
        sun_elevation_deg=pos.elevation_deg,
        sun_azimuth_deg=pos.azimuth_deg,
        score=score,
        vividness=vividness,
        grade=grade,
        grade_desc=grade_desc,
        glow_color=lit.reflected_color,
        sky_color=sky_rad.color,
        factors=factors,
        lit=lit,
        atmosphere=atmosphere,
        advice=advice,
        caveats=caveats,
    )


def photography_advice(
    conditions: Conditions,
    lit: LitCloud,
    sun_elevation_deg: float,
    kind: str,
) -> list[str]:
    """生成摄影师视角的建议。"""
    tips: list[str] = []
    direction = "西" if kind == "sunset" else "东"
    opposite = "东" if kind == "sunset" else "西"

    if lit.vividness < 0.05:
        tips.append(f"基本没戏，不必专门出门；{direction}边没有可染色的云")
    elif lit.vividness < 0.4:
        tips.append(f"小烧水平，想拍的话别抱太高期望，{opposite}边看看有没有云")
    elif lit.vividness < 1.0:
        tips.append(f"中等偏上，值得出门；机位选{direction}向视野开阔处")
    else:
        tips.append(f"大烧级别，务必提前到位；{direction}向越开阔越好")

    if lit.dominant_layer == "high":
        tips.append("受光的是高云（卷云/卷积云），画面通透，适合长焦压缩构图")
    elif lit.dominant_layer == "mid":
        tips.append("受光的是中云（高积云/高层云），层次丰富，适合广角")
    elif lit.dominant_layer == "low":
        tips.append("受光的是低云，云底暗，容易出剪影而不是彩色霞光")

    if conditions.visibility_km < 8.0:
        tips.append(f"能见度只有 {conditions.visibility_km:.0f} km，画面会发灰，考虑爬高或换机位")
    elif conditions.visibility_km > 25.0:
        tips.append(f"能见度 {conditions.visibility_km:.0f} km，空气通透，颜色会非常干净")

    if conditions.aod_550 > 0.5:
        tips.append(f"AOD {conditions.aod_550:.2f} 偏高，颜色会偏深红但对比度下降")

    if conditions.wind_speed_ms < 2.0:
        tips.append("风小，云移动慢，霞光持续时间会相对长")
    elif conditions.wind_speed_ms > 8.0:
        tips.append("风大，云移动快，霞光窗口会很短，别迟到")

    tips.append(
        "黄金时刻在太阳 +6° 到 0° 之间，霞光最艳在日落前后约 12 分钟"
        "（太阳 0° 到 -3°，此时高云仍受光）"
    )
    return tips
