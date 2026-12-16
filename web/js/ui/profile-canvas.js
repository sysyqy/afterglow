/**
 * 400 km 垂直大气光路剖面图（交互 Canvas）。
 *
 * 画什么
 * ------
 * - 地球弧面（真实曲率，按 400 km 跨度算出下垂量）
 * - 观测者海拔与西侧山体地形（沿太阳方位角）
 * - 高/中/低三层云分布与透明度
 * - 阳光切线光束（从太阳方向射来，穿过各距离段）
 *
 * 交互：鼠标悬浮 / 手指点击查看沿途各距离段的云量与挡光状态。
 *
 * 坐标约定
 * --------
 * 横轴：沿太阳方位角的地面距离 0~400 km
 * 纵轴：海拔高度（km），以海平面为基准
 */

import {
  CLOUD_BASE_KM, CLOUD_TOP_KM, segmentTransmittance, rayHeightKm,
} from '../core/raymarch.js?v=202612161724';

/**
 * 颜色字符串 + 透明度 → `rgba()`。
 *
 * `theme.js` 输出的 `--accent` 是 `rgb(r, g, b)` 格式（天色连续插值的产物），
 * 而旧代码按十六进制拼 `${accent}66` 得到 `#D9775766`。两种格式混用会让
 * `addColorStop` 拿到 `rgb(224, 137, 72)66` 这种非法值直接抛异常，
 * 整个渲染链断掉、面板显示"数据没取到"。
 * 这里统一收口，两种输入都吃。
 *
 * @param {string} color `rgb(r, g, b)` 或 `#RRGGBB`
 * @param {number} alpha 0~1
 * @returns {string} `rgba(r, g, b, a)`；无法解析时原样返回
 */
