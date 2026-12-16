import assert from 'node:assert/strict';
import {
  isValidTimeZone, localParts, formatClock, formatDateLabel, zonedDayRangeUtc,
  offsetLabel, calendarDayDiff, addCalendarDays,
} from '../web/js/core/siteTime.js';
import { solarEvents, solarPosition } from '../web/js/core/astro.js';
import { computeSlotTimes } from '../web/js/services/slots.js';

let passed = 0;
const failed = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed.push(name);
    console.error(`FAIL  ${name}: ${err.message}`);
  }
}

const GZ = { lat: 23.1291, lon: 113.2644, off: 8, zone: 'Asia/Shanghai' };
const LA = { lat: 34.0522, lon: -118.2437, off: -8, zone: 'America/Los_Angeles' };
const TYO = { lat: 35.6762, lon: 139.6503, off: 9, zone: 'Asia/Tokyo' };
const HNL = { lat: 21.3069, lon: -157.8583, off: -10, zone: 'Pacific/Honolulu' };
const SYD = { lat: -33.8688, lon: 151.2093, off: 11, zone: 'Australia/Sydney' };
const TRO = { lat: 69.6492, lon: 18.9553, off: 1, zone: 'Europe/Oslo' };

const findSlot = (slots, key) => slots.find((s) => s.key === key);

check('IANA 时区校验与无效时区回退', () => {
  assert.equal(isValidTimeZone('Asia/Shanghai'), true);
  assert.equal(isValidTimeZone('America/Los_Angeles'), true);
  assert.equal(isValidTimeZone('Mars/Olympus'), false);
  assert.equal(isValidTimeZone('GMT'), false);
  const now = new Date('2026-06-01T00:00:00Z');
  const slots = computeSlotTimes(31.2304, 121.4737, 8, now, 'Invalid/Zone');
  assert.equal(slots.length, 4);
  assert.ok(slots.every((s) => s.empty || s.when instanceof Date));
});

check('固定偏移标签规范为 UTC+8 形式', () => {
  assert.equal(offsetLabel('Asia/Shanghai', 8, new Date('2026-06-01T00:00:00Z')), 'UTC+8');
  assert.equal(offsetLabel('Invalid/Zone', 5.5), 'UTC+5:30');
  assert.equal(offsetLabel('Invalid/Zone', -4), 'UTC−4');
  assert.ok(offsetLabel('America/St_Johns', -3.5, new Date('2026-01-15T12:00:00Z')).includes('3:30'));
});

check('当地日历日边界随夏令时变为 23 / 25 小时', () => {
  const spring = zonedDayRangeUtc(2026, 3, 8, 'America/Los_Angeles');
  const fall = zonedDayRangeUtc(2026, 11, 1, 'America/Los_Angeles');
  const normal = zonedDayRangeUtc(2026, 6, 1, 'Asia/Shanghai');
  const hours = (r) => (r.end - r.start) / 3600e3;
  assert.ok(Math.abs(hours(spring) - 23) < 0.01, `spring=${hours(spring)}`);
  assert.ok(Math.abs(hours(fall) - 25) < 0.01, `fall=${hours(fall)}`);
  assert.ok(Math.abs(hours(normal) - 24) < 0.01, `normal=${hours(normal)}`);
  // 当地正午 12:00
  assert.equal(localParts(spring.start, 'America/Los_Angeles').hour, 0);
  assert.equal(localParts(spring.end, 'America/Los_Angeles').hour, 0);
});

