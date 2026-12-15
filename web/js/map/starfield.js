/**
 * 星空背景（第 3 节）。
 *
 * 为什么自己做
 * ------------
 * MapLibre 的 sky 规范**没有星空**（文档原话："The sky specification has no
 * `space-color` or star field"），而且 "MapLibre draws the globe on a transparent
 * canvas, so what you see around the sphere is the background of the map container"。
 *
 * 也就是说**地球外围是页面 CSS 背景，不是引擎画的**。银河只能自己做。
 *
 * 设计
 * ----
 * - 画在地图容器底层的 `<canvas>` 上
 * - 3D 模式显示、2D 模式隐藏（2D 是平面地图，星空会干扰读图）
 * - 跟着相机视角走（缩放/旋转时视差合理），不是固定死在屏幕上
 * - 银河带按**真实银道面方向**放：银道面相对赤道面倾角 62.87°，
 *   升交点赤经 282.86°——不是随便画一条斜带
 * - 亮度低，不抢地图的戏；浅色模式下淡
 *
 * 星表：NASA Tycho 是公有领域。这里用程序化生成的亮星（按星等分布）+
 * 银道面加密度，视觉上足够，不引入 MB 级数据。
 */

const DEG = Math.PI / 180;

/** 银道面参数（J2000）。 */
const GALACTIC = {
  /** 银道倾角 i（相对赤道面）。 */
  inclination: 62.87 * DEG,
  /** 升交点赤经 Ω。 */
  ascendingNode: 282.86 * DEG,
  /** 银心赤经 α_GC。 */
  centerRA: 266.405 * DEG,
  /** 银心赤纬 δ_GC。 */
  centerDec: -28.936 * DEG,
};

/**
 * 赤道坐标 → 银道坐标（返回银纬，度）。
 *
 * 银纬 = 0 就是银道面。
 */
export function galacticLatitude(raDeg, decDeg) {
  const a = raDeg * DEG;
  const d = decDeg * DEG;
  const sinB = Math.sin(d) * Math.cos(GALACTIC.inclination)
    - Math.cos(d) * Math.sin(a - GALACTIC.ascendingNode) * Math.sin(GALACTIC.inclination);
  return Math.asin(Math.max(-1, Math.min(1, sinB))) / DEG;
}

/** 银道面 → 赤道坐标（返回 `[raDeg, decDeg]`）。 */
export function galacticToEquatorial(lDeg, bDeg) {
  const l = lDeg * DEG;
  const b = bDeg * DEG;
  const sinD = Math.sin(b) * Math.cos(GALACTIC.inclination)
    + Math.cos(b) * Math.sin(l - GALACTIC.ascendingNode) * Math.sin(GALACTIC.inclination);
  const dec = Math.asin(Math.max(-1, Math.min(1, sinD)));
  const y = Math.cos(b) * Math.cos(l - GALACTIC.ascendingNode);
  const x = Math.sin(b) * Math.sin(GALACTIC.inclination)
    - Math.cos(b) * Math.cos(l - GALACTIC.ascendingNode) * Math.cos(GALACTIC.inclination);
  const ra = GALACTIC.ascendingNode + Math.atan2(y, -x);
  return [((ra / DEG) % 360 + 360) % 360, dec / DEG];
}

/**
 * 生成星表。
 *
 * 用固定种子保证每次画面一致（不闪）。
 *
 * @param {number} [count]
 * @returns {Array<{ra:number, dec:number, mag:number, tint:number}>}
 */
