"""Open-Meteo 多模型光路 + 地形 + 气溶胶抓取器。

架构
----
轨道 A：单点实时高精度查询（浏览器直连，零后端成本，全球任意经纬度）。

一次查询拆成 **两个并发请求**：

* 请求 A：观测点 0 的全字段 × 3 模型
* 请求 B：远方 6 点的精简 4 字段 × 3 模型

实测（2026-12-13，广州塔）两个请求合计 1.53 s / 45 KB，远小于单批全字段的
1.14 s / 99 KB。分开的另一个好处是观测点字段可以随需求增减，不影响光路。

限流
----
Open-Meteo 免费版限额是 **600 加权次/分钟**，计费公式::

    sum_over_locations(max(1, vars × models / 10 × max(1, days / 14)))

按此公式：

* 请求 A（1 点 × 12 变量 × 3 模型 × 3 天）≈ 7.7 加权次
* 请求 B（6 点 × 4 变量 × 3 模型 × 3 天）≈ 2.6 加权次

合计约 10.3 加权次/查询，离 600/分钟有充足余量。

坐标吸附
--------
Open-Meteo 会把请求坐标吸附到模型网格：实测请求广州塔 (23.1065, 113.3245)
返回 (23.0000, 113.2500)，偏移 14.1 km。7 点光路里点 0 与点 1 间距 35 km，
吸附后实际可能只有 25 km。

所以拿到返回坐标后，用大圆距离**重算沿太阳方位角的真实距离**，
相邻两点吸附到同一格点时自动去重，直接送进光路积分——不做二次插值。
天文太阳位置与地形遮挡一律使用用户输入的原始精确坐标。
"""

from __future__ import annotations

import json
import logging
import math
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from http.client import RemoteDisconnected

import requests
import requests.adapters

