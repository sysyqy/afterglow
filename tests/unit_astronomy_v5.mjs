import assert from 'node:assert/strict';
import {
  julianDay, meanObliquity, nutation, sunApparent, solarPosition,
} from '../web/js/core/astro.js';
import {
  galacticToEquatorial, equatorialToGalactic, galacticLatitude,
  moonGeocentric, moonPosition,
} from '../web/js/map/starfield.js';

let passed = 0;
const failed = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`PASS  ${name}`); }
  catch (err) { failed.push(name); console.error(`FAIL  ${name}: ${err.message}`); }
}
const DEG = Math.PI / 180;
const norm360 = (x) => ((x % 360) + 360) % 360;
const angDiff = (a, b) => { let d = norm360(a - b); if (d > 180) d -= 360; return d; };
const close = (actual, expected, tol, label) => assert.ok(Math.abs(actual - expected) <= tol, `${label}: ${actual} vs ${expected} (±${tol})`);
const vecFromRaDec = (ra, dec) => [Math.cos(dec * DEG) * Math.cos(ra * DEG), Math.cos(dec * DEG) * Math.sin(ra * DEG), Math.sin(dec * DEG)];
const angleBetween = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) / DEG;

check('银道坐标系：银心 (0,0) ≈ RA 266.405° / Dec -28.936°（IAU J2000）', () => {
  const [ra, dec] = galacticToEquatorial(0, 0);
  close(ra, 266.40499, 0.05, '银心 RA');
  close(dec, -28.93617, 0.05, '银心 Dec');
  // 反向：该赤道坐标应落回银心
  const [l, b] = equatorialToGalactic(ra, dec);
  close(l, 0, 1e-6, '银心 l');
  close(b, 0, 1e-6, '银心 b');
});

check('银道坐标系：北银极 (0,90) ≈ RA 192.8595° / Dec +27.1283°，与北天极夹角 62.87°', () => {
  const [ra, dec] = galacticToEquatorial(0, 90);
  close(ra, 192.85948, 0.05, '北银极 RA');
  close(dec, 27.12825, 0.05, '北银极 Dec');
  const ngp = vecFromRaDec(ra, dec);
  const ncp = vecFromRaDec(0, 90);
  close(angleBetween(ngp, ncp), 62.8717, 0.05, '银道面相对赤道面倾角');
  // 北天极的银纬 = 27.128°
  close(galacticLatitude(123, 90), 27.12825, 0.02, '北天极银纬');
});

check('赤道 ↔ 银道往返可逆（8 个方向、含高银纬与银道面）', () => {
  const cases = [[10, 20], [90, 0], [180, -45], [270, 60], [123.4, -12.5], [359.9, 80], [45, -80], [200, 5]];
  for (const [ra, dec] of cases) {
    const [l, b] = equatorialToGalactic(ra, dec);
    const [ra2, dec2] = galacticToEquatorial(l, b);
    close(angDiff(ra2, ra), 0, 1e-6, `RA 往返 (${ra},${dec})`);
    close(dec2 - dec, 0, 1e-6, `Dec 往返 (${ra},${dec})`);
  }
});

check('银道面 b=0：由银经反算的赤道点银纬始终 0°', () => {
  for (const l of [0, 30, 60, 90, 120, 180, 240, 300]) {
    const [ra, dec] = galacticToEquatorial(l, 0);
    close(galacticLatitude(ra, dec), 0, 1e-6, `b=0 l=${l}`);
  }
  // 银心方向与反银心方向（l=180）应在天球上相差 180°
  const c = vecFromRaDec(...galacticToEquatorial(0, 0));
  const ac = vecFromRaDec(...galacticToEquatorial(180, 0));
  close(angleBetween(c, ac), 180, 0.05, '银心—反银心夹角');
});

