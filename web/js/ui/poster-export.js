/**
 * 一键导出晚霞预报分享海报（纯本地 Canvas，无外部依赖）。
 *
 * 输出苹果极简风竖版 PNG：地点名、日期时段、一句话结论、最佳时间窗、
 * 预测霞光色卡、400 km 光路剖面缩略图、网址。
 *
 * 分辨率 1080×1920（2x），导出时按 devicePixelRatio 保持清晰。
 */

import { CLOUD_BASE_KM, CLOUD_TOP_KM } from '../core/raymarch.js?v=202612152330';

/** 海报尺寸。 */
const W = 1080;
const H = 1920;

/** 网址（印在海报底部）。 */
const SITE_URL = 'sysyqy.github.io/afterglow';

/** 字体栈。 */
const FONT_SANS = '-apple-system, "SF Pro Display", "PingFang SC", "Microsoft YaHei", sans-serif';

/** 暖色基调。 */
const INK = '#1D1C1A';
const PAPER = '#FAF9F5';
const TERTIARY = '#8A867C';
const ACCENT = '#D97757';

/**
 * 圆角矩形路径。
 */
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 文字自动换行绘制。 */
function wrapText(ctx, text, x, y, maxWidth, lineHeight, maxLines = 99) {
  const chars = Array.from(text);
  let line = '';
  let lines = 0;
  let curY = y;
  for (let i = 0; i < chars.length; i++) {
    const test = line + chars[i];
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, curY);
      line = chars[i];
      curY += lineHeight;
      lines++;
      if (lines >= maxLines - 1) {
        // 最后一行截断加省略号
        let rest = chars.slice(i).join('');
        while (ctx.measureText(rest + '…').width > maxWidth && rest.length > 1) {
          rest = rest.slice(0, -1);
        }
        ctx.fillText(rest + '…', x, curY);
        return curY + lineHeight;
      }
    } else {
      line = test;
    }
  }
  if (line) {
    ctx.fillText(line, x, curY);
    curY += lineHeight;
  }
  return curY;
}

