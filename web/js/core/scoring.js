/**
 * 观赏指数、数据可信度与白话诊断。
 *
 * 生产界面使用单一主数据源评估 `buildAssessment()`；下面保留的
 * `buildConsensus()` 仅用于 Python/JS 同源对拍的旧研究路径，界面不再调用。
 * 与 Python `src/afterglow/physics/consensus.py` **逐字等价**。
 *
 * 设计原则
 * --------
 * 1. **三模型各自独立跑完整条光路**，各自出分，不做"先平均云量再打分"
 *    ——那样会产生虚假的一致性。
 * 2. **缺模型不报错**：某模型超时或数据缺失时，对剩余模型权重归一化。
 * 3. **分歧要说人话**：极差大时明确标红，不给用户虚假确定性。
 * 4. **诊断必须带数据**：每条原因都要有具体数字（多少公里、云量多少、
 *    分差多少），拒绝"天气复杂"这类空洞套话。
 *
 * 零构建依赖：浏览器直接 `<script type="module">` 即可运行。
 */

/** 模型显示名（诊断里用，避免暴露内部标识）。 */
export const MODEL_LABELS = {
  ecmwf_ifs025: 'ECMWF',
  icon_seamless: 'ICON',
  gfs_seamless: 'GFS',
};

/** 默认权重。缺失模型时对剩余权重归一化。 */
export const DEFAULT_WEIGHTS = {
  ecmwf_ifs025: 0.45,
  icon_seamless: 0.30,
  gfs_seamless: 0.25,
};

/** 置信度阈值（模型极差，单位：分）。 */
export const CONFIDENCE_HIGH_MAX = 15.0;
export const CONFIDENCE_MEDIUM_MAX = 28.0;

/** 万里无云时火烧云得分上限。严格低于 20。
 *  单一来源（B6）：从 raymarch.js 导入，不再重复定义。 */
import { CLEAR_SKY_SCORE_CAP } from './raymarch.js?v=202612171437';
export { CLEAR_SKY_SCORE_CAP };

/** 地形遮挡仰角超过此值必须输出诊断文案。 */
export const TERRAIN_DIAGNOSIS_MIN_DEG = 1.0;

/** 构造一个模型结果对象。 */
export function modelOutcome(model, fields = {}) {
  return {
    model,
    score: null,
    vividness: null,
    transmittance: null,
    canvas: null,
    isClearSky: false,
    blockedReason: '',
    blockingDistanceKm: null,
    horizonAlphaDeg: 0.0,
    peakTime: '',
    glowColor: '',
    weight: DEFAULT_WEIGHTS[model] !== undefined ? DEFAULT_WEIGHTS[model] : 0.0,
    error: '',
    ...fields,
  };
}

function isOk(o) {
  return o.score !== null && o.score !== undefined && !o.error;
}

function labelOf(o) {
  return MODEL_LABELS[o.model] || o.model;
}

/**
 * 按模型极差判定共识度。
 *
 * - `high`：极差 ≤ 15，三家基本一致
 * - `medium`：15 < 极差 ≤ 28，有分歧但可参考
 * - `low`：极差 > 28，分歧很大，谨防翻车
 *
 * 不足两个模型时返回 `unknown`（无法判断分歧）。
 */
export function confidenceLevel(scores) {
  if (scores.length < 2) return { level: 'unknown', spread: 0.0, std: 0.0 };
  const mx = Math.max(...scores);
  const mn = Math.min(...scores);
  const spread = mx - mn;
  let mean = 0;
  for (const s of scores) mean += s;
  mean /= scores.length;
  let acc = 0;
  for (const s of scores) acc += (s - mean) * (s - mean);
  const std = Math.sqrt(acc / scores.length);
  let level;
  if (spread <= CONFIDENCE_HIGH_MAX) level = 'high';
  else if (spread <= CONFIDENCE_MEDIUM_MAX) level = 'medium';
  else level = 'low';
  return { level, spread, std };
}

/**
 * 按权重合成综合分，缺失模型时对剩余权重归一化。
 *
 * 返回 `{score, vividness}`；一个可用模型都没有时返回 `{score: null, vividness: null}`。
 */
