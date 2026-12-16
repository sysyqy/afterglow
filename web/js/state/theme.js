/**
 * 主题状态机：默认浅色 + 天色连续插值。
 *
 * 第 1 节：默认锁定浅色
 * --------------------
 * 旧版"自动"模式按太阳高度角切 surface（白天浅、傍晚深），用户 17:41
 * 打开看到深色，以为是浅色模式崩坏。
 *
 * 现在 surface 默认锁定 light，不再随时间自动切 dark。
 * 切换器只有 浅色 / 深色 两档，手动值存 localStorage。
 *
 * 第 2 节：天色连续插值，不跳档
 * ------------------------------
 * 旧版 data-sky 是 8 个离散档，档位切换时 --accent 立刻换值，视觉上硬跳。
 *
 * 现在按太阳高度角 h（-18° ~ +30°）在 8 个色锚点之间做单调三次 Hermite
 * （PCHIP）插值，只写四个注册变量 --tint-accent / --tint-bg-start /
 * --tint-bg-end / --tint-glow；CSS 侧 tint.css 用 @property 注册并统一
 * transition，--accent / --glow / --accent-soft 别名直接引用注册变量。
 * JS 不再内联直写别名（旧版直写导致 --accent 0ms 硬跳、与补间部分脱节）。
 * data-sky 仅保留为调试属性，不承载颜色。
 */

/** localStorage 键（旧版两档模式，仅作兼容读取）。 */
const STORAGE_KEY = 'afterglow.theme-mode';

/** 两档模式（分段开关只展示浅色 / 深色）。 */
export const MODES = ['light', 'dark'];

/** 天色模式：跟随系统 / 深色 / 浅色。 */
export const SKY_MODES = ['sky', 'light', 'dark'];

/** 模式显示名：顶部与设置中心统一为 跟随系统 / 浅色 / 深色。 */
export const MODE_LABELS = {
  sky: '跟随系统',
  light: '浅色',
  dark: '深色',
};

/** 默认模式：自动＝跟随系统 prefers-color-scheme；手动浅色/深色优先并持久化。 */
const DEFAULT_MODE = 'sky';

/**
 * 色锚点：太阳高度角（度）→ accent 颜色。
 *
 * 相邻锚点之间按 h 做 RGB 线性插值。
 */
export const COLOR_ANCHORS = [
  { h: -18, rgb: [0x8E, 0x7A, 0xA8] }, // 深夜紫
  { h: -6, rgb: [0xB9, 0x6A, 0x8C] },  // 暮光
  { h: -2, rgb: [0xE0, 0x8A, 0x3C] },  // 落日金
  { h: 3, rgb: [0xE0, 0x86, 0x63] },   // 日出橘
  { h: 10, rgb: [0xD9, 0x77, 0x57] },  // 基准陶土
  { h: 30, rgb: [0xD9, 0x77, 0x57] },  // 白昼
];

/** 档位边界（仅用于 data-sky 调试属性与 CSS 兜底）。 */
const BANDS = [
  { key: 'night', lo: -90, hi: -18 },
  { key: 'astro', lo: -18, hi: -12 },
  { key: 'nautical', lo: -12, hi: -6 },
  { key: 'blue', lo: -6, hi: -3 },
  { key: 'civil', lo: -3, hi: 0 },
  { key: 'golden', lo: 0, hi: 6 },
  { key: 'day', lo: 6, hi: 30 },
  { key: 'noon', lo: 30, hi: 90 },
];

/** 档位中文名。 */
export const BAND_LABELS = {
  night: '深夜', astro: '天文昏影', nautical: '航海昏影', blue: '蓝调时刻',
  civil: '民用昏影', golden: '黄金时刻', day: '白天', noon: '正午',
};

/** 太阳高度角 → 档位名。 */
export function bandOf(elevationDeg) {
  if (!Number.isFinite(elevationDeg)) return 'day';
  for (const b of BANDS) {
    if (elevationDeg >= b.lo && elevationDeg < b.hi) return b.key;
  }
  return elevationDeg < -18 ? 'night' : 'noon';
}

