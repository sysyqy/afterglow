/**
 * 界面渲染与交互绑定。
 *
 * 只消费 ViewModel，不直接碰引擎返回结构。
 * Phase 3 换视觉时只改这个文件和 CSS，不动引擎与数据层。
 */

import { MODE_LABELS, MODES } from '../state/theme.js?v=202612160301';
import { MODEL_LABELS } from '../services/weather.js?v=202612160301';
import { createProfileCanvas } from './profile-canvas.js?v=202612160301';
import { exportPoster } from './poster-export.js?v=202612160301';
import { SLOTS } from './viewmodel.js?v=202612160301';

const $ = (id) => document.getElementById(id);

/** HTML 转义。 */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

/** 天气代码 → 中文描述（WMO）。 */
function weatherText(code) {
  const map = {
    0: '晴', 1: '少云', 2: '多云', 3: '阴',
    45: '雾', 48: '雾凇', 51: '毛毛雨', 53: '毛毛雨', 55: '毛毛雨',
    61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
    71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
    80: '阵雨', 81: '阵雨', 82: '强阵雨', 85: '阵雪', 86: '阵雪',
    95: '雷阵雨', 96: '雷阵雨', 99: '强雷阵雨',
  };
  return map[code] ?? '—';
}

/** AQI → 等级（美国 EPA 0–500 分档，对应接口 us_aqi）。 */
function aqiLevel(v) {
  if (v == null) return null;
  if (v <= 50) return { text: '优', cls: 'good' };
  if (v <= 100) return { text: '良', cls: 'good' };
  if (v <= 150) return { text: '轻度污染', cls: 'warn' };
  if (v <= 200) return { text: '中度污染', cls: 'warn' };
  if (v <= 300) return { text: '重度污染', cls: 'bad' };
  return { text: '严重污染', cls: 'bad' };
}

/** 按 UTC 偏移把 Date 格式化成 HH:mm（不依赖浏览器时区）。 */
function fmtLocalHHMM(date, utcOffsetHours) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const tz = Number.isFinite(utcOffsetHours) ? utcOffsetHours : 0;
  const d = new Date(date.getTime() + tz * 3600e3);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** 置信度 → 文案。 */
const CONFIDENCE_TEXT = {
  high: '三模型高共识',
  medium: '中等分歧',
  low: '分歧很大',
  unknown: '模型不足',
};

/**
 * 创建渲染器。
 *
 * @param {Object} opts
 * @returns {Object}
 */