from .models import (
    MODELS,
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
from .visibility import fog_risk

logger = logging.getLogger(__name__)

FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
AIR_QUALITY_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
ELEVATION_URL = "https://api.open-meteo.com/v1/elevation"

USER_AGENT = "afterglow/0.1 (+https://github.com/sysyqy/afterglow)"

#: 单次请求超时（秒）。超过就放弃该请求，不让界面死等。
REQUEST_TIMEOUT_S = 10.0

#: 气溶胶是非阻塞增强项，1.5 秒拿不到就用缺省值，不拖慢主流程。
AEROSOL_TIMEOUT_S = 1.5

#: 最多重试次数。覆盖超时、5xx、SSL 握手与传输层中断。
MAX_RETRIES = 2

#: 可重试的异常类型。
#:
#: 2026-12-13 实测踩坑：三路并发同时建连接时，代理（Fake-IP 段 198.18.x.x）
#: 偶尔掐掉 SSL 握手，报 ``SSLError: UNEXPECTED_EOF_WHILE_READING``。
#: 旧版只重试超时与 5xx，这类异常会直接抛出，导致整次查询失败。
RETRYABLE: tuple[type[BaseException], ...] = (
    requests.exceptions.Timeout,            # 含 ConnectTimeout / ReadTimeout
    requests.exceptions.SSLError,           # 握手被掐、证书链中断
    requests.exceptions.ConnectionError,    # 含 ConnectionResetError / 代理断开
    requests.exceptions.ChunkedEncodingError,  # 响应体传一半断了
    requests.exceptions.ContentDecodingError,
    requests.exceptions.ProxyError,
    RemoteDisconnected,                     # 服务端主动断连（对端 EOF）
    ConnectionResetError,
    TimeoutError,
    OSError,                                # 其余传输层 IO 错误
)

#: 地球平均半径（km）。
EARTH_RADIUS_KM = 6371.0088

#: 计入标准大气折射后的等效地球半径系数。
#: 标准折射让地平线"下沉"，等效于地球半径放大 1/0.85 ≈ 1.17 倍。
REFRACTION_FACTOR = 1.17

#: 缺省 AOD（气溶胶通道超时或该点无数据时用）。
FALLBACK_AOD = 0.15


class FetchError(RuntimeError):
    """抓取失败，携带可读原因。"""


_SESSION: requests.Session | None = None
_SESSION_LOCK = threading.Lock()

#: 退避秒数（第 1、2 次重试前各等这么久）。
RETRY_BACKOFF_S: tuple[float, ...] = (0.5, 1.2)

#: 429 限流时单次等待上限（秒）。等太久会拖垮整批任务。
RATE_LIMIT_MAX_WAIT_S = 20.0


def _session() -> requests.Session:
    """全局复用的 Session。

    并发握手冲突是实测踩到的坑：三路请求同时建连接时，代理（Fake-IP 段
    198.18.x.x）偶尔会掐掉 SSL 握手，报
    ``UNEXPECTED_EOF_WHILE_READING``。复用 Session 走连接池可以显著减少
    新建握手次数。
    """
    global _SESSION
    if _SESSION is None:
        with _SESSION_LOCK:
            if _SESSION is None:
                s = requests.Session()
                s.headers.update({"User-Agent": USER_AGENT})
                adapter = requests.adapters.HTTPAdapter(
                    pool_connections=8, pool_maxsize=8, max_retries=0,
                )
                s.mount("https://", adapter)
                s.mount("http://", adapter)
                _SESSION = s
    return _SESSION


def _http_get(url: str, timeout: float = REQUEST_TIMEOUT_S) -> tuple[bytes, dict[str, str]]:
    """带超时的 GET，返回 ``(body, headers)``。

    重试策略
    --------
    最多重试 ``MAX_RETRIES`` 次，退避 ``RETRY_BACKOFF_S``。以下异常都重试：

    * 超时（``Timeout`` / ``ReadTimeout`` / ``ConnectTimeout``）
    * 传输层中断：``SSLError``、``ConnectionError``、``ChunkedEncodingError``、
      ``RemoteDisconnected``、EOF 类异常
    * 5xx 服务端错误

    4xx 是客户端错误，不重试，直接抛 ``FetchError``。

    2026-12-13 实测：三路并发时 SSL 握手被代理掐断，加了这段重试后
    同样的请求一次通过。
    """
    last_err: Exception | None = None
    for attempt in range(MAX_RETRIES + 1):
        try:
            resp = _session().get(url, timeout=timeout)
            # 429 是限流不是客户端错误，必须重试。
            # 实测（2026-12-14）：连续跑第 3 座城就撞上
            # "Minutely API request limit exceeded"，旧版把 429 归进 4xx
            # 不重试直接抛，导致 build_forecast 抓到空 events，
            # 被日志误报成"极昼/极夜无事件"。
            if resp.status_code == 429:
                wait = RETRY_BACKOFF_S[min(attempt, len(RETRY_BACKOFF_S) - 1)] * 6
                retry_after = resp.headers.get("retry-after")
                if retry_after:
                    try:
                        wait = max(wait, float(retry_after))
                    except ValueError:
                        pass
                wait = min(wait, RATE_LIMIT_MAX_WAIT_S)
                logger.warning("Open-Meteo 限流（429），%.1f 秒后重试 %d/%d",
                               wait, attempt + 1, MAX_RETRIES)
                last_err = FetchError(f"HTTP 429 限流: {resp.text[:160]}")
                if attempt < MAX_RETRIES:
                    time.sleep(wait)
                continue
            if 400 <= resp.status_code < 500:
                raise FetchError(
                    f"HTTP {resp.status_code}: {resp.text[:300]}"
                )
            resp.raise_for_status()
            return resp.content, dict(resp.headers)
        except FetchError:
            raise
        except RETRYABLE as exc:
            last_err = exc
        if attempt < MAX_RETRIES:
            backoff = RETRY_BACKOFF_S[min(attempt, len(RETRY_BACKOFF_S) - 1)]
            logger.debug("请求失败（%s: %s），%.1fs 后重试 %d/%d",
                         type(last_err).__name__, last_err, backoff, attempt + 1, MAX_RETRIES)
            time.sleep(backoff)
    raise FetchError(f"{type(last_err).__name__}: {last_err}")


def _get_json(url: str, timeout: float = REQUEST_TIMEOUT_S) -> tuple[object, int]:
    """GET 并解析 JSON，返回 ``(解析结果, 字节数)``。"""
    body, _ = _http_get(url, timeout)
    try:
        return json.loads(body), len(body)
    except json.JSONDecodeError as exc:
        raise FetchError(f"响应不是合法 JSON: {exc}") from exc


# ------------------------------------------------------------------ 几何

def destination_point(lat: float, lon: float, azimuth_deg: float, distance_km: float) -> tuple[float, float]:
    """大圆航线上从起点沿方位角走 ``distance_km`` 后的终点坐标。"""
    if distance_km <= 0:
        return lat, lon
    brg = math.radians(azimuth_deg)
    d = distance_km / EARTH_RADIUS_KM
    la1, lo1 = math.radians(lat), math.radians(lon)
    la2 = math.asin(
        math.sin(la1) * math.cos(d) + math.cos(la1) * math.sin(d) * math.cos(brg)
    )
    lo2 = lo1 + math.atan2(
        math.sin(brg) * math.sin(d) * math.cos(la1),
        math.cos(d) - math.sin(la1) * math.sin(la2),
    )
    return math.degrees(la2), (math.degrees(lo2) + 540.0) % 360.0 - 180.0


def great_circle_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """两点间大圆距离（km）。"""
    la1, lo1 = math.radians(lat1), math.radians(lon1)
    la2, lo2 = math.radians(lat2), math.radians(lon2)
    h = (math.sin((la2 - la1) / 2) ** 2
         + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2)
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(h)))


