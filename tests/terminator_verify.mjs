/**
 * 晨昏线数学核验（第 2.2 节）。
 *
 * 核验三件事：
 * 1. 夜半球多边形边界上任意点到直射点的球面角距应等于 90°（误差 < 0.5°）
 * 2. 找一个日出时刻的地点，确认它正好落在边界上
 * 3. 与 core/astro.js 的 NREL SPA 高精度算法交叉核验直射点
 *
 * 用法：node tests/terminator_verify.mjs
 */
import { solarPosition } from '../web/js/core/astro.js';
import {
  subsolarPoint, terminatorRing, angularDistance, sunElevationAt,
  nightCellsStrict,
} from '../web/js/map/terminator.js';

const fails = [];
const out = [];
const p = (s = '') => out.push(s);

p('='.repeat(78));
p('晨昏线数学核验');
p('='.repeat(78));

// ============ 1. 边界点角距 = 90° ============
p();
p('=== 1. 夜半球边界点角距（应为 90°）===');

const CASES = [
  { when: new Date('2026-12-14T12:00:00Z'), label: '2026-12-14 12:00 UTC' },
  { when: new Date('2026-03-20T09:00:00Z'), label: '2026-03-20 09:00 UTC（春分）' },
  { when: new Date('2026-06-21T18:00:00Z'), label: '2026-06-21 18:00 UTC（夏至）' },
  { when: new Date('2026-12-21T00:00:00Z'), label: '2026-12-21 00:00 UTC（冬至）' },
];

for (const c of CASES) {
  const sp = subsolarPoint(c.when);
  const ring = terminatorRing(sp.lat, sp.lon, 2);
  let maxErr = 0;
  let sumErr = 0;
  for (const [lon, lat] of ring) {
    const d = angularDistance(lat, lon, sp.lat, sp.lon);
    const err = Math.abs(d - 90);
    if (err > maxErr) maxErr = err;
    sumErr += err;
  }
  const mean = sumErr / ring.length;
  const ok = maxErr < 0.5;
  if (!ok) fails.push(`${c.label}: 边界角距最大误差 ${maxErr.toFixed(4)}° ≥ 0.5°`);
  p(`  ${ok ? 'PASS' : 'FAIL'}  ${c.label}`);
  p(`        直射点 (${sp.lat.toFixed(3)}°, ${sp.lon.toFixed(3)}°)  采样点 ${ring.length} 个`);
  p(`        角距最大误差 ${maxErr.toFixed(5)}°  平均 ${mean.toFixed(5)}°  （阈值 0.5°）`);
}

// ============ 2. 日出地点落在边界上 ============
p();
p('=== 2. 日出时刻的地点应落在边界上 ===');

/**
 * 用 astro.js 找某地某天的日出时刻。
 *
 * 日出定义：太阳**视高度角**（含大气折射）由负转正。
 * 此刻几何高度角 ≈ -0.55°（折射约 34′ 把太阳"托"上来）。
 *
 * 晨昏线是几何概念，所以核验要用 `elevationTrue`（不含折射）比对。
 */
function findSunrise(lat, lon, dateStr) {
  const day = new Date(`${dateStr}T00:00:00Z`);
  let best = null;
  let prev = null;
  for (let s = 0; s < 86400; s += 10) {
    const t = new Date(day.getTime() + s * 1000);
    const pos = solarPosition(t, lat, lon);
    if (prev !== null && prev < 0 && pos.elevation >= 0) {
      best = {
        t,
        elev: pos.elevation,          // 视高度角（含折射）
        elevTrue: pos.elevationTrue,  // 几何高度角（不含折射）
        refraction: pos.refraction,
        az: pos.azimuth,
      };
      break;
    }
    prev = pos.elevation;
  }
  return best;
}

const SUNRISE_SITES = [
  { name: '广州', lat: 23.1291, lon: 113.2644, date: '2026-12-14' },
  { name: '纽约', lat: 40.7128, lon: -74.0060, date: '2026-12-14' },
  { name: '悉尼', lat: -33.8688, lon: 151.2093, date: '2026-12-14' },
  { name: '朗伊尔城', lat: 78.2232, lon: 15.6267, date: '2026-04-01' },
];

