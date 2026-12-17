/**
 * Service Worker 启动与版本更新守卫。
 *
 * 必须在页面主模块之前加载，且不能依赖任何带版本戳的模块：
 * 1. 注册 SW 时使用 updateViaCache: 'none'，绕过 HTTP 缓存检查新 sw.js；
 * 2. 已在旧版本控制下的页面一旦被新 SW 接管，自动刷新一次，避免新 HTML 配旧 JS 混跑；
 * 3. 回到前台时再触发一次 update 检查，长时间挂着的标签页也能尽快换到新版本。
 */
(function () {
  'use strict';
  if (!('serviceWorker' in navigator)) return;
  if (!/^https?:$/.test(location.protocol)) return;
  if (location.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(location.hostname)) return;

  var hadController = !!navigator.serviceWorker.controller;
  var reloading = false;

  function reloadOnceForNewWorker() {
    if (!hadController || reloading) return;
    var last = 0;
    try { last = Number(sessionStorage.getItem('afterglow.sw-reload-at') || 0); } catch (e) { /* 忽略 */ }
    if (Date.now() - last < 20000) return;
    try { sessionStorage.setItem('afterglow.sw-reload-at', String(Date.now())); } catch (e) { /* 忽略 */ }
    reloading = true;
    location.reload();
  }

  navigator.serviceWorker.addEventListener('controllerchange', reloadOnceForNewWorker);

  var register = function () {
    navigator.serviceWorker.register('./sw.js?v=202612171437', { updateViaCache: 'none' })
      .then(function (reg) {
        if (reg && typeof reg.update === 'function') reg.update().catch(function () {});
        document.addEventListener('visibilitychange', function () {
          if (!document.hidden && reg && typeof reg.update === 'function') {
            reg.update().catch(function () {});
          }
        });
      })
      .catch(function () { /* 注册失败不影响主功能 */ });
  };

  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
})();
