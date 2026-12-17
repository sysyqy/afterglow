# DESIGN_RESEARCH — Afterglow V5 竞品与天文参考资料调研

- 访问日期：2026-12-17（UTC+8，北京时间下午）
- 仓库与基线：`sysyqy/afterglow`，调研开始时本地 `main` HEAD 为 `74dac06`（`74dac06fe881278d794bfb5d3bc031fa94115e7a`）
- 文档定位：Afterglow V5 任务要求的设计研究与天文事实记录。只记录实际打开过的页面、实际截到的图和页面正文里能核对的事实；没有访问成功的站点单独列在第一节，不用记忆补写。
- 截图规格：全部为 Playwright 无头 Chromium 真实渲染截图，1440×900，JPEG，均不超过 300 KB（最大一张 289,611 字节），存放在 `docs/research/`。

## 0. 访问环境与方法

- 本机（Windows，FlClash TUN 代理）在 12:35–12:52 期间对境外站点间歇出现 `ERR_CONNECTION_CLOSED` / `ERR_NAME_NOT_RESOLVED`，内置浏览器同样返回 `ERR_CONNECTION_CLOSED`。最终改用云主机（Linux，Chromium 146.0.7680.31，Playwright Python，视口 1440×900，locale en-US，时区 Asia/Shanghai）完成抓取。
- 云主机上 `windy.com` 首次 `domcontentloaded` 等待超时，改用 `wait_until="commit"` 后 16 秒截图成功；`stellarium-web.org` 在云主机上 TCP 连接超时。
- 页面正文核对：MapLibre 文档、NASA SVS、NASA MWMW、IAU astroEDU、NASA 媒体使用指南另用网页抓取工具读取正文；表内“观察”同时对照截图和正文。

## 1. 未能访问的站点与替代来源（如实记录）

| 目标 | 实际结果 | 处理方式 |
|---|---|---|
| `https://weather.apple.com/` | 本机与云主机均返回 HTTP 403，页面标题 `403 Forbidden`，正文仅 `403 Forbidden dlb/1.0.2`（Apple 的鉴权/地区拦截） | 改用 Apple 官方 Apple Support iPhone 使用手册《Check the weather on iPhone》与 Apple Developer《Get started with WeatherKit》两页的真实截图，记录 Apple Weather 的信息层级与官方数据口径 |
| `https://www.apple.com/weather/` | 本机返回 HTTP 404（Page Not Found） | 不作为来源，不再引用 |
| `https://aa.usno.navy.mil/data/celnav` 与 `https://aa.usno.navy.mil/downloads/novas/NOVAS_C3.1_Guide.pdf` | 本机内置浏览器无响应/`ERR_TUNNEL_CONNECTION_FAILED`；云主机经代理 `CONNECT` 返回 502，Playwright 报 `ERR_TUNNEL_CONNECTION_FAILED`；网页抓取工具提示“站点不支持访问” | 无法取得 USNO 的太阳/月球高度方位与 NOVAS 地心/站心示例；改用 NASA SVS《Moon Phase and Libration》官方页核对月相、月面亮面与天平动定义，并在第五节把“站心视差数值参考”标为未验证 |
| `https://stellarium-web.org/` | 本机两次失败，云主机 `ERR_TIMED_OUT`，curl 30 秒无响应 | 改用 Stellarium 官方主页 `https://stellarium.org/`（HTTP 200），截图记录其“免费开源天文馆、真实感银河、真实大气与日出日落、60万颗恒星默认星表”等官方描述 |
| `https://github.com/Stellarium/stellarium-web` | HTTP 404（仓库名不存在） | 不引用；Stellarium Web Engine 的精确许可证未核实，本表注明“未核实” |
| `https://www.meteoblue.com/en/terms`、`https://www.ventusky.com/terms-of-use` | 云主机 curl 返回 403（仅能说明拒绝脚本 UA） | 未读取条款正文；只在“授权/使用限制”写已确认的事实，并注明条款页未直接读取 |

## 2. 天气产品调研