function toRgba(color, alpha) {
  const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(color || '');
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${alpha})`;
  if (/^#[0-9a-f]{6}$/i.test(color || '')) {
    const n = parseInt(color.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  return color;
}

/** 画布横轴最大距离（km）。 */
const MAX_DISTANCE_KM = 400;

/** 画布纵轴最大高度（km）。 */
const MAX_HEIGHT_KM = 14;

/** 地球半径（km）。 */
const R_EARTH = 6371.0;

/** 计入折射的等效半径系数。 */
const REFRACTION = 1.17;

/** 云层配色。 */
const LAYER_COLORS = {
  low: { base: 'rgba(142, 138, 128,', label: '低云' },
  mid: { base: 'rgba(168, 160, 146,', label: '中云' },
  high: { base: 'rgba(196, 188, 172,', label: '高云' },
};

/**
 * 地球弧面在距离 d 处的下沉量（km）。
 */
function sagKm(d) {
  const r = R_EARTH * REFRACTION;
  return r - Math.sqrt(r * r - d * d);
}

/**
 * 创建剖面图。
 *
 * @param {Object} opts
 * @param {HTMLCanvasElement} opts.canvas
 * @param {HTMLElement} [opts.tip] 悬浮提示元素
 * @returns {{draw, destroy}}
 */
export function createProfileCanvas({ canvas, tip }) {
  const ctx = canvas.getContext('2d');
  let model = null;
  let dpr = 1;
  let W = 0;
  let H = 0;
  let hoverIndex = -1;

  const PAD = { left: 8, right: 8, top: 14, bottom: 22 };

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    W = Math.max(1, Math.round(rect.width));
    H = Math.max(1, Math.round(rect.height));
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  };

  const plotW = () => W - PAD.left - PAD.right;
  const plotH = () => H - PAD.top - PAD.bottom;

  const xOf = (dKm) => PAD.left + (dKm / MAX_DISTANCE_KM) * plotW();
  const yOf = (hKm) => PAD.top + (1 - hKm / MAX_HEIGHT_KM) * plotH();

  /** 读 CSS 变量。 */
  const cssVar = (name, fallback) => {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  };

  /**
   * 画图。
   *
   * @param {Object} data
   * @param {Array} data.points 光路采样点
   * @param {number} data.sunElevationDeg
   * @param {number} data.horizonDeg
   * @param {number} data.observerElevationM
   * @param {string} [data.accent]
   */
  const draw = (data) => {
    model = data;
    if (!W || !H) resize();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const textTertiary = cssVar('--text-tertiary', '#8A867C');
    const border = cssVar('--border-strong', 'rgba(29,28,26,0.16)');
    const accent = data.accent || cssVar('--accent', '#D97757');
    const e0Km = Math.max(0, data.observerElevationM || 0) / 1000;

    // ---- 网格刻度
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.fillStyle = textTertiary;
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let h = 0; h <= MAX_HEIGHT_KM; h += 4) {
      const y = Math.round(yOf(h)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(PAD.left, y);
      ctx.lineTo(W - PAD.right, y);
      ctx.stroke();
      ctx.fillText(`${h}`, PAD.left + 14, y);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let d = 0; d <= MAX_DISTANCE_KM; d += 100) {
      ctx.fillText(`${d}km`, xOf(d), H - PAD.bottom + 4);
    }

    // ---- 地球弧面（从观测点海拔起算，含曲率下垂）
    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(e0Km));
    for (let d = 0; d <= MAX_DISTANCE_KM; d += 10) {
      ctx.lineTo(xOf(d), yOf(e0Km - sagKm(d)));
    }
    ctx.lineTo(xOf(MAX_DISTANCE_KM), yOf(-1));
    ctx.lineTo(xOf(0), yOf(-1));
    ctx.closePath();
    ctx.fillStyle = cssVar('--surface-sunken', 'rgba(29,28,26,0.05)');
    ctx.fill();
    ctx.strokeStyle = border;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let d = 0; d <= MAX_DISTANCE_KM; d += 10) {
      const y = yOf(e0Km - sagKm(d));
      if (d === 0) ctx.moveTo(xOf(d), y); else ctx.lineTo(xOf(d), y);
    }
    ctx.stroke();

    // ---- 三层云
    const pts = data.points || [];
    for (const layer of ['high', 'mid', 'low']) {
      const cfg = LAYER_COLORS[layer];
      const base = CLOUD_BASE_KM[layer];
      const top = CLOUD_TOP_KM[layer];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const cover = p[layer === 'low' ? 'cloudLow' : layer === 'mid' ? 'cloudMid' : 'cloudHigh'];
        if (!(cover > 0.01)) continue;
        const d0 = i === 0 ? 0 : (pts[i - 1].distanceKm + p.distanceKm) / 2;
        const d1 = i === pts.length - 1
          ? MAX_DISTANCE_KM : (p.distanceKm + pts[i + 1].distanceKm) / 2;
        const sag0 = sagKm(d0);
        const sag1 = sagKm(d1);
        const x0 = xOf(Math.max(0, d0));
        const x1 = xOf(Math.min(MAX_DISTANCE_KM, d1));
        // 云层本身在海平面坐标，不随地面下垂
        const yTop = yOf(top);
        const yBot = yOf(base);
        ctx.fillStyle = `${cfg.base} ${Math.min(0.85, 0.12 + cover * 0.75)})`;
        ctx.beginPath();
        ctx.roundRect(x0, yTop, Math.max(1, x1 - x0), yBot - yTop, 3);
        ctx.fill();
        void sag0; void sag1;
      }
    }

    // ---- 阳光切线光束
    const elev = data.sunElevationDeg;
    const alpha = data.horizonDeg || 0;
    const effElev = elev - alpha;
    // 光束切线：球面几何下是一条曲线（远处受光高度升高），沿 400 km 采样绘制
    const g = ctx.createLinearGradient(xOf(0), 0, xOf(MAX_DISTANCE_KM), 0);
    g.addColorStop(0, toRgba(accent, 0.4));
    g.addColorStop(1, toRgba(accent, 0.03));
    ctx.strokeStyle = g;
    ctx.lineWidth = 2;
    ctx.beginPath();
    const STEPS = 64;
    for (let i = 0; i <= STEPS; i++) {
      const d = MAX_DISTANCE_KM * (i / STEPS);
      const hKm = beamHeightAt(effElev, d);
      const px = xOf(d);
      const py = yOf(hKm);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // ---- 观测者
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(xOf(0), yOf(e0Km), 3.5, 0, Math.PI * 2);
    ctx.fill();

    // ---- 状态标注（右上）：晴空 / 受光 / 挡光，晴空也画出完整弧面与光束
    let status = '晴空 · 无云可染';
    if (data.status) {
      status = data.status;
    } else if (pts.some((p) => (p.cloudLow || 0) + (p.cloudMid || 0) + (p.cloudHigh || 0) > 0.02)) {
      status = '云层受光';
    }
    ctx.save();
    ctx.font = '600 10px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillStyle = accent;
    ctx.fillText(status, W - PAD.right, PAD.top - 8);
    ctx.textAlign = 'left';
    ctx.fillStyle = textTertiary;
    ctx.font = '500 10px ui-monospace, Consolas, monospace';
    ctx.fillText(`入射角 ${Number.isFinite(elev) ? elev.toFixed(1) : '—'}° · 光束 ${Number.isFinite(effElev) ? effElev.toFixed(1) : '—'}°`, PAD.left + 2, PAD.top - 8);
    ctx.restore();

    // ---- 悬停高亮
    if (hoverIndex >= 0 && hoverIndex < pts.length) {
      const p = pts[hoverIndex];
      const x = xOf(p.distanceKm);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, PAD.top);
      ctx.lineTo(x, H - PAD.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  };

  /**
   * 光束在距离 d 处的海拔（km，相对海平面）。
   *
   * 必须用 raymarch 的球面切线几何 rayHeightKm，不能用平面近似 d·sin(elev)：
   * 日出/日落时 effElev ≈ -0.833° ≤ 0，平面近似恒为负被 max(0,…) 压成 0，
   * 橙色切线贴死海平面，悬停透射率恒报 100%（审计 #3）。
   */
  function beamHeightAt(effElevDeg, d) {
    // rayHeightKm(sunElevationDeg, distanceKm, horizonAlphaDeg)；
    // 这里 effElevDeg 已经扣过地平线遮挡，所以 horizonAlphaDeg 传 0
    return rayHeightKm(effElevDeg, d, 0);
  }

  /** 找最近的光路点。 */
  const nearestIndex = (clientX) => {
    if (!model?.points?.length) return -1;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < model.points.length; i++) {
      const dx = Math.abs(xOf(model.points[i].distanceKm) - x);
      if (dx < bestDist) { bestDist = dx; best = i; }
    }
    return best;
  };

  const showTip = (idx) => {
    if (!tip || !model?.points?.[idx]) return;
    const p = model.points[idx];
    const beam = beamHeightAt((model.sunElevationDeg || 0) - (model.horizonDeg || 0), p.distanceKm);
    void R_EARTH;
    const t = segmentTransmittance(p.cloudLow, p.cloudMid, p.cloudHigh, p.precipitationMm, beam);
    const pct = (v) => `${Math.round(v * 100)}%`;
    tip.innerHTML = `
      <strong>${p.distanceKm.toFixed(0)} km</strong><br>
      低云 ${pct(p.cloudLow)} · 中云 ${pct(p.cloudMid)} · 高云 ${pct(p.cloudHigh)}<br>
      降水 ${p.precipitationMm.toFixed(1)} mm/h<br>
      光束海拔 ${beam.toFixed(1)} km · 透射 ${(t * 100).toFixed(0)}%
    `;
    tip.hidden = false;
  };

  const onMove = (e) => {
    const idx = nearestIndex(e.clientX ?? e.touches?.[0]?.clientX ?? 0);
    if (idx === hoverIndex) return;
    hoverIndex = idx;
    if (idx >= 0) showTip(idx);
    else if (tip) tip.hidden = true;
    draw(model);
  };

  const onLeave = () => {
    hoverIndex = -1;
    if (tip) tip.hidden = true;
    if (model) draw(model);
  };

  const onResize = () => {
    resize();
    if (model) draw(model);
  };

  canvas.addEventListener('mousemove', onMove);
  canvas.addEventListener('mouseleave', onLeave);
  canvas.addEventListener('touchstart', onMove, { passive: true });
  canvas.addEventListener('touchmove', onMove, { passive: true });
  window.addEventListener('resize', onResize);

  /** 清空画布与提示；清掉模型，避免后续 resize 把旧地点的图重画回来。 */
  const clear = () => {
    model = null;
    hoverIndex = -1;
    if (tip) tip.hidden = true;
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  return {
    draw,
    clear,
    destroy() {
      canvas.removeEventListener('mousemove', onMove);
      canvas.removeEventListener('mouseleave', onLeave);
      canvas.removeEventListener('touchstart', onMove);
      canvas.removeEventListener('touchmove', onMove);
      window.removeEventListener('resize', onResize);
    },
  };
}

export { MAX_DISTANCE_KM, MAX_HEIGHT_KM };
