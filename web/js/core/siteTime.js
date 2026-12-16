/**
 * 地点当地时间与 IANA 时区换算（纯函数，浏览器、Worker 与 Node 测试共用）。
 *
 * 事件发生的绝对时刻始终用 UTC Date 表示；显示日期、日期边界和 DST 切换日的
 * 23/25 小时长度由地点 IANA 时区（Open-Meteo 返回的 timezone）决定。
 * IANA 不可用时退回接口给的固定 UTC 偏移。
 */

const partsCache = new Map();

function formatter(timeZone, opts) {
  const key = timeZone + '|' + JSON.stringify(opts);
  let f = partsCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone, ...opts });
    partsCache.set(key, f);
  }
  return f;
}

export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone || timeZone === 'GMT') return false;
  try {
    formatter(timeZone, { year: 'numeric' }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

function readParts(ms, timeZone) {
  const parts = formatter(timeZone, {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const out = {};
  for (const p of parts) if (p.type !== 'literal') out[p.type] = Number(p.value);
  if (out.hour === 24) out.hour = 0;
  return out;
}

/** 带 IANA 时区解析当地年月日时分秒；无效时区返回 null。 */
export function localParts(date, timeZone) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime()) || !isValidTimeZone(timeZone)) return null;
  const p = readParts(date.getTime(), timeZone);
  const wd = new Intl.DateTimeFormat('zh-CN', { timeZone, weekday: 'short' })
    .format(date).replace('星期', '周');
  return {
    year: p.year, month: p.month, day: p.day,
    hour: p.hour, minute: p.minute, second: p.second,
    weekday: wd,
  };
}

/** 固定偏移回退路径：当地年月日时分。 */
function offsetParts(date, offsetHours) {
  const hours = Number.isFinite(offsetHours) ? offsetHours : 0;
  const d = new Date(date.getTime() + hours * 3600e3);
  const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return {
    year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
    hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
    weekday: days[d.getUTCDay()],
  };
}

export function zonedParts(date, timeZone, offsetHours = 0) {
  return localParts(date, timeZone) || offsetParts(date, offsetHours);
}

export function formatClock(date, timeZone, offsetHours = 0) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const p = zonedParts(date, timeZone, offsetHours);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function formatDateLabel(date, timeZone, offsetHours = 0) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const p = zonedParts(date, timeZone, offsetHours);
  return `${p.month}月${p.day}日 ${p.weekday}`;
}

/** 当地日历日的 UTC 起止区间，长度随夏令时切换为 23/24/25 小时。 */
export function zonedDayRangeUtc(year, month, day, timeZone) {
  if (!isValidTimeZone(timeZone)) return null;
  const target = Date.UTC(year, month - 1, day);
  const next = Date.UTC(year, month - 1, day + 1);
  const localDayKey = (ms) => {
    const p = readParts(ms, timeZone);
    return Date.UTC(p.year, p.month - 1, p.day);
  };
  const search = (targetKey) => {
    let lo = targetKey - 36 * 3600e3;
    let hi = targetKey + 36 * 3600e3;
    while (hi - lo > 250) {
      const mid = (lo + hi) / 2;
      if (localDayKey(mid) >= targetKey) hi = mid; else lo = mid;
    }
    return hi;
  };
  return {
    start: new Date(search(target)),
    end: new Date(search(next)),
  };
}

export function offsetLabel(timeZone, offsetHours = 0, date = new Date()) {
  if (isValidTimeZone(timeZone)) {
    try {
      const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' })
        .formatToParts(date).find((p) => p.type === 'timeZoneName')?.value || '';
      if (/^GMT([+-]\d{1,2}(:\d{2})?)?$/.test(name)) {
        return name === 'GMT' ? 'UTC+0' : name.replace('GMT', 'UTC').replace(/^UTC([+-])0(\d)/, 'UTC$1$2');
      }
    } catch { /* fall through */ }
  }
  const sign = offsetHours >= 0 ? '+' : '−';
  const abs = Math.abs(offsetHours);
  const h = Math.floor(abs);
  const m = Math.round((abs - h) * 60);
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${String(m).padStart(2, '0')}`;
}

/** 两个当地日历日（UTC 表示的年月日）相差天数。 */
export function calendarDayDiff(targetDate, baseDate) {
  return Math.round((Date.UTC(targetDate.year, targetDate.month - 1, targetDate.day)
    - Date.UTC(baseDate.year, baseDate.month - 1, baseDate.day)) / 86400e3);
}

/** 当地日期对象（UTC 字段承载年月日）加减天数。 */
export function addCalendarDays(localDate, delta) {
  return new Date(Date.UTC(
    localDate.getUTCFullYear(), localDate.getUTCMonth(), localDate.getUTCDate() + delta,
  ));
}