| 产品/来源 | 实际 URL | 访问日期 | 截图 | 观察 | 采用原则 | 不采用原因 | 授权/使用限制 |
|---|---|---|---|---|---|---|---|
| Windy（Windyty, S.E.） | `https://www.windy.com/`（重定向到 `?39.911,116.395,5`） | 2026-12-17 | `docs/research/weather_windy.jpg` | 整屏地图是唯一主角；左上角搜索框下方是当前气温大数字（2°）和 4 天迷你预报条；右侧竖排图层开关，每个是“图标+短词+右侧小色块”（Wind、Rain, thunder、Temperature、Clouds、Waves、Rain accumulation、More layers…、Altitude）；右下角并排模型按钮 `ECMWF`、`GFS 22km`、`ICON 13km`、`1 more…`，旁边是风速色标（kt 0–60）；底部是带日期刻度的横向时间条，当前时刻用橙色小胶囊 `14:00` 标出；`particles animation`、`pressure` 是右下角的独立小开关；左下角有广告横幅 | 1）图层开关用“图标+人话短词”，不堆长说明；2）时间轴把日期刻度、当前时刻胶囊、播放键放在同一行；3）色标与单位同框（kt + 数值刻度），色标要紧贴图层；4）模型选择明确展示出被使用的数据源名称 | 1）首屏主视觉是纯地图，右侧没有结论面板，不适合“先给结论再看图”的霞光预测；2）左上广告条、首屏营销弹窗不采用；3）多模型并列切换按钮与 Afterglow“单一主数据源”的产品方向冲突；4）彩色流场粒子堆叠会影响地图标签可读性 | 截图只作设计研究；页面底部署名 `© OpenStreetMap contributors`；Windy 的底图、数值预报数据与界面素材版权归 Windy 及各数据提供方，不复制其素材、图标和代码；`/terms-of-use` 页面本次未读取正文 |
| meteoblue（A Windy.com Company） | `https://www.meteoblue.com/en/weather/week/`（重定向到 `/en/weather/week/beijing_china_1816670`） | 2026-12-17 | `docs/research/weather_meteoblue.jpg` | 深蓝页头 + 白底内容区；地点标题行同时给出 `Weather Beijing`、`39.91°N 116.4°E, 49m asl` 和当地时刻 `13:00`；7 列日卡（THU Today / FRI Tomorrow / SAT 12-19 …），每列：天气图标、最高/最低温两个色块胶囊、风向风速、降水量、日照时数、指标小图标行；日卡下方是 `Thursday - 3h` 小时条，右侧 `3h/1h` 切换；小时条背后的天空底色随昼夜渐变（夜间深蓝带月亮，白天浅蓝带太阳）；行首用图标列出温度、体感、风、降水、百分比 | 1）地点标题行同时给经纬度、海拔和当地时刻，用户能核对“看的是哪里几点”；2）按天分列、卡片等宽、温度用高低两个色块胶囊，比大段文字好扫读；3）小时条用昼夜渐变底表达“白天/黑夜”，与真实太阳高度对应；4）左侧导航把 7 天/10 天/今天/雷达等入口分组列出，可折叠（Show less） | 1）左侧整条深蓝导航栏占据约 15% 宽度，Afterglow 地图是主体，不适合常驻宽侧栏；2）页面信息密度对普通用户偏高（每列底部 5 个小图标无文字）；3）不使用其图标与配色 | 截图只作设计研究；meteoblue 的界面、天气图标、数据均为其版权内容；`/en/terms` 页本次 curl 返回 403，未读取条款正文 |
| Ventusky（In-počasí） | `https://www.ventusky.com/` | 2026-12-17 | `docs/research/weather_ventusky.jpg` | 整屏地图叠加温度色斑与白色流线；左侧一列圆角胶囊图层（Temperature、Feels like temperature、Precipitation、Radar、Satellite、Clouds、Wind speed、Wind gusts、Air pressure、Thunderstorms、Humidity、Sea、Snow cover、Air quality），当前项高亮；左下方 `Model: Automatic (ICON)` 下拉；底部时间轴左侧有日期胶囊 `Today, 2026/12/17`，横轴从 2:00 AM 到 11:00 PM，当前时刻为白点；右侧竖条色标（°F）；地图地名中英/拼音双语；顶部搜索框与登录/Premium 按钮 | 1）单列图层列表、每项一行短语，当前项高亮，滚动不遮挡地图；2）底部单独标明当前使用的数值模式（ICON），数据来源透明；3）时间轴用“日期胶囊 + 小时刻度”表达跨日切换；4）色标贴右侧边缘、带单位 | 1）图层列表直接铺在地图左侧占位，无折叠分组，不适合 Afterglow 的“图层按钮→轻量抽屉”结构；2）顶部登录/付费按钮与 Afterglow 无关；3）彩色温度场+白色流线会盖住海岸线与地名，Afterglow 的霞光主界面不需要默认常驻 | 截图只作设计研究；Ventusky 界面、地名数据与数值模式数据版权归其提供方；`/terms-of-use` 本次 curl 返回 403，未读取条款正文 |
| Apple Weather（Apple Support 官方说明页） | `https://support.apple.com/en-euro/guide/iphone/iph1ac0b35f/ios` | 2026-12-17 | `docs/research/weather_apple_support_iphone.jpg` | 官方截图展示 iPhone 天气页：顶部小字 `MY LOCATION` + 大字地点名 `Cupertino`，下方超大号温度 `63°`，再下一行 `Partly Cloudy` 与 `H:78° L:53°`；小时预报放在一个圆角半透明卡片内，顶部用 `Conditions / 降水 / 风` 三个小图标切换口径，横向 5 列；10 天预报每行“星期 + 天气图标 + 最低温 + 温度区间横条 + 最高温”；整页背景是真实的云层天空图像 | 1）信息层级“地点 → 当前值 → 一句话结论 → 高低温”只有四层，5 秒内可读完；2）小时预报用图标切换口径（天气/降水/风），而不是把所有变量同时摊开；3）日预报用温度区间横条而不是纯数字；4）正文写明天气类功能按国家/地区可用性不同，提醒要做“不可用状态” | 1）不能直接复制 Apple 的半透明玻璃卡片与云层背景图，V5 明确要求降低模糊玻璃；2）该页是 iPhone 使用手册，不是产品界面源码，只参考层级与排版逻辑；3）不照搬 Apple Weather 商标、图标和截图素材 | 页面为 Apple 官方文档，截图仅作研究记录，不复制其截图与图标进产品 UI |
| Apple WeatherKit（Apple Developer 官方页） | `https://developer.apple.com/weatherkit/` | 2026-12-17 | `docs/research/weather_apple_weatherkit.jpg` | 官方正文写明：WeatherKit 由 Apple Weather 服务驱动，提供当前天气与 10 天逐小时预报（温度、降水、风、UV 指数等），未来 1 小时逐分钟降水与强天气预警只在部分区域可用；提供 Swift API 与 REST API；位置信息仅用于提供预报、不与个人身份关联、不跨请求追踪 | 1）数据可用性要按地区写明，不能假设全球字段齐全；2）产品文案可直接借鉴“当前天气 + 逐小时预报 + 部分区域才有逐分钟降水”的诚实表述方式；3）隐私说明的写法（只用于当次预报）适合放进 Afterglow 数据说明 | 1）WeatherKit 需要 Apple 开发者账号与密钥，不引入付费/需签名依赖；2）仅参考其数据口径说明与文案语气 | Apple Developer 文档页面，截图仅作研究记录；WeatherKit 为 Apple 商业服务，需开发者账号与密钥，不免费开放 |

