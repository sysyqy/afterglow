/**
 * 界面渲染与交互绑定。
 *
 * 只消费 ViewModel，不直接碰引擎返回结构。
 * Phase 3 换视觉时只改这个文件和 CSS，不动引擎与数据层。
 */

import { MODE_LABELS } from '../state/theme.js?v=202612171437';
import {
  BASE_STYLES, LAYER_DEFS, QUALITY_LABELS, SKY_MODES, formatClock, formatClockRange, formatTemp, formatWind,
} from '../state/settings.js?v=202612171437';
import { solarPosition } from '../core/astro.js?v=202612171437';
import { createProfileCanvas } from './profile-canvas.js?v=202612171437';
import {
  DEFAULT_AUTHOR, TEMPLATES, buildExportJson, buildPlainText, downloadBlob, renderPoster, renderPosterBlob,
} from './poster-export.js?v=202612171437';
import { SLOTS } from './viewmodel.js?v=202612171437';
import { formatClock as formatZoneClock } from '../core/siteTime.js?v=202612171437';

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

/** 按地点 IANA 时区把 Date 格式化成 HH:mm；时区无效时退回固定 UTC 偏移。 */
function fmtLocalHHMM(date, utcOffsetHours, timeZone = null) {
  return formatZoneClock(date, timeZone, Number.isFinite(utcOffsetHours) ? utcOffsetHours : 0);
}

/** 数据可信度 → 文案（按数据完整性/时效计算，不是统计概率）。 */
const CONFIDENCE_TEXT = {
  high: '数据完整',
  medium: '数据一般',
  low: '数据有限',
  unknown: '数据不足',
};

/**
 * 创建渲染器。
 *
 * @param {Object} opts
 * @returns {Object}
 */
