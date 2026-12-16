/**
 * Stage 2 双端同源对拍（Node 侧，全链路）。
 *
 * 覆盖 astro + optics + raymarch + scoring（consensus + diagnosis）。
 * 读同一份 tests/fixtures/physics_vectors.json，输出规范化 JSON 供 Python 侧比对。
 *
 * 用法：node tests/parity/run_js.mjs  <输出路径>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const imp = (p) => import(`file://${path.join(ROOT, p).replace(/\\/g, '/')}`);

const astro = await imp('web/js/core/astro.js');
const optics = await imp('web/js/core/optics.js');
const rm = await imp('web/js/core/raymarch.js');
const sc = await imp('web/js/core/scoring.js');

const fixture = JSON.parse(
  readFileSync(path.join(ROOT, 'tests/fixtures/physics_vectors.json'), 'utf-8'),
);

const out = {
  engine: 'js',
  node: process.version,
  astro: {},
  optics: {},
  heightRefs: [],
  segmentCases: [],
  scenarios: [],
  consensus: [],
};

// ================= astro =================
/** 太阳位置对拍点：NREL SPA 官方测试向量 + 实测城市。 */
const ASTRO_POINTS = [
  { name: 'NREL-SPA-2003-10-17', iso: '2003-10-17T19:30:30Z', lat: 39.742476, lon: -105.1786, elevM: 1830.14 },
  { name: '广州塔-日落', iso: '2026-12-13T09:43:33Z', lat: 23.1065, lon: 113.3245, elevM: 0 },
  { name: '纽约-日落', iso: '2026-12-13T21:29:59Z', lat: 40.7128, lon: -74.0060, elevM: 0 },
  { name: '朗伊尔城-极夜', iso: '2026-12-13T12:00:00Z', lat: 78.2232, lon: 15.6267, elevM: 0 },
];
out.astro.positions = ASTRO_POINTS.map((p) => {
  const pos = astro.solarPosition(new Date(p.iso), p.lat, p.lon, { elevationM: p.elevM });
  return {
    name: p.name,
    elevation: pos.elevation,
    azimuth: pos.azimuth,
    zenith: pos.zenith,
    declination: pos.declination,
    hourAngle: pos.hourAngle,
    refraction: pos.refraction,
  };
});

/** 晨昏事件对拍：广州（UTC+8）与纽约（UTC-5）各一天。 */
const EVENT_DAYS = [
  { name: '广州-2026-12-13', lat: 23.1065, lon: 113.3245, tz: 8, y: 2026, m: 12, d: 13 },
  { name: '纽约-2026-12-13', lat: 40.7128, lon: -74.0060, tz: -5, y: 2026, m: 12, d: 13 },
  { name: '朗伊尔城-2026-12-13', lat: 78.2232, lon: 15.6267, tz: 1, y: 2026, m: 12, d: 13 },
];
out.astro.events = EVENT_DAYS.map((e) => {
  const ev = astro.solarEvents(new Date(Date.UTC(e.y, e.m - 1, e.d)), e.lat, e.lon, e.tz);
  const iso = (d) => (d ? d.toISOString() : null);
  return {
    name: e.name,
    sunrise: iso(ev.sunrise),
    sunset: iso(ev.sunset),
    solarNoon: iso(ev.solarNoon),
    civilDawn: iso(ev.civilDawn),
    civilDusk: iso(ev.civilDusk),
    astronomicalDawn: iso(ev.astronomicalDawn),
    astronomicalDusk: iso(ev.astronomicalDusk),
    blueHourStart: iso(ev.blueHourStart),
    blueHourEnd: iso(ev.blueHourEnd),
    polarDay: ev.polarDay,
    polarNight: ev.polarNight,
  };
});

