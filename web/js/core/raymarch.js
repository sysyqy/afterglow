/**
 * 400 km 球面光路透射率积分 + 地形地平线修正 + 分分钟燃云时间轴。
 *
 * 与 Python 侧 `src/afterglow/physics/raymarch.py` **数值同源**，
 * 逐行移植自该文件已通过验证的实现。
 *
 * 物理核心
 * --------
 * 太阳落到地平线下之后，阳光是擦过地球表面去照亮高空云的。观测点太阳高度角
 * h、沿太阳方向距离 d 处，仍被照亮的最低云底高度由球面几何决定：
 *
 *     sag  = R - sqrt(R² - d²)          // 该处地平线相对观测点下沉
 *     h'   = h + sag/R                  // 该处当地太阳高度角
 *     z    = R·(1/cos|h'| - 1)          // h' < 0 时受光最低高度
 *
 * 地形遮挡
 * --------
 * 山体把地平线抬高了 alpha，等效于太阳高度角减少 alpha：`hEff = h - alpha`。
 *
 * 本地画布 vs 上游走廊
 * --------------------
 * - **本地画布（0 ~ 85 km）**：高云权重最高、中云次之、低云**不计入优质画布**
 *   （低云是遮挡物不是幕布）。本地低云超过 65% 时严厉衰减视线。
 * - **上游透光走廊（85 ~ 395 km）**：光束按各采样点的海拔穿过云层，
 *   上游低云/中云/降水密集时透射率断崖式跌落。这就是"头顶高云完美、
 *   西边 200 km 有低云墙、红光被挡死"的物理判据。
 *
 * 万里无云特判
 * ------------
 * 本地中高云总和 < 8% 时没有可受光的画布，火烧云得分严格压到 20 分以下，
 * 同时标出"晴空微霞 / 维纳斯带"。
 *
 * 零构建依赖：浏览器直接 `<script type="module">` 即可运行。
 */

// ---------------------------------------------------------------- 常量

/** 各层云的云底高度（km）。 */
export const CLOUD_BASE_KM = { low: 1.5, mid: 4.5, high: 9.0 };

/** 各层云的云顶高度（km）。 */
export const CLOUD_TOP_KM = { low: 3.0, mid: 7.0, high: 12.0 };

/** 本地画布范围上限（km）。0~85 km 算本地。 */
export const LOCAL_CANVAS_MAX_KM = 85.0;

/** 上游透光走廊起点（km）。 */
export const UPSTREAM_MIN_KM = 85.0;

/** 万里无云阈值：本地中高云总和低于此值。 */
export const CLEAR_SKY_CANVAS_THRESHOLD = 0.08;

/** 峰值搜索的最高太阳高度角（度）：高于此值云层被直射白光照亮，不算霞光。 */
export const PEAK_MAX_SUN_ELEV_DEG = 0.5;

/** 强度平台内的最优太阳高度角（度）：此时高云与中云同时受光，颜色最饱满。 */
export const PEAK_SWEET_SPOT_DEG = -1.0;

/** 万里无云时火烧云得分上限。 */
export const CLEAR_SKY_SCORE_CAP = 15.0;

/** 本地低云遮挡阈值：超过此值严厉衰减视线。 */
export const LOW_CLOUD_OCCLUSION_THRESHOLD = 0.65;

/** 地形仰角上限保护（度）。 */
export const HORIZON_ALPHA_MAX_DEG = 3.0;

/** 画布质量权重：高云最优（可二次翻红）、中云次之、低云不计。 */
export const CANVAS_QUALITY = { low: 0.0, mid: 0.85, high: 1.0 };

/** 没有高云、只有中云时的画布上限。中云更厚、反射更弱，染不出高云那种通透的火烧云。 */
export const MID_ONLY_CANVAS_CAP = 0.78;

/** 本地高云低于此值时按「只有中云」处理。 */
export const HIGH_CLOUD_PRESENT = 0.15;

/** 本地低云对视线的线性遮挡系数：45% 低云保留 73% 视线。 */
export const LOW_CLOUD_ATTENUATION = 0.6;

