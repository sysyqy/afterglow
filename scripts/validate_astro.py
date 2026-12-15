#!/usr/bin/env python3
"""天文模块自检。

硬断言只认两类基准：

1. **NREL SPA 官方标准测试向量**（误差 < 0.01°）—— 这是外部权威基准，
   独立于本实现，不可能被"自己跟自己对"蒙混。
2. **内部物理不变量** —— 不依赖外部数据也能验证的物理规律：
   大气折射使日落延后、同一地点日落晚于日出、夏至昼长最长、
   极夜不抛异常且无日出日落、高海拔俯角使日落延后。

刻意不做的事
------------
**不用 Open-Meteo API 当通过门槛。** 旧版拿"无折射的 Open-Meteo"当基准，
而本模块计入大气折射，两者有 54~119 秒的系统差（物理差异不是误差），
导致 run 49089418423 在阈值 90 秒下失败。

Open-Meteo 交叉验证保留为**非阻塞参考信息**打印，不参与判定。

用法::

    python scripts/validate_astro.py              # 只跑硬断言（离线可用）
    python scripts/validate_astro.py --cross-check # 额外跑 Open-Meteo 对照（需联网）
"""

from __future__ import annotations

import argparse
import math
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from afterglow.astro.solar import (  # noqa: E402
    NREL_SPA_REFERENCE,
    solar_events,
    solar_position,
)
from afterglow.physics.raymarch import (  # noqa: E402
    dip_angle_deg,
    pressure_at_elevation_hpa,
)

#: 硬断言容差：太阳高度角误差（度）。
SPA_TOLERANCE_DEG = 0.01

#: 物理不变量容差。
TIME_TOLERANCE_S = 2.0
ANGLE_TOLERANCE_DEG = 0.05

_results: list[tuple[bool, str]] = []


def check(ok: bool, label: str, detail: str = "") -> None:
    _results.append((ok, f"{label}{(' — ' + detail) if detail else ''}"))
    print(f"  {'PASS' if ok else 'FAIL'}  {label}")
    if detail:
        print(f"        {detail}")


# ------------------------------------------------------------------ 1. NREL SPA

def validate_nrel_spa() -> None:
    """对照 NREL SPA 官方测试向量。

    向量来自 NREL Solar Position Algorithm 的官方示例输入输出
    （2003-10-17 19:30:30 UTC，Boulder CO），是独立于本实现的外部基准。
    """
    print("\n=== 1. NREL SPA 官方测试向量 ===")
    ref = NREL_SPA_REFERENCE
    y, mo, d, h, mi, s = ref["utc"]
    when = datetime(y, mo, d, h, mi, s)

    pos = solar_position(
        when, ref["latitude"], ref["longitude"],
        elevation_m=ref["elevation_m"],
        pressure_hpa=ref["pressure_hpa"],
        temperature_c=ref["temperature_c"],
        delta_t=ref["delta_t_s"],
    )

    for name, got, expect in (
        ("高度角", pos.elevation_deg, ref["altitude_deg"]),
        ("方位角", pos.azimuth_deg, ref["azimuth_deg"]),
        ("天顶角", pos.zenith_deg, ref["zenith_deg"]),
    ):
        err = abs(got - expect)
        check(err < SPA_TOLERANCE_DEG, f"SPA {name}",
              f"期望 {expect:.5f}°  实得 {got:.5f}°  误差 {err:.5f}°  (容差 {SPA_TOLERANCE_DEG}°)")


# ------------------------------------------------------------------ 2. 物理不变量

