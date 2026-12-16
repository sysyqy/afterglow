"""预报主流程：从 Open-Meteo 多模型光路到霞光评分。

流程
----
1. 算太阳事件：今天/明天的日出与日落时刻（含黄金时刻、蓝调时刻）
2. 对每个事件算出**精确太阳方位角**，沿该方向生成 400 km 光路采样点
3. 抓取：观测点全字段 + 远方点精简字段（三模型）+ 地形高程 + CAMS 气溶胶
4. 三模型各自独立跑光路算法，产出各自评分与分歧度
5. 输出前端消费的 JSON

关于融合的诚实说明
------------------
旧版把 15 个数据中心的云量简单平均，会产生"虚假的一致性"。
现在 ECMWF / ICON / GFS **各自独立跑完整条光路**，各自出分，
再按权重合成综合分，并显式输出模型分歧度（``spread``）。
分歧大时在 ``caveats`` 里明说，不给用户虚假确定性。

天文与地形用原始精确坐标
------------------------
Open-Meteo 会把请求坐标吸附到模型网格（实测广州塔偏移 14.1 km）。
太阳位置与地形遮挡一律用用户输入的原始坐标；光路采样点则用接口
返回的实际坐标重算沿方位角的真实距离。详见 :mod:`.data.openmeteo`。
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from .astro.solar import SolarEvents, solar_events, solar_position
from .data.models import MODELS, MODEL_WEIGHTS, Aerosol, SiteData
from .data.openmeteo import fetch_site_data
from .data.visibility import equivalent_visibility_km
from .physics.consensus import (
    ModelOutcome,
    build_consensus,
    sunrise_advance_minutes,
)
from .physics.raymarch import (
    build_timeline,
    raymarch,
    raymarch_score,
    summarize_timeline,
)
from .scoring.model import Conditions, score_conditions

logger = logging.getLogger(__name__)

__all__ = ["Location", "ForecastBundle", "build_forecast"]


@dataclass(frozen=True)
class Location:
    """预报地点。"""

    name: str
    latitude: float
    longitude: float
    utc_offset_hours: float = 8.0
    elevation_m: float = 0.0
    country: str = ""

    @property
    def tz_label(self) -> str:
        sign = "+" if self.utc_offset_hours >= 0 else "-"
        return f"UTC{sign}{abs(self.utc_offset_hours):g}"


@dataclass
class ModelResult:
    """单个模型的独立光路评分结果。"""

    model: str
    score: float | None = None
    vividness: float | None = None
    grade: str = ""
    glow_color: str = ""
    sky_color: str = ""
    blocked_reason: str = ""
    weight: float = 0.0
    #: 遮挡类型：""/overcast_local/blocked_upstream
    block_type: str = ""
    transmittance: float | None = None
    canvas: float | None = None
    is_clear_sky: bool = False
    horizon_alpha_deg: float = 0.0

    def to_dict(self) -> dict:
        return {
            "model": self.model,
            "weight": round(self.weight, 3),
            "score": None if self.score is None else round(self.score, 1),
            "vividness": None if self.vividness is None else round(self.vividness, 3),
            "grade": self.grade,
            "glowColor": self.glow_color,
            "skyColor": self.sky_color,
            "blockedReason": self.blocked_reason,
            "blockType": self.block_type,
            "transmittance": None if self.transmittance is None else round(self.transmittance, 4),
            "canvas": None if self.canvas is None else round(self.canvas, 4),
            "isClearSky": self.is_clear_sky,
            "horizonAlphaDeg": round(self.horizon_alpha_deg, 3),
        }


@dataclass
class EventForecast:
    """一个事件（日出或日落）的完整预报。"""

    kind: str
    when: datetime
    azimuth_deg: float
    elevation_deg: float
    solar: SolarEvents
    consensus_score: float | None = None
    consensus_vividness: float | None = None
    verdict: str = ""
    diagnosis: list[str] = field(default_factory=list)
    sky_type: str = ""
    models: list[ModelResult] = field(default_factory=list)
    confidence: str = "unknown"
    spread_points: float = 0.0
    std_points: float = 0.0
    terrain_horizon_deg: float = 0.0
    terrain_blocking_km: float | None = None
    sunrise_advance_min: float = 0.0
    gfs_visibility_m: float | None = None
    low_visibility_fog_risk: bool = False
    aod_source: str = "fallback"
    timeline: list[dict] = field(default_factory=list)
    timeline_summary: dict = field(default_factory=dict)
    caveats: list[str] = field(default_factory=list)

    def to_dict(self, utc_offset_hours: float) -> dict:
        return {
            "kind": self.kind,
            "when": self.when.isoformat() + "Z",
            "whenLocal": (self.when + timedelta(hours=utc_offset_hours)).isoformat(),
            "azimuthDeg": round(self.azimuth_deg, 3),
            "sunElevationDeg": round(self.elevation_deg, 3),
            "score": None if self.consensus_score is None else round(self.consensus_score, 1),
            "vividness": (None if self.consensus_vividness is None
                          else round(self.consensus_vividness, 3)),
            "verdict": self.verdict,
            "diagnosis": list(self.diagnosis),
            "skyType": self.sky_type,
            "models": [m.to_dict() for m in self.models],
            "confidence": self.confidence,
            "spreadPoints": round(self.spread_points, 1),
            "stdPoints": round(self.std_points, 2),
            "terrainHorizonDeg": round(self.terrain_horizon_deg, 3),
            "terrainBlockingKm": (None if self.terrain_blocking_km is None
                                  else round(self.terrain_blocking_km, 1)),
            "sunriseAdvanceMin": round(self.sunrise_advance_min, 1),
            "gfsVisibilityM": self.gfs_visibility_m,
            "lowVisibilityFogRisk": self.low_visibility_fog_risk,
            "aodSource": self.aod_source,
            "timeline": self.timeline,
            "timelineSummary": self.timeline_summary,
            "caveats": list(self.caveats),
        }


@dataclass
class ForecastBundle:
    """一次预报的完整产物。"""

    location: Location
    generated_at: datetime
    solar: dict[str, SolarEvents]
    events: list[EventForecast]
    elapsed_s: float = 0.0
    bytes_downloaded: int = 0
    warnings: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "generated_at": self.generated_at.isoformat() + "Z",
            "location": {
                "name": self.location.name,
                "latitude": self.location.latitude,
                "longitude": self.location.longitude,
                "timezone": self.location.tz_label,
                "elevation_m": self.location.elevation_m,
                "country": self.location.country,
            },
            "solar": {
                day: _events_to_dict(ev, self.location.utc_offset_hours)
                for day, ev in self.solar.items()
            },
            "events": [e.to_dict(self.location.utc_offset_hours) for e in self.events],
            "stats": {
                "models_total": len(MODELS),
                "models_ok": sum(
                    1 for e in self.events for m in e.models if m.score is not None
                ),
                "bytes": self.bytes_downloaded,
                "elapsed_s": round(self.elapsed_s, 2),
            },
            "warnings": self.warnings,
        }


def _events_to_dict(ev: SolarEvents, utc_offset: float) -> dict:
    def fmt(dt: datetime | None) -> str | None:
        return None if dt is None else dt.isoformat() + "Z"

    return {
        "sunrise": fmt(ev.sunrise),
        "sunset": fmt(ev.sunset),
        "solar_noon": fmt(ev.solar_noon),
        "golden_hour_start": fmt(ev.golden_hour_start),
        "golden_hour_end": fmt(ev.golden_hour_end),
        "civil_dawn": fmt(ev.civil_dawn),
        "civil_dusk": fmt(ev.civil_dusk),
        "nautical_dawn": fmt(ev.nautical_dawn),
        "nautical_dusk": fmt(ev.nautical_dusk),
        "astronomical_dawn": fmt(ev.astronomical_dawn),
        "astronomical_dusk": fmt(ev.astronomical_dusk),
        "blue_hour_start": fmt(ev.blue_hour_start),
        "blue_hour_end": fmt(ev.blue_hour_end),
        "daylight_hours": (None if ev.daylight_seconds is None
                           else round(ev.daylight_seconds / 3600, 3)),
        "polar_day": ev.polar_day,
        "polar_night": ev.polar_night,
        "utc_offset": utc_offset,
    }


def _local_date_for(now: datetime, location: Location, day_offset: int) -> datetime:
    """把 UTC 现在时刻换算成当地日期并偏移 day_offset 天。"""
    local = now + timedelta(hours=location.utc_offset_hours)
    local = local.replace(hour=0, minute=0, second=0, microsecond=0)
    return local + timedelta(days=day_offset)


def _local_key(when: datetime, utc_offset_hours: float) -> str:
    """UTC 时刻 → 接口本地时间轴上的键（``YYYY-MM-DDTHH:00``）。"""
    local = when + timedelta(hours=utc_offset_hours)
    return f"{local:%Y-%m-%d}T{local.hour:02d}:00"


def _model_ray_points(data: SiteData, model: str, time_index: int) -> list[dict] | None:
    """抽出单个模型在事件时刻的整条光路采样点。

    云量从 0~100 的百分数转成 0~1；任一关键字段缺失则该点按 0 处理，
    三层云全为 null 时返回 ``None``（该模型不可评分）。
    """
    pts: list[dict] = []
    any_cloud = False
    for p in data.ray.points:
        sample = p.model(model)
        if sample is None:
            return None

        def get(var: str) -> float | None:
            return sample.at(var, time_index)

        cl, cm, ch = get("cloud_cover_low"), get("cloud_cover_mid"), get("cloud_cover_high")
        if cl is not None or cm is not None or ch is not None:
            any_cloud = True
        pts.append({
            "distance_km": p.distance_km,
            "cloud_low": (cl or 0.0) / 100.0,
            "cloud_mid": (cm or 0.0) / 100.0,
            "cloud_high": (ch or 0.0) / 100.0,
            "precipitation_mm": get("precipitation") or 0.0,
        })

    return pts if any_cloud else None


def _site_conditions(
    data: SiteData, model: str, time_index: int, when: datetime,
    latitude: float, longitude: float, aerosol: Aerosol | None,
) -> Conditions | None:
    """为单个模型构造旧的单点评分输入（保留作为鲜艳度与颜色的补充信息）。

    能见度**不读接口值**——ECMWF 与 ICON 的 ``visibility`` 整段为 null，
    缺省硬填会掩盖雾霾。统一用 Koschmieder 关系式由该模型自己的湿度、
    降水和共享的 CAMS AOD 推算，三家口径一致。
    """
    site = data.ray.site
    if site is None:
        return None
    sample = site.model(model)
    if sample is None:
        return None

    def get(var: str) -> float | None:
        return sample.at(var, time_index)

    rh2m = get("relative_humidity_2m")
    precip = get("precipitation")
    aod = aerosol.aod_550 if aerosol is not None else None
    vis_km = equivalent_visibility_km(aod, rh2m, precip)

    rh700 = get("relative_humidity_700hPa")
    pressure = get("surface_pressure")

    return Conditions(
        latitude=latitude,
        longitude=longitude,
        when=when,
        cloud_low=(get("cloud_cover_low") or 0.0) / 100.0,
        cloud_mid=(get("cloud_cover_mid") or 0.0) / 100.0,
        cloud_high=(get("cloud_cover_high") or 0.0) / 100.0,
        aod_550=aod if aod is not None else 0.15,
        visibility_km=vis_km,
        humidity=(rh2m / 100.0) if rh2m is not None else 0.6,
        precipitation_mm=precip or 0.0,
        pressure_hpa=pressure if pressure is not None else 1013.25,
        rh_700=(rh700 / 100.0) if rh700 is not None else None,
        # 静风 0 是有效值，不能被 `or` 当缺测（B1）
        wind_speed_ms=((
            get("wind_speed_10m") if get("wind_speed_10m") is not None else 10.0
        ) / 3.6),
    )


def build_forecast(
    location: Location,
    now: datetime | None = None,
    # 只算今明两天的事件，请求 2 天足够（B8：旧值 3 多拉一天无用数据）
    forecast_days: int = 2,
) -> ForecastBundle:
    """生成某地点的朝晚霞预报。

    天文与地形用 ``location`` 的原始精确坐标；光路采样点用接口返回的
    实际坐标重算真实距离。
    """
    import time as _time
    t0 = _time.time()
    now = now or datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)
    warnings: list[str] = []
    total_bytes = 0

    # 1. 太阳事件
    solar: dict[str, SolarEvents] = {}
    for d in (0, 1):
        local_date = _local_date_for(now, location, d)
        key = local_date.strftime("%Y-%m-%d")
        solar[key] = solar_events(local_date, location.latitude, location.longitude,
                                  elevation_m=location.elevation_m,
                                  utc_offset_hours=location.utc_offset_hours)

    # 2. 确定事件，**只保留尚未发生的**（严格区分已过去与未来）
    targets: list[tuple[str, str, datetime]] = []
    for key, ev in solar.items():
        if ev.sunrise and ev.sunrise > now:
            targets.append((key, "sunrise", ev.sunrise))
        if ev.sunset and ev.sunset > now:
            targets.append((key, "sunset", ev.sunset))
    targets.sort(key=lambda x: x[2])

    if not targets:
        warnings.append("该地点当前处于极昼或极夜，或今明两天的事件均已过去")
        return ForecastBundle(
            location=location, generated_at=now, solar=solar, events=[],
            elapsed_s=_time.time() - t0, warnings=warnings,
        )

    # 3. 逐事件抓数据 + 三模型独立评分
    events: list[EventForecast] = []
    for key, kind, when in targets:
        pos = solar_position(when, location.latitude, location.longitude)
        azimuth = pos.azimuth_deg

        try:
            data = fetch_site_data(location.latitude, location.longitude, azimuth,
                                   forecast_days=forecast_days)
        except Exception as exc:  # noqa: BLE001
            warnings.append(f"{key} {kind} 数据抓取失败：{type(exc).__name__}: {exc}")
            continue
        total_bytes += data.bytes_downloaded
        warnings.extend(data.warnings)

        idx = data.ray.time_index(_local_key(when, location.utc_offset_hours))
        if idx < 0:
            warnings.append(f"{key} {kind} 时刻 {when.isoformat()}Z 不在预报序列内")
            continue

        terrain = data.terrain
        horizon = terrain.horizon_deg if terrain is not None else 0.0
        aod = data.aerosol.aod_550 if data.aerosol is not None else 0.15

        # ---- 三模型各自独立跑 400 km 光路
        outcomes: list[ModelOutcome] = []
        model_details: list[ModelResult] = []
        for m in MODELS:
            pts = _model_ray_points(data, m, idx)
            if pts is None:
                outcomes.append(ModelOutcome(
                    model=m, error=f"{m} 未返回可用的光路云量",
                    weight=MODEL_WEIGHTS.get(m, 0.0),
                ))
                model_details.append(ModelResult(
                    model=m, blocked_reason=f"{m} 未返回可用的光路云量",
                    weight=MODEL_WEIGHTS.get(m, 0.0),
                ))
                continue

            res = raymarch(pos.elevation_deg, pts, horizon, event_kind=kind)
            score = raymarch_score(res, aod)

            # 鲜艳度与颜色：从旧单点模型取（保留光学色度学）
            vivid = None
            glow_hex = ""
            grade = ""
            cond = _site_conditions(data, m, idx, when, location.latitude,
                                    location.longitude, data.aerosol)
            if cond is not None:
                try:
                    fc = score_conditions(cond, kind=kind)
                    vivid = fc.vividness
                    glow_hex = fc.glow_color.hex
                    grade = fc.grade
                except Exception as exc:  # noqa: BLE001
                    # B5：旧版 `pass` 静默吞掉异常，鲜艳度悄悄变空。
                    # 现在记进 warnings，界面会显示"鲜艳度缺失"。
                    warnings.append(
                        f"{key} {kind} {m} 鲜艳度计算失败：{type(exc).__name__}: {exc}"
                    )

            outcomes.append(ModelOutcome(
                model=m,
                score=score,
                vividness=vivid,
                transmittance=res.transmittance,
                canvas=res.canvas_local,
                is_clear_sky=res.is_clear_sky,
                blocked_reason=res.blocked_reason,
                blocking_distance_km=res.blocking_distance_km,
                horizon_alpha_deg=res.horizon_alpha_deg,
                glow_color=glow_hex,
                weight=MODEL_WEIGHTS.get(m, 0.0),
            ))
            model_details.append(ModelResult(
                model=m,
                score=score,
                vividness=vivid,
                grade=grade,
                glow_color=glow_hex,
                weight=MODEL_WEIGHTS.get(m, 0.0),
                block_type=res.block_type,
                transmittance=res.transmittance,
                canvas=res.canvas_local,
                is_clear_sky=res.is_clear_sky,
                horizon_alpha_deg=res.horizon_alpha_deg,
            ))

        # ---- 合成：加权综合分 + 分歧度 + 防骗诊断
        adv_min = event_advance_minutes(horizon, location.latitude, azimuth)
        cons = build_consensus(
            outcomes,
            terrain_alpha_deg=horizon,
            terrain_distance_km=(terrain.blocking_distance_km if terrain is not None else None),
            gfs_visibility_m=data.gfs_visibility_m,
            fog_risk=data.low_visibility_fog_risk,
            sunrise_advance_min=adv_min,
            event_kind=kind,
        )

        if cons.score is None:
            warnings.append(f"{key} {kind}：三套模型都没有返回可评分的数据")

        # ---- 时间轴：用权重最大的那个模型的光路
        timeline: list[dict] = []
        timeline_summary: dict = {}
        best_pts = None
        for m in MODELS:
            pts = _model_ray_points(data, m, idx)
            if pts is not None:
                best_pts = pts
                break
        if best_pts is not None:
            try:
                timeline = build_timeline(
                    when, location.latitude, location.longitude,
                    location.utc_offset_hours, best_pts, horizon, aod, kind, 3,
                )
                timeline_summary = summarize_timeline(timeline)
            except Exception as exc:  # noqa: BLE001
                warnings.append(f"{key} {kind} 时间轴推演失败：{type(exc).__name__}: {exc}")

        events.append(EventForecast(
            kind=kind,
            when=when,
            azimuth_deg=azimuth,
            elevation_deg=pos.elevation_deg,
            solar=solar[key],
            consensus_score=cons.score,
            consensus_vividness=cons.vividness,
            verdict=cons.verdict,
            diagnosis=cons.diagnosis,
            sky_type=cons.sky_type,
            models=model_details,
            confidence=cons.confidence,
            spread_points=cons.spread_points,
            std_points=cons.std_points,
            terrain_horizon_deg=horizon,
            terrain_blocking_km=(terrain.blocking_distance_km if terrain is not None else None),
            sunrise_advance_min=adv_min,
            gfs_visibility_m=data.gfs_visibility_m,
            low_visibility_fog_risk=data.low_visibility_fog_risk,
            aod_source=data.aerosol.source if data.aerosol is not None else "fallback",
            timeline=timeline,
            timeline_summary=timeline_summary,
            caveats=list(cons.diagnosis),
        ))
        logger.info("  %s %s: %d/%d 模型可评分  共识=%s  极差=%.1f  综合分=%s",
                    key, kind, sum(1 for o in outcomes if o.ok), len(MODELS),
                    cons.confidence, cons.spread_points,
                    "N/A" if cons.score is None else f"{cons.score:.1f}")

    return ForecastBundle(
        location=location,
        generated_at=now,
        solar=solar,
        events=events,
        elapsed_s=_time.time() - t0,
        bytes_downloaded=total_bytes,
        warnings=warnings,
    )