/** 画布质量最优区间：云太少没幕布，太多互相遮挡变灰。 */
export const CANVAS_OPTIMAL_LO = 0.40;
export const CANVAS_OPTIMAL_HI = 0.60;

/** 超过最优区间后的回落斜率。每多 10% 画布扣 0.125。 */
export const CANVAS_OVERLOAD_SLOPE = 1.25;

/** 画布质量下限。云量再厚也保留一点余量（厚云也能透出暗红）。 */
export const CANVAS_OVERLOAD_FLOOR = 0.10;

/**
 * 各层云的消光系数（每 100% 云量、每 km 光路长度的光学厚度）。
 * 低云最厚（液态水含量高），高云最薄（冰晶）。
 */
export const CLOUD_EXTINCTION = { low: 2.4, mid: 1.4, high: 0.6 };

/** 降水消光系数（每 mm/h、每 km 光路长度）。 */
export const PRECIP_EXTINCTION = 1.2;

/** 透射率低于此值判为"被挡死"。 */
export const BLOCKED_TRANSMITTANCE = 0.35;

/** 清洁大气的 AOD 基线。低于此值不扣分。 */
export const AOD_CLEAN_BASELINE = 0.15;

/** AOD 超过基线后的扣分系数。 */
export const AOD_SCORE_PENALTY = 1.4;

/** 遮挡类型：没有遮挡。 */
export const BLOCK_NONE = '';

/** 遮挡类型：观测点 0~85 km 本地低/中云过厚，"本地阴天挡视线"。 */
export const BLOCK_OVERCAST_LOCAL = 'overcast_local';

/** 遮挡类型：85~395 km 太阳方向远方云墙挡住贴地红光，"上游云墙挡光"。 */
export const BLOCK_UPSTREAM = 'blocked_upstream';

/** 判定本地阴天的透射率阈值：本地段透射率低于此值算阴天。 */
export const OVERCAST_LOCAL_THRESHOLD = 0.5;

/** 判定上游挡死所需的最小透射率跌幅（单段贡献）。 */
export const BLOCKED_UPSTREAM_MIN_DROP = 0.25;

/** 地形遮挡对贴地燃烧时长的扣分系数（每度）。 */
export const TERRAIN_WINDOW_PENALTY = 0.10;

/** 地形窗口因子下限。alpha 很大时也不把分数压到 0。 */
export const TERRAIN_WINDOW_FLOOR = 0.45;

/** 地球半径（km），与 astro 侧保持一致。 */
export const EARTH_RADIUS_KM = 6371.0;

/** 标准海平面气压（hPa）。海拔气压缩放用。 */
export const P0_HPA = 1013.25;

/** 气压高度公式的标高（米）：`P = P0 · exp(-E0 / 8400)`。 */
export const PRESSURE_SCALE_HEIGHT_M = 8400.0;

/** 计入标准大气折射后的等效地球半径系数。 */
export const REFRACTION_FACTOR = 1.17;

/**
 * 按气压高度公式推算海拔处气压（hPa）。
 *
 * 缺 `surface_pressure` 时用它给瑞利光学厚度做海拔缩放。
 * 典型值：E0=0 → 1013.25；1000 m → 899.5；3650 m（拉萨）→ 656.2。
 */
export function pressureAtElevationHpa(elevationM) {
  return P0_HPA * Math.exp(-Math.max(0.0, elevationM) / PRESSURE_SCALE_HEIGHT_M);
}

/**
 * 高处俯瞰的地平线俯角（度，负值）。
 *
 * 观测者海拔 E0 时，几何地平线在真实地平线之下 `arccos(R_eff / (R_eff + E0))`。
 * 典型值：E0=100 m → -0.297°；1000 m → -0.938°；3650 m（拉萨）→ -1.793°。
 */
export function dipAngleDeg(elevationM) {
  const e = Math.max(0.0, elevationM);
  if (e <= 0.0) return 0.0;
  const rEff = EARTH_RADIUS_KM * 1000.0 * REFRACTION_FACTOR;
  return -Math.acos(rEff / (rEff + e)) * 180 / Math.PI;
}

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