def validate_regression_guards() -> None:
    """回归护栏：覆盖已修 bug 的边界（B1 风速 0、B2 缺一家鲜艳度、B3 东西侧文案）。"""
    print("\n=== 3. 回归护栏（已修 bug 的边界）===")
    from afterglow.physics.consensus import (
        ModelOutcome, build_consensus, event_advance_minutes,
    )

    # B1：静风 0 不能被当成缺测
    import afterglow.pipeline as _pl
    src = Path(_pl.__file__).read_text(encoding="utf-8")
    check('is not None else 10.0' in src,
          "B1 静风 0 不被 `or` 当缺测",
          "pipeline.py 用 is not None 判断风速")

    # B2：只有一家有鲜艳度时按该家权重归一化，不得被系统性低估
    o = [ModelOutcome("ecmwf_ifs025", score=70, vividness=1.6, weight=0.45),
         ModelOutcome("icon_seamless", score=60, weight=0.30),
         ModelOutcome("gfs_seamless", score=50, weight=0.25)]
    c = build_consensus(o)
    check(c.vividness is not None and abs(c.vividness - 1.6) < 1e-9,
          "B2 缺两家鲜艳度时按有值模型归一化",
          f"vividness={c.vividness}（期望 1.6，旧版会得 0.96）")

    # B2：三家都有值时按权重加权
    o3 = [ModelOutcome("ecmwf_ifs025", score=70, vividness=2.0, weight=0.45),
          ModelOutcome("icon_seamless", score=60, vividness=1.0, weight=0.30),
          ModelOutcome("gfs_seamless", score=50, vividness=0.0, weight=0.25)]
    c3 = build_consensus(o3)
    expect = (2.0 * 0.45 + 1.0 * 0.30 + 0.0 * 0.25) / 1.0
    check(abs(c3.vividness - expect) < 1e-9,
          "B2 三家都有鲜艳度时按权重加权",
          f"vividness={c3.vividness:.6f}（期望 {expect:.6f}）")

    # B3：日出事件文案说东侧，日落说西侧
    ob = [ModelOutcome("ecmwf_ifs025", score=70, weight=0.45),
          ModelOutcome("icon_seamless", score=68, weight=0.30),
          ModelOutcome("gfs_seamless", score=66, weight=0.25)]
    cs = build_consensus(ob, terrain_alpha_deg=3.0, terrain_distance_km=17.0,
                         sunrise_advance_min=event_advance_minutes(3.0, 30.0, 115.0),
                         event_kind="sunrise")
    cd = build_consensus(ob, terrain_alpha_deg=3.0, terrain_distance_km=17.0,
                         sunrise_advance_min=event_advance_minutes(3.0, 30.0, 245.0),
                         event_kind="sunset")
    sunrise_txt = " ".join(cs.diagnosis)
    sunset_txt = " ".join(cd.diagnosis)
    check("东侧地形遮挡" in sunrise_txt and "西侧地形遮挡" not in sunrise_txt,
          "B3 日出事件文案用东侧",
          sunrise_txt[:90])
    check("西侧地形遮挡" in sunset_txt and "东侧地形遮挡" not in sunset_txt,
          "B3 日落事件文案用西侧",
          sunset_txt[:90])
    check("见日出比平地推迟" in sunrise_txt and "见日落比平地提前" in sunset_txt,
          "B4 日出推迟 / 日落提前",
          "东侧山体遮挡 → 见日出推迟；西侧山体遮挡 → 见日落提前")

    # B6：单一来源
    # 注意：afterglow.physics.__init__ 导出了同名函数 raymarch，
    # 会遮蔽子模块，所以必须用 from ... import 而不是 import ... as。
    from afterglow.physics.consensus import CLEAR_SKY_SCORE_CAP as CS_CAP
    from afterglow.physics.raymarch import CLEAR_SKY_SCORE_CAP as RM_CAP
    check(CS_CAP == RM_CAP,
          "B6 CLEAR_SKY_SCORE_CAP 单一来源",
          f"consensus={CS_CAP} raymarch={RM_CAP}")


def validate_physics_invariants() -> None:
    """不依赖外部数据的物理规律。"""
    print("\n=== 2. 内部物理不变量 ===")

    lat, lon = 23.1065, 113.3245
    day = datetime(2026, 12, 13)

    # 2a) 大气折射使日落延后
    pos = solar_position(datetime(2026, 12, 13, 9, 43, 0), lat, lon)
    check(pos.refraction_deg > 0,
          "大气折射为正（日落延后）",
          f"refraction = {pos.refraction_deg:.4f}°  "
          f"折合时间约 {pos.refraction_deg / 0.22:.0f} 秒")

    # 2b) 同一地点日落晚于日出
    ev = solar_events(day, lat, lon, utc_offset_hours=8)
    ok = (ev.sunrise is not None and ev.sunset is not None
          and ev.sunset > ev.sunrise)
    check(ok, "同一日历日日落晚于日出",
          f"日出 {ev.sunrise}  日落 {ev.sunset}" if ev.sunrise and ev.sunset else "缺值")

    # 2c) 冬至/夏至昼长合理性
    winter = solar_events(datetime(2026, 12, 22), lat, lon, utc_offset_hours=8)
    summer = solar_events(datetime(2026, 6, 21), lat, lon, utc_offset_hours=8)
    w_h = (winter.daylight_seconds or 0) / 3600
    s_h = (summer.daylight_seconds or 0) / 3600
    check(s_h > w_h, "夏至昼长 > 冬至昼长（北纬 23°）",
          f"夏至 {s_h:.2f} h  冬至 {w_h:.2f} h")
    check(10.0 < w_h < 12.0, "广州冬至昼长在 10~12 小时",
          f"实得 {w_h:.2f} h")
    check(13.0 < s_h < 14.5, "广州夏至昼长在 13~14.5 小时",
          f"实得 {s_h:.2f} h")

    # 2d) 极夜：无日出日落，不抛异常
    polar = solar_events(datetime(2026, 12, 13), 78.2232, 15.6267, utc_offset_hours=1)
    check(polar.polar_night and polar.sunrise is None and polar.sunset is None,
          "朗伊尔城 12 月极夜：无日出日落且不抛异常",
          f"polar_night={polar.polar_night}  sunrise={polar.sunrise}  sunset={polar.sunset}")

    # 极昼
    polar_day = solar_events(datetime(2026, 6, 21), 78.2232, 15.6267, utc_offset_hours=1)
    check(polar_day.polar_day and polar_day.sunrise is None,
          "朗伊尔城 6 月极昼：无日出日落",
          f"polar_day={polar_day.polar_day}")

    # 2e) 高海拔俯角使日落延后
    dip = dip_angle_deg(3650.0)
    check(dip < -1.0, "拉萨 3650 m 地平线俯角为负（俯瞰）",
          f"dip = {dip:.3f}°")
    # 俯角让地平线更低，等效太阳高度角更高 → 同样的高度角要更晚才落到地平线
    p_sea = solar_position(datetime(2026, 12, 13, 11, 0, 0), 29.65, 91.14)
    p_high = solar_position(datetime(2026, 12, 13, 11, 0, 0), 29.65, 91.14,
                            elevation_m=3650.0)
    check(abs(p_sea.elevation_deg - p_high.elevation_deg) < 0.01,
          "同地点同时刻，海拔不改变太阳高度角本身",
          f"海平面 {p_sea.elevation_deg:.5f}°  3650m {p_high.elevation_deg:.5f}°")
    check(dip_angle_deg(0.0) == 0.0, "海平面俯角为 0",
          f"dip = {dip_angle_deg(0.0):.3f}°")

    # 2f) 气压随海拔单调递减
    p0 = pressure_at_elevation_hpa(0.0)
    p1 = pressure_at_elevation_hpa(1000.0)
    p2 = pressure_at_elevation_hpa(3650.0)
    check(p0 > p1 > p2 > 0, "气压随海拔单调递减",
          f"0m {p0:.1f}  1000m {p1:.1f}  3650m {p2:.1f} hPa")

    # 2g) 无 NaN
    for label, val in (("高度角", pos.elevation_deg), ("方位角", pos.azimuth_deg)):
        check(math.isfinite(val), f"{label}为有限值", f"{val}")


