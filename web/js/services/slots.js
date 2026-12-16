/**
 * 四个时段：按地点当地日期的今天/明天分别给出朝霞与晚霞。
 *
 * 事件发生的绝对时刻一律是 UTC Date；当地日期边界与 HH:mm 由 Open-Meteo
 * 返回的 IANA 时区解析，夏令时切换日按真实的 23/25 小时计算。
 */

import { solarEvents, solarPosition } from '../core/astro.js?v=202612170430';
import {
  addCalendarDays, calendarDayDiff, formatClock, formatDateLabel, zonedParts,
} from '../core/siteTime.js?v=202612170430';
import { deriveSite, fetchSiteBundle } from './weather.js?v=202612170430';

export const SLOTS = [
  { key: 'todaySunrise', kind: 'sunrise', dayOffset: 0 },
  { key: 'todaySunset', kind: 'sunset', dayOffset: 0 },
  { key: 'tomorrowSunrise', kind: 'sunrise', dayOffset: 1 },
  { key: 'tomorrowSunset', kind: 'sunset', dayOffset: 1 },
];

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function dayName(localY, localM, localD, today) {
  const diff = calendarDayDiff({ year: localY, month: localM, day: localD }, today);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === -1) return '昨天';
  const wd = WEEKDAYS[new Date(Date.UTC(localY, localM - 1, localD)).getUTCDay()];
  return `${localM}月${localD}日 ${wd}`;
}

/**
 * 算四个时段的天文事件时刻。
 *
 * @param {number} lat
 * @param {number} lon
 * @param {number} tz 当地固定 UTC 偏移（小时），时区无效时的回退值
 * @param {Date} now UTC 现在时刻
 * @param {string|null} timeZone 地点 IANA 时区
 */
export function computeSlotTimes(lat, lon, tz, now, timeZone = null) {
  const out = [];
  const nowP = zonedParts(now, timeZone, tz);
  const today = { year: nowP.year, month: nowP.month, day: nowP.day };
  const todayLocal = new Date(Date.UTC(today.year, today.month - 1, today.day));

  for (const def of SLOTS) {
    const localDate = addCalendarDays(todayLocal, def.dayOffset);
    const y = localDate.getUTCFullYear();
    const m = localDate.getUTCMonth() + 1;
    const d = localDate.getUTCDate();
    const dayLabel = dayName(y, m, d, today);
    const kindLabel = def.kind === 'sunrise' ? '朝霞' : '晚霞';
    const periodLabel = def.kind === 'sunrise' ? '清晨' : '傍晚';

    let ev;
    try {
      ev = solarEvents(localDate, lat, lon, tz, timeZone);
    } catch (err) {
      out.push({
        ...def, label: `${dayLabel}${periodLabel} · ${kindLabel}`,
        dayLabel, kindLabel, empty: true,
        reason: `天文计算失败：${err.message || err}`,
      });
      continue;
    }

    if (ev.polarDay || ev.polarNight) {
      out.push({
        ...def,
        label: `${dayLabel}${periodLabel} · ${kindLabel}`,
        dayLabel,
        kindLabel,
        empty: true,
        reason: ev.polarDay
          ? '该地点当前处于极昼，没有日出日落'
          : '该地点当前处于极夜，没有日出日落',
      });
      continue;
    }

    const when = def.kind === 'sunrise' ? ev.sunrise : ev.sunset;
    if (!when) {
      out.push({
        ...def,
        label: `${dayLabel}${periodLabel} · ${kindLabel}`,
        dayLabel,
        kindLabel,
        empty: true,
        reason: '该日没有日出日落',
      });
      continue;
    }

    const isPast = when.getTime() <= now.getTime();
    const baseLabel = `${dayLabel}${periodLabel} · ${kindLabel}`;
    out.push({
      ...def,
      empty: false,
      when,
      whenLocal: formatClock(when, timeZone, tz),
      dateLabel: formatDateLabel(when, timeZone, tz),
      dayLabel,
      kindLabel,
      label: isPast ? `${baseLabel} · 已结束` : baseLabel,
      status: isPast ? 'past' : 'upcoming',
      isPast,
      solar: ev,
    });
  }
  return out;
}

/** 按经度粗估时区，只用来先定出「当地是哪一天」并挑光路方位角。 */
const roughTz = (lon) => Math.round(lon / 15);

/**
 * 已有数据包时，按四个时段各自重新取值（AOD 到位后静默刷新用）。
 */
export function deriveAllSlots(bundle, latitude, longitude, now) {
  const timeZone = typeof bundle.timezone === 'string' ? bundle.timezone : null;
  const times = computeSlotTimes(latitude, longitude, bundle.utcOffsetHours, now, timeZone);
  return times.map((s) => {
    if (s.empty) return { slot: s, site: null };
    const sunPosition = solarPosition(s.when, latitude, longitude);
    // 圆周角差：0° 与 360° 是同一方向，直接线性相减在极区贴近正北时会选错
    const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
    let sampled = bundle.azimuths[0];
    for (const az of bundle.azimuths) {
      if (angDiff(az, sunPosition.azimuth) < angDiff(sampled, sunPosition.azimuth)) sampled = az;
    }
    const site = deriveSite(bundle, { azimuthDeg: sampled, whenUtc: s.when, nowUtc: now });
    return { slot: s, site, sunPosition, nowMs: now.getTime() };
  });
}

/**
 * 取回四个时段的全部数据。
 *
 * @param {Object} opts
 * @returns {Promise<{slots: Array, bundle: Object, utcOffsetHours: number, timezone: string|null}>}
 */
export async function fetchAllSlots({ latitude, longitude, now, signal, force = false }) {
  // 先用粗估时区定出方位角做采样，拿到真实时区后再用 IANA 时区重算精确时刻
  const rough = computeSlotTimes(latitude, longitude, roughTz(longitude), now);
  const azimuths = [];
  for (const kind of ['sunrise', 'sunset']) {
    const s = rough.find((x) => x.kind === kind && !x.empty);
    if (s) azimuths.push(solarPosition(s.when, latitude, longitude).azimuth);
  }
  if (!azimuths.length) azimuths.push(115, 245);

  const bundle = await fetchSiteBundle({ latitude, longitude, azimuths, now, signal, force });
  const timezone = typeof bundle.timezone === 'string' ? bundle.timezone : null;
  return {
    slots: deriveAllSlots(bundle, latitude, longitude, now),
    bundle,
    utcOffsetHours: bundle.utcOffsetHours,
    timezone,
  };
}