// ---------------------------------------------------------------- 受光高度

/**
 * 沿太阳方位方向、距观测点 distanceKm 处，阳光仍能照到的最低高度（km）。
 *
 * 与 Python 侧 `afterglow.astro.solar.lit_cloud_base_height` 逐行对应，
 * 与 `web/js/algorithm.js` 的 `litCloudBaseHeight` 同源。
 *
 * 返回值恒为非负：太阳在地平线以上时返回 0（地面都受光）。
 */
export function litCloudBaseHeight(sunElevDeg, distanceKm = 0) {
  const r = EARTH_RADIUS_KM;
  const d = Math.min(Math.abs(distanceKm), r * 0.999);
  const sagKm = r - Math.sqrt(r * r - d * d);
  const localElev = sunElevDeg + sagKm / r * RAD;
  if (localElev >= 0) return 0;
  return r * (1 / Math.cos(Math.abs(localElev) * DEG) - 1);
}

/**
 * 阳光切线在 distanceKm 处的海拔（km）。
 *
 * 地形仰角 horizonAlphaDeg 把地平线抬高了 alpha，光线必须再抬高 alpha
 * 才能越过山脊，等效于太阳高度角减少 alpha。
 */
export function rayHeightKm(sunElevationDeg, distanceKm, horizonAlphaDeg = 0.0) {
  // alpha 可以是负值（高处俯瞰的地平线俯角）：光线能更晚离开低空，日落延后
  const alpha = Math.max(-HORIZON_ALPHA_MAX_DEG,
    Math.min(HORIZON_ALPHA_MAX_DEG, horizonAlphaDeg));
  return litCloudBaseHeight(sunElevationDeg - alpha, Math.max(0.0, distanceKm));
}

// ---------------------------------------------------------------- 段透射率

/**
 * 光束穿过某层云的光学厚度。
 *
 * 光束在云层下方（rayHeight < 云底）或上方（rayHeight > 云顶）时，
 * 该层云不挡光。只有穿过云层内部才按路径长度积分。
 */
function cloudTau(cloudFraction, baseKm, topKm, rayHeightKm, extinction) {
  if (cloudFraction <= 0.0) return 0.0;
  if (rayHeightKm < baseKm || rayHeightKm > topKm) return 0.0;
  const pathKm = topKm - baseKm;
  return extinction * cloudFraction * pathKm;
}

/**
 * 单个采样段的透射率 0~1。
 *
 * 按光学厚度衰减：`T = exp(-tau)`。光束海拔低于云底或高于云顶时，
 * 该层云不挡光（光从云下面或上面穿过去）。降水按 mm/h 折算光学厚度。
 *
 * 注意：rayHeightKm 是"仍被照亮的最低高度"，语义上恒为非负。
 * 太阳在地平线以上时返回 0（地面都受光，光线充足），那不是被挡住，
 * 所以不做"高度 ≤ 0 就返回 0"的判断。
 */
export function segmentTransmittance(
  cloudLow, cloudMid, cloudHigh, precipitationMm, rayHeightKm,
) {
  if (rayHeightKm < 0.0) return 0.0;

  let tau = 0.0;
  tau += cloudTau(cloudLow, CLOUD_BASE_KM.low, CLOUD_TOP_KM.low,
    rayHeightKm, CLOUD_EXTINCTION.low);
  tau += cloudTau(cloudMid, CLOUD_BASE_KM.mid, CLOUD_TOP_KM.mid,
    rayHeightKm, CLOUD_EXTINCTION.mid);
  tau += cloudTau(cloudHigh, CLOUD_BASE_KM.high, CLOUD_TOP_KM.high,
    rayHeightKm, CLOUD_EXTINCTION.high);

  // 降水消光：光束海拔越低、穿过的雨柱越厚；0 km 贴地时取满值。
  // 旧版直接乘 rayHeightKm，在 0 km 时恒为 0（暴雨也不衰减）。
  if (precipitationMm > 0.0 && rayHeightKm < CLOUD_TOP_KM.mid) {
    const heightFactor = Math.max(0.0, 1.0 - rayHeightKm / CLOUD_TOP_KM.high);
    tau += PRECIP_EXTINCTION * precipitationMm * heightFactor;
  }

  return Math.exp(-tau);
}