/**
 * 太阳高度角 + 方位角 → data-sky 值（调试与兜底用）。
 */
export function skyFromSun(elevationDeg, azimuthDeg) {
  const band = bandOf(elevationDeg);
  if (band === 'night' || band === 'noon' || band === 'day') return band;
  if (!Number.isFinite(azimuthDeg)) return `${band}-dusk`;
  const az = ((azimuthDeg % 360) + 360) % 360;
  return az <= 180 ? `${band}-dawn` : `${band}-dusk`;
}

/**
 * 连续天色锚点：太阳高度角 h（-18° ~ +30°）→ 整套天色令牌。
 *
 * 与旧 8 档硬切不同，滑时间轴 / 切城市时所有令牌按 h 线性插值，
 * 界面像苹果天气一样丝滑渐变。
 */
export const TINT_ANCHORS = {
  light: [
    { h: -18, accent: [0x8E, 0x9B, 0xC4], bgStart: [0xEE, 0xF2, 0xF7], bgEnd: [0xE3, 0xE9, 0xF1], glow: [142, 155, 196, 0.10] },
    { h: -12, accent: [0x9A, 0x9C, 0xCB], bgStart: [0xF0, 0xF3, 0xF8], bgEnd: [0xE5, 0xEA, 0xF2], glow: [154, 156, 203, 0.10] },
    { h: -6, accent: [0xA9, 0x96, 0xD0], bgStart: [0xF2, 0xF4, 0xF8], bgEnd: [0xE7, 0xEC, 0xF3], glow: [169, 150, 208, 0.10] },
    { h: -3, accent: [0xD9, 0x77, 0x8E], bgStart: [0xF3, 0xF5, 0xF9], bgEnd: [0xE8, 0xEC, 0xF3], glow: [217, 119, 142, 0.12] },
    { h: 0, accent: [0xE0, 0x7A, 0x56], bgStart: [0xF5, 0xF6, 0xF9], bgEnd: [0xEA, 0xEE, 0xF4], glow: [224, 122, 86, 0.14] },
    { h: 4, accent: [0xE0, 0x8A, 0x3C], bgStart: [0xF5, 0xF6, 0xF9], bgEnd: [0xEA, 0xEE, 0xF4], glow: [224, 138, 60, 0.13] },
    { h: 10, accent: [0xD9, 0x77, 0x57], bgStart: [0xF4, 0xF6, 0xF9], bgEnd: [0xE9, 0xED, 0xF3], glow: [217, 119, 87, 0.10] },
    { h: 30, accent: [0xC9, 0x8A, 0x5E], bgStart: [0xF4, 0xF6, 0xF9], bgEnd: [0xE9, 0xED, 0xF3], glow: [201, 138, 94, 0.08] },
  ],
  dark: [
    { h: -18, accent: [0x8E, 0x9B, 0xC4], bgStart: [0x10, 0x1A, 0x2E], bgEnd: [0x0B, 0x12, 0x22], glow: [142, 155, 196, 0.18] },
    { h: -12, accent: [0x9A, 0x9C, 0xCB], bgStart: [0x11, 0x1D, 0x33], bgEnd: [0x0C, 0x14, 0x26], glow: [154, 156, 203, 0.18] },
    { h: -6, accent: [0xA9, 0x96, 0xD0], bgStart: [0x16, 0x20, 0x38], bgEnd: [0x0F, 0x17, 0x2A], glow: [169, 150, 208, 0.20] },
    { h: -3, accent: [0xB3, 0x94, 0xD8], bgStart: [0x22, 0x1F, 0x2E], bgEnd: [0x16, 0x18, 0x28], glow: [179, 148, 216, 0.20] },
    { h: 0, accent: [0xE0, 0x8A, 0x6C], bgStart: [0x2A, 0x1D, 0x1B], bgEnd: [0x1E, 0x17, 0x17], glow: [224, 138, 108, 0.24] },
    { h: 4, accent: [0xE5, 0x9A, 0x52], bgStart: [0x2B, 0x22, 0x19], bgEnd: [0x1F, 0x19, 0x14], glow: [229, 154, 82, 0.22] },
    { h: 10, accent: [0xD9, 0x77, 0x57], bgStart: [0x14, 0x17, 0x1F], bgEnd: [0x10, 0x13, 0x19], glow: [217, 119, 87, 0.12] },
    { h: 30, accent: [0xC9, 0x8A, 0x5E], bgStart: [0x15, 0x1A, 0x22], bgEnd: [0x11, 0x16, 0x1C], glow: [201, 138, 94, 0.10] },
  ],
};