/** 画光路剖面缩略图。 */
function drawProfileThumb(ctx, points, x, y, w, h) {
  ctx.save();
  roundRect(ctx, x, y, w, h, 28);
  ctx.clip();

  ctx.fillStyle = 'rgba(29,28,26,0.04)';
  ctx.fillRect(x, y, w, h);

  const maxD = 400;
  const maxH = 14;
  const px = (d) => x + (d / maxD) * w;
  const py = (hh) => y + (1 - hh / maxH) * h;

  // 云层
  const layers = [
    { key: 'cloudHigh', base: CLOUD_BASE_KM.high, top: CLOUD_TOP_KM.high, a: 0.42 },
    { key: 'cloudMid', base: CLOUD_BASE_KM.mid, top: CLOUD_TOP_KM.mid, a: 0.52 },
    { key: 'cloudLow', base: CLOUD_BASE_KM.low, top: CLOUD_TOP_KM.low, a: 0.62 },
  ];
  for (const L of layers) {
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const cover = p[L.key] || 0;
      if (cover < 0.02) continue;
      const d0 = i === 0 ? 0 : (points[i - 1].distanceKm + p.distanceKm) / 2;
      const d1 = i === points.length - 1 ? maxD : (p.distanceKm + points[i + 1].distanceKm) / 2;
      ctx.fillStyle = `rgba(120,114,104,${Math.min(0.8, L.a * (0.3 + cover * 0.7))})`;
      ctx.fillRect(
        px(Math.max(0, d0)),
        py(L.top),
        Math.max(2, px(Math.min(maxD, d1)) - px(Math.max(0, d0))),
        py(L.base) - py(L.top),
      );
    }
  }

  // 地面
  ctx.strokeStyle = 'rgba(29,28,26,0.3)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, py(0));
  ctx.lineTo(x + w, py(0));
  ctx.stroke();

  // 观测者
  ctx.fillStyle = ACCENT;
  ctx.beginPath();
  ctx.arc(px(0) + 8, py(0), 9, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

/**
 * 生成海报。
 *
 * @param {Object} vm ViewModel
 * @param {Object} slot 当前选中的时段
 * @returns {HTMLCanvasElement}
 */
export function renderPoster(vm, slot) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // ---- 纸底
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);

  // 顶部柔光
  const g = ctx.createRadialGradient(W * 0.82, -80, 0, W * 0.82, -80, 900);
  g.addColorStop(0, 'rgba(217,119,87,0.20)');
  g.addColorStop(1, 'rgba(217,119,87,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, 900);

  const M = 96; // 页边距
  let y = 150;

  // ---- 品牌行
  ctx.fillStyle = ACCENT;
  ctx.beginPath();
  ctx.arc(M + 16, y - 6, 16, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = PAPER;
  ctx.fillRect(M + 4, y - 8, 24, 4);

  ctx.fillStyle = INK;
  ctx.font = `600 34px ${FONT_SANS}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('afterglow', M + 48, y + 4);
  ctx.fillStyle = TERTIARY;
  ctx.font = `400 26px ${FONT_SANS}`;
  ctx.fillText('朝霞与晚霞预报', M + 236, y + 4);

  // ---- 地点
  y += 150;
  ctx.fillStyle = INK;
  ctx.font = `650 96px ${FONT_SANS}`;
  const nameEnd = wrapText(ctx, vm.name, M, y, W - M * 2, 108, 2);

  y = nameEnd + 12;
  ctx.fillStyle = TERTIARY;
  ctx.font = `400 30px ${FONT_SANS}`;
  ctx.fillText(`${vm.coordsLabel} · ${vm.tzLabel}`, M, y);

  // ---- 时段与日期
  y += 92;
  ctx.fillStyle = ACCENT;
  ctx.font = `600 34px ${FONT_SANS}`;
  ctx.fillText(`${slot.label} · ${slot.dateLabel} ${slot.whenLocal}`, M, y);

  // ---- 一句话结论
  y += 120;
  ctx.fillStyle = INK;
  ctx.font = `650 84px ${FONT_SANS}`;
  y = wrapText(ctx, slot.verdict || '—', M, y, W - M * 2, 96, 3);

  // ---- 综合分
  y += 56;
  ctx.fillStyle = TERTIARY;
  ctx.font = `500 28px ${FONT_SANS}`;
  ctx.fillText('综合分', M, y);
  ctx.fillStyle = INK;
  ctx.font = `650 72px ${FONT_SANS}`;
  ctx.fillText(slot.score == null ? '—' : slot.score.toFixed(0), M, y + 84);

  // ---- 最佳时间窗
  const boxY = y + 140;
  ctx.fillStyle = 'rgba(217,119,87,0.10)';
  roundRect(ctx, M, boxY, W - M * 2, 150, 32);
  ctx.fill();
  ctx.fillStyle = TERTIARY;
  ctx.font = `500 28px ${FONT_SANS}`;
  ctx.fillText('最佳出片时间窗', M + 44, boxY + 56);
  ctx.fillStyle = INK;
  ctx.font = `650 54px ${FONT_SANS}`;
  const ws = slot.summary?.bestWindowStart;
  const we = slot.summary?.bestWindowEnd;
  ctx.fillText(ws && we ? `${ws} – ${we}` : '—', M + 44, boxY + 118);

  // ---- 预测色卡
  const swY = boxY + 200;
  const swW = (W - M * 2 - 28) / 2;
  const swH = 170;
  ctx.fillStyle = slot.peakColor || '#8A867C';
  roundRect(ctx, M, swY, swW, swH, 28);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.94)';
  ctx.font = `600 28px ${FONT_SANS}`;
  ctx.fillText('预测霞光主色', M + 32, swY + 120);
  ctx.font = `400 24px ui-monospace, Consolas, monospace`;
  ctx.fillText(slot.peakColor || '', M + 32, swY + 150);

  ctx.fillStyle = '#E9E4D8';
  roundRect(ctx, M + swW + 28, swY, swW, swH, 28);
  ctx.fill();
  ctx.fillStyle = INK;
  ctx.font = `600 28px ${FONT_SANS}`;
  ctx.fillText('最艳时刻', M + swW + 60, swY + 120);
  ctx.font = `400 24px ${FONT_SANS}`;
  ctx.fillText(slot.summary?.peakTime || '—', M + swW + 60, swY + 150);

  // ---- 剖面缩略图
  const prY = swY + swH + 40;
  drawProfileThumb(ctx, slot.profilePoints || [], M, prY, W - M * 2, 230);
  ctx.fillStyle = TERTIARY;
  ctx.font = `500 24px ${FONT_SANS}`;
  ctx.fillText('400 km 垂直大气光路剖面', M, prY + 270);

  // ---- 网址
  ctx.fillStyle = TERTIARY;
  ctx.font = `500 26px ${FONT_SANS}`;
  ctx.textAlign = 'center';
  ctx.fillText(SITE_URL, W / 2, H - 96);
  ctx.textAlign = 'left';

  return canvas;
}

/**
 * 导出 PNG 并触发下载。
 *
 * @param {Object} vm
 * @param {Object} slot
 * @param {string} [filename]
 * @returns {Promise<string>} 下载的文件名
 */
export async function exportPoster(vm, slot) {
  const canvas = renderPoster(vm, slot);
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  if (!blob) throw new Error('海报生成失败');
  const safe = (vm.name || 'afterglow').replace(/[\\/:*?"<>|]/g, '_');
  const filename = `afterglow-${safe}-${slot.key}.png`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}
