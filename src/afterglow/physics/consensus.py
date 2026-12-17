"""三模型独立评分、分歧度与防骗白话诊断。

设计原则
--------
1. **三模型各自独立跑完整条光路**，各自出分，不做"先平均云量再打分"
   ——那样会产生虚假的一致性。
2. **缺模型不报错**：某模型超时或数据缺失时，对剩余模型权重归一化。
3. **分歧要说人话**：极差大时明确标红，不给用户虚假确定性。
4. **诊断必须带数据**：每条原因都要有具体数字（多少公里、云量多少、分差多少），
   拒绝"天气复杂"这类空洞套话。

本模块是纯函数，不碰网络，不依赖具体数据源，Python 与 JS 双端同源。
"""

from __future__ import annotations

import math
import statistics
from dataclasses import dataclass, field

#: 模型显示名（诊断里用，避免暴露内部标识）。
MODEL_LABELS: dict[str, str] = {
    "ecmwf_ifs025": "ECMWF",
    "icon_seamless": "ICON",
    "gfs_seamless": "GFS",
}

#: 默认权重。缺失模型时对剩余权重归一化。
DEFAULT_WEIGHTS: dict[str, float] = {
    "ecmwf_ifs025": 0.45,
    "icon_seamless": 0.30,
    "gfs_seamless": 0.25,
}

#: 置信度阈值（模型极差，单位：分）。
CONFIDENCE_HIGH_MAX = 15.0
CONFIDENCE_MEDIUM_MAX = 28.0

#: 万里无云时火烧云得分上限。严格低于 20。
#: 单一来源（B6）：从 raymarch 导入，不再重复定义。
from .raymarch import CLEAR_SKY_SCORE_CAP  # noqa: E402  isort:skip

#: 地形遮挡仰角超过此值必须输出诊断文案。
TERRAIN_DIAGNOSIS_MIN_DEG = 1.0


@dataclass
class ModelOutcome:
    """单个模型的评分结果。"""

    model: str
    score: float | None = None
    vividness: float | None = None
    transmittance: float | None = None
    canvas: float | None = None
    is_clear_sky: bool = False
    blocked_reason: str = ""
    blocking_distance_km: float | None = None
    horizon_alpha_deg: float = 0.0
    peak_time: str = ""
    glow_color: str = ""
    weight: float = 0.0
    error: str = ""

    @property
    def ok(self) -> bool:
        return self.score is not None and not self.error

    @property
    def label(self) -> str:
        return MODEL_LABELS.get(self.model, self.model)


@dataclass
class Consensus:
    """三模型合成结果。"""

    score: float | None = None
    vividness: float | None = None
    confidence: str = "unknown"
    spread_points: float = 0.0
    std_points: float = 0.0
    models: list[ModelOutcome] = field(default_factory=list)
    verdict: str = ""
    diagnosis: list[str] = field(default_factory=list)
    is_clear_sky: bool = False
    sky_type: str = ""

    def to_dict(self) -> dict:
        return {
            "score": None if self.score is None else round(self.score, 1),
            "vividness": None if self.vividness is None else round(self.vividness, 3),
            "confidence": self.confidence,
            "spreadPoints": round(self.spread_points, 1),
            "stdPoints": round(self.std_points, 2),
            "isClearSky": self.is_clear_sky,
            "skyType": self.sky_type,
            "verdict": self.verdict,
            "diagnosis": list(self.diagnosis),
            "models": [{
                "model": m.model,
                "label": m.label,
                "weight": round(m.weight, 3),
                "score": None if m.score is None else round(m.score, 1),
                "vividness": None if m.vividness is None else round(m.vividness, 3),
                "transmittance": (None if m.transmittance is None
                                  else round(m.transmittance, 4)),
                "canvas": None if m.canvas is None else round(m.canvas, 4),
                "isClearSky": m.is_clear_sky,
                "blockedReason": m.blocked_reason,
                "blockingDistanceKm": (None if m.blocking_distance_km is None
                                       else round(m.blocking_distance_km, 1)),
                "horizonAlphaDeg": round(m.horizon_alpha_deg, 3),
                "peakTime": m.peak_time,
                "glowColor": m.glow_color,
                "error": m.error,
            } for m in self.models],
        }


