# 测试报告（2026-12-17 V3 质量重建）

测试时间：2026-12-17 02:30–05:35（UTC+8）
测试对象：代码提交 `5ba5879`、`50069fb`、`4714bf9`；视觉验收 manifest 记录 `commit: 50069fb`
版本戳：`202612170430`
测试环境：Windows 本地主机，Node v22.23.2，Python 3.13.16，Playwright 1.66.0 Chromium headless（`--use-gl=angle --enable-unsafe-swiftshader --ignore-gpu-blocklist`）；本地静态站点 `http://127.0.0.1:8799/` 由 `python -m http.server 8799 --bind 127.0.0.1 --directory web` 提供。

## 一、自动检查（命令与真实输出）

| 命令 | 结果 | 关键输出 |
|---|---|---|
| `python scripts/validate_astro.py` | 通过 | 共 23 项断言，未通过 0 项 |
| `node tests/parity/run_js.mjs` + `python tests/parity/run_py.py` | 通过 | 共比对 1021 项，未通过 0 项 |
| `node scripts/stamp_assets.mjs --check` | 通过 | 所有本地 JS/CSS/manifest 均为 `?v=202612170430` |
| `node tests/parity/entry_alignment.mjs` | 通过 | 共 28 项断言，未通过 0 项 |
| `node tests/unit_assessment.mjs` | 通过 | 单源评估测试 9/9 通过 |
| `node tests/unit_timezone.mjs` | 通过 | 12 passed, 0 failed |
| `node tests/unit_meteor.mjs` | 通过 | 5 passed, 0 failed；最短 130 秒、最长 52 分钟、均值在 10–40 分钟量级；关闭开关清理 active/queue/RAF |
| `node tests/unit_polar.mjs` | 通过 | 5/5 passed；极夜压暗、极昼保留雪白、77°/80° 交接连续、三套底图极冠颜色一致 |
| `python -c "yaml.safe_load(...ci.yml)"` | 通过 | CI YAML 解析通过；`unit_meteor` 与 `unit_polar` 已分成两条命令 |

说明：首轮补跑对拍时发现 Python `consensus.py` 三处旧文案导致 3 项失败，已同步 JS 文案后复跑得到 1021/1021 全过；该修复包含在 `50069fb`。

## 二、Playwright 核心端到端回归

命令：`cd tests && npm run test:e2e`（最终一次完整执行退出码 0；日志保存在工作区 `audit_v2/e2e_final3.log`）

### 1. `core.mjs`：19 passed, 0 failed

覆盖：

- 首屏加载地点与四个时段（朝霞/晚霞，今天/明天），页面文本包含 `ECMWF`、`当地时区`、`Asia/Shanghai`、`UTC+8`，不含写死的“今晚的/今晚值得/火烧云概率”。
- 桌面 1440×900：无横向溢出、底部导出按钮与面板在视口内、气候胶囊/右上控件/搜索无重叠。
- 时段切换写入 URL `slot`；主题连续切换 `浅色→深色→浅色→跟随系统→深色`，等待主题交叉淡化完成后验证面板文字 `rgb(240, 244, 250)` 与浅色底色 `rgb(255, 255, 255)`。
- 面板折叠/展开；地图放大 `zoom` 增加 >0.7；全屏进入退出与 `aria-pressed` 同步。
- 手动刷新强制重新请求并更新 `afterglow.site-cache.v4`；清缓存后 localStorage 移除；收藏切换。
- 设置中心抽屉遮罩与关闭；搜索“东京”切换地点并更新标题与四时段。
- 分享路径带 `slot=todaySunset` 重开选中正确；导出工坊 PNG 下载校验 PNG 文件头/尺寸/大小 >12KB；复制纯文本与导出 JSON 有效。
- 移动端 390×844：浅色/深色布局、无横向溢出、顶部不叠压、底部导出按钮在视口内、移动端全屏切换。
- 桌面与移动端 console error / pageerror / 失败请求 / HTTP >=400 均为 0。

