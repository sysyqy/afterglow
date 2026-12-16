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

/** Nominatim 反向地理编码端点。 */
const NOMINATIM_REVERSE = 'https://nominatim.openstreetmap.org/reverse';

/** Photon 端点。 */
const PHOTON = 'https://photon.komoot.io/api/';

/** 请求超时（毫秒）。 */
const TIMEOUT_MS = 8000;

/** 输入防抖延迟（毫秒）。 */
export const DEBOUNCE_MS = 250;

/** 预取缓存：key = 坐标，value = Promise。 */
const prefetch = new Map();

/** SWR 缓存：新鲜期 10 分钟，超过后先返回旧值再后台刷新，最多保留 24 小时。 */
const SWR_FRESH_MS = 10 * 60 * 1000;
const SWR_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** 搜索结果 SWR 缓存：key = 查询词。 */
const searchCache = new Map();
/** 反向地理编码 SWR 缓存：key = 坐标（4 位小数）。 */
const reverseCache = new Map();

const now = () => Date.now();

/** 读 SWR 缓存：返回 {value, stale} 或 null。 */
function swrGet(map, key) {
  const hit = map.get(key);
  if (!hit) return null;
  const age = now() - hit.at;
  if (age > SWR_MAX_AGE_MS) { map.delete(key); return null; }
  return { value: hit.value, stale: age > SWR_FRESH_MS, at: hit.at };
}

function swrSet(map, key, value, max = 64) {
  map.set(key, { value, at: now() });
  while (map.size > max) map.delete(map.keys().next().value);
}

/** 带超时的 fetch。 */
async function fetchJson(url, timeoutMs = TIMEOUT_MS, signal) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('超时')), timeoutMs);
  const onAbort = () => ctrl.abort(signal.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const resp = await fetch(url, { signal: ctrl.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

/** 把 Nominatim 的「简体;繁體」双写压成单名：洛杉矶;洛杉磯 → 洛杉矶。 */
export function cleanPlaceName(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.split(/[;；]| \/ |／/)[0].trim() || s;
}

/** 把完整 display_name 每一段都去掉「;繁體」双写，并合并连续重复项。 */
function cleanPlaceLabel(raw) {
  const parts = String(raw || '').split(',').map(cleanPlaceName).filter(Boolean);
  return parts.filter((p, i) => i === 0 || p !== parts[i - 1]).join(' · ');
}

/** 从 Nominatim 地址对象里挑一个最具体的城市名（简体优先、去掉繁体重复）。 */
function pickCityName(address, fallback) {
  if (!address) return fallback;
  const raw = address.city || address.town || address.village || address.municipality
    || address.county || address.state || address.country;
  if (!raw) return fallback;
  // Nominatim 的 zh 字段常是「洛杉矶;洛杉磯」或「加利福尼亚州;加利福尼亞州」双写
  return cleanPlaceName(raw) || fallback;
}

/** 真实网络拉取搜索（不查缓存）。 */
async function fetchSearch(q, signal) {
  // ---- 主路：Nominatim
  try {
    const items = await fetchJson(
      `${NOMINATIM}?format=json&limit=6&accept-language=zh-CN&q=${encodeURIComponent(q)}`,
      3500, signal,
    );
    const out = (Array.isArray(items) ? items : []).map((it) => {
      const raw = String(it.display_name || '');
      const name = cleanPlaceName(raw.split(',')[0]) || cleanPlaceLabel(raw) || q;
      const label = cleanPlaceLabel(raw) || name;
      return { label, name, lat: Number(it.lat), lon: Number(it.lon) };
    }).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon));
    if (out.length) return out;
  } catch (err) {
    if (signal?.aborted) throw err;
    /* Nominatim 限流或超时，落到 Photon */
  }

  // ---- 备选：Photon
  const j = await fetchJson(`${PHOTON}?q=${encodeURIComponent(q)}&limit=6`, 5000, signal);
  return (j.features || []).map((f) => {
    const p = f.properties || {};
    const [lon, lat] = f.geometry.coordinates;
    const name = cleanPlaceName(p.name || p.city || p.state || q);
    const rest = [p.city, p.state, p.country].map(cleanPlaceName).filter((x) => x && x !== name);
    return {
      label: [name, ...new Set(rest)].join(' · '),
      name,
      lat,
      lon,
    };
  }).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon));
}

/**
 * 搜索地名（SWR：命中旧缓存秒回，同时后台静默刷新）。
 *
 * @param {string} q 查询词（至少 2 个字符）
 * @returns {Promise<Array<{label, name, lat, lon}>>}
 */
export async function geocode(q, signal) {
  const key = q.trim().toLowerCase();
  const cached = swrGet(searchCache, key);
  if (cached) {
    if (cached.stale) {
      // 后台静默更新，不阻塞调用方；失败静默保留旧值
      fetchSearch(q).then((list) => swrSet(searchCache, key, list)).catch(() => {});
    }
    return cached.value;
  }
  const list = await fetchSearch(q, signal);
  swrSet(searchCache, key, list);
  return list;
}

