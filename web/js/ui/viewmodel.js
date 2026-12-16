/**
 * ViewModel：把引擎输出标准化为干净的界面数据对象。
 *
 * 界面层只消费这个对象，不直接碰引擎返回结构。
 * 真正的重计算（raymarch / optics / scoring / buildTimeline）在 core/slotcalc.js，
 * 正常由 workers/compute.worker.js 执行；这里保留同步构建作为回退与测试入口。
 */

import { computeSlotView, tzLabel } from '../core/slotcalc.js?v=202612170430';
import { SLOTS } from '../services/slots.js?v=202612170430';

/**
 * 组装完整 ViewModel（同步回退路径）。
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
  name, latitude, longitude, utcOffsetHours, timeZone = null, elevationM,
  slotResults, warnings, now,
}) {
  const warns = [...(warnings || [])];
  const slots = slotResults.map((r) => {
    const s = computeSlotView(r.slot, r.site, r.sunPosition, utcOffsetHours, warns, timeZone);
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
    timeZone,
    tzLabel: tzLabel(utcOffsetHours, timeZone, now),
    elevationM,
    climate,
    slots,
    warnings: [...new Set(warns)],
    generatedAt: now,
    fromCache: slotResults.some((r) => r.site?.fromCache),
    dataFetchedAt: firstOk?.site?.fetchedAt || null,
  };
}

/**
 * 用 Worker 返回的四时段结果 + 元数据拼出完整 ViewModel。
 */
export function assembleViewModel({
  name, latitude, longitude, utcOffsetHours, timeZone = null, elevationM,
  slotResults, slots, warnings, now,
}) {
  const firstOk = (slotResults || []).find((r) => r.site);
  const climate = firstOk?.site?.climate || {};
  return {
    name,
    latitude,
    longitude,
    coordsLabel: `${Math.abs(latitude).toFixed(3)}°${latitude >= 0 ? 'N' : 'S'}, `
      + `${Math.abs(longitude).toFixed(3)}°${longitude >= 0 ? 'E' : 'W'}`,
    utcOffsetHours,
    timeZone,
    tzLabel: tzLabel(utcOffsetHours, timeZone, now),
    elevationM,
    climate,
    // Worker 经 postMessage 返回后 Date 会被结构化克隆/序列化成字符串；
    // 这里统一还原成 Date，供地球昼夜、时间轴与分享链接按真实时刻取值。
    slots: (slots || []).map((s) => {
      if (!s || s.empty || !s.when) return s;
      const when = s.when instanceof Date ? s.when : new Date(s.when);
      return Number.isNaN(when.getTime()) ? s : { ...s, when };
    }),
    warnings: [...new Set(warnings || [])],
    generatedAt: now,
    fromCache: (slotResults || []).some((r) => r.site?.fromCache),
    dataFetchedAt: firstOk?.site?.fetchedAt || null,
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