### 2. `map.mjs`：6 passed, 0 failed

- 单一影像底图源：仅 Esri 瓦片协议，无旧 Blue Marble / canvas 极冠。
- 行政边界单源：国界/省界同用 `openmaptiles` `boundary` source-layer。
- 底图风格切换：卫星、暗色、地形三套底图均走各自的 `agpolar-*` 极边瓦片协议。
- 缩放阈值前后（4.34→4.36）底图源与瓦片模板保持不变，消除旧版 z=4.35 切换。
- 多区域多缩放控制点 `project/unproject` 往返误差 < 0.002°。
- 地图运行期无控制台错误与失败请求；该组回归在本轮首次复跑时捕获并随后修复了极区 Response 流重复读取错误。

### 3. `sun.mjs`：8 passed, 0 failed

- 夜半球边缘相机：背景太阳真实投影到地球外侧球缘，尺寸克制且不出屏。
- 太阳直射点（正午）与对跖点（午夜）：背景太阳隐藏且被遮挡/位于相机背后。
- 高缩放 `z>=5.35`：背景太阳自动隐藏，不悬浮在局部地图上。
- 6 月/12 月/3 月/9 月南北半球夜半球球缘太阳均可见且位置合理。
- 相机平移时太阳屏幕位置与遮挡关系随几何变化。
- 广州真实日出/日落前后与正午/午夜：背景太阳不出现在不应有位置，星场正常。
- 地图太阳直射点与 `subsolarPoint` 坐标一致，文案标明“地理标记”。
- 太阳测试期间无控制台错误与失败请求。

### 4. `meteor.mjs`：7 passed, 0 failed

- 默认启用、运行中、无立即爆发，首颗仍在未来（初始化等待 55–120 秒，页面加载耗时后剩余 55 秒内但不小于 0）。
- 关闭开关立即清空 `active/queue/RAF/canvas`，禁用期间不再生成；重新开启重新等待 55–120 秒。
- 页面隐藏取消 RAF 并清空活动流星；恢复前台重新安静等待 55–120 秒且不补播。
- `prefers-reduced-motion: reduce` 完全停用，恢复后重新启用。
- 浅色主题停止并清空，切回深色重新排期。
- 流星遮罩 canvas 铺满视口且 `pointer-events: none`；不拦截交互。
- 测试期间无控制台错误与失败请求。

### 5. 多次复跑发现并修复的 E2E 问题

- `meteor.mjs` 首轮复跑暴露 `processPolarTile` 的 `Response` 流重复读取异常；修复后该组与其余 E2E 全过。
- `core.mjs` 主题测试原先固定 `waitForTimeout(500)` 在慢帧时读到过渡中间色；改为等待目标计算样式，仍验证最终值。
- `meteor.mjs` 首颗等待断言原要求页面加载后的剩余秒数仍 ≥54，但加载+地图就绪可能消耗 3 秒左右；改为初始只断言首颗尚未到达，重新启用/恢复后仍严格断言 55–120 秒。

## 三、10 分钟流星长测

命令：`cd tests && npm run test:e2e:long`；记录文件 `tests/e2e/artifacts/meteor/long.json`

| 字段 | 实测值 |
|---|---|
| `durationMs` | 600000 |
| `elapsedSec` | 600 |
| `total` | 1 |
| `peakActive` / `maxActive` | 1 / 1 |
| `clusters` | 0 |
| `sampleCount` | 2276 |
| 事件记录 | `t=85s, total=1, active=1, peak=1, nextInSec=577, clusters=0, queued=0` |
| 结束状态 | `finalDebug.nextInSec=61` |
| `errors` / `failed` / `badResponses` | `[]` / `[]` / `[]` |

