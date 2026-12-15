"""实况静止卫星红外云图图层元数据（NASA GIBS WMTS）。

所有字段都来自 2026-12-13 对 Capabilities 的真实解析与瓦片实测，
不是从文档抄的。

关键约束
--------
* 瓦片 URL 的路径段顺序是 ``{TileMatrix}/{TileRow}/{TileCol}``，
  TileMatrix 就是标准 Web Mercator 的 z。
* 这三层图层的 ``TileMatrixSetLimits`` **最高只到 z=5**。
  请求 z>=6 会返回 HTTP 400 ``TILEMATRIXSET is invalid for LAYER``。
  前端必须设 ``maxNativeZoom: 5``、``maxZoom: 18``。
* 时间必须是精确到分钟的 ISO 时间戳（步长 10 分钟），给日期会 400。
  最近可用时刻取 Capabilities 的 ``<Default>``，不要硬编码日期。
* CORS ``Access-Control-Allow-Origin: *``，另有
  ``Access-Control-Expose-Headers: layer-time-actual``，前端可用它显示
  卫星真实成像时间。

覆盖范围
--------
GIBS 的 3977 个图层里只有 Himawari（亚太）与 GOES-East/West（美洲）三套
静止卫星红外层，**没有 Meteosat/MSG/SEVIRI**（实测 0 个匹配）。
所以欧洲与非洲区域明确标记为无实时静止图层，不硬拉空瓦片。
"""

from __future__ import annotations

from dataclasses import dataclass, field

GIBS_BASE = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best"

#: 这三层图层的 TileMatrixSet（Capabilities 实测）。
TILE_MATRIX_SET = "GoogleMapsCompatible_Level6"

#: 有效最高级别。超过就 400。
MAX_NATIVE_ZOOM = 5

#: 前端可放大到的级别（超出 native 的部分由客户端拉伸）。
MAX_ZOOM = 18

#: 时间步长（分钟）。
TIME_STEP_MINUTES = 10

#: 响应里暴露真实成像时间的头。
LAYER_TIME_HEADER = "layer-time-actual"


@dataclass(frozen=True)
class SatelliteLayer:
    """一个静止卫星红外图层。"""

    layer: str
    region: str
    #: 覆盖的经度范围（度）。用于按目标经度选图层。
    lon_min: float
    lon_max: float
    #: 覆盖的纬度范围（度）。
    lat_min: float = -85.0
    lat_max: float = 85.0
    tile_matrix_set: str = TILE_MATRIX_SET
    max_native_zoom: int = MAX_NATIVE_ZOOM
    format: str = "image/png"
    note: str = ""

    def tile_url(self, timestamp: str) -> str:
        """拼一张瓦片的 URL。

        ``timestamp`` 必须是 ``YYYY-MM-DDTHH:MM:SSZ`` 形式（精确到分钟，
        步长 10 分钟）。
        """
        return (f"{GIBS_BASE}/{self.layer}/default/{timestamp}/"
                f"{self.tile_matrix_set}/{{z}}/{{y}}/{{x}}.{self.format.split('/')[-1]}")


#: 可用的静止卫星红外图层（实测 200 且非空白瓦片）。
LAYERS: tuple[SatelliteLayer, ...] = (
    SatelliteLayer(
        layer="Himawari_AHI_Band13_Clean_Infrared",
        region="亚太",
        lon_min=60.0, lon_max=180.0,
        note="覆盖东亚、东南亚、澳大利亚、西太平洋",
    ),
    SatelliteLayer(
        layer="GOES-West_ABI_Band13_Clean_Infrared",
        region="美洲西",
        lon_min=-180.0, lon_max=-100.0,
        note="覆盖北美西部、太平洋东部",
    ),
    SatelliteLayer(
        layer="GOES-East_ABI_Band13_Clean_Infrared",
        region="美洲东",
        lon_min=-100.0, lon_max=10.0,
        note="覆盖北美东部、南美、大西洋西部",
    ),
)

#: 没有实时静止红外图层的区域。配置里明确标记，前端不硬拉空瓦片。
UNCOVERED_REGIONS: tuple[dict, ...] = (
    {
        "region": "欧洲与非洲",
        "lonRange": [10.0, 60.0],
        "reason": "GIBS 无 Meteosat/MSG/SEVIRI 静止红外层（实测 3977 个图层中 0 个匹配）",
    },
)


def layer_for_longitude(lon: float) -> SatelliteLayer | None:
    """按目标经度选图层。

    欧洲/非洲经度段返回 ``None``——那里没有实时静止红外层。
    """
    for layer in LAYERS:
        if layer.lon_min <= lon < layer.lon_max:
            return layer
    return None


def layers_for_latitude(lat: float) -> tuple[SatelliteLayer, ...]:
    """按纬度过滤（当前三层都覆盖 ±85°，保留接口以便将来加入极轨层）。"""
    return tuple(l for l in LAYERS if l.lat_min <= lat <= l.lat_max)


@dataclass
class SatelliteCoverage:
    """某经纬度是否有实时静止卫星云图。"""

    available: bool
    layer: SatelliteLayer | None = None
    reason: str = ""
    uncovered: list[dict] = field(default_factory=list)


def coverage_for(lat: float, lon: float) -> SatelliteCoverage:
    """判断某点能否叠加实况卫星云图。"""
    layer = layer_for_longitude(lon)
    if layer is None:
        uncovered = [u for u in UNCOVERED_REGIONS
                     if u["lonRange"][0] <= lon < u["lonRange"][1]]
        reason = (uncovered[0]["reason"] if uncovered
                  else "该经度不在任何静止卫星红外图层的覆盖范围内")
        return SatelliteCoverage(available=False, reason=reason, uncovered=uncovered)
    return SatelliteCoverage(available=True, layer=layer, reason=layer.note)


def as_config() -> dict:
    """导出给前端用的图层配置。"""
    return {
        "base": GIBS_BASE,
        "tileMatrixSet": TILE_MATRIX_SET,
        "maxNativeZoom": MAX_NATIVE_ZOOM,
        "maxZoom": MAX_ZOOM,
        "timeStepMinutes": TIME_STEP_MINUTES,
        "layerTimeHeader": LAYER_TIME_HEADER,
        "layers": [{
            "layer": l.layer,
            "region": l.region,
            "lonRange": [l.lon_min, l.lon_max],
            "latRange": [l.lat_min, l.lat_max],
            "format": l.format,
            "note": l.note,
            "urlTemplate": l.tile_url("{Time}"),
        } for l in LAYERS],
        "uncovered": list(UNCOVERED_REGIONS),
    }