check('夏令时开始日：明天日出当地时刻从 06 点跳到 07 点', () => {
  const now = new Date('2026-03-07T12:00:00Z'); // 洛杉矶 3 月 7 日 04:00 PST
  const slots = computeSlotTimes(LA.lat, LA.lon, LA.off, now, LA.zone);
  const sr0 = findSlot(slots, 'todaySunrise');
  const sr1 = findSlot(slots, 'tomorrowSunrise');
  const ss0 = findSlot(slots, 'todaySunset');
  const ss1 = findSlot(slots, 'tomorrowSunset');
  assert.equal(sr0.status, 'upcoming');
  assert.equal(sr1.dayLabel, '明天');
  assert.equal(localParts(sr0.when, LA.zone).day, 7);
  assert.equal(localParts(sr1.when, LA.zone).day, 8);
  assert.equal(formatClock(sr0.when, LA.zone).slice(0, 2), '06');
  assert.equal(formatClock(sr1.when, LA.zone).slice(0, 2), '07');
  assert.equal(formatClock(ss0.when, LA.zone).slice(0, 2), '17');
  assert.ok(['18', '19'].includes(formatClock(ss1.when, LA.zone).slice(0, 2)));
  // 两次日出 UTC 间隔接近 23 小时（春令时 +1 小时、太阳日略短），不能是 24 小时固定偏移
  const gapH = (sr1.when - sr0.when) / 3600e3;
  assert.ok(gapH > 22.5 && gapH < 24, `gapH=${gapH}`);
});

check('夏令时结束日：明天日出 UTC 间隔约 25 小时', () => {
  const now = new Date('2026-10-31T12:00:00Z'); // 洛杉矶 10 月 31 日 05:00 PDT
  const slots = computeSlotTimes(LA.lat, LA.lon, LA.off, now, LA.zone);
  const sr0 = findSlot(slots, 'todaySunrise');
  const sr1 = findSlot(slots, 'tomorrowSunrise');
  const gapH = (sr1.when - sr0.when) / 3600e3;
  assert.equal(localParts(sr1.when, LA.zone).day, 1);
  assert.ok(gapH > 24 && gapH < 25.5, `gapH=${gapH}`);
  assert.equal(formatClock(sr1.when, LA.zone).slice(0, 2), '06');
});

check('已结束事件标记为已结束，未发生事件保持 upcoming', () => {
  const now = new Date('2026-12-17T03:00:00Z'); // 东京 12 月 17 日 12:00
  const slots = computeSlotTimes(TYO.lat, TYO.lon, TYO.off, now, TYO.zone);
  const sr0 = findSlot(slots, 'todaySunrise');
  const ss0 = findSlot(slots, 'todaySunset');
  const sr1 = findSlot(slots, 'tomorrowSunrise');
  assert.equal(sr0.isPast, true);
  assert.equal(sr0.status, 'past');
  assert.ok(sr0.label.includes('已结束'));
  assert.equal(ss0.isPast, false);
  assert.equal(ss0.status, 'upcoming');
  assert.ok(!ss0.label.includes('已结束'));
  assert.equal(sr1.dayLabel, '明天');
  assert.equal(sr1.isPast, false);
});

check('同一 UTC 时刻，日本与夏威夷的当地日期不同', () => {
  const now = new Date('2026-12-17T16:30:00Z'); // 东京 12/18 01:30；檀香山 12/17 06:30
  const tokyo = computeSlotTimes(TYO.lat, TYO.lon, TYO.off, now, TYO.zone);
  const hawaii = computeSlotTimes(HNL.lat, HNL.lon, HNL.off, now, HNL.zone);
  assert.ok(formatDateLabel(findSlot(tokyo, 'todaySunrise').when, TYO.zone).startsWith('12月18日'));
  assert.ok(formatDateLabel(findSlot(hawaii, 'todaySunrise').when, HNL.zone).startsWith('12月17日'));
  assert.equal(findSlot(tokyo, 'todaySunrise').dayLabel, '今天');
  assert.equal(findSlot(hawaii, 'todaySunrise').dayLabel, '今天');
  assert.ok(findSlot(tokyo, 'todaySunrise').when.getTime() > now.getTime() - 12 * 3600e3);
});