# ------------------------------------------------------------------ 3. 非阻塞参考

def cross_check_open_meteo() -> None:
    """Open-Meteo 交叉验证——**非阻塞参考信息，不参与判定**。

    本模块计入大气折射，Open-Meteo 未计，日落有 54~119 秒的系统差。
    这是物理差异不是误差，所以只打印不判定。
    """
    print("\n=== 3. Open-Meteo 交叉验证（非阻塞参考，不参与判定）===")
    try:
        import json
        import urllib.request
        UA = {"User-Agent": "afterglow-validate/0.1"}
        for name, lat, lon, tz in (("广州", 23.1065, 113.3245, 8),
                                   ("北京", 39.9042, 116.4074, 8),
                                   ("纽约", 40.7128, -74.0060, -5)):
            url = ("https://api.open-meteo.com/v1/forecast?"
                   f"latitude={lat}&longitude={lon}&timezone=auto"
                   "&daily=sunrise,sunset&forecast_days=1")
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=10) as r:
                j = json.loads(r.read())
            d = j.get("daily") or {}
            api_rise = (d.get("sunrise") or [None])[0]
            api_set = (d.get("sunset") or [None])[0]
            offset = j.get("utc_offset_seconds", 0) / 3600
            # 传**当地日历日**给 solar_events（B7）：
            # 它的第一个参数按本地日语义解释，直接传 UTC 日期在
            # UTC 16:00 后会让广州落到次日，与 API 对比错位一天。
            utc_now = datetime.now(timezone.utc).replace(tzinfo=None)
            local_now = utc_now + timedelta(hours=offset)
            local_date = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
            ev = solar_events(local_date, lat, lon, utc_offset_hours=offset)
            def _fmt(dt):
                return "N/A" if dt is None else (dt + timedelta(hours=offset)).strftime("%H:%M")
            print(f"  {name}：本模块日出 {_fmt(ev.sunrise)} / API {api_rise}；"
                  f"本模块日落 {_fmt(ev.sunset)} / API {api_set}")
        print("  （系统差来自大气折射，API 未计；仅供参照，不作为通过门槛）")
    except Exception as exc:  # noqa: BLE001
        print(f"  跳过：{type(exc).__name__}: {exc}")
        print("  （这是非阻塞参考，拿不到不影响判定）")


# ------------------------------------------------------------------ 主流程

def main() -> int:
    ap = argparse.ArgumentParser(description="天文模块自检")
    ap.add_argument("--cross-check", action="store_true",
                    help="额外跑 Open-Meteo 对照（需联网，非阻塞）")
    args = ap.parse_args()

    print("=" * 70)
    print("afterglow 天文模块自检")
    print("=" * 70)

    validate_nrel_spa()
    validate_physics_invariants()
    validate_regression_guards()
    if args.cross_check:
        cross_check_open_meteo()

    failed = [msg for ok, msg in _results if not ok]
    print()
    print("=" * 70)
    print(f"共 {len(_results)} 项断言，未通过 {len(failed)} 项")
    for msg in failed:
        print(f"  FAIL {msg}")
    print("=" * 70)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