## 3. 地球与地图产品调研

| 产品/来源 | 实际 URL | 访问日期 | 截图 | 观察 | 采用原则 | 不采用原因 | 授权/使用限制 |
|---|---|---|---|---|---|---|---|
| MapLibre GL JS 官方示例：带大气层的球体 | `https://maplibre.org/maplibre-gl-js/docs/examples/display-a-globe-with-an-atmosphere/` | 2026-12-17 | `docs/research/map_maplibre_globe_atmosphere.jpg` | 页面代码用 `projection: { type: 'globe' }`，栅格底图源为 EOX `s2cloudless-2020_3857` 的 `{z}/{y}/{x}.jpg` 瓦片（注意示例模板顺序是 y 在前），`sky.atmosphere-blend` 在 zoom 0→5 保持 1、到 7 降为 0，`light.anchor: 'map'`、`light.position: [1.5, 90, 80]`；截图里球体居中偏小，黑色背景上能看到右侧晨昏阴影线和一层很薄的蓝色大气边缘，右下角有 `MapLibre` 署名 | 1）球体首屏要有清晰的陆海底色与昼夜明暗，不靠大面积阴影遮丑；2）大气层用低强度、随风向一致的渐变，不抢地表纹理；3）底图加载期间先有可辨认球体（可配合低清父级瓦片/本地占位），不留纯色空球；4）来源署名字号小但必须保留 | 1）示例直接用外部 EOX 瓦片地址，不照抄 URL，底图源以 Afterglow 自己的数据与授权为准；2）示例 zoom 0 球体过小，Afterglow 默认视角需更大；3）不复制示例里的光照角度常量，Afterglow 的太阳位置由真实太阳直射点决定 | MapLibre GL JS 为 BSD-3-Clause（已读 `LICENSE.txt` 前 20 行，三条款 BSD）；示例中的 EOX 底图版权归 EOX/其数据提供方，需单独遵守其署名与使用条款 |
| MapLibre GL JS 官方示例：带矢量地图的球体 | `https://maplibre.org/maplibre-gl-js/docs/examples/display-a-globe-with-a-vector-map/` | 2026-12-17 | `docs/research/map_maplibre_globe_vector.jpg` | 代码用 `style: 'https://demotiles.maplibre.org/style.json'`、`zoom: 2`，在 `style.load` 里调用 `map.setProjection({ type: 'globe' })`；截图里球体上陆地为分色块、海洋浅蓝、国界与海岸线清晰，还有虚线标注的赤道与南北回归线；右下角 `MapLibre` 署名 | 1）“赤道/回归线”等参考线应作为独立可开关的线图层画在球面数据源上，而不是贴图；2）球体模式下行政区边界与底图要同源、同投影，缩放后不漂移；3）地图署名与图例始终保持可见 | 1）demotiles 只是示例样式，数据精度不足以用于 Afterglow 高倍缩放；2）示例的全球多色行政填充不采用，Afterglow 保持卫星/地形底图加细线边界 | MapLibre GL JS 为 BSD-3-Clause；demotiles 数据仅作示例，不复制其数据 |
| MapLibre GL JS API：RasterTileSource | `https://maplibre.org/maplibre-gl-js/docs/API/classes/RasterTileSource/` | 2026-12-17 | `docs/research/map_maplibre_raster_api.jpg` | 官方文档：`setTiles(tiles: string[]): this` 的定义是 “Sets the source `tiles` property and re-renders the map.”（`source/raster_tile_source.ts:170`）；`setUrl()` 同理是改 `url` 属性并重渲染地图；示例注释强调 `tileSize` 要与瓦片服务输出匹配，否则渲染模糊；属性包括 `minzoom`、`maxzoom`、`tileSize`、`roundZoom`、`attribution` | 1）普通全球底图瓦片 URL 必须保持稳定、不含随时间变化的查询参数，否则每次改写都会触发数据源更新；2）极区特殊合成要拆成独立 source/protocol，只更新极区瓦片，不能用 `setTiles()` 去改全球源；3）底图源 `tileSize` 与瓦片服务一致；4）切换底图时避免瞬间清空，保留旧底图直到新底图可用 | 1）不采用 `setTiles()` 在运行中刷新全球底图的做法；2）不采用 `setUrl()` 做动态参数刷新 | MapLibre GL JS 文档与源码为 BSD-3-Clause |
| MapLibre Style Specification：Sources | `https://maplibre.org/maplibre-style-spec/sources/` | 2026-12-17 | `docs/research/map_maplibre_style_sources.jpg` | 官方规格：栅格源属性为 `type: 'raster'`、`tiles`、`minzoom`（默认 0）、`maxzoom`（默认 22）、`tileSize`（默认 512，定义为 “The minimum visual size to display tiles for this source.”）、`scheme`（`xyz` / `tms`，默认 `xyz`）、`bounds`（默认 `[-180,-85.051129,180,85.051129]`，超出范围不请求瓦片）、`attribution`；超过 `maxzoom` 时继续使用 `maxzoom` 级瓦片；`sparse`（实验性）在平铺源返回 404 时，可回退到最近祖先瓦片（向上最多 10 级且不低于 `minzoom`）切片绘制 | 1）给底图源设置合理 `minzoom`/`maxzoom`/`bounds`，减少无效请求；2）用“父级/祖先瓦片占位”的思路做瓦片加载过渡与失败降级（MapLibre 原生 `sparse` 仍标实验性，可在应用层实现同语义回退）；3）瓦片模板只出现 `{z}/{x}/{y}` 等官方 token，不塞时间参数 | 1）`sparse` 是实验性选项，不把它当作唯一容错手段；2）不依赖非官方 `{bbox}` 等新 token（规格标注为实验性） | MapLibre Style Spec 文档为 BSD-3-Clause |
| NASA Worldview | `https://worldview.earthdata.nasa.gov/` | 2026-12-17 | `docs/research/map_nasa_worldview.jpg` | 整屏真实卫星影像（真彩色云图）铺满背景；左侧 `Layers` 面板分 `REFERENCE`（Place Labels、International Boundaries、Administrative Boundaries、Coastlines）与 `BASE LAYERS`（Corrected Reflectance (True Color) NOAA-21/VIIRS `v2.1 NRT` 等）两组，每项左侧有眼睛图标控制显隐，右侧有色标；顶部搜索框 `Search or enter coordinates`；底部时间轴显示 `2026 DEC 16`、前后步进箭头、`1 DAY` 步长选择器与横跨 NOV/DEC 2026 的刻度条；首次进入有“Welcome to NASA Worldview”介绍弹窗与故事卡片 | 1）卫星影像/地球是主画布，图层列表与时间轴贴边悬浮、不占内容版面；2）图层按“参考图层 / 底图图层”分组，每项一个眼睛开关 + 一句来源与版本（如 `v2.1 NRT`）；3）时间轴用离散日期步进与日期标签，适合“逐日查看霞光概率”的场景；4）明确标注影像日期与时区口径 | 1）不采用 NASA 徽标与故事弹窗；2）默认显示单幅真彩色影像，不需要常驻整张时间轴占满底部；3）Worldview 的时间轴是卫星影像观测时刻，Afterglow 的预报时刻是未来事件，不能混用“已观测/已预报”的语义 | NASA 内容一般不受美国版权保护，可按 NASA 媒体使用指南用于教育/信息目的并注明 NASA 为来源；NASA 徽标/标识受法律保护不可使用（见 NASA Images and Media Usage Guidelines）；Worldview 影像来自 NASA GIBS/EOSDIS，具体数据集另有引用要求 |

