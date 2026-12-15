"""物理层：400 km 球面光路积分、地形修正、分分钟时间轴、三模型共识。"""

from .consensus import (
    CONFIDENCE_HIGH_MAX,
    CONFIDENCE_MEDIUM_MAX,
    DEFAULT_WEIGHTS,
    MODEL_LABELS,
    Consensus,
    ModelOutcome,
    blend_score,
    build_consensus,
    confidence_level,
    sunrise_advance_minutes,
)
from .raymarch import (
    CANVAS_QUALITY,
    CLEAR_SKY_CANVAS_THRESHOLD,
    CLEAR_SKY_SCORE_CAP,
    CLOUD_BASE_KM,
    CLOUD_TOP_KM,
    HORIZON_ALPHA_MAX_DEG,
    LOCAL_CANVAS_MAX_KM,
    LOW_CLOUD_OCCLUSION_THRESHOLD,
    UPSTREAM_MIN_KM,
    RaymarchResult,
    RaySegment,
    build_timeline,
    ray_height_km,
    raymarch,
    raymarch_score,
    segment_transmittance,
    summarize_timeline,
)

__all__ = [
    # 光路
    "CANVAS_QUALITY", "CLEAR_SKY_CANVAS_THRESHOLD", "CLEAR_SKY_SCORE_CAP",
    "CLOUD_BASE_KM", "CLOUD_TOP_KM", "HORIZON_ALPHA_MAX_DEG",
    "LOCAL_CANVAS_MAX_KM", "LOW_CLOUD_OCCLUSION_THRESHOLD", "UPSTREAM_MIN_KM",
    "RaymarchResult", "RaySegment", "build_timeline", "ray_height_km",
    "raymarch", "raymarch_score", "segment_transmittance", "summarize_timeline",
    # 共识
    "CONFIDENCE_HIGH_MAX", "CONFIDENCE_MEDIUM_MAX", "DEFAULT_WEIGHTS",
    "MODEL_LABELS", "Consensus", "ModelOutcome", "blend_score",
    "build_consensus", "confidence_level", "sunrise_advance_minutes",
]
