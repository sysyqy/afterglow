import assert from 'node:assert/strict';
import {
  buildAssessment, evaluateDataConfidence, modelOutcome,
} from '../web/js/core/scoring.js';

let passed = 0;
const cases = [];
function check(name, fn) {
  try { fn(); passed += 1; cases.push(`PASS  ${name}`); }
  catch (err) { cases.push(`FAIL  ${name}: ${err.message}`); process.exitCode = 1; }
}

check('数据完整 + 正常云画布为高可信度', () => {
  const c = evaluateDataConfidence({ cloudCoverage: 1, missingPoints: 0, aodSource: 'cams', terrainAvailable: true, isBackup: false, leadHours: 6 });
  assert.equal(c.level, 'high');
  assert.equal(c.score, 100);
  assert.equal(c.reasons.length, 0);
});

check('气溶胶缺测降为中等并给出原因', () => {
  const c = evaluateDataConfidence({ aodSource: 'fallback', leadHours: 6 });
  assert.equal(c.level, 'medium');
  assert.ok(c.reasons.some((r) => r.includes('气溶胶')));
});

check('备用数据源降为中等且原因明确', () => {
  const c = evaluateDataConfidence({ isBackup: true, leadHours: 6 });
  assert.equal(c.level, 'medium');
  assert.ok(c.reasons.some((r) => r.includes('备用 GFS')));
});

check('备用 + AOD 缺测 + 远时效降为数据有限', () => {
  const c = evaluateDataConfidence({ isBackup: true, aodSource: 'fallback', leadHours: 48 });
  assert.equal(c.level, 'low');
  assert.ok(c.score < 70);
});

check('光路点缺测按满云保守估计并降级', () => {
  const c = evaluateDataConfidence({ cloudCoverage: 0.7, missingPoints: 3, aodSource: 'cams', leadHours: 6 });
  assert.equal(c.level, 'low');
  assert.ok(c.reasons.some((r) => r.includes('3 个光路点')));
});

const baseOutcome = modelOutcome('ecmwf_ifs025', {
  score: 82, transmittance: 0.64, canvas: 0.58, isClearSky: false,
  blockedReason: '', blockingDistanceKm: null, horizonAlphaDeg: 0.4, weight: 1,
});

check('单源评估返回单一结论与 0–100 观赏指数', () => {
  const a = buildAssessment(baseOutcome, {
    terrainAlphaDeg: 0.4, aodSource: 'cams', leadHours: 8,
    dataQuality: { cloudCoverage: 1, missingPoints: 0, terrainAvailable: true },
    sourceLabel: 'ECMWF IFS 025',
  });
  assert.equal(a.score, 82);
  assert.equal(a.confidence, 'high');
  assert.equal(a.confidenceLabel, '数据完整');
  assert.equal(a.spreadPoints, 0);
  assert.equal(a.models.length, 1);
  assert.equal(a.models[0].model, 'ecmwf_ifs025');
  assert.match(a.verdict, /值得蹲守/);
});

check('备用源评估在诊断和可信度里都留痕', () => {
  const a = buildAssessment(baseOutcome, {
    aodSource: 'cams', leadHours: 8, isBackup: true,
    dataQuality: { cloudCoverage: 1, missingPoints: 0, terrainAvailable: true, isBackup: true },
    sourceLabel: 'GFS',
  });
  assert.equal(a.confidence, 'medium');
  assert.ok(a.diagnosis.some((d) => d.includes('GFS')));
  assert.equal(a.models[0].label, 'GFS');
});

check('晴空微霞封顶且不冒充火烧云', () => {
  const o = modelOutcome('ecmwf_ifs025', {
    score: 48, transmittance: 0.8, canvas: 0.02, isClearSky: true,
    blockedReason: '', blockingDistanceKm: null, horizonAlphaDeg: 0.1, weight: 1,
  });
  const a = buildAssessment(o, { dataQuality: { cloudCoverage: 1, terrainAvailable: true } });
  assert.ok(a.score <= 40);
  assert.equal(a.verdict, '晴空微霞，缺少成片的受光云层');
  assert.ok(a.diagnosis.some((d) => d.includes('缺少可受光的画布云')));
});

check('数据源失败时明确返回无法判断', () => {
  const o = modelOutcome('ecmwf_ifs025', { error: '未返回可用的光路云量', weight: 1 });
  const a = buildAssessment(o, {});
  assert.equal(a.score, null);
  assert.equal(a.confidence, 'unknown');
  assert.equal(a.verdict, '数据不足，无法判断');
});

console.log(cases.join('\n'));
console.log(`\n单源评估测试：${passed}/${cases.length} 通过`);
