"""数据接入层。

本引擎定位：**全球、零服务器成本、高精度、多模型交叉验证**的朝晚霞预测系统。

数据源只有三处，全部免费、免 Key、支持 CORS，浏览器可直连：

* `Open-Meteo Forecast API`_ —— ECMWF IFS / DWD ICON / NOAA GFS 三套独立
  全球模型，观测点 + 400 km 光路多点批量
* `Open-Meteo Elevation API`_ —— Copernicus 90 m DEM 批量高程
* `Open-Meteo Air Quality API`_ —— CAMS 气溶胶光学厚度
* `NASA GIBS WMTS`_ —— Himawari / GOES 静止卫星红外云图

.. _Open-Meteo Forecast API: https://api.open-meteo.com/v1/forecast
.. _Open-Meteo Elevation API: https://api.open-meteo.com/v1/elevation
.. _Open-Meteo Air Quality API: https://air-quality-api.open-meteo.com/v1/air-quality
.. _NASA GIBS WMTS: https://gibs.earthdata.nasa.gov/wmts/epsg3857/best

已知局限（如实标注，不掩饰）
--------------------------
* **中国气象局 GRAPES 未接入**：其数据服务需实名注册账号，无法进公开 CI
  与浏览器直连场景。
* **欧洲与非洲无实时静止卫星云图**：GIBS 3977 个图层中只有 Himawari 与
  GOES-East/West 三套静止红外层，无 Meteosat/MSG/SEVIRI。
* **ECMWF 用 0.25° 而非 9 km HRES**：实测 ``ecmwf_ifs`` 的
  ``relative_humidity_700hPa`` 整段为 null，故退回 ``ecmwf_ifs025``。
* **能见度不读接口值**：ECMWF 与 ICON 的 ``visibility`` 整段为 null，
  评分端统一用 Koschmieder 关系式推算，见 :mod:`.visibility`。
"""

from .models import (
    MODELS,
    MODEL_WEIGHTS,
    RAY_DISTANCES_KM,
    RAY_VARS,
    SITE_VARS,
    TERRAIN_DISTANCES_KM,
    Aerosol,
    ModelSample,
    RayPath,
    RayPoint,
    SiteData,
    TerrainProfile,
)
from .openmeteo import (
    FetchError,
    along_azimuth_km,
    destination_point,
    fetch_aerosol,
    fetch_ray_path,
    fetch_site_data,
    fetch_terrain,
    great_circle_km,
    summarize,
)
from .satellite import (
    LAYERS,
    UNCOVERED_REGIONS,
    SatelliteCoverage,
    SatelliteLayer,
    as_config as satellite_config,
    coverage_for,
    layer_for_longitude,
)
from .visibility import (
    equivalent_visibility_km,
    extinction,
    fog_risk,
)

__all__ = [
    # 常量
    "MODELS", "MODEL_WEIGHTS", "RAY_DISTANCES_KM", "RAY_VARS", "SITE_VARS",
    "TERRAIN_DISTANCES_KM",
    # 结构
    "Aerosol", "ModelSample", "RayPath", "RayPoint", "SiteData", "TerrainProfile",
    # 抓取
    "FetchError", "fetch_aerosol", "fetch_ray_path", "fetch_site_data",
    "fetch_terrain", "summarize",
    # 几何
    "along_azimuth_km", "destination_point", "great_circle_km",
    # 卫星
    "LAYERS", "UNCOVERED_REGIONS", "SatelliteCoverage", "SatelliteLayer",
    "coverage_for", "layer_for_longitude", "satellite_config",
    # 能见度
    "equivalent_visibility_km", "extinction", "fog_risk",
]
