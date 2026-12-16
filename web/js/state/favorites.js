/**
 * 常用机位收藏（localStorage）。
 *
 * 每条记录：{ id, name, lat, lon, scores: { todaySunrise, todaySunset, ... }, updatedAt }
 * scores 存最近一次加载到的最新分数，用于列表内排序对比。
 */

const STORAGE_KEY = 'afterglow.favorites.v1';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

function idOf(lat, lon) {
  return `${lat.toFixed(3)},${lon.toFixed(3)}`;
}

function sanitizeScores(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of ['todaySunrise', 'todaySunset', 'tomorrowSunrise', 'tomorrowSunset']) {
    if (finite(raw[key])) out[key] = Math.round(raw[key] * 10) / 10;
  }
  return out;
}

function sanitizeList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || !finite(item.lat) || !finite(item.lon)) continue;
    const lat = Math.max(-90, Math.min(90, item.lat));
    const lon = ((item.lon + 540) % 360) - 180;
    const id = idOf(lat, lon);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: typeof item.name === 'string' && item.name.trim()
        ? item.name.trim()
        : `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`,
      lat,
      lon,
      scores: sanitizeScores(item.scores),
      updatedAt: finite(item.updatedAt) ? item.updatedAt : 0,
    });
  }
  return out.slice(0, 24);
}

export function createFavorites() {
  let list = [];
  try {
    list = sanitizeList(JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'));
  } catch {
    list = [];
  }
  const listeners = new Set();
  const persist = () => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch { /* 忽略 */ }
  };
  const notify = () => {
    for (const fn of listeners) {
      try { fn(list); } catch { /* 忽略 */ }
    }
  };

  return {
    getAll: () => list.map((f) => ({ ...f, scores: { ...f.scores } })),
    has(lat, lon) {
      const id = idOf(lat, lon);
      return list.some((f) => f.id === id);
    },
    toggle(site) {
      if (!site || !finite(site.lat) || !finite(site.lon)) return false;
      const lat = Math.max(-90, Math.min(90, site.lat));
      const lon = ((site.lon + 540) % 360) - 180;
      const id = idOf(lat, lon);
      const idx = list.findIndex((f) => f.id === id);
      let added;
      if (idx >= 0) {
        list.splice(idx, 1);
        added = false;
      } else {
        list.unshift({
          id,
          name: site.name || `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`,
          lat,
          lon,
          scores: sanitizeScores(site.scores),
          updatedAt: Date.now(),
        });
        added = true;
      }
      persist();
      notify();
      return added;
    },
    /** 用最新 vm 更新对应机位的分数（不存在则忽略）。 */
    updateScores(vm) {
      if (!vm || !finite(vm.latitude) || !finite(vm.longitude)) return;
      const id = idOf(vm.latitude, vm.longitude);
      const fav = list.find((f) => f.id === id);
      if (!fav) return;
      const scores = {};
      for (const s of vm.slots || []) {
        if (!s.empty && finite(s.score)) scores[s.key] = Math.round(s.score * 10) / 10;
      }
      fav.scores = scores;
      fav.name = vm.name || fav.name;
      fav.updatedAt = Date.now();
      persist();
      notify();
    },
    remove(id) {
      const idx = list.findIndex((f) => f.id === id);
      if (idx < 0) return;
      list.splice(idx, 1);
      persist();
      notify();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export { STORAGE_KEY as FAVORITES_STORAGE_KEY };
