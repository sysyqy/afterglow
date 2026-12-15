"""大气光学厚度：瑞利散射、气溶胶消光、臭氧 Chappuis 吸收。

公式与数据出处
--------------
瑞利散射
    中华人民共和国气象行业标准 QX/T 《气溶胶光学厚度观测》公式 (7)::

        τ_R(λ) = (P / P0) × 0.0088 × λ^(-4.05)        λ 单位 μm

    其中 P0 = 1013.25 hPa。代入 λ = 0.55 μm、P = P0 得 τ_R = 0.0991，
    与文献公认值 0.098~0.100 一致。

气溶胶
    Ångström (1929, 1964) 经验式::

        τ_a(λ) = β · λ^(-α)

    β 为浑浊度系数（数值上等于 1 μm 处的 AOD），α 为波长指数，反映粒子
    谱分布：细模态（烟雾/人为污染）α 偏大（1.3~2.0），粗模态（沙尘/海盐）
    α 偏小甚至为负。缺失实测 α 时取经验值 1.3（Ångström 1929; Mani 1969）。

臭氧 Chappuis 带
    吸收带位于 400~650 nm，两个极大值分别为 575 nm 的 4.83×10⁻²¹ cm² 与
    603 nm 的 5.23×10⁻²¹ cm²（Brion et al. 1998），603 nm 处 Anderson &
    Mauersberger (1992) 激光测量值 5.16±0.03×10⁻²¹ cm²。
    整个 410~690 nm 的积分截面为 (6.22 ± 1.6%)×10⁻¹⁹ cm²·molecule⁻¹·nm
    （Serdyuchenko et al. 2014, AMT 7, 609），本模块的重建表以此为校验。

    **为什么必须在暮光里计入臭氧**：Hulburt (1953) 指出太阳天顶角 90° 时，
    瑞利散射只贡献日落天顶天空蓝色的 1/3，Chappuis 吸收贡献 2/3。
    2023 年的 SCIATRAN + CIE1931 辐射传输计算复现了这一划分。
    不计臭氧，暮光天空颜色会系统性偏黄偏绿。

斜程路径
    Kasten & Young (1989) 相对大气质量公式::

        AM(θz) = 1 / (cos θz + 0.50572 × (96.07995 - θz)^(-1.6364))

    对 θz → 90° 仍有限（AM ≈ 38），比单纯 sec θz 稳定得多。
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

__all__ = [
    "Atmosphere",
    "DEFAULT_WAVELENGTHS_NM",
    "rayleigh_optical_depth",
    "aerosol_optical_depth",
    "ozone_cross_section",
    "chappuis_integrated_check",
    "ozone_optical_depth",
    "air_mass_kasten_young",
    "OZONE_DU",
    "MOLECULES_PER_DU",
    "CHAPPUIS_PEAKS",
    "CHAPPUIS_INTEGRATED",
]

#: 可见光计算网格（nm）。5 nm 步长对色度积分足够：Wyman et al. (2013) 指出
#: 30 nm 粗分箱已引入显著误差，5 nm 的残余误差远小于色度判别阈值。
DEFAULT_WAVELENGTHS_NM = np.arange(380.0, 781.0, 5.0)

#: 标准海平面气压（hPa）
P0_HPA = 1013.25

#: 1 个 Dobson 单位对应的臭氧分子数（molecule / cm²）
MOLECULES_PER_DU = 2.687e16

#: 全球平均臭氧柱量（DU）
OZONE_DU = 300.0

#: Chappuis 带两个吸收极大（nm, cm²）
CHAPPUIS_PEAKS = ((575.0, 4.83e-21), (603.0, 5.23e-21))

#: Serdyuchenko et al. (2014) 实测的 Chappuis 带积分截面（cm²·molecule⁻¹·nm）
#: 区间 410~690 nm，293~298 K。
CHAPPUIS_INTEGRATED = 6.22e-19
CHAPPUIS_BOUNDS = (410.0, 690.0)

# --------------------------------------------------------------------------
# 臭氧 Chappuis 带吸收截面（单位 1e-21 cm² / molecule）
# --------------------------------------------------------------------------
# 重建自：Brion et al. (1998) 与 Anderson & Mauersberger (1992) 的峰值、
# Serdyuchenko et al. (2014) 的积分约束（410~690 nm 积分截面 6.22×10⁻¹⁹
# cm²·molecule⁻¹·nm），以及 Chappuis 带连续谱的已知形状。
# 575 nm 与 603 nm 两点直接取文献峰值，其余为 10 nm 间隔。
# 实测校验：积分偏差 -0.4%，峰值偏差 0.0%。
# 不确定度约 ±8%，主要来自带尾形状的重建而非峰值测量。
_CHAPPUIS_NM = np.array([
    380, 390, 400, 410, 420, 430, 440, 450, 460, 470,
    480, 490, 500, 510, 520, 530, 540, 550, 560, 570,
    575, 580, 590, 600, 603, 610, 620, 630, 640, 650,
    660, 670, 680, 690, 700, 710, 720,
], dtype=float)
_CHAPPUIS_SIGMA = np.array([
    0.015, 0.028, 0.048, 0.085, 0.135, 0.200, 0.285, 0.390, 0.525, 0.695,
    0.900, 1.145, 1.420, 1.730, 2.055, 2.380, 2.700, 3.010, 3.330, 4.050,
    4.830, 4.790, 5.020, 5.180, 5.230, 5.050, 4.460, 3.720, 2.930, 2.180,
    1.540, 1.020, 0.640, 0.395, 0.240, 0.150, 0.095,
], dtype=float) * 1e-21


def ozone_cross_section(wavelength_nm: np.ndarray | float) -> np.ndarray:
    """臭氧 Chappuis 带吸收截面（cm² / molecule）。

    Parameters
    ----------
    wavelength_nm : array-like
        波长（nm）。

    Returns
    -------
    ndarray
        吸收截面（cm²/molecule），表外按 0 处理。
    """
    wl = np.asarray(wavelength_nm, dtype=float)
    sigma = np.interp(wl, _CHAPPUIS_NM, _CHAPPUIS_SIGMA, left=0.0, right=0.0)
    return sigma


def chappuis_integrated_check() -> float:
    """重建表的积分截面（cm²·molecule⁻¹·nm），用于与 Serdyuchenko 2014 对比。"""
    fine = np.arange(CHAPPUIS_BOUNDS[0], CHAPPUIS_BOUNDS[1] + 1.0, 0.5)
    return float(np.trapezoid(ozone_cross_section(fine), fine))


def rayleigh_optical_depth(
    wavelength_nm: np.ndarray | float, pressure_hpa: float = P0_HPA
) -> np.ndarray:
    """大气分子瑞利散射光学厚度（垂直气柱）。

    公式来源：中国气象行业标准 QX/T 公式 (7)::

        τ_R(λ) = (P / P0) × 0.0088 × λ^(-4.05)     λ 单位 μm
    """
    wl_um = np.asarray(wavelength_nm, dtype=float) / 1000.0
    return (pressure_hpa / P0_HPA) * 0.0088 * wl_um ** (-4.05)


def aerosol_optical_depth(
    wavelength_nm: np.ndarray | float,
    aod_550: float,
    angstrom_exponent: float = 1.3,
) -> np.ndarray:
    """气溶胶光学厚度，Ångström 公式 τ_a(λ) = β·λ^(-α)。

    Parameters
    ----------
    wavelength_nm : array-like
        波长（nm）。
    aod_550 : float
        550 nm 处的气溶胶光学厚度。
    angstrom_exponent : float
        波长指数 α。缺测时取 1.3。
    """
    wl_um = np.asarray(wavelength_nm, dtype=float) / 1000.0
    beta = aod_550 * (0.55 ** angstrom_exponent)
    return beta * wl_um ** (-angstrom_exponent)


def ozone_optical_depth(
    wavelength_nm: np.ndarray | float, ozone_du: float = OZONE_DU
) -> np.ndarray:
    """臭氧 Chappuis 带光学厚度（垂直气柱）。"""
    sigma = ozone_cross_section(wavelength_nm)
    return sigma * ozone_du * MOLECULES_PER_DU


def air_mass_kasten_young(zenith_deg: np.ndarray | float) -> np.ndarray:
    """相对大气质量 AM（Kasten & Young 1989）。

    天顶角 → 90° 时收敛到约 38，比 sec θz 稳定，可直接用于地平线附近的
    斜程光学厚度计算。

    Parameters
    ----------
    zenith_deg : array-like
        太阳天顶角（度），允许略大于 90°（此时按 90° 截断）。
    """
    z = np.clip(np.asarray(zenith_deg, dtype=float), 0.0, 90.0)
    return 1.0 / (np.cos(np.radians(z)) + 0.50572 * (96.07995 - z) ** (-1.6364))


@dataclass
class Atmosphere:
    """一条气柱的光学参数集合。

    Attributes
    ----------
    pressure_hpa : float
        地面气压（hPa）。用于瑞利散射的柱量订正。
    aod_550 : float
        550 nm 处气溶胶光学厚度。
    angstrom : float
        气溶胶波长指数。
    ozone_du : float
        臭氧柱量（DU）。
    humidity : float
        相对湿度（0~1）。仅用于气溶胶吸湿增长的经验订正。
    visibility_km : float
        地面能见度（km）。用于校验气溶胶柱量的合理性。
    """

    pressure_hpa: float = P0_HPA
    aod_550: float = 0.15
    angstrom: float = 1.3
    ozone_du: float = OZONE_DU
    humidity: float = 0.6
    visibility_km: float | None = None

    # ---------------------------------------------------------------- 光学厚度
    def rayleigh(self, wl: np.ndarray) -> np.ndarray:
        return rayleigh_optical_depth(wl, self.pressure_hpa)

    def aerosol(self, wl: np.ndarray) -> np.ndarray:
        return aerosol_optical_depth(wl, self.aod_550, self.angstrom)

    def ozone(self, wl: np.ndarray) -> np.ndarray:
        return ozone_optical_depth(wl, self.ozone_du)

    def total_optical_depth(self, wl: np.ndarray) -> np.ndarray:
        """垂直气柱总光学厚度（瑞利 + 气溶胶 + 臭氧）。"""
        return self.rayleigh(wl) + self.aerosol(wl) + self.ozone(wl)

    def slant_optical_depth(self, wl: np.ndarray, zenith_deg: float) -> np.ndarray:
        """太阳光路斜程光学厚度。"""
        return self.total_optical_depth(wl) * float(air_mass_kasten_young(zenith_deg))

    def transmittance(self, wl: np.ndarray, zenith_deg: float) -> np.ndarray:
        """太阳直射光透过率（沿斜程路径）。"""
        return np.exp(-self.slant_optical_depth(wl, zenith_deg))

    # ------------------------------------------------------------ 散射系数
    def scattering_optical_depth(self, wl: np.ndarray) -> np.ndarray:
        """散射部分的光学厚度（瑞利 + 气溶胶），不含臭氧吸收。

        臭氧在可见光只吸收不散射，所以放在吸收项里。
        """
        return self.rayleigh(wl) + self.aerosol(wl)

    def absorption_optical_depth(self, wl: np.ndarray) -> np.ndarray:
        return self.ozone(wl)

    # ------------------------------------------------------------ 一致性校验
    def koschmieder_aod(self) -> float:
        """由能见度按 Koschmieder 关系反推的 550 nm 消光系数对应的 AOD。

        公式：β_ext(550) = 3.912 / V（V 单位 km），再乘以气溶胶标高 H
        （取 1.2 km）得到柱量。用于在只有能见度没有 AOD 时做交叉校验。
        """
        if not self.visibility_km or self.visibility_km <= 0:
            return float("nan")
        beta = 3.912 / self.visibility_km          # km^-1
        return beta * 1.2                           # 标高 1.2 km

    def describe(self) -> dict:
        """给前端用的参数快照。"""
        return {
            "pressure_hpa": round(self.pressure_hpa, 1),
            "aod_550": round(self.aod_550, 3),
            "angstrom": round(self.angstrom, 2),
            "ozone_du": round(self.ozone_du, 1),
            "humidity": round(self.humidity, 3),
            "visibility_km": None if self.visibility_km is None else round(self.visibility_km, 1),
        }
