#!/usr/bin/env python3
"""Stage 2 双端同源对拍（Python 侧 + 比对，全链路）。

覆盖 astro + optics + raymarch + consensus + diagnosis。
先跑 ``node tests/parity/run_js.mjs <json>``，再跑本脚本。

用法::

    python tests/parity/run_py.py <js输出json> [报告路径]
"""
from __future__ import annotations

import json
import math
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))

from afterglow.astro.solar import solar_events, solar_position  # noqa: E402
from afterglow.optics.atmosphere import (  # noqa: E402
    aerosol_optical_depth,
    air_mass_kasten_young,
    ozone_optical_depth,
    rayleigh_optical_depth,
)
from afterglow.optics.color import (  # noqa: E402
    cie_xyz_1931,
    planck_spectrum,
    spectrum_to_rgb,
    srgb_to_hex,
)
from afterglow.optics.scattering import earth_shadow_distance  # noqa: E402
from afterglow.physics.consensus import (  # noqa: E402
    ModelOutcome,
    build_consensus,
    sunrise_advance_minutes,
)
from afterglow.physics.raymarch import (  # noqa: E402
    build_timeline,
    dip_angle_deg,
    pressure_at_elevation_hpa,
    ray_height_km,
    raymarch,
    raymarch_score,
    segment_transmittance,
    summarize_timeline,
)

# 球面几何受光高度：当地太阳高度角 h' = h + d/R（地心夹角，非 sag/R）。
HEIGHT_REFS = [
    (-1, 100, 0.009836), (-1, 400, 0.0), (-2, 100, 1.175764),
    (-2, 400, 0.0), (-4, 100, 9.340628), (-4, 400, 0.157374),
]

SEG_CASES = [
    ("below-cloud", 0.9, 0.9, 0.9, 0.0, 0.5),
    ("through-low", 0.9, 0.0, 0.0, 0.0, 2.0),
    ("through-high", 0.0, 0.0, 0.9, 0.0, 10.0),
    ("above-cloud", 0.9, 0.9, 0.9, 0.0, 13.0),
    ("underground", 0.0, 0.0, 0.0, 0.0, -1.0),
    ("with-precip", 0.5, 0.5, 0.5, 2.0, 5.0),
    # 中云顶（7 km）降水衰减必须连续归零，不能出现跳变
    ("precip-just-below-mid-top", 0.0, 0.0, 0.0, 2.0, 6.999),
    ("precip-at-mid-top", 0.0, 0.0, 0.0, 2.0, 7.0),
]

ASTRO_POINTS = [
    ("NREL-SPA-2003-10-17", "2003-10-17T19:30:30Z", 39.742476, -105.1786, 1830.14),
    ("广州塔-日落", "2026-12-13T09:43:33Z", 23.1065, 113.3245, 0.0),
    ("纽约-日落", "2026-12-13T21:29:59Z", 40.7128, -74.0060, 0.0),
    ("朗伊尔城-极夜", "2026-12-13T12:00:00Z", 78.2232, 15.6267, 0.0),
]

EVENT_DAYS = [
    ("广州-2026-12-13", 23.1065, 113.3245, 8, 2026, 12, 13),
    ("纽约-2026-12-13", 40.7128, -74.0060, -5, 2026, 12, 13),
    ("朗伊尔城-2026-12-13", 78.2232, 15.6267, 1, 2026, 12, 13),
]

OPTICAL_DEPTH_WL = [450, 550, 650, 750]
AIR_MASS_Z = [0, 60, 80, 89, 90]
CIE_WL = [450, 550, 650]
PLANCK_WL = [450, 550, 650]
SHADOW_CASES = [(1.5, -2), (9, -2), (9, -6), (1.5, 1)]
CLOUD_LIGHT_CASES = [(1.5, -1), (4.5, -2), (9, -4), (9, 0)]