## 4. 天文星图与科学资料调研

| 产品/来源 | 实际 URL | 访问日期 | 截图 | 观察 | 采用原则 | 不采用原因 | 授权/使用限制 |
|---|---|---|---|---|---|---|---|
| NASA SVS《Deep Star Maps 2020》 | 请求 `https://svs.gsfc.nasa.gov/4851/`，重定向到 `https://science.nasa.gov/svs/deep-star-maps-2020/` | 2026-12-17 | `docs/research/astro_nasa_svs_deep_star_maps_2020.jpg` | 2020-09-09 发布，ID 4851，可视化作者 Ernie Wright；用 Gaia DR2、Hipparcos-2、Tycho-2 等星表绘制 17 亿颗恒星的位置、亮度、颜色；全天图是等距圆柱（plate carrée）投影，提供**天球坐标（ICRF/J2000 地心赤经赤纬）**与**银道坐标**两套；天球图以赤经 0h 为中心、赤经向左递增；银道图以银经 0° 为中心、银经向左递增；2021-01-04 换掉了原先用 B1950 变换的银道图，改用 Hipparcos/Gaia 文档里的变换；星图为 OpenEXR 半浮点线性色彩；另有单独的 `milkyway_2020`（去掉 Hipparcos/Tycho 亮星的银河背景）、`hiptyc_2020`（亮星前景）、`celestial_grid`（天球坐标网格）、星座边界与连线 | 1）把 `milkyway_2020_*` 作为银河带的真实明暗与暗尘结构对照；2）用 `celestial_grid_*` 校验天球赤道/赤经网格的投影方向；3）银河带沿银道面延展，有银心方向的宽度与明暗变化，不是均匀圆弧；4）程序化实现必须明确是“简化星空效果”，不宣称真实观测影像 | 1）不能直接把 34 MB–3.8 GB 的 EXR 加载到首屏（V5 明确要求首屏资源轻量）；2）EXR 是线性半浮点，直接当贴图会发灰/过曝，需色调映射；3）不采用其亮星前景图堆叠到 Afterglow 已有星点上，避免重复星点 | NASA 媒体使用指南：NASA 内容一般不受美国版权保护，可作教育/信息用途并应注明 NASA 为来源；NASA 徽标、logotype 不在公有领域，不得使用；若作商业推广不得暗示 NASA 背书 |
| NASA SVS《Moon Phase and Libration, 2023》 | 请求 `https://svs.gsfc.nasa.gov/5048/`，重定向到 `https://science.nasa.gov/svs/moon-phase-and-libration-2023/` | 2026-12-17 | `docs/research/astro_nasa_svs_moon_phase_libration.jpg` | 官方页说明该动画是逐小时的 **geocentric** 月相、天平动、月轴位置角与视直径；`sub-Earth point`（月面正对地球的点）是月面圆盘的视中心；`subsolar point` 位于被照亮半球的中心；满月时 subsolar point 接近月面圆盘中心，新月时在月面背面；近地点与远地点距离约 356,400–406,700 km，视直径相差最多 14%；页面明确说明“天体北朝上”的图对应北半球视角，另有南半球朝上版本 | 1）天空中的月亮必须用观测点的站心高度/方位（含视差）计算，不能把地心方向直接当地平高度；2）月相亮面方向由太阳—月球—观测点几何决定，满月/上弦/下弦的判断要与同一时刻的太阳方向一致；3）北半球与南半球看到的月面倾角不同，方向计算不能写死“左右翻转” | 1）该页是地心视角的动画，不直接当“当地天空”结果；2）不使用其 LRO 月面影像纹理（体积大、另有署名要求）作为 Afterglow 贴图 | NASA 媒体使用指南同上；页面图像含 NASA SVS 可视化署名（Ernie Wright），转载需署名 NASA's Scientific Visualization Studio |
| NASA《Multiwavelength Milky Way: Using the Multiwavelength Maps》 | `https://lhea.gsfc.nasa.gov/archive/mwmw/mmw_usemap.html` | 2026-12-17 | `docs/research/astro_nasa_multiwavelength_milky_way.jpg` | 页面说明：银纬（Galactic Latitude）是相对银道面（galactic plane）向上/向下的角距，银经（Galactic Longitude）从“指向银河系中心的方向”起算为 0°；图上的 0° 经线在中间，向左是 0→180°，最右边缘从 180° 接续到 360°（回到 0°）；多波段海报条带只覆盖距银道面约 10° 以内的范围；页面顶部横幅标明该站点只作归档保留、不再更新，页脚“Last Updated: Thu, Feb 08, 2018” | 1）银道面（b=0°）与天球赤道是完全不同的参考面，必须分开命名、分开画；2）银河的明暗集中在银道面附近约 ±10° 的带状区域，往高银纬迅速变暗——这是“带状而不是雾团”的量化依据；3）银经 0° 指向银心，作为银河纹理朝向的校验基准 | 1）页面为归档页，视觉风格与地图分辨率过时，仅取坐标定义；2）旧式 VRML 模型不采用 | NASA 页面（戈达德太空飞行中心天体物理科学部），署名 NASA/GSFC；引用为科学定义来源 |
| IAU astroEDU《The sky at your fingertips》 | `https://astroedu.iau.org/activities/the-sky-at-your-fingertips/` | 2026-12-17 | `docs/research/astro_iau_astroedu_sky_at_your_fingertips.jpg` | 页面 Background 部分给出坐标系定义：最常用的赤道坐标系参考面是**天球赤道**，它与地球赤道重合，原点取春分点，坐标是赤经（RA）和赤纬（Dec）；黄道坐标系参考面是**黄道面**，用黄经和黄纬描述，更适合描述太阳系内运动。页面另给出大熊座 α–β 5.4°、α–ε 15.3°、α–η 25.7° 的角距校准表，可作角距测试向量 | 1）设置面板的术语按此定义写：天球赤道=赤纬 0°、黄道=太阳视运动所在的黄道面、两者与地理赤道三者互不等同；2）天球线必须绑定天球/地平参考系，而不是在地球球体上画水平圆；3）角距校准表可作投影与角度工具的测试向量 | 1）该活动是面向 10–14 岁的课堂教具说明，不照搬其活动流程与插图；2）不把其简化表述当作完整岁差/时间系统说明 | 页面底部注明许可证：Creative Commons Attribution 4.0 International（CC BY 4.0）；引用格式为 Guštin, Hržina, Rovšek, 2024, astroEDU, 2401, doi:10.14586/astroEDU/2401，使用时须署名 |
| Stellarium 官方主页（替代无法访问的 stellarium-web.org） | `https://stellarium.org/` | 2026-12-17 | `docs/research/astro_stellarium_org.jpg` | 页面顶部标注最新版本 26.3，并列出 Linux/macOS/Windows 发行入口与 Stellarium Web 入口；官方描述“免费开源天文馆，以 3D 方式显示真实的天空，就像肉眼、双筒望远镜或望远镜看到的一样”；功能列表包含默认 60 万颗以上恒星、80,000 个深空天体、真实感银河、真实大气与日出日落、亮星 6D 天体测量、行星与卫星等；页首截图在木星旁画出一颗流星，下方有多张视图切换缩略图 | 1）夜空背景应保持克制：官网自己的示例也只是在木星旁偶尔出现一颗流星——与 Afterglow 把流星改为低频彩蛋一致；2）银河在星图产品中被当作“真实感”核心卖点，应能对照真实全天图；3）天体（月亮/太阳）要有细节而非贴纸 | 1）Stellarium 是桌面 3D 渲染引擎，Afterglow 是网页 2D/球面叠加，不照搬其渲染管线；2）不复制其星表文件与界面素材；3）官网截图中的流星仅为一个例子，不拿来主张频率 | 桌面版 Stellarium 为免费开源软件，仓库 `COPYING` 文件为 GNU GPL v2；Stellarium Web 入口页面本次无法访问，Stellarium Web Engine 的具体许可证未核实 |