def along_azimuth_km(
    origin_lat: float, origin_lon: float,
    point_lat: float, point_lon: float,
    azimuth_deg: float,
) -> float:
    """把一个点投影到"从原点沿方位角的射线"上，返回沿射线的距离（km）。

    用于修正坐标吸附：接口把采样点吸到网格后，它可能偏离我们要求的射线。
    返回值是它在射线上的投影距离；偏离射线多远由调用方判断。
    """
    d = great_circle_km(origin_lat, origin_lon, point_lat, point_lon)
    if d <= 0:
        return 0.0
    brg = math.atan2(
        math.sin(math.radians(point_lon - origin_lon)) * math.cos(math.radians(point_lat)),
        math.cos(math.radians(origin_lat)) * math.sin(math.radians(point_lat))
        - math.sin(math.radians(origin_lat)) * math.cos(math.radians(point_lat))
        * math.cos(math.radians(point_lon - origin_lon)),
    )
    delta = math.degrees(brg) - azimuth_deg
    delta = (delta + 180.0) % 360.0 - 180.0
    return d * math.cos(math.radians(delta))


# ------------------------------------------------------------------ 解析

def _parse_hourly(hourly: dict, model: str, variables: tuple[str, ...]) -> ModelSample:
    """从多模型响应里抽出单个模型的字段（键名形如 ``cloud_cover_low_ecmwf_ifs025``）。"""
    sample = ModelSample(model=model)
    for var in variables:
        for key in (f"{var}_{model}", var):
            if key in hourly:
                sample.hourly[var] = hourly[key]
                break
    return sample


def _build_url(base: str, params: dict) -> str:
    return f"{base}?{urllib.parse.urlencode(params)}"


# ------------------------------------------------------------------ 抓取

