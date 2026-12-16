/**
 * 导出工坊：四套模板的实时 Canvas 预览与导出（纯本地，无外部依赖）。
 *
 * 模板
 * ----
 * - magazine   9:16 摄影杂志晚霞渐变竖版（1080×1920）
 * - astronomy  4:5 暗夜天文年历（1080×1350）
 * - cinema     16:9 宽银幕横版（1920×1080）
 * - watermark  透明底摄影师水印条 PNG（1600×360）
 *
 * 所有模板共用同一套「400 km 垂直大气光路剖面」绘制器：
 * 必画地球弧面、高度标尺、太阳光束、距离刻度与状态标注，晴空（云量≈0）也有完整图形。
 */

import {
  CLOUD_BASE_KM, CLOUD_TOP_KM, rayHeightKm, litCloudBaseHeight,
} from '../core/raymarch.js?v=202612170430';

/** 站点署名默认值。 */
export const DEFAULT_AUTHOR = 'Afterglow · sysyqy.github.io/afterglow';

/** 站点网址。 */
export const SITE_URL = 'sysyqy.github.io/afterglow';

/** 模板元数据（顺序即工坊标签顺序）。 */
export const TEMPLATES = [
  { id: 'magazine', label: '摄影杂志', ratio: '9:16', width: 1080, height: 1920, hint: '晚霞渐变竖版' },
  { id: 'astronomy', label: '天文年历', ratio: '4:5', width: 1080, height: 1350, hint: '暗夜星图日历' },
  { id: 'cinema', label: '宽银幕', ratio: '16:9', width: 1920, height: 1080, hint: '横版全景' },
  { id: 'watermark', label: '水印条', ratio: 'PNG 透明', width: 1600, height: 360, hint: '透明底水印' },
];

const FONT_SANS = '-apple-system, "SF Pro Display", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
const FONT_SERIF = '"Songti SC", "Noto Serif SC", "SimSun", Georgia, serif';
const FONT_MONO = 'ui-monospace, "SF Mono", Consolas, monospace';

const INK = '#1D1C1A';
const PAPER = '#FAF9F5';
const TERTIARY = '#8A867C';
const ACCENT = '#D97757';