/** 真实网络拉取反向地理编码（不查缓存）。 */
async function fetchReverse(lat, lon, signal) {
  const url = `${NOMINATIM_REVERSE}?format=jsonv2&zoom=10&addressdetails=1&accept-language=zh-CN`
    + `&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`;
  try {
    const j = await fetchJson(url, 3500, signal);
    const name = pickCityName(j?.address, '') || cleanPlaceName(String(j?.display_name || '').split(',')[0]);
    if (name) return { name, lat, lon };
  } catch (err) {
    if (signal?.aborted) throw err;
  }
  // 备选：BigDataCloud 免费反向编码（无需 key）
  try {
    const j = await fetchJson(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat.toFixed(5)}`
      + `&longitude=${lon.toFixed(5)}&localityLanguage=zh`,
      5000, signal,
    );
    const name = cleanPlaceName(j?.city || j?.locality || j?.principalSubdivision || '');
    if (name) return { name, lat, lon };
  } catch (err) {
    if (signal?.aborted) throw err;
  }
  return null;
}

/**
 * 反向地理编码：经纬度 → 真实城市名（如「洛杉矶」）。
 * SWR：旧缓存直接秒出，超过新鲜期时后台静默更新。
 *
 * @returns {Promise<{name:string, lat:number, lon:number, fromCache?:boolean}|null>}
 */
export async function reverseGeocode(lat, lon, { signal } = {}) {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = swrGet(reverseCache, key);
  if (cached) {
    if (cached.stale) {
      fetchReverse(lat, lon).then((res) => { if (res) swrSet(reverseCache, key, res); }).catch(() => {});
    }
    return { ...cached.value, fromCache: true };
  }
  const res = await fetchReverse(lat, lon, signal);
  if (res) swrSet(reverseCache, key, res);
  return res;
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
  // 只写不删会随搜索一直涨；解析后 30 秒清掉，并把表压到 32 条以内
  p.finally(() => {
    setTimeout(() => { if (prefetch.get(key) === p) prefetch.delete(key); }, 30000);
  });
  while (prefetch.size > 32) {
    const first = prefetch.keys().next().value;
    prefetch.delete(first);
  }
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
  let seq = 0;
  let ctrl = null;
  let items = [];
  let activeIdx = -1;

  const close = () => {
    list.hidden = true;
    activeIdx = -1;
  };

  const highlight = (idx) => {
    const lis = [...list.querySelectorAll('li[role="option"]')];
    if (!lis.length) return;
    activeIdx = ((idx % lis.length) + lis.length) % lis.length;
    lis.forEach((li, i) => {
      const on = i === activeIdx;
      li.classList.toggle('is-active', on);
      li.setAttribute('aria-selected', String(on));
    });
  };

  const pick = (it) => {
    close();
    input.value = it.name;
    onPick(it);
  };

  const render = (listItems) => {
    items = listItems;
    list.innerHTML = '';
    activeIdx = -1;
    list.setAttribute('role', 'listbox');
    if (!listItems.length) {
      const li = document.createElement('li');
      li.className = 'is-hint';
      li.textContent = '没找到这个地点，试试换个写法或直接点地图';
      list.appendChild(li);
      list.hidden = false;
      return;
    }
    // 列表一出来就预取第一条，点选时直接命中缓存
    if (onPrefetch) onPrefetch(listItems[0].lat, listItems[0].lon);
    for (const it of listItems) {
      const li = document.createElement('li');
      li.textContent = it.label;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      li.addEventListener('mouseenter', () => {
        if (onPrefetch) onPrefetch(it.lat, it.lon);
      });
      li.addEventListener('click', () => pick(it));
      list.appendChild(li);
    }
    list.hidden = false;
  };

  const onInput = () => {
    clearTimeout(timer);
    const q = input.value.trim();
    // 新输入/清空立刻中止上一个请求，避免慢响应覆盖新关键词（#14）
    if (ctrl) { ctrl.abort(); ctrl = null; }
    const my = ++seq;
    if (q.length < 2) { close(); return; }
    timer = setTimeout(async () => {
      ctrl = new AbortController();
      try {
        const res = await geocode(q, ctrl.signal);
        if (my !== seq) return; // 过期响应丢弃
        render(res);
      } catch (err) {
        if (my !== seq || err?.name === 'AbortError') return;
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
    if (e.key === 'Escape') { close(); return; }
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); highlight(activeIdx + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(activeIdx - 1); }
    else if (e.key === 'Enter') {
      const it = items[activeIdx >= 0 ? activeIdx : 0];
      if (it) { e.preventDefault(); pick(it); }
    }
  };

  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKey);
  document.addEventListener('click', onDocClick);

  return {
    destroy() {
      clearTimeout(timer);
      if (ctrl) ctrl.abort();
      input.removeEventListener('input', onInput);
      input.removeEventListener('keydown', onKey);
      document.removeEventListener('click', onDocClick);
    },
  };
}