CONSENSUS_CASES = [
    ("高共识-三模型一致", [
        ModelOutcome("ecmwf_ifs025", score=78, vividness=1.8, weight=0.45, transmittance=0.8),
        ModelOutcome("icon_seamless", score=72, vividness=1.6, weight=0.30, transmittance=0.75),
        ModelOutcome("gfs_seamless", score=70, vividness=1.5, weight=0.25, transmittance=0.7),
    ], {}),
    ("中分歧", [
        ModelOutcome("ecmwf_ifs025", score=70, weight=0.45),
        ModelOutcome("icon_seamless", score=58, weight=0.30),
        ModelOutcome("gfs_seamless", score=50, weight=0.25),
    ], {}),
    ("大分歧-触发卫星云图建议", [
        ModelOutcome("ecmwf_ifs025", score=78, weight=0.45),
        ModelOutcome("icon_seamless", score=44, weight=0.30),
        ModelOutcome("gfs_seamless", score=30, weight=0.25),
    ], {}),
    ("上游挡光-红光被截断", [
        ModelOutcome("ecmwf_ifs025", score=12, weight=0.45, transmittance=0.12,
                     blocked_reason="西侧 85~150 km 处低云高达 88%，红光在半路被云墙截断，头顶再干净也看不到"),
        ModelOutcome("icon_seamless", score=18, weight=0.30, transmittance=0.2),
        ModelOutcome("gfs_seamless", score=10, weight=0.25, transmittance=0.15),
    ], {}),
    ("本地阴天-不得报成上游挡光", [
        ModelOutcome("ecmwf_ifs025", score=8, weight=0.45, transmittance=0.01,
                     blocked_reason="头顶 85 km 内低云达 95%，本地阴天挡视线，这是本地云层过厚，不是远方云墙"),
        ModelOutcome("icon_seamless", score=10, weight=0.30, transmittance=0.02),
        ModelOutcome("gfs_seamless", score=6, weight=0.25, transmittance=0.01),
    ], {}),
    ("万里无云-得分压到15", [
        ModelOutcome("ecmwf_ifs025", score=62, weight=0.45, is_clear_sky=True),
        ModelOutcome("icon_seamless", score=58, weight=0.30, is_clear_sky=True),
        ModelOutcome("gfs_seamless", score=55, weight=0.25, is_clear_sky=True),
    ], {}),
    ("缺一个模型-权重归一化", [
        ModelOutcome("ecmwf_ifs025", score=70, weight=0.45),
        ModelOutcome("icon_seamless", error="超时", weight=0.30),
        ModelOutcome("gfs_seamless", score=60, weight=0.25),
    ], {}),
    ("地形遮挡3度-必须出文案", [
        ModelOutcome("ecmwf_ifs025", score=66, weight=0.45),
        ModelOutcome("icon_seamless", score=64, weight=0.30),
        ModelOutcome("gfs_seamless", score=65, weight=0.25),
    ], {"terrain_alpha_deg": 3.0, "terrain_distance_km": 17.0,
        "sunrise_advance_min": sunrise_advance_minutes(3.0, 30.5728, 242.8)}),
    ("雾霾预警", [
        ModelOutcome("ecmwf_ifs025", score=48, weight=0.45),
        ModelOutcome("icon_seamless", score=46, weight=0.30),
        ModelOutcome("gfs_seamless", score=44, weight=0.25),
    ], {"gfs_visibility_m": 2500.0, "fog_risk": True}),
    ("全模型缺失", [
        ModelOutcome("ecmwf_ifs025", error="超时", weight=0.45),
        ModelOutcome("icon_seamless", error="超时", weight=0.30),
        ModelOutcome("gfs_seamless", error="超时", weight=0.25),
    ], {}),
]

ADVANCE_CASES = [(3.0, 30.5728, 242.8), (1.0, 23.1065, 245.152),
                 (0.0, 23.1065, 245.152), (2.0, 60.0, 270.0)]


def parse_iso(s: str) -> datetime:
    return datetime.strptime(s.replace("Z", ""), "%Y-%m-%dT%H:%M:%S")