def confidence_level(scores: list[float]) -> tuple[str, float, float]:
    """按模型极差判定共识度。

    * ``high``：极差 ≤ 15，三家基本一致
    * ``medium``：15 < 极差 ≤ 28，有分歧但可参考
    * ``low``：极差 > 28，分歧很大，谨防翻车

    不足两个模型时返回 ``unknown``（无法判断分歧）。
    """
    if len(scores) < 2:
        return ("unknown", 0.0, 0.0)
    spread = max(scores) - min(scores)
    std = statistics.pstdev(scores)
    if spread <= CONFIDENCE_HIGH_MAX:
        level = "high"
    elif spread <= CONFIDENCE_MEDIUM_MAX:
        level = "medium"
    else:
        level = "low"
    return (level, spread, std)


def blend_score(outcomes: list[ModelOutcome]) -> tuple[float | None, float | None]:
    """按权重合成综合分，缺失模型时对剩余权重归一化。

    返回 ``(score, vividness)``；一个可用模型都没有时返回 ``(None, None)``。
    """
    usable = [o for o in outcomes if o.ok and o.score is not None]
    if not usable:
        return (None, None)

    wsum = sum(o.weight for o in usable)
    if wsum <= 0:
        # 权重全为 0（调用方没给权重）时退回等权
        wsum = float(len(usable))
        weights = [1.0] * len(usable)
    else:
        weights = [o.weight for o in usable]

    score = sum(o.score * w for o, w in zip(usable, weights)) / wsum

    # 鲜艳度按**有值模型**的权重归一化（B2）。
    # 旧版分母用全部可用模型的 wsum，分子只加有鲜艳度的模型，
    # 缺一家时会被系统性低估（例：两家各 1.0、权重 0.45/0.30，
    # 旧版得 (0.45+0.30)/0.75 = 1.0 其实对；但只有一家有值时
    # 旧版得 0.45/0.75 = 0.6，被砍了 40%）。
    vivid_pairs = [(o.vividness, w) for o, w in zip(usable, weights)
                   if o.vividness is not None]
    if vivid_pairs:
        vsum = sum(v * w for v, w in vivid_pairs)
        wv = sum(w for _, w in vivid_pairs)
        vivid = vsum / wv if wv > 0 else None
    else:
        vivid = None
    return (score, vivid)


def _sky_type(outcomes: list[ModelOutcome]) -> tuple[bool, str, bool]:
    """判断是否万里无云，以及天空类型标签。

    返回 ``(是否全体晴空, 天空类型标签, 是否存在分歧)``。

    只有**全部**模型都报万里无云才判晴空并封顶。
    只要有任一模型报出可用画布（哪怕只有一家），就保留真实加权分，
    绝不把综合分硬压回 15 —— 那会掩盖分歧，让用户以为"三家都说没戏"。

    实测踩坑（2026-12-13 广州日落）：ECMWF 15 / ICON 73.1 / GFS 15，
    多数票判晴空后综合分被压成 15.0，而真实加权分是 32.4。
    用户看到 15 分会以为三家一致，实际 ICON 报的是大烧。
    """
    usable = [o for o in outcomes if o.ok]
    if not usable:
        return (False, "", False)

    clear_count = sum(1 for o in usable if o.is_clear_sky)
    unanimous = clear_count == len(usable)
    split = 0 < clear_count < len(usable)

    if unanimous:
        return (True, "晴空微霞 / 维纳斯带", False)
    if split:
        # 分歧：少数模型报晴空，多数报晴空但有一家不认同
        return (False, "", True)
    return (False, "", False)


def _verdict(score: float | None, confidence: str, is_clear: bool,
             blocked: bool) -> str:
    """一句话结论。"""
    if score is None:
        return "数据不足，无法判断"
    if is_clear:
        return "晴空微霞，缺少成片的受光云层"
    if score >= 75:
        if confidence == "low":
            return "有机会烧起来，但三套模型分歧大，出门前看一眼卫星云图"
        return "值得蹲守，云和光都配合"
    if score >= 55:
        if confidence == "low":
            return "有希望，但预报数据存在分歧，出发前先看云图"
        return "值得去看看"
    if score >= 35:
        if blocked:
            return "云层挡了一部分，有缝隙可以碰碰运气"
        return "一般，顺路可以看，专程跑要斟酌"
    if score >= 20:
        if blocked:
            return "红光被挡了大半，不建议专程跑，顺路看一眼就行"
        return "机会不大，只有很窄的窗口"
    if confidence == "low":
        return "按模型数据看机会很小，不建议专程跑"
    return "条件很差，不建议专程前往"

