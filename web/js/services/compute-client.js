/**
 * Web Worker 客户端：把 raymarch / optics / scoring / buildTimeline 与昼夜瓦片
 * 预渲染送进 compute.worker.js，主线程只做渲染。
 *
 * Worker 不可用（老浏览器 / 模块 Worker 被拦）时退回主线程同步计算，行为不变。
 */

import { computeSlots } from '../core/slotcalc.js?v=202612171437';
import { nightTileRGBA, NIGHT_TILE_SIZE } from '../core/nighttile.js?v=202612171437';

export { NIGHT_TILE_SIZE };

let worker = null;
let nextId = 1;
const pending = new Map();

function failAll(err) {
  for (const [, p] of pending) p.reject(err);
  pending.clear();
}

function getWorker() {
  if (worker) return worker;
  if (typeof Worker === 'undefined') return null;
  try {
    worker = new Worker(new URL('../workers/compute.worker.js?v=202612171437', import.meta.url), {
      type: 'module',
      name: 'afterglow-compute',
    });
  } catch {
    worker = null;
    return null;
  }
  worker.onmessage = (event) => {
    const { id, ok, result, error } = event.data || {};
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    if (ok) job.resolve(result);
    else job.reject(new Error(error || 'worker job failed'));
  };
  worker.onerror = (event) => {
    failAll(new Error(event?.message || 'compute worker error'));
    try { worker?.terminate(); } catch { /* 忽略 */ }
    worker = null;
  };
  return worker;
}

function request(kind, payload) {
  const w = getWorker();
  if (!w) return Promise.reject(new Error('worker unavailable'));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      w.postMessage({ id, kind, payload });
    } catch (err) {
      pending.delete(id);
      reject(err);
    }
  });
}

/**
 * 异步计算四个时段的 ViewModel 片段（重计算在 Worker 里跑）。
 *
 * @param {Array} slotResults deriveAllSlots 的结果
 * @param {number} utcOffsetHours
 * @param {string[]} [warnings]
 * @returns {Promise<{slots: Array, warnings: string[]}>}
 */
export async function computeSlotsAsync(slotResults, utcOffsetHours, warnings = [], timeZone = null) {
  try {
    return await request('slots', { slotResults, utcOffsetHours, warnings, timeZone });
  } catch {
    return computeSlots(slotResults, utcOffsetHours, warnings, timeZone);
  }
}

/**
 * 请求一张 64×64 昼夜明暗瓦片的 ImageBitmap（Worker 生成，GPU 线性插值）。
 *
 * @param {{declinationDeg:number, lonDeg:number}} subsolar
 */
export async function renderNightTile(subsolar, z, x, y) {
  let bytes;
  try {
    const res = await request('night', { subsolar, z, x, y });
    bytes = new Uint8ClampedArray(res.buffer);
  } catch {
    bytes = nightTileRGBA(z, x, y, subsolar, NIGHT_TILE_SIZE);
  }
  return createImageBitmap(new ImageData(bytes, NIGHT_TILE_SIZE, NIGHT_TILE_SIZE));
}

/** 终止 Worker（测试与卸载用）。 */
export function disposeComputeWorker() {
  failAll(new Error('compute worker disposed'));
  try { worker?.terminate(); } catch { /* 忽略 */ }
  worker = null;
}