## 5. 天文事实摘要（单列）

以下每条只写有出处的结论，括号内为来源编号：① NASA SVS 4851（Deep Star Maps 2020）；② NASA SVS 5048（Moon Phase and Libration）；③ NASA MWMW（Using the Multiwavelength Maps）；④ IAU astroEDU 2401；⑤ MapLibre GL JS 文档；⑥ NASA Images and Media Usage Guidelines。

1. **天球赤道与天球赤经赤纬。** 赤道坐标系的参考面是天球赤道，与地球赤道重合；原点为春分点；坐标为赤经 RA 与赤纬 Dec。④
2. **黄道与黄道面。** 黄道坐标系的参考面是黄道面，坐标为黄经与黄纬；该参考系更适合描述太阳系内运动。④
3. **银道坐标。** 银纬是相对银道面上下量起的角；银经从指向银河系中心的方向起算为 0°。③
4. **银道图的方向约定。** 在 NASA 银道坐标全天图上，银经 0° 在图像中央，向左从 0° 增到 180°，右边缘从 180° 接到 360°；天球坐标全天图以赤经 0h 为中心、赤经向左递增。①③
5. **银道面与天球赤道不是同一平面。** 两者分属银道坐标系与赤道坐标系，参考面不同；Afterglow 中“银道面”线必须由银道坐标系 b=0° 换算到天球/屏幕坐标，不能水平绕球画一条线。①③④（推论依据三个坐标系定义）
6. **银河的宽度与明暗。** NASA 多波段海报只覆盖距银道面约 ±10° 的范围，说明银河可见光/多波段亮带集中在银道面附近；Deep Star Maps 的 `milkyway_2020` 背景图去掉了 Hipparcos/Tycho 亮星，保留银河尘埃与星云结构。①③
7. **Deep Star Maps 2020 的坐标系与一次纠错。** 天球图为 ICRF/J2000 地心赤经赤纬；银道图最初用了面向 B1950 的变换，2021-01-04 替换为 Hipparcos/Gaia 文档中的 J2000 银道变换。实现 J2000 赤道→银道矩阵时要与这套定义一致，不能混用 B1950 常数。①
8. **Deep Star Maps 2020 的素材规格。** 星图与银河图为 OpenEXR 半浮点线性色彩；`milkyway_2020_4k.exr` 4096×2048、34.7 MB，`milkyway_2020_8k.exr` 8192×4096、130.9 MB，`16k` 413.9 MB，`32k` 1.4 GB，`64k` 3.7 GB；预览图 `milkyway_2020_4k_print.jpg` 1024×512、69.6 KB，`starmap_2020_4k_print.jpg` 1024×512、41.8 KB；`celestial_grid_16k.tif` 16384×8192、2.6 MB。①
9. **月相与亮面的几何定义。** 月球被照亮半球的中心是月面 `subsolar point`；满月时 subsolar point 接近月面圆盘中心，新月时位于月面背面、地球看到弯月；月亮“正对地球”的点是 `sub-Earth point`，也是月面圆盘的视中心，`sub-Earth point` 的月球经纬度就是天平动。②
10. **NASA 月相图是地心视角。** SVS 5048 的动画是逐小时的 geocentric 月相、天平动、月轴位置角与视直径；“北朝上”的图对应北半球视角，另有南半球朝上版本。对地面某地点的天空展示，应使用站心高度/方位并考虑月球视差，不能直接拿地心赤经赤纬当地平坐标。②
11. **月球视大小的变化。** 月地距离在近地点与远地点约 356,400–406,700 km 之间变化，视直径最多相差 14%，月面图像不应写死固定大小。②
12. **MapLibre 栅格源的行为。** `RasterTileSource.setTiles(tiles)` 会更新该 source 的 `tiles` 属性并重新渲染地图；栅格源支持 `minzoom`/`maxzoom`/`tileSize`/`bounds`/`scheme`/`attribution`，超过 `maxzoom` 时沿用 `maxzoom` 级瓦片；`sparse: true`（实验性）在瓦片 404 时用最近祖先瓦片切片绘制（最多向上 10 级且不低于 `minzoom`）。⑤
13. **MapLibre 球体与大气参数。** 官方球体示例用 `projection: { type: 'globe' }`，`sky.atmosphere-blend` 用插值表达（0→5 级为 1、7 级降为 0），`light.anchor: 'map'`、`light.position` 控制光源方向。⑤
14. **无法核对的项。** USNO Celestial Navigation Data 与 NOVAS C3.1 Guide 在本次网络环境下无法访问，**没有取得** USNO 给出的某一时刻某一地点的月球站心高度/方位控制点；Afterglow 的站心月球数值验证需要另行通过可访问的官方来源或本地历算对拍补充。

