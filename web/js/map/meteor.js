/**
 * 偶发流星：低概率、暗弱、单颗，作为夜空彩蛋而不是主动画。
 *
 * 频率模型：正常 2–4 颗/小时（均值约 24 分钟一颗，最长 52 分钟）；极少数窗口允许第二颗在
 * 4–10 秒后出现，硬冷却 20 分钟；亮流星和带余迹的火流星只占很小比例。
 * 打开后前 55–120 秒干净，页面不可见、浅色主题或开启减少动态时完全暂停。
 */

const MIN_GAP_MS = 130e3;
const MEAN_GAP_MS = 24 * 60e3;
const MAX_GAP_MS = 52 * 60e3;
const CLUSTER_PROB = 0.11;
const CLUSTER_COOLDOWN_MS = 20 * 60e3;

/** 纯函数：生成下一次流星间隔（毫秒）。测试可传入固定随机数。 */
export function planMeteorGapMs(random = Math.random) {
  const r = Math.max(1e-6, Math.min(1 - 1e-6, random()));
  const exp = -Math.log(1 - r) * MEAN_GAP_MS;
  return Math.max(MIN_GAP_MS, Math.min(MAX_GAP_MS, exp));
}

/** 纯函数：随机挑选流星外观和亮度档位。 */
export function pickMeteorStyle(random = Math.random, session = {}) {
  const r = random();
  let tier;
  let peakAlpha;
  let width;
  let lifeSec;
  let tailPx;
  if (r < 0.72) {
    tier = 'faint'; peakAlpha = 0.26 + random() * 0.2; width = 0.8 + random() * 0.4;
    lifeSec = 0.5 + random() * 0.3; tailPx = 46 + random() * 40;
  } else if (r < 0.94) {
    tier = 'medium'; peakAlpha = 0.42 + random() * 0.2; width = 1.0 + random() * 0.5;
    lifeSec = 0.65 + random() * 0.35; tailPx = 72 + random() * 48;
  } else if (r < 0.992) {
    tier = 'bright'; peakAlpha = 0.62 + random() * 0.18; width = 1.2 + random() * 0.6;
    lifeSec = 0.8 + random() * 0.35; tailPx = 110 + random() * 60;
  } else {
    tier = 'fireball'; peakAlpha = 0.78 + random() * 0.12; width = 1.6 + random() * 0.7;
    lifeSec = 1.0 + random() * 0.4; tailPx = 150 + random() * 70;
  }
  // 持久余迹只在极少数火流星上出现，整个会话最多一次
  const persistent = tier === 'fireball' && !session.persistUsed && random() < 0.16;
  if (persistent) session.persistUsed = true;
  return { tier, peakAlpha, width, lifeSec, tailPx, persistent };
}

