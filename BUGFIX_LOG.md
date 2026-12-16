# 修改记录（2026-12-17）

版本戳：`202612170308`（`web/sw.js` 与全部本地资源 `?v=` 同步）
提交：`5cea4d9`（`main`，已推送并部署到 GitHub Pages，Actions 运行 `49881407344` 全部通过）
提交范围：`web/`、`docs/`、`tests/`、`README.md`、`.github/workflows/ci.yml`

## 数据与评分

- **预报改成单主数据源**：`weather.js` 先只请求 Open-Meteo ECMWF IFS 025（`ecmwf_ifs025`）的观测点与光路；超时、限流或缺字段时才单独请求 GFS（`gfs_seamless`）。不再合并 ICON，也不对源做加权平均。返回里新增 `sourceModel / sourceLabel / isBackup / primaryFailure / dataQuality / fetchedAt`，缓存键升到 `afterglow.site-cache.v3`。
- **省掉一半首屏预报请求**：单个机位从三源 6 个预报请求降到主源 2 个；主源失败时最多再加 2 个备用请求。
- **去掉多模型平均评分路径**：`scoring.js` 新增 `buildAssessment()`、`verdictSingle()`、`evaluateDataConfidence()`、`confidenceLabel()`。旧 `buildConsensus()` 留给 Python/JS 对拍，页面不调用。
- **观赏指数说清楚**：判决区显示“观赏指数 X/100 · 启发式”；删除“三模型分歧”话术；导出 JSON 增加 `sourceModel / sourceLabel / isBackup / dataQuality / confidenceLabel / confidenceReasons / dataFetchedAt`。
- **数据可信度改成可核查扣分**：从 100 起，光路云量缺测按缺测点数扣 12–45 分，AOD 非 CAMS 扣 15，地形缺测扣 10，备用源扣 20，预报提前 12/24/42 小时以上分别扣 6/15/25；对应“数据完整 / 数据一般 / 数据有限 / 数据不足”。
- **AOD 缺测明示并降级**：界面写“缺测，按典型 AOD 0.15 估算”，同时进入可信度扣分与诊断；AOD 晚到后静默重算并提示“气溶胶数据已补全，结果已更新”。
- **旧缓存自动换新**：SWR 命中旧缓存时返回 `refreshPromise`，`main.js` 在后台拉取完成后调用 `applyRebuilt()` 重绘四时段、天色、射线、收藏分数并提示“已更新为最新数据”。
- **警告去重**：`viewmodel.js` 合并四个时段的 warning 后去重，备用源提示只出现一次。

## 界面与交互

- **数据与依据卡**：`renderer.js` 新增 `renderDataInfo()`，列出预报源与网格、数据时间与本地缓存标记、预报提前小时、云量覆盖与缺测数、气溶胶来源、地形遮挡、指数拆分；备用源时显示黄色警告条并加“备用数据源 · GFS”徽标。`index.html` 与 `v6.css` 配套样式。
- **手动刷新按钮**：面板头部新增 `#btn-refresh`；`loadSite({ soft: true, force: true })` 静默刷新，不重置面板；失败保留上次结果并 toast 明示失败原因。
- **地图缩放与全屏**：新增 `#map-controls` 三个按钮（放大、缩小、全屏），桌面贴在面板左侧并随 `--panel-inset` 移动，移动端放在右侧；全屏状态同步 `aria-pressed` 与标签。
- **主题跟随系统**：`theme.js` 的 `auto`（内部值 `sky`）改用 `prefers-color-scheme` 并监听系统变化；手动浅色/深色写入 localStorage 且优先。设置面板与右上角文案改为“跟随系统”。浅色 tint 改为中性冷白，去掉粉色。
- **浅色按钮对比度**：`html[data-surface="light"]` 下 `--text-on-accent` 改为 `#172033`；`#btn-poster` 与工坊“导出 PNG”按钮实测对比度 5.92–6.67:1。
- **移动端 HUD 重排**：390×844 下搜索框 10–52、右上角主题/卫星/定位 62–102、气候胶囊 108–132、地图缩放控件 150–270；气候胶囊字号压到 10px 后 6 项完整显示，无横向裁切。`#climate` 与 `.hud-top-right` 不再重叠。
- **搜索下拉不再被盖住**：`.hud-top-left` 的 `z-index` 提到 26，高于右上角控件；移动端搜索“广州塔”可直接点选结果。
- **面板折叠与展开**：折叠保持宽度并平移出屏，`--panel-inset` 设为 0；展开恢复 420；`round2` 实测地球中心与版权按钮位置无跳动。
- **导出工坊**：海报“综合评分”改成“观赏指数 / 100”；晚霞背景顶部由深紫调亮到 `rgb(46,42,78)`，天际中段同步抬亮；四个模板在工坊里正常切换预览。
- **设置文案**：3D 地球说明改为“显示星空、银河与太阳；流星可单独关闭”。

## SEO 与文档

- **`index.html` 元数据统一**：title 改为“晚霞预报 · 朝霞火烧云指数与卫星云图 | Afterglow”；description、keywords、OG、Twitter、JSON-LD、manifest 全部按 ECMWF 主源、400 km 光路、0–100 观赏指数、免费免登录口径重写；补 `<p class="sr-only" id="site-intro">` 与 `<noscript>` 静态说明。
- **社交预览图重绘**：`web/assets/og-image.png` 去掉“ECMWF / ICON / GFS 独立评分”，改为主源 ECMWF、400 KM 光路、观赏指数。
- **`sitemap.xml`**：新增 `web/sitemap.xml`，列出首页与 2026-12-17 更新日期。
- **README 重写**：改成产品说明，写清功能、主备数据源、真实分辨率、启发式指数定义、限制、本地运行、测试命令、目录、隐私与第三方服务。
- **算法文档更新**：`docs/algorithm.md` 第 4、5、6 节改为单主源评估、可信度扣分表、诊断优先级、请求数量、主题与地图控件说明；`docs/architecture.svg` 去掉“三模型/ICON”旧描述。
- **审计与测试文档**：新增 `AUDIT.md`、`BUGFIX_LOG.md`、`TEST_REPORT.md` 与 `docs/screenshots/` 截图。

## 测试与 CI

- 新增 `tests/unit_assessment.mjs`：覆盖可信度完整、AOD 降级、备用源降级、组合低分、缺测点降级、单源评估、备用留痕、晴空封顶、数据源失败 9 项。
- `tests/package.json` 的 `npm test` 接入单测；`.github/workflows/ci.yml` 增加“单数据源评估与数据可信度测试”步骤。
- `tests/e2e/ten_features.mjs` 的 F5 改成检查单主数据源徽标、数据依据卡、观赏指数与“旧三模型 DOM 数为 0”。
- 修复过程中复测发现并补修两项：浅色主按钮白字低对比度、移动端搜索下拉被主题胶囊拦截点击。

## 未提交或未改动

- 未改 Python 参考实现与对拍基线（`src/afterglow/**`、`tests/parity/**`），旧 `buildConsensus` 兼容路径保留，对拍 1021 项全过。
- 未改上游数据接口、未新增后端、未加统计或广告 SDK。
- 未新增根站点 `robots.txt`，原因见 `AUDIT.md`。