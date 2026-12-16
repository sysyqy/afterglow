# 旧版手工 / 废弃 E2E 脚本

这里存放 2026-12 之前编写的本地手工诊断脚本，**不在 CI 中运行，不作为当前 MapLibre 地球或产品回归的证据**。

- `globe.mjs` 是旧版 Cesium 架构测试，检查 `#map-3d`、`window.Cesium`、`window.__afterglow.scroll.getGlobe()`；当前实现是 MapLibre GL JS 球面投影，对应测试已重写为 `tests/e2e/map.mjs`。
- 其余 `round2.mjs`、`verify.mjs`、`theme_*.mjs` 等脚本依赖旧 DOM、旧三模型结构或固定 8799 端口，仅保留用于历史对照。
- 当前生效测试：`tests/e2e/core.mjs`、`map.mjs`、`sun.mjs`、`meteor.mjs`（Fast CI），`meteor_long.mjs` 为 10 分钟验收长测；公共库 `lib.mjs` 与夹具 `fixtures/` 在上一级目录。
