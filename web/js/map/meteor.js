/**
 * 随机流星系统（独立 2D canvas，压在星空之上、地图之下）。
 *
 * 规则：
 * - 没有流星雨也会在 2–4 秒内随机出现 1–2 颗；
 * - 小概率出现 3–5 / 6–10 颗的小群，极少数情况 11–18 颗；
 * - 每颗流星随机起点、随机斜向、随机寿命；只在有流星活跃时跑 rAF，空闲不耗电。
 */

const rand = (a, b) => a + Math.random() * (b - a);

function pickBurstCount() {
  const r = Math.random();
  if (r < 0.72) return Math.random() < 0.62 ? 1 : 2;
  if (r < 0.91) return 3 + Math.floor(Math.random() * 3);
  if (r < 0.985) return 6 + Math.floor(Math.random() * 5);
  return 11 + Math.floor(Math.random() * 8); // 最多 18 颗，不超过一场小流星雨的规模
}

export function createMeteors(canvas, { enabled = true } = {}) {
  const ctx = canvas.getContext('2d');
  const state = {
    visible: false,
    enabled: !!enabled,
    surface: document.documentElement.getAttribute('data-surface') === 'dark' ? 'dark' : 'light',
    w: 0, h: 0, dpr: 1,
    raf: 0,
    timer: 0,
    meteors: [],
    pending: [],
    destroyed: false,
    total: 0,
    lastBurstAt: 0,
  };

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.dpr = dpr;
    state.w = window.innerWidth;
    state.h = window.innerHeight;
    canvas.width = Math.max(1, Math.round(state.w * dpr));
    canvas.height = Math.max(1, Math.round(state.h * dpr));
    canvas.style.width = `${state.w}px`;
    canvas.style.height = `${state.h}px`;
  }

  function spawnMeteor() {
    const w = state.w;
    const h = state.h;
    const fromLeft = Math.random() < 0.5;
    const angle = fromLeft ? rand(0.35, 0.95) : Math.PI - rand(0.35, 0.95);
    const speed = rand(560, 980);
    const length = rand(110, 230);
    const life = rand(0.48, 0.9);
    state.meteors.push({
      x: rand(w * 0.06, w * 0.94),
      y: rand(h * 0.02, h * 0.62),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      len: length,
      age: 0,
      life,
      width: rand(1.1, 2.4),
      alpha: rand(0.62, 1),
    });
    state.total += 1;
  }

  function loop(now) {
    state.raf = 0;
    if (state.destroyed || !state.visible) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - (state.lastT || now)) / 1000));
    state.lastT = now;

    // 延迟爆发的小群
    if (state.pending.length) {
      const due = [];
      const rest = [];
      for (const p of state.pending) {
        if (p.at <= now) { spawnMeteor(); due.push(p); } else rest.push(p);
      }
      state.pending = rest;
    }
    if (state.surface === 'dark' && state.enabled) {
      // 单颗/小群由 timer 触发；这里只负责推进
    }

    const g = ctx;
    const dpr = state.dpr;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    const alive = [];
    for (const m of state.meteors) {
      m.age += dt;
      if (m.age >= m.life) continue;
      alive.push(m);
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      const t = m.age / m.life;
      const fade = t < 0.18 ? t / 0.18 : Math.pow(1 - (t - 0.18) / 0.82, 1.4);
      const sp = Math.hypot(m.vx, m.vy) || 1;
      const tailX = m.x - (m.vx / sp) * m.len * (0.55 + 0.45 * fade);
      const tailY = m.y - (m.vy / sp) * m.len * (0.55 + 0.45 * fade);
      const grad = g.createLinearGradient(tailX, tailY, m.x, m.y);
      grad.addColorStop(0, 'rgba(190, 214, 255, 0)');
      grad.addColorStop(0.55, `rgba(214, 230, 255, ${(0.38 * m.alpha * fade).toFixed(3)})`);
      grad.addColorStop(1, `rgba(255, 250, 238, ${(0.95 * m.alpha * fade).toFixed(3)})`);
      g.strokeStyle = grad;
      g.lineWidth = m.width;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(tailX, tailY);
      g.lineTo(m.x, m.y);
      g.stroke();
      // 头部的微光点
      g.fillStyle = `rgba(255, 252, 242, ${(0.9 * m.alpha * fade).toFixed(3)})`;
      g.beginPath();
      g.arc(m.x, m.y, m.width * 0.72, 0, Math.PI * 2);
      g.fill();
    }
    state.meteors = alive;

    if (state.meteors.length > 0 || state.pending.length > 0) {
      state.raf = requestAnimationFrame(loop);
    } else {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      state.lastT = 0;
    }
  }

  function requestDraw() {
    if (state.raf || state.destroyed || !state.visible) return;
    state.lastT = 0;
    state.raf = requestAnimationFrame(loop);
  }

  function scheduleBurst() {
    if (state.destroyed) return;
    clearTimeout(state.timer);
    if (!state.visible || !state.enabled || state.surface !== 'dark') return;
    const delay = rand(2000, 4000);
    state.timer = setTimeout(() => {
      if (state.destroyed || !state.visible || !state.enabled || state.surface !== 'dark') return;
      const count = pickBurstCount();
      state.lastBurstAt = performance.now();
      spawnMeteor();
      for (let i = 1; i < count; i++) {
        state.pending.push({ at: performance.now() + rand(40, 680) });
      }
      requestDraw();
      scheduleBurst();
    }, delay);
  }

  function onResize() { resize(); }
  window.addEventListener('resize', onResize);
  resize();

  return {
    setVisible(on) {
      const next = !!on;
      if (state.visible === next) return;
      state.visible = next;
      canvas.classList.toggle('is-visible', next);
      if (next) scheduleBurst();
      else {
        clearTimeout(state.timer);
        state.timer = 0;
        state.meteors = [];
        state.pending = [];
        if (state.raf) cancelAnimationFrame(state.raf);
        state.raf = 0;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    },
    isVisible: () => state.visible,
    setEnabled(on) {
      state.enabled = !!on;
      if (!state.enabled) {
        clearTimeout(state.timer);
        state.meteor = [];
      } else if (state.visible) scheduleBurst();
    },
    setSurface(surface) {
      state.surface = surface === 'dark' ? 'dark' : 'light';
      if (state.surface !== 'dark') {
        clearTimeout(state.timer);
        state.meteors = [];
        state.pending = [];
        if (state.raf) cancelAnimationFrame(state.raf);
        state.raf = 0;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      } else if (state.visible && state.enabled) {
        scheduleBurst();
      }
    },
    trigger(count = 1) {
      for (let i = 0; i < count; i++) {
        state.pending.push({ at: performance.now() + i * 90 });
      }
      requestDraw();
    },
    getDebugInfo: () => ({
      visible: state.visible, enabled: state.enabled, surface: state.surface,
      active: state.meteors.length, pending: state.pending.length, total: state.total,
    }),
    destroy() {
      state.destroyed = true;
      clearTimeout(state.timer);
      if (state.raf) cancelAnimationFrame(state.raf);
      window.removeEventListener('resize', onResize);
    },
  };
}