def fetch_ray_path(
    lat: float,
    lon: float,
    azimuth_deg: float,
    models: tuple[str, ...] = MODELS,
    forecast_days: int = 3,
    timeout: float = REQUEST_TIMEOUT_S,
) -> tuple[RayPath, int]:
    """抓取整条 400 km 光路。

    返回 ``(RayPath, 下载字节数)``。观测点与远方点拆成两个并发请求。
    """
    requested = [destination_point(lat, lon, azimuth_deg, d) for d in RAY_DISTANCES_KM]
    model_csv = ",".join(models)

    site_params = {
        "latitude": f"{requested[0][0]:.5f}",
        "longitude": f"{requested[0][1]:.5f}",
        "timezone": "auto",
        "hourly": ",".join(SITE_VARS),
        "forecast_days": forecast_days,
        "models": model_csv,
    }
    far_params = {
        "latitude": ",".join(f"{p[0]:.5f}" for p in requested[1:]),
        "longitude": ",".join(f"{p[1]:.5f}" for p in requested[1:]),
        "timezone": "auto",
        "hourly": ",".join(RAY_VARS),
        "forecast_days": forecast_days,
        "models": model_csv,
    }

    total_bytes = 0
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_site = pool.submit(_get_json, _build_url(FORECAST_URL, site_params), timeout)
        f_far = pool.submit(_get_json, _build_url(FORECAST_URL, far_params), timeout)
        site_json, n1 = f_site.result()
        far_json, n2 = f_far.result()
    total_bytes += n1 + n2

    site_list = site_json if isinstance(site_json, list) else [site_json]
    far_list = far_json if isinstance(far_json, list) else [far_json]
    if len(site_list) != 1 or len(far_list) != len(requested) - 1:
        raise FetchError(
            f"批量响应点数不对：观测点 {len(site_list)}（期望 1），"
            f"远方 {len(far_list)}（期望 {len(requested) - 1}）"
        )

    raw_points: list[tuple[int, dict, tuple[str, ...]]] = [(0, site_list[0], SITE_VARS)]
    for i, el in enumerate(far_list, start=1):
        raw_points.append((i, el, RAY_VARS))

    points: list[RayPoint] = []
    seen_coords: set[tuple[float, float]] = set()
    times: list[str] = []
    utc_offset = 0
    tz_name = ""

    for idx, el, variables in raw_points:
        actual_lat = float(el.get("latitude", requested[idx][0]))
        actual_lon = float(el.get("longitude", requested[idx][1]))
        key = (round(actual_lat, 4), round(actual_lon, 4))
        if key in seen_coords:
            # 相邻采样点被吸附到同一格点，去重后由剩余点承担该距离段
            logger.debug("点 %d 与前一点吸附到同一格点 %s，去重", idx, key)
            continue
        seen_coords.add(key)

        hourly = el.get("hourly") or {}
        if idx == 0:
            times = hourly.get("time") or []
            utc_offset = int(el.get("utc_offset_seconds") or 0)
            tz_name = el.get("timezone") or ""

        samples: dict[str, ModelSample] = {}
        for m in models:
            s = _parse_hourly(hourly, m, variables)
            if s.hourly:
                samples[m] = s

        real_dist = (0.0 if idx == 0 else
                     along_azimuth_km(lat, lon, actual_lat, actual_lon, azimuth_deg))
        points.append(RayPoint(
            index=idx,
            requested_lat=requested[idx][0],
            requested_lon=requested[idx][1],
            latitude=actual_lat,
            longitude=actual_lon,
            distance_km=max(0.0, real_dist),
            elevation_m=el.get("elevation"),
            timezone=el.get("timezone"),
            utc_offset_seconds=el.get("utc_offset_seconds"),
            models=samples,
        ))

    if not points or not times:
        raise FetchError("响应缺少 hourly.time，无法定位事件时刻")

    return RayPath(
        origin_lat=lat,
        origin_lon=lon,
        azimuth_deg=azimuth_deg,
        points=points,
        times=times,
        utc_offset_seconds=utc_offset,
        timezone=tz_name,
    ), total_bytes


def dip_angle_deg(elevation_m: float) -> float:
    """高处俯瞰的地平线俯角（度，负值）。

    观测者海拔 ``E0`` 时，几何地平线在真实地平线之下
    ``arccos(R_eff / (R_eff + E0))``。计入标准大气折射后用等效半径
    ``R_eff = 1.17 R``。

    高山、高塔俯瞰平原或海面时，这个负俯角让日落**延后**、
    低仰角透光窗更长。旧版用 ``max(0°, ...)`` 一刀切掉，
    高海拔机位会被系统性低估。

    典型值：E0=100 m → -0.32°；1000 m → -1.01°；3650 m（拉萨）→ -1.92°。
    """
    e = max(0.0, elevation_m)
    if e <= 0.0:
        return 0.0
    r_eff_m = EARTH_RADIUS_KM * 1000.0 * REFRACTION_FACTOR
    return -math.degrees(math.acos(r_eff_m / (r_eff_m + e)))


def pressure_at_elevation_hpa(elevation_m: float) -> float:
    """按气压高度公式推算海拔处气压（hPa）。

    ``P = P0 · exp(-E0 / 8400)``。用于缺 ``surface_pressure`` 时
    给瑞利光学厚度做海拔缩放。
    """
    return 1013.25 * math.exp(-max(0.0, elevation_m) / 8400.0)


