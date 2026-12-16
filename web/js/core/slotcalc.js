/**
 * 单时段重计算（纯函数、无 DOM）：raymarch / optics / scoring / buildTimeline。
 *
 * 正常路径在 compute.worker.js 里执行；主线程的 viewmodel.js 保留同名逻辑作为
 * Worker 不可用时的同步回退，两条路共用这一份实现保证数值一致。
 */

import { solarPosition } from './astro.js?v=202612170308';
import { cloudLightColor, rgbToHex } from './optics.js?v=202612170308';
import { buildTimeline, raymarchScore, summarizeTimeline } from './raymarch.js?v=202612170308';
import {
  buildAssessment, modelOutcome, sunriseAdvanceMinutes,
} from './scoring.js?v=202612170308';
import { compass16, compassZh } from './compass.js?v=202612170308';
import {
  PRIMARY_MODEL, MODEL_LABELS, raymarchForModel,
} from '../services/weather.js?v=202612170308';

/** 本地时区偏移 → 时区标签。 */
export function tzLabel(utcOffsetHours) {
  const sign = utcOffsetHours >= 0 ? '+' : '−';
  const abs = Math.abs(utcOffsetHours);
  const h = Math.floor(abs);
  const m = Math.round((abs - h) * 60);
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${String(m).padStart(2, '0')}`;
}

/** 本地时刻 → HH:MM。 */
function hhmm(date, utcOffsetHours) {
  const local = new Date(date.getTime() + utcOffsetHours * 3600e3);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`;
}