check('跨年夜：明天正确落到 1 月 1 日', () => {
  const now = new Date('2026-12-31T10:00:00Z'); // 悉尼 12 月 31 日 21:00 AEDT
  const slots = computeSlotTimes(SYD.lat, SYD.lon, SYD.off, now, SYD.zone);
  const ss0 = findSlot(slots, 'todaySunset');
  const sr1 = findSlot(slots, 'tomorrowSunrise');
  assert.equal(ss0.isPast, true);
  assert.equal(sr1.dayLabel, '明天');
  const p = localParts(sr1.when, SYD.zone);
  assert.equal(p.year, 2027);
  assert.equal(p.month, 1);
  assert.equal(p.day, 1);
  assert.ok(formatDateLabel(sr1.when, SYD.zone).startsWith('1月1日'));
});

check('南北半球季节相反：12 月悉尼日落晚于广州', () => {
  const now = new Date('2026-12-17T00:00:00Z');
  const gz = computeSlotTimes(GZ.lat, GZ.lon, GZ.off, now, GZ.zone);
  const syd = computeSlotTimes(SYD.lat, SYD.lon, SYD.off, new Date('2026-12-17T00:00:00Z'), SYD.zone);
  const gzSS = findSlot(gz, 'todaySunset');
  const sydSS = findSlot(syd, 'todaySunset');
  const hm = (d, zone) => {
    const p = localParts(d, zone);
    return p.hour + p.minute / 60;
  };
  assert.ok(hm(sydSS.when, SYD.zone) > 19.5, `Sydney sunset=${hm(sydSS.when, SYD.zone)}`);
  assert.ok(hm(gzSS.when, GZ.zone) < 18.2, `Guangzhou sunset=${hm(gzSS.when, GZ.zone)}`);
});

check('极昼与极夜：特罗姆瑟无日出日落并给出原因', () => {
  const summer = computeSlotTimes(TRO.lat, TRO.lon, TRO.off, new Date('2026-06-21T12:00:00Z'), TRO.zone);
  assert.ok(summer.every((s) => s.empty === true));
  assert.ok(summer[0].reason.includes('极昼'));
  const winter = computeSlotTimes(TRO.lat, TRO.lon, TRO.off, new Date('2026-12-21T12:00:00Z'), TRO.zone);
  assert.ok(winter.every((s) => s.empty === true));
  assert.ok(winter[0].reason.includes('极夜'));
});

check('日历日差与加减跨年', () => {
  assert.equal(calendarDayDiff({ year: 2027, month: 1, day: 1 }, { year: 2026, month: 12, day: 31 }), 1);
  const next = addCalendarDays(new Date(Date.UTC(2026, 11, 31)), 1);
  assert.equal(next.getUTCFullYear(), 2027);
  assert.equal(next.getUTCMonth(), 0);
  assert.equal(next.getUTCDate(), 1);
});

check('天文位置：正午高度角、晨昏事件与太阳高度一致', () => {
  const eq = solarPosition(new Date('2026-03-20T12:07:00Z'), 0, 0);
  assert.ok(eq.elevation > 87, `equator equinox elevation=${eq.elevation}`);
  const london = solarPosition(new Date('2026-03-20T12:07:00Z'), 51.5074, -0.1278);
  assert.ok(london.elevation > 36 && london.elevation < 41, `London=${london.elevation}`);
  const syd = solarPosition(new Date('2026-12-17T02:00:00Z'), SYD.lat, SYD.lon);
  assert.ok(syd.elevation > 75, `Sydney noon=${syd.elevation}`);
  const night = solarPosition(new Date('2026-12-17T18:00:00Z'), GZ.lat, GZ.lon);
  assert.ok(night.elevation < -20, `Guangzhou night=${night.elevation}`);
  const ev = solarEvents(new Date(Date.UTC(2026, 11, 17)), GZ.lat, GZ.lon, GZ.off, GZ.zone);
  const srEl = solarPosition(ev.sunrise, GZ.lat, GZ.lon).elevation;
  const ssEl = solarPosition(ev.sunset, GZ.lat, GZ.lon).elevation;
  assert.ok(srEl > -2 && srEl < 0.6, `sunrise elevation=${srEl}`);
  assert.ok(ssEl > -2 && ssEl < 0.6, `sunset elevation=${ssEl}`);
});

console.log(`\n${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);