export function buildStarCatalog(count = 2600) {
  // 确定性伪随机（mulberry32）
  let seed = 0x9E3779B9;
  const rnd = () => {
    seed |= 0;
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const stars = [];
  while (stars.length < count) {
    // 均匀球面采样
    const u = rnd() * 2 - 1;
    const dec = Math.asin(u) / DEG;
    const ra = rnd() * 360;

    // 银道面附近加密度（银河带）
    const gb = galacticLatitude(ra, dec);
    const bandWeight = Math.exp(-(gb * gb) / (2 * 12 * 12)); // 高斯，σ=12°
    if (rnd() > 0.35 + 0.65 * bandWeight) continue;

    // 星等：亮星少、暗星多（指数分布）
    const mag = 5.6 - 5.2 * Math.pow(rnd(), 3.2);
    // 色温：蓝白到橙红
    const tint = rnd();
    stars.push({ ra, dec, mag, tint });
  }
  return stars;
}

/** 星等 → 亮度（0~1）。 */
function magToAlpha(mag) {
  return Math.max(0.06, Math.min(1, Math.pow(2.512, -(mag - 1.2)) * 0.9));
}

/** 星色：色温映射到 RGB。 */
function starColor(tint) {
  if (tint < 0.25) return [176, 196, 255]; // 蓝白
  if (tint < 0.55) return [255, 248, 240]; // 白
  if (tint < 0.82) return [255, 226, 186]; // 黄
  return [255, 190, 150];                  // 橙红
}

/**
 * 创建星空画布。
 *
 * @param {HTMLCanvasElement} canvas
 * @param {Object} opts
 * @param {Function} opts.getCamera 返回 `{lon, lat, zoom, bearing}`
 * @returns {Object}
 */
export function createStarfield(canvas, { getCamera }) {
  const ctx = canvas.getContext('2d');
  const stars = buildStarCatalog();
  let visible = false;
  let raf = 0;
  let dpr = 1;
  let w = 0;
  let h = 0;

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  };

  /** 把天球坐标投影到屏幕（带视差）。 */
  const project = (ra, dec, cam) => {
    // 相机方位决定可见天区：以相机经纬度为中心做方位投影
    const lonC = cam.lon * DEG;
    const latC = cam.lat * DEG;
    const a = ra * DEG - lonC;
    const d = dec * DEG;

    const cosC = Math.sin(latC) * Math.sin(d) + Math.cos(latC) * Math.cos(d) * Math.cos(a);
    if (cosC < 0) return null; // 在地平线下

    const k = 1 / (1 + Math.cos(0)); // 方位投影归一化
    const x = Math.cos(d) * Math.sin(a);
    const y = Math.cos(latC) * Math.sin(d) - Math.sin(latC) * Math.cos(d) * Math.cos(a);

    // 缩放越远，星空视野越大（视差合理）
    const scale = Math.min(w, h) * (0.34 + 0.012 * Math.max(0, 6 - cam.zoom));
    void k;
    return {
      x: w / 2 + x * scale,
      y: h / 2 - y * scale * 0.92,
    };
  };

  const draw = () => {
    raf = 0;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!visible) return;

    const cam = getCamera ? getCamera() : { lon: 0, lat: 0, zoom: 2 };
    const isLight = document.documentElement.getAttribute('data-surface') === 'light';
    // 浅色模式下星空淡（页面是浅色的，深空会突兀）
    const globalAlpha = isLight ? 0.34 : 1.0;

    // ---- 银河带：沿银道面画一条弥散光带
    ctx.save();
    for (let l = 0; l < 360; l += 2) {
      const [ra, dec] = galacticToEquatorial(l, 0);
      const p = project(ra, dec, cam);
      if (!p) continue;
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 46);
      const a = 0.028 * globalAlpha;
      g.addColorStop(0, `rgba(196, 206, 255, ${a})`);
      g.addColorStop(1, 'rgba(196, 206, 255, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 46, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // ---- 恒星
    for (const s of stars) {
      const p = project(s.ra, s.dec, cam);
      if (!p) continue;
      if (p.x < -4 || p.x > w + 4 || p.y < -4 || p.y > h + 4) continue;
      const a = magToAlpha(s.mag) * globalAlpha;
      const [r, g, b] = starColor(s.tint);
      const size = s.mag < 2.2 ? 1.7 : (s.mag < 3.6 ? 1.2 : 0.8);
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(draw);
  };

  window.addEventListener('resize', () => { resize(); schedule(); });
  resize();

  return {
    /** 显示 / 隐藏（3D 显示、2D 隐藏）。 */
    setVisible(on) {
      visible = !!on;
      canvas.classList.toggle('is-visible', visible);
      schedule();
    },

    isVisible: () => visible,

    /** 相机变化后重绘。 */
    update() {
      schedule();
    },

    /** 强制重绘（主题切换后星色要跟着淡）。 */
    redraw() {
      schedule();
    },

    destroy() {
      window.removeEventListener('resize', resize);
      if (raf) cancelAnimationFrame(raf);
    },
  };
}