/** 本地日期 → M月D日 周X。 */
function zhDate(date, utcOffsetHours) {
  const local = new Date(date.getTime() + utcOffsetHours * 3600e3);
  const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${local.getUTCMonth() + 1}月${local.getUTCDate()}日 ${days[local.getUTCDay()]}`;
}

/**
 * 把一个时段的站点数据算成完整的时段 ViewModel。
 *
 * @param {Object} slot computeSlotTimes 的结果（含 when / solar）
 * @param {Object|null} site deriveSite 的结果
 * @param {Object} sunPosition 该时刻的太阳位置
 * @param {number} tz 当地时区偏移（小时）
 * @param {string[]} warnings 收集警告（原地追加）
 */
export function computeSlotView(slot, site, sunPosition, tz, warnings) {
  if (slot.empty) {
    return { ...slot, empty: true, reason: slot.reason };
  }
  if (!site) {
    return { ...slot, empty: true, reason: slot.error || '数据未取到' };
  }

  const when = slot.when;
  const pos = sunPosition;

  // ---- 只跑本次选定数据源的光路（ECMWF 主源；失败时整包切换 GFS）
  const model = site.sourceModel && site.modelPoints?.[site.sourceModel]
    ? site.sourceModel
    : PRIMARY_MODEL;
  const res = raymarchForModel(model, site, pos.elevation, slot.kind);
  const outcome = res
    ? modelOutcome(model, {
      score: raymarchScore(res, site.aod),
      transmittance: res.transmittance,
      canvas: res.canvasLocal,
      isClearSky: res.isClearSky,
      blockedReason: res.blockedReason,
      blockingDistanceKm: res.blockingDistanceKm,
      horizonAlphaDeg: res.horizonAlphaDeg,
      weight: 1.0,
    })
    : modelOutcome(model, {
      error: `${MODEL_LABELS[model] || model} 未返回可用的光路云量`,
      weight: 1.0,
    });

  const advMin = sunriseAdvanceMinutes(site.horizonDeg, site.latitude, pos.azimuth);
  const nowMs = Number.isFinite(slot.nowMs) ? slot.nowMs : Date.now();
  const leadHours = Math.max(0, (when.getTime() - nowMs) / 3600e3);
  const cons = buildAssessment(outcome, {
    terrainAlphaDeg: site.horizonDeg,
    terrainDistanceKm: site.blockingDistanceKm,
    visibilityM: site.climate?.visibilityKm != null ? site.climate.visibilityKm * 1000 : null,
    fogRisk: site.climate?.gfsVisibilityM != null && site.climate.gfsVisibilityM < 3000,
    sunriseAdvanceMin: advMin,
    eventKind: slot.kind,
    aodSource: site.aodSource,
    leadHours,
    dataQuality: site.dataQuality,
    isBackup: site.isBackup,
    sourceLabel: site.sourceLabel,
  });

  // ---- 时间轴：使用同一个数据源
  let timeline = [];
  let summary = {};
  const primary = site.modelPoints?.[model] ? model : null;
  if (primary) {
    try {
      timeline = buildTimelineFor(site, primary, when, tz, slot.kind);
      summary = summarizeSafe(timeline);
    } catch (err) {
      warnings.push(`${slot.label} 时间轴推演失败：${err.message || err}`);
    }
  }

  // ---- 六个晨昏时刻，按时间先后排列
  const ev = slot.solar;
  const marks = [
    { name: '天文晨', at: ev.astronomicalDawn },
    { name: '蓝调始', at: ev.blueHourDawnStart },
    { name: '日出', at: ev.sunrise },
    { name: '日落', at: ev.sunset },
    { name: '蓝调尽', at: ev.blueHourEnd },
    { name: '天文暮', at: ev.astronomicalDusk },
  ].filter((m) => m.at).map((m) => ({
    name: m.name,
    time: hhmm(m.at, tz),
    atMs: m.at.getTime(),
  })).sort((a, b) => a.atMs - b.atMs);

  return {
    ...slot,
    empty: false,
    isPast: slot.isPast,
    when,
    whenLocal: hhmm(when, tz),
    dateLabel: zhDate(when, tz),
    azimuthDeg: pos.azimuth,
    azimuthCompass: compass16(pos.azimuth),
    azimuthZh: compassZh(pos.azimuth),
    elevationDeg: pos.elevation,
    score: cons.score,
    vividness: cons.vividness,
    confidence: cons.confidence,
    confidenceLabel: cons.confidenceLabel,
    confidenceReasons: cons.confidenceReasons || [],
    spreadPoints: cons.spreadPoints,
    verdict: cons.verdict,
    diagnosis: cons.diagnosis,
    skyType: cons.skyType,
    isClearSky: cons.isClearSky,
    models: cons.models,
    sourceModel: model,
    sourceLabel: site.sourceLabel || MODEL_LABELS[model] || model,
    sourceShortLabel: site.sourceShortLabel || MODEL_LABELS[model] || model,
    sourceResolution: site.sourceResolution || '',
    isBackup: !!site.isBackup,
    primaryFailure: site.primaryFailure || null,
    dataQuality: site.dataQuality || null,
    forecastLeadHours: leadHours,
    fetchedAt: site.fetchedAt || null,
    transmittance: outcome.transmittance ?? null,
    canvas: outcome.canvas ?? null,
    terrain: {
      horizonDeg: site.horizonDeg,
      blockingDistanceKm: site.blockingDistanceKm,
      advanceMin: advMin,
      dipDeg: site.dipDeg,
    },
    timeline,
    summary,
    marks,
    profilePoints: primary ? site.modelPoints[primary] : [],
    // 光学模块算出的真实受光云色（瑞利 + 气溶胶 + 臭氧 → CIE → sRGB），
    // 而不是 raymarch 里的简化配色。峰值时刻优先用时间轴的色，
    // 时间轴为空时用事件时刻的云底色兜底。
    peakColor: summary.peakColor || opticsGlowHex(site, pos.elevation, slot.kind),
    aodSource: site.aodSource,
    fromCache: !!site.fromCache,
    climate: site.climate || {},
  };
}

/**
 * 用光学模块算事件时刻受光云层的颜色。
 *
 * 云底高度取被点亮的主力层；太阳高度角用事件时刻的实际值。
 * 失败时返回空串，界面回退到 CSS 默认色。
 */
function opticsGlowHex(site, sunElevDeg, kind) {
  try {
    // 太阳在事件时刻刚过地平线，取其后约 4 分钟的高度角——
    // 那才是云层真正被染红的时刻
    const elev = kind === 'sunrise' ? Math.max(0.5, sunElevDeg + 1.0) : sunElevDeg + 1.0;
    const atm = {
      pressureHpa: site.pressureHpa ?? 1013.25,
      aod550: site.aod ?? 0.15,
      angstrom: 1.3,
      ozoneDu: 300,
    };
    const col = cloudLightColor(atm, 4.5, elev);
    if (!col || !(col.r + col.g + col.b > 0)) return '';
    return rgbToHex(col);
  } catch {
    return '';
  }
}

/** 调 raymarch 的 buildTimeline（统一传参，含必须给的 solarPositionFn）。 */
function buildTimelineFor(site, model, when, tz, kind) {
  return buildTimeline({
    eventTime: when,
    latitude: site.latitude,
    longitude: site.longitude,
    utcOffsetHours: tz,
    points: site.modelPoints[model],
    horizonAlphaDeg: site.horizonDeg,
    aod550: site.aod,
    kind,
    stepMinutes: 3,
    observerElevationM: site.originElevationM,
    // 不传会跳过全部帧
    solarPositionFn: (t, lat, lon) => solarPosition(t, lat, lon),
  });
}

/** 安全的 summarize。 */
function summarizeSafe(timeline) {
  if (!Array.isArray(timeline) || timeline.length === 0) return {};
  try {
    return summarizeTimeline(timeline) || {};
  } catch {
    return {};
  }
}

/**
 * 批量计算四个时段的 ViewModel 片段（Worker 与主线程回退共用）。
 *
 * @returns {{slots: Array, warnings: string[]}}
 */
export function computeSlots(slotResults, utcOffsetHours, warnings = []) {
  const warns = [...(warnings || [])];
  const slots = slotResults.map((r) => {
    const s = computeSlotView(r.slot, r.site, r.sunPosition, utcOffsetHours, warns);
    if (r.site?.warnings?.length) warns.push(...r.site.warnings);
    return s;
  });
  return { slots, warnings: warns };
}