// ---------------------------------------------------------------- 画布

/** 本地画布质量 0~1。高云权重最高、中云次之，0.40~0.60 最优。 */
function canvasQuality(cloudMid, cloudHigh) {
  const raw = cloudHigh * CANVAS_QUALITY.high + cloudMid * CANVAS_QUALITY.mid;
  if (raw <= 0.0) return 0.0;
  let q;
  if (raw < CANVAS_OPTIMAL_LO) q = raw / CANVAS_OPTIMAL_LO;
  else if (raw <= CANVAS_OPTIMAL_HI) q = 1.0;
  else q = Math.max(CANVAS_OVERLOAD_FLOOR, 1.0 - (raw - CANVAS_OPTIMAL_HI) * CANVAS_OVERLOAD_SLOPE);
  if (cloudHigh < HIGH_CLOUD_PRESENT) q = Math.min(q, MID_ONLY_CANVAS_CAP);
  return q;
}

/** 本地段（0~85 km）结束时的累计透射率。 */
function localTransmittance(segments) {
  let t = 1.0;
  for (const seg of segments) {
    if (seg.distanceKm <= LOCAL_CANVAS_MAX_KM) t = seg.transmittance;
    else break;
  }
  return t;
}

/**
 * 区分两类遮挡并生成对应的白话原因。
 *
 * 返回 `{blockType, reason, distanceKm}`。
 *
 * 两类遮挡物理意义完全不同，绝不能混报：
 * - `overcast_local` —— 观测点 0~85 km 本地低/中云过厚，"本地阴天挡视线"
 * - `blocked_upstream` —— 85~395 km 太阳方向远方云墙挡住贴地红光，"上游云墙挡光"
 *
 * 优先报上游挡光（那是"被预报骗了"的主因）；没有上游挡光时才报本地阴天。
 */
function blockedReason(points, segments, eventKind = 'sunset') {
  const side = eventKind === 'sunrise' ? '东侧' : '西侧';
  if (segments.length === 0) return { blockType: BLOCK_NONE, reason: '', distanceKm: null };

  // ---- 上游挡光：在 > 85 km 的段里找透射率跌幅最大的那一段
  let worstIdx = -1;
  let worstDrop = 0.0;
  let prevT = 1.0;
  for (let i = 0; i < segments.length; i++) {
    const drop = prevT - segments[i].transmittance;
    if (points[i].distanceKm > LOCAL_CANVAS_MAX_KM && drop > worstDrop) {
      worstDrop = drop;
      worstIdx = i;
    }
    prevT = segments[i].transmittance;
  }

  if (worstIdx >= 0 && worstDrop >= BLOCKED_UPSTREAM_MIN_DROP) {
    const p = points[worstIdx];
    const layers = [
      ['低云', p.cloudLow],
      ['中云', p.cloudMid],
      ['降水', Math.min(1.0, p.precipitationMm / 2.0)],
    ];
    let name = layers[0][0];
    let amount = layers[0][1];
    for (const [n, a] of layers) {
      if (a > amount) { name = n; amount = a; }
    }
    const pct = amount * 100.0;
    let lo = worstIdx > 0 ? points[worstIdx - 1].distanceKm : 0.0;
    if (worstIdx > 0 && lo <= LOCAL_CANVAS_MAX_KM) lo = LOCAL_CANVAS_MAX_KM;
    const hi = p.distanceKm;
    return {
      blockType: BLOCK_UPSTREAM,
      reason: `${side} ${lo.toFixed(0)}~${hi.toFixed(0)} km 处${name}高达 ${pct.toFixed(0)}%，`
        + '红光在半路被云墙截断，头顶再干净也看不到',
      distanceKm: hi,
    };
  }

  // ---- 本地阴天：本地段透射率过低
  const localT = localTransmittance(segments);
  if (localT < OVERCAST_LOCAL_THRESHOLD) {
    const localPts = points.filter((p) => p.distanceKm <= LOCAL_CANVAS_MAX_KM);
    if (localPts.length > 0) {
      let sumLow = 0;
      let sumMid = 0;
      for (const p of localPts) { sumLow += p.cloudLow; sumMid += p.cloudMid; }
      const avgLow = sumLow / localPts.length;
      const avgMid = sumMid / localPts.length;
      const useLow = avgLow >= avgMid;
      const name = useLow ? '低云' : '中云';
      const amount = useLow ? avgLow : avgMid;
      return {
        blockType: BLOCK_OVERCAST_LOCAL,
        reason: `头顶 85 km 内${name}达 ${(amount * 100).toFixed(0)}%，本地阴天挡视线，`
          + '这是本地云层过厚，不是远方云墙',
        distanceKm: null,
      };
    }
  }

  return { blockType: BLOCK_NONE, reason: '', distanceKm: null };
}