/** 单调三次 Hermite（PCHIP）插值：锚点处一阶导连续、不过冲。 */
function pchipEval(xs, ys, x) {
  const n = xs.length;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];

  const h = new Array(n - 1);
  const d = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    h[i] = xs[i + 1] - xs[i];
    d[i] = (ys[i + 1] - ys[i]) / h[i];
  }
  const m = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
  }

  let i = 0;
  while (i < n - 2 && x > xs[i + 1]) i += 1;
  const t = (x - xs[i]) / h[i];
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  return h00 * ys[i] + h10 * h[i] * m[i] + h01 * ys[i + 1] + h11 * h[i] * m[i + 1];
}
/**
 * 太阳高度角 → 连续天色令牌（accent / bgStart / bgEnd / glow）。
 *
 * 每个通道在锚点间做 PCHIP 插值：颜色连续、斜率也连续，跨锚点不会出现折角；
 * RGB 通道与 glow alpha 分别插值，最后夹到合法范围。
 *
 * @param {number} h 太阳高度角（度）
 * @param {'light'|'dark'} [surface]
 */
export function tintAt(h, surface = 'light') {
  const list = TINT_ANCHORS[surface] || TINT_ANCHORS.light;
  const xs = list.map((a) => a.h);
  const hv = Math.min(Math.max(Number.isFinite(h) ? h : 10, xs[0]), xs[xs.length - 1]);
  const channel = (key, idx, rounded = true) => {
    const ys = list.map((a) => a[key][idx]);
    const v = pchipEval(xs, ys, hv);
    return rounded ? Math.min(255, Math.max(0, Math.round(v))) : Math.min(1, Math.max(0, v));
  };
  return {
    h: hv,
    accent: [channel('accent', 0), channel('accent', 1), channel('accent', 2)],
    bgStart: [channel('bgStart', 0), channel('bgStart', 1), channel('bgStart', 2)],
    bgEnd: [channel('bgEnd', 0), channel('bgEnd', 1), channel('bgEnd', 2)],
    glow: [
      channel('glow', 0),
      channel('glow', 1),
      channel('glow', 2),
      Number(channel('glow', 3, false).toFixed(4)),
    ],
  };
}

/**
 * 太阳高度角 → accent 的 RGB（连续插值）。
 *
 * @param {number} h 太阳高度角（度）
 * @returns {[number, number, number]} 0~255
 */
export function accentRgbAt(h) {
  if (!Number.isFinite(h)) return COLOR_ANCHORS[4].rgb.slice();
  const A = COLOR_ANCHORS;
  // 低于最低锚点：夹住
  if (h <= A[0].h) return A[0].rgb.slice();
  // 高于最高锚点：夹住
  if (h >= A[A.length - 1].h) return A[A.length - 1].rgb.slice();
  // 找所在区间
  for (let i = 0; i < A.length - 1; i++) {
    const p = A[i];
    const q = A[i + 1];
    if (h >= p.h && h <= q.h) {
      const span = q.h - p.h;
      const t = span === 0 ? 0 : (h - p.h) / span;
      return [
        Math.round(p.rgb[0] + (q.rgb[0] - p.rgb[0]) * t),
        Math.round(p.rgb[1] + (q.rgb[1] - p.rgb[1]) * t),
        Math.round(p.rgb[2] + (q.rgb[2] - p.rgb[2]) * t),
      ];
    }
  }
  return A[4].rgb.slice();
}

/** RGB 数组 → `rgb(r, g, b)`。 */
const rgbStr = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

/**
 * 创建主题状态机。
 *
 * @param {Object} opts
 * @param {HTMLElement} opts.root
 * @param {Function} [opts.onSurfaceChange]
 * @returns {Object}
 */