export function blendScore(outcomes) {
  const usable = outcomes.filter((o) => isOk(o) && o.score !== null);
  if (usable.length === 0) return { score: null, vividness: null };

  let wsum = 0;
  for (const o of usable) wsum += o.weight;
  let weights;
  if (wsum <= 0) {
    wsum = usable.length;
    weights = usable.map(() => 1.0);
  } else {
    weights = usable.map((o) => o.weight);
  }

  let score = 0;
  for (let i = 0; i < usable.length; i++) score += usable[i].score * weights[i];
  score /= wsum;

  // 鲜艳度按**有值模型**的权重归一化（B2）。
  // 旧版分母用全部可用模型的 wsum，只有一家有值时会被系统性低估。
  let vivid = null;
  let vsum = 0;
  let vw = 0;
  for (let i = 0; i < usable.length; i++) {
    const v = usable[i].vividness;
    if (v !== null && v !== undefined) {
      vsum += v * weights[i];
      vw += weights[i];
    }
  }
  if (vw > 0) vivid = vsum / vw;

  return { score, vividness: vivid };
}

/**
 * 判断是否万里无云，以及天空类型标签。
 *
 * 返回 `{isClear, skyType, split}`。
 *
 * 只有**全部**模型都报万里无云才判晴空并封顶。
 * 只要有任一模型报出可用画布（哪怕只有一家），就保留真实加权分，
 * 绝不把综合分硬压回 15 —— 那会掩盖分歧。
 *
 * 实测踩坑（2026-12-13 广州日落）：ECMWF 15 / ICON 73.1 / GFS 15，
 * 多数票判晴空后综合分被压成 15.0，而真实加权分是 32.4。
 */
function skyType(outcomes) {
  const usable = outcomes.filter(isOk);
  if (usable.length === 0) return { isClear: false, skyType: '', split: false };
  let clearCount = 0;
  for (const o of usable) if (o.isClearSky) clearCount++;
  const unanimous = clearCount === usable.length;
  const split = clearCount > 0 && clearCount < usable.length;
  return {
    isClear: unanimous,
    skyType: unanimous ? '晴空微霞 / 维纳斯带' : '',
    split,
  };
}

/** 一句话结论。 */
function verdict(score, confidence, isClear, blocked) {
  if (score === null || score === undefined) return '数据不足，无法判断';
  if (isClear) return '晴空微霞，缺少成片的受光云层';
  if (score >= 75) {
    if (confidence === 'low') return '观赏条件不错，但预报数据分歧较大，出门前先看卫星云图';
    return '值得蹲守，云和光都配合';
  }
  if (score >= 55) {
    if (confidence === 'low') return '有希望，但预报数据存在分歧，出发前先看云图';
    return '值得去看看';
  }
  if (score >= 35) {
    if (blocked) return '云层挡了一部分，有缝隙可以碰碰运气';
    return '一般，顺路可以看，专程跑要斟酌';
  }
  if (score >= 20) {
    if (blocked) return '红光被挡了大半，不建议专程跑，顺路看一眼就行';
    return '机会不大，只有很窄的窗口';
  }
  if (confidence === 'low') return '按模型数据看机会很小，不建议专程跑';
  return '条件很差，不建议专程前往';
}

function fmt0(v) {
  return v.toFixed(0);
}