// ---------------------------------------------------------------- 挡光诊断


// ---------------------------------------------------------------- 主积分

/** 读采样点字段，同时容忍 snake_case 与 camelCase（双端对拍用）。 */
function getField(p, snake, camel, dflt = 0.0) {
  let v = p[snake];
  if (v === undefined || v === null) v = p[camel];
  if (v === undefined || v === null) return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}

function normalizePoints(points) {
  return points.map((p) => ({
    distanceKm: getField(p, 'distance_km', 'distanceKm'),
    cloudLow: getField(p, 'cloud_low', 'cloudLow'),
    cloudMid: getField(p, 'cloud_mid', 'cloudMid'),
    cloudHigh: getField(p, 'cloud_high', 'cloudHigh'),
    precipitationMm: getField(p, 'precipitation_mm', 'precipitationMm'),
  }));
}

/**
 * 沿光路积分透射率。
 *
 * @param {number} sunElevationDeg 观测点太阳高度角（度，负值在地平线下）
 * @param {Array} points 按距离升序的采样点，每项
 *   `{distanceKm, cloudLow, cloudMid, cloudHigh, precipitationMm}`，云量 0~1。
 *   snake_case 键名同样接受。
 * @param {number} horizonAlphaDeg 地形遮挡仰角（度）
 */
export function raymarch(sunElevationDeg, points, horizonAlphaDeg = 0.0,
  observerElevationM = 0.0, opts = {}) {
  const alpha = Math.max(-HORIZON_ALPHA_MAX_DEG,
    Math.min(HORIZON_ALPHA_MAX_DEG, horizonAlphaDeg));
  if (!points || points.length === 0) {
    return {
      transmittance: 1.0, segments: [], blockedReason: '',
      blockingDistanceKm: null, canvasLocal: 0.0, occlusionLocal: 1.0,
      isClearSky: false, horizonAlphaDeg: alpha, blockType: BLOCK_NONE,
      localTransmittance: 1.0, observerElevationM,
    };
  }

  const ordered = normalizePoints(points)
    .sort((a, b) => a.distanceKm - b.distanceKm);

  const segments = [];
  let t = 1.0;
  for (const p of ordered) {
    const d = Math.max(0.0, p.distanceKm);
    const cl = Math.max(0.0, Math.min(1.0, p.cloudLow));
    const cm = Math.max(0.0, Math.min(1.0, p.cloudMid));
    const ch = Math.max(0.0, Math.min(1.0, p.cloudHigh));
    const pr = Math.max(0.0, p.precipitationMm);

    // 光束高度与云层高度同在海平面坐标系（云底 1.5 km 是绝对海拔），
    // 这里不做 E0 平移——E0 的影响全部由 alpha（负俯角）承担。
    const h = rayHeightKm(sunElevationDeg, d, alpha);
    const segT = segmentTransmittance(cl, cm, ch, pr, h);
    t *= segT;
    segments.push({
      distanceKm: d, cloudLow: cl, cloudMid: cm, cloudHigh: ch,
      precipitationMm: pr, rayHeightKm: h, transmittance: t,
    });
  }

  const local = ordered.filter((p) => p.distanceKm <= LOCAL_CANVAS_MAX_KM);
  let mid = 0.0;
  let high = 0.0;
  let low = 0.0;
  if (local.length > 0) {
    mid = local.reduce((s, p) => s + p.cloudMid, 0) / local.length;
    high = local.reduce((s, p) => s + p.cloudHigh, 0) / local.length;
    low = local.reduce((s, p) => s + p.cloudLow, 0) / local.length;
  }

  const canvas = canvasQuality(mid, high);
  const isClearSky = (mid + high) < CLEAR_SKY_CANVAS_THRESHOLD;

  let occlusion = 1.0 - LOW_CLOUD_ATTENUATION * low;
  if (low > LOW_CLOUD_OCCLUSION_THRESHOLD) {
    occlusion = Math.max(0.15, occlusion - (low - LOW_CLOUD_OCCLUSION_THRESHOLD) * 2.5);
  }

  const br = blockedReason(ordered, segments, opts.eventKind || 'sunset');
  const localT = localTransmittance(segments);

  return {
    transmittance: t,
    segments,
    blockedReason: br.reason,
    blockingDistanceKm: br.distanceKm,
    canvasLocal: canvas,
    occlusionLocal: occlusion,
    isClearSky,
    horizonAlphaDeg: alpha,
    blockType: br.blockType,
    localTransmittance: localT,
    observerElevationM,
  };
}

