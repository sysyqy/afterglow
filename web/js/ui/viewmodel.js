/**
 * ViewModel：把引擎输出标准化为干净的界面数据对象。
 *
 * 界面层只消费这个对象，不直接碰引擎返回结构。
 * 好处：Phase 3 换视觉时只改 renderer，不动引擎和数据。
 *
 * Schema 见 docs/viewmodel-schema.md。
 */

import { solarPosition } from '../core/astro.js?v=202612152330';
import { cloudLightColor, rgbToHex } from '../core/optics.js?v=202612152330';
import { buildTimeline, raymarchScore, summarizeTimeline } from '../core/raymarch.js?v=202612152330';
import {
  buildConsensus, modelOutcome, sunriseAdvanceMinutes,
} from '../core/scoring.js?v=202612152330';
import { compass16, compassZh } from '../map/controller.js?v=202612152330';
import {
  MODELS, MODEL_LABELS, MODEL_WEIGHTS, raymarchForModel,
} from '../services/weather.js?v=202612152330';
import { SLOTS } from '../services/slots.js?v=202612152330';

/** 本地时区偏移 → 时区标签。 */
function tzLabel(utcOffsetHours) {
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
 * @param {Object|null} site fetchSiteData 的结果
 * @param {Object} sunPosition 该时刻的太阳位置
 * @param {number} tz
 * @param {string[]} warnings 收集警告
 */
function buildSlot(slot, site, sunPosition, tz, warnings) {
  if (slot.empty) {
    return { ...slot, empty: true, reason: slot.reason };
  }
  if (!site) {
    return { ...slot, empty: true, reason: slot.error || '数据未取到' };
  }

  const when = slot.when;
  const pos = sunPosition;

  // ---- 三模型各自跑完整光路
  const outcomes = [];
  for (const model of MODELS) {
    const res = raymarchForModel(model, site, pos.elevation);
    if (!res) {
      outcomes.push(modelOutcome(model, {
        error: `${MODEL_LABELS[model]} 未返回可用的光路云量`,
        weight: MODEL_WEIGHTS[model],
      }));
      continue;
    }
    outcomes.push(modelOutcome(model, {
      score: raymarchScore(res, site.aod),
      transmittance: res.transmittance,
      canvas: res.canvasLocal,
      isClearSky: res.isClearSky,
      blockedReason: res.blockedReason,
      blockingDistanceKm: res.blockingDistanceKm,
      horizonAlphaDeg: res.horizonAlphaDeg,
      weight: MODEL_WEIGHTS[model],
    }));
  }

  const advMin = sunriseAdvanceMinutes(site.horizonDeg, site.latitude, pos.azimuth);
  const cons = buildConsensus(outcomes, {
    terrainAlphaDeg: site.horizonDeg,
    terrainDistanceKm: site.blockingDistanceKm,
    gfsVisibilityM: site.climate?.gfsVisibilityM ?? null,
    fogRisk: site.climate?.gfsVisibilityM != null && site.climate.gfsVisibilityM < 3000,
    sunriseAdvanceMin: advMin,
    eventKind: slot.kind,
  });

  // ---- 时间轴：用权重最大的可用模型
  let timeline = [];
  let summary = {};
  const primary = MODELS.find((m) => site.modelPoints[m]);
  if (primary) {
    try {
      // buildTimeline 必须传 solarPositionFn，否则全部帧被跳过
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
    spreadPoints: cons.spreadPoints,
    verdict: cons.verdict,
    diagnosis: cons.diagnosis,
    skyType: cons.skyType,
    isClearSky: cons.isClearSky,
    models: cons.models,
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
 * 组装完整 ViewModel。
 *
 * @param {Object} opts
 * @param {string} opts.name 地点名
 * @param {number} opts.latitude
 * @param {number} opts.longitude
 * @param {number} opts.utcOffsetHours
 * @param {number} opts.elevationM
 * @param {Array} opts.slotResults fetchAllSlots 的 slots
 * @param {string[]} opts.warnings
 * @param {Date} opts.now
 * @returns {Object} ViewModel
 */
export function buildViewModel({
  name, latitude, longitude, utcOffsetHours, elevationM,
  slotResults, warnings, now,
}) {
  const warns = [...(warnings || [])];
  const slots = slotResults.map((r) => {
    const s = buildSlot(r.slot, r.site, r.sunPosition, utcOffsetHours, warns);
    if (r.site?.warnings?.length) warns.push(...r.site.warnings);
    return s;
  });

  // 微气候胶囊：用第一个非空时段的数据
  const firstOk = slotResults.find((r) => r.site);
  const climate = firstOk?.site?.climate || {};

  return {
    name,
    latitude,
    longitude,
    coordsLabel: `${Math.abs(latitude).toFixed(3)}°${latitude >= 0 ? 'N' : 'S'}, `
      + `${Math.abs(longitude).toFixed(3)}°${longitude >= 0 ? 'E' : 'W'}`,
    utcOffsetHours,
    tzLabel: tzLabel(utcOffsetHours),
    elevationM,
    climate,
    slots,
    warnings: warns,
    generatedAt: now,
  };
}

/** 默认选中的时段：第一个尚未发生且非空的。 */
export function pickDefaultSlot(vm, now) {
  const upcoming = vm.slots.find((s) => !s.empty && !s.isPast);
  if (upcoming) return upcoming.key;
  const any = vm.slots.find((s) => !s.empty);
  return any ? any.key : vm.slots[0].key;
}

/** 按 key 取时段。 */
export function slotByKey(vm, key) {
  return vm.slots.find((s) => s.key === key) || vm.slots[0];
}

export { SLOTS };