export function createRenderer({
  onSlotPick, onThemeSwitch, onLocate, onSatelliteToggle, onSearchPick, onRetry,
  onTimeScrub, onScrubEnd, onFavoriteToggle, onFavoritePick, onFavoriteRemove,
  onApplySettings, onClearCache, onClearAllCaches, onResetLayers, onSetHome, onUseHome,
  getHome, getSettings, getMoonInfo,
  favorites, onCopyLink, onRefresh,
}) {
  const els = {
    panel: $('panel'),
    panelScroll: $('panel-scroll'),
    placeName: $('place-name'),
    placeMeta: $('place-meta'),
    placeUpdated: $('place-updated'),
    placeClock: $('place-clock'),
    weatherOverview: $('weather-overview'),
    skyFacts: $('sky-facts'),
    advancedDetails: $('advanced-details'),
    btnRefresh: $('btn-refresh'),
    verdict: $('verdict'),
    slots: $('slots'),
    models: $('models'),
    timeline: $('timeline'),
    favorites: $('favorites'),
    btnFavorite: $('btn-favorite'),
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
    btnSettings: $('btn-settings'),
    themeSeg: $('theme-seg'),
    searchInput: $('search'),
    searchList: $('search-results'),
    satelliteBar: $('satellite-bar'),
    toast: $('toast'),
    handle: $('drawer-handle'),
    settingsDrawer: $('settings-drawer'),
    settingsOverlay: $('settings-overlay'),
    settingsBody: $('settings-body'),
    emptyRetry: $('btn-empty-retry'),
    btnSettingsClose: $('btn-settings-close'),
    workshop: $('workshop'),
    workshopOverlay: $('workshop-overlay'),
    workshopTabs: $('workshop-tabs'),
    workshopPreview: $('workshop-preview'),
    workshopShowAuthor: $('workshop-show-author'),
    workshopAuthor: $('workshop-author'),
    btnWorkshopClose: $('btn-workshop-close'),
    btnWorkshopDownload: $('workshop-download'),
    btnCopyText: $('workshop-copy-text'),
    btnCopyLink: $('workshop-copy-link'),
    btnExportJson: $('workshop-export-json'),
  };

  let currentVm = null;
  let currentSlotKey = null;
  let profile = null;
  let toastTimer = null;
  let profileSunElev = null; // 拖动时间轴时的临时太阳高度角（null = 用 slot 原值）
  let scrubColor = null;     // 拖动时间轴时的临时霞光色
  let workshopTpl = 'magazine';
  let workshopAuthor = '';
  let workshopShowAuthor = true;
  let workshopOpen = false;
  let settingsOpen = false;
  let favoritesSort = 'todaySunrise';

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
    if (els.emptyRetry) {
      const retryable = typeof onRefresh === 'function' && title.includes('没取到');
      els.emptyRetry.hidden = !retryable;
    }
    // #18：空态时旧城市的气候胶囊和更新时间还留着，会显示上一个城市的湿度/能见度
    if (els.climate) { els.climate.innerHTML = ''; els.climate.hidden = true; }
    if (els.placeUpdated) { els.placeUpdated.textContent = ''; els.placeUpdated.hidden = true; }
    setStatus('');
  }

  // ---------------------------------------------------------------- 微气候与天气速览
  function climateItems(vm) {
    const c = vm.climate || {};
    const s = getSettings ? getSettings() : {};
    const visKm = c.visibilityKm != null ? c.visibilityKm
      : (c.gfsVisibilityM != null ? c.gfsVisibilityM / 1000 : (c.visibilityM != null ? c.visibilityM / 1000 : null));
    const lv = c.aqi != null ? aqiLevel(c.aqi) : null;
    const wmo = c.weatherText || (c.weatherCode != null ? weatherText(c.weatherCode) : null);
    return [
      { key: 'temp', label: '气温', value: c.temperatureC != null ? formatTemp(c.temperatureC, s.tempUnit) : null },
      { key: 'weather', label: '天气', value: wmo || null },
      { key: 'wind', label: '风速', value: c.windSpeedMs != null ? formatWind(c.windSpeedMs, s.speedUnit) : null },
      { key: 'humidity', label: '湿度', value: c.humidity != null ? `${c.humidity.toFixed(0)}%` : null },
      { key: 'visibility', label: '能见度', value: visKm != null ? `${visKm.toFixed(0)} km` : null },
      { key: 'aqi', label: 'AQI', value: c.aqi != null ? `${c.aqi.toFixed(0)}${lv ? ' ' + lv.text : ''}` : null },
    ];
  }

  function renderClimate(vm) {
    const items = climateItems(vm);
    // 左上角单行微气候胶囊（保持原 HUD 入口）
    if (els.climate) {
      const compact = [
        ['temp', null], ['weather', null], ['visibility', '能见度'], ['wind', '风'], ['humidity', '湿度'], ['aqi', 'AQI'],
      ].map(([key, prefix]) => {
        const it = items.find((x) => x.key === key);
        if (!it || !it.value) return '';
        return `<span class="climate-item">${prefix ? prefix + ' ' : ''}<strong class="tnum">${esc(it.value)}</strong></span>`;
      }).filter(Boolean).join('<span class="climate-sep"></span>');
      els.climate.innerHTML = compact;
      els.climate.hidden = !compact;
    }
    // 右侧面板：结构化天气速览，缺失明确显示「暂无」
    if (els.weatherOverview) {
      els.weatherOverview.innerHTML = items.map((it) => `
        <div class="weather-cell" data-item="${it.key}">
          <span class="weather-cell-label">${esc(it.label)}</span>
          <strong class="weather-cell-value tnum${it.value ? '' : ' is-missing'}">${esc(it.value || '暂无')}</strong>
        </div>`).join('');
    }
    // 太阳方位与月亮相位（同一时间点口径；只给当地几何信息，不把直射点当天空天体）
    if (els.skyFacts) {
      const slot = vm.slots?.find((x) => x.key === currentSlotKey) || vm.slots?.[0];
      const parts = [];
      if (slot && Number.isFinite(slot.elevationDeg)) {
        const el = Number(slot.elevationDeg);
        if (el < 0) parts.push('太阳在地平线下');
        else parts.push(`太阳高度 ${el.toFixed(0)}° · 方位 ${esc(slot.azimuthZh || '')}`);
      }
      try {
        const moon = typeof getMoonInfo === 'function' ? getMoonInfo() : null;
        if (moon && Number.isFinite(moon.phase)) {
          const phasePct = Math.round((moon.phase ?? 0) * 100);
          const vis = Number.isFinite(moon.elevation) && moon.elevation > 0;
          parts.push(`月相 ${esc(moon.phaseName || '')} ${phasePct}%${vis ? ` · 月亮高度 ${moon.elevation.toFixed(0)}°` : ' · 月亮在地平线下'}`);
        }
      } catch { /* 星空未就绪时不阻塞 */ }
      els.skyFacts.textContent = parts.join(' · ');
      els.skyFacts.title = '太阳高度与月亮相位按所选地点、同一时刻计算；观赏指数是启发式评分，不是概率。';
    }
  }

  // ---------------------------------------------------------------- 四个时段
  function renderSlots(vm) {
    els.slots.innerHTML = vm.slots.map((s) => {
      const selected = s.key === currentSlotKey;
      const isZero = !s.empty && s.score !== null && s.score !== undefined && s.score < 0.5;
      // 第 6.3 节：0 分给明确文案，不是一个灰条
      const score = s.empty ? '—' : (s.score == null ? '—' : s.score.toFixed(0));
      const when = s.empty ? '无事件' : s.whenLocal;
      const dayTag = s.dayLabel || (s.key.startsWith('tomorrow') ? '明天' : '今天');
      const kindTag = s.kindLabel || (s.kind === 'sunrise' ? '朝霞' : '晚霞');
      const past = !s.empty && !!s.isPast;
      return `
        <button class="slot ${s.empty ? 'is-empty' : ''}${past ? ' is-past' : ''}" type="button"
                role="tab" aria-selected="${selected}" data-key="${esc(s.key)}"
                data-score="${isZero ? 'zero' : 'normal'}"
                title="${esc(s.label || '')}" aria-label="${esc(s.label || '')}">
          <span class="slot-kind">${past ? `${esc(dayTag)} · 已结束` : esc(dayTag)}</span>
          <span class="slot-when tnum">${esc(s.empty ? '—' : `${kindTag} ${when}`)}</span>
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
    const hasScore = slot.score !== null && slot.score !== undefined && Number.isFinite(Number(slot.score));
    const scoreHtml = hasScore
      ? `<span class="verdict-index tnum">观赏指数 <strong>${Number(slot.score).toFixed(0)}</strong><span>/100 · 启发式评分，不是概率</span></span>`
      : '';
    const reasons = (slot.confidenceReasons || []).join('；');
    const settingsNow = getSettings ? getSettings() : {};
    const ws = slot.summary?.bestWindowStart;
    const we = slot.summary?.bestWindowEnd;
    const best = ws && we
      ? `<p class="verdict-best">最佳时间 <strong class="tnum">${esc(formatClockRange(ws, we, settingsNow.timeFormat || '24h'))}</strong></p>`
      : '';
    els.verdict.innerHTML = `
      <span class="verdict-label">${esc(slot.label)} · ${esc(slot.dateLabel)} ${esc(slot.whenLocal)}</span>
      <p class="verdict-text">${esc(slot.verdict || '—')}</p>
      ${best}
      ${scoreHtml}
      <span class="confidence-chip" data-level="${esc(conf)}"${reasons ? ` title="${esc(reasons)}"` : ''}>
        ${esc(slot.confidenceLabel || CONFIDENCE_TEXT[conf] || conf)}
      </span>`;

    const diag = (slot.diagnosis || []).map((d) => `<li>${esc(d)}</li>`).join('');
    const ul = $('diagnosis');
    if (ul) {
      ul.innerHTML = diag;
      ul.hidden = !diag;
    }
  }

  // ---------------------------------------------------------------- 数据来源与完整性
  function renderDataInfo(slot, vm) {
    const badge = document.getElementById('models-online');
    const sourceLabel = slot.sourceLabel || 'ECMWF IFS 025';
    const shortLabel = slot.sourceShortLabel || sourceLabel;
    if (badge) {
      badge.textContent = `${slot.isBackup ? '备用数据源' : '主数据源'} · ${shortLabel}`;
      badge.classList.toggle('is-partial', !!slot.isBackup);
      badge.title = slot.isBackup
        ? 'ECMWF 主数据源本次不可用，全部字段改取备用 GFS，未与主源混合'
        : '主数据源 ECMWF IFS 025；仅在主源失败时才切换备用 GFS';
    }
    const dq = slot.dataQuality || {};
    const lead = Number.isFinite(slot.forecastLeadHours) ? slot.forecastLeadHours : null;
    const leadTxt = lead === null ? '—'
      : lead < 1 ? '不到 1 小时'
        : lead < 24 ? `约 ${Math.round(lead)} 小时后`
          : `约 ${(lead / 24).toFixed(1)} 天后`;
    const fetchedMs = Number(slot.fetchedAt || vm?.dataFetchedAt || 0);
    const fetchedTxt = fetchedMs
      ? fmtLocalHHMM(new Date(fetchedMs), vm?.utcOffsetHours ?? 0, vm?.timeZone) + (slot.fromCache ? '（本地缓存）' : '')
      : '—';
    const covPct = dq.totalPoints ? Math.round((dq.cloudCoverage ?? 0) * 100) : null;
    const covTxt = covPct === null ? '—'
      : covPct >= 100 ? `100% · ${dq.totalPoints} 个点齐全`
        : `${covPct}% · ${dq.missingPoints || 0} 个点缺测按满云估算`;
    const aodTxt = dq.aodAvailable
      ? `CAMS 气溶胶 AOD ${Number(slot.aod ?? 0).toFixed(3)}`
      : `缺测，按典型 AOD ${Number(slot.aod ?? 0.15).toFixed(2)} 估算`;
    const terrainTxt = dq.terrainAvailable === false
      ? `高程缺测，地平线按平地 0° 估算`
      : `已计入，太阳方向遮挡 ${Number(slot.horizonAlphaDeg ?? 0).toFixed(1)}°`;
    const canvasPct = Number.isFinite(slot.canvas) ? Math.round(slot.canvas * 100) : null;
    const transPct = Number.isFinite(slot.transmittance) ? Math.round(slot.transmittance * 100) : null;
    const breakdown = (canvasPct === null && transPct === null)
      ? '—'
      : `本地可受光云量 ${canvasPct ?? '—'}% · 光路平均透射 ${transPct ?? '—'}%`;
    const warnHtml = slot.isBackup
      ? `<p class="data-warning">ECMWF 主数据源本次不可用，本结果全部来自备用 GFS，未与主源混合；数据可信度已下调。</p>`
      : '';
    els.models.innerHTML = `
      ${warnHtml}
      <dl class="data-provenance">
        <div class="data-row"><dt>预报源</dt><dd>${esc(sourceLabel)}${slot.isBackup ? '（备用）' : '（主数据源）'}${slot.sourceResolution ? ` · ${esc(slot.sourceResolution)}` : ''}</dd></div>
        <div class="data-row"><dt>当地时区</dt><dd>${esc(vm?.tzLabel || 'UTC')}${vm?.timeZone ? ` · ${esc(vm.timeZone)}` : ' · 固定偏移'}</dd></div>
        <div class="data-row"><dt>数据时间</dt><dd>${esc(fetchedTxt)} · 预报提前${esc(leadTxt)}</dd></div>
        <div class="data-row"><dt>云量覆盖</dt><dd>${esc(covTxt)}</dd></div>
        <div class="data-row"><dt>气溶胶</dt><dd>${esc(aodTxt)}</dd></div>
        <div class="data-row"><dt>地形</dt><dd>${esc(terrainTxt)}</dd></div>
        <div class="data-row"><dt>指数拆分</dt><dd>${esc(breakdown)}</dd></div>
      </dl>`;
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

    // 交互式滑块：以时间轴帧（3 分钟步长）为刻度，拖动联动地球晨昏线、剖面入射角与霞光色
    const frames = slot.timeline || [];
    const fT0 = frames.length ? new Date(frames[0].utcIso).getTime() : t0;
    const fT1 = frames.length ? new Date(frames[frames.length - 1].utcIso).getTime() : t1;
    const fSpan = Math.max(1, fT1 - fT0);
    const fPct = (ms) => Math.max(0, Math.min(100, ((ms - fT0) / fSpan) * 100));

    // 初始选中帧：最接近事件时刻
    let initMs = t0;
    if (frames.length) {
      const target = vm?.slots?.find((s) => s.key === currentSlotKey)?.when?.getTime?.() ?? t0;
      let best = frames[0];
      let bestD = Infinity;
      for (const f of frames) {
        const d = Math.abs(new Date(f.utcIso).getTime() - target);
        if (d < bestD) { bestD = d; best = f; }
      }
      initMs = new Date(best.utcIso).getTime();
    }

    // 最佳窗口
    let windowHtml = '';
    if (ws && we && slot.timeline?.length) {
      const f0 = slot.timeline.find((f) => f.localTime === ws);
      const f1 = slot.timeline.find((f) => f.localTime === we);
      if (f0 && f1) {
        const a = new Date(f0.utcIso).getTime();
        const b = new Date(f1.utcIso).getTime();
        const left = Math.max(0, Math.min(100, fPct(a)));
        const right = Math.max(0, Math.min(100, fPct(b)));
        windowHtml = `<div class="timeline-window" style="left:${left.toFixed(1)}%;width:${Math.max(2, right - left).toFixed(1)}%"></div>`;
      }
    }

    // 现在指针
    let nowHtml = '';
    const nowMs = vm.generatedAt.getTime();
    if (nowMs >= fT0 && nowMs <= fT1) {
      nowHtml = `<div class="timeline-now" style="left:${fPct(nowMs).toFixed(1)}%"></div>`;
    }

    // 六个晨昏标注（挤在一起时分行，避免重叠）
    const placed = [];
    const rowOf = new Map();
    for (const m of marks) {
      const x = fPct(m.atMs);
      let row = 0;
      while (placed.some((q) => q.row === row && Math.abs(q.x - x) < 13)) row++;
      placed.push({ x, row });
      rowOf.set(m.name, row);
    }
    const marksHtml = marks.map((m) => {
      const x = fPct(m.atMs);
      const row = rowOf.get(m.name) || 0;
      const shift = x < 8 ? '0' : x > 92 ? '-100%' : '-50%';
      return `
      <div class="timeline-mark" data-row="${row}" style="left:${x.toFixed(1)}%;transform:translateX(${shift})">
        <span class="timeline-mark-name">${esc(m.name)}</span>
        <span class="timeline-mark-time">${esc(m.time)}</span>
      </div>`;
    }).join('');

    const label = ws && we
      ? `最佳出片 <strong class="tnum">${esc(ws)} – ${esc(we)}</strong>`
      + (peak ? ` · 最艳 <strong class="tnum">${esc(peak)}</strong>` : '')
      : '暂无最佳出片时间窗';

    const settings = getSettings ? getSettings() : {};
    els.timeline.innerHTML = `
      <div class="timeline-scrub" id="timeline-scrub" role="slider" tabindex="0"
           aria-label="晨昏时间轴，可拖动或播放" aria-valuemin="0" aria-valuemax="100"
           aria-valuenow="0">
        <div class="timeline-track">${windowHtml}${nowHtml}
          <div class="timeline-thumb" id="timeline-thumb" style="left:${fPct(initMs).toFixed(1)}%"></div>
        </div>
      </div>
      <div class="timeline-readout">
        <span><button class="timeline-play" id="timeline-play" type="button" aria-pressed="false">▶ 播放</button>
        <strong id="timeline-time" class="tnum">${esc(slot.whenLocal)}</strong></span>
        <span class="timeline-elev tnum" id="timeline-elev">${Number.isFinite(slot.elevationDeg) ? `太阳 ${slot.elevationDeg.toFixed(1)}°` : ''}</span>
      </div>
      <div class="timeline-marks">${marksHtml}</div>
      <p class="timeline-window-label">${label}</p>`;

    // ---- 交互绑定
    const scrub = els.timeline.querySelector('#timeline-scrub');
    const thumb = els.timeline.querySelector('#timeline-thumb');
    const timeEl = els.timeline.querySelector('#timeline-time');
    const elevEl = els.timeline.querySelector('#timeline-elev');
    const playBtn = els.timeline.querySelector('#timeline-play');
    if (!scrub || !thumb) return;

    const nearestFrame = (ms) => {
      if (!frames.length) return null;
      let best = frames[0];
      let bestD = Infinity;
      for (const f of frames) {
        const d = Math.abs(new Date(f.utcIso).getTime() - ms);
        if (d < bestD) { bestD = d; best = f; }
      }
      return best;
    };

    const applyFrameAt = (ms, silent = false) => {
      const clamped = Math.max(fT0, Math.min(fT1, ms));
      const frame = nearestFrame(clamped);
      const at = frame ? new Date(frame.utcIso).getTime() : clamped;
      const pctNow = fPct(at);
      thumb.style.left = `${pctNow.toFixed(1)}%`;
      scrub.setAttribute('aria-valuenow', String(Math.round(pctNow)));
      scrub.setAttribute('aria-valuetext', frame ? frame.localTime : '');
      if (frame) {
        timeEl.textContent = formatClock(frame.localTime, settings.timeFormat);
        elevEl.textContent = `太阳 ${frame.sunElevationDeg.toFixed(1)}° · 强度 ${(frame.intensity * 100).toFixed(0)}%`;
        profileSunElev = frame.sunElevationDeg;
        scrubColor = frame.glowColor || null;
        // 霞光色块实时更新
        const sw = els.swatches?.querySelector('.swatch');
        if (sw && scrubColor) {
          sw.style.background = scrubColor;
          sw.classList.toggle('is-light', isLightColor(scrubColor));
          const hexEl = sw.querySelector('.swatch-hex');
          if (hexEl) hexEl.textContent = scrubColor;
        }
        // 剖面图联动入射角与霞光色
        const slotNow = currentVm?.slots?.find((s) => s.key === currentSlotKey);
        if (slotNow && !slotNow.empty) {
          renderProfile(slotNow, currentVm, { sunElevationDeg: profileSunElev, accent: scrubColor || undefined });
        }
        if (!silent && typeof onTimeScrub === 'function') {
          // 方位角必须跟该帧时刻走：旧版一直传所选时段的方位角，拖时间轴时
          // 太阳射线纹丝不动，只有颜色在变。
          let az = slotNow?.azimuthDeg;
          try {
            const sun = solarPosition(new Date(at), currentVm.latitude, currentVm.longitude);
            if (sun && Number.isFinite(sun.azimuth)) az = sun.azimuth;
          } catch { /* 用时段方位角兜底 */ }
          onTimeScrub({ ms: at, frame, azimuthDeg: az });
        }
      } else if (!silent) {
        timeEl.textContent = fmtLocalHHMM(new Date(clamped), currentVm?.utcOffsetHours ?? 0, currentVm?.timeZone);
      }
    };

    const msFromClientX = (clientX) => {
      const rect = scrub.getBoundingClientRect();
      const t = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      return fT0 + t * fSpan;
    };

    let dragging = false;
    let playTimer = null;

    const stopPlay = () => {
      if (playTimer) { clearInterval(playTimer); playTimer = null; }
      if (playBtn) { playBtn.setAttribute('aria-pressed', 'false'); playBtn.textContent = '▶ 播放'; }
      if (typeof onScrubEnd === 'function') onScrubEnd();
    };
    const startPlay = () => {
      if (!frames.length) return;
      stopPlay();
      playBtn.setAttribute('aria-pressed', 'true');
      playBtn.textContent = '⏸ 暂停';
      let idx = 0;
      const cur = thumb.style.left;
      // 从当前指针最近帧开始
      const nowMsVal = fT0 + (parseFloat(cur) / 100) * fSpan;
      let bestD = Infinity;
      for (let i = 0; i < frames.length; i++) {
        const d = Math.abs(new Date(frames[i].utcIso).getTime() - nowMsVal);
        if (d < bestD) { bestD = d; idx = i; }
      }
      playTimer = setInterval(() => {
        if (!document.body.contains(scrub)) { stopPlay(); return; }
        idx = (idx + 1) % frames.length;
        applyFrameAt(new Date(frames[idx].utcIso).getTime());
      }, 240);
    };

    scrub.addEventListener('pointerdown', (e) => {
      dragging = true;
      stopPlay();
      scrub.classList.add('is-dragging');
      try { scrub.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      applyFrameAt(msFromClientX(e.clientX));
    });
    scrub.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      applyFrameAt(msFromClientX(e.clientX));
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      scrub.classList.remove('is-dragging');
      if (typeof onScrubEnd === 'function') onScrubEnd();
    };
    scrub.addEventListener('pointerup', endDrag);
    scrub.addEventListener('pointercancel', endDrag);
    scrub.addEventListener('keydown', (e) => {
      if (!frames.length) return;
      const curMs = fT0 + (parseFloat(thumb.style.left) / 100) * fSpan;
      const stepMs = e.shiftKey ? 15 * 60000 : 3 * 60000;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        e.preventDefault();
        stopPlay();
        applyFrameAt(curMs - stepMs);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        e.preventDefault();
        stopPlay();
        applyFrameAt(curMs + stepMs);
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (playTimer) stopPlay(); else startPlay();
      }
    });
    playBtn?.addEventListener('click', () => {
      if (playTimer) stopPlay(); else startPlay();
    });

    // 重置到事件时刻
    applyFrameAt(initMs, true);
    // 清理：切时段/换城市时旧 DOM 被替换，定时器自然停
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
  function renderProfile(slot, vm, overrides = {}) {
    if (!profile) {
      profile = createProfileCanvas({ canvas: els.profileCanvas, tip: els.profileTip });
    }
    const elev = Number.isFinite(overrides.sunElevationDeg)
      ? overrides.sunElevationDeg
      : (Number.isFinite(profileSunElev) ? profileSunElev : (slot.elevationDeg ?? -2));
    profile.draw({
      points: slot.profilePoints || [],
      sunElevationDeg: elev,
      horizonDeg: slot.terrain?.horizonDeg ?? 0,
      // #4：旧版把地平线俯角 dipDeg 当成纬度弧长乘 111000，100 m 海拔算出 32.9 km，
      // 观测点直接飞出 14 km 纵轴顶部。直接用 vm.elevationM。
      observerElevationM: Number.isFinite(vm?.elevationM) ? vm.elevationM : 0,
      accent: overrides.accent || scrubColor || undefined,
    });
  }

  // ---------------------------------------------------------------- 主题开关
  // 滑块状态（第 4.4 节）
  let pill = null;
  let lastPillX = 0;
  let glideTimer = null;

  /** 主题分段滑块：只做 120ms 线性平移，不做拉伸/压扁/回弹。 */
  function moveThemePill(targetBtn, instant = false) {
    if (!pill || !targetBtn) return;
    const x = targetBtn.offsetLeft;
    const w = targetBtn.offsetWidth;
    if (w <= 0) return;
    lastPillX = x;
    if (instant) {
      pill.style.transition = 'none';
      pill.style.width = `${w}px`;
      pill.style.transform = `translateX(${x}px)`;
      pill.classList.add('ready');
      void pill.offsetWidth;
      pill.style.transition = '';
      return;
    }
    pill.classList.add('ready');
    pill.style.transition = 'transform 120ms linear, width 120ms linear';
    pill.style.width = `${w}px`;
    pill.style.transform = `translateX(${x}px)`;
    clearTimeout(glideTimer);
    glideTimer = setTimeout(() => { pill.style.transition = ''; }, 140);
  }

  /** 三档切换器 + 液态玻璃滑块：自动（跟随系统深浅色）/ 浅色 / 深色。 */
  function renderThemeSeg(mode) {
    if (!els.themeSeg) return;
    els.themeSeg.classList.add('theme-seg');
    const modes = ['sky', 'light', 'dark'];
    els.themeSeg.innerHTML = '<span class="theme-pill" aria-hidden="true"></span>'
      + modes.map((m) => `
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

  // ---------------------------------------------------------------- 抽屉（三档：收起 / 半屏 / 全屏）
  // 用「可见高度」而不是百分比定义三档：
  //   low  收起：只露出把手 + 地点标题（约 15vh，96–132px）
  //   mid  半屏：露出 50vh，地图 + 气候角标仍可见
  //   high 全屏：贴到安全区顶部（面板自身 max-height 会扣掉刘海）
  const SNAP_LABELS = { low: '收起', mid: '半屏', high: '全屏' };
  const SNAP_ORDER = ['low', 'mid', 'high'];
  let snap = 'mid';
  let dragging = false;
  let dragPointer = null;
  let dragStartY = 0;
  let dragStartTime = 0;
  let dragStartOffset = 0;
  let dragStartHeight = 0;
  let dragCurrentOffset = 0;
  let dragLastY = 0;
  let dragLastTime = 0;
  let dragVelocity = 0;
  let dragMoved = false;

  const isMobile = () => window.matchMedia('(max-width: 768px)').matches;

  function snapVisibleHeight(next) {
    const vh = window.innerHeight;
    if (next === 'low') return 122;
    if (next === 'mid') return Math.round(vh * 0.52);
    return vh;
  }

  // 移动端抽屉用「设置面板高度」而不是整块 translateY：
  // 这样 .panel-footer 始终在可见抽屉的底部，半屏/全屏都能点到导出按钮。
  function applyMobileHeight(next) {
    const want = snapVisibleHeight(next);
    els.panel.style.height = `${want}px`;
    els.panel.style.transform = '';
    document.documentElement.style.setProperty('--drawer-h', `${want}px`);
    return want;
  }



  function applySnap(next, animate = true) {
    snap = SNAP_ORDER.includes(next) ? next : 'mid';
    if (!isMobile()) {
      els.panel.style.transform = '';
      els.panel.style.height = '';
      els.panel.removeAttribute('data-snap');
      els.panel.removeAttribute('data-snap-label');
      document.documentElement.style.setProperty('--drawer-h', '0px');
      if (els.handle) els.handle.setAttribute('aria-valuenow', String(SNAP_ORDER.indexOf(snap)));
      return;
    }
    els.panel.setAttribute('data-snap', snap);
    els.panel.setAttribute('data-snap-label', SNAP_LABELS[snap]);
    els.panel.classList.toggle('is-dragging', !animate);
    const shown = applyMobileHeight(snap);
    if (els.handle) {
      els.handle.setAttribute('aria-valuenow', String(SNAP_ORDER.indexOf(snap)));
      els.handle.setAttribute('aria-valuetext', `面板${SNAP_LABELS[snap]}`);
    }
    try {
      document.dispatchEvent(new CustomEvent('afterglow:drawer', { detail: { snap, shown } }));
    } catch { /* 忽略 */ }
    if (animate) {
      clearTimeout(applySnap._t);
      applySnap._t = setTimeout(() => els.panel.classList.remove('is-dragging'), 380);
    }
  }

  applySnap('mid', false);
  window.addEventListener('resize', () => { if (isMobile()) applySnap(snap, false); });

  function cycleSnap(from, dir) {
    const i = SNAP_ORDER.indexOf(from);
    const next = Math.max(0, Math.min(2, i + dir));
    applySnap(SNAP_ORDER[next]);
  }

  function bindDrawer() {
    if (!els.handle) return;
    const onStart = (e) => {
      if (!isMobile() || dragging) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      dragging = true;
      dragPointer = e.pointerId;
      dragStartY = e.clientY;
      dragLastY = e.clientY;
      dragLastTime = performance.now();
      dragStartTime = dragLastTime;
      dragVelocity = 0;
      dragMoved = false;
      dragStartOffset = els.panel.offsetHeight || snapVisibleHeight(snap);
      dragCurrentOffset = dragStartOffset;
      dragStartHeight = dragStartOffset;
      els.panel.classList.add('is-dragging');
      els.handle.classList.add('is-grabbing');
      try { els.handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      document.body.classList.add('drawer-dragging');
      e.preventDefault();
    };
    const onMove = (e) => {
      if (!dragging || e.pointerId !== dragPointer) return;
      const y = e.clientY;
      const now = performance.now();
      const dt = now - dragLastTime;
      if (dt > 0) {
        const v = (y - dragLastY) / dt;
        dragVelocity = dragVelocity * 0.65 + v * 0.35;
        dragLastY = y;
        dragLastTime = now;
      }
      const dy = y - dragStartY;
      if (Math.abs(dy) > 4) dragMoved = true;
      const minH = snapVisibleHeight('low');
      const maxH = snapVisibleHeight('high');
      const rawH = dragStartHeight - dy;
      let nextH;
      if (rawH < minH) nextH = minH - Math.min(22, (minH - rawH) * 0.2);
      else if (rawH > maxH) nextH = maxH + Math.min(24, (rawH - maxH) * 0.22);
      else nextH = rawH;
      dragCurrentOffset = nextH;
      els.panel.style.height = `${Math.max(60, nextH).toFixed(1)}px`;
      document.documentElement.style.setProperty('--drawer-h', `${Math.max(60, Math.round(nextH))}px`);
      if (e.cancelable) e.preventDefault();
    };
    const finish = (e, cancelled = false) => {
      if (!dragging || (e.pointerId !== undefined && e.pointerId !== dragPointer)) return;
      dragging = false;
      const elapsed = performance.now() - dragStartTime;
      try { els.handle.releasePointerCapture(dragPointer); } catch { /* ignore */ }
      els.handle.classList.remove('is-grabbing');
      document.body.classList.remove('drawer-dragging');
      dragPointer = null;
      if (cancelled) { applySnap(snap); return; }
      // 轻点把手：收起 ↔ 半屏；全屏回半屏
      if (!dragMoved && elapsed < 320) {
        if (snap === 'low') applySnap('mid');
        else if (snap === 'high') applySnap('mid');
        else applySnap('low');
        return;
      }
      // 快速甩动优先走一档：上滑展开，下滑收起
      let nextKey;
      if (Math.abs(dragVelocity) > 0.55) {
        const idx = SNAP_ORDER.indexOf(snap);
        const dir = dragVelocity < 0 ? 1 : -1;
        nextKey = SNAP_ORDER[Math.max(0, Math.min(2, idx + dir))];
      } else {
        const projected = dragCurrentOffset - dragVelocity * 170;
        let bestD = Infinity;
        nextKey = snap;
        for (const key of SNAP_ORDER) {
          const d = Math.abs(projected - snapVisibleHeight(key));
          if (d < bestD) { bestD = d; nextKey = key; }
        }
      }
      const prev = snap;
      applySnap(nextKey);
      if (prev !== snap && typeof navigator.vibrate === 'function') {
        try { navigator.vibrate(6); } catch { /* ignore */ }
      }
    };
    const onUp = (e) => finish(e, false);
    const onCancel = (e) => finish(e, true);
    els.handle.addEventListener('pointerdown', onStart);
    els.handle.addEventListener('pointermove', onMove);
    els.handle.addEventListener('pointerup', onUp);
    els.handle.addEventListener('pointercancel', onCancel);
    els.handle.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); cycleSnap(snap, 1); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); cycleSnap(snap, -1); }
      else if (e.key === 'Home') { e.preventDefault(); applySnap('low'); }
      else if (e.key === 'End') { e.preventDefault(); applySnap('high'); }
    });
  }

  // 视口变化时重算抽屉高度（转屏 / resize）——只注册这一处
  window.addEventListener('resize', () => applySnap(snap, false));

  // ---------------------------------------------------------------- 事件绑定
  // #7：renderNoData('error') 动态插的 #btn-retry 没有任何监听。用事件委托兜住。
  els.verdict?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('#btn-retry');
    if (btn && typeof onRetry === 'function') onRetry();
  });
  els.btnLocate?.addEventListener('click', () => onLocate());
  els.btnSatellite?.addEventListener('click', () => onSatelliteToggle());
  els.btnPoster?.addEventListener('click', () => openWorkshop());

  // ---------------------------------------------------------------- 收藏
  els.btnFavorite?.addEventListener('click', () => {
    if (!currentVm) return;
    const slot = currentVm.slots.find((s) => s.key === currentSlotKey);
    if (typeof onFavoriteToggle === 'function') {
      onFavoriteToggle({
        name: currentVm.name,
        lat: currentVm.latitude,
        lon: currentVm.longitude,
        scores: scoresOf(currentVm),
      });
    }
    syncFavoriteButton();
  });

  function scoresOf(vm) {
    const out = {};
    for (const s of vm?.slots || []) {
      if (!s.empty && Number.isFinite(s.score)) out[s.key] = s.score;
    }
    return out;
  }

  function syncFavoriteButton() {
    if (!els.btnFavorite || !currentVm || !favorites) return;
    const on = favorites.has(currentVm.latitude, currentVm.longitude);
    els.btnFavorite.setAttribute('aria-pressed', String(on));
    els.btnFavorite.title = on ? '已收藏，点击取消' : '收藏该机位';
    els.btnFavorite.setAttribute('aria-label', on ? '取消收藏该机位' : '收藏该机位');
  }

  const SLOT_SHORT = {
    todaySunrise: '朝霞', todaySunset: '晚霞',
  };

  function renderFavorites() {
    if (!els.favorites || !favorites) return;
    const list = favorites.getAll();
    if (!list.length) {
      els.favorites.innerHTML = '<p class="favorites-empty">还没有收藏。点击面板右上角星标，把常用机位存下来，按今天朝霞 / 晚霞指数对比。</p>';
      return;
    }
    const sorted = [...list].sort((a, b) => {
      const av = a.scores?.[favoritesSort] ?? -1;
      const bv = b.scores?.[favoritesSort] ?? -1;
      return bv - av;
    });
    const tabs = [['todaySunrise', '按朝霞'], ['todaySunset', '按晚霞']].map(([k, label]) => (
      `<button type="button" data-sort="${k}" aria-pressed="${favoritesSort === k}">${label}</button>`
    )).join('');
    const items = sorted.map((f) => {
      const active = currentVm && favorites.has(currentVm.latitude, currentVm.longitude)
        && Math.abs(currentVm.latitude - f.lat) < 0.0006 && Math.abs(currentVm.longitude - f.lon) < 0.0006;
      const scores = ['todaySunrise', 'todaySunset'].map((k) => {
        const v = f.scores?.[k];
        const isZero = Number.isFinite(v) && v < 0.5;
        return `<span class="fav-score ${isZero ? 'is-zero' : ''}"><b>${Number.isFinite(v) ? (isZero ? '0' : v.toFixed(0)) : '—'}</b>${SLOT_SHORT[k]}</span>`;
      }).join('');
      return `
        <div class="fav-item ${active ? 'is-active' : ''}" data-id="${esc(f.id)}">
          <button class="fav-main" type="button" data-act="pick" data-id="${esc(f.id)}">
            <span class="fav-name">${esc(f.name)}</span>
            <span class="fav-coords tnum">${f.lat.toFixed(2)}°, ${f.lon.toFixed(2)}°</span>
          </button>
          <span class="fav-scores">${scores}</span>
          <button class="fav-remove" type="button" data-act="remove" data-id="${esc(f.id)}" aria-label="移除收藏" title="移除收藏">×</button>
        </div>`;
    }).join('');
    els.favorites.innerHTML = `<div class="fav-sort" role="group" aria-label="排序方式">${tabs}</div>${items}`;
  }

  els.favorites?.addEventListener('click', (e) => {
    const sortBtn = e.target?.closest?.('.fav-sort button');
    if (sortBtn) {
      favoritesSort = sortBtn.dataset.sort;
      renderFavorites();
      return;
    }
    const act = e.target?.closest?.('[data-act]');
    if (!act || !favorites) return;
    const id = act.dataset.id;
    if (act.dataset.act === 'remove') {
      if (typeof onFavoriteRemove === 'function') onFavoriteRemove(id);
      else favorites.remove(id);
      renderFavorites();
      syncFavoriteButton();
    } else if (act.dataset.act === 'pick') {
      const fav = favorites.getAll().find((f) => f.id === id);
      if (fav && typeof onFavoritePick === 'function') {
        onFavoritePick({ lat: fav.lat, lon: fav.lon, name: fav.name });
      }
    }
  });

  // ---------------------------------------------------------------- 设置中心
  let settingsCloseTimer = 0;
  function setSettingsOpen(open) {
    const next = !!open;
    if (!els.settingsDrawer) { settingsOpen = next; return; }
    clearTimeout(settingsCloseTimer);
    if (next) {
      settingsOpen = true;
      els.settingsDrawer.classList.remove('is-closing');
      els.settingsOverlay?.classList.remove('is-closing');
      els.settingsDrawer.hidden = false;
      if (els.settingsOverlay) els.settingsOverlay.hidden = false;
      els.settingsDrawer.setAttribute('aria-hidden', 'false');
      els.btnSettings?.setAttribute('aria-expanded', 'true');
      renderSettings();
      return;
    }
    if (settingsOpen) {
      settingsOpen = false;
      els.settingsDrawer.classList.add('is-closing');
      els.settingsOverlay?.classList.add('is-closing');
      els.settingsDrawer.setAttribute('aria-hidden', 'true');
      els.btnSettings?.setAttribute('aria-expanded', 'false');
      settingsCloseTimer = setTimeout(() => {
        els.settingsDrawer.hidden = true;
        if (els.settingsOverlay) els.settingsOverlay.hidden = true;
        els.settingsDrawer.classList.remove('is-closing');
        els.settingsOverlay?.classList.remove('is-closing');
      }, 170);
      return;
    }
    els.settingsDrawer.hidden = true;
    if (els.settingsOverlay) els.settingsOverlay.hidden = true;
    els.btnSettings?.setAttribute('aria-expanded', 'false');
  }

  function segButtons(key, options, current) {
    return Object.entries(options).map(([val, label]) => (
      `<button type="button" data-key="${key}" data-val="${esc(val)}" aria-pressed="${val === current}">${esc(label)}</button>`
    )).join('');
  }

  function layerOn(s, item) {
    return typeof s[item.key] === 'boolean' ? s[item.key] : item.def;
  }

  function layerButtons(items, s) {
    return items.map((item) => {
      const on = layerOn(s, item);
      return `
        <div class="layer-row">
          <button type="button" class="layer-toggle" data-toggle="${item.key}"
                  role="switch" aria-checked="${on}" aria-pressed="${on}">
            <span class="layer-toggle-copy">
              <span class="layer-toggle-label">${esc(item.label)}</span>
              <span class="layer-toggle-desc">${esc(item.desc)}</span>
            </span>
            <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
          </button>
        </div>`;
    }).join('');
  }

  function renderSettings() {
    if (!els.settingsBody) return;
    // 整页重写设置内容时保留折叠状态与滚动位置，避免每点一个开关就跳回顶部/把辅助线分组折回去
    const prevRef = els.settingsBody.querySelector('#set-group-reference');
    const refWasOpen = !!prevRef?.open;
    const prevScrollTop = els.settingsBody.scrollTop;
    const s = getSettings ? getSettings() : {};
    const home = getHome ? getHome() : null;
    els.settingsBody.innerHTML = `
      <div class="set-group">
        <span class="set-group-title">外观与显示</span>
        <div class="set-row"><span class="set-label">外观模式</span><div class="set-seg">${segButtons('skyMode', SKY_MODES, s.skyMode)}</div></div>
        <div class="set-row"><span class="set-label">底图风格</span><div class="set-seg">${segButtons('baseStyle', BASE_STYLES, s.baseStyle)}</div></div>
        <div class="set-row"><span class="set-label">画质档位</span><div class="set-seg">${segButtons('quality', QUALITY_LABELS, s.quality)}</div>
        <p class="set-hint">省电档降低星空粒子、DPR 与地图渲染像素比，不降低底图基本清晰度。</p></div>
      </div>

      <div class="set-group">
        <span class="set-group-title">默认常驻城市</span>
        <div class="set-home">
          <div class="set-home-current">
            <span>${home ? `${esc(home.name)} · ${home.lat.toFixed(2)}°, ${home.lon.toFixed(2)}°` : '未设置'}</span>
            ${home ? '<button class="btn" type="button" data-act="use-home">前往</button>' : ''}
          </div>
          <div class="set-home-actions">
            <button class="btn" type="button" data-act="set-home">设为当前机位</button>
            ${home ? '<button class="btn" type="button" data-act="clear-home">清除</button>' : ''}
          </div>
          <p class="set-hint">仅在无分享参数且浏览器定位失败时作为兜底。</p>
        </div>
      </div>

      <div class="set-group" id="set-group-map">
        <span class="set-group-title">地球地图图层</span>
        <p class="set-group-desc">下面是画在地球上的地理符号。月球下点默认关闭，它不是天空里的月亮本体。</p>
        ${layerButtons(LAYER_DEFS.map, s)}
      </div>

      <div class="set-group" id="set-group-sky">
        <span class="set-group-title">天空与天文</span>
        <p class="set-group-desc">这些对象画在地球外围的当地可见天穹上，只切换显示，不重建地图与瓦片。</p>
        ${layerButtons(LAYER_DEFS.sky, s)}
      </div>

      <details class="set-details" id="set-group-reference">
        <summary>辅助参考线（默认关闭）</summary>
        <p class="set-group-desc">三条线分属不同天球参考系：天球赤道（赤纬 0°）、黄道（太阳视路径）、银道面（银纬 0°），不要与地理赤道混淆。</p>
        ${layerButtons(LAYER_DEFS.reference, s)}
      </details>

      <div class="set-group">
        <span class="set-group-title">单位与时间</span>
        <div class="set-row"><span class="set-label">温度单位</span><div class="set-seg">${segButtons('tempUnit', { c: '°C', f: '°F' }, s.tempUnit)}</div></div>
        <div class="set-row"><span class="set-label">风速单位</span><div class="set-seg">${segButtons('speedUnit', { ms: 'm/s', kmh: 'km/h' }, s.speedUnit)}</div></div>
        <div class="set-row"><span class="set-label">时间格式</span><div class="set-seg">${segButtons('timeFormat', { '24h': '24 小时', '12h': '12 小时' }, s.timeFormat)}</div></div>
      </div>

      <div class="set-group">
        <span class="set-group-title">恢复与缓存</span>
        <div class="set-home-actions">
          <button class="btn" type="button" data-act="reset-layers">恢复默认图层</button>
          <button class="btn" type="button" data-act="clear-weather-cache">清天气缓存</button>
          <button class="btn set-danger" type="button" data-act="clear-cache">清全部缓存（含地图瓦片）</button>
        </div>
        <p class="set-hint">天气缓存只清气象数据；全部缓存额外清地图瓦片缓存与 Service Worker 缓存，不会退出收藏和偏好。</p>
      </div>`;
    const nextRef = els.settingsBody.querySelector('#set-group-reference');
    if (nextRef && refWasOpen) nextRef.open = true;
    els.settingsBody.scrollTop = prevScrollTop;
  }

  els.btnRefresh?.addEventListener('click', () => {
    if (typeof onRefresh === 'function') onRefresh();
  });
  els.emptyRetry?.addEventListener('click', () => {
    if (typeof onRefresh === 'function') onRefresh();
  });
  els.btnSettings?.addEventListener('click', () => setSettingsOpen(!settingsOpen));
  els.btnSettingsClose?.addEventListener('click', () => setSettingsOpen(false));
  els.settingsOverlay?.addEventListener('click', () => setSettingsOpen(false));
  els.settingsBody?.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('button');
    if (!btn) return;
    if (btn.dataset.toggle) {
      const key = btn.dataset.toggle;
      const next = btn.getAttribute('aria-pressed') !== 'true';
      if (typeof onApplySettings === 'function') onApplySettings({ [key]: next });
      renderSettings();
      return;
    }
    if (btn.dataset.key) {
      const { key, val } = btn.dataset;
      if (typeof onApplySettings === 'function') onApplySettings({ [key]: val });
      renderSettings();
      return;
    }
    const act = btn.dataset.act;
    if (act === 'set-home' && typeof onSetHome === 'function') {
      onSetHome();
      renderSettings();
    } else if (act === 'clear-home') {
      if (typeof onApplySettings === 'function') onApplySettings({ homeCity: null });
      renderSettings();
    } else if (act === 'use-home' && typeof onUseHome === 'function') {
      setSettingsOpen(false);
      onUseHome();
    } else if (act === 'clear-weather-cache' && typeof onClearCache === 'function') {
      onClearCache('weather');
      renderSettings();
    } else if (act === 'clear-cache') {
      if (typeof onClearAllCaches === 'function') onClearAllCaches();
      else if (typeof onClearCache === 'function') onClearCache('all');
      renderSettings();
    } else if (act === 'reset-layers') {
      if (typeof onResetLayers === 'function') onResetLayers();
      else if (typeof onApplySettings === 'function') {
        const defs = [...LAYER_DEFS.map, ...LAYER_DEFS.sky, ...LAYER_DEFS.reference];
        const patch = {};
        for (const d of defs) patch[d.key] = d.def;
        onApplySettings(patch);
      }
      renderSettings();
      toast('已恢复默认图层');
    }
  });

  // ---------------------------------------------------------------- 导出工坊
  function currentSlot() {
    if (!currentVm || !currentSlotKey) return null;
    return currentVm.slots.find((s) => s.key === currentSlotKey) || null;
  }

  function workshopOpts() {
    return {
      template: workshopTpl,
      author: workshopAuthor || DEFAULT_AUTHOR,
      showAuthor: workshopShowAuthor,
      settings: getSettings ? getSettings() : {},
    };
  }

  function renderWorkshopTabs() {
    if (!els.workshopTabs) return;
    els.workshopTabs.innerHTML = TEMPLATES.map((t) => `
      <button class="workshop-tab" type="button" role="tab" data-tpl="${t.id}"
              aria-selected="${t.id === workshopTpl}">
        <b>${esc(t.label)}</b>
        <small>${esc(t.ratio)} · ${esc(t.hint)}</small>
      </button>`).join('');
  }

  function renderWorkshopPreview() {
    const vm = currentVm;
    const slot = currentSlot();
    if (!vm || !slot || slot.empty || !els.workshopPreview) return;
    const canvas = renderPoster(vm, slot, workshopOpts());
    const preview = els.workshopPreview;
    preview.width = canvas.width;
    preview.height = canvas.height;
    const ctx = preview.getContext('2d');
    ctx.clearRect(0, 0, preview.width, preview.height);
    ctx.drawImage(canvas, 0, 0);
  }

  let workshopRaf = 0;
  function scheduleWorkshopPreview() {
    if (workshopRaf) return;
    workshopRaf = requestAnimationFrame(() => {
      workshopRaf = 0;
      if (workshopOpen) renderWorkshopPreview();
    });
  }

  let workshopCloseTimer = 0;
  function openWorkshop() {
    if (!currentVm || !currentSlotKey) return;
    const slot = currentSlot();
    if (!slot || slot.empty) { toast('该时段没有数据，无法导出海报'); return; }
    clearTimeout(workshopCloseTimer);
    workshopOpen = true;
    els.workshop?.classList.remove('is-closing');
    els.workshopOverlay?.classList.remove('is-closing');
    if (els.workshop) els.workshop.hidden = false;
    if (els.workshopOverlay) els.workshopOverlay.hidden = false;
    els.workshop?.setAttribute('aria-hidden', 'false');
    if (els.workshopShowAuthor) els.workshopShowAuthor.checked = workshopShowAuthor;
    if (els.workshopAuthor) els.workshopAuthor.value = workshopAuthor;
    renderWorkshopTabs();
    renderWorkshopPreview();
  }

  function closeWorkshop() {
    if (!workshopOpen) return;
    workshopOpen = false;
    els.workshop?.setAttribute('aria-hidden', 'true');
    els.workshop?.classList.add('is-closing');
    els.workshopOverlay?.classList.add('is-closing');
    clearTimeout(workshopCloseTimer);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    workshopCloseTimer = setTimeout(() => {
      if (els.workshop) els.workshop.hidden = true;
      if (els.workshopOverlay) els.workshopOverlay.hidden = true;
      els.workshop?.classList.remove('is-closing');
      els.workshopOverlay?.classList.remove('is-closing');
    }, reduce ? 0 : 170);
  }

  els.btnWorkshopClose?.addEventListener('click', closeWorkshop);
  els.workshopOverlay?.addEventListener('click', closeWorkshop);
  els.workshopTabs?.addEventListener('click', (e) => {
    const tab = e.target?.closest?.('.workshop-tab');
    if (!tab) return;
    workshopTpl = tab.dataset.tpl;
    renderWorkshopTabs();
    scheduleWorkshopPreview();
  });
  els.workshopShowAuthor?.addEventListener('change', () => {
    workshopShowAuthor = !!els.workshopShowAuthor.checked;
    scheduleWorkshopPreview();
  });
  els.workshopAuthor?.addEventListener('input', () => {
    workshopAuthor = els.workshopAuthor.value;
    if (els.workshopAuthor.disabled) return;
    scheduleWorkshopPreview();
  });

  async function copyText(text, okMsg) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast(okMsg || '已复制');
    } catch (err) {
      toast(`复制失败：${err.message || err}`);
    }
  }

  els.btnWorkshopDownload?.addEventListener('click', async () => {
    const vm = currentVm;
    const slot = currentSlot();
    if (!vm || !slot || slot.empty) return;
    try {
      const { blob } = await renderPosterBlob(vm, slot, workshopOpts());
      const safe = (vm.name || 'afterglow').replace(/[\\/:*?"<>|]/g, '_');
      const filename = `afterglow-${workshopTpl}-${safe}-${slot.key}.png`;
      downloadBlob(blob, filename);
      toast(`已导出：${filename}`);
    } catch (err) {
      toast(`导出失败：${err.message || err}`);
    }
  });
  els.btnCopyText?.addEventListener('click', () => {
    const vm = currentVm;
    const slot = currentSlot();
    if (!vm || !slot || slot.empty) return;
    copyText(buildPlainText(vm, slot, getSettings ? getSettings() : {}), '已复制纯文本预报');
  });
  els.btnCopyLink?.addEventListener('click', () => {
    const vm = currentVm;
    if (!vm) return;
    const link = typeof onCopyLink === 'function' ? onCopyLink() : '';
    if (link) copyText(link, '已复制直达链接');
  });
  els.btnExportJson?.addEventListener('click', () => {
    const vm = currentVm;
    const slot = currentSlot();
    if (!vm || !slot || slot.empty) return;
    const blob = new Blob([buildExportJson(vm, slot)], { type: 'application/json' });
    const safe = (vm.name || 'afterglow').replace(/[\\/:*?"<>|]/g, '_');
    downloadBlob(blob, `afterglow-${safe}-${slot.key}.json`);
    toast('已导出原始 JSON');
  });

  // 键盘：Esc 关闭弹层
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (workshopOpen) closeWorkshop();
    else if (settingsOpen) setSettingsOpen(false);
  });

  bindDrawer();

  /** 更新面板里的所选地点当地时间（每 30 秒刷新，不占网络或地图资源）。 */
  function updateLocalClock(vmNow = currentVm) {
    if (!els.placeClock) return;
    if (!vmNow) { els.placeClock.textContent = ''; return; }
    try {
      const hhmm = fmtLocalHHMM(new Date(), vmNow.utcOffsetHours ?? 0, vmNow.timeZone);
      const fmt = formatClock(hhmm, (getSettings ? getSettings().timeFormat : '24h') || '24h');
      els.placeClock.textContent = hhmm ? `当地 ${fmt}` : '';
    } catch { els.placeClock.textContent = ''; }
  }

  // ---------------------------------------------------------------- 对外接口
  const clockTimer = setInterval(() => {
    if (currentVm) updateLocalClock(currentVm);
  }, 30000);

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
          body: detail || '主数据源 ECMWF 与备用 GFS 都没有返回可用数据。',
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

    updateLocalClock,

    /** 渲染加载骨架：明确显示正在加载的坐标与天气状态，不让面板只剩空骨架。 */
    renderLoading(name, meta = '') {
      clearProfile();
      profileSunElev = null;
      scrubColor = null;
      currentVm = null;
      currentSlotKey = null;
      els.empty.hidden = true;
      if (els.emptyRetry) els.emptyRetry.hidden = true;
      els.content.hidden = false;
      els.footer.hidden = true;
      els.verdict.classList.remove('is-empty');
      els.placeName.textContent = name || '正在计算…';
      els.placeMeta.textContent = meta || '';
      if (els.placeClock) els.placeClock.textContent = '';
      if (els.placeUpdated) { els.placeUpdated.textContent = ''; els.placeUpdated.hidden = true; }
      // 切城市加载中清掉旧城市的时段/时间轴/剖面/色卡，避免新地名配旧数据
      if (els.climate) { els.climate.innerHTML = ''; els.climate.hidden = true; }
      if (els.weatherOverview) {
        els.weatherOverview.innerHTML = ['气温', '天气', '风速', '湿度', '能见度', 'AQI'].map((label) => `
          <div class="weather-cell"><span class="weather-cell-label">${label}</span>
          <strong class="weather-cell-value is-missing">加载中</strong></div>`).join('');
      }
      if (els.skyFacts) els.skyFacts.textContent = '天气加载中，地图可继续拖动';
      if (els.slots) els.slots.innerHTML = '<p class="loading-note is-slots">正在计算当地日出日落与四时段天气…</p>';
      if (els.timeline) els.timeline.innerHTML = '';
      if (els.swatches) els.swatches.innerHTML = '';
      if (els.models) els.models.innerHTML = '';
      if (els.advancedDetails) els.advancedDetails.open = false;
      els.verdict.innerHTML = '<div class="skeleton skeleton-block"></div>'
        + '<p class="loading-note" role="status">正在加载天气、光路与地图图层…</p>';
    },

    /** 渲染完整 ViewModel。 */
    render(vm, slotKey) {
      currentVm = vm;
      currentSlotKey = slotKey;
      profileSunElev = null;
      scrubColor = null;
      const slot = vm.slots.find((s) => s.key === slotKey) || vm.slots[0];

      els.empty.hidden = true;
      els.content.hidden = false;
      // footer 在判断空之前先隐藏：空时段（极昼/极夜/失败）不允许导出海报
      els.footer.hidden = true;

      els.placeName.textContent = vm.name;
      els.placeMeta.textContent = `${vm.coordsLabel} · ${vm.tzLabel}`;
      els.placeMeta.title = vm.timeZone ? `当地时区：${vm.timeZone}` : '';
      updateLocalClock(vm);
      // #8：旧版显示的是日出/日落时间（slot.whenLocal），极昼极夜还会 undefined。
      // 改成数据生成时刻（vm.generatedAt），按地点时区格式化成 HH:mm。
      if (els.placeUpdated) {
        const fetchedMs = Number(vm.dataFetchedAt || slot?.fetchedAt || 0);
        const stamp = fetchedMs ? new Date(fetchedMs) : vm.generatedAt;
        const hhmm = fmtLocalHHMM(stamp, vm.utcOffsetHours, vm.timeZone);
        // 数据来自本地/内存缓存时标出来，用户能看到「秒出」不是没刷新
        const cached = slot?.fromCache || vm.fromCache;
        els.placeUpdated.textContent = hhmm ? `数据 ${hhmm}${cached ? ' · 缓存' : ''}` : '';
        els.placeUpdated.hidden = !hhmm;
      }

      renderClimate(vm);
      renderSlots(vm);
      renderFavorites();
      syncFavoriteButton();
      if (workshopOpen) renderWorkshopPreview();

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
      renderDataInfo(slot, vm);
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

    /** 刷新按钮忙碌态：禁用重复点击，图标旋转。 */
    setRefreshBusy(busy) {
      if (!els.btnRefresh) return;
      els.btnRefresh.classList.toggle('is-busy', !!busy);
      els.btnRefresh.disabled = !!busy;
      els.btnRefresh.setAttribute('aria-busy', busy ? 'true' : 'false');
    },

    /** 打开设置中心抽屉。 */
    openSettings: () => setSettingsOpen(true),

    /** 打开导出工坊。 */
    openWorkshop,

    /** 收藏变更后刷新收藏列表与星标。 */
    refreshFavorites() {
      renderFavorites();
      syncFavoriteButton();
    },

    /** 设置变更后重绘（单位、天色等）。 */
    refreshSettings() {
      if (settingsOpen) renderSettings();
      if (currentVm) {
        renderClimate(currentVm);
        const slot = currentSlot();
        if (slot && !slot.empty) {
          renderSwatches(slot);
          if (scrubColor) {
            const sw = els.swatches?.querySelector('.swatch');
            if (sw) { sw.style.background = scrubColor; }
          }
          renderProfile(slot, currentVm);
        }
      }
    },

    /** 主题切换后只同步 aria-pressed（不重建 DOM，滑块自己会滑）。 */
    syncThemeSeg(mode) {
      if (!els.themeSeg) return;
      for (const b of els.themeSeg.querySelectorAll('.segmented-btn')) {
        b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
      }
    },

    applySnap,
    isMobile,

    /** 空格快捷键：播放/暂停时光滑块。 */
    toggleTimelinePlay() {
      const btn = document.getElementById('timeline-play');
      if (!btn || btn.disabled) return false;
      btn.click();
      return true;
    },

    /** 是否有设置抽屉 / 导出工坊弹层打开。 */
    hasOpenOverlay: () => workshopOpen || settingsOpen,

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