/** 生成 2~3 条带具体数据的物理原因。 */
function diagnosis(outcomes, consensusScore, confidence, spread, isClear, opts) {
  const {
    terrainAlphaDeg = 0.0,
    terrainDistanceKm = null,
    gfsVisibilityM = null,
    fogRisk = false,
    sunriseAdvanceMin = null,
    eventKind = 'sunset',
  } = opts;

  const lines = [];
  const usable = outcomes.filter(isOk);

  // 1) 挡光（最重要，排在最前）。取挡光最严重的那家（透射率最低）
  const blockers = usable.filter((o) => o.blockedReason);
  if (blockers.length > 0) {
    let worst = blockers[0];
    let worstT = worst.transmittance !== null && worst.transmittance !== undefined
      ? worst.transmittance : 1.0;
    for (const o of blockers) {
      const t = o.transmittance !== null && o.transmittance !== undefined
        ? o.transmittance : 1.0;
      if (t < worstT) { worst = o; worstT = t; }
    }
    lines.push(worst.blockedReason);
  }

  // 2) 模型分歧
  const eventPhrase = eventKind === 'sunrise' ? '日出' : '日落';
  if (confidence === 'low' && usable.length >= 2) {
    const parts = usable
      .filter((o) => o.score !== null)
      .map((o) => `${labelOf(o)} ${fmt0(o.score)}`)
      .join(', ');
    lines.push(
      `三家气象模型分歧达 ${fmt0(spread)} 分（${parts}），`
      + `建议${eventPhrase}前 1 小时打开实时卫星云图确认云带位置`,
    );
  } else if (confidence === 'medium' && usable.length >= 2) {
    lines.push(`模型存在中等分歧（极差 ${fmt0(spread)} 分），预报有不确定性`);
  }

  // 3) 地形遮挡：alpha >= 1.0° 时必须输出明确文案
  // 方向按事件类型区分（B3）：日出在东侧，日落在西侧。
  const side = eventKind === 'sunrise' ? '东侧' : '西侧';
  const eventWord = eventKind === 'sunrise' ? '日出' : '日落';
  if (terrainAlphaDeg >= TERRAIN_DIAGNOSIS_MIN_DEG) {
    const dTxt = terrainDistanceKm ? `${terrainDistanceKm.toFixed(0)} km 处` : '太阳方向';
    // 日落被西侧山体遮挡 → 太阳提前落到山后，见日落提前；
    // 日出被东侧山体遮挡 → 太阳推迟越过山脊，见日出推迟。
    const advVerb = eventKind === 'sunrise' ? '推迟' : '提前';
    const adv = sunriseAdvanceMin && sunriseAdvanceMin > 0.5
      ? `，实际见${eventWord}比平地${advVerb}约 ${fmt0(sunriseAdvanceMin)} 分钟` : '';
    lines.push(
      `${side}地形遮挡约 ${terrainAlphaDeg.toFixed(1)}°（${dTxt}），`
      + `贴地燃烧窗口被压缩${adv}`,
    );
  } else if (terrainAlphaDeg > 0.05) {
    const dTxt = terrainDistanceKm ? `${terrainDistanceKm.toFixed(0)} km 处` : '太阳方向';
    lines.push(
      `太阳方向 ${dTxt}有轻微山体遮挡约 ${terrainAlphaDeg.toFixed(2)}°，影响有限`,
    );
  }

  // 4) 雾霾
  if (fogRisk && gfsVisibilityM !== null && gfsVisibilityM !== undefined) {
    lines.push(
      `GFS 能见度仅 ${fmt0(gfsVisibilityM)} m，存在局地大雾或低云风险，`
      + '实际看到的会偏灰',
    );
  }

  // 5) 万里无云
  if (isClear) {
    lines.push(
      '本地中高云总和不足 8%，没有可受光的画布云，'
      + '霞光以干净的粉紫天际线为主',
    );
  }

  // 6) 模型缺失
  const missing = outcomes.filter((o) => !isOk(o));
  if (missing.length > 0) {
    const names = missing.map(labelOf).join('、');
    lines.push(`${names} 未返回可评分数据，综合分仅基于其余模型`);
  }

  // 兜底：一条都没有时按有值模型的平均透射率与本地画布量说明分数来源，不编原因
  if (lines.length === 0) {
    if (consensusScore !== null && consensusScore !== undefined) {
      let tSum = 0, tN = 0, cSum = 0, cN = 0;
      for (const o of usable) {
        if (Number.isFinite(o.transmittance)) { tSum += o.transmittance; tN += 1; }
        if (Number.isFinite(o.canvas)) { cSum += o.canvas; cN += 1; }
      }
      if (tN > 0 && cN > 0) {
        const tAvg = tSum / tN;
        const cAvg = cSum / cN;
        const weak = tAvg < 0.35 ? '上游 400 km 光路透射偏低' : (cAvg < 0.25 ? '本地可受光云量偏少' : '云量与透射的配合');
        lines.push(
          `综合分 ${fmt0(consensusScore)}：光路平均透射 ${ (tAvg * 100).toFixed(0) }%，`
          + `本地可受光云量 ${ (cAvg * 100).toFixed(0) }%，主要受${weak}影响`,
        );
      } else {
        lines.push(`综合分 ${fmt0(consensusScore)}，由在线模型的云量、透射率与遮挡计算加权得出`);
      }
    } else {
      lines.push('三套模型都没有返回可评分的数据');
    }
  }

  return lines.slice(0, 3);
}

/**
 * 合成三模型结果并生成防骗诊断。
 *
 * 所有输入都是可选的：缺地形、缺能见度都不会报错，只是少一条诊断。
 */
