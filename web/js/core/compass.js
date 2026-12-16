/**
 * 方位角 → 罗盘名（纯函数，主线程与 Worker 共用）。
 */

/** 方位角 → 16 方位罗盘名。 */
export function compass16(deg) {
  const names = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
    'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return names[idx];
}

/** 方位角 → 中文方位。 */
export function compassZh(deg) {
  const names = ['正北', '北偏东', '东北', '东偏北', '正东', '东偏南', '东南', '南偏东',
    '正南', '南偏西', '西南', '西偏南', '正西', '西偏北', '西北', '北偏西'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return names[idx];
}
