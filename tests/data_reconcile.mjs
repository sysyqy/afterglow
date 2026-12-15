/**
 * Bug 5 数据精度对账：广州塔 23.1065, 113.3245 真实预报。
 *
 * 直接打 Open-Meteo，打印原始时间字符串与命中索引，
 * 核对有没有 UTC/本地时区错位、单位漏换算、字段解析回退。
 */
import { solarPosition } from '../web/js/core/astro.js';

const LAT = 23.1065;
const LON = 113.3245;
// 与 web/js/services/weather.js 的 MODELS 保持一致
const MODELS = ['ecmwf_ifs025', 'icon_seamless', 'gfs_seamless'];
const HOURLY = [
  'cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high',
  'visibility', 'relative_humidity_2m', 'relative_humidity_700hPa',
  'precipitation', 'surface_pressure', 'temperature_2m', 'wind_speed_10m',
  'weather_code',
];

const out = [];
const p = (s = '') => out.push(s);

p('='.repeat(88));
p('Bug 5 数据精度对账 · 广州塔 23.1065, 113.3245');
p('='.repeat(88));

// ============ 1. 真实请求 Open-Meteo ============
p();
p('=== 1. Open-Meteo 原始返回 ===');
const url = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}`
  + `&hourly=${HOURLY.join(',')}&models=${MODELS.join(',')}`
  + '&timezone=auto&forecast_days=3';

let data;
try {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  data = await resp.json();
  p(`  请求 URL: ${url.slice(0, 120)}...`);
  p(`  timezone 字段: ${data.timezone}  utc_offset_seconds: ${data.utc_offset_seconds}`);
  p(`  elevation: ${data.elevation} m`);
  p(`  hourly.time 前 3 个: ${JSON.stringify(data.hourly.time.slice(0, 3))}`);
  p(`  hourly.time 最后 1 个: ${JSON.stringify(data.hourly.time.slice(-1))}`);
  p(`  时间数组长度: ${data.hourly.time.length}`);
} catch (e) {
  p(`  !! 请求失败: ${e.message}`);
  console.log(out.join('\n'));
  process.exit(1);
}

// ============ 2. 字段名是否真实命中 ============
p();
p('=== 2. 三模型字段解析核查 ===');
const keys = Object.keys(data.hourly);
p(`  返回的 hourly 键（共 ${keys.length} 个）:`);
const modelFields = {};
for (const m of MODELS) {
  const hits = HOURLY.filter((h) => keys.includes(`${h}_${m}`));
  const misses = HOURLY.filter((h) => !keys.includes(`${h}_${m}`));
  modelFields[m] = hits;
  p(`    ${m.padEnd(6)} 命中 ${hits.length}/${HOURLY.length}` + (misses.length ? `  缺: ${misses.join(',')}` : '  ✓'));
  // 非空检查
  const nullFields = hits.filter((h) => {
    const arr = data.hourly[`${h}_${m}`];
    return arr.some((v) => v === null || v === undefined);
  });
  if (nullFields.length) p(`      含 null 的字段: ${nullFields.join(',')}`);
}

// ============ 3. 时区对账 ============
p();
p('=== 3. 时区对账（关键）===');
const tzOffsetH = data.utc_offset_seconds / 3600;
p(`  Open-Meteo timezone=auto → ${data.timezone}（UTC${tzOffsetH >= 0 ? '+' : ''}${tzOffsetH}）`);
p(`  hourly.time 是当地时间字符串（无 Z 后缀）`);

// 找今天日落时刻
const today = data.hourly.time[0].slice(0, 10);
p(`  今天日期（当地）: ${today}`);

// 从当地正午开始往后扫，找高度角由正转负的时刻（真正的日落）。
// 从午夜开始扫会立刻命中"高度角为负"，那不是日落。
let sunset = null;
let prev = null;
for (let s = 0; s < 43200; s += 60) {
  const t = new Date(`${today}T12:00:00+${String(tzOffsetH).padStart(2, '0')}:00`);
  t.setSeconds(t.getSeconds() + s);
  const pos = solarPosition(t, LAT, LON);
  if (prev !== null && prev.elevation >= 0 && pos.elevation < 0) {
    sunset = { t, pos };
    break;
  }
  prev = pos;
}
if (!sunset) {
  p('  !! 找不到日落时刻');
} else {
  p(`  日落时刻（astro.js 算出）: ${sunset.t.toISOString()}  高度角 ${sunset.pos.elevation.toFixed(3)}°`);
  const sunsetLocal = new Date(sunset.t.getTime() + tzOffsetH * 3600e3);
  p(`  换算成当地: ${sunsetLocal.toISOString().slice(11, 16)}（UTC${tzOffsetH >= 0 ? '+' : ''}${tzOffsetH}）`);
  const sunsetHourLocal = sunsetLocal.getUTCHours();

  // 命中索引
  const idx = data.hourly.time.findIndex((s) => s.startsWith(`${today}T${String(sunsetHourLocal).padStart(2, '0')}`));
  p(`  命中 hourly.time[${idx}] = ${data.hourly.time[idx]}`);

  if (idx < 0) {
    p('  !! 没命中任何索引');
  } else {
    p();
    p('  该索引处的原始气象要素（三模型）:');
    const fmt = (v, w = 8) => (v === null || v === undefined ? 'null' : String(v)).padStart(w);
    p(`    ${'字段'.padEnd(26)}${MODELS.map((m) => m.padStart(9)).join('')}`);
    for (const h of HOURLY) {
      const vals = MODELS.map((m) => {
        const k = `${h}_${m}`;
        return data.hourly[k] ? fmt(data.hourly[k][idx]) : '  --';
      });
      p(`    ${h.padEnd(26)}${vals.join('')}`);
    }

    // 对比：中午同一字段（看是不是把中午当傍晚）
    const noonIdx = data.hourly.time.findIndex((s) => s.startsWith(`${today}T12`));
    p();
    p(`  对比中午 hourly.time[${noonIdx}] = ${data.hourly.time[noonIdx]} 的云量:`);
    for (const m of MODELS) {
      const k = `cloud_cover_${m}`;
      if (!data.hourly[k]) continue;
      p(`    ${m.padEnd(6)} 中午 ${fmt(data.hourly[k][noonIdx])}%  日落时 ${fmt(data.hourly[k][idx])}%`);
    }
  }
}

// ============ 4. 单位核查 ============
p();
p('=== 4. 单位核查（看 Open-Meteo 返回值的量级）===');
const idx0 = 12;
p(`  取 hourly.time[${idx0}] = ${data.hourly.time[idx0]} 的值判断量级:`);
const unitChecks = [
  ['cloud_cover', '0~100 %'],
  ['cloud_cover_low', '0~100 %'],
  ['relative_humidity_2m', '0~100 %'],
  ['precipitation', 'mm'],
  ['visibility', 'm（默认）'],
  ['wind_speed_10m', 'km/h（默认）'],
  ['surface_pressure', 'hPa'],
  ['temperature_2m', '°C'],
];
for (const [f, unit] of unitChecks) {
  const k = `${f}_${MODELS[0]}`;
  if (!data.hourly[k]) { p(`    ${f.padEnd(26)} 该模型无此字段`); continue; }
  const v = data.hourly[k][idx0];
  p(`    ${f.padEnd(26)} = ${String(v).padStart(10)}   期望单位: ${unit}`);
}

// 索引命中逻辑：代码里怎么把"日落时刻"变成 hourly 下标？
p();
p('  代码侧的索引命中方式（weather.js 的 valueAt / slots.js）：');
p('    见 data-auditor 子代理的核查报告');

// ============ 5. 代码里的期望单位 ============
p();
p('=== 5. 代码侧期望单位（从源码 grep）===');
p('  （由子代理 data-auditor 详细核查，这里只看 weather.js 的请求参数）');

console.log(out.join('\n'));