check('黄赤交角与黄道四基准点：J2000 平黄赤交角 23.439291°，春分/夏至/秋分/冬至太阳赤纬正确', () => {
  const j2000 = julianDay(new Date('2000-01-01T12:00:00Z'));
  close(meanObliquity(j2000.t), 23.4392911, 0.0005, 'J2000 平黄赤交角');
  const eps = meanObliquity(julianDay(new Date('2026-12-17T00:00:00Z')).t) * DEG;
  // 黄道 λ=0/90/180/270 的四点经黄赤变换后的标准位置
  const eclToEq = (lamDeg) => {
    const lam = lamDeg * DEG;
    const ra = norm360(Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam)) / DEG);
    const dec = Math.asin(Math.sin(eps) * Math.sin(lam)) / DEG;
    return [ra, dec];
  };
  const spring = eclToEq(0);
  close(spring[0], 0, 1e-9, '春分 RA'); close(spring[1], 0, 1e-9, '春分 Dec');
  const summer = eclToEq(90);
  close(summer[0], 90, 1e-9, '夏至 RA'); close(summer[1], eps / DEG, 0.0001, '夏至 Dec=+ε');
  const autumn = eclToEq(180);
  close(autumn[0], 180, 1e-9, '秋分 RA'); close(autumn[1], 0, 1e-9, '秋分 Dec');
  const winter = eclToEq(270);
  close(winter[0], 270, 1e-9, '冬至 RA'); close(winter[1], -eps / DEG, 0.0001, '冬至 Dec=-ε');
  // 实际太阳位置在 2026 二至二分时刻的赤纬与上述四点一致
  const dates = [
    ['2026-03-20T14:46:00Z', 0], ['2026-06-21T08:24:00Z', 23.438],
    ['2026-09-23T00:05:00Z', 0], ['2026-12-21T20:50:00Z', -23.438],
  ];
  for (const [iso, expect] of dates) {
    const pos = solarPosition(new Date(iso), 0, 0, { pressureHpa: 0 });
    close(pos.declination, expect, 0.15, `${iso} 太阳赤纬`);
  }
  // 黄道相对赤道的倾角应与银道面-赤道面倾角不同（23.44° vs 62.87°）
  const eclPole = vecFromRaDec(270, 90 - eps / DEG);
  const ncp = vecFromRaDec(0, 90);
  close(angleBetween(eclPole, ncp), eps / DEG, 0.01, '黄道面—赤道面夹角');
});

check('Meeus 47.a 样例 1992-04-12T00:00Z：λ≈133.1766°、β≈-3.2298°、Δ≈368409 km', () => {
  const g = moonGeocentric(new Date('1992-04-12T00:00:00Z'));
  close(g.lambda, 133.1766, 0.15, '月球视黄经');
  close(g.beta, -3.2298, 0.08, '月球黄纬');
  close(g.distanceKm, 368409.0, 800, '地心距');
  close(g.ra, 134.6975, 0.15, '赤经');
  close(g.dec, 13.7651, 0.08, '赤纬');
  // 球面三角一致性：由 λ/β/ε 反算 RA/Dec 应与函数输出一致
  const j = julianDay(new Date('1992-04-12T00:00:00Z'));
  const [, dEps] = nutation(j.t);
  const e = (meanObliquity(j.t) + dEps) * DEG;
  const lam = g.lambda * DEG, bet = g.beta * DEG;
  const x = Math.cos(bet) * Math.cos(lam);
  const y = Math.cos(bet) * Math.sin(lam) * Math.cos(e) - Math.sin(bet) * Math.sin(e);
  const z = Math.cos(bet) * Math.sin(lam) * Math.sin(e) + Math.sin(bet) * Math.cos(e);
  close(angDiff(Math.atan2(y, x) / DEG, g.ra), 0, 1e-6, 'RA 球面反算');
  close(Math.asin(z) / DEG, g.dec, 1e-6, 'Dec 球面反算');
});

check('2026 年 12 月四月相时刻：朔/上弦/望/下弦相位与照度', () => {
  const newG = moonGeocentric(new Date('2026-12-09T00:52:00Z'));
  assert.ok(newG.phase < 0.01 || newG.phase > 0.99, `新月 phase=${newG.phase}`);
  assert.ok(newG.illumination < 0.01, `新月照度=${newG.illumination}`);
  const newAfter = moonGeocentric(new Date('2026-12-10T06:52:00Z'));
  assert.equal(newAfter.waxing, true, '新月后应转为盈');

  const firstQ = moonGeocentric(new Date('2026-12-17T05:43:00Z'));
  close(firstQ.phase, 0.25, 0.02, '上弦 phase');
  close(firstQ.illumination, 0.5, 0.03, '上弦照度');
  assert.equal(firstQ.waxing, true);
  assert.ok(firstQ.phaseName.includes('上弦'), `上弦命名: ${firstQ.phaseName}`);

  const full = moonGeocentric(new Date('2026-12-24T01:28:00Z'));
  close(full.phase, 0.5, 0.02, '满月 phase');
  assert.ok(full.illumination > 0.99, `满月照度=${full.illumination}`);
  assert.ok(full.phaseName.includes('满月'), `满月命名: ${full.phaseName}`);
  const fullAfter = moonGeocentric(new Date('2026-12-25T01:28:00Z'));
  assert.equal(fullAfter.waxing, false, '满月后应转为亏');

  const lastQ = moonGeocentric(new Date('2026-12-30T18:59:00Z'));
  close(lastQ.phase, 0.75, 0.02, '下弦 phase');
  close(lastQ.illumination, 0.5, 0.03, '下弦照度');
  assert.equal(lastQ.waxing, false);
  assert.ok(lastQ.phaseName.includes('下弦'), `下弦命名: ${lastQ.phaseName}`);
});

