"""等效地面能见度的物理推算。

为什么不用接口的 ``visibility``
------------------------------
实测（2026-12-13，广州塔）：

* ``ecmwf_ifs025`` 的 ``visibility`` 整段为 null（0/72）
* ``icon_seamless`` 的 ``visibility`` 整段为 null（0/72）
* 只有 ``gfs_seamless`` 提供该变量

如果直接读接口值，三家模型里两家拿不到能见度；若缺省硬填 20000 m，
雾霾天会被伪装成通透大气，评分虚高。

所以评分端统一改用 Koschmieder 关系式推算：能见度由**消光系数**决定，
而消光系数可以由各模型自己的相对湿度、降水，加上共享的 CAMS 气溶胶
光学厚度估算。三家模型口径一致，谁也不会因为变量缺失而吃亏。

物理关系
--------
Koschmieder 公式（1924）：对比度降到 2% 时的距离

.. math::  V = \\frac{3.912}{\\sigma_{\\text{ext}}}

其中 :math:`\\sigma_{\\text{ext}}` 是总消光系数（1/m），由三部分组成：

1. **气溶胶**：由 550 nm AOD 换算到地面消光。假设气溶胶主要分布在大气
   边界层内，标高 :math:`H` 取 1.2 km，则
   :math:`\\sigma_{\\text{aer}} = \\mathrm{AOD}_{550} / H`。
2. **水汽凝结（雾/薄雾）**：相对湿度超过 70% 后，吸湿增长让颗粒物粒径
   急剧变大，消光呈指数上升。用经验式
   :math:`\\sigma_{\\text{hum}} = \\sigma_0 \\cdot \\exp(k (\\mathrm{RH} - 70) / 30)`
   描述，:math:`\\sigma_0` 是 RH=70% 时的背景值。
3. **降水**：雨滴与雪花的消光。雨强每 mm/h 贡献约 0.3 km⁻¹ 的消光。

观测点接口仍保留拉取 GFS 的 ``visibility``，专供前端微气候胶囊展示；
低于 3000 m 时在输出里附加 ``lowVisibilityFogRisk`` 预警标志。
"""

from __future__ import annotations

import math

#: 3.912 = ln(1/0.02)，Koschmieder 的 2% 对比度阈值。
KOSCHMIEDER_CONST = 3.912

#: 气溶胶标高（米）。边界层内气溶胶的等效厚度。
AEROSOL_SCALE_HEIGHT_M = 1200.0

#: 相对湿度 70% 时的背景消光系数（1/m）。对应约 40 km 能见度。
HUMIDITY_BASE_EXT = 7.5e-5

#: 相对湿度每上升 30 个百分点，消光放大的倍数（自然对数底）。
HUMIDITY_GROWTH = 1.9

#: 相对湿度低于此值时，水汽凝结项不计。
HUMIDITY_THRESHOLD = 70.0

#: 降水消光系数（1/m per mm/h）。雨强 1 mm/h 约降能见度到 13 km。
PRECIP_EXT_PER_MM = 3.0e-4

#: 干净大气的分子散射消光（1/m），对应约 250 km 的理论上限。
MOLECULAR_EXT = 1.5e-5

#: 能见度下限（米）。低于这个值就是"伸手不见五指"，不再往下算。
MIN_VISIBILITY_M = 50.0

#: 能见度上限（米）。
MAX_VISIBILITY_M = 300_000.0


def extinction(
    aod_550: float | None,
    humidity_percent: float | None,
    precipitation_mm_h: float | None,
) -> float:
    """总消光系数（1/m）。

    三个输入都可以是 ``None``——缺失就当作该分量不贡献消光，
    但分子散射始终计入，所以结果永远是正数。
    """
    ext = MOLECULAR_EXT

    if aod_550 is not None and aod_550 > 0:
        ext += aod_550 / AEROSOL_SCALE_HEIGHT_M

    if humidity_percent is not None:
        rh = max(0.0, min(100.0, humidity_percent))
        if rh > HUMIDITY_THRESHOLD:
            ext += HUMIDITY_BASE_EXT * math.exp(
                HUMIDITY_GROWTH * (rh - HUMIDITY_THRESHOLD) / 30.0
            )

    if precipitation_mm_h is not None and precipitation_mm_h > 0:
        ext += PRECIP_EXT_PER_MM * precipitation_mm_h

    return ext


def equivalent_visibility_km(
    aod_550: float | None,
    humidity_percent: float | None,
    precipitation_mm_h: float | None,
) -> float:
    """等效地面能见度（km）。

    用 Koschmieder 关系式 :math:`V = 3.912 / \\sigma` 推算，结果夹在
    ``[MIN_VISIBILITY_M, MAX_VISIBILITY_M]`` 之间。

    典型值（湿 60% / 80% / 95%，AOD 0.15 / 1.0 / 3.0）见模块测试。
    """
    ext = extinction(aod_550, humidity_percent, precipitation_mm_h)
    if ext <= 0:
        return MAX_VISIBILITY_M / 1000.0
    vis_m = KOSCHMIEDER_CONST / ext
    return max(MIN_VISIBILITY_M, min(MAX_VISIBILITY_M, vis_m)) / 1000.0


#: GFS 能见度低于此值（米）时附加雾霾预警。
FOG_RISK_THRESHOLD_M = 3000.0


def fog_risk(gfs_visibility_m: float | None) -> bool:
    """GFS 实测能见度是否低到需要提示雾霾风险。"""
    return gfs_visibility_m is not None and gfs_visibility_m < FOG_RISK_THRESHOLD_M
