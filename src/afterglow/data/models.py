"""数据层的数据结构。

设计原则
--------
* 缺失就是 ``None``，绝不用 0 或 20000 之类的"看起来合理"的值冒充。
* 每个采样点都记下**接口实际返回的坐标**，因为 Open-Meteo 会把请求坐标
  吸附到模型网格（实测广州塔偏移 14.1 km）。光路积分必须用真实距离。
* 模型字段一律带模型名，方便三模型独立评分与分歧度计算。
"""

from __future__ import annotations

from dataclasses import dataclass, field

#: 参与独立评分的三套全球数值模型。
#:
#: ``ecmwf_ifs025`` 而非 ``ecmwf_ifs``（9 km HRES）：实测 ``ecmwf_ifs`` 的
#: ``relative_humidity_700hPa`` 整段为 null（0/72），而 700 hPa 湿度是
#: 高空湿度的关键判据。``ecmwf_ifs025`` 三层云量与 700 hPa 湿度全部非空。
MODELS: tuple[str, ...] = ("ecmwf_ifs025", "icon_seamless", "gfs_seamless")

#: 综合分权重（缺失模型时对剩余模型归一化）。
MODEL_WEIGHTS: dict[str, float] = {
    "ecmwf_ifs025": 0.45,
    "icon_seamless": 0.30,
    "gfs_seamless": 0.25,
}

#: 光路采样距离（km）：覆盖低云 150 km、中云 250 km、高云 395 km 的切线走廊。
RAY_DISTANCES_KM: tuple[float, ...] = (0.0, 35.0, 85.0, 150.0, 225.0, 310.0, 395.0)

#: 地形采样距离（km）：50 km 内的山体遮挡。
TERRAIN_DISTANCES_KM: tuple[float, ...] = (
    0.5, 1.5, 3.0, 5.0, 8.0, 12.0, 17.0, 23.0, 30.0, 40.0, 50.0,
)

#: 观测点（点 0）要拉的全字段。
SITE_VARS: tuple[str, ...] = (
    "cloud_cover", "cloud_cover_low", "cloud_cover_mid", "cloud_cover_high",
    "relative_humidity_2m", "relative_humidity_700hPa", "precipitation",
    "surface_pressure", "temperature_2m", "wind_speed_10m", "weather_code",
    "visibility",
)

#: 远方光路点（点 1~6）只拉精简 4 字段，压缩响应体积。
#: 实测：全字段 7 点 99581 bytes / 1.14 s；精简 36137 bytes / 0.68 s。
RAY_VARS: tuple[str, ...] = (
    "cloud_cover_low", "cloud_cover_mid", "cloud_cover_high", "precipitation",
)


@dataclass
class ModelSample:
    """单个模型在单个采样点的逐小时数据。"""

    model: str
    #: 变量名 -> 逐小时数组（与 ``times`` 对齐）。缺失的变量不在字典里。
    hourly: dict[str, list[float | None]] = field(default_factory=dict)

    def at(self, var: str, index: int) -> float | None:
        """取第 ``index`` 小时的值；变量不存在或该时刻为 null 都返回 ``None``。"""
        arr = self.hourly.get(var)
        if not arr or index >= len(arr):
            return None
        return arr[index]

    def coverage(self, var: str) -> tuple[int, int]:
        """返回 ``(非 null 数, 总数)``，用于判断该模型是否真的提供这个变量。"""
        arr = self.hourly.get(var)
        if not arr:
            return (0, 0)
        return (sum(1 for v in arr if v is not None), len(arr))


@dataclass
class RayPoint:
    """光路上的一个采样点。

    ``requested_*`` 是我们按太阳方位角算出来想采的位置，``latitude`` /
    ``longitude`` 是接口实际返回的吸附后坐标，``distance_km`` 是据此重算的
    沿方位角真实大圆距离。两者可能差十几公里，积分一律用后者。
    """

    index: int
    requested_lat: float
    requested_lon: float
    latitude: float
    longitude: float
    distance_km: float
    elevation_m: float | None = None
    timezone: str | None = None
    utc_offset_seconds: int | None = None
    models: dict[str, ModelSample] = field(default_factory=dict)

    def model(self, name: str) -> ModelSample | None:
        return self.models.get(name)


@dataclass
class RayPath:
    """一条完整的 400 km 光路：观测点 + 远方透光走廊。"""

    #: 用户输入的原始精确坐标。天文与地形计算一律用这个，不用吸附后的。
    origin_lat: float
    origin_lon: float
    azimuth_deg: float
    points: list[RayPoint] = field(default_factory=list)
    #: 逐小时时间轴（接口本地时间，形如 ``2026-12-13T17:00``）。
    times: list[str] = field(default_factory=list)
    utc_offset_seconds: int = 0
    timezone: str = ""

    @property
    def site(self) -> RayPoint | None:
        """观测点（距离 0）。"""
        for p in self.points:
            if p.index == 0:
                return p
        return self.points[0] if self.points else None

    def far_points(self) -> list[RayPoint]:
        """远方透光走廊（不含观测点），按距离升序。"""
        return sorted((p for p in self.points if p.index != 0),
                      key=lambda p: p.distance_km)

    def time_index(self, local_key: str) -> int:
        """把接口本地时间键（``YYYY-MM-DDTHH:00``）换成数组下标。

        找不到精确小时就退回当天第一个可用时刻；再找不到返回 -1。
        """
        try:
            return self.times.index(local_key)
        except ValueError:
            day = local_key[:10]
            for i, t in enumerate(self.times):
                if t.startswith(day):
                    return i
            return -1


@dataclass
class TerrainProfile:
    """太阳方向 50 km 内的地形遮挡。"""

    origin_lat: float
    origin_lon: float
    azimuth_deg: float
    distances_km: list[float] = field(default_factory=list)
    elevations_m: list[float | None] = field(default_factory=list)
    #: 各距离处考虑地球曲率下沉后的视线仰角（度）。
    angles_deg: list[float] = field(default_factory=list)
    #: 该方向真实山体遮挡仰角 = max(0, max(angles))。
    horizon_deg: float = 0.0
    #: 观测点自身海拔。
    origin_elevation_m: float | None = None
    #: 仰角最大处对应的距离（km），用于告诉用户"哪座山挡着"。
    blocking_distance_km: float | None = None
    #: 观测点俯瞰地平线的俯角（度，负值）。高处俯瞰时地平线在真实地平线之下。
    dip_deg: float = 0.0

    @property
    def is_blocked(self) -> bool:
        return self.horizon_deg > 0.05


@dataclass
class Aerosol:
    """CAMS 气溶胶光学厚度（共享给三模型，保证打分口径一致）。"""

    aod_550: float | None = None
    pm2_5: float | None = None
    dust: float | None = None
    european_aqi: float | None = None
    us_aqi: float | None = None
    #: ``cams`` = 真实取到；``fallback`` = 1.5 秒超时后用了缺省值。
    source: str = "fallback"
    hourly: dict[str, list[float | None]] = field(default_factory=dict)
    times: list[str] = field(default_factory=list)


@dataclass
class SiteData:
    """一次单点查询的全部数据。"""

    ray: RayPath
    terrain: TerrainProfile | None = None
    aerosol: Aerosol | None = None
    #: 观测点 GFS 的 ``visibility``（米），仅供微气候胶囊展示，不进评分。
    gfs_visibility_m: float | None = None
    #: GFS 能见度低于 3000 m 时置 True，前端据此提示雾霾风险。
    low_visibility_fog_risk: bool = False
    elapsed_s: float = 0.0
    bytes_downloaded: int = 0
    warnings: list[str] = field(default_factory=list)