export function buildConsensus(outcomes, opts = {}) {
  const {
    terrainAlphaDeg = 0.0,
    terrainDistanceKm = null,
    gfsVisibilityM = null,
    fogRisk = false,
    sunriseAdvanceMin = null,
    eventKind = 'sunset',
  } = opts;

  const { score, vividness } = blendScore(outcomes);
  const usableScores = outcomes
    .filter((o) => isOk(o) && o.score !== null)
    .map((o) => o.score);
  const { level, spread, std } = confidenceLevel(usableScores);
  const { isClear, skyType: sky, split: clearSplit } = skyType(outcomes);

  // 万里无云时严格压低得分——但只在**三家全部**报晴空时封顶。
  // 有分歧时保留真实加权分，分歧由诊断文案说明，不靠压分掩盖。
  let finalScore = score;
  if (isClear && score !== null) finalScore = Math.min(score, CLEAR_SKY_SCORE_CAP);

  const blocked = outcomes.some((o) => isOk(o) && o.blockedReason);

  const diag = diagnosis(outcomes, finalScore, level, spread, isClear, {
    terrainAlphaDeg, terrainDistanceKm, gfsVisibilityM, fogRisk, sunriseAdvanceMin,
    eventKind,
  });

  // 晴空判定有分歧时，必须明确说明（否则综合分会被误读成"三家一致"）
  if (clearSplit) {
    const clearNames = outcomes.filter((o) => isOk(o) && o.isClearSky).map(labelOf);
    const nonclear = outcomes.filter((o) => isOk(o) && !o.isClearSky);
    let best = nonclear[0];
    for (const o of nonclear) {
      if ((o.score ?? 0) > (best.score ?? 0)) best = o;
    }
    const bestScore = best.score ?? 0;
    // 只有分数够看才说"有可用画布"，否则会把 0 分说成有戏
    const tail = bestScore >= 20
      ? `但 ${labelOf(best)} 报 ${fmt0(bestScore)} 分（有可用画布），`
      : `但 ${labelOf(best)} 不判晴空（${fmt0(bestScore)} 分，被云层挡光或本地阴天），`;
    diag.unshift(
      `晴空判定有分歧：${clearNames.join('、')} 报无画布云，`
      + tail
      + '综合分按权重保留真实值，务必看卫星云图确认',
    );
    diag.length = Math.min(diag.length, 3);
  }

  return {
    score: finalScore,
    vividness,
    confidence: level,
    spreadPoints: spread,
    stdPoints: std,
    models: outcomes.map((o) => ({
      model: o.model,
      label: labelOf(o),
      weight: o.weight,
      score: o.score,
      vividness: o.vividness,
      transmittance: o.transmittance,
      canvas: o.canvas,
      isClearSky: o.isClearSky,
      blockedReason: o.blockedReason,
      blockingDistanceKm: o.blockingDistanceKm,
      horizonAlphaDeg: o.horizonAlphaDeg,
      peakTime: o.peakTime,
      glowColor: o.glowColor,
      error: o.error,
    })),
    verdict: verdict(finalScore, level, isClear, blocked),
    diagnosis: diag,
    isClearSky: isClear,
    skyType: sky,
  };
}

/**
 * 山体遮挡让见日出/日落比平地提前多少分钟。
 *
 * 对日出与日落都成立（B4 旧名 sunriseAdvanceMinutes 语义偏窄）。
 *
 * 太阳高度角变化率（度/分钟）近似为：
 *   `dh/dt ≈ 0.25°/min × cos(lat) × |sin(az)|`
 *
 * 其中 `sin(az)` 是太阳方位角与正东/正西的夹角因子：太阳在正东或正西
 * （az = 90° 或 270°）时升落最快，斜向升落时慢。
 */
export function sunriseAdvanceMinutes(horizonAlphaDeg, latitudeDeg, sunAzimuthDeg) {
  if (horizonAlphaDeg <= 0) return 0.0;
  const latR = Math.max(-89.9, Math.min(89.9, latitudeDeg)) * Math.PI / 180;
  const azR = sunAzimuthDeg * Math.PI / 180;
  const rate = 0.25 * Math.cos(latR) * Math.abs(Math.sin(azR));
  if (rate <= 1e-6) return 0.0;
  return horizonAlphaDeg / rate;
}

// ============================================================================
// 单一数据源评估（生产界面用）
// ============================================================================

const CONFIDENCE_LABELS = {
  high: '数据完整',
  medium: '数据一般',
  low: '数据有限',
  unknown: '数据不足',
};

export function confidenceLabel(level) {
  return CONFIDENCE_LABELS[level] || CONFIDENCE_LABELS.unknown;
}

