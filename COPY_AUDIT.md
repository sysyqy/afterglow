# COPY_AUDIT.md — V5 更新（2026-12-17）

> V5 文案改动与下方 V3 逐项对照合并阅读；产品口径保持“Afterglow · 全球霞光观赏预报”，不写死“今晚/明早/明晚”。

| 位置 | V5 改动 | 依据 / 回归 |
|---|---|---|
| `web/js/core/scoring.js` 低分裁决 | “希望很小，不建议专程出门/别白跑/别专程跑/希望不大”改为“条件很差，不建议专程前往 / 按模型数据看机会很小，不建议专程跑 / 不建议专程跑 / 机会不大” | V5 自然表述；`src/afterglow/physics/consensus.py` 与 `docs/algorithm.md` 同步；Python/JS 对拍 1021/1021（修复前 2 项失败） |
| `web/js/state/settings.js` `LAYER_DEFS` | 14 个开关各配一句说明，明确“太阳直射点不是天空太阳本体”“月球下点默认关闭、不是天空月亮本体”“地理赤道、天球赤道、黄道、银道面互不替代” | `ui-card-usability.mjs` 6/0、`sun.mjs` 7/0、`astronomy-layers.mjs` 9/0；`COPY_AUDIT` 原“日月标记”含混表述被拆分 |
| 设置中心分组标题 | 七分组：外观与显示 / 默认常驻城市 / 地球地图图层 / 天空与天文 / 辅助参考线（默认关闭）/ 单位与时间 / 恢复与缓存 | `renderer.js`；`desktop-dark-settings.jpg`、`desktop-light-settings.jpg`、`mobile-dark-settings.jpg` |
| 地图符号标签 | `celestial-sun` 明确“太阳直射点 N/Sx.x°”；`celestial-moon` 明确“月球下点”；不再把两者简称“太阳/月亮” | `controller.js`；`sun.mjs`、`moon-orientation.mjs` |
| `web/manifest.webmanifest` / `web/index.html` | `theme_color`/`background_color`/首屏 `theme-color` 改 `#FAF9F5`；shortcuts 保持“今天朝霞/今天晚霞/明天晚霞”；说明 `main.js` 尚未消费 `?slot=` 快捷参数（需后续补或删除，见 `TEST_REPORT.md` 未解决问题） | 文件核对；`core.mjs` manifest 无报错 |
| `README.md` | 全面更新为 V5：14 个独立开关、真实月亮/太阳、银河/参考线、真实底图 URL 与极区 overlay、本地兜底、瓦片缓存清除、天气缓存键/上限、10 个核心 E2E + 长测 + 真实网络 smoke、V5 文档索引；删除“流星浅色主题暂停”“月球标记”“每套只有一个源”等过时描述 | 人工通读；与 V5 代码/测试一致 |
| `docs/algorithm.md` | 低分裁决文案与 JS/Python 同步 | 对拍 1021/1021 |
| 研究报告 `DESIGN_RESEARCH.md` | 新增 V5 竞品与天文资料研究（Windy/meteoblue/Ventusky/Apple/MapLibre/NASA/IAU/Stellarium），记录无法访问站点（Apple weather.apple.com 403、USNO 不可达、Stellarium Web 超时、meteoblue/ventusky terms 403） | 文件 + `docs/research/` 15 张图 |

---

# V3 历史记录（保留，供对照）

# 产品文案审校记录（2026-12-17 V3 整改）

统一口径：主名称 `Afterglow`；中文定位 `全球霞光观赏预报`；副标题 `查看全球地点日出与日落时段的霞光观赏条件。`；英文 `Sunrise & Sunset Glow Forecast`。日出时段称`朝霞`，日落时段称`晚霞`，`霞光`为上位概念；`火烧云`只指鲜艳红橙色云霞表现，不作为所有霞光同义词，观赏指数不冒充火烧云发生概率。

## 逐项修改