## 6. 可采用的银河纹理与天文参考（给实现用）

| 参考物料 | 来源 URL | 规格 | 建议用途 | 注意 |
|---|---|---|---|---|
| `milkyway_2020_4k_print.jpg` | `https://svs.gsfc.nasa.gov/vis/a000000/a004800/a004851/milkyway_2020_4k_print.jpg`（链接取自 SVS 4851 页面） | 1024×512 JPEG，69.6 KB | 成本最低的银河视觉对照图：核对银心位置、暗尘带形状、银道面走向，也可做设计稿背景参考 | 只作参考；若要直接当贴图，1024×512 分辨率过低，且需注明 NASA SVS 来源 |
| `milkyway_2020_4k.exr` / `8k.exr` | `https://svs.gsfc.nasa.gov/vis/a000000/a004800/a004851/milkyway_2020_4k.exr`、`.../milkyway_2020_8k.exr` | 4096×2048 34.7 MB / 8192×4096 130.9 MB，OpenEXR 半浮点线性 | 作为高精度源图，离线做色调映射后压成 2k/4k 等距圆柱 JPEG/WebP 的天空盒纹理（需评估压缩后体积再决定是否上线） | 线性 EXR 不能直接当 sRGB 贴图；首屏禁止直接加载原文件；NASA 内容可作信息/教育用途并署名，不得使用 NASA 徽标 |
| `starmap_2020_4k_gal_print.jpg` | `https://svs.gsfc.nasa.gov/vis/a000000/a004800/a004851/starmap_2020_4k_gal_print.jpg` | 1024×512 JPEG，35.7 KB | 银道坐标全天图对照：银经 0° 在中央、向左递增，检查 Afterglow 银道网格与银河带是否对齐 | 同为参考/校验用 |
| `celestial_grid_16k.tif` | `https://svs.gsfc.nasa.gov/vis/a000000/a004800/a004851/celestial_grid_16k.tif` | 16384×8192 TIFF，2.6 MB | 天球赤道与赤经网格的几何对照，验证“天球赤道”线在星空中的走向 | 仅对照，不上线 |
| IAU astroEDU 2401 | `https://astroedu.iau.org/activities/the-sky-at-your-fingertips/` | 网页；CC BY 4.0 | 术语定义与角距测试向量（大熊座 α–β 5.4°、α–ε 15.3°、α–η 25.7°） | 使用时按 CC BY 4.0 署名 |
| NASA SVS 5048 | `https://svs.gsfc.nasa.gov/5048/` | 网页 | 月球亮面几何与天平动的对照基准（地心视角） | 不是站心坐标来源；USNO 站心数据本次不可用 |

