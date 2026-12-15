"""暮光天空的单次散射辐射传输。

为什么需要这个模块
------------------
"晚霞是什么颜色"不是一个经验问题，而是辐射传输问题：

* **直射光模型算不出天顶的蓝调**。太阳直射光在掠过大气后只剩橙红，
  永远给不出蓝调时刻那种深蓝。蓝色来自**高层大气对阳光的瑞利散射**。
* **Hulburt (1953) 的经典结论**：太阳天顶角 90° 时，瑞利散射只贡献日落
  天顶天空蓝色的 1/3，**臭氧 Chappuis 吸收贡献 2/3**。不把臭氧放进吸收项，
  暮光天空会系统性偏黄偏绿（这是 1953 年以前理论上认为"日落天顶应该是
  蓝绿色→黄昏变黄"与实测不符的根因）。
* **地球阴影**：太阳落到观测者地平线下后，阳光是"擦过地球表面"去照亮
  高层大气的，光路几何完全不同于白天。

因此本模块实现一个球面几何的分层单次散射模型，沿视线积分：

.. math::

    L(\\lambda) = E_\\odot(\\lambda) \\int_0^\\infty
        \\big[\\beta_R P_R(\\Theta) + \\beta_a P_a(\\Theta)\\big]
        \\cdot T_{sun}(s,\\lambda) \\cdot T_{view}(s,\\lambda)\\, ds

物理与几何出处
--------------
* 单次散射近似与分层积分：Haber, Magnor & Seidel (2005), *Physically-based
  simulation of twilight phenomena*, ACM TOG 24(4), 1353-1373。
  本模块忽略多次散射（Haber 指出多次散射在暮光中贡献可达 10~20%，
  主要影响亮度而非色相）。
* 瑞利相函数 P_R = 3/4·(1+cos²Θ)：瑞利散射标准形式。
* 气溶胶相函数：Henyey-Greenstein，g = 0.7（典型大陆气溶胶前向散射）。
* 臭氧 Chappuis 吸收：见 :mod:`afterglow.optics.atmosphere`。
* 地球阴影与折射：见 :func:`earth_shadow_distance`。

模型局限（如实说明）
--------------------
* 忽略多次散射 → 暮光末段亮度偏暗。
* 气溶胶按单一 HG 相函数处理，未做 Mie 精确计算。
* 未计入云对入射光的再散射（云层染色在 :mod:`afterglow.clouds` 中单独处理）。
* 大气顶取 100 km，标高取常数，不随纬度/季节变化。
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from ..astro.solar import DEG, RAD
from ..optics.atmosphere import DEFAULT_WAVELENGTHS_NM, Atmosphere
from ..optics.color import planck_spectrum, spectrum_to_rgb, RGB

__all__ = [
    "EARTH_RADIUS_KM",
    "RayleighScaleHeight",
    "ViewGeometry",
    "SkyRadiance",
    "single_scattering",
    "sky_color",
    "earth_shadow_distance",
]

EARTH_RADIUS_KM = 6371.0
TOP_OF_ATMOSPHERE_KM = 100.0


@dataclass(frozen=True)
class RayleighScaleHeight:
    """大气成分的标高。"""

    air_km: float = 8.5        # 空气分子（瑞利散射）
    aerosol_km: float = 1.2    # 气溶胶（消光 + 散射）
    ozone_km: float = 22.0     # 臭氧层（中心高度）


@dataclass(frozen=True)
class ViewGeometry:
    """观测几何。"""

    sun_elevation_deg: float      # 观测点处太阳高度角（负值=地平线下）
    view_zenith_deg: float        # 观测方向天顶角（0=天顶，90=地平线）
    view_azimuth_rel_deg: float   # 观测方位角相对太阳方位角（0=正对太阳）
    observer_height_km: float = 0.0

    @property
    def scattering_angle_deg(self) -> float:
        """散射角 Θ（入射阳光方向与视线方向的夹角）。"""
        sz = (90.0 - self.sun_elevation_deg) * DEG
        vz = self.view_zenith_deg * DEG
        dphi = self.view_azimuth_rel_deg * DEG
        cos_theta = math.cos(sz) * math.cos(vz) + math.sin(sz) * math.sin(vz) * math.cos(dphi)
        # 视线指向天空（与光传播方向相反），散射角取补
        return math.acos(max(-1.0, min(1.0, -cos_theta))) * RAD


@dataclass
class SkyRadiance:
    """单次散射计算结果。"""

    spectrum: np.ndarray            # 各波长辐亮度（相对单位）
    wavelength_nm: np.ndarray
    geometry: ViewGeometry
    sun_elevation_deg: float
    air_mass_along_view: float
    earth_shadow_height_km: float   # 视线被地影遮挡的起始高度
    cloud_tint: RGB | None = None   # 视线方向若被云覆盖时云的受光颜色
    diagnostics: dict = field(default_factory=dict)

    @property
    def color(self) -> RGB:
        return spectrum_to_rgb(self.spectrum, self.wavelength_nm)

    @property
    def brightness(self) -> float:
        """相对亮度（以 550 nm 辐亮度衡量，未归一化）。"""
        idx = int(np.argmin(np.abs(self.wavelength_nm - 550.0)))
        return float(self.spectrum[idx])


# ---------------------------------------------------------------------------
# 地球阴影
# ---------------------------------------------------------------------------

def earth_shadow_distance(height_km: float, sun_elevation_deg: float) -> float:
    """从高度 height_km 处沿太阳方向走多远会撞上地球（km）。

    返回 ``math.inf`` 表示不被遮挡（阳光可直达）。

    推导：设观测点位置矢量 P（地心坐标），太阳方向单位矢量 d_s。
    求 |P + s·d_s| = R 的最小正根。设 r = |P| = R + h，

    .. math::

        s^2 + 2 s r \\cos\\psi + r^2 - R^2 = 0, \\quad
        \\psi = \\text{太阳方向与当地天顶夹角}

    判别式 Δ = r²cos²ψ - (r² - R²) < 0 时无实根 → 不遮挡。
    """
    r = EARTH_RADIUS_KM + height_km
    psi = (90.0 - sun_elevation_deg) * DEG
    cos_psi = math.cos(psi)
    disc = r * r * cos_psi * cos_psi - (r * r - EARTH_RADIUS_KM ** 2)
    if disc < 0.0:
        return math.inf
    sqrt_disc = math.sqrt(disc)
    s1 = -r * cos_psi - sqrt_disc
    s2 = -r * cos_psi + sqrt_disc
    positive = [s for s in (s1, s2) if s > 0.0]
    return min(positive) if positive else math.inf


def _local_sun_elevation(
    height_km: float, arc_deg: float, sun_elevation_deg: float, azimuth_rel_deg: float
) -> float:
    """沿视线走过 arc_deg 地心角后，该点处的当地太阳高度角（度）。

    球面几何：观测点与该点的地心角为 ``arc``，该点天顶方向相对观测点天顶
    转过 ``arc``。太阳方向固定（平行光），因此该点看到太阳的高度角为

    .. math::

        \\sin h' = \\sin h \\cos(\\text{arc})
                   + \\cos h \\sin(\\text{arc}) \\cos(\\Delta\\phi)
    """
    h = sun_elevation_deg * DEG
    a = arc_deg * DEG
    dphi = azimuth_rel_deg * DEG
    sin_hp = math.sin(h) * math.cos(a) + math.cos(h) * math.sin(a) * math.cos(dphi)
    return math.asin(max(-1.0, min(1.0, sin_hp))) * RAD


def _path_to_top(height_km: float, local_sun_elev_deg: float) -> float:
    """从高度 height_km 处沿太阳方向走到大气顶的距离（km）。"""
    r = EARTH_RADIUS_KM + height_km
    r_top = EARTH_RADIUS_KM + TOP_OF_ATMOSPHERE_KM
    sin_h = math.sin(local_sun_elev_deg * DEG)
    disc = r * r * sin_h * sin_h + r_top * r_top - r * r
    if disc < 0.0:
        return math.inf
    return -r * sin_h + math.sqrt(disc)


def _sun_path_optical_depth(
    height_km: float,
    local_sun_elev_deg: float,
    tau_ray: np.ndarray,
    tau_aer: np.ndarray,
    tau_oz: np.ndarray,
    scales: "RayleighScaleHeight",
    n_steps: int = 60,
) -> np.ndarray | None:
    """从高度 height_km 处沿太阳方向到大气顶的光学厚度（数值积分）。

    用数值积分而不是 Kasten-Young 经验式，原因有两个：

    1. **暮光时太阳在地平线下**，经验式失效。此时阳光擦过地球表面去照亮
       高层大气，光路先下降再上升，形状与白天的单调斜程完全不同。
       硬套 AM=38 会让暮光亮度衰减过快（-8° 就几乎全黑）。
    2. **地球阴影自然处理**：先算出撞地球的距离，再沿路径积分，
       遮挡与光学厚度一并得到。

    Returns
    -------
    ndarray or None
        各波长的光学厚度。若该点被地球遮挡，返回 ``None``。
    """
    s_shadow = earth_shadow_distance(height_km, local_sun_elev_deg)
    if s_shadow != math.inf:
        return None                      # 该点在地球阴影内

    s_top = _path_to_top(height_km, local_sun_elev_deg)
    if not math.isfinite(s_top) or s_top <= 0.0:
        return None

    s_end = min(s_top, 4000.0)
    edges = np.geomspace(0.02, s_end, n_steps + 1)
    mid = 0.5 * (edges[:-1] + edges[1:])
    ds = np.diff(edges)

    r = EARTH_RADIUS_KM + height_km
    sin_h = math.sin(local_sun_elev_deg * DEG)
    z = np.sqrt(r * r + mid * mid + 2.0 * r * mid * sin_h) - EARTH_RADIUS_KM
    z = np.clip(z, 0.0, TOP_OF_ATMOSPHERE_KM)

    rho_air = np.exp(-z / scales.air_km)
    rho_aer = np.exp(-z / scales.aerosol_km)
    # 臭氧层：中心 22 km，半宽约 3 km 的类高斯廓线
    rho_oz = np.exp(-0.5 * ((z - scales.ozone_km) / 3.0) ** 2)

    col_air = float(np.sum(rho_air * ds)) / scales.air_km
    col_aer = float(np.sum(rho_aer * ds)) / scales.aerosol_km
    col_oz = float(np.sum(rho_oz * ds)) / scales.ozone_km

    return tau_ray * col_air + tau_aer * col_aer + tau_oz * col_oz


# ---------------------------------------------------------------------------
# 相函数
# ---------------------------------------------------------------------------

def _rayleigh_phase(cos_theta: float) -> float:
    return 0.75 * (1.0 + cos_theta * cos_theta)


def _hg_phase(cos_theta: float, g: float = 0.7) -> float:
    """Henyey-Greenstein 相函数（已归一化，∫P dΩ = 4π）。"""
    return (1.0 - g * g) / (4.0 * math.pi * (1.0 + g * g - 2.0 * g * cos_theta) ** 1.5)


# ---------------------------------------------------------------------------
# 单次散射积分
# ---------------------------------------------------------------------------

def single_scattering(
    atmosphere: Atmosphere,
    geometry: ViewGeometry,
    *,
    wavelength_nm: np.ndarray | None = None,
    n_steps: int = 200,
    max_path_km: float = 900.0,
    aerosol_g: float = 0.7,
    scales: RayleighScaleHeight | None = None,
) -> SkyRadiance:
    """沿视线积分单次散射，得到天空辐亮度谱。

    Parameters
    ----------
    atmosphere : Atmosphere
        气柱光学参数。
    geometry : ViewGeometry
        观测几何。
    wavelength_nm : ndarray, optional
        波长网格，默认 380~780 nm 步长 5 nm。
    n_steps : int
        沿视线的积分步数。
    max_path_km : float
        视线积分上限（km）。天顶角接近 90° 时需要走得远。
    aerosol_g : float
        气溶胶 HG 相函数不对称因子。
    scales : RayleighScaleHeight, optional
        各成分标高。

    Returns
    -------
    SkyRadiance
    """
    wl = DEFAULT_WAVELENGTHS_NM if wavelength_nm is None else np.asarray(wavelength_nm, dtype=float)
    sc = scales or RayleighScaleHeight()

    # 垂直气柱光学厚度分解到各成分
    tau_ray = atmosphere.rayleigh(wl)                       # 瑞利散射
    tau_aer = atmosphere.aerosol(wl)                        # 气溶胶消光
    tau_oz = atmosphere.ozone(wl)                           # 臭氧吸收（不散射）

    cos_theta = math.cos(geometry.scattering_angle_deg * DEG)
    p_ray = _rayleigh_phase(cos_theta)
    p_aer = _hg_phase(cos_theta, aerosol_g)

    # 太阳光谱（大气层外）
    e_sun = planck_spectrum(wl)

    vz = geometry.view_zenith_deg * DEG
    cos_vz = math.cos(vz)
    sin_vz = math.sin(vz)

    # 步长：近处密、远处疏（对数分布），覆盖 0.1 ~ max_path km
    s_edges = np.geomspace(0.05, max_path_km, n_steps + 1)
    s_mid = 0.5 * (s_edges[:-1] + s_edges[1:])
    ds = np.diff(s_edges)

    spectrum = np.zeros_like(wl)
    tau_view = np.zeros_like(wl)       # 沿视线已累积的光学厚度
    i550 = int(np.argmin(np.abs(wl - 550.0)))
    lit_from_height = 0.0              # 视线上第一个仍被阳光照亮的高度
    seen_lit = False

    for s, d in zip(s_mid, ds):
        # 该点高度（球面几何）
        r = math.sqrt((EARTH_RADIUS_KM + geometry.observer_height_km) ** 2
                      + s * s + 2.0 * (EARTH_RADIUS_KM + geometry.observer_height_km) * s * cos_vz)
        z = r - EARTH_RADIUS_KM
        if z > TOP_OF_ATMOSPHERE_KM:
            break

        # 该点相对观测者的地心角
        arc_deg = math.degrees(s / EARTH_RADIUS_KM)
        h_local = _local_sun_elevation(z, arc_deg, geometry.sun_elevation_deg,
                                       geometry.view_azimuth_rel_deg)

        # 密度廓线
        rho_air = math.exp(-z / sc.air_km)
        rho_aer = math.exp(-z / sc.aerosol_km)

        # ---- 阳光到该点的透过率（数值积分光路，含地球阴影）----
        tau_sun = _sun_path_optical_depth(z, h_local, tau_ray, tau_aer, tau_oz, sc)
        if tau_sun is None:
            # 该点在地球阴影内，无直射阳光
            continue
        t_sun = np.exp(-tau_sun)
        if not seen_lit:
            lit_from_height = z
            seen_lit = True

        # ---- 视线到该点的透过率 ----
        # 垂直柱量 τ 分布在标高 H 上，局部消光系数 β(z) = τ·ρ(z)/H
        beta_ray = tau_ray * rho_air / sc.air_km
        beta_aer = tau_aer * rho_aer / sc.aerosol_km
        tau_view = tau_view + (beta_ray + beta_aer) * d
        t_view = np.exp(-tau_view)

        # ---- 散射源函数 ----
        source = beta_ray * p_ray + beta_aer * p_aer
        spectrum += e_sun * t_sun * t_view * source * d

    return SkyRadiance(
        spectrum=spectrum,
        wavelength_nm=wl,
        geometry=geometry,
        sun_elevation_deg=geometry.sun_elevation_deg,
        air_mass_along_view=float(tau_view[i550] / max(tau_ray[i550] + tau_aer[i550], 1e-12)),
        earth_shadow_height_km=lit_from_height,
        diagnostics={
            "n_steps": n_steps,
            "aod_550": atmosphere.aod_550,
            "ozone_du": atmosphere.ozone_du,
            "scattering_angle_deg": round(geometry.scattering_angle_deg, 2),
            "aerosol_g": aerosol_g,
            "tau_view_550": round(float(tau_view[i550]), 4),
        },
    )


def sky_color(
    atmosphere: Atmosphere,
    sun_elevation_deg: float,
    *,
    view_zenith_deg: float = 45.0,
    view_azimuth_rel_deg: float = 0.0,
    **kwargs,
) -> tuple[RGB, SkyRadiance]:
    """便捷接口：给定太阳高度角，返回指定视线方向的天空颜色。"""
    geom = ViewGeometry(
        sun_elevation_deg=sun_elevation_deg,
        view_zenith_deg=view_zenith_deg,
        view_azimuth_rel_deg=view_azimuth_rel_deg,
    )
    rad = single_scattering(atmosphere, geom, **kwargs)
    return rad.color, rad
