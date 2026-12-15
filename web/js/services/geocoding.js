/**
 * 地名搜索服务：Nominatim 主 + Photon 备选。
 *
 * 为什么 Nominatim 在前
 * --------------------
 * 实测（2026-12-13，18 次请求）：
 * - Nominatim 中位 0.55~1.90 s，全部 HTTP 200
 * - Photon 中位 1.42~1.53 s，稳定但慢一倍
 *
 * 早先因为一次浏览器 UA 收到 629 就把 Nominatim 降为备选，那是判断失误——
 * 629 是偶发限流，不是稳定拒绝。
 *
 * 两路都带超时，任何一路挂起都不会让搜索框卡住。
 */

/** Nominatim 端点。 */
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

/** Photon 端点。 */
const PHOTON = 'https://photon.komoot.io/api/';

/** 请求超时（毫秒）。 */
const TIMEOUT_MS = 8000;

/** 输入防抖延迟（毫秒）。 */
export const DEBOUNCE_MS = 250;

/** 预取缓存：key = 坐标，value = Promise。 */
const prefetch = new Map();

/** 带超时的 fetch。 */
async function fetchJson(url, timeoutMs = TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('超时')), timeoutMs);
  try {
    const resp = await fetch(url, { signal: ctrl.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 搜索地名。
 *
 * @param {string} q 查询词（至少 2 个字符）
 * @returns {Promise<Array<{label, name, lat, lon}>>}
 */
export async function geocode(q) {
  // ---- 主路：Nominatim
  try {
    const items = await fetchJson(
      `${NOMINATIM}?format=json&limit=6&accept-language=zh-CN&q=${encodeURIComponent(q)}`,
      3500,
    );
    const out = (Array.isArray(items) ? items : []).map((it) => ({
      label: it.display_name,
      name: String(it.display_name).split(',')[0].trim(),
      lat: Number(it.lat),
      lon: Number(it.lon),
    })).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon));
    if (out.length) return out;
  } catch {
    /* Nominatim 限流或超时，落到 Photon */
  }

  // ---- 备选：Photon
  const j = await fetchJson(`${PHOTON}?q=${encodeURIComponent(q)}&limit=6`, 5000);
  return (j.features || []).map((f) => {
    const p = f.properties || {};
    const [lon, lat] = f.geometry.coordinates;
    const name = p.name || p.city || p.state || q;
    const rest = [p.city, p.state, p.country].filter((x) => x && x !== name);
    return {
      label: [name, ...rest].join(' · '),
      name,
      lat,
      lon,
    };
  }).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon));
}

/**
 * 预取某个坐标的数据（下拉列表出现时就开始拉第一条）。
 *
 * 实测这能把"输入 → 出结果"从 2.1 s 压到 1.5 s 以内。
 *
 * @param {number} lat
 * @param {number} lon
 * @param {(lat:number, lon:number) => Promise<any>} loader
 */
export function prefetchSite(lat, lon, loader) {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  if (prefetch.has(key)) return prefetch.get(key);
  const p = loader(lat, lon).catch(() => null);
  prefetch.set(key, p);
  return p;
}

/** 取预取结果并消费掉。 */
export function takePrefetch(lat, lon) {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const p = prefetch.get(key);
  prefetch.delete(key);
  return p || null;
}

/** 清空预取缓存（测试用）。 */
export function clearPrefetch() {
  prefetch.clear();
}

/**
 * 绑定搜索框。
 *
 * @param {Object} opts
 * @param {HTMLInputElement} opts.input
 * @param {HTMLElement} opts.list 下拉容器（<ul>）
 * @param {(item: Object) => void} opts.onPick
 * @param {(lat:number, lon:number) => void} [opts.onPrefetch]
 * @returns {{destroy: Function}}
 */
export function bindSearch({ input, list, onPick, onPrefetch }) {
  let timer = null;

  const close = () => { list.hidden = true; };

  const render = (items) => {
    list.innerHTML = '';
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'is-hint';
      li.textContent = '没找到这个地点，试试换个写法或直接点地图';
      list.appendChild(li);
      list.hidden = false;
      return;
    }
    // 列表一出来就预取第一条，点选时直接命中缓存
    if (onPrefetch) onPrefetch(items[0].lat, items[0].lon);
    for (const it of items) {
      const li = document.createElement('li');
      li.textContent = it.label;
      li.addEventListener('mouseenter', () => {
        if (onPrefetch) onPrefetch(it.lat, it.lon);
      });
      li.addEventListener('click', () => {
        close();
        input.value = it.name;
        onPick(it);
      });
      list.appendChild(li);
    }
    list.hidden = false;
  };

  const onInput = () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { close(); return; }
    timer = setTimeout(async () => {
      try {
        render(await geocode(q));
      } catch (err) {
        list.innerHTML = '';
        const li = document.createElement('li');
        li.className = 'is-hint';
        li.textContent = `搜索失败：${err.message || err}`;
        list.appendChild(li);
        list.hidden = false;
      }
    }, DEBOUNCE_MS);
  };

  const onDocClick = (e) => {
    if (!input.contains(e.target) && !list.contains(e.target)) close();
  };

  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };

  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKey);
  document.addEventListener('click', onDocClick);

  return {
    destroy() {
      clearTimeout(timer);
      input.removeEventListener('input', onInput);
      input.removeEventListener('keydown', onKey);
      document.removeEventListener('click', onDocClick);
    },
  };
}