def fetch_terrain(
    lat: float,
    lon: float,
    azimuth_deg: float,
    timeout: float = REQUEST_TIMEOUT_S,
) -> tuple[TerrainProfile, int]:
    """抓取太阳方向 50 km 内的地形并算山体遮挡仰角。

    海面点返回 0.0 而非 null（实测三个大洋点均如此），解析时按 0 处理。

    **允许负地平线俯角**：观测者在高处俯瞰时，地平线在真实地平线之下，
    ``horizon_deg`` 可以是负值（见 :func:`dip_angle_deg`）。
    旧版用 ``max(0, ...)`` 强行截断，会让高海拔机位的日落被系统性提前。
    """
    coords = [(lat, lon)] + [destination_point(lat, lon, azimuth_deg, d)
                             for d in TERRAIN_DISTANCES_KM]
    params = {
        "latitude": ",".join(f"{p[0]:.5f}" for p in coords),
        "longitude": ",".join(f"{p[1]:.5f}" for p in coords),
    }
    data, nbytes = _get_json(_build_url(ELEVATION_URL, params), timeout)
    elev = (data or {}).get("elevation") if isinstance(data, dict) else None
    if not elev or len(elev) != len(coords):
        raise FetchError(f"高程响应点数不对：{len(elev) if elev else 0}（期望 {len(coords)}）")

    e0 = float(elev[0]) if elev[0] is not None else 0.0
    distances: list[float] = []
    elevations: list[float | None] = []
    angles: list[float] = []
    horizon = dip_angle_deg(e0)  # 俯瞰时地平线在下限之上，负值
    blocking_d: float | None = None

    r_eff_m = EARTH_RADIUS_KM * 1000.0 * REFRACTION_FACTOR
    for d, e in zip(TERRAIN_DISTANCES_KM, elev[1:]):
        distances.append(d)
        elevations.append(e)
        if e is None:
            angles.append(0.0)
            continue
        drop = (d * 1000.0) ** 2 / (2.0 * r_eff_m)
        alpha = math.degrees(math.atan2(float(e) - e0 - drop, d * 1000.0))
        angles.append(alpha)
        if alpha > horizon:
            horizon = alpha
            blocking_d = d

    return TerrainProfile(
        origin_lat=lat,
        origin_lon=lon,
        azimuth_deg=azimuth_deg,
        distances_km=distances,
        elevations_m=elevations,
        angles_deg=angles,
        horizon_deg=horizon,
        origin_elevation_m=e0,
        blocking_distance_km=blocking_d if horizon > 0.05 else None,
        dip_deg=dip_angle_deg(e0),
    ), nbytes


def fetch_aerosol(lat: float, lon: float, forecast_days: int = 3) -> tuple[Aerosol, int]:
    """抓取 CAMS 气溶胶。非阻塞：超时就用缺省值并标记 ``fallback``。"""
    params = {
        "latitude": f"{lat:.5f}",
        "longitude": f"{lon:.5f}",
        "timezone": "auto",
        "hourly": "aerosol_optical_depth,pm2_5,dust,european_aqi,us_aqi",
        "forecast_days": forecast_days,
    }
    try:
        data, nbytes = _get_json(_build_url(AIR_QUALITY_URL, params), AEROSOL_TIMEOUT_S)
    except FetchError as exc:
        logger.info("气溶胶通道超时或失败，用缺省值: %s", exc)
        return Aerosol(source="fallback", aod_550=FALLBACK_AOD), 0

    hourly = (data or {}).get("hourly") or {} if isinstance(data, dict) else {}
    times = hourly.get("time") or []
    aod_arr = hourly.get("aerosol_optical_depth") or []
    first_aod = next((v for v in aod_arr if v is not None), None)

    def _first(key: str) -> float | None:
        for v in hourly.get(key) or []:
            if v is not None:
                return float(v)
        return None

    return Aerosol(
        aod_550=float(first_aod) if first_aod is not None else FALLBACK_AOD,
        pm2_5=_first("pm2_5"),
        dust=_first("dust"),
        european_aqi=_first("european_aqi"),
        us_aqi=_first("us_aqi"),
        source="cams" if first_aod is not None else "fallback",
        hourly={k: v for k, v in hourly.items() if k != "time"},
        times=times,
    ), nbytes


