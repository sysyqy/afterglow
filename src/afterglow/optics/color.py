"""光谱 → CIE XYZ → sRGB 的颜色合成。

色度学出处
----------
* CIE 1931 2° 标准观察者配色函数，采用 Wyman, Sloan & Shirley (2013) 的
  多瓣分段高斯解析拟合（*Simple Analytic Approximations to the CIE XYZ
  Color Matching Functions*, JCGT 2(2), 11 pp.）。论文指出该拟合引入的误差
  小于 CIE 标准本身聚合的不同受试者数据之间的方差，且远优于 30 nm 粗分箱。
* sRGB 转换矩阵与传递函数：IEC 61966-2-1（1999）。
* 太阳光谱：Planck 黑体 5778 K 近似外层大气太阳光谱。色度计算只关心
  光谱的**相对形状**，黑体近似的残余误差对结果色相影响可忽略。

为什么用解析拟合而不是查表
--------------------------
配色函数表有 81 个波长点 × 3 通道，来源多、版本杂，手抄极易出错。
解析拟合只有 7 组系数，可在代码里自检。
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

__all__ = [
    "cie_xyz_1931",
    "planck_spectrum",
    "spectrum_to_xyz",
    "xyz_to_srgb",
    "spectrum_to_rgb",
    "linear_to_srgb",
    "srgb_to_hex",
    "RGB",
]

# ---------------------------------------------------------------------------
# CIE 1931 2° 配色函数的 Wyman et al. (2013) 拟合系数（论文表 1）
# ---------------------------------------------------------------------------
# 形式：x(λ) = Σ α_i · exp(-0.5 · ((λ-β_i) · S(λ-β_i, γ_i, δ_i))²)
# 其中 S(x, γ, δ) = γ 当 x < 0，否则 δ。
_X_Lobes = (
    (0.362, 442.0, 0.0624, 0.0374),
    (1.056, 599.8, 0.0264, 0.0323),
    (-0.065, 501.1, 0.0490, 0.0382),
)
_Y_Lobes = (
    (0.821, 568.8, 0.0213, 0.0247),
    (0.286, 530.9, 0.0613, 0.0322),
)
_Z_Lobes = (
    (1.217, 437.0, 0.0845, 0.0278),
    (0.681, 459.0, 0.0385, 0.0725),
)


def _fit(lobes: tuple, wl: np.ndarray) -> np.ndarray:
    out = np.zeros_like(wl, dtype=float)
    for alpha, beta, gamma, delta in lobes:
        x = wl - beta
        scale = np.where(x < 0.0, gamma, delta)
        out += alpha * np.exp(-0.5 * (x * scale) ** 2)
    return out


def cie_xyz_1931(wavelength_nm: np.ndarray | float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """CIE 1931 2° 配色函数 (x̄, ȳ, z̄)。

    Parameters
    ----------
    wavelength_nm : array-like
        波长（nm）。

    Returns
    -------
    (x, y, z) : tuple of ndarray
    """
    wl = np.asarray(wavelength_nm, dtype=float)
    return _fit(_X_Lobes, wl), _fit(_Y_Lobes, wl), _fit(_Z_Lobes, wl)


# ---------------------------------------------------------------------------
# 光源
# ---------------------------------------------------------------------------

def planck_spectrum(wavelength_nm: np.ndarray | float, temperature_k: float = 5778.0) -> np.ndarray:
    """Planck 黑体辐射谱（相对值，归一化到 550 nm 处为 1）。

    Parameters
    ----------
    wavelength_nm : array-like
    temperature_k : float
        黑体温度（K）。太阳取 5778 K。
    """
    wl_m = np.asarray(wavelength_nm, dtype=float) * 1e-9
    h = 6.62607015e-34
    c = 2.99792458e8
    k = 1.380649e-23
    spec = (2 * h * c ** 2) / (wl_m ** 5) / np.expm1(h * c / (wl_m * k * temperature_k))
    ref = (2 * h * c ** 2) / ((550e-9) ** 5) / np.expm1(h * c / (550e-9 * k * temperature_k))
    return spec / ref


# ---------------------------------------------------------------------------
# 光谱 → XYZ → sRGB
# ---------------------------------------------------------------------------

def spectrum_to_xyz(
    spectrum: np.ndarray,
    wavelength_nm: np.ndarray,
    *,
    normalize: bool = True,
) -> tuple[float, float, float]:
    """光谱功率分布 → CIE XYZ 三刺激值。

    Parameters
    ----------
    spectrum : ndarray
        各波长处的相对功率。
    wavelength_nm : ndarray
        波长（nm），需与 spectrum 等长。
    normalize : bool
        True 时按 Y 归一化（亮度归一，色度保留）。
    """
    wl = np.asarray(wavelength_nm, dtype=float)
    sp = np.asarray(spectrum, dtype=float)
    xb, yb, zb = cie_xyz_1931(wl)
    # 5 nm 步长用梯形积分
    X = float(np.trapezoid(sp * xb, wl))
    Y = float(np.trapezoid(sp * yb, wl))
    Z = float(np.trapezoid(sp * zb, wl))
    if normalize and Y > 0:
        X, Z = X / Y, Z / Y
        Y = 1.0
    return X, Y, Z


#: XYZ → 线性 sRGB 矩阵（IEC 61966-2-1，D65 白点）
_XYZ_TO_SRGB = np.array([
    [3.2404542, -1.5371385, -0.4985314],
    [-0.9692660, 1.8760108, 0.0415560],
    [0.0556434, -0.2040259, 1.0572252],
])


def linear_to_srgb(c: np.ndarray | float) -> np.ndarray:
    """线性 sRGB → 伽马编码 sRGB（IEC 61966-2-1 分段函数）。"""
    c = np.asarray(c, dtype=float)
    return np.where(c <= 0.0031308, 12.92 * c, 1.055 * np.power(np.clip(c, 0, None), 1 / 2.4) - 0.055)


def xyz_to_srgb(X: float, Y: float, Z: float, *, clip: bool = True) -> np.ndarray:
    """XYZ → sRGB（0~1，伽马编码）。"""
    rgb = _XYZ_TO_SRGB @ np.array([X, Y, Z], dtype=float)
    if clip:
        rgb = np.clip(rgb, 0.0, 1.0)
    return linear_to_srgb(rgb)


@dataclass(frozen=True)
class RGB:
    """一个 sRGB 颜色。"""

    r: float
    g: float
    b: float

    @classmethod
    def from_array(cls, arr: np.ndarray) -> "RGB":
        a = np.clip(np.asarray(arr, dtype=float), 0.0, 1.0)
        return cls(float(a[0]), float(a[1]), float(a[2]))

    @property
    def hex(self) -> str:
        return "#{:02x}{:02x}{:02x}".format(
            int(round(self.r * 255)), int(round(self.g * 255)), int(round(self.b * 255))
        )

    @property
    def luminance(self) -> float:
        """相对亮度（sRGB 系数）。"""
        return 0.2126 * self.r + 0.7152 * self.g + 0.0722 * self.b

    @property
    def saturation(self) -> float:
        """HSV 饱和度。"""
        mx, mn = max(self.r, self.g, self.b), min(self.r, self.g, self.b)
        return 0.0 if mx == 0 else (mx - mn) / mx

    def to_list(self) -> list[float]:
        return [round(self.r, 4), round(self.g, 4), round(self.b, 4)]


def srgb_to_hex(rgb: np.ndarray | RGB) -> str:
    return rgb.hex if isinstance(rgb, RGB) else RGB.from_array(rgb).hex


def spectrum_to_rgb(
    spectrum: np.ndarray,
    wavelength_nm: np.ndarray,
    *,
    brightness: float = 1.0,
    hue_preserving: bool = True,
) -> RGB:
    """光谱 → sRGB 颜色。

    Parameters
    ----------
    spectrum : ndarray
    wavelength_nm : ndarray
    brightness : float
        亮度系数。>1 推向白色（模拟过曝），<1 变暗。
    hue_preserving : bool
        True（默认）时按最大通道归一化，**保持色相**：先算线性 RGB，
        若最大值 > 1 则整体等比缩放。False 时按 Y 归一化后直接裁剪，
        会因通道溢出改变色相（晴空蓝天会从蓝偏成青）。

        天空调色必须用 True：蓝天光谱归一化到 Y=1 后 G、B 通道都溢出，
        裁剪会把红色相对抬高，色相失真。
    """
    X, Y, Z = spectrum_to_xyz(spectrum, wavelength_nm)
    lin = _XYZ_TO_SRGB @ np.array([X, Y, Z], dtype=float)

    if hue_preserving:
        peak = float(np.max(lin))
        if peak > 0:
            lin = lin / peak
        lin = np.clip(lin, 0.0, 1.0)
    else:
        lin = np.clip(lin, 0.0, 1.0)

    lin = lin * brightness
    rgb = linear_to_srgb(np.clip(lin, 0.0, 1.0))
    return RGB.from_array(rgb)