// ================= optics =================
out.optics.opticalDepth = [450, 550, 650, 750].map((wl) => ({
  wl,
  rayleigh: optics.rayleighOD(wl, 1013.25),
  aerosol: optics.aerosolOD(wl, 0.2, 1.3),
  ozone: optics.ozoneOD(wl, 300),
}));
out.optics.airMass = [0, 60, 80, 89, 90].map((z) => ({
  zenithDeg: z, airMass: optics.airMass(z),
}));
out.optics.cie = [450, 550, 650].map((wl) => {
  const [x, y, z] = optics.cieXYZ(wl);
  return { wl, x, y, z };
});
out.optics.planck = [450, 550, 650].map((wl) => ({ wl, value: optics.planck(wl, 5778) }));
out.optics.spectrumToRGB = (() => {
  const sp = optics.WAVELENGTHS.map((w) => optics.planck(w));
  const c = optics.spectrumToRGB(sp);
  return { r: c.r, g: c.g, b: c.b, hex: optics.rgbToHex(c) };
})();
out.optics.earthShadow = [
  { h: 1.5, elev: -2 }, { h: 9, elev: -2 }, { h: 9, elev: -6 }, { h: 1.5, elev: 1 },
].map((c) => ({
  heightKm: c.h, sunElevDeg: c.elev,
  distanceKm: optics.earthShadowDistance(c.h, c.elev),
}));
out.optics.cloudLightColor = [
  { h: 1.5, elev: -1 }, { h: 4.5, elev: -2 }, { h: 9, elev: -4 }, { h: 9, elev: 0 },
].map((c) => {
  const col = optics.cloudLightColor(
    { pressureHpa: 1013.25, aod550: 0.15, angstrom: 1.3, ozoneDu: 300 },
    c.h, c.elev,
  );
  return { heightKm: c.h, sunElevDeg: c.elev, r: col.r, g: col.g, b: col.b, hex: optics.rgbToHex(col) };
});
out.optics.singleScattering = (() => {
  const res = optics.singleScattering(
    { pressureHpa: 1013.25, aod550: 0.15, angstrom: 1.3, ozoneDu: 300 },
    { sunElevationDeg: -2, viewZenithDeg: 85, viewAzimuthRelDeg: 0 },
  );
  return {
    litFromHeightKm: res.litFromHeightKm,
    r: res.color.r, g: res.color.g, b: res.color.b,
    hex: optics.rgbToHex(res.color),
  };
})();

// ================= raymarch =================
// 球面几何受光高度：当地太阳高度角 h' = h + d/R（地心夹角，非 sag/R）。
const HEIGHT_REFS = [
  { h: -1, d: 100, expect: 0.009836 }, { h: -1, d: 400, expect: 0.0 },
  { h: -2, d: 100, expect: 1.175764 }, { h: -2, d: 400, expect: 0.0 },
  { h: -4, d: 100, expect: 9.340628 }, { h: -4, d: 400, expect: 0.157374 },
];
for (const r of HEIGHT_REFS) {
  const got = rm.rayHeightKm(r.h, r.d);
  out.heightRefs.push({ h: r.h, d: r.d, expect: r.expect, got, err: Math.abs(got - r.expect) });
}

const SEG_CASES = [
  { name: 'below-cloud', cl: 0.9, cm: 0.9, ch: 0.9, pr: 0, z: 0.5 },
  { name: 'through-low', cl: 0.9, cm: 0, ch: 0, pr: 0, z: 2.0 },
  { name: 'through-high', cl: 0, cm: 0, ch: 0.9, pr: 0, z: 10.0 },
  { name: 'above-cloud', cl: 0.9, cm: 0.9, ch: 0.9, pr: 0, z: 13.0 },
  { name: 'underground', cl: 0, cm: 0, ch: 0, pr: 0, z: -1.0 },
  { name: 'with-precip', cl: 0.5, cm: 0.5, ch: 0.5, pr: 2.0, z: 5.0 },
  // 中云顶（7 km）降水衰减必须连续归零，不能出现跳变
  { name: 'precip-just-below-mid-top', cl: 0, cm: 0, ch: 0, pr: 2.0, z: 6.999 },
  { name: 'precip-at-mid-top', cl: 0, cm: 0, ch: 0, pr: 2.0, z: 7.0 },
];
for (const c of SEG_CASES) {
  out.segmentCases.push({
    name: c.name,
    transmittance: rm.segmentTransmittance(c.cl, c.cm, c.ch, c.pr, c.z),
  });
}

