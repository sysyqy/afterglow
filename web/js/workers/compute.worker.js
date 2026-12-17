/**
 * 计算 Worker：
 * - kind='slots'：单数据源光路 raymarch、optical 云色、数据可信度评估、buildTimeline、晨昏时刻；
 * - kind='night'：64×64 昼夜明暗瓦片像素。
 */

import { computeSlots } from '../core/slotcalc.js?v=202612171437';
import { nightTileRGBA, NIGHT_TILE_SIZE } from '../core/nighttile.js?v=202612171437';

self.onmessage = (event) => {
  const { id, kind, payload } = event.data || {};
  try {
    if (kind === 'slots') {
      const { slotResults, utcOffsetHours, warnings, timeZone } = payload || {};
      const parts = computeSlots(slotResults || [], utcOffsetHours, warnings || [], timeZone || null);
      self.postMessage({ id, ok: true, result: parts });
      return;
    }
    if (kind === 'night') {
      const { z, x, y, subsolar } = payload || {};
      const bytes = nightTileRGBA(z, x, y, subsolar, NIGHT_TILE_SIZE);
      self.postMessage(
        { id, ok: true, result: { buffer: bytes.buffer, size: NIGHT_TILE_SIZE } },
        [bytes.buffer],
      );
      return;
    }
    self.postMessage({ id, ok: false, error: `unknown job kind: ${kind}` });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