def fetch_site_data(
    lat: float,
    lon: float,
    azimuth_deg: float,
    models: tuple[str, ...] = MODELS,
    forecast_days: int = 3,
) -> SiteData:
    """一次单点查询：三路并发（观测点+远方点 / 地形 / 气溶胶）。

    气溶胶走 1.5 秒非阻塞通道，超时不拖慢主流程。
    """
    t0 = time.time()
    warnings: list[str] = []
    total_bytes = 0

    with ThreadPoolExecutor(max_workers=3) as pool:
        f_ray = pool.submit(fetch_ray_path, lat, lon, azimuth_deg, models, forecast_days)
        f_terrain = pool.submit(fetch_terrain, lat, lon, azimuth_deg)
        f_aero = pool.submit(fetch_aerosol, lat, lon, forecast_days)

        ray, nb = f_ray.result()
        total_bytes += nb

        terrain: TerrainProfile | None = None
        try:
            terrain, nb = f_terrain.result()
            total_bytes += nb
        except FetchError as exc:
            warnings.append(f"地形通道失败，按无遮挡处理：{exc}")

        aerosol: Aerosol | None = None
        try:
            aerosol, nb = f_aero.result()
            total_bytes += nb
        except FetchError as exc:
            warnings.append(f"气溶胶通道失败，用缺省 AOD：{exc}")
            aerosol = Aerosol(source="fallback", aod_550=FALLBACK_AOD)

    # 观测点 GFS 能见度：只给微气候胶囊展示用，不进评分
    gfs_vis: float | None = None
    site = ray.site
    if site is not None:
        gs = site.model("gfs_seamless")
        if gs is not None:
            arr = gs.hourly.get("visibility") or []
            gfs_vis = next((float(v) for v in arr if v is not None), None)

    if aerosol is not None and aerosol.source == "fallback":
        warnings.append("AOD 为缺省值 0.15（1.5 秒内未取到 CAMS 数据）")

    return SiteData(
        ray=ray,
        terrain=terrain,
        aerosol=aerosol,
        gfs_visibility_m=gfs_vis,
        low_visibility_fog_risk=fog_risk(gfs_vis),
        elapsed_s=time.time() - t0,
        bytes_downloaded=total_bytes,
        warnings=warnings,
    )


# ------------------------------------------------------------------ 精简输出

def summarize(data: SiteData) -> dict:
    """把抓取结果压成便于核对与前端消费的精简结构。"""
    ray = data.ray
    out: dict = {
        "origin": {"latitude": round(ray.origin_lat, 5), "longitude": round(ray.origin_lon, 5)},
        "azimuthDeg": round(ray.azimuth_deg, 3),
        "timezone": ray.timezone,
        "utcOffsetSeconds": ray.utc_offset_seconds,
        "timeCount": len(ray.times),
        "timeRange": [ray.times[0], ray.times[-1]] if ray.times else [],
        "models": list(MODELS),
        "elapsedS": round(data.elapsed_s, 2),
        "bytesDownloaded": data.bytes_downloaded,
        "warnings": data.warnings,
    }

    out["rayPoints"] = [{
        "index": p.index,
        "requestedKm": RAY_DISTANCES_KM[p.index] if p.index < len(RAY_DISTANCES_KM) else None,
        "distanceKm": round(p.distance_km, 2),
        "lat": round(p.latitude, 4),
        "lon": round(p.longitude, 4),
        "snapOffsetKm": round(great_circle_km(
            p.requested_lat, p.requested_lon, p.latitude, p.longitude), 2),
        "elevationM": p.elevation_m,
        "models": sorted(p.models),
    } for p in ray.points]

    if data.terrain is not None:
        t = data.terrain
        out["terrain"] = {
            "horizonDeg": round(t.horizon_deg, 3),
            "isBlocked": t.is_blocked,
            "originElevationM": t.origin_elevation_m,
            "blockingDistanceKm": t.blocking_distance_km,
            "samples": [{"km": d, "elevationM": e, "angleDeg": round(a, 3)}
                        for d, e, a in zip(t.distances_km, t.elevations_m, t.angles_deg)],
        }

    if data.aerosol is not None:
        a = data.aerosol
        out["aerosol"] = {
            "source": a.source,
            "aod550": a.aod_550,
            "pm25": a.pm2_5,
            "dust": a.dust,
            "europeanAqi": a.european_aqi,
            "usAqi": a.us_aqi,
        }

    out["gfsVisibilityM"] = data.gfs_visibility_m
    out["lowVisibilityFogRisk"] = data.low_visibility_fog_risk
    return out