for (const s of fixture.scenarios) {
  const i = s.input;
  const entry = { id: s.id, name: s.name, expect: s.expect };
  if (i.eventTimeUtc === null) {
    entry.skipped = '极夜场景无事件时刻';
    out.scenarios.push(entry);
    continue;
  }
  const obsElev = i.observerElevationM || 0;
  const res = rm.raymarch(i.sunElevationDeg, i.points, i.horizonAlphaDeg, obsElev);
  const score = rm.raymarchScore(res, i.aod550);
  entry.raymarch = {
    transmittance: res.transmittance,
    canvasLocal: res.canvasLocal,
    occlusionLocal: res.occlusionLocal,
    isClearSky: res.isClearSky,
    blockedReason: res.blockedReason,
    blockingDistanceKm: res.blockingDistanceKm,
    horizonAlphaDeg: res.horizonAlphaDeg,
    blockType: res.blockType,
    localTransmittance: res.localTransmittance,
    observerElevationM: res.observerElevationM,
    score,
    dipDeg: rm.dipAngleDeg(obsElev),
    pressureHpa: rm.pressureAtElevationHpa(obsElev),
  };
  entry.segments = res.segments.map((x) => ({
    distanceKm: x.distanceKm, rayHeightKm: x.rayHeightKm, transmittance: x.transmittance,
  }));

  const evTime = new Date(i.eventTimeUtc);
  const mockSolar = (date) => {
    const dtMin = (date.getTime() - evTime.getTime()) / 60000;
    const rate = i.kind === 'sunrise' ? 0.22 : -0.22;
    return { elevation: 0.0 + rate * dtMin, azimuth: i.sunAzimuthDeg };
  };
  const frames = rm.buildTimeline({
    eventTime: evTime, latitude: i.latitude, longitude: i.longitude,
    utcOffsetHours: i.utcOffsetHours, points: i.points,
    horizonAlphaDeg: i.horizonAlphaDeg, aod550: i.aod550, kind: i.kind,
    stepMinutes: 3, solarPositionFn: mockSolar, observerElevationM: obsElev,
  });
  entry.timeline = {
    frameCount: frames.length,
    frames: frames.map((f) => ({
      localTime: f.localTime, sunElevationDeg: f.sunElevationDeg,
      litBaseHeightKm: f.litBaseHeightKm, dominantLayer: f.dominantLayer,
      glowColor: f.glowColor, intensity: f.intensity,
      transmittance: f.transmittance, score: f.score,
    })),
    summary: rm.summarizeTimeline(frames),
  };
  out.scenarios.push(entry);
}