说明：该长测记录产生于核心重写提交 `5ba5879`；后续 `50069fb` 只增加同屏单颗硬保护与修复极区响应流，没有提高频率。`4714bf9` 之后复跑 `core.mjs` 仍为 19/19。最终代码另以 `meteor.mjs` 7/7 与真实截图复核。

## 四、真实浏览器视觉验收

命令：`node tests/e2e/visual_audit.mjs docs/screenshots/v3/after 50069fb`（连接真实上游，不 mock；本地 8799 服务；退出码 0）

- 输出：`docs/screenshots/v3/after/` 下 29 张 PNG + `manifest.json`（30 个文件）。
- manifest：`commit: 50069fb`，`entries: 29`，`errors: []`，`failed: []`；每张图记录场景、地点、经纬度、IANA/设备时区、视口、主题、底图样式、缩放和异常信息。
- 关键截图与验收点：
  - `desktop-light.png` / `desktop-dark.png`：1440×900 首页首屏，广州越秀区（23.1291, 113.2644，`Asia/Shanghai`），默认 zoom 2.2；浅深色主题与文字对比正常。
  - `mobile-light.png` / `mobile-dark.png`：390×844（2× DPR 触控）移动端首屏；`mobile-*-settings.png` 设置抽屉；无横向溢出与控件叠压。
  - `desktop-light-settings.png` / `desktop-dark-settings.png` / `desktop-light-workshop.png`：设置中心与导出工坊。
  - 地图高倍与多区域：`map-china-z22/z33/z44/z435/z55/z66/z11-max.png`（中国东部沿海 z2.2→z11）、`map-japan-z56.png`（35.68, 139.69, z5.6）、`map-europe-z54.png`（50, 10, z5.4）、`map-usa-z54.png`（42, -82.5, z5.4）、`map-dateline-z35.png`（0, 179.5, z3.5）。
  - 极区三套底图：`map-arctic-z22-{satellite,dark,terrain}.png` 与 `map-antarctic-z22-{satellite,dark,terrain}.png`；manifest 中 `raster` 为 `agpolar-sat://tile/{z}/{x}/{y}?d=-47&l=3`、`agpolar-dark://…`、`agpolar-terrain://…`，`polarDom=false`（无 canvas 极冠），`layers=0`（无额外极冠图层）。
  - 太阳：`sun-limb-dark.png` 捕获夜半球边缘真实投影太阳，`sunLimbDebug={visible:true,x:1131.3,y:476.6,radius:6.21,distToCenter:412.12,occluded:false,f:0.956}`；`sun-guangzhou-dawn.png` 验证广州日出后 20 分钟太阳位于地球遮挡/相机背后，`visible=false, occluded=true`。
  - 流星：`meteor-event.png` 真实等待 74 秒捕获，`debug={enabled:true,visible:true,surface:'dark',reducedMotion:false,running:true,active:1,peakActive:1,totalSpawned:1,clusters:0,queued:0,nextInSec:3120,canvasAlpha:97}`。
- 人工查看确认：桌面/手机深浅色主题高亮正确；北极正常对比度下无亮青圆盘/暗环，南极少雪白连续；太阳日面可见；流星单颗且克制。
- 已知视觉残余（如实记录，不标记解决）：北极 terrain/satellite 截图做 2.2× 对比增强后仍可见极淡 77–80° 过渡同心弧线；z2 极冠为平滑底色而非真实海冰纹理（详见 `AUDIT.md` 末尾）。

## 五、视觉改造前后对比材料

- 改造前：`docs/screenshots/v3/before/` 20 个文件，包含旧桌面浅/深色、旧移动浅/深色与完整版、旧设置中心、旧导出工坊、旧中国 z2.5/z3.2/z4.8、旧欧洲/日本/美国/日期线/北极放大图、旧线上 `online-desktop-dark.png` 与 `online-mobile-light.png`，以及 `baseline.json`。
- 改造后：`docs/screenshots/v3/after/` 29 张 PNG + `manifest.json`；对应问题清单与根因见 `VISUAL_AUDIT.md`。