/**
 * 数据可信度只由可核查的数据完整性、预报时效与数据源状态决定，
 * 不冒充统计校准后的概率，也不使用未验证的模型分歧。
 *
 * @param {Object} opts
 * @param {number} [opts.cloudCoverage] 0~1，光路点云量覆盖率
 * @param {number} [opts.missingPoints] 缺测光路点数
 * @param {string} [opts.aodSource] 'cams' | 'fallback'
 * @param {boolean} [opts.terrainAvailable]
 * @param {boolean} [opts.isBackup] 是否使用了备用数据源
 * @param {number} [opts.leadHours] 预报提前小时数
 */
export function evaluateDataConfidence(opts = {}) {
  const {
    cloudCoverage = 1,
    missingPoints = 0,
    aodSource = 'cams',
    terrainAvailable = true,
    isBackup = false,
    leadHours = 12,
  } = opts;
  let pts = 100;
  const reasons = [];
  if (cloudCoverage < 0.999 || missingPoints > 0) {
    const miss = missingPoints || Math.round((1 - cloudCoverage) * 10);
    pts -= Math.min(45, Math.max(12, miss * 15));
    reasons.push(`有 ${miss} 个光路点云量缺测，已按满云保守估计`);
  }
  if (aodSource !== 'cams') {
    pts -= 15;
    reasons.push('气溶胶数据缺测，当前按典型 AOD 0.15 估算');
  }
  if (terrainAvailable === false) {
    pts -= 10;
    reasons.push('地形高程缺测，地平线遮挡按平地估算');
  }
  if (isBackup) {
    pts -= 20;
    reasons.push('ECMWF 主数据源不可用，本结果全部来自备用 GFS');
  }
  if (Number.isFinite(leadHours)) {
    if (leadHours > 42) {
      pts -= 25;
      reasons.push(`预报提前约 ${Math.round(leadHours)} 小时，不确定性明显增大`);
    } else if (leadHours > 24) {
      pts -= 15;
      reasons.push(`预报提前约 ${Math.round(leadHours)} 小时，不确定性增大`);
    } else if (leadHours > 12) {
      pts -= 6;
      reasons.push(`预报提前约 ${Math.round(leadHours)} 小时`);
    }
  }
  pts = Math.max(0, Math.min(100, pts));
  const level = pts >= 95 ? 'high' : pts >= 70 ? 'medium' : 'low';
  return { level, label: CONFIDENCE_LABELS[level], score: pts, reasons };
}

function verdictSingle(score, confidence, isClear, blocked) {
  if (score === null || score === undefined) return '数据不足，无法判断';
  if (isClear) return '晴空微霞，缺少成片的受光云层';
  if (score >= 75) {
    return confidence === 'low'
      ? '观赏条件不错，但数据不完整，出门前先看卫星云图'
      : '值得蹲守，云和光都配合';
  }
  if (score >= 55) {
    return confidence === 'low'
      ? '有希望，但数据不完整，出发前先看云图'
      : '值得去看看';
  }
  if (score >= 35) {
    return blocked ? '云层挡了一部分，有缝隙可以碰碰运气' : '一般，顺路可以看，专程跑要斟酌';
  }
  if (score >= 20) {
    return blocked ? '红光被挡了大半，不建议专程跑，顺路看一眼就行' : '机会不大，只有很窄的窗口';
  }
  return '条件很差，不建议专程前往';
}

/**
 * 把单个数据源的光路结果包装成界面需要的时段结论。
 * 不混入其他模型，不生成“共识/极差”这类误导性指标。
 */
