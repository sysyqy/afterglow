/**
 * 四个时段：今早朝霞、今晚晚霞、明早朝霞、明晚晚霞。
 *
 * 四个时段共用同一份数据包，只按各自的时刻与方位角取值。
 */

import { solarEvents, solarPosition } from '../core/astro.js?v=202612170308';
import { deriveSite, fetchSiteBundle } from './weather.js?v=202612170308';

export const SLOTS = [
  { key: 'todaySunrise', kind: 'sunrise', dayOffset: 0, label: '今早朝霞' },
  { key: 'todaySunset', kind: 'sunset', dayOffset: 0, label: '今晚晚霞' },
  { key: 'tomorrowSunrise', kind: 'sunrise', dayOffset: 1, label: '明早朝霞' },
  { key: 'tomorrowSunset', kind: 'sunset', dayOffset: 1, label: '明晚晚霞' },
];

/**
 * 算四个时段的天文事件时刻。
 *
 * @param {number} lat
 * @param {number} lon
 * @param {number} tz 当地相对 UTC 的偏移（小时）
 * @param {Date} now UTC 现在时刻
 */
export function computeSlotTimes(lat, lon, tz, now) {
  const out = [];
  for (const def of SLOTS) {
    const localNow = new Date(now.getTime() + tz * 3600e3);
    const localDate = new Date(Date.UTC(
      localNow.getUTCFullYear(),
      localNow.getUTCMonth(),
      localNow.getUTCDate() + def.dayOffset,
    ));

    let ev;
    try {
      ev = solarEvents(localDate, lat, lon, tz);
    } catch (err) {
      out.push({ ...def, empty: true, reason: `天文计算失败：${err.message || err}` });
      continue;
    }

    if (ev.polarDay || ev.polarNight) {
      out.push({
        ...def,
        empty: true,
        reason: ev.polarDay
          ? '该地点当前处于极昼，没有日出日落'
          : '该地点当前处于极夜，没有日出日落',
      });
      continue;
    }

    const when = def.kind === 'sunrise' ? ev.sunrise : ev.sunset;
    if (!when) {
      out.push({ ...def, empty: true, reason: '该日没有日出日落' });
      continue;
    }

    out.push({
      ...def,
      empty: false,
      when,
      // 事件发生后 80 分钟内仍算"当前/刚过"：日落 17:45 之后 18:30 打开页面
      // 不应把用户立刻踢到明朝早上，晚霞余晖还在天上。
      isPast: when.getTime() + 80 * 60000 <= now.getTime(),
      solar: ev,
    });
  }
  return out;
}

/** 按经度粗估时区，只用来先定出「当地是哪一天」。 */
const roughTz = (lon) => Math.round(lon / 15);

/**
 * 已有数据包时，按四个时段各自重新取值（AOD 到位后静默刷新用）。
 */
export function deriveAllSlots(bundle, latitude, longitude, now) {
  const times = computeSlotTimes(latitude, longitude, bundle.utcOffsetHours, now);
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
 * @param {number} opts.latitude
 * @param {number} opts.longitude
 * @param {Date} opts.now
 * @param {AbortSignal} [opts.signal]
 * @param {boolean} [opts.force] 跳过缓存
 * @returns {Promise<{slots: Array, bundle: Object, utcOffsetHours: number}>}
 */
export async function fetchAllSlots({ latitude, longitude, now, signal, force = false }) {
  // 先用粗估时区定出方位角做采样，拿到真实时区后再重算精确时刻
  const rough = computeSlotTimes(latitude, longitude, roughTz(longitude), now);
  const azimuths = [];
  for (const kind of ['sunrise', 'sunset']) {
    const s = rough.find((x) => x.kind === kind && !x.empty);
    if (s) azimuths.push(solarPosition(s.when, latitude, longitude).azimuth);
  }
  if (!azimuths.length) azimuths.push(115, 245);

  const bundle = await fetchSiteBundle({ latitude, longitude, azimuths, now, signal, force });
  return {
    slots: deriveAllSlots(bundle, latitude, longitude, now),
    bundle,
    utcOffsetHours: bundle.utcOffsetHours,
  };
}
