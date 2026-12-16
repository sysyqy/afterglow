/** 极冠底色单测：极边瓦片被球面拉伸后必须跟随太阳赤纬呈现极昼/极夜，且三种底图都在合法色域。 */
import assert from 'node:assert/strict';
import { polarCapColor, polarTileSourceColor, setPolarDeclination } from '../web/js/map/polar-tiles.js';

const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
let pass = 0;
function check(name, fn) { fn(); pass += 1; console.log(`PASS ${name}`); }

check('12 月北极极夜：三套底图的极冠都被压暗', () => {
  for (const kind of ['sat', 'dark', 'terrain']) {
    const winter = polarCapColor(kind, true, -23.3);
    const summer = polarCapColor(kind, true, 23.3);
    assert.ok(winter.every((v) => v >= 0 && v <= 255));
    assert.ok(luma(winter) < luma(summer) - (kind === 'dark' ? 10 : 25), `${kind} 北极冬季应明显暗于夏季`);
  }
});

check('12 月南极极昼：卫星与地形极冠保持雪白，不被夜色压成灰盘', () => {
  for (const kind of ['sat', 'terrain']) {
    const c = polarCapColor(kind, false, -23.3);
    assert.ok(c.every((v) => v >= 230), `${kind} 南极夏季应接近白色: ${c}`);
  }
  const night = polarCapColor('sat', false, 23.3);
  assert.ok(luma(night) < 120, '6 月南极极夜应明显变暗');
});

check('卫星北极冬季颜色与夜半球遮罩基底一致（不再出现未压暗的青绿圆盘）', () => {
  const c = polarCapColor('sat', true, -23.3);
  assert.ok(c[0] < 30 && c[1] < 45 && c[2] < 65, `北极冬季应接近深蓝夜色: ${c}`);
});

check('setPolarDeclination 钳制非法输入并影响默认取值', () => {
  setPolarDeclination(-90);
  assert.ok(luma(polarCapColor('sat', true)) < 60);
  setPolarDeclination(90);
  assert.ok(polarCapColor('sat', false)[0] < 120);
  setPolarDeclination(0);
  const eq = polarCapColor('sat', true);
  assert.ok(eq.every((v) => Number.isFinite(v) && v >= 0 && v <= 255));
});

check('极区夜色预合成在 77° / 80° 交接处连续且极冠为深色', () => {
  const at = (lat) => polarTileSourceColor('sat', [75, 126, 137], lat, 10, -23.3, -135);
  const diff = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  assert.ok(diff(at(76.999), at(77.001)) <= 2, '77° 交接带边缘应连续');
  assert.ok(diff(at(79.99), at(80.01)) <= 2, '80° 交接带边缘应连续');
  const cap = polarTileSourceColor('sat', [75, 126, 137], 85, 10, -23.3, -135);
  assert.ok(cap[0] < 40 && cap[1] < 60 && cap[2] < 80, `冬季北极极冠预合成源色应为深蓝: ${cap}`);
  assert.ok(cap.every((v) => v >= 0 && v <= 255));
});

console.log(`unit_polar: ${pass}/${pass} passed`);
