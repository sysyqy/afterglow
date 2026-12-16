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
 * 交互
 * ----
 * 鼠标悬浮 / 手指按住左右滑动 / Pointer 拖拽，按 1 km 粒度查看 0–400 km
 * 每一点的云量、光束海拔与光路透射/衰减；不再只能点一下。
 *
 * 坐标约定
 * --------
 * 横轴：沿太阳方位角的地面距离 0~400 km
 * 纵轴：海拔高度（km），以海平面为基准
 */

import {
  CLOUD_BASE_KM, CLOUD_TOP_KM, segmentTransmittance, rayHeightKm,
} from '../core/raymarch.js?v=202612170122';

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

const LAYER_COLORS = {
  low: { base: 'rgba(142, 138, 128,', label: '低云' },
  mid: { base: 'rgba(168, 160, 146,', label: '中云' },
  high: { base: 'rgba(196, 188, 172,', label: '高云' },
};

function sagKm(d) {
  const r = R_EARTH * REFRACTION;
  return r - Math.sqrt(r * r - d * d);
}

export function createProfileCanvas({ canvas, tip }) {
  const ctx = canvas.getContext('2d');
  let model = null;
  let dpr = 1;
  let W = 0;
  let H = 0;
  /** 当前查看的距离（整数 km，0~400；null 表示未悬停）。 */
  let hoverKm = null;
  let activePointer = null;
  let touchActive = false;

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

  const cssVar = (name, fallback) => {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  };

  /**
   * 在 0~400 km 任意整数公里处线性插值云量/降水。
   * 原实现只能取最近采样点（7 个点），滑动时一卡一卡；这里补成逐公里连续。
   */
  const pointAtKm = (km) => {
    const pts = model?.points;
    if (!Array.isArray(pts) || !pts.length) return null;
    const d = Math.max(0, Math.min(MAX_DISTANCE_KM, Number(km)));
    if (d <= pts[0].distanceKm) {
      return { ...pts[0], distanceKm: d };
    }
    const last = pts[pts.length - 1];
    if (d >= last.distanceKm) {
      return { ...last, distanceKm: d };
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (d >= a.distanceKm && d <= b.distanceKm) {
        const span = b.distanceKm - a.distanceKm;
        const t = span > 0 ? (d - a.distanceKm) / span : 0;
        const lerp = (key) => (a[key] ?? 0) + ((b[key] ?? 0) - (a[key] ?? 0)) * t;
        return {
          distanceKm: d,
          cloudLow: lerp('cloudLow'),
          cloudMid: lerp('cloudMid'),
          cloudHigh: lerp('cloudHigh'),
          precipitationMm: lerp('precipitationMm'),
          degraded: !!(a.degraded || b.degraded),
        };
      }
    }
    return { ...last, distanceKm: d };
  };

  /** 光束在距离 d 处的海拔（km，相对海平面）。 */
  function beamHeightAt(effElevDeg, d) {
    return rayHeightKm(effElevDeg, d, 0);
  }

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

    // ---- 地球弧面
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
        const x0 = xOf(Math.max(0, d0));
        const x1 = xOf(Math.min(MAX_DISTANCE_KM, d1));
        const yTop = yOf(top);
        const yBot = yOf(base);
        ctx.fillStyle = `${cfg.base} ${Math.min(0.85, 0.12 + cover * 0.75)})`;
        ctx.beginPath();
        ctx.roundRect(x0, yTop, Math.max(1, x1 - x0), yBot - yTop, 3);
        ctx.fill();
      }
    }

    // ---- 阳光切线光束
    const elev = data.sunElevationDeg;
    const alpha = data.horizonDeg || 0;
    const effElev = elev - alpha;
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

    // ---- 状态标注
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

    // ---- 当前查点：精确到 1 km 的竖向标尺 + 光束上的圆点
    if (hoverKm !== null) {
      const x = xOf(hoverKm);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, PAD.top);
      ctx.lineTo(x, H - PAD.bottom);
      ctx.stroke();
      ctx.setLineDash([]);

      const p = pointAtKm(hoverKm);
      if (p) {
        const beam = beamHeightAt((data.sunElevationDeg || 0) - (data.horizonDeg || 0), hoverKm);
        const py = yOf(beam);
        if (py >= PAD.top && py <= H - PAD.bottom) {
          ctx.beginPath();
          ctx.arc(x, py, 3, 0, Math.PI * 2);
          ctx.fillStyle = accent;
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = cssVar('--surface', '#fff');
          ctx.stroke();
        }
      }
    }
  };

  const showTip = (km) => {
    if (!tip || !model) return;
    const p = pointAtKm(km);
    if (!p) return;
    const beam = beamHeightAt((model.sunElevationDeg || 0) - (model.horizonDeg || 0), p.distanceKm);
    const t = segmentTransmittance(p.cloudLow, p.cloudMid, p.cloudHigh, p.precipitationMm, beam);
    const pct = (v) => `${Math.round(Math.max(0, Math.min(1, v || 0)) * 100)}%`;
    const attenuation = Math.max(0, 1 - t);
    tip.innerHTML = `
      <strong>${Math.round(p.distanceKm)} km</strong><br>
      低云 ${pct(p.cloudLow)} · 中云 ${pct(p.cloudMid)} · 高云 ${pct(p.cloudHigh)}<br>
      降水 ${(p.precipitationMm || 0).toFixed(1)} mm/h · 光束海拔 ${beam.toFixed(1)} km<br>
      透射 ${(t * 100).toFixed(0)}% · 衰减 ${(attenuation * 100).toFixed(0)}%
    `;
    tip.hidden = false;
    // 提示框放到手指/鼠标另一侧，避免遮住当前查点的波形
    if (W > 0) {
      const px = xOf(p.distanceKm);
      if (px > W * 0.55) {
        tip.style.left = '10px';
        tip.style.right = 'auto';
      } else {
        tip.style.left = 'auto';
        tip.style.right = '10px';
      }
    }
  };

  /** 把 clientX 映射为 0~400 的整数公里。 */
  const kmFromClientX = (clientX) => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width) return null;
    const x = clientX - rect.left;
    const usable = Math.max(1, rect.width - PAD.left - PAD.right);
    const t = Math.max(0, Math.min(1, (x - PAD.left) / usable));
    return Math.round(t * MAX_DISTANCE_KM);
  };

  const setHoverKm = (km, { force = false } = {}) => {
    if (km === null || km === undefined) {
      if (hoverKm === null && !force) return;
      hoverKm = null;
      if (tip) tip.hidden = true;
      if (model) draw(model);
      return;
    }
    let target = km;
    if (target === hoverKm && !force) return;
    hoverKm = target;
    showTip(target);
    if (model) draw(model);
  };

  const handleClientX = (clientX) => {
    const km = kmFromClientX(clientX);
    if (km === null) return;
    if (km === hoverKm) return;
    hoverKm = km;
    showTip(km);
    if (model) draw(model);
  };

  // ---- Pointer Events（鼠标、触控、手写笔统一拖拽查点）
  const onPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (activePointer !== null && activePointer !== e.pointerId) return;
    activePointer = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    canvas.classList.add('is-scrubbing');
    handleClientX(e.clientX);
  };

  const onPointerMove = (e) => {
    if (activePointer !== null) {
      if (e.pointerId !== activePointer) return;
      handleClientX(e.clientX);
      if (e.pointerType !== 'touch' && e.cancelable) e.preventDefault();
      return;
    }
    if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
      handleClientX(e.clientX);
    }
  };

  const endPointer = (e, cancelled = false) => {
    if (activePointer === null) return;
    if (e && e.pointerId !== undefined && e.pointerId !== activePointer) return;
    const id = activePointer;
    activePointer = null;
    canvas.classList.remove('is-scrubbing');
    try { canvas.releasePointerCapture(id); } catch { /* ignore */ }
    if (cancelled) setHoverKm(null);
  };

  const onPointerUp = (e) => endPointer(e, false);
  const onPointerCancel = (e) => endPointer(e, true);
  const onPointerLeave = (e) => {
    if (activePointer !== null) return;
    if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
      hoverKm = null;
      if (tip) tip.hidden = true;
      if (model) draw(model);
    }
  };

  // ---- Touch Events 兜底（不支持 PointerEvent 或合成 touch 事件时也能滑）
  const touchX = (e) => e.touches?.[0]?.clientX ?? e.changedTouches?.[0]?.clientX ?? null;
  const onTouchStart = (e) => {
    if (activePointer !== null) return; // 现代浏览器已由 PointerEvent 处理
    const x = touchX(e);
    if (x === null) return;
    touchActive = true;
    canvas.classList.add('is-scrubbing');
    handleClientX(x);
  };
  const onTouchMove = (e) => {
    if (activePointer !== null) return;
    const x = touchX(e);
    if (x === null) return;
    touchActive = true;
    if (e.cancelable) e.preventDefault();
    handleClientX(x);
  };
  const onTouchEnd = (e) => {
    if (activePointer !== null) return;
    touchActive = false;
    canvas.classList.remove('is-scrubbing');
  };
  void touchActive;

  const onResize = () => {
    resize();
    if (model) draw(model);
    if (hoverKm !== null && tip && !tip.hidden) showTip(hoverKm);
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('touchstart', onTouchStart, { passive: true });
  canvas.addEventListener('touchmove', onTouchMove, { passive: false });
  canvas.addEventListener('touchend', onTouchEnd, { passive: true });
  canvas.addEventListener('touchcancel', onTouchEnd, { passive: true });
  window.addEventListener('resize', onResize);

  const clear = () => {
    model = null;
    hoverKm = null;
    activePointer = null;
    touchActive = false;
    canvas.classList.remove('is-scrubbing');
    if (tip) tip.hidden = true;
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  return {
    draw,
    clear,
    /** 测试/调试：当前查点与任意公里插值。 */
    getState: () => ({ hoverKm, point: hoverKm === null ? null : pointAtKm(hoverKm) }),
    pointAtKm,
    destroy() {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', onTouchEnd);
      canvas.removeEventListener('touchcancel', onTouchEnd);
      window.removeEventListener('resize', onResize);
    },
  };
}

export { MAX_DISTANCE_KM, MAX_HEIGHT_KM };