## 7. 对 Afterglow V5 的设计结论（只写原则，不改代码）

1. **信息层级。** 参考 Apple 天气的“地点 → 当前结论 → 关键数值 → 细节”四层与 meteoblue 的“标题行同时给经纬度、海拔、当地时刻”，右侧面板首屏只回答：这是哪里、什么时候、值不值得看、为什么。
2. **四时段与时间轴。** meteoblue 的日卡+小时条、Windy/Ventusky 的底部时间条说明：日期用明确日期文字，不写“今晚”；当前/已结束用独立状态标记；小时条底色区分昼夜。
3. **图层开关。** Windy/Ventusky/Worldview 都证明“图标+短词”的开关列表效率最高；Afterglow 按 V5 要求的“地球地图 / 天空与天文 / 辅助参考线”分组，每项一句话说明画在哪里，默认只开必要项；世界地图上最多一个“图层”按钮。
4. **底图与瓦片。** 依据 MapLibre 文档：全球底图源 URL 保持稳定，不把太阳赤纬/经度桶写进普通瓦片 URL；极区合成拆独立 source；用父级瓦片做占位与失败降级，不用动态 `setTiles()` 刷全球。
5. **银河与天球线。** 银河带对照 `milkyway_2020` 检查银心方向、带宽度（约 ±10° 内最亮）与暗尘结构；银道面（b=0°）、天球赤道（Dec=0°）、黄道、地理赤道是四条不同参考系的线，分开命名、分开开关；程序化效果明示为简化星空。
6. **月亮与太阳。** 天空月亮本体按观测点站心高度/方位与太阳方向计算亮面，默认显示；月球下点（地球上月亮位于天顶的位置）默认关闭并明确命名；太阳直射点、太阳本体、当地太阳高度/方位三者在文案上分开。
7. **图表与标注。** meteoblue 在标题行写海拔，Worldview 在图层名写数据版本号（如 `v2.1 NRT`）：Afterglow 的数据来源与更新时刻要出现在结果旁，不藏在长说明里。