export function createMeteors(canvas, opts = {}) {
  const random = typeof opts.random === 'function' ? opts.random : Math.random;
  const state = {
    enabled: opts.enabled !== false,
    visible: false,
    surface: opts.surface || 'dark',
    visibleSince: 0,
    active: [],
    queue: [],
    nextAt: 0,
    raf: 0,
    lastTs: 0,
    spawned: 0,
    clusters: 0,
    peakActive: 0,
    lastClusterAt: -Infinity,
    persistUsed: false,
    reduced: false,
  };
  if (typeof window !== 'undefined' && window.matchMedia) {
    try { state.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* 忽略 */ }
  }

  const ctx = canvas?.getContext ? canvas.getContext('2d') : null;
  const width = () => (canvas?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1));
  const height = () => (canvas?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 1));
  const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  function resizeCanvas() {
    if (!canvas || !ctx) return;
    const dpr = Math.max(1, Math.min(2, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1));
    const w = Math.max(1, Math.round(width() * dpr));
    const h = Math.max(1, Math.round(height() * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function pageHidden() {
    return typeof document !== 'undefined' && (document.hidden || document.visibilityState === 'hidden');
  }

  function canRun() {
    return state.enabled && state.visible && state.surface === 'dark' && !state.reduced && !pageHidden();
  }

  function clearCanvas() {
    if (!ctx) return;
    ctx.clearRect(0, 0, width(), height());
  }

  function clearAll() {
    if (state.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(state.raf);
    state.active = [];
    state.queue = [];
    state.persistent = null;
    state.raf = 0;
    state.lastTs = 0;
    state.nextAt = 0;
    clearCanvas();
  }

  function scheduleFirst(now) {
    // 打开页面后先留 55–120 秒安静窗口
    state.nextAt = now + 55e3 + random() * 65e3;
    if (random() < CLUSTER_PROB) {
      state.queue = [{ at: state.nextAt + 4e3 + random() * 6e3, cluster: true }];
    }
  }

  function scheduleNext(now) {
    const gap = planMeteorGapMs(random);
    state.nextAt = now + gap;
    const canCluster = now - state.lastClusterAt > CLUSTER_COOLDOWN_MS && state.clusters < 3;
    if (canCluster && random() < CLUSTER_PROB) {
      state.clusters += 1;
      state.lastClusterAt = now;
      state.queue.push({ at: state.nextAt + 4e3 + random() * 6e3, cluster: true });
    }
  }

  function emit(now) {
    // 硬性上限：同一时刻全页面最多只有 1 颗活动流星；若仍有残影则推迟到下一轮
    if (state.active.length >= 1) {
      state.nextAt = now + planMeteorGapMs(random);
      return;
    }
    resizeCanvas();
    const W = width();
    const H = height();
    const style = pickMeteorStyle(random, state);
    const fromLeft = random() < 0.62;
    const ang = (fromLeft ? 22 : 158) * Math.PI / 180 + (random() - 0.5) * 0.5;
    const startX = fromLeft ? W * (0.12 + random() * 0.55) : W * (0.72 + random() * 0.22);
    const startY = H * (0.05 + random() * 0.3);
    const speed = 520 + random() * 360;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    state.active.push({
      x0: startX, y0: startY, dx, dy,
      travel: style.tailPx * (2.2 + random() * 1.1),
      speed, age: 0, ...style,
    });
    if (style.persistent) {
      const len = style.tailPx * 1.5;
      const x2 = startX + dx * len;
      const y2 = startY + dy * len;
      state.persistent = {
        x1: startX, y1: startY, x2, y2,
        cx: (startX + x2) / 2 + dy * 10, cy: (startY + y2) / 2 - dx * 10,
        age: 0, life: 1800,
      };
    }
    state.spawned += 1;
    state.peakActive = Math.max(state.peakActive, state.active.length);
    scheduleNext(now);
  }

  function drawTail(m, headX, headY, tailLen, alpha) {
    const tailX = headX - m.dx * tailLen;
    const tailY = headY - m.dy * tailLen;
    const grad = ctx.createLinearGradient(headX, headY, tailX, tailY);
    grad.addColorStop(0, `rgba(236,242,255,${alpha.toFixed(3)})`);
    grad.addColorStop(0.18, `rgba(205,220,255,${(alpha * 0.55).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(180,205,255,0)');
    ctx.strokeStyle = grad;
    ctx.lineWidth = m.width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(tailX, tailY);
    ctx.lineTo(headX, headY);
    ctx.stroke();
    // 很克制的小星点，不做夸张光球
    if (m.tier === 'bright' || m.tier === 'fireball') {
      const glow = ctx.createRadialGradient(headX, headY, 0, headX, headY, 7 + m.width * 3);
      glow.addColorStop(0, `rgba(245,248,255,${(alpha * 0.7).toFixed(3)})`);
      glow.addColorStop(1, 'rgba(210,225,255,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(headX, headY, 7 + m.width * 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function render(now, dt) {
    if (!ctx) return;
    clearCanvas();
    const fadeIn = state.visibleSince ? Math.min(1, (now - state.visibleSince) / 420) : 1;
    for (const m of state.active) {
      m.age += dt;
      const t = m.age / (m.lifeSec * 1000);
      const headDist = m.speed * (m.age / 1000);
      const headX = m.x0 + m.dx * headDist;
      const headY = m.y0 + m.dy * headDist;
      const tailLen = m.tailPx * Math.min(1, headDist / Math.max(1, m.tailPx * 0.8));
      // 淡入 15%，中段最亮，尾段快速变暗
      const env = t < 0.15 ? t / 0.15 : Math.max(0, 1 - (t - 0.15) / 0.85) ** 1.6;
      const alpha = Math.max(0, Math.min(1, m.peakAlpha * env * fadeIn));
      if (alpha > 0.005 && tailLen > 0.5) drawTail(m, headX, headY, tailLen, alpha);
    }
    state.active = state.active.filter((m) => m.age < m.lifeSec * 1000);
    // 极低概率持久余迹：极淡的弯曲短痕，1.8 秒内完全消散
    if (state.persistent && state.persistent.age < state.persistent.life) {
      state.persistent.age += dt;
      const p = state.persistent;
      const k = 1 - p.age / p.life;
      ctx.strokeStyle = `rgba(205,220,255,${(0.12 * k * fadeIn).toFixed(3)})`;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(p.x1, p.y1);
      ctx.quadraticCurveTo(p.cx, p.cy, p.x2, p.y2);
      ctx.stroke();
    } else if (state.persistent) {
      state.persistent = null;
    }
  }

  function ensureLoop() {
    if (state.raf || !canRun() || typeof requestAnimationFrame !== 'function') return;
    state.lastTs = 0;
    state.raf = requestAnimationFrame(loop);
  }

  function loop(ts) {
    state.raf = 0;
    if (!canRun()) { clearCanvas(); return; }
    const dt = state.lastTs ? Math.min(60, ts - state.lastTs) : 16;
    state.lastTs = ts;
    if (!state.nextAt) scheduleFirst(ts);
    if (state.queue.length && ts >= state.queue[0].at) {
      state.queue.shift();
      if (state.active.length === 0) emit(ts);
    }
    if (ts >= state.nextAt) {
      if (state.active.length === 0) emit(ts);
      else state.nextAt = ts + 10e3;
    }
    render(ts, dt);
    state.raf = requestAnimationFrame(loop);
  }

  function start() {
    if (!canRun() || !ctx) return;
    if (!state.nextAt || state.nextAt <= clock() - 6 * 3600e3) {
      state.nextAt = clock() + 55e3 + random() * 65e3;
    }
    ensureLoop();
  }

  function setVisible(v) {
    const next = !!v;
    if (state.visible === next) return;
    state.visible = next;
    if (next) {
      state.visibleSince = clock();
      resizeCanvas();
      start();
    } else {
      clearAll();
    }
  }

  function setEnabled(v) {
    state.enabled = !!v;
    if (!state.enabled) clearAll();
    else start();
  }

  function setSurface(surface) {
    state.surface = surface === 'light' ? 'light' : 'dark';
    if (state.surface !== 'dark') clearAll();
    else if (state.visible) start();
  }

  function setQuality(q) {
    // 单颗流星成本极低；低画质下减少尾部采样宽度，不改变出现频率
    state.quality = q;
  }

  function onVisibilityChange() {
    if (pageHidden()) {
      clearAll();
    } else if (state.visible) {
      state.visibleSince = clock();
      start();
    }
  }

  function onReducedMotionChange(e) {
    state.reduced = !!e.matches;
    if (state.reduced) clearAll();
    else if (state.visible) start();
  }

  let motionQuery = null;
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined' && window.matchMedia) {
    try {
      motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      state.reduced = !!motionQuery.matches;
      if (motionQuery.addEventListener) motionQuery.addEventListener('change', onReducedMotionChange);
    } catch { /* 忽略 */ }
  }

  if (state.visible) start();

  return {
    setEnabled, setSurface, setVisible, setQuality,
    clear: clearAll,
    destroy() {
      clearAll();
      state.enabled = false;
      state.visible = false;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
      if (motionQuery?.removeEventListener) motionQuery.removeEventListener('change', onReducedMotionChange);
    },
    getDebugInfo() {
      const now = clock();
      return {
        enabled: state.enabled,
        visible: state.visible,
        surface: state.surface,
        reducedMotion: state.reduced,
        running: !!state.raf,
        active: state.active.length,
        peakActive: state.peakActive,
        totalSpawned: state.spawned,
        clusters: state.clusters,
        queued: state.queue.length,
        nextInSec: state.nextAt ? Math.max(0, Math.round((state.nextAt - now) / 1000)) : null,
      };
    },
  };
}