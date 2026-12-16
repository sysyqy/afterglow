import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { planMeteorGapMs, pickMeteorStyle, createMeteors } from '../web/js/map/meteor.js';

let passed = 0;
const failed = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`PASS  ${name}`); }
  catch (err) { failed.push(name); console.error(`FAIL  ${name}: ${err.message}`); }
}

check('间隔纯函数：最短 130 秒、最长 52 分钟', () => {
  const vals = [0, 1e-6, 0.001, 0.1, 0.5, 0.9, 0.99, 0.999999];
  for (const v of vals) {
    const gap = planMeteorGapMs(() => v);
    assert.ok(gap >= 130e3 - 1e-6, `gap too short ${gap}`);
    assert.ok(gap <= 52 * 60e3 + 1e-6, `gap too long ${gap}`);
  }
  assert.equal(planMeteorGapMs(() => 0), 130e3);
  assert.equal(planMeteorGapMs(() => 0.999999), 52 * 60e3);
});

check('间隔分布：均值在 10–40 分钟量级，不是 2–4 秒', () => {
  // 低差异序列（Van der Corput）避免随机抽样波动
  let sum = 0;
  const N = 2000;
  for (let i = 1; i <= N; i++) {
    let x = i, r = 0, f = 0.5;
    while (x > 0) { r += (x & 1) * f; x >>= 1; f *= 0.5; }
    sum += planMeteorGapMs(() => r);
  }
  const meanMin = sum / N / 60e3;
  assert.ok(meanMin > 10 && meanMin < 40, `mean=${meanMin} min`);
});

check('外观分档：淡/中/亮/火流星，持久余迹每会话最多一次', () => {
  const seq = (arr) => { let i = 0; return () => arr[i++ % arr.length]; };
  const faint = pickMeteorStyle(seq([0.1, 0.5, 0.5, 0.5, 0.5, 0.5]), {});
  assert.equal(faint.tier, 'faint');
  assert.equal(faint.persistent, false);
  assert.ok(faint.peakAlpha < 0.5);
  const med = pickMeteorStyle(seq([0.8, 0.5, 0.5, 0.5, 0.5, 0.5]), {});
  assert.equal(med.tier, 'medium');
  const bright = pickMeteorStyle(seq([0.96, 0.5, 0.5, 0.5, 0.5, 0.5]), {});
  assert.equal(bright.tier, 'bright');
  const session = {};
  const fb = pickMeteorStyle(seq([0.999, 0.5, 0.5, 0.5, 0.5, 0.01]), session);
  assert.equal(fb.tier, 'fireball');
  assert.equal(fb.persistent, true);
  assert.equal(session.persistUsed, true);
  const fb2 = pickMeteorStyle(seq([0.999, 0.5, 0.5, 0.5, 0.5, 0.01]), session);
  assert.equal(fb2.persistent, false);
});

check('关闭开关立即清空活动列表、队列和动画帧', () => {
  const calls = [];
  const ctx = {
    setTransform() {}, clearRect(...a) { calls.push(['clear', ...a]); },
    createLinearGradient() { return { addColorStop() {} }; }, createRadialGradient() { return { addColorStop() {} }; },
    beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {},
  };
  const canvas = { clientWidth: 320, clientHeight: 180, width: 0, height: 0, getContext: () => ctx };
  const m = createMeteors(canvas, { enabled: true, surface: 'dark' });
  m.setVisible(true);
  m.setEnabled(false);
  const info = m.getDebugInfo();
  assert.equal(info.enabled, false);
  assert.equal(info.active, 0);
  assert.equal(info.queued, 0);
  assert.equal(info.running, false);
  assert.ok(calls.some((c) => c[0] === 'clear'));
  m.destroy();
  assert.equal(m.getDebugInfo().visible, false);
});

check('源码不含旧的 state.meteor 单数清理错误', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.join(here, '..', 'web', 'js', 'map', 'meteor.js'), 'utf8');
  assert.ok(!/state\.meteor\s*=/.test(src), '仍存在 state.meteor 单数赋值');
  assert.ok(/state\.active\s*=\s*\[\]/.test(src));
  assert.ok(/state\.queue\s*=\s*\[\]/.test(src));
  assert.ok(/state\.persistent\s*=\s*null/.test(src));
});

console.log(`\n${passed} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);