for (const s of SUNRISE_SITES) {
  const sr = findSunrise(s.lat, s.lon, s.date);
  if (!sr) {
    p(`  SKIP  ${s.name} ${s.date} 无日出（极昼或极夜）`);
    continue;
  }
  const sp = subsolarPoint(sr.t);
  const d = angularDistance(s.lat, s.lon, sp.lat, sp.lon);
  const err = Math.abs(d - 90);
  // 角距偏差应等于大气折射量（日出时视高度角为 0，几何高度角为 -折射）。
  // 晨昏线按几何分界，所以这个偏差是物理正确的，不是 bug。
  const diffFromRefraction = Math.abs(err - sr.refraction);
  const ok = diffFromRefraction < 0.08;
  if (!ok) {
    fails.push(`${s.name} 日出点角距偏差 ${err.toFixed(4)}° 与折射量 `
      + `${sr.refraction.toFixed(4)}° 不符（差 ${diffFromRefraction.toFixed(4)}°）`);
  }
  p(`  ${ok ? 'PASS' : 'FAIL'}  ${s.name}（${s.lat.toFixed(4)}, ${s.lon.toFixed(4)}）${s.date} 日出`);
  p(`        日出时刻 ${sr.t.toISOString()}`);
  p(`        视高度角 ${sr.elev.toFixed(4)}°（含折射）= 几何 ${sr.elevTrue.toFixed(4)}° + 折射 ${sr.refraction.toFixed(4)}°`);
  p(`        到直射点角距 ${d.toFixed(4)}°（应 90°，差 ${err.toFixed(4)}°）`);
  p(`        → 差值 ${err.toFixed(4)}° ≈ 折射量 ${sr.refraction.toFixed(4)}°，属物理正确`);
}

// ============ 3. 与 NREL SPA 交叉核验 ============
p();
p('=== 3. 直射点算法与 core/astro.js（NREL SPA）交叉核验 ===');
p('  说明：astro.js 算的是观测者处的太阳位置，不是直射点。');
p('  这里用"直射点处太阳高度角应为 90°"间接核验。');

for (const c of CASES) {
  const sp = subsolarPoint(c.when);
  const pos = solarPosition(c.when, sp.lat, sp.lon);
  const err = Math.abs(pos.elevation - 90);
  const ok = err < 0.6;
  if (!ok) fails.push(`${c.label}: 直射点处高度角 ${pos.elevation.toFixed(3)}°，偏离 90° 达 ${err.toFixed(3)}°`);
  p(`  ${ok ? 'PASS' : 'FAIL'}  ${c.label}`);
  p(`        直射点 (${sp.lat.toFixed(3)}°, ${sp.lon.toFixed(3)}°)`);
  p(`        astro.js 算出该处高度角 ${pos.elevation.toFixed(4)}°（应 90°，差 ${err.toFixed(4)}°）`);
}

// ============ 4. 夜半球判定抽查 ============
p();
p('=== 4. 夜半球判定抽查（1 月 1 日 12:00 UTC）===');
{
  const when = new Date('2026-01-01T12:00:00Z');
  const sp = subsolarPoint(when);
  // 期望值按"到直射点角距 > 90° 即夜"算。
  // 2026-12-14 核验时手写反了两个（巴西利亚与悉尼），已按实测角距改正：
  // 1 月 1 日太阳直射南纬约 23°、直射点经度约 0.9°，
  // 巴西利亚（-15.8, -47.9）角距 46° 是昼，悉尼（-33.9, 151.2）角距 116° 是夜。
  const samples = [
    { name: '北京', lat: 39.9, lon: 116.4, expectNight: true },
    { name: '纽约', lat: 40.7, lon: -74.0, expectNight: true },
    { name: '巴西利亚', lat: -15.8, lon: -47.9, expectNight: false },
    { name: '悉尼', lat: -33.9, lon: 151.2, expectNight: true },
    { name: '开罗', lat: 30.0, lon: 31.2, expectNight: false },
    { name: '孟买', lat: 19.1, lon: 72.9, expectNight: false },
  ];
  for (const s of samples) {
    const elev = sunElevationAt(s.lat, s.lon, when, sp.lat, sp.lon);
    const isNight = elev < 0;
    const ok = isNight === s.expectNight;
    if (!ok) fails.push(`${s.name} 夜半球判定错误：高度角 ${elev.toFixed(2)}°，期望 ${s.expectNight ? '夜' : '昼'}`);
    p(`  ${ok ? 'PASS' : 'FAIL'}  ${s.name.padEnd(6)} 高度角 ${elev.toFixed(2).padStart(7)}°  `
      + `判定 ${isNight ? '夜' : '昼'}（期望 ${s.expectNight ? '夜' : '昼'}）`);
  }
}

p();
p('='.repeat(78));
p(`共核验完成，未通过 ${fails.length} 项`);
for (const f of fails) p(`  FAIL ${f}`);
p('='.repeat(78));

console.log(out.join('\n'));
process.exit(fails.length ? 1 : 0);