| 位置 / 字段 | 旧文案 | 新文案 | 理由 | 核验 |
|---|---|---|---|---|
| `README.md` 标题与开头 | `Afterglow 朝霞晚霞预报`；`今天早上、今晚、明早、明晚四次…` | `Afterglow 全球霞光观赏预报`；先说明查看全球地点朝霞/晚霞观赏条件，再列用户得到什么 | 旧版把“今晚”和 400 km 光路放在第一屏，用户看不懂产品用途；按 V3 15.7 重排为产品→收益→用法→数据限制→高级技术 | 人工通读；`grep` 无旧词 |
| `README.md` 第三方 / 限制 | 仍列 `NASA GIBS (Blue Marble)`、三源/旧缓存表述 | 改为 Esri World Imagery / World Terrain Base / World Dark Gray Base、OpenFreeMap；明确 IANA 时区、缓存 v4、启发式指数不是概率 | 与当前 `controller.js` 与 `weather.js` 实现一致 | 对照 `web/js/map/controller.js`、`web/js/services/weather.js`；2026-12-17 终审移除 CARTO 残留 |
| `web/index.html` `<title>` | `晚霞预报 · 朝霞火烧云指数与卫星云图 \| Afterglow` | `Afterglow · 全球霞光观赏预报` | 旧标题把“晚霞预报/火烧云指数”写死且含夸大含义 | Playwright core 读取 `document.title`；线上复核 |
| `web/index.html` meta description | `今晚的晚霞、朝霞观赏指数…` | `Afterglow 是全球霞光观赏预报：查看全球地点日出与日落时段的朝霞、晚霞观赏条件，按当地时区给出观赏指数、最佳时间和天气依据。免费、无需登录。` | 去掉写死“今晚”；补充当地时区与免费口径 | 文件检索；core 无残留断言 |
| `web/index.html` OG title/description | `今晚的晚霞值不值得出门？…` | `Afterglow · 全球霞光观赏预报` / `查看全球地点日出与日落时段的霞光观赏条件，按当地时区了解更值得留意的日期、时间和天气依据。` | 分享卡片不再把“今晚”写死；不暗示保证看到晚霞 | 文件检索；`og_check` 渲染检查 |
| `web/index.html` Twitter title/description | 旧分享标题 | `Afterglow · 全球霞光观赏预报` / `查看全球地点日出与日落时段的朝霞、晚霞观赏条件，按当地时区给出观赏指数、最佳时间与天气依据。` | 与 OG、页面标题统一 | 文件检索 |
| `web/index.html` JSON-LD | `alternateName`: `朝霞与晚霞物理预报`；描述含旧口径 | `alternateName`: `Sunrise & Sunset Glow Forecast`；描述写明 IANA 时区、0–100 观赏指数、ECMWF IFS 025 主源 | “物理预报”暗示确定性；统一英文副标题与数据口径 | 文件检索 |
| `web/manifest.webmanifest` name / short_name / description | `Afterglow 晚霞预报 · 朝霞与火烧云`；`今晚值不值得出门…` | `Afterglow · 全球霞光观赏预报`；`Afterglow`；`查看全球地点日出与日落时段的朝霞、晚霞观赏条件，按当地时区给出观赏指数、最佳时间与天气依据。` | PWA 安装名与描述不再固化“今晚/火烧云” | 文件检索；core 启动 manifest 无报错 |
| `web/manifest.webmanifest` shortcuts | `今晚晚霞` | `今天朝霞` / `今天晚霞` / `明天晚霞`，描述均为“查看所选地点今天/明天的朝霞/晚霞条件” | PWA 快捷入口按所选地点当地日期动态显示，不写死今晚 | 文件检索 |
| `web/js/services/slots.js` 四时段标签 | 写死 `今早朝霞 / 今晚晚霞 / 明早朝霞 / 明晚晚霞` | 按地点 IANA 时区当日日期动态生成 `今天清晨 · 朝霞`、`今天傍晚 · 晚霞`、`明天清晨 · 朝霞`、`明天傍晚 · 晚霞`；已过去追加 `已结束` | 旧标签无法处理跨时区/跨日/DST，且“今晚”不适用于上午查看；新增 `unit_timezone.mjs` 12 项断言 | `node tests/unit_timezone.mjs` 12/12；core 首屏断言四时段 |
| `web/js/services/slots.js` / `viewmodel.js` | 已结束与未来状态未区分或仅靠时间推断 | `isPast = when <= now`，标签追加 `已结束`，数据卡显示当地时区 `UTC+8 · Asia/Shanghai` | 避免已过去的时段仍称即将发生 | `unit_timezone.mjs` 已结束/upcoming、东京 vs 檀香山、跨年、极昼极夜用例 |
| `web/index.html` 数据卡与设置说明 | 三模型/火烧云概率口径；`日月标记` 说明含混 | 主数据源 ECMWF、备用 GFS 整包切换；`外观模式`、`日月标记` 说明区分地图直射点符号与天空太阳本体 | 与单主源实现、太阳/直射点拆分一致 | Playwright core 设置标签断言；`sun.mjs` 直射点文案断言 |
| `web/js/core/scoring.js` 结论与诊断 | `晴空微霞，没有火烧云`；`今天没有火烧云但有干净的粉紫天际线`；三模型分歧话术 | `晴空微霞，缺少成片的受光云层`；`霞光以干净的粉紫天际线为主`；`有希望，但预报数据存在分歧，出发前先看云图` | 模型只能判断观赏条件，不能断言“没有火烧云”；清理旧多模型宣传残留 | `unit_assessment.mjs` 9/9 通过；Python/JS 对拍 1021/1021 |
| `web/js/ui/poster-export.js` 纯文本导出 | `综合评分 X / 100` | `观赏指数 X / 100（模型估算）` | 与卡片、JSON 统一称“观赏指数”，强调模型估算 | core 导出复制纯文本断言；`grep 综合评分` 无残留 |
| `web/assets/og-image.png` + `scripts/make_og_image.py` | `晚霞预报`、`400 KM 光路 · ECMWF / ICON / GFS 独立评分`、`今晚的晚霞值不值得出门？…` | `全球霞光观赏预报`、`ECMWF 主数据源 · 朝霞与晚霞观赏条件`、`查看全球地点日出与日落时段的霞光观赏条件`；底部 `Esri · OpenFreeMap · Open-Meteo` | 社交预览图与页面元数据一致；去掉已废弃三模型和写死今晚 | 重新运行脚本生成 1200×630 PNG 并查看成品 |
| `docs/algorithm.md` | `isClear` 表格写“没有火烧云”；缓存 key `afterglow.site-cache.v3`；旧三模型对比句 | 改为“缺少成片的受光云层”；缓存 key `afterglow.site-cache.v4`（带 IANA 时区）；说明多模型只保留在离线研究代码 | 与代码实现同步 | 文件检索；`weather.js` 缓存键核对 |
| `pyproject.toml` description | `朝霞晚霞预报引擎：多数据中心数值预报…` | `Afterglow 全球霞光观赏预报：结合数值预报、光路几何与地形遮挡的朝霞/晚霞观赏条件引擎` | 与产品定位一致 | 文件检索 |
| `tests/package.json` description | `Afterglow 朝霞晚霞预报…` | `Afterglow 全球霞光观赏预报…` | 统一测试包描述 | 文件检索 |