## 8. 文件清单

截图（均位于 `docs/research/`，2026-12-17 抓取，1440×900）：

- `weather_windy.jpg`（229,864 字节）
- `weather_meteoblue.jpg`（100,222 字节）
- `weather_ventusky.jpg`（200,853 字节）
- `weather_apple_support_iphone.jpg`（55,271 字节）
- `weather_apple_weatherkit.jpg`（88,081 字节）
- `map_maplibre_globe_atmosphere.jpg`（66,335 字节）
- `map_maplibre_globe_vector.jpg`（78,906 字节）
- `map_maplibre_raster_api.jpg`（77,140 字节）
- `map_maplibre_style_sources.jpg`（75,559 字节）
- `map_nasa_worldview.jpg`（289,611 字节）
- `astro_nasa_svs_deep_star_maps_2020.jpg`（62,026 字节）
- `astro_nasa_svs_moon_phase_libration.jpg`（60,053 字节）
- `astro_nasa_multiwavelength_milky_way.jpg`（103,557 字节）
- `astro_iau_astroedu_sky_at_your_fingertips.jpg`（107,370 字节）
- `astro_stellarium_org.jpg`（94,255 字节）

配套正文：`DESIGN_RESEARCH.md`（本文件）。

## 9. 未验证项与限制

- USNO Celestial Navigation Data 与 NOVAS C3.1 Guide 未访问成功，月球站心高度/方位缺少 USNO 对照值。
- `weather.apple.com` 返回 403，未取得 Apple Weather 网页版实时界面；Apple 相关内容来自 Apple Support 手册截图与 WeatherKit 开发者页。
- `stellarium-web.org` 超时，未取得 Stellarium Web 在线版界面截图；仅取得 Stellarium 官方主页。
- meteoblue、Ventusky 的条款页未读取正文，授权一栏只写已确认可见的署名信息。
- 截图反映的是 2026-12-17 下午各站点的公开页面状态，站点改版后需重新核对。