export function createRenderer({
  onSlotPick, onThemeSwitch, onLocate, onSatelliteToggle, onSearchPick, onRetry,
}) {
  const els = {
    panel: $('panel'),
    panelScroll: $('panel-scroll'),
    placeName: $('place-name'),
    placeMeta: $('place-meta'),
    placeUpdated: $('place-updated'),
    verdict: $('verdict'),
    slots: $('slots'),
    models: $('models'),
    timeline: $('timeline'),
    profile: $('profile'),
    profileCanvas: $('profile-canvas'),
    profileTip: $('profile-tip'),
    swatches: $('swatches'),
    climate: $('climate'),
    status: $('status'),
    empty: $('empty-state'),
    content: $('panel-content'),
    footer: $('panel-footer'),
    btnPoster: $('btn-poster'),
    btnSatellite: $('btn-satellite'),
    btnLocate: $('btn-locate'),
    themeSeg: $('theme-seg'),
    searchInput: $('search'),
    searchList: $('search-results'),
    satelliteBar: $('satellite-bar'),
    toast: $('toast'),
    handle: $('drawer-handle'),
  };

  let currentVm = null;
  let currentSlotKey = null;
  let profile = null;
  let toastTimer = null;

  // ---------------------------------------------------------------- 提示条
  function toast(msg) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('is-visible'), 2600);
  }

  function setStatus(msg, isError = false) {
    if (!els.status) return;
    els.status.textContent = msg || '';
    els.status.classList.toggle('is-error', isError);
  }

  /** 清空旧地点留下的光路剖面画布与悬浮提示。 */
  function clearProfile() {
    if (els.profileTip) els.profileTip.hidden = true;
    if (profile?.clear) {
      profile.clear();
      return;
    }
    if (els.profileCanvas) {
      const ctx = els.profileCanvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, els.profileCanvas.width, els.profileCanvas.height);
    }
  }

  // ---------------------------------------------------------------- 空态
  function renderEmpty(title, hint) {
    clearProfile();
    els.empty.hidden = false;
    els.content.hidden = true;
    els.footer.hidden = true;
    $('empty-title').textContent = title;
    $('empty-hint').textContent = hint;
    // 面板顶部标题也要跟着换，否则会出现「正在定位…」配「请选择位置」
    // 这种自相矛盾的状态（真机截图确认）。
    const nameEl = $('place-name');
    if (nameEl) nameEl.textContent = title;
    const metaEl = $('place-meta');
    if (metaEl) metaEl.textContent = '';
    // #18：空态时旧城市的气候胶囊和更新时间还留着，会显示上一个城市的湿度/能见度
    if (els.climate) { els.climate.innerHTML = ''; els.climate.hidden = true; }
    if (els.placeUpdated) { els.placeUpdated.textContent = ''; els.placeUpdated.hidden = true; }
    setStatus('');
  }

  // ---------------------------------------------------------------- 微气候胶囊
  function renderClimate(vm) {
    const c = vm.climate || {};
    const items = [];
    if (c.temperatureC != null) {
      items.push(`<span class="climate-item"><strong class="tnum">${c.temperatureC.toFixed(1)}°C</strong></span>`);
    }
    // 数据层字段名已改：weatherText（不再是 weatherCode）、
    // visibilityKm / gfsVisibilityM（不再是 visibilityM）。
    if (c.weatherText) {
      items.push(`<span class="climate-item">${esc(c.weatherText)}</span>`);
    } else if (c.weatherCode != null) {
      items.push(`<span class="climate-item">${esc(weatherText(c.weatherCode))}</span>`);
    }
    const visKm = c.visibilityKm != null ? c.visibilityKm
      : (c.gfsVisibilityM != null ? c.gfsVisibilityM / 1000 : (c.visibilityM != null ? c.visibilityM / 1000 : null));
    if (visKm != null) {
      items.push(`<span class="climate-item">能见度 <strong class="tnum">${visKm.toFixed(0)}</strong> km</span>`);
    }
    if (c.windSpeedMs != null) {
      items.push(`<span class="climate-item">风 <strong class="tnum">${c.windSpeedMs.toFixed(1)}</strong> m/s</span>`);
    }
    if (c.humidity != null) {
      items.push(`<span class="climate-item">湿度 <strong class="tnum">${c.humidity.toFixed(0)}</strong>%</span>`);
    }
    if (c.aqi != null) {
      const lv = aqiLevel(c.aqi);
      items.push(`<span class="climate-item">AQI <strong class="tnum">${c.aqi.toFixed(0)}</strong> ${lv ? lv.text : ''}</span>`);
    }
    els.climate.innerHTML = items.join('<span class="climate-sep"></span>');
    els.climate.hidden = items.length === 0;
  }

  // ---------------------------------------------------------------- 四个时段
  function renderSlots(vm) {
    els.slots.innerHTML = vm.slots.map((s) => {
      const selected = s.key === currentSlotKey;
      const isZero = !s.empty && s.score !== null && s.score !== undefined && s.score < 0.5;
      // 第 6.3 节：0 分给明确文案，不是一个灰条
      const score = s.empty ? '—' : (s.score == null ? '—' : (isZero ? '别出门' : s.score.toFixed(0)));
      const when = s.empty ? '无事件' : s.whenLocal;
      // 卡片上必须写清「今/明」：用户反馈「别出门，红光被挡死了」不知道说的是今早还是明早。
      const dayTag = s.key.startsWith('tomorrow') ? '明' : '今';
      const kindTag = s.kind === 'sunrise' ? '朝' : '晚';
      return `
        <button class="slot ${s.empty ? 'is-empty' : ''}" type="button"
                role="tab" aria-selected="${selected}" data-key="${esc(s.key)}"
                data-score="${isZero ? 'zero' : 'normal'}">
          <span class="slot-kind">${dayTag}${kindTag}</span>
          <span class="slot-when tnum">${esc(s.empty ? '—' : when)}</span>
          <span class="slot-score tnum" data-zero="${isZero}">${esc(score)}</span>
        </button>`;
    }).join('');

    for (const btn of els.slots.querySelectorAll('.slot')) {
      btn.addEventListener('click', () => {
        const key = btn.dataset.key;
        if (key !== currentSlotKey) onSlotPick(key);
      });
    }
  }

  // ---------------------------------------------------------------- 结论与诊断
  function renderVerdict(slot) {
    const conf = slot.confidence || 'unknown';
    els.verdict.innerHTML = `
      <span class="verdict-label">${esc(slot.label)} · ${esc(slot.dateLabel)} ${esc(slot.whenLocal)}</span>
      <p class="verdict-text">${esc(slot.verdict || '—')}</p>
      <span class="confidence-chip" data-level="${esc(conf)}">
        ${esc(CONFIDENCE_TEXT[conf] || conf)}
        ${slot.spreadPoints > 0 ? ` · 极差 ${slot.spreadPoints.toFixed(0)} 分` : ''}
      </span>`;

    const diag = (slot.diagnosis || []).map((d) => `<li>${esc(d)}</li>`).join('');
    const ul = $('diagnosis');
    if (ul) {
      ul.innerHTML = diag;
      ul.hidden = !diag;
    }
  }

  // ---------------------------------------------------------------- 三模型
  function renderModels(slot) {
    const models = slot.models || [];
    // 三个模型常常给出同一句诊断（比如三个都是"头顶 85 km 内低云达 100%"），
    // 每行都重复一遍会占掉半屏。相同的文案只在出现多次时合并成一行显示，
    // 各模型自己的分数与进度条保留。
    const reasonCount = new Map();
    for (const m of models) {
      if (m.blockedReason) reasonCount.set(m.blockedReason, (reasonCount.get(m.blockedReason) || 0) + 1);
    }
    const shown = new Set();
    const rows = models.map((m) => {
      const missing = m.score == null;
      const blocked = m.blockedReason ? 'is-blocked' : '';
      const w = missing ? 0 : Math.max(0, Math.min(100, m.score));
      let blockHtml = '';
      if (m.blockedReason) {
        if (reasonCount.get(m.blockedReason) > 1) {
          // 重复文案只在第一处显示一次
          if (!shown.has(m.blockedReason)) {
            shown.add(m.blockedReason);
            blockHtml = `<div class="model-block model-block-shared">${esc(m.blockedReason)}</div>`;
          }
        } else {
          blockHtml = `<div class="model-block">${esc(m.blockedReason)}</div>`;
        }
      }
      return `
        <div class="model-row ${missing ? 'is-missing' : ''} ${blocked}">
          <span class="model-name">${esc(m.label)}</span>
          <div class="model-bar"><div class="model-bar-fill" style="width:${w.toFixed(1)}%"></div></div>
          <span class="model-score tnum">${missing ? '—' : m.score.toFixed(0)}</span>
          ${blockHtml}
        </div>`;
    }).join('');
    els.models.innerHTML = rows;
  }

  // ---------------------------------------------------------------- 时间轴
  function renderTimeline(slot, vm) {
    const marks = slot.marks || [];
    const ws = slot.summary?.bestWindowStart;
    const we = slot.summary?.bestWindowEnd;
    const peak = slot.summary?.peakTime;

    if (!marks.length) {
      els.timeline.innerHTML = '<p class="section-note">该时段没有可展示的晨昏时刻</p>';
      return;
    }

    // 以时间戳定横轴位置
    const t0 = marks[0].atMs;
    const t1 = marks[marks.length - 1].atMs;
    const span = Math.max(1, t1 - t0);
    const pct = (ms) => ((ms - t0) / span) * 100;

    // 最佳窗口在 marks 之间插值
    let windowHtml = '';
    if (ws && we && slot.timeline?.length) {
      const f0 = slot.timeline.find((f) => f.localTime === ws);
      const f1 = slot.timeline.find((f) => f.localTime === we);
      if (f0 && f1) {
        const a = new Date(f0.utcIso).getTime();
        const b = new Date(f1.utcIso).getTime();
        const left = Math.max(0, Math.min(100, pct(a)));
        const right = Math.max(0, Math.min(100, pct(b)));
        windowHtml = `<div class="timeline-window" style="left:${left.toFixed(1)}%;width:${Math.max(2, right - left).toFixed(1)}%"></div>`;
      }
    }

    // 现在指针
    let nowHtml = '';
    const nowMs = vm.generatedAt.getTime();
    if (nowMs >= t0 && nowMs <= t1) {
      nowHtml = `<div class="timeline-now" style="left:${pct(nowMs).toFixed(1)}%"></div>`;
    }

    // 相邻标注太近会压在一起（实测"蓝调尽"与"天文暮"重叠）。
    // 优先保证六个时刻都在：先按名称优先级排（日出/日落 > 蓝调 > 天文），
    // 间距不足 8% 时才舍弃低优先级的那个。
    // 相邻标注挤在一起时**不舍弃**，改放第二行——六个时刻都有用，
    // 筛掉「蓝调始」会让时间轴缺一个关键节点。
    const placed = [];
    const rowOf = new Map();
    for (const m of marks) {
      const x = pct(m.atMs);
      let row = 0;
      while (placed.some((q) => q.row === row && Math.abs(q.x - x) < 13)) row++;
      placed.push({ x, row });
      rowOf.set(m.name, row);
    }
    const marksHtml = marks.map((m) => {
      const x = pct(m.atMs);
      const row = rowOf.get(m.name) || 0;
      return `
      <div class="timeline-mark" data-row="${row}" style="left:${x.toFixed(1)}%">
        <span class="timeline-mark-name">${esc(m.name)}</span>
        <span class="timeline-mark-time">${esc(m.time)}</span>
      </div>`;
    }).join('');

    const label = ws && we
      ? `最佳出片 <strong class="tnum">${esc(ws)} – ${esc(we)}</strong>`
      + (peak ? ` · 最艳 <strong class="tnum">${esc(peak)}</strong>` : '')
      : '暂无最佳出片时间窗';

    els.timeline.innerHTML = `
      <div class="timeline-track">${windowHtml}${nowHtml}</div>
      <div class="timeline-marks">${marksHtml}</div>
      <p class="timeline-window-label">${label}</p>`;
  }

  // ---------------------------------------------------------------- 色卡
  function renderSwatches(slot) {
    const glow = slot.peakColor || '#8A867C';
    const isLight = isLightColor(glow);
    els.swatches.innerHTML = `
      <div class="swatch ${isLight ? 'is-light' : ''}" style="background:${esc(glow)}">
        <span class="swatch-label">预测霞光主色</span>
        <span class="swatch-hex">${esc(glow)}</span>
      </div>
      <div class="swatch is-light" style="background:var(--surface-sunken)">
        <span class="swatch-label" style="color:var(--text)">最艳时刻</span>
        <span class="swatch-hex" style="color:var(--text-secondary)">${esc(slot.summary?.peakTime || '—')}</span>
      </div>`;
  }

  function isLightColor(hex) {
    const m = /^#?([\da-f]{6})$/i.exec(hex || '');
    if (!m) return false;
    const n = parseInt(m[1], 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) > 168;
  }

  // ---------------------------------------------------------------- 剖面图
  function renderProfile(slot, vm) {
    if (!profile) {
      profile = createProfileCanvas({ canvas: els.profileCanvas, tip: els.profileTip });
    }
    profile.draw({
      points: slot.profilePoints || [],
      sunElevationDeg: slot.elevationDeg ?? -2,
      horizonDeg: slot.terrain?.horizonDeg ?? 0,
      // #4：旧版把地平线俯角 dipDeg 当成纬度弧长乘 111000，100 m 海拔算出 32.9 km，
      // 观测点直接飞出 14 km 纵轴顶部。直接用 vm.elevationM。
      observerElevationM: Number.isFinite(vm?.elevationM) ? vm.elevationM : 0,
    });
  }

  // ---------------------------------------------------------------- 主题开关
  // 滑块状态（第 4.4 节）
  let pill = null;
  let lastPillX = 0;
  let glideTimer = null;

  /**
   * 第 4.4 节：拉伸—压扁—回弹。
   *
   * 滑块横向拉长再压扁，170ms 后弹回原形。
   * cubic-bezier(0.22, 1.24, 0.36, 1) 里的 1.24 就是回弹来源。
   */
  function moveThemePill(targetBtn, instant = false) {
    if (!pill || !targetBtn) return;
    const x = targetBtn.offsetLeft;
    const w = targetBtn.offsetWidth;
    if (w <= 0) return;

    if (instant) {
      lastPillX = x;
      pill.style.transition = 'none';
      pill.style.width = `${w}px`;
      pill.style.transform = `translateX(${x}px)`;
      pill.classList.add('ready');
      void pill.offsetWidth;
      pill.style.transition = '';
      return;
    }

    // travel 是滑块这一次的位移。lastPillX 在 instant 就位时已写过，
    // 但如果按钮宽度变化或首次点击，travel 可能算成 0——那样就没有形变。
    // 这里兜底：位移太小时按最小可见形变处理，保证 Q 弹手感始终存在。
    let travel = Math.abs(x - lastPillX);
    if (travel < 8) travel = 56;
    lastPillX = x;
    const stretchX = 1 + Math.min(0.22, travel / 680);
    const squashY = Math.max(0.86, 1 - (stretchX - 1) * 0.6);

    pill.classList.add('ready');
    pill.classList.remove('gliding');
    void pill.offsetWidth;
    pill.classList.add('gliding');

    pill.style.width = `${w}px`;
    pill.style.transform = `translateX(${x}px) scaleX(${stretchX.toFixed(3)}) scaleY(${squashY.toFixed(3)})`;
    clearTimeout(glideTimer);
    glideTimer = setTimeout(() => {
      pill.style.transform = `translateX(${x}px) scaleX(1) scaleY(1)`;
      pill.classList.remove('gliding');
    }, 170);
  }

  /** 第 1、4 节：两档切换器 + 液态玻璃滑块（自动档已移除）。 */
  function renderThemeSeg(mode) {
    if (!els.themeSeg) return;
    els.themeSeg.classList.add('theme-seg');
    els.themeSeg.innerHTML = '<span class="theme-pill" aria-hidden="true"></span>'
      + MODES.map((m) => `
      <button class="segmented-btn" type="button" data-mode="${m}"
              aria-pressed="${m === mode}">${esc(MODE_LABELS[m])}</button>`).join('');
    pill = els.themeSeg.querySelector('.theme-pill');
    for (const b of els.themeSeg.querySelectorAll('.segmented-btn')) {
      b.addEventListener('click', () => {
        moveThemePill(b);
        onThemeSwitch(b.dataset.mode, b);
      });
    }
    // 首帧直接就位，不播动画
    const active = els.themeSeg.querySelector('.segmented-btn[aria-pressed="true"]');
    if (active) requestAnimationFrame(() => moveThemePill(active, true));
  }

  // ---------------------------------------------------------------- 抽屉
  // 三段式抽屉的 translateY 百分比（值越大小，露出越少）。
  // mid 从 0.26 调到 0.46：0.26 会露出 74% 屏高（624px），把地图和
  // 气候角标整个盖住（线上移动端截图确认）。0.46 露出 54%（456px），
  // 地图 + 角标 + 判决卡 + 时段卡都可见，往下拖可看全部。
  const SNAP = { low: 0.72, mid: 0.46, high: 0.06 };
  let snap = 'mid';
  let dragging = false;
  let dragStartY = 0;
  let dragStartTranslate = 0;

  const isMobile = () => window.matchMedia('(max-width: 768px)').matches;

  // 抽屉目标位移（像素）：面板高度超过「想露出的高度」时下移超出部分。
  // applySnap 与拖拽起始共用它，避免两套基准差 ~100px 导致手指一碰就跳（#11）。
  function snapOffset(next) {
    const panelH = els.panel.offsetHeight || 0;
    const wantShown = Math.round((1 - SNAP[next]) * window.innerHeight);
    return Math.max(0, panelH - wantShown);
  }

  function applySnap(next, animate = true) {
    snap = next;
    if (!isMobile()) {
      els.panel.style.transform = '';
      els.panel.removeAttribute('data-snap');
      document.documentElement.style.setProperty('--drawer-h', '0px');
      return;
    }
    els.panel.setAttribute('data-snap', next);
    els.panel.classList.toggle('is-dragging', !animate);
    // 位移量 = 面板自身高度 − 想露出的高度（都按像素算）。
    //
    // 面板是 bottom:0 + max-height:88vh 定位：内容少时 offsetHeight 就是
    // 内容高（426px 左右），内容多时能撑到 88vh（692px）。
    // 旧版直接 max(0, panelH − wantShown) 会让「内容矮」时 offset=0，
    // 于是面板整个露出来、盖住地图和气候角标（线上移动端截图确认）。
    // 所以先把面板高度钉到「想让出的高度」上限：
    // panelH 超过 wantShown 时才往下移，露不出的部分靠 panel-scroll 滚动。
    const offset = snapOffset(next);
    els.panel.style.transform = `translateY(${offset}px)`;
    // Bug 3：把抽屉露出的高度写给 CSS 变量，缩放控件据此上移，
    // 保证任何状态下都不被抽屉盖住（真机截图里 - 号与指南针被压住大半）。
    const shown = Math.round((1 - SNAP[next]) * window.innerHeight);
    document.documentElement.style.setProperty('--drawer-h', `${shown}px`);
    if (animate) {
      setTimeout(() => els.panel.classList.remove('is-dragging'), 360);
    }
  }

  // 首屏初始化：原来只在拖拽/点击时调 applySnap，--drawer-h 是空的，
  // 缩放控件没上移（实测重叠 143px）。
  applySnap('mid', false);

  function bindDrawer() {
    if (!els.handle) return;
    const onStart = (e) => {
      if (!isMobile()) return;
      dragging = true;
      dragStartY = e.touches ? e.touches[0].clientY : e.clientY;
      dragStartTranslate = snapOffset(snap);
      els.panel.classList.add('is-dragging');
    };
    const onMove = (e) => {
      if (!dragging) return;
      const y = e.touches ? e.touches[0].clientY : e.clientY;
      const dy = y - dragStartY;
      const next = Math.max(0, Math.min(window.innerHeight * 0.9, dragStartTranslate + dy));
      els.panel.style.transform = `translateY(${next.toFixed(0)}px)`;
    };
    const onEnd = (e) => {
      if (!dragging) return;
      dragging = false;
      const y = e.changedTouches ? e.changedTouches[0].clientY : e.clientY;
      const dy = y - dragStartY;
      // 向上滑展开，向下滑收起
      if (dy < -40) applySnap(snap === 'low' ? 'mid' : 'high');
      else if (dy > 40) applySnap(snap === 'high' ? 'mid' : 'low');
      else applySnap(snap);
    };
    els.handle.addEventListener('touchstart', onStart, { passive: true });
    // 拖动手柄时阻止 iOS 下拉刷新/橡皮筋：必须 passive:false 才能 preventDefault
    els.handle.addEventListener('touchmove', (e) => {
      if (dragging) e.preventDefault();
      onMove(e);
    }, { passive: false });
    els.handle.addEventListener('touchend', onEnd);
    els.handle.addEventListener('mousedown', onStart);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onEnd);
  }

  // 视口变化时重算抽屉高度（转屏 / resize）——只注册这一处，旧版 bindDrawer 里重复了一次
  window.addEventListener('resize', () => applySnap(snap, false));

  // ---------------------------------------------------------------- 事件绑定
  // #7：renderNoData('error') 动态插的 #btn-retry 没有任何监听。用事件委托兜住。
  els.verdict?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('#btn-retry');
    if (btn && typeof onRetry === 'function') onRetry();
  });
  els.btnLocate?.addEventListener('click', () => onLocate());
  els.btnSatellite?.addEventListener('click', () => onSatelliteToggle());
  els.btnPoster?.addEventListener('click', async () => {
    if (!currentVm || !currentSlotKey) return;
    const slot = currentVm.slots.find((s) => s.key === currentSlotKey);
    if (!slot || slot.empty) { toast('该时段没有数据，无法导出海报'); return; }
    try {
      const name = await exportPoster(currentVm, slot);
      toast(`海报已导出：${name}`);
    } catch (err) {
      toast(`海报导出失败：${err.message || err}`);
    }
  });

  bindDrawer();

  // ---------------------------------------------------------------- 对外接口
  return {
    toast,
    setStatus,

    /** 渲染空态（初始 / 定位失败）。 */
    renderEmpty,

    /**
     * B18：数据失败后清掉骨架条。
     *
     * 旧版失败后骨架条留在页面上（用户截图：主卡片空黑框 + 两条灰骨架）。
     */
    clearSkeletons() {
      clearProfile();
      for (const el of [els.verdict, els.models, els.timeline, els.swatches]) {
        if (!el) continue;
        el.innerHTML = '';
      }
      setStatus('');
    },

    /**
     * B18：无数据时的主卡片文案，三种情况分开说。
     *
     * @param {'polar'|'ocean'|'error'} kind
     * @param {string} [detail] 补充说明（失败原因等）
     */
    renderNoData(kind, detail = '') {
      this.clearSkeletons();
      const map = {
        polar: {
          title: '这里今天没有日出日落',
          body: detail || '该地点当前处于极昼或极夜，太阳不升落，没有可预报的朝晚霞。',
        },
        ocean: {
          title: '正常出分，但没有地名',
          body: detail || '海上或无人区没有可用的地名，预报结果仍然有效。',
        },
        error: {
          title: '数据源全部失败',
          body: detail || '三套气象模型都没有返回可用数据。',
        },
      };
      const t = map[kind] || map.error;
      els.verdict.innerHTML = `
        <span class="verdict-label">无数据</span>
        <p class="verdict-text">${esc(t.title)}</p>
        <p class="verdict-note">${esc(t.body)}</p>
        ${kind === 'error' ? '<button id="btn-retry" class="btn" type="button">重试</button>' : ''}`;
      els.verdict.classList.add('is-empty');
    },

    /** 渲染加载骨架。 */
    renderLoading(name) {
      clearProfile();
      els.empty.hidden = true;
      els.content.hidden = false;
      els.footer.hidden = true;
      els.verdict.classList.remove('is-empty');
      els.placeName.textContent = name || '正在计算…';
      els.placeMeta.textContent = '';
      if (els.placeUpdated) { els.placeUpdated.textContent = ''; els.placeUpdated.hidden = true; }
      // #18：切城市加载中要清掉旧城市的时段/时间轴/剖面/色卡，避免新地名配旧数据
      if (els.climate) { els.climate.innerHTML = ''; els.climate.hidden = true; }
      if (els.slots) els.slots.innerHTML = '';
      if (els.timeline) els.timeline.innerHTML = '';
      if (els.swatches) els.swatches.innerHTML = '';
      els.verdict.innerHTML = '<div class="skeleton skeleton-block"></div>';
      els.models.innerHTML = '<div class="skeleton skeleton-line"></div>'
        + '<div class="skeleton skeleton-line"></div>'
        + '<div class="skeleton skeleton-line"></div>';
    },

    /** 渲染完整 ViewModel。 */
    render(vm, slotKey) {
      currentVm = vm;
      currentSlotKey = slotKey;
      const slot = vm.slots.find((s) => s.key === slotKey) || vm.slots[0];

      els.empty.hidden = true;
      els.content.hidden = false;
      // footer 在判断空之前先隐藏：空时段（极昼/极夜/失败）不允许导出海报
      els.footer.hidden = true;

      els.placeName.textContent = vm.name;
      els.placeMeta.textContent = `${vm.coordsLabel} · ${vm.tzLabel}`;
      // #8：旧版显示的是日出/日落时间（slot.whenLocal），极昼极夜还会 undefined。
      // 改成数据生成时刻（vm.generatedAt），按地点时区格式化成 HH:mm。
      if (els.placeUpdated) {
        const hhmm = fmtLocalHHMM(vm.generatedAt, vm.utcOffsetHours);
        // 数据来自本地/内存缓存时标出来，用户能看到「秒出」不是没刷新
        const cached = slot?.fromCache || vm.fromCache;
        els.placeUpdated.textContent = hhmm ? `更新于 ${hhmm}${cached ? ' · 缓存' : ''}` : '';
        els.placeUpdated.hidden = !hhmm;
      }

      renderClimate(vm);
      renderSlots(vm);

      if (slot.empty) {
        // B18：区分极昼极夜 / 数据失败，不留空黑框与骨架条
        clearProfile();
        const isPolar = /极昼|极夜/.test(slot.reason || '');
        this.renderNoData(isPolar ? 'polar' : 'error', slot.reason);
        els.timeline.innerHTML = '';
        els.swatches.innerHTML = '';
        return;
      }
      els.verdict.classList.remove('is-empty');

      renderVerdict(slot);
      renderModels(slot);
      renderTimeline(slot, vm);
      renderSwatches(slot);
      renderProfile(slot, vm);
      els.footer.hidden = false;
      setStatus(vm.warnings?.length ? vm.warnings[0] : '');
      // 内容渲染完面板高度才涨到 88vh，这里补一次 applySnap：
      // 初始化时面板只有空态高度（426px），算出的位移是 0；
      // 不重算的话抽屉会整块露出来盖住地图和气候角标（线上移动端截图确认）。
      if (isMobile()) applySnap(snap, false);
    },

    renderThemeSeg,

    /** 主题切换后只同步 aria-pressed（不重建 DOM，滑块自己会滑）。 */
    syncThemeSeg(mode) {
      if (!els.themeSeg) return;
      for (const b of els.themeSeg.querySelectorAll('.segmented-btn')) {
        b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
      }
    },

    applySnap,
    isMobile,

    /** 搜索框元素（geocoding 绑定用）。 */
    getSearchEls: () => ({ input: els.searchInput, list: els.searchList }),
    getSatelliteBar: () => els.satelliteBar,

    /** 渲染序号：测试脚本用它判断"出结果"（比卡片文本可靠）。 */
    renderSeq: () => (currentVm ? currentVm.generatedAt.getTime() : 0),

    /** #23：主题切换后重绘剖面图（按新 CSS 变量取色）。 */
    redrawTheme() {
      if (!currentVm || !currentSlotKey) return;
      const slot = currentVm.slots.find((s) => s.key === currentSlotKey);
      if (slot && !slot.empty) renderProfile(slot, currentVm);
    },

    moveThemePill,
  };
}

/** 导出 SLOTS 供 main 使用。 */
export { SLOTS };