export function buildAssessment(outcome, opts = {}) {
  const {
    terrainAlphaDeg = 0.0,
    terrainDistanceKm = null,
    visibilityM = null,
    fogRisk = false,
    sunriseAdvanceMin = null,
    eventKind = 'sunset',
    aodSource = 'cams',
    leadHours = 12,
    dataQuality = {},
    isBackup = false,
    sourceLabel = '',
  } = opts;

  const usable = isOk(outcome);
  if (!usable) {
    return {
      score: null,
      vividness: null,
      confidence: 'unknown',
      confidenceLabel: CONFIDENCE_LABELS.unknown,
      confidenceReasons: [outcome?.error || '当前数据源没有返回可评分的云量'],
      spreadPoints: 0,
      stdPoints: 0,
      models: outcome ? [{
        model: outcome.model, label: labelOf(outcome), weight: 1,
        score: null, vividness: null, transmittance: null, canvas: null,
        isClearSky: false, blockedReason: '', blockingDistanceKm: null,
        horizonAlphaDeg: 0, peakTime: '', glowColor: '',
        error: outcome.error || '未返回可评分数据',
      }] : [],
      verdict: '数据不足，无法判断',
      diagnosis: [outcome?.error || '当前数据源没有返回可评分数据'],
      isClearSky: false,
      skyType: '',
    };
  }

  const { level, label, score: dataScore, reasons } = evaluateDataConfidence({
    cloudCoverage: dataQuality.cloudCoverage ?? 1,
    missingPoints: dataQuality.missingPoints ?? 0,
    aodSource,
    terrainAvailable: dataQuality.terrainAvailable ?? true,
    isBackup: isBackup || !!dataQuality.isBackup,
    leadHours,
  });
  let finalScore = outcome.score;
  if (outcome.isClearSky) finalScore = Math.min(finalScore, CLEAR_SKY_SCORE_CAP);

  const lines = [];
  if (outcome.blockedReason) lines.push(outcome.blockedReason);
  const side = eventKind === 'sunrise' ? '东侧' : '西侧';
  const eventWord = eventKind === 'sunrise' ? '日出' : '日落';
  if (terrainAlphaDeg >= TERRAIN_DIAGNOSIS_MIN_DEG) {
    const dTxt = terrainDistanceKm ? `${terrainDistanceKm.toFixed(0)} km 处` : '太阳方向';
    const advVerb = eventKind === 'sunrise' ? '推迟' : '提前';
    const adv = sunriseAdvanceMin && sunriseAdvanceMin > 0.5
      ? `，实际见${eventWord}比平地${advVerb}约 ${fmt0(sunriseAdvanceMin)} 分钟` : '';
    lines.push(`${side}地形遮挡约 ${terrainAlphaDeg.toFixed(1)}°（${dTxt}），贴地燃烧窗口被压缩${adv}`);
  } else if (terrainAlphaDeg > 0.05) {
    const dTxt = terrainDistanceKm ? `${terrainDistanceKm.toFixed(0)} km 处` : '太阳方向';
    lines.push(`太阳方向 ${dTxt}有轻微山体遮挡约 ${terrainAlphaDeg.toFixed(2)}°，影响有限`);
  }
  if (fogRisk && visibilityM !== null && visibilityM !== undefined) {
    lines.push(`当前能见度约 ${fmt0(visibilityM)} m，局地雾或低云会让霞光偏灰`);
  }
  if (outcome.isClearSky) {
    lines.push('本地中高云总和不足 8%，缺少可受光的画布云，霞光以干净的粉紫天际线为主');
  }
  // 数据降级原因放在诊断里，不只藏在数据面板
  for (const r of reasons) {
    if (lines.length >= 4) break;
    if (r.includes('气溶胶') || r.includes('备用') || r.includes('缺测') || r.includes('提前')) lines.push(r);
  }
  if (lines.length === 0 && finalScore !== null && finalScore !== undefined) {
    const t = Number.isFinite(outcome.transmittance) ? `${(outcome.transmittance * 100).toFixed(0)}%` : '—';
    const c = Number.isFinite(outcome.canvas) ? `${(outcome.canvas * 100).toFixed(0)}%` : '—';
    lines.push(`观赏指数 ${fmt0(finalScore)}：光路平均透射 ${t}，本地可受光云量 ${c}`);
  }

  return {
    score: finalScore,
    vividness: outcome.vividness,
    confidence: level,
    confidenceLabel: label,
    confidenceReasons: reasons,
    dataConfidence: dataScore,
    spreadPoints: 0,
    stdPoints: 0,
    models: [{
      model: outcome.model,
      label: sourceLabel || labelOf(outcome),
      weight: 1,
      score: finalScore,
      vividness: outcome.vividness,
      transmittance: outcome.transmittance,
      canvas: outcome.canvas,
      isClearSky: outcome.isClearSky,
      blockedReason: outcome.blockedReason,
      blockingDistanceKm: outcome.blockingDistanceKm,
      horizonAlphaDeg: outcome.horizonAlphaDeg,
      peakTime: outcome.peakTime,
      glowColor: outcome.glowColor,
      error: '',
    }],
    verdict: verdictSingle(finalScore, level, outcome.isClearSky, !!outcome.blockedReason),
    diagnosis: lines.slice(0, 4),
    isClearSky: outcome.isClearSky,
    skyType: outcome.isClearSky ? '晴空微霞 / 维纳斯带' : '',
  };
}