## 六、隐私与提交前检查

- 运行 `privacy_scan.py` 扫描工作区全部未提交/待提交文本文件：未命中本机用户名、绝对路径、下载目录、会话 ID 或代理内部标识。
- `tests/e2e/artifacts/` 已加入 `.gitignore`，测试日志与 trace 不进入仓库。
- 旧截图移动到 `docs/screenshots/legacy-v2/`，未删除历史文件；旧 E2E 移动到 `tests/e2e/legacy/` 并保留说明。
- 构建产物与依赖目录未提交；`web/` 静态资源版本戳检查通过。

## 七、线上部署核验（2026-12-17 05:35–05:40 UTC+8 实测）

- 推送：`5d60860..38cd834  main -> main`，包含 `5ba5879`、`50069fb`、`4714bf9`、`38cd834`。
- GitHub Actions：运行 `49910716503`（https://github.com/sysyqy/afterglow/actions/runs/49910716503），结论 `success`，状态 `completed`。
  - 验证 job：`success`（含入口对齐、单数据源评估、IANA 时区、`unit_meteor` + `unit_polar`、双端对拍、天文自检与版本戳检查）。
  - 浏览器回归（Playwright）job：`success`，耗时 1m36s，真实在 CI 上运行 core / map / sun / meteor 四组回归。
  - 构建 Pages 产物：`success`，10s；部署：`success`，10s。
- GitHub Pages 线上抓取（`?v=check...` 绕过缓存）：HTTP 200，HTML 长度 19186；包含“全球霞光观赏预报”和 `?v=202612170430`，全部脚本/样式版本戳统一为 `202612170430`，不含 CARTO；页面 title 为 `越秀区 · 全球霞光观赏预报 | Afterglow`，meta description 为新定位文案。
- 线上真实浏览器冷启动（Playwright Chromium，全新 context，`cache` 无旧缓存）：
  - 桌面 1440×900：页面正文显示“数据 05:38 / 今天傍晚 · 晚霞 · 12月17日 周四 17:45 / 观赏指数 3 / 100 · 模型估算 / 数据一般”，不含“今晚的”；`#map canvas` 已挂载；字体与主题变量生效。浅色面板 `rgb(255, 255, 255)` / 文字 `rgb(18, 26, 40)`；切深色后面板 `rgb(16, 24, 39)` / 文字 `rgb(240, 244, 250)`；`errors=[]`、`failed=[]`。
  - 移动端 390×844 @2x 触控：title 相同，`scrollWidth > innerWidth + 1` 为 `false`，`errors=[]`。
  - 线上实拍截图保存于工作区 `audit_v2/online_after/{online-desktop-light,online-desktop-dark,online-mobile-light}.png`（验收证据，不进入仓库以免扩大提交体积）。
- GitHub 仓库 About：已用 `gh repo edit` 更新 description 为“Afterglow 全球霞光观赏预报：查看全球地点日出与日落时段的朝霞、晚霞观赏条件，按当地 IANA 时区给出观赏指数、最佳时间与天气依据。在线版：https://sysyqy.github.io/afterglow/”；homepage 保持线上地址。
- 本报告与核验记录的补录为纯文档提交（不改 `web/` 代码与资源），部署的页面版本仍为上述 Actions 运行产出的 `38cd834`。

## 八、未验证与边界

- 仅在 Chromium headless 做完整自动化与视觉验收；Firefox、Safari、iOS/Android 真机未验证。
- 真实联网视觉验收脚本不进 CI（CI 使用 mock fixtures 保证离线确定性）；外部底图/预报接口与网络状态会影响实时视觉结果。
- 没有做 Lighthouse 跑分、长期性能监控、真实弱网时长测与用户实拍校准。
- 数据库/接口字段限制与数据源备选策略未在本轮改动；外部服务 4xx/5xx 的展示与降级由既有逻辑处理。