def _diagnosis(outcomes: list[ModelOutcome], consensus_score: float | None,
               confidence: str, spread: float, is_clear: bool,
               terrain_alpha_deg: float, terrain_distance_km: float | None,
               gfs_visibility_m: float | None, fog_risk: bool,
               sunrise_advance_min: float | None,
               event_kind: str = "sunset") -> list[str]:
    """生成 2~3 条带具体数据的物理原因。"""
    lines: list[str] = []
    usable = [o for o in outcomes if o.ok]

    # 1) 上游挡光（最重要，排在最前）
    blockers = [o for o in usable if o.blocked_reason]
    if blockers:
        # 取挡光最严重的那家（透射率最低）
        worst = min(blockers, key=lambda o: (o.transmittance if o.transmittance is not None
                                             else 1.0))
        lines.append(worst.blocked_reason)

    # 2) 模型分歧
    event_phrase = "日出" if event_kind == "sunrise" else "日落"
    if confidence == "low" and len(usable) >= 2:
        parts = ", ".join(f"{o.label} {o.score:.0f}" for o in usable if o.score is not None)
        lines.append(
            f"三家气象模型分歧达 {spread:.0f} 分（{parts}），"
            f"建议{event_phrase}前 1 小时打开实时卫星云图确认云带位置"
        )
    elif confidence == "medium" and len(usable) >= 2:
        lines.append(f"模型存在中等分歧（极差 {spread:.0f} 分），预报有不确定性")

    # 3) 地形遮挡：alpha >= 1.0° 时必须输出明确文案
    # 方向按事件类型区分（B3）：日出事件在东侧，日落事件在西侧。
    side = "东侧" if event_kind == "sunrise" else "西侧"
    event_word = "日出" if event_kind == "sunrise" else "日落"
    if terrain_alpha_deg >= TERRAIN_DIAGNOSIS_MIN_DEG:
        d_txt = (f"{terrain_distance_km:.0f} km 处" if terrain_distance_km else "太阳方向")
        # 日落被西侧山体遮挡 → 太阳提前落到山后，见日落提前；
        # 日出被东侧山体遮挡 → 太阳推迟越过山脊，见日出推迟。
        adv_verb = "推迟" if event_kind == "sunrise" else "提前"
        adv = (f"，实际见{event_word}比平地{adv_verb}约 {sunrise_advance_min:.0f} 分钟"
               if sunrise_advance_min and sunrise_advance_min > 0.5 else "")
        lines.append(
            f"{side}地形遮挡约 {terrain_alpha_deg:.1f}°（{d_txt}），"
            f"贴地燃烧窗口被压缩{adv}"
        )
    elif terrain_alpha_deg > 0.05:
        d_txt = (f"{terrain_distance_km:.0f} km 处" if terrain_distance_km else "太阳方向")
        lines.append(
            f"太阳方向 {d_txt}有轻微山体遮挡约 {terrain_alpha_deg:.2f}°，影响有限"
        )

    # 4) 雾霾
    if fog_risk and gfs_visibility_m is not None:
        lines.append(
            f"GFS 能见度仅 {gfs_visibility_m:.0f} m，存在局地大雾或低云风险，"
            f"实际看到的会偏灰"
        )

    # 5) 万里无云
    if is_clear:
        lines.append(
            "本地中高云总和不足 8%，没有可受光的画布云，"
            "霞光以干净的粉紫天际线为主"
        )

    # 6) 模型缺失
    missing = [o for o in outcomes if not o.ok]
    if missing:
        names = "、".join(o.label for o in missing)
        lines.append(f"{names} 未返回可评分数据，综合分仅基于其余模型")

    # 兜底：一条都没有时按有值模型的平均透射率与本地画布量说明分数来源，不编原因
    if not lines:
        if consensus_score is not None:
            t_vals = [o.transmittance for o in usable
                      if o.transmittance is not None and math.isfinite(o.transmittance)]
            c_vals = [o.canvas for o in usable
                      if o.canvas is not None and math.isfinite(o.canvas)]
            if t_vals and c_vals:
                t_avg = sum(t_vals) / len(t_vals)
                c_avg = sum(c_vals) / len(c_vals)
                if t_avg < 0.35:
                    weak = "上游 400 km 光路透射偏低"
                elif c_avg < 0.25:
                    weak = "本地可受光云量偏少"
                else:
                    weak = "云量与透射的配合"
                lines.append(
                    f"综合分 {consensus_score:.0f}：光路平均透射 {t_avg * 100:.0f}%，"
                    f"本地可受光云量 {c_avg * 100:.0f}%，主要受{weak}影响"
                )
            else:
                lines.append(
                    f"综合分 {consensus_score:.0f}，由在线模型的云量、透射率与遮挡计算加权得出"
                )
        else:
            lines.append("三套模型都没有返回可评分的数据")

    return lines[:3]