/**
 * 把光路结果折算成 0~100 的霞光得分。
 *
 * 五个必要条件相乘：`画布 × 透射 × 本地遮挡 × 大气透明度 × 地形窗口`。
 * 任何一项塌掉总分就塌。
 *
 * - 万里无云：严格压到 15 分以下
 * - 透射率 < 0.35：判为被挡死，断崖式衰减
 * - AOD 越高颜色越灰，按 `1/(1+AOD·k)` 衰减
 * - 地形窗口：山体遮挡压缩贴地燃烧时长，按 alpha 线性衰减（alpha=3° 约 0.70）
 */
export function raymarchScore(result, aod550 = 0.15) {
  if (result.isClearSky) {
    return Math.min(CLEAR_SKY_SCORE_CAP, result.transmittance * 15.0);
  }

  const canvas = result.canvasLocal;
  const trans = result.transmittance;
  const occlusion = result.occlusionLocal;

  let transTerm;
  if (trans < BLOCKED_TRANSMITTANCE) {
    transTerm = Math.pow(trans / BLOCKED_TRANSMITTANCE, 1.5) * 0.35;
  } else {
    transTerm = 0.35 + (trans - BLOCKED_TRANSMITTANCE)
      / (1.0 - BLOCKED_TRANSMITTANCE) * 0.65;
  }

  const aod = Math.max(0.0, aod550);
  const transparency = 1.0
    / (1.0 + AOD_SCORE_PENALTY * Math.max(0.0, aod - AOD_CLEAN_BASELINE));

  // 地形窗口：山把地平线抬高 alpha 度，光束更早离开低空，
  // 贴地燃烧（最艳的那段）被压缩。alpha=1° 扣 10%，alpha=3° 扣 30%。
  const alpha = Math.max(0.0, result.horizonAlphaDeg);
  const terrainWindow = Math.max(TERRAIN_WINDOW_FLOOR,
    1.0 - TERRAIN_WINDOW_PENALTY * alpha);

  const raw = canvas * transTerm * occlusion * transparency * terrainWindow;
  return Math.max(0.0, Math.min(100.0, raw * 100.0));
}

// ---------------------------------------------------------------- 主力云层

/**
 * 判断此刻被点亮的主力云层。
 *
 * 返回值：`low` / `mid` / `high` / `clear_twilight` /
 * `overcast_local` / `blocked_upstream`。
 *
 * 两类遮挡必须分开报，语义完全不同：
 * - `overcast_local` —— 头顶本地云过厚，阴天挡视线
 * - `blocked_upstream` —— 远方云墙截断红光，头顶可能是晴的
 *
 * 判挡光不看总透射率（那会把本地阴天误报成上游挡死），
 * 而是看 `result.blockType`。
 */