// ---------------------------------------------------------------- 基础工具

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function hexToRgb(hex) {
  const m = /^#?([\da-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbStr(rgb, alpha = 1) {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

function mixRgb(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function luminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0.5;
  const lin = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}

function isLightHex(hex) {
  return luminance(hex) > 0.45;
}

/** 在背景色上选可读文字色。 */
function readableOn(hex) {
  return isLightHex(hex) ? 'rgba(29,28,26,0.94)' : 'rgba(255,255,255,0.96)';
}

/**
 * 海报用霞光色：被上游云墙挡死时模型给的 peakColor 是深灰蓝（[90,96,110]），
 * 直接铺满整张背景会变成"一片死黑"。海报是传播物料，低饱和/过暗时统一回落到暖色品牌霞光，
 * 画面里仍然用分数与结论如实说明今天没有火烧云。
 */
function posterGlow(slot) {
  const raw = slot?.peakColor || '';
  const rgb = hexToRgb(raw);
  if (!rgb) return ACCENT;
  const mx = Math.max(rgb[0], rgb[1], rgb[2]);
  const mn = Math.min(rgb[0], rgb[1], rgb[2]);
  const sat = mx - mn;
  if (luminance(raw) < 0.13 || sat < 22) return ACCENT;
  return raw;
}

/** 文字换行；返回结束 y。 */
function wrapText(ctx, text, x, y, maxWidth, lineHeight, maxLines = 99) {
  const chars = Array.from(String(text ?? ''));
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
        let rest = chars.slice(i).join('');
        if (ctx.measureText(rest).width > maxWidth) {
          while (ctx.measureText(`${rest}…`).width > maxWidth && rest.length > 1) {
            rest = rest.slice(0, -1);
          }
          rest += '…';
        }
        ctx.fillText(rest, x, curY);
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

/** 固定种子伪随机（年历星点 / 胶片颗粒用）。 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 兼容时钟格式设置。 */
function fmtClock(hhmm, settings) {
  if (!settings || settings.timeFormat !== '12h' || typeof hhmm !== 'string') return hhmm || '';
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return hhmm;
  const h = Number(m[1]) % 24;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}

/** 时段摘要文字（纯文本预报用）。 */
export function buildPlainText(vm, slot, settings) {
  const t = (v) => fmtClock(v, settings);
  const lines = [];
  lines.push(`【Afterglow 全球霞光观赏预报】${vm.name}`);
  lines.push(`${vm.coordsLabel} · ${vm.tzLabel}`);
  lines.push(`${slot.label} · ${slot.dateLabel} ${t(slot.whenLocal)}`);
  lines.push(`观赏指数 ${slot.score == null ? '—' : slot.score.toFixed(0)} / 100（模型估算）`);
  lines.push(`结论：${slot.verdict || '—'}`);
  if (slot.azimuthZh || Number.isFinite(slot.azimuthDeg)) {
    lines.push(`太阳方位 ${slot.azimuthZh || ''} ${Number.isFinite(slot.azimuthDeg) ? slot.azimuthDeg.toFixed(0) + '°' : ''}`.trim());
  }
  const ws = slot.summary?.bestWindowStart;
  const we = slot.summary?.bestWindowEnd;
  if (ws && we) lines.push(`最佳出片窗口 ${t(ws)} – ${t(we)}${slot.summary?.peakTime ? `，最艳 ${t(slot.summary.peakTime)}` : ''}`);
  if (slot.peakColor) lines.push(`预测霞光主色 ${slot.peakColor}`);
  for (const m of slot.models || []) {
    if (m.score == null) continue;
    lines.push(`- ${m.label}: ${m.score.toFixed(0)}${m.blockedReason ? `（${m.blockedReason}）` : ''}`);
  }
  if (slot.isClearSky) lines.push('天空状态：晴空微霞 / 维纳斯带（无厚云可染）');
  const diag = (slot.diagnosis || []).slice(0, 4);
  if (diag.length) {
    lines.push('诊断：');
    for (const d of diag) lines.push(`· ${d}`);
  }
  lines.push(`https://${SITE_URL}`);
  return lines.join('\n');
}

// ---------------------------------------------------------------- 光路剖面

/**
 * 画 400 km 垂直大气光路剖面。
 *
 * 无论晴空还是厚云，都完整绘制：地球弧面、高度标尺、太阳光束、
 * 距离刻度、云层、观测点与状态标注。
 */
export function drawProfileDiagram(ctx, slot, x, y, w, h, opts = {}) {
  const dark = !!opts.dark;
  const accent = opts.accent || posterGlow(slot);
  const points = slot?.profilePoints || [];
  const elev = Number.isFinite(opts.sunElevationDeg) ? opts.sunElevationDeg : (slot?.elevationDeg ?? -2);
  const horizon = opts.horizonDeg ?? slot?.terrain?.horizonDeg ?? 0;
  const radius = opts.radius ?? 20;
  const fg = dark ? 'rgba(244,242,236,0.94)' : INK;
  const sub = dark ? 'rgba(196,192,180,0.78)' : 'rgba(110,106,96,0.92)';
  const grid = dark ? 'rgba(244,242,236,0.12)' : 'rgba(29,28,26,0.10)';
  const earthFill = dark ? 'rgba(244,242,236,0.08)' : 'rgba(29,28,26,0.06)';
  const isThumb = h < 300;
  const fHead = Math.max(12, Math.round(h * (isThumb ? 0.08 : 0.048)));
  const fSub = Math.max(10, Math.round(h * (isThumb ? 0.062 : 0.038)));
  const fStatus = Math.max(10, Math.round(h * (isThumb ? 0.07 : 0.042)));

  ctx.save();
  roundRect(ctx, x, y, w, h, radius);
  ctx.clip();

  // 天空底
  const bgGrad = ctx.createLinearGradient(0, y, 0, y + h);
  if (dark) {
    bgGrad.addColorStop(0, 'rgba(16,20,38,0.92)');
    bgGrad.addColorStop(1, 'rgba(26,24,38,0.92)');
  } else {
    bgGrad.addColorStop(0, 'rgba(255,255,255,0.42)');
    bgGrad.addColorStop(1, 'rgba(29,28,26,0.05)');
  }
  ctx.fillStyle = bgGrad;
  ctx.fillRect(x, y, w, h);

  const maxD = 400;
  const maxH = 14;
  const padL = Math.max(34, w * 0.075);
  const padR = 14;
  const padT = isThumb ? 34 : Math.max(56, h * 0.17);
  const padB = isThumb ? 28 : Math.max(52, h * 0.17);
  const plotX = x + padL;
  const plotW = Math.max(10, w - padL - padR);
  const plotY = y + padT;
  const plotH = Math.max(10, h - padT - padB);
  const px = (d) => plotX + (Math.max(0, Math.min(maxD, d)) / maxD) * plotW;
  const py = (km) => plotY + (1 - Math.max(-1, Math.min(maxH, km)) / maxH) * plotH;

  // 高度标尺 + 网格
  ctx.font = `500 ${Math.max(10, fSub)}px ${FONT_MONO}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const hStep = isThumb ? 4 : 2;
  for (let hh = 0; hh <= maxH; hh += hStep) {
    const yy = Math.round(py(hh)) + 0.5;
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plotX, yy);
    ctx.lineTo(plotX + plotW, yy);
    ctx.stroke();
    ctx.fillStyle = sub;
    ctx.fillText(`${hh}`, plotX - 7, yy);
  }
  // 单位
  if (!isThumb) {
    ctx.save();
    ctx.translate(x + 16, plotY + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = sub;
    ctx.font = `500 ${Math.max(11, fSub)}px ${FONT_SANS}`;
    ctx.fillText('高度 km', 0, 0);
    ctx.restore();
  }

  // 地球弧面（真实曲率下垂）
  const rEff = 6371 * 1.17;
  const sagKm = (d) => rEff - Math.sqrt(rEff * rEff - d * d);
  ctx.beginPath();
  for (let d = 0; d <= maxD; d += 8) {
    const yy = py(-sagKm(d));
    if (d === 0) ctx.moveTo(px(d), yy); else ctx.lineTo(px(d), yy);
  }
  ctx.lineTo(px(maxD), y + h);
  ctx.lineTo(px(0), y + h);
  ctx.closePath();
  ctx.fillStyle = earthFill;
  ctx.fill();

  // 地表线
  ctx.strokeStyle = dark ? 'rgba(244,242,236,0.42)' : 'rgba(29,28,26,0.34)';
  ctx.lineWidth = Math.max(1.5, h * 0.008);
  ctx.beginPath();
  for (let d = 0; d <= maxD; d += 8) {
    const yy = py(-sagKm(d));
    if (d === 0) ctx.moveTo(px(d), yy); else ctx.lineTo(px(d), yy);
  }
  ctx.stroke();

  // 三层云
  const layers = [
    { key: 'cloudHigh', base: CLOUD_BASE_KM.high, top: CLOUD_TOP_KM.high, a: 0.42 },
    { key: 'cloudMid', base: CLOUD_BASE_KM.mid, top: CLOUD_TOP_KM.mid, a: 0.52 },
    { key: 'cloudLow', base: CLOUD_BASE_KM.low, top: CLOUD_TOP_KM.low, a: 0.62 },
  ];
  let hasCloud = false;
  for (const L of layers) {
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const cover = p[L.key] || 0;
      if (cover < 0.02) continue;
      hasCloud = true;
      const d0 = i === 0 ? 0 : (points[i - 1].distanceKm + p.distanceKm) / 2;
      const d1 = i === points.length - 1 ? maxD : (p.distanceKm + points[i + 1].distanceKm) / 2;
      const x0 = px(d0);
      const x1 = px(d1);
      const yTop = py(L.top);
      const yBot = py(L.base);
      ctx.fillStyle = dark
        ? `rgba(210,214,228,${Math.min(0.6, L.a * (0.25 + cover * 0.65))})`
        : `rgba(120,114,104,${Math.min(0.8, L.a * (0.3 + cover * 0.7))})`;
      ctx.fillRect(x0, yTop, Math.max(1.5, x1 - x0), Math.max(1, yBot - yTop));
    }
  }

  // 阳光切线光束（球面几何）
  const effElev = elev - horizon;
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(2, h * 0.011);
  ctx.globalAlpha = 0.9;
  ctx.beginPath();
  const STEPS = 64;
  for (let i = 0; i <= STEPS; i++) {
    const d = maxD * (i / STEPS);
    const beam = rayHeightKm(effElev, d, 0);
    const xx = px(d);
    const yy = py(beam);
    if (i === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy);
  }
  ctx.stroke();
  ctx.globalAlpha = 1;

  // 光束下方暖色光带
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i <= STEPS; i++) {
    const d = maxD * (i / STEPS);
    const yy = py(rayHeightKm(effElev, d, 0));
    if (i === 0) ctx.moveTo(px(d), yy); else ctx.lineTo(px(d), yy);
  }
  for (let i = STEPS; i >= 0; i--) {
    const d = maxD * (i / STEPS);
    ctx.lineTo(px(d), y + h);
  }
  ctx.closePath();
  const glow = hexToRgb(accent) || [217, 119, 87];
  const band = ctx.createLinearGradient(0, plotY, 0, y + h);
  band.addColorStop(0, rgbStr(glow, 0.0));
  band.addColorStop(1, rgbStr(glow, dark ? 0.22 : 0.14));
  ctx.fillStyle = band;
  ctx.fill();
  ctx.restore();

  // 距离刻度
  ctx.fillStyle = sub;
  ctx.font = `500 ${Math.max(10, fSub)}px ${FONT_MONO}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const tickY = y + h - padB + Math.max(6, h * 0.03);
  for (let d = 0; d <= maxD; d += 100) {
    const xx = px(d);
    ctx.strokeStyle = grid;
    ctx.beginPath();
    ctx.moveTo(xx, plotY);
    ctx.lineTo(xx, plotY + plotH);
    ctx.stroke();
    if (isThumb && d === 200) continue;
    if (d === 0) { ctx.textAlign = 'left'; ctx.fillText(`${d} km`, xx, tickY); }
    else if (d === maxD) { ctx.textAlign = 'right'; ctx.fillText(`${d} km`, xx, tickY); }
    else { ctx.textAlign = 'center'; ctx.fillText(`${d}`, xx, tickY); }
  }
  ctx.textAlign = 'left';

  // 观测者
  const e0Km = Math.max(0, (opts.observerElevationM ?? slot?.observerElevationM ?? 0) / 1000);
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(px(0), py(e0Km - sagKm(0)), Math.max(5, h * 0.02), 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = dark ? 'rgba(255,255,255,0.85)' : '#FFFFFF';
  ctx.lineWidth = 2;
  ctx.stroke();

  // 标题与状态标注
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = fg;
  ctx.font = `600 ${fHead}px ${FONT_SANS}`;
  ctx.fillText(isThumb ? '400 km 光路剖面' : '400 km 垂直大气光路剖面', x + 16, y + (isThumb ? 9 : 14));

  // 入射角标注（太阳高度角）
  ctx.font = `500 ${fSub}px ${FONT_MONO}`;
  ctx.fillStyle = sub;
  const incLabel = `入射角 ${elev.toFixed(1)}° · 地平遮挡 ${horizon.toFixed(1)}°`;
  ctx.fillText(incLabel, x + 16, y + (isThumb ? 9 + fHead + 5 : 14 + fHead + 8));

  // 状态标注（右上）
  let status = '云层挡光';
  let statusColor = dark ? 'rgba(232,160,162,0.95)' : '#C85A4A';
  if (slot?.isClearSky) {
    status = '晴空 · 无云可染';
    statusColor = dark ? 'rgba(154,163,220,0.95)' : '#5B6C99';
  } else if (hasCloud) {
    const blocked = (slot?.models || []).some((m) => m.blockedReason);
    if (blocked) { status = '云层挡光'; statusColor = dark ? 'rgba(232,160,162,0.95)' : '#C85A4A'; }
    else { status = '云层受光'; statusColor = dark ? 'rgba(232,180,130,0.95)' : '#D97757'; }
  } else {
    status = '晴空 · 无云可染';
    statusColor = dark ? 'rgba(154,163,220,0.95)' : '#5B6C99';
  }
  const swW = Math.max(8, h * (isThumb ? 0.045 : 0.032));
  ctx.fillStyle = accent;
  roundRect(ctx, x + w - 16 - swW, y + (isThumb ? 10 : 18), swW, swW, 3);
  ctx.fill();
  ctx.fillStyle = statusColor;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.font = `600 ${fStatus}px ${FONT_SANS}`;
  ctx.fillText(status, x + w - 16 - swW - 7, y + (isThumb ? 10 : 18));

  // 霞光主色标注（右下）——放到距离刻度下方独立一行，避免与 400 km 刻度重叠
  if (!isThumb) {
    ctx.fillStyle = sub;
    ctx.font = `500 ${fSub}px ${FONT_MONO}`;
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'left';
    ctx.fillText(`霞光 ${accent}`, x + 16, y + h - 8);
  }

  ctx.restore();
}

// ---------------------------------------------------------------- 模板公共片段

function authorLine(opts) {
  const author = typeof opts.author === 'string' ? opts.author.trim() : '';
  if (opts.showAuthor === false) return '';
  return author || DEFAULT_AUTHOR;
}

function drawBrandMark(ctx, x, y, r, color) {
  // 新品牌图标：地平线霞光弧线 + 太阳微光（与 web/assets/logo.svg 同构，无横线）
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';

  // 次级霞光弧（更细、更淡，垫在主弧下方）
  ctx.save();
  ctx.globalAlpha = 0.36;
  ctx.lineWidth = Math.max(1, r * 0.075);
  ctx.beginPath();
  ctx.arc(x, y + r * 0.52, r * 0.80, (205 * Math.PI) / 180, (335 * Math.PI) / 180, false);
  ctx.stroke();
  ctx.restore();

  // 主地平线霞光弧（圆头端点）
  ctx.lineWidth = Math.max(1.8, r * 0.175);
  ctx.beginPath();
  ctx.arc(x, y + r * 0.44, r * 0.88, (205 * Math.PI) / 180, (335 * Math.PI) / 180, false);
  ctx.stroke();

  // 太阳微光（实心圆，轻压在弧顶上方）
  ctx.beginPath();
  ctx.arc(x, y - r * 0.44, r * 0.21, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** 背景：晚霞渐变。 */
function paintSunsetBackground(ctx, w, h, glowHex) {
  const glow = hexToRgb(glowHex) || [217, 119, 87];
  const top = [46, 42, 78];
  const mid = mixRgb([92, 74, 120], glow, 0.35);
  const low = mixRgb(glow, [255, 214, 160], 0.3);
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, rgbStr(top));
  g.addColorStop(0.42, rgbStr(mid));
  g.addColorStop(0.72, rgbStr(glow, 0.96));
  g.addColorStop(0.88, rgbStr(low));
  g.addColorStop(1, rgbStr(mixRgb(low, [20, 18, 30], 0.55)));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // 地平线光晕
  const rg = ctx.createRadialGradient(w * 0.72, h * 0.72, 0, w * 0.72, h * 0.72, w * 0.9);
  rg.addColorStop(0, rgbStr(mixRgb(glow, [255, 240, 210], 0.5), 0.55));
  rg.addColorStop(1, rgbStr(glow, 0));
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, w, h);

  // 云带剪影
  const rnd = mulberry32(20261216);
  for (let i = 0; i < 26; i++) {
    const cx = rnd() * w;
    const cy = h * (0.3 + rnd() * 0.42);
    const cw = w * (0.12 + rnd() * 0.34);
    const ch = h * (0.008 + rnd() * 0.022);
    ctx.fillStyle = `rgba(255,236,214,${0.04 + rnd() * 0.08})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, cw, ch, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** 背景：暗夜星空。 */
function paintNightBackground(ctx, w, h) {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#070b18');
  g.addColorStop(0.55, '#0c1226');
  g.addColorStop(1, '#141a30');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const rnd = mulberry32(424242);
  const count = Math.round((w * h) / 5200);
  for (let i = 0; i < count; i++) {
    const x = rnd() * w;
    const y = rnd() * h * 0.85;
    const r = 0.4 + rnd() * 1.4;
    const a = 0.18 + rnd() * 0.72;
    ctx.fillStyle = `rgba(${220 + Math.floor(rnd() * 35)}, ${224 + Math.floor(rnd() * 30)}, 255, ${a.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // 银河淡带
  ctx.save();
  ctx.translate(w * 0.5, h * 0.4);
  ctx.rotate(-0.42);
  const mg = ctx.createLinearGradient(0, -h * 0.18, 0, h * 0.18);
  mg.addColorStop(0, 'rgba(120,140,220,0)');
  mg.addColorStop(0.5, 'rgba(140,160,235,0.12)');
  mg.addColorStop(1, 'rgba(120,140,220,0)');
  ctx.fillStyle = mg;
  ctx.fillRect(-w, -h * 0.18, w * 2, h * 0.36);
  ctx.restore();
}

/** 画小色卡行。 */
function drawChips(ctx, items, x, y, opts = {}) {
  const fg = opts.fg || INK;
  const bg = opts.bg || 'rgba(29,28,26,0.06)';
  const size = opts.size || 22;
  ctx.font = `500 ${size}px ${FONT_SANS}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  let cx = x;
  for (const item of items) {
    const text = String(item);
    const tw = ctx.measureText(text).width;
    const pw = tw + size * 1.1;
    const ph = size * 1.8;
    ctx.fillStyle = bg;
    roundRect(ctx, cx, y - ph / 2, pw, ph, ph / 2);
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.fillText(text, cx + size * 0.55, y + 1);
    cx += pw + size * 0.45;
  }
  return cx;
}

// ---------------------------------------------------------------- 模板 1：摄影杂志 9:16

function renderMagazine(ctx, vm, slot, opts) {
  const W = 1080;
  const H = 1920;
  const M = 88;
  const glow = posterGlow(slot);

  paintSunsetBackground(ctx, W, H, glow);

  // 顶部品牌行
  drawBrandMark(ctx, M + 18, 112, 18, 'rgba(255,255,255,0.92)');
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `600 34px ${FONT_SANS}`;
  ctx.fillText('afterglow', M + 52, 122);
  ctx.fillStyle = 'rgba(255,255,255,0.62)';
  ctx.font = `400 24px ${FONT_SANS}`;
  ctx.textAlign = 'right';
  ctx.fillText('全球霞光观赏预报', W - M, 122);

  // 大标题（地名）
  let y = 420;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 112px ${FONT_SERIF}`;
  y = wrapText(ctx, vm.name, M, y, W - M * 2, 122, 2);

  ctx.fillStyle = 'rgba(255,255,255,0.78)';
  ctx.font = `400 30px ${FONT_SANS}`;
  ctx.fillText(`${vm.coordsLabel} · ${vm.tzLabel}`, M, y + 10);
  y += 84;

  // 细线
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(M, y);
  ctx.lineTo(W - M, y);
  ctx.stroke();
  y += 62;

  // 时段
  ctx.fillStyle = 'rgba(255,255,255,0.86)';
  ctx.font = `600 32px ${FONT_SANS}`;
  ctx.fillText(`${slot.label} · ${slot.dateLabel} ${fmtClock(slot.whenLocal, opts.settings)}`, M, y);
  y += 72;

  // 结论
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 78px ${FONT_SANS}`;
  y = wrapText(ctx, slot.verdict || '—', M, y + 40, W - M * 2, 94, 3);

  // 评分圆标
  const scoreTxt = slot.score == null ? '—' : slot.score.toFixed(0);
  const cx = W - M - 120;
  const cy = y + 40;
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.beginPath();
  ctx.arc(cx, cy, 96, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, 96, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.font = `700 82px ${FONT_SANS}`;
  ctx.fillText(scoreTxt, cx, cy + 12);
  ctx.font = `500 22px ${FONT_SANS}`;
  ctx.fillStyle = 'rgba(255,255,255,0.78)';
  ctx.fillText('观赏指数 / 100', cx, cy + 54);
  ctx.textAlign = 'left';

  // 时间窗卡片
  const cardY = Math.max(y + 20, cy + 140);
  const cardH = 190;
  ctx.fillStyle = 'rgba(18,16,28,0.42)';
  roundRect(ctx, M, cardY, W - M * 2, cardH, 30);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = 2;
  roundRect(ctx, M, cardY, W - M * 2, cardH, 30);
  ctx.stroke();

  const ws = slot.summary?.bestWindowStart;
  const we = slot.summary?.bestWindowEnd;
  ctx.fillStyle = 'rgba(255,255,255,0.62)';
  ctx.font = `500 24px ${FONT_SANS}`;
  ctx.fillText('最佳出片时间窗', M + 40, cardY + 56);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 56px ${FONT_SANS}`;
  ctx.fillText(ws && we ? `${fmtClock(ws, opts.settings)} – ${fmtClock(we, opts.settings)}` : '—', M + 40, cardY + 126);
  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  ctx.font = `500 24px ${FONT_SANS}`;
  ctx.fillText(
    `最艳 ${fmtClock(slot.summary?.peakTime || '—', opts.settings)} · ${slot.azimuthZh || ''} ${Number.isFinite(slot.azimuthDeg) ? `${slot.azimuthDeg.toFixed(0)}°` : ''}`.trim(),
    M + 40,
    cardY + 166,
  );

  // 色卡
  const swY = cardY + cardH + 40;
  const swW = (W - M * 2 - 24) / 2;
  ctx.fillStyle = glow;
  roundRect(ctx, M, swY, swW, 150, 24);
  ctx.fill();
  ctx.fillStyle = readableOn(glow);
  ctx.font = `600 26px ${FONT_SANS}`;
  ctx.fillText('预测霞光主色', M + 30, swY + 58);
  ctx.font = `400 24px ${FONT_MONO}`;
  ctx.fillText(glow, M + 30, swY + 108);

  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  roundRect(ctx, M + swW + 24, swY, swW, 150, 24);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.62)';
  ctx.font = `500 24px ${FONT_SANS}`;
  ctx.fillText('太阳高度角', M + swW + 54, swY + 58);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 42px ${FONT_SANS}`;
  ctx.fillText(`${Number.isFinite(slot.elevationDeg) ? slot.elevationDeg.toFixed(1) : '—'}°`, M + swW + 54, swY + 108);

  // 剖面图（底部区域，保证不压署名）
  const author = authorLine(opts);
  const footH = author ? 150 : 80;
  const prY = swY + 150 + 44;
  const prH = Math.max(220, H - footH - prY - 10);
  drawProfileDiagram(ctx, slot, M, prY, W - M * 2, prH, {
    dark: true, accent: glow, radius: 28,
  });

  // 底部作者
  if (author) {
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    ctx.font = `500 24px ${FONT_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(author, W / 2, H - 62);
    ctx.textAlign = 'left';
  }
}

// ---------------------------------------------------------------- 模板 2：暗夜天文年历 4:5

function renderAstronomy(ctx, vm, slot, opts) {
  const W = 1080;
  const H = 1350;
  const M = 76;
  const glow = posterGlow(slot);

  paintNightBackground(ctx, W, H);

  // 品牌
  drawBrandMark(ctx, M + 16, 96, 16, 'rgba(244,242,236,0.88)');
  ctx.fillStyle = 'rgba(244,242,236,0.9)';
  ctx.font = `600 30px ${FONT_SANS}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillText('afterglow', M + 46, 106);
  ctx.fillStyle = 'rgba(196,192,180,0.66)';
  ctx.font = `400 22px ${FONT_MONO}`;
  ctx.textAlign = 'right';
  ctx.fillText('ASTRONOMY ALMANAC', W - M, 106);
  ctx.textAlign = 'left';

  // 日期大块
  const dateText = slot.dateLabel || '';
  const m = /(\d+)\s*月\s*(\d+)\s*日/.exec(dateText);
  const monthTxt = m ? m[1] : '—';
  const dayTxt = m ? m[2] : '—';
  let y = 240;
  ctx.fillStyle = 'rgba(244,242,236,0.96)';
  ctx.font = `700 150px ${FONT_SANS}`;
  ctx.fillText(dayTxt.padStart(2, '0'), M, y + 40);
  const dayW = ctx.measureText(dayTxt.padStart(2, '0')).width;
  ctx.fillStyle = 'rgba(196,192,180,0.8)';
  ctx.font = `500 34px ${FONT_SANS}`;
  ctx.fillText(`${monthTxt} 月`, M + dayW + 24, y - 30);
  ctx.fillStyle = 'rgba(244,242,236,0.92)';
  ctx.font = `700 54px ${FONT_SERIF}`;
  wrapText(ctx, vm.name, M + dayW + 24, y + 36, W - M * 2 - dayW - 24, 62, 2);

  // 右侧评分
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(196,192,180,0.7)';
  ctx.font = `500 22px ${FONT_SANS}`;
  ctx.fillText('观赏指数 / 100', W - M, 248);
  ctx.fillStyle = glow;
  ctx.font = `700 120px ${FONT_SANS}`;
  ctx.fillText(slot.score == null ? '—' : slot.score.toFixed(0), W - M, 372);
  ctx.textAlign = 'left';

  // 标签行
  y = 420;
  drawChips(ctx, [
    slot.label,
    `${fmtClock(slot.whenLocal, opts.settings)}`,
    slot.azimuthZh ? `${slot.azimuthZh} ${Number.isFinite(slot.azimuthDeg) ? `${slot.azimuthDeg.toFixed(0)}°` : ''}` : '—',
    `高度 ${Number.isFinite(slot.elevationDeg) ? `${slot.elevationDeg.toFixed(1)}°` : '—'}`,
  ], M, y, { fg: 'rgba(244,242,236,0.92)', bg: 'rgba(244,242,236,0.10)', size: 22 });

  // 结论
  y += 62;
  ctx.fillStyle = 'rgba(244,242,236,0.96)';
  ctx.font = `600 46px ${FONT_SANS}`;
  y = wrapText(ctx, slot.verdict || '—', M, y + 16, W - M * 2, 58, 2);

  // 光路剖面
  const prY = y + 36;
  const prH = 380;
  drawProfileDiagram(ctx, slot, M, prY, W - M * 2, prH, { dark: true, accent: glow, radius: 24 });

  // 晨昏时间轴（标注）
  const tlY = prY + prH + 56;
  ctx.fillStyle = 'rgba(196,192,180,0.7)';
  ctx.font = `500 22px ${FONT_MONO}`;
  ctx.fillText('晨昏时刻', M, tlY - 22);
  const marks = slot.marks || [];
  if (marks.length) {
    const t0 = marks[0].atMs;
    const t1 = marks[marks.length - 1].atMs;
    const span = Math.max(1, t1 - t0);
    ctx.strokeStyle = 'rgba(244,242,236,0.22)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(M, tlY + 34);
    ctx.lineTo(W - M, tlY + 34);
    ctx.stroke();
    const placed = [];
    for (const mk of marks) {
      const x = M + ((mk.atMs - t0) / span) * (W - M * 2);
      let row = 0;
      while (placed.some((q) => q.row === row && Math.abs(q.x - x) < 76)) row++;
      placed.push({ x, row });
      const yy = tlY + 34 + row * 46;
      ctx.fillStyle = 'rgba(244,242,236,0.9)';
      ctx.beginPath();
      ctx.arc(x, tlY + 34, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(196,192,180,0.85)';
      ctx.textAlign = 'center';
      ctx.font = `500 18px ${FONT_SANS}`;
      ctx.fillText(mk.name, x, yy + 32);
      ctx.fillStyle = 'rgba(244,242,236,0.9)';
      ctx.font = `500 18px ${FONT_MONO}`;
      ctx.fillText(fmtClock(mk.time, opts.settings), x, yy + 58);
      ctx.font = `500 18px ${FONT_SANS}`;
      ctx.textAlign = 'left';
    }
  }

  // 最佳窗口
  const ws = slot.summary?.bestWindowStart;
  const we = slot.summary?.bestWindowEnd;
  const author = authorLine(opts);
  const footY = H - (author ? 96 : 54);
  ctx.fillStyle = 'rgba(244,242,236,0.8)';
  ctx.font = `500 24px ${FONT_SANS}`;
  ctx.fillText(
    ws && we
      ? `最佳出片 ${fmtClock(ws, opts.settings)} – ${fmtClock(we, opts.settings)}${slot.summary?.peakTime ? ` · 最艳 ${fmtClock(slot.summary.peakTime, opts.settings)}` : ''}`
      : '暂无最佳出片窗口',
    M, footY,
  );
  if (author) {
    ctx.fillStyle = 'rgba(196,192,180,0.62)';
    ctx.font = `400 21px ${FONT_SANS}`;
    ctx.textAlign = 'right';
    ctx.fillText(author, W - M, footY);
    ctx.textAlign = 'left';
  }
}

// ---------------------------------------------------------------- 模板 3：宽银幕 16:9

function renderCinema(ctx, vm, slot, opts) {
  const W = 1920;
  const H = 1080;
  const M = 96;
  const glow = posterGlow(slot);

  paintSunsetBackground(ctx, W, H, glow);

  // 上下黑边（2.39:1 观感）
  ctx.fillStyle = '#08070c';
  ctx.fillRect(0, 0, W, 54);
  ctx.fillRect(0, H - 54, W, 54);

  // 左侧信息
  drawBrandMark(ctx, M + 18, 124, 18, 'rgba(255,255,255,0.92)');
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.font = `600 30px ${FONT_SANS}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillText('afterglow', M + 50, 134);
  ctx.fillStyle = 'rgba(255,255,255,0.62)';
  ctx.font = `400 22px ${FONT_SANS}`;
  ctx.fillText('全球霞光观赏预报', M + 206, 134);

  let y = 300;
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 96px ${FONT_SERIF}`;
  y = wrapText(ctx, vm.name, M, y, W * 0.52, 108, 2);
  ctx.fillStyle = 'rgba(255,255,255,0.78)';
  ctx.font = `400 26px ${FONT_SANS}`;
  ctx.fillText(`${vm.coordsLabel} · ${vm.tzLabel}`, M, y + 6);
  y += 74;

  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.font = `600 30px ${FONT_SANS}`;
  ctx.fillText(`${slot.label} · ${slot.dateLabel} ${fmtClock(slot.whenLocal, opts.settings)}`, M, y);
  y += 78;

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 62px ${FONT_SANS}`;
  y = wrapText(ctx, slot.verdict || '—', M, y + 20, W * 0.5, 76, 2);

  // 左下时间窗 + 分数
  const ws = slot.summary?.bestWindowStart;
  const we = slot.summary?.bestWindowEnd;
  const bottomY = H - 200;
  ctx.fillStyle = 'rgba(18,16,28,0.42)';
  roundRect(ctx, M, bottomY, 520, 128, 24);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.62)';
  ctx.font = `500 21px ${FONT_SANS}`;
  ctx.fillText('最佳出片时间窗', M + 32, bottomY + 44);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 46px ${FONT_SANS}`;
  ctx.fillText(ws && we ? `${fmtClock(ws, opts.settings)} – ${fmtClock(we, opts.settings)}` : '—', M + 32, bottomY + 100);

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(255,255,255,0.64)';
  ctx.font = `500 22px ${FONT_SANS}`;
  ctx.fillText('观赏指数 / 100', W - M, bottomY + 26);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 88px ${FONT_SANS}`;
  ctx.fillText(slot.score == null ? '—' : slot.score.toFixed(0), W - M, bottomY + 112);
  ctx.textAlign = 'left';

  // 右侧剖面
  const prW = W * 0.38;
  const prX = W - M - prW;
  const prY = 250;
  const prH = 440;
  drawProfileDiagram(ctx, slot, prX, prY, prW, prH, { dark: true, accent: glow, radius: 26 });

  // 色卡条
  const swY = prY + prH + 34;
  ctx.fillStyle = glow;
  roundRect(ctx, prX, swY, prW * 0.48, 78, 18);
  ctx.fill();
  ctx.fillStyle = readableOn(glow);
  ctx.font = `600 22px ${FONT_SANS}`;
  ctx.fillText('预测霞光', prX + 22, swY + 32);
  ctx.font = `400 20px ${FONT_MONO}`;
  ctx.fillText(glow, prX + 22, swY + 60);

  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  roundRect(ctx, prX + prW * 0.52, swY, prW * 0.48, 78, 18);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.66)';
  ctx.font = `500 21px ${FONT_SANS}`;
  ctx.fillText('太阳高度角', prX + prW * 0.52 + 22, swY + 32);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 32px ${FONT_SANS}`;
  ctx.fillText(`${Number.isFinite(slot.elevationDeg) ? slot.elevationDeg.toFixed(1) : '—'}°`, prX + prW * 0.52 + 22, swY + 64);

  // 作者
  const author = authorLine(opts);
  if (author) {
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    ctx.font = `500 22px ${FONT_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(author, W / 2, H - 86);
    ctx.textAlign = 'left';
  }
}

// ---------------------------------------------------------------- 模板 4：透明底水印条

function renderWatermark(ctx, vm, slot, opts) {
  const W = 1600;
  const H = 360;
  const glow = posterGlow(slot);

  // 透明底：只画一条半透明深色水印条 + 左侧色条
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(14,13,18,0.56)';
  roundRect(ctx, 24, 60, W - 48, H - 120, 44);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 2;
  roundRect(ctx, 24, 60, W - 48, H - 120, 44);
  ctx.stroke();

  // 左侧渐变色条
  const bar = ctx.createLinearGradient(56, 96, 56, H - 96);
  bar.addColorStop(0, glow);
  bar.addColorStop(1, rgbStr(mixRgb(hexToRgb(glow) || [217, 119, 87], [255, 240, 210], 0.4), 0.9));
  ctx.fillStyle = bar;
  roundRect(ctx, 56, 96, 14, H - 192, 7);
  ctx.fill();

  // logo
  drawBrandMark(ctx, 128, H / 2, 30, 'rgba(255,255,255,0.94)');

  // 地名
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 56px ${FONT_SERIF}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillText(vm.name, 186, H / 2 - 8);

  // 副行
  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  ctx.font = `500 26px ${FONT_SANS}`;
  const ws = slot.summary?.bestWindowStart;
  const we = slot.summary?.bestWindowEnd;
  ctx.fillText(
    `${slot.label} · ${slot.dateLabel} ${fmtClock(slot.whenLocal, opts.settings)} · 评分 ${slot.score == null ? '—' : slot.score.toFixed(0)}`
      + (ws && we ? ` · 最佳 ${fmtClock(ws, opts.settings)}–${fmtClock(we, opts.settings)}` : ''),
    186, H / 2 + 46,
  );

  // 右侧霞光色点 + 作者
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(W - 96, H / 2 - 18, 16, 0, Math.PI * 2);
  ctx.fill();
  const author = authorLine(opts);
  if (author) {
    ctx.fillStyle = 'rgba(255,255,255,0.86)';
    ctx.font = `500 24px ${FONT_SANS}`;
    ctx.textAlign = 'right';
    ctx.fillText(author, W - 76, H / 2 + 34);
    ctx.textAlign = 'left';
  }
}

const RENDERERS = {
  magazine: renderMagazine,
  astronomy: renderAstronomy,
  cinema: renderCinema,
  watermark: renderWatermark,
};

/**
 * 渲染指定模板。
 *
 * @param {Object} vm
 * @param {Object} slot
 * @param {Object} [opts]
 * @param {string} [opts.template='magazine']
 * @param {string} [opts.author]
 * @param {boolean} [opts.showAuthor=true]
 * @param {Object} [opts.settings]
 * @returns {HTMLCanvasElement}
 */
export function renderPoster(vm, slot, opts = {}) {
  const tpl = TEMPLATES.find((t) => t.id === opts.template) || TEMPLATES[0];
  const canvas = document.createElement('canvas');
  canvas.width = tpl.width;
  canvas.height = tpl.height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, tpl.width, tpl.height);
  const renderOpts = { ...opts, observerElevationM: vm?.elevationM ?? 0 };
  (RENDERERS[tpl.id] || renderMagazine)(ctx, vm, slot, renderOpts);
  return canvas;
}

/** 渲染并转成 Blob。 */
export async function renderPosterBlob(vm, slot, opts = {}) {
  const canvas = renderPoster(vm, slot, opts);
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  if (!blob) throw new Error('海报生成失败');
  return { blob, canvas };
}

/** 下载 Blob。 */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 导出 PNG 并触发下载。
 *
 * @param {Object} vm
 * @param {Object} slot
 * @param {Object} [opts] 同 renderPoster
 * @returns {Promise<string>} 下载的文件名
 */
export async function exportPoster(vm, slot, opts = {}) {
  const template = opts.template || 'magazine';
  const { blob } = await renderPosterBlob(vm, slot, opts);
  const safe = (vm.name || 'afterglow').replace(/[\\/:*?"<>|]/g, '_');
  const filename = `afterglow-${template}-${safe}-${slot.key}.png`;
  downloadBlob(blob, filename);
  return filename;
}

/** 导出原始 JSON。 */
export function buildExportJson(vm, slot) {
  return JSON.stringify({
    generatedAt: vm.generatedAt instanceof Date ? vm.generatedAt.toISOString() : vm.generatedAt,
    site: {
      name: vm.name,
      latitude: vm.latitude,
      longitude: vm.longitude,
      coordsLabel: vm.coordsLabel,
      utcOffsetHours: vm.utcOffsetHours,
      tzLabel: vm.tzLabel,
      elevationM: vm.elevationM,
    },
    slot: {
      key: slot.key,
      label: slot.label,
      dateLabel: slot.dateLabel,
      whenLocal: slot.whenLocal,
      score: slot.score,
      verdict: slot.verdict,
      confidence: slot.confidence,
      confidenceLabel: slot.confidenceLabel || null,
      confidenceReasons: slot.confidenceReasons || [],
      sourceModel: slot.sourceModel || null,
      sourceLabel: slot.sourceLabel || null,
      isBackup: !!slot.isBackup,
      dataQuality: slot.dataQuality || null,
      dataFetchedAt: vm.dataFetchedAt || null,
      elevationDeg: slot.elevationDeg,
      azimuthDeg: slot.azimuthDeg,
      azimuthZh: slot.azimuthZh,
      isClearSky: slot.isClearSky,
      skyType: slot.skyType,
      peakColor: slot.peakColor,
      summary: slot.summary,
      models: slot.models,
      diagnosis: slot.diagnosis,
      profilePoints: slot.profilePoints,
      timeline: slot.timeline,
    },
    climate: vm.climate,
  }, null, 2);
}