def parse_iso_ms(s: str) -> datetime:
    """解析带毫秒的 ISO 时间戳（对拍用）。"""
    body = s.replace("Z", "")
    if "." in body:
        head, frac = body.split(".", 1)
        frac = (frac + "000000")[:6]
        return datetime.strptime(f"{head}.{frac}", "%Y-%m-%dT%H:%M:%S.%f")
    return datetime.strptime(body, "%Y-%m-%dT%H:%M:%S")


def main() -> int:
    js_path = Path(sys.argv[1])
    report_path = Path(sys.argv[2]) if len(sys.argv) > 2 else None

    js = json.loads(js_path.read_text(encoding="utf-8"))
    fixture = json.loads((ROOT / "tests" / "fixtures" / "physics_vectors.json")
                         .read_text(encoding="utf-8"))
    tol = fixture["_tolerance"]

    lines: list[str] = []
    lines.append("=" * 78)
    lines.append("Stage 2 双端同源对拍报告（全链路）")
    lines.append("=" * 78)
    lines.append(f"JS 引擎: Node {js.get('node')}  web/js/core/{{astro,optics,raymarch,scoring}}.js")
    lines.append("PY 引擎: Python %s  src/afterglow/{astro,optics,physics}" % sys.version.split()[0])
    lines.append("容差: score<%s  angle<%s°  transmittance<%s  intensity<%s"
                 % (tol["score"], tol["angleDeg"], tol["transmittance"], tol["intensity"]))

    fails: list[str] = []
    checks = 0

    def cmp(label: str, py, jsv, limit: float) -> None:
        nonlocal checks
        checks += 1
        try:
            pv, jv = float(py), float(jsv)
        except (TypeError, ValueError):
            fails.append(f"{label}: 无法转数值 PY={py!r} JS={jsv!r}")
            lines.append(f"    FAIL {label:<40} PY={py!r} JS={jsv!r}")
            return
        err = abs(pv - jv)
        ok = err <= limit and math.isfinite(pv) and math.isfinite(jv)
        if not ok:
            fails.append(f"{label}: PY={pv!r} JS={jv!r} 误差={err:.6g} > {limit}")
        lines.append(f"    {'OK ' if ok else 'FAIL'} {label:<40} "
                     f"PY={pv:14.8f}  JS={jv:14.8f}  误差={err:.3g}")

    def same(label: str, py, jsv) -> None:
        nonlocal checks
        checks += 1
        ok = py == jsv
        if not ok:
            fails.append(f"{label}: PY={py!r} JS={jsv!r}")
        lines.append(f"    {'OK ' if ok else 'FAIL'} {label:<40} PY={py!r}  JS={jsv!r}")

    # ================= astro =================
    lines.append("")
    lines.append("=== 1. astro：太阳位置 ===")
    for (name, iso, lat, lon, elev), jp in zip(ASTRO_POINTS, js["astro"]["positions"]):
        pos = solar_position(parse_iso(iso), lat, lon)
        cmp(f"{name} 高度角", pos.elevation_deg, jp["elevation"], tol["angleDeg"])
        cmp(f"{name} 方位角", pos.azimuth_deg, jp["azimuth"], tol["angleDeg"])
        cmp(f"{name} 折射", pos.refraction_deg, jp["refraction"], tol["angleDeg"])

    lines.append("")
    lines.append("=== 2. astro：晨昏事件 ===")
    for (name, lat, lon, tz, y, m, d), je in zip(EVENT_DAYS, js["astro"]["events"]):
        ev = solar_events(datetime(y, m, d), lat, lon, utc_offset_hours=tz)
        # (Python 字段, JS 驼峰键)
        for key, pyv in (("sunrise", ev.sunrise), ("sunset", ev.sunset),
                         ("solarNoon", ev.solar_noon), ("civilDawn", ev.civil_dawn),
                         ("civilDusk", ev.civil_dusk),
                         ("astronomicalDawn", ev.astronomical_dawn),
                         ("astronomicalDusk", ev.astronomical_dusk),
                         ("blueHourStart", ev.blue_hour_start),
                         ("blueHourEnd", ev.blue_hour_end)):
            pyv_s = None if pyv is None else pyv.strftime("%Y-%m-%dT%H:%M:%S.") + \
                "%03dZ" % (pyv.microsecond // 1000)
            jsv = je.get(key)
            if pyv_s is None or jsv is None:
                same(f"{name} {key}", pyv_s, jsv)
            else:
                # 时间戳：比较毫秒差
                nonlocal_checks = checks
                checks += 1
                try:
                    pt = parse_iso_ms(pyv_s)
                    jt = parse_iso_ms(jsv)
                    diff = abs((pt - jt).total_seconds())
                    ok = diff <= 2.0
                    if not ok:
                        fails.append(f"{name} {key}: PY={pyv_s} JS={jsv} 差 {diff}s")
                    lines.append(f"    {'OK ' if ok else 'FAIL'} {name} {key:<28} "
                                 f"PY={pyv_s}  JS={jsv}  差={diff:.3f}s")
                except Exception as exc:  # noqa: BLE001
                    fails.append(f"{name} {key}: 解析失败 {exc}")
        same(f"{name} polarDay", ev.polar_day, je["polarDay"])
        same(f"{name} polarNight", ev.polar_night, je["polarNight"])

    # ================= optics =================
    lines.append("")
    lines.append("=== 3. optics：光学厚度 / 大气质量 / 色度 ===")
    for jod in js["optics"]["opticalDepth"]:
        wl = jod["wl"]
        cmp(f"瑞利 OD @{wl}nm", float(rayleigh_optical_depth(wl, 1013.25)), jod["rayleigh"], 1e-9)
        cmp(f"气溶胶 OD @{wl}nm", float(aerosol_optical_depth(wl, 0.2, 1.3)), jod["aerosol"], 1e-9)
        cmp(f"臭氧 OD @{wl}nm", float(ozone_optical_depth(wl, 300)), jod["ozone"], 1e-9)

    for jam in js["optics"]["airMass"]:
        z = jam["zenithDeg"]
        cmp(f"大气质量 z={z}°", float(air_mass_kasten_young(z)), jam["airMass"], 1e-9)

    for jc in js["optics"]["cie"]:
        wl = jc["wl"]
        x, y, z = cie_xyz_1931(wl)
        cmp(f"CIE X @{wl}nm", float(x), jc["x"], 1e-9)
        cmp(f"CIE Y @{wl}nm", float(y), jc["y"], 1e-9)
        cmp(f"CIE Z @{wl}nm", float(z), jc["z"], 1e-9)

    for jp in js["optics"]["planck"]:
        wl = jp["wl"]
        cmp(f"普朗克 @{wl}nm", float(planck_spectrum(wl, 5778.0)), jp["value"], 1e-9)

    lines.append("")
    lines.append("=== 4. optics：光谱转 sRGB / 地影 / 云色 ===")
    jsp = js["optics"]["spectrumToRGB"]
    from afterglow.optics.atmosphere import DEFAULT_WAVELENGTHS_NM  # noqa: E402
    sp = planck_spectrum(DEFAULT_WAVELENGTHS_NM, 5778.0)
    rgb = spectrum_to_rgb(sp, DEFAULT_WAVELENGTHS_NM)
    cmp("spectrumToRGB r", float(rgb.r), jsp["r"], 1e-6)
    cmp("spectrumToRGB g", float(rgb.g), jsp["g"], 1e-6)
    cmp("spectrumToRGB b", float(rgb.b), jsp["b"], 1e-6)
    same("spectrumToRGB hex", srgb_to_hex(rgb), jsp["hex"])

    for (h, elev), jsh in zip(SHADOW_CASES, js["optics"]["earthShadow"]):
        pyv = earth_shadow_distance(h, elev)
        if math.isinf(pyv) and jsh["distanceKm"] is None:
            same(f"地影 h={h} elev={elev}", "Infinity", "Infinity")
        else:
            cmp(f"地影 h={h} elev={elev}", pyv, jsh["distanceKm"], 1e-6)

    # ================= raymarch =================
    lines.append("")
    lines.append("=== 5. raymarch：受光高度 ===")
    for (h, d, e), jr in zip(HEIGHT_REFS, js["heightRefs"]):
        cmp(f"h={h:+d}° d={d}km", ray_height_km(h, d), jr["got"], tol["angleDeg"])
        cmp(f"h={h:+d}° d={d}km 基准", ray_height_km(h, d), e, tol["angleDeg"])

    lines.append("")
    lines.append("=== 6. raymarch：段透射率 ===")
    for (name, cl, cm, ch, pr, z), jc in zip(SEG_CASES, js["segmentCases"]):
        cmp(name, segment_transmittance(cl, cm, ch, pr, z), jc["transmittance"],
            tol["transmittance"])

    lines.append("")
    lines.append("=== 7. raymarch：夹具场景 ===")
    for sc, jsc in zip(fixture["scenarios"], js["scenarios"]):
        lines.append("")
        lines.append(f"  --- {sc['id']} / {sc['name']} ---")
        i = sc["input"]
        if i.get("eventTimeUtc") is None:
            lines.append("    极夜场景：Python 与 JS 均跳过光路积分")
            continue

        obs_elev = i.get("observerElevationM", 0.0)
        res = raymarch(i["sunElevationDeg"], i["points"], i["horizonAlphaDeg"], obs_elev)
        score = raymarch_score(res, i["aod550"])
        jr = jsc["raymarch"]

        cmp("透射率", res.transmittance, jr["transmittance"], tol["transmittance"])
        cmp("本地段透射率", res.local_transmittance, jr["localTransmittance"],
            tol["transmittance"])
        cmp("画布质量", res.canvas_local, jr["canvasLocal"], tol["transmittance"])
        cmp("本地遮挡", res.occlusion_local, jr["occlusionLocal"], tol["transmittance"])
        cmp("得分", score, jr["score"], tol["score"])
        cmp("俯角", dip_angle_deg(obs_elev), jr["dipDeg"], tol["angleDeg"])
        cmp("气压", pressure_at_elevation_hpa(obs_elev), jr["pressureHpa"], 0.01)
        same("观测者海拔", res.observer_elevation_m, jr["observerElevationM"])
        same("遮挡类型", res.block_type, jr["blockType"])
        same("万里无云", res.is_clear_sky, jr["isClearSky"])
        same("挡光原因", res.blocked_reason, jr["blockedReason"])

        for k, (ps, jseg) in enumerate(zip(res.segments, jsc["segments"])):
            cmp(f"段{k} 光束海拔", ps.ray_height_km, jseg["rayHeightKm"], tol["angleDeg"])
            cmp(f"段{k} 累计透射", ps.transmittance, jseg["transmittance"],
                tol["transmittance"])

        # 期望断言
        exp = sc["expect"]
        if "blockType" in exp and res.block_type != exp["blockType"]:
            fails.append(f"{sc['id']}: 遮挡类型 {res.block_type!r} != {exp['blockType']!r}")
        if "isClearSky" in exp and res.is_clear_sky != exp["isClearSky"]:
            fails.append(f"{sc['id']}: 万里无云判定不符")
        if "transmittanceMin" in exp and res.transmittance < exp["transmittanceMin"]:
            fails.append(f"{sc['id']}: 透射率低于期望下限")
        if "transmittanceMax" in exp and res.transmittance > exp["transmittanceMax"]:
            fails.append(f"{sc['id']}: 透射率高于期望上限")
        if "scoreMin" in exp and score < exp["scoreMin"]:
            fails.append(f"{sc['id']}: 得分低于期望下限")
        if "scoreMax" in exp and score > exp["scoreMax"]:
            fails.append(f"{sc['id']}: 得分高于期望上限")

        # 时间轴
        ev = parse_iso(i["eventTimeUtc"])
        rate = 0.22 if i["kind"] == "sunrise" else -0.22

        def mock_solar(t, lat, lon, _ev=ev, _rate=rate, _az=i["sunAzimuthDeg"]):
            dt_min = (t - _ev).total_seconds() / 60.0

            class _P:  # noqa: N801
                elevation_deg = 0.0 + _rate * dt_min
                azimuth_deg = _az
            return _P()

        frames = build_timeline(
            ev, i["latitude"], i["longitude"], i["utcOffsetHours"],
            i["points"], i["horizonAlphaDeg"], i["aod550"], i["kind"], 3,
            solar_position_fn=mock_solar, observer_elevation_m=obs_elev,
        )
        jfr = jsc["timeline"]["frames"]
        same("时间轴帧数", len(frames), len(jfr))

        for k, (pf, jf) in enumerate(zip(frames, jfr)):
            cmp(f"帧{k} 太阳高度角", pf["sunElevationDeg"], jf["sunElevationDeg"],
                tol["angleDeg"])
            cmp(f"帧{k} 受光高度", pf["litBaseHeightKm"], jf["litBaseHeightKm"],
                tol["angleDeg"])
            cmp(f"帧{k} 强度", pf["intensity"], jf["intensity"], tol["intensity"])
            same(f"帧{k} 层", pf["dominantLayer"], jf["dominantLayer"])
            same(f"帧{k} 色", pf["glowColor"], jf["glowColor"])
            same(f"帧{k} 时刻", pf["localTime"], jf["localTime"])

        summ = summarize_timeline(frames)
        jsumm = jsc["timeline"]["summary"]
        for key in ("peakTime", "peakLayer", "peakColor", "bestWindowStart", "bestWindowEnd"):
            same(f"提炼 {key}", summ.get(key), jsumm.get(key))

    # ================= consensus =================
    lines.append("")
    lines.append("=== 8. consensus：三模型合成与防骗诊断 ===")
    for (name, outcomes, opts), jc in zip(CONSENSUS_CASES, js["consensus"]):
        lines.append("")
        lines.append(f"  --- {name} ---")
        c = build_consensus(outcomes, **opts)
        if c.score is None or jc["score"] is None:
            same("综合分", c.score, jc["score"])
        else:
            cmp("综合分", c.score, jc["score"], tol["score"])
        if c.vividness is None or jc["vividness"] is None:
            same("鲜艳度", c.vividness, jc["vividness"])
        else:
            cmp("鲜艳度", c.vividness, jc["vividness"], 0.001)
        cmp("极差", c.spread_points, jc["spreadPoints"], tol["score"])
        cmp("标准差", c.std_points, jc["stdPoints"], 0.001)
        same("置信度", c.confidence, jc["confidence"])
        same("万里无云", c.is_clear_sky, jc["isClearSky"])
        same("天空类型", c.sky_type, jc["skyType"])
        same("verdict", c.verdict, jc["verdict"])
        same("diagnosis 条数", len(c.diagnosis), len(jc["diagnosis"]))
        for k, (pd, jd) in enumerate(zip(c.diagnosis, jc["diagnosis"])):
            same(f"diagnosis[{k}]", pd, jd)

    lines.append("")
    lines.append("=== 9. 海拔：俯角与气压 ===")
    for je in js["elevation"]:
        e = je["elevationM"]
        cmp(f"俯角 E0={e}m", dip_angle_deg(e), je["dipDeg"], tol["angleDeg"])
        cmp(f"气压 E0={e}m", pressure_at_elevation_hpa(e), je["pressureHpa"], 0.01)

    lines.append("")
    lines.append("=== 10. 地形提前分钟 ===")
    for (alpha, lat, az), ja in zip(ADVANCE_CASES, js["sunriseAdvance"]):
        cmp(f"alpha={alpha} lat={lat} az={az}",
            sunrise_advance_minutes(alpha, lat, az), ja["minutes"], 0.001)

    lines.append("")
    lines.append("=" * 78)
    lines.append(f"共比对 {checks} 项，未通过 {len(fails)} 项")
    for f in fails:
        lines.append(f"  FAIL {f}")
    lines.append("=" * 78)

    text = "\n".join(lines)
    if report_path:
        report_path.write_text(text, encoding="utf-8")
    print(text)
    return 0 if not fails else 1


if __name__ == "__main__":
    raise SystemExit(main())