function dominantLayer(result, sunElevationDeg) {
  if (result.isClearSky) return 'clear_twilight';

  // 按遮挡类型分别报，不混为一谈
  if (result.blockType === BLOCK_UPSTREAM) return 'blocked_upstream';
  if (result.blockType === BLOCK_OVERCAST_LOCAL) return 'overcast_local';

  const litBase = rayHeightKm(sunElevationDeg, 0.0, result.horizonAlphaDeg);

  if (litBase <= 0.0) {
    const s0 = result.segments[0] || { cloudLow: 0, cloudMid: 0, cloudHigh: 0 };
    const layers = [['low', s0.cloudLow], ['mid', s0.cloudMid], ['high', s0.cloudHigh]];
    let best = layers[0];
    for (const l of layers) if (l[1] > best[1]) best = l;
    return best[0];
  }

  if (litBase >= CLOUD_TOP_KM.high) return 'clear_twilight';
  if (litBase >= CLOUD_BASE_KM.high) return 'high';
  if (litBase >= CLOUD_BASE_KM.mid) return 'mid';
  if (litBase >= CLOUD_BASE_KM.low) return 'low';
  return 'low';
}

// ---------------------------------------------------------------- 颜色

function roundToInt(v) {
  return Math.round(v);
}

/** 按受光云层与光学质量给出预测主色（Hex）。 */
function glowColorHex(layer, intensity, aod550) {
  const BASE = {
    high: [214, 96, 140],
    mid: [255, 122, 48],
    low: [255, 148, 66],
    clear_twilight: [150, 120, 180],
    overcast_local: [120, 126, 138],
    blocked_upstream: [90, 96, 110],
  };
  const base = BASE[layer] || [90, 96, 110];

  const haze = Math.max(0.0, Math.min(1.0, aod550 / 1.5));
  let r = base[0] * (1 - haze * 0.55) + 140 * haze * 0.55;
  let g = base[1] * (1 - haze * 0.55) + 140 * haze * 0.55;
  let b = base[2] * (1 - haze * 0.55) + 145 * haze * 0.55;

  const k = 0.35 + 0.65 * Math.max(0.0, Math.min(1.0, intensity));
  r *= k; g *= k; b *= k;

  const hex = (v) => roundToInt(v).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

// ---------------------------------------------------------------- 时间轴

/**
 * 分分钟燃云时间轴。
 *
 * 在太阳高度角 +3° 到 -6° 之间按 stepMinutes 步长推演，
 * 每帧给出当地时间、太阳高度角、受光起始高度、主力云层、
 * 预测主色与相对强度。
 *
 * @param {Object} opts
 * @param {Date} opts.eventTime 事件时刻（Date 对象）
 * @param {number} opts.latitude
 * @param {number} opts.longitude
 * @param {number} opts.utcOffsetHours
 * @param {Array} opts.points 光路采样点
 * @param {number} opts.horizonAlphaDeg 地形仰角
 * @param {number} opts.aod550
 * @param {string} opts.kind "sunset" / "sunrise"
 * @param {number} opts.stepMinutes
 * @param {Function} opts.solarPositionFn (date, lat, lon) => {elevation, azimuth}
 *   必须用真实天文计算，不做线性插值。
 */
export function buildTimeline({
  eventTime, latitude, longitude, utcOffsetHours, points,
  horizonAlphaDeg = 0.0, aod550 = 0.15, kind = 'sunset',
  stepMinutes = 3, solarPositionFn, observerElevationM = 0.0,
}) {
  const loDeg = -6.0;
  const hiDeg = 3.0;
  const step = Math.max(1, Math.floor(stepMinutes));

  const frames = [];
  for (let k = -40; k <= 40; k++) {
    const t = new Date(eventTime.getTime() + k * step * 60000);
    let elev;
    try {
      const pos = solarPositionFn(t, latitude, longitude);
      elev = Number(pos.elevation ?? pos.elevation_deg);
    } catch {
      continue;
    }
    if (!Number.isFinite(elev)) continue;
    if (elev < loDeg || elev > hiDeg) continue;

    const res = raymarch(elev, points, horizonAlphaDeg, observerElevationM);
    const layer = dominantLayer(res, elev);
    const score = raymarchScore(res, aod550);
    const intensity = Math.max(0.0, Math.min(1.0, score / 100.0));

    const local = new Date(t.getTime() + utcOffsetHours * 3600000);
    const hh = String(local.getUTCHours()).padStart(2, '0');
    const mm = String(local.getUTCMinutes()).padStart(2, '0');

    frames.push({
      localTime: `${hh}:${mm}`,
      utcIso: `${t.toISOString().slice(0, 19)}Z`,
      sunElevationDeg: Math.round(elev * 10000) / 10000,
      litBaseHeightKm: Math.round(rayHeightKm(elev, 0.0, horizonAlphaDeg) * 1000) / 1000,
      dominantLayer: layer,
      glowColor: glowColorHex(layer, intensity, aod550),
      intensity: Math.round(intensity * 10000) / 10000,
      transmittance: Math.round(res.transmittance * 10000) / 10000,
      score: Math.round(score * 100) / 100,
    });
  }

  frames.sort((a, b) => (a.utcIso < b.utcIso ? -1 : a.utcIso > b.utcIso ? 1 : 0));
  return frames;
}

/**
 * 从时间轴里提炼摄影师最关心的关键时刻。
 *
 * 最佳窗口只在**太阳已落到地平线附近及以下**（高度角 ≤ +1°）的帧里找：
 * 白天阳光直射，云层再厚也只是白/灰云，不算"霞光"。
 */
export function summarizeTimeline(frames) {
  if (!frames || frames.length === 0) return {};

  // 只在太阳贴近地平线及以下（≤ +0.5°）的帧里找峰值。太阳还挂在天上时
  // 所有云层都被直射白光照亮，分数虚高，但那不是霞光。
  const twilight = frames.filter((f) => f.sunElevationDeg <= PEAK_MAX_SUN_ELEV_DEG);
  const pool = twilight.length > 0 ? twilight : frames;

  let peak = pool[0];
  for (const f of pool) if (f.intensity > peak.intensity) peak = f;
  // 强度出现平台时（云况在十几分钟内不变），取平台内太阳最贴近 -1° 的那一帧，
  // 而不是机械地取第一分钟。
  const plateau = pool.filter((f) => f.intensity >= peak.intensity - 1e-6);
  if (plateau.length > 1) {
    peak = plateau.reduce((best, f) => (
      Math.abs(f.sunElevationDeg - PEAK_SWEET_SPOT_DEG)
        < Math.abs(best.sunElevationDeg - PEAK_SWEET_SPOT_DEG) ? f : best));
  }

  const threshold = peak.intensity * 0.7;
  const window = pool.filter((f) => f.intensity >= threshold);

  const byLayer = {};
  for (const f of pool) {
    const layer = f.dominantLayer;
    if (!byLayer[layer] || f.intensity > byLayer[layer].intensity) {
      byLayer[layer] = f;
    }
  }

  const layerPeaks = {};
  for (const [layer, f] of Object.entries(byLayer)) {
    layerPeaks[layer] = {
      localTime: f.localTime,
      intensity: f.intensity,
      glowColor: f.glowColor,
    };
  }

  return {
    peakTime: peak.localTime,
    peakUtc: peak.utcIso,
    peakIntensity: peak.intensity,
    peakLayer: peak.dominantLayer,
    peakColor: peak.glowColor,
    bestWindowStart: window.length > 0 ? window[0].localTime : null,
    bestWindowEnd: window.length > 0 ? window[window.length - 1].localTime : null,
    layerPeaks,
    frameCount: frames.length,
    twilightFrameCount: twilight.length,
  };
}