// ================= consensus / diagnosis =================
/** 三模型共识对拍用例：覆盖高共识、中分歧、大分歧、缺模型、万里无云、挡光、地形。 */
const CONSENSUS_CASES = [
  {
    name: '高共识-三模型一致',
    outcomes: [
      sc.modelOutcome('ecmwf_ifs025', { score: 78, vividness: 1.8, weight: 0.45, transmittance: 0.8 }),
      sc.modelOutcome('icon_seamless', { score: 72, vividness: 1.6, weight: 0.30, transmittance: 0.75 }),
      sc.modelOutcome('gfs_seamless', { score: 70, vividness: 1.5, weight: 0.25, transmittance: 0.7 }),
    ],
    opts: {},
  },
  {
    name: '中分歧',
    outcomes: [
      sc.modelOutcome('ecmwf_ifs025', { score: 70, weight: 0.45 }),
      sc.modelOutcome('icon_seamless', { score: 58, weight: 0.30 }),
      sc.modelOutcome('gfs_seamless', { score: 50, weight: 0.25 }),
    ],
    opts: {},
  },
  {
    name: '大分歧-触发卫星云图建议',
    outcomes: [
      sc.modelOutcome('ecmwf_ifs025', { score: 78, weight: 0.45 }),
      sc.modelOutcome('icon_seamless', { score: 44, weight: 0.30 }),
      sc.modelOutcome('gfs_seamless', { score: 30, weight: 0.25 }),
    ],
    opts: {},
  },
  {
    name: '上游挡光-红光被截断',
    outcomes: [
      sc.modelOutcome('ecmwf_ifs025', {
        score: 12, weight: 0.45, transmittance: 0.12,
        blockedReason: '西侧 85~150 km 处低云高达 88%，红光在半路被云墙截断，头顶再干净也看不到',
      }),
      sc.modelOutcome('icon_seamless', { score: 18, weight: 0.30, transmittance: 0.2 }),
      sc.modelOutcome('gfs_seamless', { score: 10, weight: 0.25, transmittance: 0.15 }),
    ],
    opts: {},
  },
  {
    name: '本地阴天-不得报成上游挡光',
    outcomes: [
      sc.modelOutcome('ecmwf_ifs025', {
        score: 8, weight: 0.45, transmittance: 0.01,
        blockedReason: '头顶 85 km 内低云达 95%，本地阴天挡视线，这是本地云层过厚，不是远方云墙',
      }),
      sc.modelOutcome('icon_seamless', { score: 10, weight: 0.30, transmittance: 0.02 }),
      sc.modelOutcome('gfs_seamless', { score: 6, weight: 0.25, transmittance: 0.01 }),
    ],
    opts: {},
  },
  {
    name: '万里无云-得分压到15',
    outcomes: [
      sc.modelOutcome('ecmwf_ifs025', { score: 62, weight: 0.45, isClearSky: true }),
      sc.modelOutcome('icon_seamless', { score: 58, weight: 0.30, isClearSky: true }),
      sc.modelOutcome('gfs_seamless', { score: 55, weight: 0.25, isClearSky: true }),
    ],
    opts: {},
  },
  {
    name: '缺一个模型-权重归一化',
    outcomes: [
      sc.modelOutcome('ecmwf_ifs025', { score: 70, weight: 0.45 }),
      sc.modelOutcome('icon_seamless', { error: '超时', weight: 0.30 }),
      sc.modelOutcome('gfs_seamless', { score: 60, weight: 0.25 }),
    ],
    opts: {},
  },
  {
    name: '地形遮挡3度-必须出文案',
    outcomes: [
      sc.modelOutcome('ecmwf_ifs025', { score: 66, weight: 0.45 }),
      sc.modelOutcome('icon_seamless', { score: 64, weight: 0.30 }),
      sc.modelOutcome('gfs_seamless', { score: 65, weight: 0.25 }),
    ],
    opts: {
      terrainAlphaDeg: 3.0, terrainDistanceKm: 17.0,
      sunriseAdvanceMin: sc.sunriseAdvanceMinutes(3.0, 30.5728, 242.8),
    },
  },
  {
    name: '雾霾预警',
    outcomes: [
      sc.modelOutcome('ecmwf_ifs025', { score: 48, weight: 0.45 }),
      sc.modelOutcome('icon_seamless', { score: 46, weight: 0.30 }),
      sc.modelOutcome('gfs_seamless', { score: 44, weight: 0.25 }),
    ],
    opts: { gfsVisibilityM: 2500, fogRisk: true },
  },
  {
    name: '全模型缺失',
    outcomes: [
      sc.modelOutcome('ecmwf_ifs025', { error: '超时', weight: 0.45 }),
      sc.modelOutcome('icon_seamless', { error: '超时', weight: 0.30 }),
      sc.modelOutcome('gfs_seamless', { error: '超时', weight: 0.25 }),
    ],
    opts: {},
  },
];

for (const c of CONSENSUS_CASES) {
  const res = sc.buildConsensus(c.outcomes, c.opts);
  out.consensus.push({
    name: c.name,
    score: res.score,
    vividness: res.vividness,
    confidence: res.confidence,
    spreadPoints: res.spreadPoints,
    stdPoints: res.stdPoints,
    isClearSky: res.isClearSky,
    skyType: res.skyType,
    verdict: res.verdict,
    diagnosis: res.diagnosis,
  });
}

out.elevation = [0, 100, 1000, 2000, 3650].map((e) => ({
  elevationM: e,
  dipDeg: rm.dipAngleDeg(e),
  pressureHpa: rm.pressureAtElevationHpa(e),
}));

out.sunriseAdvance = [
  { alpha: 3.0, lat: 30.5728, az: 242.8 },
  { alpha: 1.0, lat: 23.1065, az: 245.152 },
  { alpha: 0.0, lat: 23.1065, az: 245.152 },
  { alpha: 2.0, lat: 60.0, az: 270.0 },
].map((c) => ({
  alpha: c.alpha, lat: c.lat, az: c.az,
  minutes: sc.sunriseAdvanceMinutes(c.alpha, c.lat, c.az),
}));

const outPath = process.argv[2];
writeFileSync(outPath, JSON.stringify(out, null, 2), 'utf-8');

console.log(`JS 侧完成：astro ${out.astro.positions.length} 点 / ${out.astro.events.length} 日，`
  + `optics ${out.optics.opticalDepth.length}+${out.optics.cloudLightColor.length} 项，`
  + `raymarch ${out.scenarios.length} 场景，consensus ${out.consensus.length} 用例`);
console.log(`写出 ${outPath}`);
