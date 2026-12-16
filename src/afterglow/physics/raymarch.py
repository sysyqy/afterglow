"""400 km 球面光路透射率积分 + 地形地平线修正 + 分分钟燃云时间轴。

物理核心
--------
太阳落到地平线下之后，阳光是擦过地球表面去照亮高空云的。观测点太阳高度角
h、沿太阳方向距离 d 处，仍被照亮的最低云底高度由球面几何决定：

    theta = d / R                       # 该处的地心夹角（弧度）
    h'    = h + theta                   # 该处当地太阳高度角
    z     = R·(1/cos|h'| - 1)           # h' < 0 时受光最低高度

这个几何在 Phase 1 已用 NREL SPA 校验过，本模块直接复用
:func:`afterglow.astro.solar.lit_cloud_base_height`，不重新推导。

地形遮挡
--------
山体把地平线抬高了 alpha，等效于太阳高度角减少 alpha：``h_eff = h - alpha``。
alpha = 3° 约让见日落提前 12~14 分钟（取决于纬度与方位角）。

本地画布 vs 上游走廊
--------------------
* **本地画布（0 ~ 85 km）**：高云权重最高、中云次之、低云**不计入优质画布**
  （低云是遮挡物不是幕布）。本地低云超过 65% 时严厉衰减视线。
* **上游透光走廊（85 ~ 395 km）**：光束按各采样点的海拔穿过云层，
  上游低云/中云/降水密集时透射率断崖式跌落。这就是"头顶高云完美、
  西边 200 km 有低云墙、红光被挡死"的物理判据。

万里无云特判
------------
本地中高云总和 < 8% 时没有可受光的画布，火烧云得分严格压到 20 分以下，
同时标出"晴空微霞 / 维纳斯带"，让用户知道今天没火烧云但有干净天际线。

本模块是纯计算，不碰网络。Python 与 JS 双端同源，见 ``web/js/core/raymarch.js``。
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

from ..astro.solar import lit_cloud_base_height

#: 各层云的云底高度（km）。
CLOUD_BASE_KM: dict[str, float] = {"low": 1.5, "mid": 4.5, "high": 9.0}

#: 各层云的云顶高度（km）。
CLOUD_TOP_KM: dict[str, float] = {"low": 3.0, "mid": 7.0, "high": 12.0}

#: 本地画布范围上限（km）。0~85 km 算本地。
LOCAL_CANVAS_MAX_KM = 85.0

#: 上游透光走廊起点（km）。
UPSTREAM_MIN_KM = 85.0

#: 万里无云阈值：本地中高云总和低于此值。
CLEAR_SKY_CANVAS_THRESHOLD = 0.08

#: 万里无云时火烧云得分上限。严格低于 20。
CLEAR_SKY_SCORE_CAP = 15.0

PEAK_MAX_SUN_ELEV_DEG = 0.5
"""峰值搜索的最高太阳高度角（度）：高于此值云层被直射白光照亮，不算霞光。"""

PEAK_SWEET_SPOT_DEG = -1.0
"""强度平台内的最优太阳高度角（度）：此时高云与中云同时受光，颜色最饱满。"""

#: 地形遮挡对贴地燃烧时长的扣分系数（每度）。
TERRAIN_WINDOW_PENALTY = 0.10

#: 地形窗口因子下限。alpha 很大时也不把分数压到 0。
TERRAIN_WINDOW_FLOOR = 0.45

#: 本地低云遮挡阈值：超过此值严厉衰减视线。
LOW_CLOUD_OCCLUSION_THRESHOLD = 0.65

#: 地形仰角上限保护（度）。
HORIZON_ALPHA_MAX_DEG = 3.0

#: 画布质量权重：高云最优（可二次翻红）、中云次之、低云不计。
CANVAS_QUALITY: dict[str, float] = {"low": 0.0, "mid": 0.85, "high": 1.0}

#: 画布质量最优区间：云太少没幕布，太多互相遮挡变灰。
CANVAS_OPTIMAL_LO = 0.40
CANVAS_OPTIMAL_HI = 0.60

#: 超过最优区间后的回落斜率。每多 10% 画布扣 0.125。
CANVAS_OVERLOAD_SLOPE = 1.25

#: 画布质量下限。云量再厚也保留一点余量（厚云也能透出暗红）。
CANVAS_OVERLOAD_FLOOR = 0.10

#: 各层云的消光系数（每 100% 云量、每 km 光路长度的光学厚度）。
#: 低云最厚（液态水含量高），高云最薄（冰晶）。
CLOUD_EXTINCTION: dict[str, float] = {"low": 2.4, "mid": 1.4, "high": 0.6}

#: 降水消光系数（每 mm/h、每 km 光路长度）。
PRECIP_EXTINCTION = 1.2

#: 透射率低于此值判为"被挡死"。
BLOCKED_TRANSMITTANCE = 0.35

#: 清洁大气的 AOD 基线。低于此值不扣分。
AOD_CLEAN_BASELINE = 0.15

#: AOD 超过基线后的扣分系数。
AOD_SCORE_PENALTY = 1.4

#: 地球半径（km），与 astro.solar 保持一致。
EARTH_RADIUS_KM = 6371.0

#: 标准海平面气压（hPa）。海拔气压缩放用。
P0_HPA = 1013.25

#: 气压高度公式的标高（米）：``P = P0 · exp(-E0 / 8400)``。
PRESSURE_SCALE_HEIGHT_M = 8400.0

#: 计入标准大气折射后的等效地球半径系数。
REFRACTION_FACTOR = 1.17


def pressure_at_elevation_hpa(elevation_m: float) -> float:
    """按气压高度公式推算海拔处气压（hPa）。

    缺 ``surface_pressure`` 时用它给瑞利光学厚度做海拔缩放，
    避免高原地区被按海平面厚大气误算。

    典型值：E0=0 → 1013.25；1000 m → 888.6；3650 m（拉萨）→ 647.2。
    """
    return P0_HPA * math.exp(-max(0.0, elevation_m) / PRESSURE_SCALE_HEIGHT_M)


def dip_angle_deg(elevation_m: float) -> float:
    """高处俯瞰的地平线俯角（度，负值）。

    观测者海拔 ``E0`` 时，几何地平线在真实地平线之下
    ``arccos(R_eff / (R_eff + E0))``。

    典型值：E0=100 m → -0.32°；1000 m → -1.01°；3650 m（拉萨）→ -1.92°。
    """
    e = max(0.0, elevation_m)
    if e <= 0.0:
        return 0.0
    r_eff = EARTH_RADIUS_KM * 1000.0 * REFRACTION_FACTOR
    return -math.degrees(math.acos(r_eff / (r_eff + e)))


#: 遮挡类型：没有遮挡。
BLOCK_NONE = ""

#: 遮挡类型：观测点 0~85 km 本地低/中云过厚，"本地阴天挡视线"。
BLOCK_OVERCAST_LOCAL = "overcast_local"

#: 遮挡类型：85~395 km 太阳方向远方云墙挡住贴地红光，"上游云墙挡光"。
BLOCK_UPSTREAM = "blocked_upstream"

#: 判定本地阴天的透射率阈值：本地段透射率低于此值算阴天。
OVERCAST_LOCAL_THRESHOLD = 0.5

#: 判定上游挡死的累计透射率阈值。
BLOCKED_UPSTREAM_THRESHOLD = 0.35

#: 判定上游挡死所需的最小透射率跌幅（单段贡献）。
BLOCKED_UPSTREAM_MIN_DROP = 0.25


@dataclass
class RaySegment:
    """光路上一个采样点的光学贡献。"""

    distance_km: float
    cloud_low: float
    cloud_mid: float
    cloud_high: float
    precipitation_mm: float
    ray_height_km: float
    #: 该段之后的累计透射率 0~1。
    transmittance: float


@dataclass
class RaymarchResult:
    """整条光路的积分结果。"""

    transmittance: float
    segments: list[RaySegment] = field(default_factory=list)
    blocked_reason: str = ""
    blocking_distance_km: float | None = None
    canvas_local: float = 0.0
    occlusion_local: float = 1.0
    is_clear_sky: bool = False
    horizon_alpha_deg: float = 0.0
    #: 遮挡类型：``""`` / ``overcast_local`` / ``blocked_upstream``。
    block_type: str = BLOCK_NONE
    #: 本地段（0~85 km）结束时的累计透射率，用于区分本地阴天与上游挡光。
    local_transmittance: float = 1.0
    #: 观测者海拔（米）。
    observer_elevation_m: float = 0.0


def ray_height_km(sun_elevation_deg: float, distance_km: float,
                  horizon_alpha_deg: float = 0.0) -> float:
    """阳光切线在 ``distance_km`` 处的海拔（km，相对海平面）。

    地形仰角 ``horizon_alpha_deg`` 把地平线抬高了 alpha，光线必须再抬高
    alpha 才能越过山脊，等效于太阳高度角减少 alpha。

    **alpha 可以是负值**：高处俯瞰时地平线在真实地平线之下
    （见 :func:`dip_angle_deg`），光线能更晚离开低空，日落延后。
    旧版用 ``max(0, ...)`` 一刀切掉负角度，高海拔机位会被系统性低估。

    返回值恒为非负（``lit_cloud_base_height`` 的语义是"仍被照亮的最低高度"）。
    """
    alpha = max(-HORIZON_ALPHA_MAX_DEG, min(HORIZON_ALPHA_MAX_DEG, horizon_alpha_deg))
    return lit_cloud_base_height(sun_elevation_deg - alpha, max(0.0, distance_km))


def _cloud_tau(cloud_fraction: float, base_km: float, top_km: float,
               ray_height_km: float, extinction: float) -> float:
    """光束穿过某层云的光学厚度。

    光束在云层下方（ray_height < 云底）或上方（ray_height > 云顶）时，
    该层云不挡光。只有穿过云层内部才按路径长度积分。
    """
    if cloud_fraction <= 0.0:
        return 0.0
    if ray_height_km < base_km or ray_height_km > top_km:
        return 0.0
    # 斜穿云层：光束与云层厚度方向有夹角，等效路径更长。
    # 近似取云层内剩余厚度（保守估计，不虚高透射率）。
    path_km = top_km - base_km
    return extinction * cloud_fraction * path_km


def segment_transmittance(
    cloud_low: float, cloud_mid: float, cloud_high: float,
    precipitation_mm: float, ray_height_km: float,
) -> float:
    """单个采样段的透射率 0~1。

    按光学厚度衰减：``T = exp(-tau)``。光束海拔低于云底或高于云顶时，
    该层云不挡光（光从云下面或上面穿过去）。

    降水按 mm/h 折算光学厚度。

    Note
    ----
    ``ray_height_km`` 是"仍被照亮的最低高度"，语义上恒为非负：
    太阳在地平线以上时返回 0（地面都受光，光线充足）。
    那不是被挡住，所以这里不做"高度 ≤ 0 就返回 0"的判断——
    透射率只由云层与降水决定。
    """
    if ray_height_km < 0.0:
        # 只有真落到地面以下（被地球本身挡住）才完全不透光
        return 0.0

    tau = 0.0
    tau += _cloud_tau(cloud_low, CLOUD_BASE_KM["low"], CLOUD_TOP_KM["low"],
                      ray_height_km, CLOUD_EXTINCTION["low"])
    tau += _cloud_tau(cloud_mid, CLOUD_BASE_KM["mid"], CLOUD_TOP_KM["mid"],
                      ray_height_km, CLOUD_EXTINCTION["mid"])
    tau += _cloud_tau(cloud_high, CLOUD_BASE_KM["high"], CLOUD_TOP_KM["high"],
                      ray_height_km, CLOUD_EXTINCTION["high"])

    # 降水消光：光束海拔越低、穿过的雨柱越厚；0 km 贴地时取满值。
    # 旧版直接乘 ray_height_km，在 0 km 时恒为 0（暴雨也不衰减）。
    if precipitation_mm > 0.0 and ray_height_km < CLOUD_TOP_KM["mid"]:
        height_factor = max(0.0, 1.0 - ray_height_km / CLOUD_TOP_KM["mid"])
        tau += PRECIP_EXTINCTION * precipitation_mm * height_factor

    return math.exp(-tau)


MID_ONLY_CANVAS_CAP = 0.78
"""没有高云、只有中云时的画布上限。中云更厚、反射更弱。"""

HIGH_CLOUD_PRESENT = 0.15
"""本地高云低于此值时按「只有中云」处理。"""

LOW_CLOUD_ATTENUATION = 0.6
"""本地低云对视线的线性遮挡系数。"""


def _canvas_quality(cloud_mid: float, cloud_high: float) -> float:
    """本地画布质量 0~1。

    高云权重最高、中云次之。画布量在 0.40~0.60 最优：太少没幕布，
    太多互相遮挡变灰。

    注意：超过最优区间后**平滑回落**，不留平台。
    旧版有 ``max(0.6, ...)`` 的硬下限，导致三家模型云量都落在回落段时
    得分完全相同（实测纽约日出三家全是 60.0，极差 0.0），
    虚假的高共识会掩盖真实分歧。
    """
    raw = (cloud_high * CANVAS_QUALITY["high"]
           + cloud_mid * CANVAS_QUALITY["mid"])
    if raw <= 0.0:
        return 0.0
    if raw < CANVAS_OPTIMAL_LO:
        q = raw / CANVAS_OPTIMAL_LO
    elif raw <= CANVAS_OPTIMAL_HI:
        q = 1.0
    else:
        # 超过最优区间后线性回落：60% 时 1.0，100% 时 0.5，150% 时 0.0
        q = max(CANVAS_OVERLOAD_FLOOR, 1.0 - (raw - CANVAS_OPTIMAL_HI) * CANVAS_OVERLOAD_SLOPE)
    if cloud_high < HIGH_CLOUD_PRESENT:
        q = min(q, MID_ONLY_CANVAS_CAP)
    return q


def _local_transmittance(segments: list[RaySegment]) -> float:
    """本地段（0~85 km）结束时的累计透射率。"""
    t = 1.0
    for seg in segments:
        if seg.distance_km <= LOCAL_CANVAS_MAX_KM:
            t = seg.transmittance
        else:
            break
    return t


def _blocked_reason(points: list[dict], segments: list[RaySegment],
                    event_kind: str = "sunset") -> tuple[str, str, float | None]:
    """区分两类遮挡并生成对应的白话原因。

    返回 ``(遮挡类型, 文案, 遮挡距离km)``。

    两类遮挡物理意义完全不同，绝不能混报：

    * ``overcast_local`` —— 观测点 0~85 km 本地低/中云过厚，
      是"本地阴天挡视线"。用户抬头看不到天，跟远方云墙无关。
    * ``blocked_upstream`` —— 85~395 km 太阳方向远方云墙挡住贴地红光，
      是"上游云墙挡光"。头顶可能万里无云，但红光在半路被截断。

    优先报上游挡光（那是"被预报骗了"的主因）；没有上游挡光时才报本地阴天。
    """
    if not segments:
        return (BLOCK_NONE, "", None)

    # ---- 上游挡光：在 > 85 km 的段里找透射率跌幅最大的那一段
    worst_idx = -1
    worst_drop = 0.0
    prev_t = 1.0
    for i, seg in enumerate(segments):
        drop = prev_t - seg.transmittance
        if points[i]["distance_km"] > LOCAL_CANVAS_MAX_KM and drop > worst_drop:
            worst_drop = drop
            worst_idx = i
        prev_t = seg.transmittance

    if worst_idx >= 0 and worst_drop >= BLOCKED_UPSTREAM_MIN_DROP:
        p = points[worst_idx]
        layers = [
            ("低云", p["cloud_low"]),
            ("中云", p["cloud_mid"]),
            ("降水", min(1.0, p["precipitation_mm"] / 2.0)),
        ]
        name, amount = max(layers, key=lambda kv: kv[1])
        pct = amount * 100.0
        lo = points[worst_idx - 1]["distance_km"] if worst_idx > 0 else 0.0
        if worst_idx > 0 and lo <= LOCAL_CANVAS_MAX_KM:
            lo = LOCAL_CANVAS_MAX_KM
        hi = p["distance_km"]
        side = "东侧" if event_kind == "sunrise" else "西侧"
        return (
            BLOCK_UPSTREAM,
            f"{side} {lo:.0f}~{hi:.0f} km 处{name}高达 {pct:.0f}%，"
            f"红光在半路被云墙截断，头顶再干净也看不到",
            hi,
        )

    # ---- 本地阴天：本地段透射率过低
    local_t = _local_transmittance(segments)
    if local_t < OVERCAST_LOCAL_THRESHOLD:
        local_pts = [p for p in points if p["distance_km"] <= LOCAL_CANVAS_MAX_KM]
        if local_pts:
            avg_low = sum(p["cloud_low"] for p in local_pts) / len(local_pts)
            avg_mid = sum(p["cloud_mid"] for p in local_pts) / len(local_pts)
            name, amount = (("低云", avg_low) if avg_low >= avg_mid else ("中云", avg_mid))
            return (
                BLOCK_OVERCAST_LOCAL,
                f"头顶 85 km 内{name}达 {amount * 100:.0f}%，本地阴天挡视线，"
                f"这是本地云层过厚，不是远方云墙",
                None,
            )

    return (BLOCK_NONE, "", None)


def _get(p: dict, snake: str, camel: str, default: float = 0.0) -> float:
    """取采样点字段，同时容忍 snake_case 与 camelCase。

    双端同源对拍时，夹具用 JS 命名（``distanceKm``），Python 内部用
    snake_case（``distance_km``），两边都能读。
    """
    v = p.get(snake)
    if v is None:
        v = p.get(camel)
    if v is None:
        return default
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _normalize_points(points: list[dict]) -> list[dict]:
    """把采样点列表规整成内部统一的小写键格式。"""
    out = []
    for p in points:
        out.append({
            "distance_km": _get(p, "distance_km", "distanceKm"),
            "cloud_low": _get(p, "cloud_low", "cloudLow"),
            "cloud_mid": _get(p, "cloud_mid", "cloudMid"),
            "cloud_high": _get(p, "cloud_high", "cloudHigh"),
            "precipitation_mm": _get(p, "precipitation_mm", "precipitationMm"),
        })
    return out


def raymarch(
    sun_elevation_deg: float,
    points: list[dict],
    horizon_alpha_deg: float = 0.0,
    observer_elevation_m: float = 0.0,
    event_kind: str = "sunset",
) -> RaymarchResult:
    """沿光路积分透射率。

    Parameters
    ----------
    sun_elevation_deg
        观测点处的太阳高度角（度，负值在地平线下）。
    points
        按距离升序的采样点，每项是 dict：
        ``{"distance_km", "cloud_low", "cloud_mid", "cloud_high", "precipitation_mm"}``，
        云量都是 0~1。camelCase 键名（``distanceKm`` 等）同样接受。
    horizon_alpha_deg
        地形遮挡仰角（度）。**可以是负值**（高处俯瞰的地平线俯角）。
    observer_elevation_m
        观测者海拔（米）。只通过 ``horizon_alpha_deg``（负俯角）起作用，
        **不额外抬高光束高度**——云层高度与光束高度本来就同在海平面坐标。
        旧版误加 ``E0`` 会把光束抬高 1~3.6 km 而云层不动，
        导致高海拔机位的光束被误判成"穿进低云层"（实测 E0=1000 m 时
        透射率从 1.0 掉到 0.28）。
    """
    alpha = max(-HORIZON_ALPHA_MAX_DEG, min(HORIZON_ALPHA_MAX_DEG, horizon_alpha_deg))
    if not points:
        return RaymarchResult(transmittance=1.0, horizon_alpha_deg=alpha,
                              observer_elevation_m=observer_elevation_m)

    ordered = sorted(_normalize_points(points), key=lambda p: p["distance_km"])

    segments: list[RaySegment] = []
    t = 1.0
    for p in ordered:
        d = max(0.0, p["distance_km"])
        cl = max(0.0, min(1.0, p["cloud_low"]))
        cm = max(0.0, min(1.0, p["cloud_mid"]))
        ch = max(0.0, min(1.0, p["cloud_high"]))
        pr = max(0.0, p["precipitation_mm"])

        # 光束高度与云层高度同在海平面坐标系（云底 1.5 km 是绝对海拔），
        # 这里不做 E0 平移——E0 的影响全部由 alpha（负俯角）承担。
        h = ray_height_km(sun_elevation_deg, d, alpha)
        seg_t = segment_transmittance(cl, cm, ch, pr, h)
        t *= seg_t
        segments.append(RaySegment(
            distance_km=d, cloud_low=cl, cloud_mid=cm, cloud_high=ch,
            precipitation_mm=pr, ray_height_km=h, transmittance=t,
        ))

    # 本地画布：0~85 km 内的采样点平均
    local = [p for p in ordered if p["distance_km"] <= LOCAL_CANVAS_MAX_KM]
    if local:
        mid = sum(p["cloud_mid"] for p in local) / len(local)
        high = sum(p["cloud_high"] for p in local) / len(local)
        low = sum(p["cloud_low"] for p in local) / len(local)
    else:
        mid = high = low = 0.0

    canvas = _canvas_quality(mid, high)
    is_clear = (mid + high) < CLEAR_SKY_CANVAS_THRESHOLD

    # 本地低云遮挡：超过 65% 后严厉衰减
    occlusion = 1.0 - LOW_CLOUD_ATTENUATION * low
    if low > LOW_CLOUD_OCCLUSION_THRESHOLD:
        occlusion = max(0.15, occlusion - (low - LOW_CLOUD_OCCLUSION_THRESHOLD) * 2.5)

    block_type, reason, block_d = _blocked_reason(ordered, segments, event_kind)
    local_t = _local_transmittance(segments)

    return RaymarchResult(
        transmittance=t,
        segments=segments,
        blocked_reason=reason,
        blocking_distance_km=block_d,
        canvas_local=canvas,
        occlusion_local=occlusion,
        is_clear_sky=is_clear,
        horizon_alpha_deg=alpha,
        block_type=block_type,
        local_transmittance=local_t,
        observer_elevation_m=observer_elevation_m,
    )


def raymarch_score(result: RaymarchResult, aod_550: float = 0.15) -> float:
    """把光路结果折算成 0~100 的霞光得分。

    五个必要条件相乘：``画布 × 透射 × 本地遮挡 × 大气透明度 × 地形窗口``。
    任何一项塌掉总分就塌，避免"万里无云拿高分"或"阴天高分"。

    * **万里无云**：没有画布云，严格压到 15 分以下。
    * **透射率 < 0.35**：判为被挡死，得分断崖式衰减。
    * **大气透明度**：AOD 越高颜色越灰，得分按 ``1/(1+AOD·k)`` 衰减。
    * **地形窗口**：山体遮挡让光束更早离开低空，贴地燃烧时长被压缩，
      按 ``alpha`` 线性衰减（alpha=3° 时约 0.70）。
    """
    if result.is_clear_sky:
        # 没有画布云，火烧云无从谈起
        return min(CLEAR_SKY_SCORE_CAP, result.transmittance * 15.0)

    canvas = result.canvas_local
    trans = result.transmittance
    occlusion = result.occlusion_local

    # 透射率按幂次放大：0.35 以下是断崖
    if trans < BLOCKED_TRANSMITTANCE:
        trans_term = (trans / BLOCKED_TRANSMITTANCE) ** 1.5 * 0.35
    else:
        trans_term = 0.35 + (trans - BLOCKED_TRANSMITTANCE) / (1.0 - BLOCKED_TRANSMITTANCE) * 0.65

    # 大气透明度：AOD 0.15 时约 0.98，AOD 0.8 时约 0.74，AOD 1.5 时约 0.55
    aod = max(0.0, aod_550)
    transparency = 1.0 / (1.0 + AOD_SCORE_PENALTY * max(0.0, aod - AOD_CLEAN_BASELINE))

    # 地形窗口：山把地平线抬高 alpha 度，光束更早离开低空，
    # 贴地燃烧（最艳的那段）被压缩。alpha=1° 扣 10%，alpha=3° 扣 30%。
    # 负 alpha（高处俯瞰）不扣分——那让日落延后、透光窗更长。
    alpha = max(0.0, result.horizon_alpha_deg)
    terrain_window = max(TERRAIN_WINDOW_FLOOR,
                         1.0 - TERRAIN_WINDOW_PENALTY * alpha)

    raw = canvas * trans_term * occlusion * transparency * terrain_window
    return max(0.0, min(100.0, raw * 100.0))


def _dominant_layer(result: RaymarchResult, sun_elevation_deg: float) -> str:
    """判断此刻被点亮的主力云层。

    返回值：``low`` / ``mid`` / ``high`` / ``clear_twilight`` /
    ``overcast_local`` / ``blocked_upstream``。

    两类遮挡必须分开报，语义完全不同：

    * ``overcast_local`` —— 头顶本地云过厚，阴天挡视线
    * ``blocked_upstream`` —— 远方云墙截断红光，头顶可能是晴的

    判挡光不看总透射率（那会把本地阴天误报成上游挡死），
    而是看 :attr:`RaymarchResult.block_type`。
    """
    if result.is_clear_sky:
        return "clear_twilight"

    # 按遮挡类型分别报，不混为一谈
    if result.block_type == BLOCK_UPSTREAM:
        return "blocked_upstream"
    if result.block_type == BLOCK_OVERCAST_LOCAL:
        return "overcast_local"

    lit_base = ray_height_km(sun_elevation_deg, 0.0, result.horizon_alpha_deg)

    # 太阳还在地平线以上：所有云都被照亮，按云量最多的那层算主力
    if lit_base <= 0.0:
        layers = [("low", result.segments[0].cloud_low if result.segments else 0.0),
                  ("mid", result.segments[0].cloud_mid if result.segments else 0.0),
                  ("high", result.segments[0].cloud_high if result.segments else 0.0)]
        return max(layers, key=lambda kv: kv[1])[0]

    # 太阳落到地平线下：受光高度往上爬，爬过云顶后所有云都照不到了
    if lit_base >= CLOUD_TOP_KM["high"]:
        return "clear_twilight"
    if lit_base >= CLOUD_BASE_KM["high"]:
        return "high"
    if lit_base >= CLOUD_BASE_KM["mid"]:
        return "mid"
    if lit_base >= CLOUD_BASE_KM["low"]:
        return "low"
    # 受光高度还没到低云云底：低云还亮着
    return "low"


def _glow_color_hex(layer: str, intensity: float, aod_550: float) -> str:
    """按受光云层与光学质量给出预测主色（Hex）。

    颜色由瑞利散射剥短波 + 臭氧 Chappuis 吸收共同决定：光路越长越红。
    高云二次翻红偏紫红、中云金红、低云橘红。
    AOD 越高颜色越灰。
    """
    # 基础色（未经 AOD 衰减）
    base = {
        "high": (214, 96, 140),      # 紫红（二次翻红）
        "mid": (255, 122, 48),       # 金红
        "low": (255, 148, 66),       # 橘红
        "clear_twilight": (150, 120, 180),  # 维纳斯带粉紫
        "overcast_local": (120, 126, 138),    # 阴天灰（本地云过厚）
        "blocked_upstream": (90, 96, 110),   # 暗灰（红光被远方云墙截断）
    }.get(layer, (90, 96, 110))

    # AOD 衰减：气溶胶把颜色洗灰
    haze = max(0.0, min(1.0, aod_550 / 1.5))
    r = base[0] * (1 - haze * 0.55) + 140 * haze * 0.55
    g = base[1] * (1 - haze * 0.55) + 140 * haze * 0.55
    b = base[2] * (1 - haze * 0.55) + 145 * haze * 0.55

    # 强度调制：越暗越接近灰黑
    k = 0.35 + 0.65 * max(0.0, min(1.0, intensity))
    r, g, b = r * k, g * k, b * k

    return "#%02x%02x%02x" % (int(round(r)), int(round(g)), int(round(b)))


def build_timeline(
    event_time,
    latitude: float,
    longitude: float,
    utc_offset_hours: float,
    points: list[dict],
    horizon_alpha_deg: float = 0.0,
    aod_550: float = 0.15,
    kind: str = "sunset",
    step_minutes: int = 3,
    solar_position_fn=None,
    observer_elevation_m: float = 0.0,
) -> list[dict]:
    """分分钟燃云时间轴。

    在太阳高度角 +3° 到 -6° 之间按 ``step_minutes`` 步长推演，
    每帧给出当地时间、太阳高度角、受光起始高度、主力云层、
    预测主色与相对强度。

    ``solar_position_fn`` 是 ``(datetime, lat, lon) -> SolarPosition``，
    默认用 :func:`afterglow.astro.solar.solar_position`。必须用真实天文
    计算，不做线性插值。
    """
    from datetime import timedelta

    if solar_position_fn is None:
        from ..astro.solar import solar_position as solar_position_fn  # noqa: PLC0415

    # 日出：太阳上升，从 -6° 到 +3°；日落：太阳下降，从 +3° 到 -6°
    if kind == "sunrise":
        lo_deg, hi_deg = -6.0, 3.0
    else:
        lo_deg, hi_deg = 3.0, -6.0

    frames: list[dict] = []
    step = max(1, int(step_minutes))
    # 往前往后各推 90 分钟，覆盖整个窗口
    for k in range(-40, 41):
        t = event_time + timedelta(minutes=k * step)
        try:
            pos = solar_position_fn(t, latitude, longitude)
        except Exception:  # noqa: BLE001
            continue
        elev = float(pos.elevation_deg)
        if not (min(lo_deg, hi_deg) <= elev <= max(lo_deg, hi_deg)):
            continue

        res = raymarch(elev, points, horizon_alpha_deg, observer_elevation_m)
        layer = _dominant_layer(res, elev)
        score = raymarch_score(res, aod_550)
        intensity = max(0.0, min(1.0, score / 100.0))

        local = t + timedelta(hours=utc_offset_hours)
        frames.append({
            "localTime": "%02d:%02d" % (local.hour, local.minute),
            "utcIso": t.isoformat() + "Z",
            "sunElevationDeg": round(elev, 4),
            "litBaseHeightKm": round(
                ray_height_km(elev, 0.0, horizon_alpha_deg), 3),
            "dominantLayer": layer,
            "glowColor": _glow_color_hex(layer, intensity, aod_550),
            "intensity": round(intensity, 4),
            "transmittance": round(res.transmittance, 4),
            "score": round(score, 2),
        })

    frames.sort(key=lambda f: f["utcIso"])
    return frames


def summarize_timeline(frames: list[dict]) -> dict:
    """从时间轴里提炼摄影师最关心的关键时刻。

    返回 ``bestWindowStart`` / ``bestWindowEnd`` / ``peakTime``，
    以及六层云各自最艳的时刻。

    最佳窗口只在**太阳已落到地平线附近及以下**（高度角 ≤ +1°）的帧里找：
    白天阳光直射，云层再厚也只是白/灰云，不算"霞光"。
    """
    if not frames:
        return {}

    # 只在暮光/晨光窗口里挑峰值
    twilight = [f for f in frames if f["sunElevationDeg"] <= PEAK_MAX_SUN_ELEV_DEG]
    pool = twilight or frames
    peak = max(pool, key=lambda f: f["intensity"])
    # 强度出现平台时取平台内太阳最贴近 -1° 的那一帧，不取第一分钟
    plateau = [f for f in pool if f["intensity"] >= peak["intensity"] - 1e-6]
    if len(plateau) > 1:
        peak = min(plateau, key=lambda f: abs(f["sunElevationDeg"] - PEAK_SWEET_SPOT_DEG))

    # 最佳窗口：强度不低于峰值 70% 的连续区间，且仍在暮光窗口内
    threshold = peak["intensity"] * 0.7
    window = [f for f in pool if f["intensity"] >= threshold]

    by_layer: dict[str, dict] = {}
    for f in pool:
        layer = f["dominantLayer"]
        if layer not in by_layer or f["intensity"] > by_layer[layer]["intensity"]:
            by_layer[layer] = f

    return {
        "peakTime": peak["localTime"],
        "peakUtc": peak["utcIso"],
        "peakIntensity": peak["intensity"],
        "peakLayer": peak["dominantLayer"],
        "peakColor": peak["glowColor"],
        "bestWindowStart": window[0]["localTime"] if window else None,
        "bestWindowEnd": window[-1]["localTime"] if window else None,
        "layerPeaks": {
            layer: {
                "localTime": f["localTime"],
                "intensity": f["intensity"],
                "glowColor": f["glowColor"],
            }
            for layer, f in by_layer.items()
        },
        "frameCount": len(frames),
        "twilightFrameCount": len(twilight),
    }