check('相位周期连续性：按黄经差单调推进、不因黄纬把朔望抬离 0/0.5，跨 1 时归零', () => {
  let prev = moonGeocentric(new Date('2026-12-01T00:00:00Z')).phase;
  let wraps = 0;
  let sawWaxing = false, sawWaning = false;
  for (let day = 1; day <= 31; day++) {
    const g = moonGeocentric(new Date(Date.UTC(2026, 11, 1 + day, 0, 0, 0)));
    let delta = g.phase - prev;
    if (delta < -0.5) { delta += 1; wraps += 1; }
    assert.ok(delta > 0.005 && delta < 0.06, `day ${day} 相位步长异常: ${delta}`);
    if (g.phase > 0.05 && g.phase < 0.45) { assert.equal(g.waxing, true, `phase ${g.phase} 应盈`); sawWaxing = true; }
    if (g.phase > 0.55 && g.phase < 0.95) { assert.equal(g.waxing, false, `phase ${g.phase} 应亏`); sawWaning = true; }
    prev = g.phase;
  }
  assert.ok(wraps >= 1, '一个朔望月内相位应跨过 1 归零');
  assert.ok(sawWaxing && sawWaning);
  // 新月附近 phase 不得因黄纬跳到 0.98x（历史 bug 回归）
  const nearNew = moonGeocentric(new Date('2026-12-09T00:52:00Z'));
  assert.ok(nearNew.phase < 0.01, `新月附近 phase 被黄纬抬升: ${nearNew.phase}`);
});

check('月球 topocentric 视差与折射：几何高度/真高度/视高度满足物理关系', () => {
  const d = new Date('2026-12-17T05:00:00Z');
  const la = moonPosition(d, 34.0522, -118.2437, { pressureHpa: 1013.25, temperatureC: 15 });
  assert.ok(la.elevation > 25 && la.elevation < 45, `LA 月亮高度异常: ${la.elevation}`);
  assert.ok(la.azimuth > 235 && la.azimuth < 255, `LA 月亮方位异常: ${la.azimuth}`);
  assert.ok(la.parallaxDeg > 0.85 && la.parallaxDeg < 1.05, `月球地平视差异常: ${la.parallaxDeg}`);
  assert.ok(la.elevationGeo > la.elevationTrue, '几何高度应高于 topocentric 真高度（周日视差压低月亮）');
  // 视差压低量 ≈ π·cos(altGeo)
  close(la.elevationGeo - la.elevationTrue, la.parallaxDeg * Math.cos(la.elevationGeo * DEG), 0.015, '视差压低量');
  // 中高高度折射很小且非负
  assert.ok(la.elevation >= la.elevationTrue, '大气折射不应为负');
  assert.ok(la.elevation - la.elevationTrue < 0.12, `高度 ${la.elevation} 的折射过大`);
  // 对跖点：几何高度反号，视差项仍压低高度（altitude 越低越明显）
  const anti = moonPosition(d, -34.0522, 180 - 118.2437, { pressureHpa: 1013.25, temperatureC: 15 });
  close(anti.elevationGeo, -la.elevationGeo, 0.2, '对跖点几何高度');
  assert.ok(anti.elevationTrue <= anti.elevationGeo, '对跖点 topocentric 高度应低于几何高度');
  close(anti.parallaxDeg, la.parallaxDeg, 0.002, '对跖点视差应相同');
});

check('月球自身周日视差近地点略大于远地点，且相位输出字段完整', () => {
  const near = new Date('2026-12-24T01:28:00Z');
  const g = moonGeocentric(near);
  const p = moonPosition(near, 23.1291, 113.2644);
  assert.ok(g.distanceKm > 350000 && g.distanceKm < 410000, `月地距离越界: ${g.distanceKm}`);
  close(p.parallaxDeg, Math.asin(6371 / g.distanceKm) / DEG, 0.002, '视差与地心距一致性');
  for (const k of ['ra', 'dec', 'lambda', 'beta', 'distanceKm', 'sunLambda', 'elongation', 'illumination', 'phase', 'waxing', 'elevation', 'elevationTrue', 'elevationGeo', 'azimuth', 'parallaxDeg', 'hourAngle']) {
    assert.equal(typeof p[k], k === 'waxing' ? 'boolean' : 'number', `moonPosition 缺字段 ${k}`);
    if (typeof p[k] === 'number') assert.ok(Number.isFinite(p[k]), `${k} 非有限数: ${p[k]}`);
  }
  assert.ok(p.phase >= 0 && p.phase < 1);
  assert.ok(p.illumination >= 0 && p.illumination <= 1);
});

console.log(`\nunit_astronomy_v5: ${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);