export function createTheme({ root, onSurfaceChange, onRedraw, initialSkyMode = 'sky' }) {
  let mode = DEFAULT_MODE;
  let skyMode = SKY_MODES.includes(initialSkyMode) ? initialSkyMode : 'sky';
  let elevationDeg = NaN;
  let azimuthDeg = NaN;
  let sky = 'day';
  let pollTimer = null;
  let sunProvider = null;

  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    // 旧值 'auto' 已废弃，按默认浅色处理
    if (saved && MODES.includes(saved)) mode = saved;
  } catch {
    /* 隐私模式下 localStorage 可能不可用 */
  }

  /** 媒体查询：自动模式严格跟随系统浅色/深色，不再按当地太阳高度自行切深。 */
  const darkMq = (() => {
    try { return window.matchMedia('(prefers-color-scheme: dark)'); } catch { return null; }
  })();
  const autoSurface = () => (darkMq?.matches ? 'dark' : 'light');
  const targetSurface = () => (
    skyMode === 'dark' ? 'dark' : skyMode === 'light' ? 'light' : autoSurface()
  );

  // surface 初值必须和当前模式同源，否则首屏会先闪一下另一种表面色。
  let surface = skyMode === 'sky' ? autoSurface() : skyMode;
  try {
    darkMq?.addEventListener?.('change', () => {
      if (skyMode === 'sky') apply();
    });
  } catch { /* 老内核无 addEventListener */ }

  /** 切换落地后通知外部重绘地图（底图显隐切换后强制一帧重绘）。 */
  const notifyRedraw = () => {
    if (typeof onRedraw === 'function') {
      try {
        onRedraw();
      } catch {
        /* 重绘失败不影响主题切换 */
      }
    }
  };

  /**
   * 把连续插值结果写进四个注册天色变量。
   *
   * 只写 --tint-*：--accent / --accent-soft / --glow 由 tint.css 里的别名
   * 引用注册变量，随浏览器对 --tint-* 的补间逐帧变化，不会出现部分元素
   * 0ms 硬跳的割裂感。
   */
  const applyTint = () => {
    const tint = tintAt(elevationDeg, surface);
    const [rr, gg, bb, ga] = tint.glow;
    const hex = (c) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    root.style.setProperty('--tint-accent', hex(tint.accent));
    root.style.setProperty('--tint-bg-start', hex(tint.bgStart));
    root.style.setProperty('--tint-bg-end', hex(tint.bgEnd));
    root.style.setProperty('--tint-glow', `rgba(${rr}, ${gg}, ${bb}, ${ga.toFixed(3)})`);
  };
  const apply = () => {
    const nextSurface = targetSurface();
    mode = nextSurface;
    const nextSky = skyFromSun(elevationDeg, azimuthDeg);
    const surfaceChanged = nextSurface !== surface;
    surface = nextSurface;
    sky = nextSky;
    root.setAttribute('data-surface', surface);
    root.setAttribute('data-sky', sky);
    // 手机状态栏颜色跟着走。旧版只改第一条 meta，第二条带
    // media="(prefers-color-scheme: dark)" 在系统深色时仍会覆盖第一条（#13）。
    // 全部同步更新并去掉 media。
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      meta.removeAttribute('media');
      meta.setAttribute('content', surface === 'dark' ? '#171614' : '#FAF9F5');
    }
    applyTint();
    if (surfaceChanged && onSurfaceChange) onSurfaceChange(surface);
  };

  return {
    getMode: () => mode,
    getSkyMode: () => skyMode,
    getSurface: () => surface,
    getSky: () => sky,
    getBand: () => bandOf(elevationDeg),
    getElevation: () => elevationDeg,

    /** 设定天色模式（sky 跟随系统 / light / dark），手动档存 localStorage。 */
    setSkyMode(next) {
      if (!SKY_MODES.includes(next)) return;
      skyMode = next;
      if (next !== 'sky') {
        try { localStorage.setItem(STORAGE_KEY, next); } catch { /* 忽略 */ }
      } else {
        try { localStorage.removeItem(STORAGE_KEY); } catch { /* 忽略 */ }
      }
      apply();
    },

    /** 设定模式（light / dark）。 */
    setMode(next) {
      if (!MODES.includes(next)) return;
      skyMode = next;
      mode = next;
      try {
        localStorage.setItem(STORAGE_KEY, mode);
      } catch {
        /* 忽略 */
      }
      apply();
    },

    /**
     * 太阳位置变化时调用。
     *
     * @param {number} elev 太阳高度角（度）
     * @param {number} az 太阳方位角（度）
     * @param {boolean} [immediate] 时间轴拖动时每帧直写，不走 CSS 补间
     */
    setSun(elev, az, immediate = false) {
      if (Number.isFinite(elev)) elevationDeg = elev;
      if (Number.isFinite(az)) azimuthDeg = az;
      // 拖动时只把补间压到 140ms，绝不能写 0s：一旦写成 0s，后面切时段、
      // 切城市、重渲染天色都会永久硬跳（旧版 --tint-dur:0s 卡死的根因）。
      if (immediate) root.style.setProperty('--tint-dur', '140ms');
      apply();
    },

    /** 恢复天色过渡时长（拖动结束后调用）。 */
    endScrub() {
      root.style.removeProperty('--tint-dur');
    },

    /** 只更新高度角（兼容旧调用）。 */
    setElevation(deg) {
      this.setSun(deg, azimuthDeg);
    },

    /**
     * 启动 60 秒轮询：太阳高度角变化才重算，交给 CSS transition 补间。
     *
     * 不要每帧重算。
     */
    startPolling(provider) {
      // 重复初始化不能叠加定时器
      if (pollTimer) clearInterval(pollTimer);
      sunProvider = provider;
      const tick = () => {
        if (!sunProvider) return;
        try {
          const s = sunProvider();
          if (s && Number.isFinite(s.elevation)) this.setSun(s.elevation, s.azimuth);
        } catch {
          /* 取不到太阳位置就保持当前色调 */
        }
      };
      tick();
      pollTimer = setInterval(tick, 60000);
    },

    stopPolling() {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
    },

    /** 手动刷新。 */
    refresh: apply,

    /**
     * 切换主题（轻量化交叉淡化）。
     *
     * 旧实现用 document.startViewTransition 做圆形扩散。实测（screencast 逐帧）
     * 整页截屏会把 WebGL 地球冻成静态图：点击后球心像素约 300ms 不变，
     * 过渡播完才跳到新底图；截屏还会触发 GPU ReadPixels 卡顿。
     *
     * 现在：
     * 1. 同一帧内加 `theme-switching` 类并落地状态——地图底图图层、天空、
     *    容器底色由 controller.setSurface 立即切换，不等任何动画。
     * 2. 玻璃层靠 CSS（tokens.css 第 5 层 + motion.css 3.1）盖住旧底色再淡出，
     *    文字与边框的过渡时长在切换窗口内统一压到 --dur-switch。
     * 3. 下一帧移除类名，淡出开始；再下一帧 resolve，调用方此时同步控件状态。
     *
     * @param {HTMLElement} _originEl 旧版扩散圆心；现保留参数以兼容调用方，不再使用
     * @param {'light'|'dark'} [target] 目标模式；不传则切到另一档
     */
    async switchWithTransition(_originEl, target) {
      const next = SKY_MODES.includes(target) ? target : (surface === 'light' ? 'dark' : 'light');
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      const performSwitch = () => {
        root.classList.add('theme-switching');
        skyMode = next;
        try {
          if (next === 'sky') localStorage.removeItem(STORAGE_KEY);
          else localStorage.setItem(STORAGE_KEY, next);
        } catch {
          /* 忽略 */
        }
        apply();
      };

      performSwitch();
      if (reduce) {
        root.classList.remove('theme-switching');
        notifyRedraw();
        return next;
      }

      // 两帧：第一帧 ::before 以 opacity 1 盖住旧底色，第二帧移除类名开始淡出
      await new Promise((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            root.classList.remove('theme-switching');
            resolve();
          });
        });
      });
      notifyRedraw();
      return next;
    },
  };
}
