"""云层几何：射线投射、云层遮挡与霞光染色。

这是整个项目最核心的模块 —— **晚霞的载体是云，不是天空**。
中国气象局给出的三个必要条件里，前两条都是几何问题：

1. 太阳光传输路径上没有降水或低云阻挡
2. 观测地大气透明度高、能见度好
3. 观测地有云作为"幕布"，被红橙光主导的阳光照亮

算法出处
--------
射线投射法
    Sunsethue Whitepaper 描述的 ray-based model：从观测者沿太阳方位角投射
    一束射线，累加沿途各格点的反射潜力；当某条射线上云量累积到饱和，
    其上方的云对观测者不再可见；最后对所有射线取平均。
    本模块做了两点改进：一是按云层高度分别投射（低云/中云/高云在
    同一时刻被照亮的范围完全不同），二是保留遮挡链而不是只取平均。

Cloud Offset 视差法
    US Patent 10459119 *System and method for predicting sunset vibrancy*：
    按云层高度把云图做水平偏移，偏移量 = 云高 / tan(太阳高度角)，用来判定
    地平线下的太阳光是否被上游云挡住。本模块用球面几何
    :func:`~afterglow.astro.solar.lit_cloud_base_height` 替代该专利的
    平面近似，在低太阳高度角下更准确。

北京气象局业务概念模型
    朝霞晚霞 ↔ 地面高压控制 + 700 hPa 以上存在高湿区 + 后倾槽结构
    （《北京气象景观人工智能识别与预报技术研究与应用》，朝霞晚霞预报
    准确率 85%）。本模块把"地面高压"与"高湿区"做成可计算的因子。

染色
    云是近似白色的漫反射体，霞光颜色 = 到达云底的阳光颜色 × 云反照率。
    到达云底的阳光要先穿过大气斜程，因此短波被瑞利散射剥掉，只剩橙红。
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from ..astro.solar import DEG, lit_cloud_base_height
from ..optics.atmosphere import Atmosphere
from ..optics.color import RGB, planck_spectrum, spectrum_to_rgb
from ..optics.scattering import EARTH_RADIUS_KM, TOP_OF_ATMOSPHERE_KM

__all__ = [
    "CloudLayer",
    "CloudField",
    "RaySample",
    "RayResult",
    "LitCloud",
    "cast_rays",
    "cloud_light_color",
    "cloud_light_and_vividness",
    "CLOUD_LAYERS",
]

#: 三层云的高度范围（km），按 WMO 云属分类归纳。
CLOUD_LAYERS = {
    "low": (0.5, 2.0),        # 积云/层积云/雨层云
    "mid": (2.0, 7.0),        # 高积云/高层云
    "high": (7.0, 13.0),      # 卷云/卷积云/卷层云
}

#: 各层云作为"画布"的染色能力（0~1）。
#:
#: 低云为 0 —— 中国气象局三条件把低云归为**光路遮挡**而非画布；
#: ChromaSky 的 Factor A 同样只取"中云和高云的总覆盖率"。
#: 低云水汽厚、反射弱、云底暗，打在它上面的光透不出来，
#: 观众看到的是剪影而不是彩色霞光。
#: 中云 0.85：高积云/高层云层次丰富但偏厚。
#: 高云 1.0：卷云/卷积云由冰晶组成，等效反射率高且能让低层阳光穿过，
#: 是最佳画布 —— 这是北京市气象服务中心的结论（高质量朝霞晚霞以
#: 高积云、高层云、卷积云、毛卷云或密卷云为主）。
CANVAS_QUALITY = {"low": 0.0, "mid": 0.85, "high": 1.0}


@dataclass(frozen=True)
class CloudLayer:
    """一层云的覆盖度与高度。

    Attributes
    ----------
    name : str
        ``"low"`` / ``"mid"`` / ``"high"``。
    cover : float
        云量（0~1）。
    base_km : float
        云底高度（km）。
    top_km : float
        云顶高度（km）。
    """

    name: str
    cover: float
    base_km: float
    top_km: float

    @property
    def mean_height_km(self) -> float:
        return 0.5 * (self.base_km + self.top_km)

    @property
    def quality(self) -> float:
        return CANVAS_QUALITY.get(self.name, 0.5)


@dataclass
class CloudField:
    """观测点处三层云的状态。

    Attributes
    ----------
    layers : dict[str, CloudLayer]
    """

    layers: dict[str, CloudLayer] = field(default_factory=dict)

    @classmethod
    def from_covers(
        cls,
        low: float,
        mid: float,
        high: float,
        *,
        low_base_km: float = 1.0,
        mid_base_km: float = 3.5,
        high_base_km: float = 8.5,
    ) -> "CloudField":
        """由三层云量（百分数或 0~1）构造。"""
        def norm(v: float) -> float:
            return max(0.0, min(1.0, v / 100.0 if v > 1.5 else v))

        lo, mi, hi = norm(low), norm(mid), norm(high)
        return cls({
            "low": CloudLayer("low", lo, low_base_km, low_base_km + 1.0),
            "mid": CloudLayer("mid", mi, mid_base_km, mid_base_km + 2.5),
            "high": CloudLayer("high", hi, high_base_km, high_base_km + 3.0),
        })

    @property
    def total_cover(self) -> float:
        """合成总云量（随机重叠假设）。"""
        clear = 1.0
        for layer in self.layers.values():
            clear *= (1.0 - layer.cover)
        return 1.0 - clear

    @property
    def canvas_cover(self) -> float:
        """中高云"画布"云量（ChromaSky 的 Factor A 用这个）。"""
        mid = self.layers.get("mid")
        high = self.layers.get("high")
        c_mid = mid.cover if mid else 0.0
        c_high = high.cover if high else 0.0
        return 1.0 - (1.0 - c_mid) * (1.0 - c_high)


@dataclass(frozen=True)
class RaySample:
    """射线上单个采样点。"""

    distance_km: float
    height_km: float
    lit_height_km: float     # 该处被照亮所需的最低高度
    layer: str
    cover: float             # 该层云量
    lit_fraction: float      # 该层被照亮的比例（0~1）
    visible_fraction: float  # 该层未被射线遮挡、观测者可见的比例


@dataclass
class RayResult:
    """一条射线的投射结果。"""

    azimuth_deg: float
    elevation_deg: float
    samples: list[RaySample]
    lit_canvas: float         # 被照亮且可见的画布量（0~1）
    blocking: float           # 上游遮挡程度（0~1）
    horizon_clear: float      # 地平线方向通透度（0~1）

    @property
    def best_layer(self) -> str:
        """受光最多的一层。"""
        acc: dict[str, float] = {}
        for s in self.samples:
            acc[s.layer] = acc.get(s.layer, 0.0) + s.lit_fraction * s.visible_fraction * s.cover
        if not acc:
            return "none"
        return max(acc, key=acc.get)


@dataclass
class LitCloud:
    """被照亮的云的整体状态。"""

    canvas: float               # 画布受光量（0~1）
    blocking: float             # 遮挡（0~1）
    horizon_clear: float        # 地平线通透（0~1）
    dominant_layer: str
    light_color: RGB            # 到达画布的阳光颜色
    reflected_color: RGB        # 画布反射颜色（观众看到的霞光）
    vividness: float            # 鲜艳度（0~2.5，对齐 SunsetBot 分级）
    rays: list[RayResult] = field(default_factory=list)
    diagnostics: dict = field(default_factory=dict)


# ---------------------------------------------------------------------------
# 到达云底的阳光颜色
# ---------------------------------------------------------------------------

def cloud_light_color(
    atmosphere: Atmosphere,
    cloud_height_km: float,
    sun_elevation_deg: float,
    *,
    wavelength_nm: np.ndarray | None = None,
    n_steps: int = 60,
) -> RGB:
    """到达云底高度的直射阳光颜色。

    阳光要先穿过大气斜程才能到达云底。对观测者正上方的云，云的"当地"太阳
    高度角等于观测者的太阳高度角（平行光 + 同一天顶方向），但：

    * 太阳在地平线上时，云越高光程越短 → **高云比低云受光更亮更白**
    * 太阳在地平线下时，光路擦过地球表面再上升到云底，光程极长 →
      云必须高于 :func:`~afterglow.astro.solar.lit_cloud_base_height` 给出的
      受光起始高度才可能被打亮；低于该高度则完全在地球阴影里

    因此光程用**数值积分**（与天空散射共用同一套球面几何），不用
    Kasten-Young 经验式 —— 后者在地平线下会失效。

    Parameters
    ----------
    atmosphere : Atmosphere
    cloud_height_km : float
        云底高度（km）。
    sun_elevation_deg : float
        观测点处的太阳高度角（度，可为负）。
    wavelength_nm : ndarray, optional
    n_steps : int
        光路积分步数。

    Returns
    -------
    RGB
        到达云底的阳光颜色。完全在阴影中时返回黑色。
    """
    from ..optics.atmosphere import DEFAULT_WAVELENGTHS_NM
    from ..optics.scattering import (
        RayleighScaleHeight,
        _path_to_top,
        _sun_path_optical_depth,
        earth_shadow_distance,
    )

    wl = DEFAULT_WAVELENGTHS_NM if wavelength_nm is None else wavelength_nm
    scales = RayleighScaleHeight()

    tau_sun = _sun_path_optical_depth(
        cloud_height_km, sun_elevation_deg,
        atmosphere.rayleigh(wl), atmosphere.aerosol(wl), atmosphere.ozone(wl),
        scales, n_steps=n_steps,
    )
    if tau_sun is None:
        # 云在地球阴影内，照不到
        return RGB(0.0, 0.0, 0.0)

    spectrum = planck_spectrum(wl) * np.exp(-tau_sun)
    return spectrum_to_rgb(spectrum, wl)


# ---------------------------------------------------------------------------
# 射线投射
# ---------------------------------------------------------------------------

def cast_rays(
    field: CloudField,
    sun_azimuth_deg: float,
    sun_elevation_deg: float,
    *,
    n_rays: int = 9,
    ray_elevation_span_deg: tuple[float, float] = (2.0, 30.0),
    max_distance_km: float = 400.0,
    n_steps: int = 60,
) -> list[RayResult]:
    """从观测者沿太阳方位角投射一束射线，评估云层受光与遮挡。

    每条射线从观测者出发、沿太阳方位角向外单调上升，因此**每条射线穿过
    每层云至多一次**。在穿过点评估：

    * 该层云此刻是否被阳光照亮（用球面几何算受光起始高度
      :func:`~afterglow.astro.solar.lit_cloud_base_height`）
    * 该层云是否已被更靠近观测者的云遮挡（遮挡链）

    射线仰角从 ``ray_elevation_span_deg`` 取值：仰角越低，射线越接近地平线，
    穿过云层的距离越远 —— 这就是"地平线附近最红"的几何来源。

    Parameters
    ----------
    field : CloudField
        观测点处三层云。
    sun_azimuth_deg : float
        太阳方位角（度）。
    sun_elevation_deg : float
        观测点处太阳高度角（度，可为负）。
    n_rays : int
        射线数量。
    ray_elevation_span_deg : tuple
        射线仰角范围（度）。
    max_distance_km : float
        射线最大步进距离（km）。
    n_steps : int
        每条射线的步数。

    Returns
    -------
    list[RayResult]
    """
    results: list[RayResult] = []
    lo_e, hi_e = ray_elevation_span_deg
    elevations = np.linspace(lo_e, hi_e, n_rays)
    distances = np.linspace(0.0, max_distance_km, n_steps + 1)[1:]

    for elev in elevations:
        samples: list[RaySample] = []
        sin_e = math.sin(elev * DEG)
        # 遮挡链：沿射线从近到远，累积"已被遮住"的比例
        cumulative_block = 0.0
        ray_canvas = 0.0
        ray_blocking = 0.0
        horizon_block = 0.0
        hit_layers: set[str] = set()

        for d in distances:
            r = math.sqrt(EARTH_RADIUS_KM ** 2 + d * d
                          + 2.0 * EARTH_RADIUS_KM * d * sin_e)
            height = r - EARTH_RADIUS_KM
            if height > TOP_OF_ATMOSPHERE_KM:
                break

            lit_h = lit_cloud_base_height(sun_elevation_deg, d)

            for name, layer in field.layers.items():
                if layer.cover <= 0.0 or name in hit_layers:
                    continue
                if not (layer.base_km <= height <= layer.top_km):
                    continue
                hit_layers.add(name)

                # 该层被照亮的比例：云厚内按高度线性过渡
                span = max(layer.top_km - layer.base_km, 1e-6)
                lit_frac = max(0.0, min(1.0, (layer.top_km - lit_h) / span))

                visible = 1.0 - cumulative_block

                samples.append(RaySample(
                    distance_km=d, height_km=height, lit_height_km=lit_h,
                    layer=name, cover=layer.cover,
                    lit_fraction=lit_frac, visible_fraction=visible,
                ))

                ray_canvas += layer.cover * lit_frac * visible * layer.quality
                # 遮挡 = 这一层（若是画布层）被更近的云挡掉的部分。
                # 注意遮挡是几何的，与该层自己受不受光无关。
                ray_blocking += layer.cover * layer.quality * (1.0 - visible)
                if d <= 150.0 and name == "low":
                    horizon_block += layer.cover

                # 这一层会遮住后面的（更远的、更高的）
                cumulative_block = 1.0 - (1.0 - cumulative_block) * (1.0 - layer.cover)

        results.append(RayResult(
            azimuth_deg=sun_azimuth_deg,
            elevation_deg=float(elev),
            samples=samples,
            lit_canvas=min(1.0, ray_canvas),
            blocking=min(1.0, ray_blocking),
            horizon_clear=1.0 - min(1.0, horizon_block),
        ))
    return results


def cloud_light_and_vividness(
    field: CloudField,
    atmosphere: Atmosphere,
    sun_elevation_deg: float,
    sun_azimuth_deg: float,
    *,
    n_rays: int = 9,
) -> LitCloud:
    """综合射线结果，给出受光画布量、遮挡、染色与鲜艳度。

    主导层的选择不是按"云量最大"，而是按**实际受光量 × 画布质量**：
    太阳落到 -2° 时中云（3.5 km）已落入地球阴影，此时即使中云云量更大，
    真正出颜色的也是高云。

    鲜艳度对齐 SunsetBot 的 0~2.5 分级，便于和业界产品横向比较：

    ==============  ==================
    鲜艳度          观感
    ==============  ==================
    0.001~0.05      微微烧
    0.05~0.2        小烧
    0.2~0.4         小到中烧
    0.4~0.6         中等烧
    0.6~0.8         中到大烧
    0.8~1.0         大烧（有瑕疵）
    1.0~1.5         典型大烧
    1.5~2.0         优质大烧
    2.0~2.5+        世纪大烧
    ==============  ==================
    """
    rays = cast_rays(field, sun_azimuth_deg, sun_elevation_deg, n_rays=n_rays)

    canvas = float(np.mean([r.lit_canvas for r in rays])) if rays else 0.0
    blocking = float(np.mean([r.blocking for r in rays])) if rays else 0.0
    horizon_clear = float(np.mean([r.horizon_clear for r in rays])) if rays else 1.0

    # 主导受光层：只在画布层（中高云）里按实际受光量 × 画布质量计票
    tally: dict[str, float] = {}
    for ray in rays:
        for s in ray.samples:
            q = CANVAS_QUALITY.get(s.layer, 0.0)
            if q <= 0.0:
                continue
            weight = s.lit_fraction * s.visible_fraction * s.cover
            tally[s.layer] = tally.get(s.layer, 0.0) + weight * q
    dominant = max(tally, key=tally.get) if tally else "none"

    # 染色：逐层算到达阳光的颜色，选**真正能出颜色**的最高质量层。
    # 低云不算画布（CANVAS_QUALITY=0），直接跳过。
    light = RGB(0.0, 0.0, 0.0)
    chosen_height = 0.0
    best_score = -1.0
    for name, layer in field.layers.items():
        if layer.cover <= 0.0 or CANVAS_QUALITY.get(name, 0.0) <= 0.0:
            continue
        col = cloud_light_color(atmosphere, layer.base_km, sun_elevation_deg)
        score = (col.r + col.g + col.b) * layer.quality * layer.cover
        if score > best_score:
            best_score = score
            light = col
            chosen_height = layer.base_km

    if dominant in field.layers and CANVAS_QUALITY.get(dominant, 0.0) > 0.0:
        # 若主导层确实受光，用主导层；否则保持"能出颜色"的那层
        dom_col = cloud_light_color(atmosphere, field.layers[dominant].base_km,
                                    sun_elevation_deg)
        if dom_col.r + dom_col.g + dom_col.b > 0.05:
            light = dom_col
            chosen_height = field.layers[dominant].base_km

    # 画布反射 = 受光颜色 × 云反照率
    albedo = 0.85
    refl = RGB(
        min(1.0, light.r * albedo),
        min(1.0, light.g * albedo),
        min(1.0, light.b * albedo),
    )

    # 鲜艳度：画布量 × 光路通透 × 颜色饱和度 × 亮度
    saturation = light.saturation
    luminance = light.luminance
    vividness = (
        canvas
        * (0.35 + 0.65 * horizon_clear)
        * (1.0 - 0.7 * blocking)
        * (0.25 + 0.75 * saturation)
        * (0.4 + 0.6 * luminance)
        * 3.2
    )

    return LitCloud(
        canvas=canvas,
        blocking=blocking,
        horizon_clear=horizon_clear,
        dominant_layer=dominant,
        light_color=light,
        reflected_color=refl,
        vividness=float(max(0.0, vividness)),
        rays=rays,
        diagnostics={
            "n_rays": n_rays,
            "total_cover": round(field.total_cover, 3),
            "canvas_cover": round(field.canvas_cover, 3),
            "light_saturation": round(saturation, 3),
            "light_luminance": round(luminance, 3),
            "light_height_km": round(chosen_height, 2),
        },
    )