## 全仓残留检查

在 `web/`（排除第三方 `vendor/`）、`README.md`、`docs/`、`scripts/`、`pyproject.toml`、`tests/package.json` 搜索 `今晚|今早|明早|明晚|物理预报|火烧云指数|晚霞预报|三模型宣传`：

- 用户可见标题、描述、卡片与设置文案：未发现写死“今晚/今早/明早/明晚/物理预报/火烧云指数/晚霞预报”。
- `web/index.html` 的 `keywords` 保留“朝霞预报,晚霞预报”作为搜索关键词，不作为产品标题或定位。
- 剩余命中为内部历史注释与参考实现：`web/js/main.js` 注释中的旧时段名、`web/js/core/scoring.js` 与 `web/css/components.css` 注释中的“三模型”、`web/js/map/polar-tiles.js` 注释中记录 CARTO 限制、`src/afterglow/physics/consensus.py` 中仅用于离线对拍的旧多模型文案；页面实际评估路径调用 `buildAssessment()`，不展示这些内部字符串。

## 终审复核（2026-12-17 05:35，提交 `4714bf9` 后）

1. `README.md` 已清除 CARTO 残留，暗色底图指向 Esri World Dark Gray Base；截图链接从旧 `docs/screenshots/desktop-dark.jpg` 改为 `docs/screenshots/v3/after/desktop-dark.png`；测试命令补 `node tests/unit_polar.mjs`。
2. `web/index.html` 的 JSON-LD、OG、Twitter、manifest 与页面 title/description 统一为“全球霞光观赏预报 / Sunrise & Sunset Glow Forecast”，不再出现写死今晚的分享标题。
3. `src/afterglow/physics/consensus.py` 三处结论/诊断字符串与 JS 对齐：晴空文案改为“缺少成片的受光云层”，中等低置信改为“但预报数据存在分歧”，晴空诊断改为“本地中高云总和不足 8%，没有可受光的画布云，霞光以干净的粉紫天际线为主”；双端对拍由 3 项失败恢复 1021/1021 全过。
4. 终审搜索发现并清理两处辅助文案残留：`web/js/ui/renderer.js` 收藏分数映射中未使用的 `tomorrowSunrise: 明早` / `tomorrowSunset: 明晚` 键已删除；`#map` 的 `aria-label` 由“朝晚霞预报”改为“交互地图，点击任意位置查看该机位的朝霞与晚霞观赏条件”。清理提交 `4714bf9` 后复跑 `core.mjs` 19/19。
5. 行业术语边界复核：产品标题与所有对外说明均用“霞光观赏预报/朝霞/晚霞”，没有把观赏指数写成“火烧云概率”；`docs/algorithm.md` 保留的内部模型说明与 `src/afterglow` 离线参考实现不作为页面文案展示。
6. GitHub 仓库 About 已用 `gh repo edit` 更新为“Afterglow 全球霞光观赏预报…”新描述；推送后线上抓取确认 title `越秀区 · 全球霞光观赏预报 | Afterglow`、meta description 为新文案、资源版本戳 `202612170430`，Actions 运行 `49910716503` 全部成功。