def build_consensus(
    outcomes: list[ModelOutcome],
    terrain_alpha_deg: float = 0.0,
    terrain_distance_km: float | None = None,
    gfs_visibility_m: float | None = None,
    fog_risk: bool = False,
    sunrise_advance_min: float | None = None,
    event_kind: str = "sunset",
) -> Consensus:
    """合成三模型结果并生成防骗诊断。

    所有输入都是可选的：缺地形、缺能见度都不会报错，只是少一条诊断。
    """
    score, vivid = blend_score(outcomes)
    usable_scores = [o.score for o in outcomes if o.ok and o.score is not None]
    level, spread, std = confidence_level(usable_scores)

    is_clear, sky_type, clear_split = _sky_type(outcomes)

    # 万里无云时严格压低得分——但只在**三家全部**报晴空时封顶。
    # 有分歧时保留真实加权分，分歧由诊断文案说明，不靠压分掩盖。
    if is_clear and score is not None:
        score = min(score, CLEAR_SKY_SCORE_CAP)

    blocked = any(o.blocked_reason for o in outcomes if o.ok)

    diag = _diagnosis(
        outcomes, score, level, spread, is_clear,
        terrain_alpha_deg, terrain_distance_km,
        gfs_visibility_m, fog_risk, sunrise_advance_min, event_kind,
    )

    # 晴空判定有分歧时，必须明确说明（否则综合分会被误读成"三家一致"）
    if clear_split:
        clear_names = [o.label for o in outcomes if o.ok and o.is_clear_sky]
        nonclear = [o for o in outcomes if o.ok and not o.is_clear_sky]
        best = max(nonclear, key=lambda o: o.score if o.score is not None else 0.0)
        best_score = best.score if best.score is not None else 0.0
        # 只有分数够看才说"有可用画布"，否则会把 0 分说成有戏
        if best_score >= 20:
            tail = f"但 {best.label} 报 {best_score:.0f} 分（有可用画布），"
        else:
            tail = (f"但 {best.label} 不判晴空（{best_score:.0f} 分，"
                    f"被云层挡光或本地阴天），")
        diag.insert(0, (
            f"晴空判定有分歧：{'、'.join(clear_names)} 报无画布云，"
            f"{tail}综合分按权重保留真实值，务必看卫星云图确认"
        ))
        diag = diag[:3]

    return Consensus(
        score=score,
        vividness=vivid,
        confidence=level,
        spread_points=spread,
        std_points=std,
        models=list(outcomes),
        verdict=_verdict(score, level, is_clear, blocked),
        diagnosis=diag,
        is_clear_sky=is_clear,
        sky_type=sky_type,
    )


def event_advance_minutes(horizon_alpha_deg: float, latitude_deg: float,
                          sun_azimuth_deg: float) -> float:
    """山体遮挡让见日出/日落比平地提前多少分钟。

    对日出与日落都成立（B4 旧名 ``sunrise_advance_minutes`` 语义偏窄）：
    地形把地平线抬高 alpha 度，太阳要再沉 alpha 度才落到山脊后。
    ``sun_azimuth_deg`` 传入该事件的实际方位角即可。

    太阳高度角变化率（度/分钟）近似为::

        dh/dt ≈ 0.25°/min × cos(lat) × |sin(az)|

    其中 ``sin(az)`` 是太阳方位角与正东/正西的夹角因子：太阳在正东或正西
    （az = 90° 或 270°）时升落最快，斜向升落时慢。

    遮挡仰角 alpha 需要的时间 = alpha / (dh/dt)。
    """
    if horizon_alpha_deg <= 0:
        return 0.0
    lat_r = math.radians(max(-89.9, min(89.9, latitude_deg)))
    az_r = math.radians(sun_azimuth_deg)
    rate = 0.25 * math.cos(lat_r) * abs(math.sin(az_r))
    if rate <= 1e-6:
        return 0.0
    return horizon_alpha_deg / rate


#: 旧名别名（B4 改名后向后兼容）。
sunrise_advance_minutes = event_advance_minutes
