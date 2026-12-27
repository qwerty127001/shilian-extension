# 拾链 · 实现契约（团队共享）

> 所有成员先读本文件与 `src/shared/types.ts`、`src/shared/constants.ts`。这两个共享文件由 Lead 维护；需要新增/修改字段时先给 Lead 发消息，不要自行改契约。

## 1. 产品目标

拾链（LINKHOUND）是一个 Chrome / Edge Manifest V3 扩展：

1. **资源采集**：对用户当前打开的网页，采集网络层已加载的资源和 DOM 中可见/懒加载/内联样式里的静态资源（图片、音视频、HLS/DASH、脚本、样式、字体、文档、接口、压缩包等），支持预览、筛选、搜索、选择、复制、导出和批量下载。
2. **网盘直链**：识别页面中的网盘/音乐分享链接与提取码，调用开源项目 [`qaiu/netdisk-fast-download`](https://github.com/qaiu/netdisk-fast-download) 的公开或自建实例，把分享链接解析成有时效的直链；支持单文件、文件夹文件列表、手动解析、批量解析、复制/下载。
3. 数据只存在本机 `chrome.storage.session` / `local`，不引入远程脚本或第三方统计。

`_research/netdisk-fast-download` 是上游源码参考，不要修改，也不要打包进扩展。

## 2. 目录与所有权

| 范围 | 所有者 | 说明 |
|---|---|---|
| `src/shared/types.ts`, `src/shared/constants.ts` | Lead | 冻结契约 |
| `src/shared/url.ts`, `netdisk.ts`, `parser.ts`, `tests/unit/core.test.ts` | core agent | 纯函数；不碰 UI/后台 |
| `src/scanner.ts`, `src/background.ts` | background agent | 页面扫描 IIFE、MV3 service worker |
| `src/ui/**`, `app.html`, `popup.html` | ui agent | React 界面与 CSS，import 共享纯函数 |
| `scripts/**`, `public/**`, `tests/e2e.mjs`, `tests/fixtures/**`, `README.md`, `deploy/**`, `docs/**`（除本文件） | Lead | 构建、图标、清单、文档与端到端验证 |

不要执行 `npm install` 之外会重写 `package.json` / `package-lock.json` 的命令；缺包给 Lead 发消息。代码 UTF-8、LF。不要创建 git commit / push。运行命令用 `npm.cmd`（PowerShell 执行策略限制）。

## 3. 共享纯函数 API（必须按此实现）

### 3.1 `src/shared/url.ts`

```ts
export function hashString(input: string): string; // 16 位十六进制，确定性
export function normalizeResourceUrl(raw: string, base?: string): string | null;
  // http/https/ws/wss；相对地址按 base 解析；去掉 hash；忽略 data:/blob:/javascript:/about: 等
export function normalizePageUrl(raw: string): string; // 去 hash 的 http(s) URL；无效返回 ''
export function isScannableUrl(raw?: string | null): boolean; // http/https
export function isDirectHttpUrl(raw?: string | null): boolean; // http/https 且是合法 URL
export function fileExtension(raw: string): string; // 小写、无点、无 query；取不到返回 ''
export function getDisplayName(raw: string, hint?: string): string; // hint 去空白后优先（最多 140 字）；否则安全解码的路径 basename；空则 hostname+path 片段
export function getHostname(raw: string): string; // 失败返回 ''
export function formatBytes(bytes?: number | null): string; // 例如 1.2 MB；缺失返回 '—'
export interface ClassifyHint { requestType?: string; mime?: string; domKind?: ResourceKind; }
export function classifyResource(rawUrl: string, hint?: ClassifyHint): ResourceKind;
export function kindFromRequestType(requestType: string, rawUrl: string, mime?: string): ResourceKind;
```

分类规则（`ResourceKind` 见 types）：

- 显式 DOM kind 优先（`domKind`）。
- `.m3u8` / `.mpd` → `stream`；`.m4s`、以及 `media` 请求里的 `.ts` → `stream`。
- 常见图片扩展/`image/*` → `image`；音频扩展/`audio/*` → `audio`；视频扩展/`video/*` → `video`（网络媒体 URL 若像音频则为 `audio`，否则 `video`）。
- `.css` / `text/css` / requestType `stylesheet` → `style`；`.js/.mjs/.cjs` / JS MIME / `script` → `script`。
- `.woff2/.woff/.ttf/.otf/.eot` / font MIME / `font` → `font`。
- 文档：`.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.rtf,.epub,.md,.odt,.ods`，网络 `main_frame` / `sub_frame` / pdf 或 document MIME → `document`。
- 压缩包/安装包：`.zip,.rar,.7z,.tar,.gz,.tgz,.bz2,.xz,.apk,.exe,.msi,.dmg,.pkg,.iso,.deb,.rpm,.appimage` → `archive`。
- `xmlhttprequest` / `websocket` → `api`；`media` → 按扩展/MIME 细分音频/视频/流媒体，取不到则 `video`。
- 其余 → `other`。

### 3.2 `src/shared/netdisk.ts`

```ts
export function detectNetdisk(rawUrl: string, base?: string): RawNetdiskCandidate | null;
  // 仅当 URL 匹配受支持的分享链接时返回；url 为规范化后的分享链接（提取码参数已搬到 pwd 并去掉）
  // 返回除 foundBy/title/frameUrl 之外的字段：url,pwd,provider,providerName,badge,tone
export function extractPassword(text: string): string; // 文本中的提取码/密码；找不到返回 ''
export function makeNetdiskId(shareUrl: string): string; // hashString(规范化分享标识)
export function makeParseKey(shareUrl: string, pwd: string): string; // hashString(`${shareUrl}\n${pwd}`)
```

要求：

- 支持上游开源版的主要公开分享格式：蓝奏云/蓝奏云优享、夸克、UC、123 网盘（123pan/123xxx 镜像域）、小飞机（feijipan/feijix）、亿方云、移动云云空间（ecpan `#/yunpanProxy?...data=&isShare=1`，其 query 在 hash 里，必须保留 hash）、联想乐云、文叔叔/常见 ws 镜像、城通（ctfile 系列，`p` 参数是提取码）、永硕 E 盘（用户子域）、QQ 邮箱云盘/QQ 闪传、飞书（租户子域 `/file/` 与 `/drive/folder/`）、WPS 云文档（kdocs `/l/`）、超星、Google Drive `/file/d/`、OneDrive `1drv.ms`、Dropbox `/scl/fi/`、iCloud `/iclouddrive/`；已知 Cloudreve 演示域（`pan.huang1111.cn`、`pan.seeoss.com`）可选；音乐分享（163cn.tv / music.163.com 歌曲、QQ 音乐分享/歌曲、酷狗、酷我、咪咕）也作为 provider 识别。
- 未知域名不要猜测为网盘（手动解析框仍允许任意 URL）。
- `extractPassword` 识别「提取码：abcd」「访问码: AB12」「密码=1234」「pwd=abcd」「password: abcd」等；只接受 2–16 位字母数字，不做过度贪婪匹配。网址里的 `pwd/password/passcode/p` 提取码也要搬运到 `pwd` 字段。
- `provider` 稳定小写 id；`providerName` 中文名；`badge` 1–4 个字符；`tone` 从 `amber|sky|violet|rose|teal|green|slate|orange` 里选，便于 UI 着色。
- 去掉无关追踪参数不是必须；保留分享所需的 query/hash（如 ecpan、网易云 `#/song?id=`、iCloud hash、酷狗 share、Dropbox `rlkey`、QQ 音乐 `__=`）。

### 3.3 `src/shared/parser.ts`

```ts
export function normalizeParserOrigin(input: string): string; // 校验 http/https，返回 origin（无尾斜杠）；抛 Error('请输入有效的 http(s) 解析服务地址')
export function resolveParserOrigin(settings: Pick<Settings,'parserMode'|'customParserOrigin'>): string;
export function buildParserJsonUrl(origin: string, shareUrl: string, pwd?: string): string; // `${origin}/json/parser?url=...&pwd=...`
export function buildFolderListUrl(origin: string, shareUrl: string, pwd?: string): string; // `/v2/getFileList`
export function buildParserTestUrl(origin: string): string; // `/v2/statisticsInfo`
export function extractFolderFileEndpoint(parserUrl: string, parserOrigin: string): { origin: string; type: string; param: string } | null;
  // 解析 `/v2/redirectUrl/{type}/{param}` 或 `/v2/getFileDownInfo/{type}/{param}`（同源检查）
export function buildFileDownInfoUrl(origin: string, type: string, param: string): string; // `/v2/getFileDownInfo/{type}/{param}`
export function hintForError(message: string): string; // 登录/Cookie/会员、限流、失效、不支持等中文提示；默认通用提示
export function parseParserJson(payload: unknown, origin: string, shareUrl: string, pwd: string, now?: number): ParseRecord;
export function parseFolderListJson(payload: unknown, origin: string, shareUrl: string, pwd: string, now?: number): ParseRecord | null;
  // 仅 success 且 data 是非空数组时返回 status:'folder'；否则 null
export function parseFileDownInfoJson(payload: unknown): { directLink?: string; fileName?: string; needDownloader?: boolean; hasDownloadHeaders?: boolean; message?: string };
export function parseStatisticsJson(payload: unknown): { parserTotal?: number; total?: number } | null;
export function isRecordExpired(record: Pick<ParseRecord,'expiration'|'updatedAt'>, now?: number): boolean;
```

后端实际响应（已实测）：

- 单文件：`{ code:200, msg:"success", success:true, data:{ directLink, cacheHit, expires:"YYYY-MM-DD HH:mm:ss", expiration:1798349063054, shareKey, fileInfo:{ fileName,size,sizeStr,... }, otherParam:{...} } }`。错误时可能 HTTP 500 且 body 是 `{ code:500, success:false, msg:"...", data:null }`。`msg` 可能很长，展示时截断（≤500 字）。
- 文件夹：`/v2/getFileList` 成功时 `data` 为 `FileInfo[]`，每项含 `fileName,size,sizeStr,fileType,parserUrl`；`parserUrl` 形如 `${origin}/v2/redirectUrl/ye/<base64>`。
- 文件夹中单文件转直链：`GET /v2/getFileDownInfo/{type}/{param}` → `{ code:200, success:true, data:{ downloadUrl,fileName,needDownloader,downloadHeaders:{...},... } }`。**只保存 `hasDownloadHeaders = Object.keys(downloadHeaders||{}).length > 0`，不要保存/回传 header 值**。
- `ParseRecord.key` 必须用 `makeParseKey(shareUrl,pwd)`；`parseParserJson` 的 `shareUrl` 视为已规范化。
- 成功判定：`success === true` 或 `code === 200`（且 data 有效）。`directLink` 兼容 `directLink|downloadUrl|url|link`。校验为 http/https URL。单文件成功时：`needDownloader = data.needDownloader === true`；`hasDownloadHeaders = Object.keys(data.otherParam?.downloadHeaders || data.downloadHeaders || {}).length > 0`（只保存布尔值，绝不保存 header 值）。
- 过期：`expiration` 是毫秒时间戳；UI 以本地时钟比较。
- `hintForError` 示例：含 `auths.`/`Cookie`/`登录`/`会员`/`SVIP`/`VIP`/`23018` → 登录态提示；含 `429`/`限流`/`频繁`/`too many` → 限流提示；含 `失效`/`不存在`/`违规` → 失效提示；含 `未找到解析器`/`不支持`/`无法识别` → 不支持提示；默认「解析失败，可稍后重试或切换解析节点。」

## 4. 扫描器 `src/scanner.ts`（由 esbuild 打成 IIFE 到 `dist/scanner.js`）

- 入口末尾挂载：`globalThis.__SHILIAN_SCAN__ = scanFrame;`，并要求 `scanFrame(): FrameScanResult` 同步返回。**打包格式为 iife，不能依赖 import 在运行时存在**；可 import 共享纯函数（会被 esbuild 打进 IIFE）。
- 在 isolated world 中运行，无外部网络请求。应尽量全面但限时、限数量：
  - DOM：`img`（currentSrc/src/srcset + `data-src,data-original,data-lazy-src,data-srcset,data-lib-src` 等常见懒加载属性）、`source`、`video`（src/poster/currentSrc）、`audio`、`track`、`script[src]`、允许的资源型 `link[href]`（stylesheet/icon/apple-touch-icon/manifest/preload/modulepreload/prefetch/alternate feed）、`iframe/frame[src]`、`embed[src]`、`object[data]`、`input[type=image][src]`、`meta` 的 og:image/og:video/og:audio/twitter:image 等、SVG `image/use/feImage` 的 `href/xlink:href`。
  - 下载/文件链接：`a[href][download]` 与扩展名属于文档/音视频/压缩包/图片且是 http(s) 的 `a[href]`，kind 用 `classifyResource`；真正的网盘分享链接只进入 `netdisks`，不要混入资源清单（被识别为 `detectNetdisk` 的跳过）。
  - CSS：所有 `<style>` 文本、`[style]` 属性、可访问的 `document.styleSheets` CSSOM 规则里 `url(...)`、`@import`、`image-set(...)` 中的资源；计算样式 `backgroundImage/borderImageSource/listStyleImage/maskImage/webkitMaskImage/cursor/content`（::before/::after 可纳入），元素预算 ≤3500，超出时 `skippedComputed` 计数。用 try/catch 处理跨域或无效样式。
  - 内联数据：`script[type="application/ld+json"]` 的 contentUrl/thumbnailUrl/embedUrl 等资源字段；内联脚本文本（非外链）里明显带静态资源扩展名的绝对/相对 URL（上限 250 个，避免误报），`type="application/json"` 中仅收集键名像 src/url/image/video/file/poster 且路径像静态资源的字符串。外部 JS 的运行时结果已由网络采集覆盖。
  - `<noscript>` 内容：解析其内部 HTML 里的 img/source/video/a[download] 链接。
  - 开放 Shadow DOM 递归（限制根数量并防循环）；`template.content` 也扫描。跨域 iframe 由 background 的 `allFrames` 注入各自扫描。
  - 忽略 data:/blob:/javascript:/tel:/mailto: 等；URL 统一用 `normalizeResourceUrl(raw, document.baseURI)`；每个 URL 去重并合并来源。单帧资源上限 1200、网盘候选上限 200；`fetch` 不在这里调用。
- 网盘识别：
  - 遍历 `a[href]`（含开放 Shadow DOM / template）与 `[data-url],[data-href],[data-link],[data-share-url]`；对每个识别为网盘的 URL 构建候选，`foundBy` 为 `anchor` 或 `attribute`，`title` 取链接文本/title/aria-label（≤120 字）。
  - 密码：先从 URL/属性文本提取；否则从链接文本、title、aria-label，再到最近的 `li,article,tr,p,div`（选文本长度 ≤600 的最近祖先）提取。无密码留空。
  - 纯文本 URL：`document.body.innerText` 中匹配 `https?://...`（去尾部中英文标点/右括号），未在 anchor 中出现过的识别候选，`foundBy:'text'`，密码取 URL 后 ±140 字符窗口。
  - 最后用 `makeNetdiskId(url)` 生成 id，用 `makeNetdiskId(candidate.url)` 去重（保留非空 pwd/更完整 title）。
  - 页面 URL/title 使用 `location.href` / `document.title`。
  - 不操作页面 DOM，不弹窗，不修改站点状态。

## 5. 后台 `src/background.ts`（esbuild ESM → `dist/background.js`）

**权限上下文**：manifest 的 permissions：`webRequest,tabs,scripting,storage,downloads`；host_permissions `<all_urls>`。

### 5.1 状态

- 内存 `Map<number, TabStateInternal>`，按 tab 懒加载 `chrome.storage.session` 键 `shilian.tab.<tabId>`；保存去抖 ~300ms；单 tab 上限 2500 条资源、200 个网盘候选。
- 全局解析结果 `Map<string, ParseRecord>`（session 键 `shilian.parseResults`），上限 60，按 updatedAt LRU 淘汰；解析成功后立即持久化。每次更新广播 `{type:'PARSE_CHANGED', key}`。
- 设置 `chrome.storage.local` 键 `shilian.settings`，默认 `DEFAULT_SETTINGS`；解析时读取最新设置。UI 直接读写 settings（watch 可选），后台每次解析都要重新读取。
- 扫描状态 `scanInProgress` / `scanError` 按 tab 放内存（不用持久化，除非方便），供快照。

### 5.2 网络采集（chrome.webRequest）

- `onBeforeRequest` + `onHeadersReceived`（`['responseHeaders']`）+ `onCompleted` / `onErrorOccurred`（做最小处理）可分开写。
- 过滤 `<all_urls>`；忽略 tabId < 0、非 http/https/ws/wss；忽略类型 `ping`、`csp_report`；`main_frame` 导航到来时 `resetTabState(tabId, url)`（保留 tab，重建 `items:{}`，pageUrl 更新，revision++）并把主文档作为 `kind:'document'`、requestType `main_frame` 记录；DOM 扫描后 title/favicon 可更新。
- 每条记录字段：id=hashString(url去hash)，url，kind=kindFromRequestType，name=getDisplayName，sources:['network']，via:'network'，firstSeen，lastSeen，requestType，frameUrl(可选，用 initiator 或空)，protocol；`onHeadersReceived` 补充 status/mime/size（Content-Length 或 Content-Range 的 total）/fromCache；`onCompleted` 补充 fromCache。`onBeforeRedirect` 可选。
- 相同 URL 合并：保留已有非 other 的 kind、补全状态/大小/MIME；不重复计。
- 更新后去抖广播 `{type:'TAB_CHANGED'}` 并更新 badge（总数，>999 用 `999+`，badge 背景深绿、文字米白；`chrome.action.setTitle` 可含计数）。tab 关闭时清理内存/session 键和 badge。
- 限制 URL 长度（>8192 跳过或截断丢弃），相同资源数组按需转换。谨防重复 addListener / 顶层异常；service worker 顶部注册所有监听器。

### 5.3 自动/手动扫描

- `scanTab(tabId, {reason})`：
  1. 取 tab（`chrome.tabs.get`）；仅 http/https 可扫描，否则把 scanError 设为友好原因并返回快照。
  2. `chrome.scripting.executeScript({target:{tabId, allFrames:true}, files:['scanner.js']})`，再 `executeScript({target:{tabId, allFrames:true}, func: () => (globalThis).__SHILIAN_SCAN__ ? (globalThis).__SHILIAN_SCAN__() : null})`。allFrames 失败时退化仅主帧 `frameIds:[0]`；仍失败记录 scanError='页面限制注入（浏览器内置页、扩展页或受保护页面）' 等。对返回结果数组逐帧合并（忽略 null）。
  3. 合并 DOM 资源：URL/id 规范化；同 URL 将 sources 加上 raw.source（并集），via 可保留已有网络 via 或附 DOM via；不要覆盖已有网络元数据（status/size/mime/requestType）；新条目 firstSeen=scannedAt、lastSeen=scannedAt、kind=raw.kind 或 classify，name=getDisplayName(url,label)。保持总上限。
  4. 合并网盘候选：每个 scan 结果里的候选重新生成 id；跨帧按 id 合并（非空 pwd 优先、保留更完整 title、frameUrl 记录来源）；对本次扫描得到的全部候选去重排序后替换该 tab 的 `netdisk`（DOM 是权威）。上限 200。扫描过程中新导航到达（pageUrl 变化）则丢弃旧结果，避免旧页数据污染。
  5. 更新 pageUrl/title/scannedAt/scannedAt（主帧优先 location.href），revision++，持久化+广播。
- 自动扫描：`tabs.onUpdated` 当 `status==='complete'` 或 `changeInfo.url`（忽略仅 hash 变化；SPA 路由变化时重置并重新扫描）且 settings.autoScan 为 true 时，延迟 ~600ms 去抖调用 scanTab(tabId,{reason:'auto'})；`tabs.onUpdated` 的标题/favicon 变化同步到状态（无需扫描）；`tabs.onRemoved`、`tabs.onReplaced` 处理清理；`tabs.onActivated` 仅刷新 badge。用户手动 `RESCAN_TAB` 不受 autoScan 影响。
- URL 变化（tabs.onUpdated 的 changeInfo.url，忽略纯 hash 差异）要重置当前 tab 资源（保留解析结果），与主帧请求重置可能重复触发，要幂等（对相同 pageUrl 的重复 reset 可采用 short window 去重或直接重建无妨，但不能丢失随后请求）。
- 安装/启动时清空过期旧 tab 状态（可选）；无弹窗注入内容脚本，全凭按需 scripting。

### 5.4 RPC 与端口

- `chrome.runtime.onMessage` 返回 `true` 并使用 sendResponse，或者用 async 返回（Chrome 支持 Promise 吗？为稳妥用 `return true` + `sendResponse` 包装）。统一响应 `{ok:true,data}` / `{ok:false,error}`（不抛出未处理拒绝）。
- 实现 `RpcRequest` 所有类型：
  - `GET_TAB_SNAPSHOT`: 加载状态、取 tabs.get 补 title/favicon/pageUrl（失败不致命），附 parseResults 深拷贝/浅拷贝；resources 排序交给 UI。返回 TabSnapshot。没有状态时创建空态（若 tab 存在），不要对无效 tabId 崩溃。
  - `GET_OPEN_TABS`: http/https 标签页（tabs.query({})，排除不可扫描 URL），按 windowId/active 优先或 lastAccessed 降序，返回 OpenTabInfo[]（≤50）。
  - `RESCAN_TAB`: await scanTab 后返回快照。
  - `RESET_TAB`: 清空资源/网盘/扫描缓存（不清 parseResults），revision++ 并立即重新扫描（返回新快照）。
  - `PARSE_SHARE`: 读取设置→origin；规范化输入 URL（`normalizeResourceOrigin` 不做：直接 trim，校验 http/https；要剥离密码参数吗？由 UI 或这里调用 `detectNetdisk` 得规范化 url+pwd，如果是支持的链接用检测结果，否则原样 trim；pwd 参数优先用户输入）；限制请求节流 `PARSER_MIN_INTERVAL_MS`（用串行 promise 链或 lastRequest 时间）；分别对 `resolveParserOrigin` 和公共备选 `PUBLIC_PARSER_FALLBACK_ORIGIN` 在仅“公共模式 + 网络错误/HTTP 5xx”时尝试备选；用 `fetch` + `AbortController` 45s；读取 text 后 JSON.parse（服务错误可能是非 2xx + JSON）；先 `parseParserJson`；失败再 `buildFolderListUrl` → `parseFolderListJson`；成功写 ParseRecord；失败写带 message/hint 的 error 记录；两种结果都存入 parseResults、持久化、广播 `PARSE_CHANGED`，返回 ParseRecord。服务不可达错误如「无法连接解析服务（…）」+hint；非 JSON 响应给状态码提示。
    - Referer：公共或自建请求都尝试带 `Referer: https://github.com/qaiu/netdisk-fast-download`（Chrome 若丢弃也无害）。
  - `RESOLVE_FOLDER_FILE`: 读取 parseResults[key]；fileIndex 合法；file = files[fileIndex]；若 file.directLink 已存在直接返回 record；若 file.parserUrl 已是直接 http 文件且不是解析服务重定向，可存为 directLink；否则从 parserUrl 用 `extractFolderFileEndpoint` 得到 type/param，fetch `buildFileDownInfoUrl(origin,type,param)`（45s），`parseFileDownInfoJson` 得 downloadUrl 等，只记录 hasDownloadHeaders 和 needDownloader（不存 headers），更新 file.directLink/resolvedAt/error、record.updatedAt、存 session、广播并返回 record。网络异常写入 file.error 与 message/hint（record.status 仍为 folder）并返回，不抛。
  - `TEST_PARSER`: origin 参数或设置 origin；fetch stats 10s，解析 `parseStatisticsJson`；返回 ParserTestResult（ok,origin,message,parserTotal,total,latencyMs）。非 200/非 JSON 也给友好失败（不抛）。
  - `DOWNLOAD_ITEMS`: 仅 http/https；逐个 `chrome.downloads.download({url, filename: sanitizeFilename(fileName)||undefined, saveAs: !!saveAs, conflictAction:'uniquify'})`；sanitize 文件名去掉 `\\/:*?"<>|` 与首尾点空格，截断 150 字；单个失败记入结果不终止；返回 DownloadResult[]。
  - `OPEN_URL`: 仅 http/https，`chrome.tabs.create({url,active:true})`，返回 true。
- `chrome.runtime.onConnect`：端口名 `shilian-ui`；客户端发 `{type:'WATCH',tabId}`；保存 `{port, tabId}`；断开清理。广播函数 `broadcast(event)` 安全 postMessage（try/catch，断开的静默忽略）；只向匹配 tabId 的 watcher 发 TAB_CHANGED，TABS_CHANGED/PARSE_CHANGED 发给所有 watcher。端口保活会让 service worker 在 UI 打开时保持唤醒，这是正常的。
- `chrome.runtime.onInstalled` 设置 badge 默认背景/文字颜色、默认设置（若未设置），无需打开页面。`chrome.action.setBadgeBackgroundColor({color:'#174D42'})`，`setBadgeTextColor` 如可用 try/catch。
- 并发：对同一 tab 的网络事件与扫描合并用串行队列/锁（promise 链）以免丢更新；storage 加载只做一次。至少保证网络事件 + 扫描并发不产生未捕获异常、不把状态写乱。

## 6. UI `src/ui/**` + `app.html` + `popup.html`

- React 19 + TypeScript + `lucide-react` 图标；CSS 全部在 `src/ui/styles.css`。不引远程字体、图片、脚本；只允许内联 SVG 与本地图标。`app.html`/`popup.html` 都挂载 `src/ui/main.tsx`，区别是 `<body data-page="app">` / `data-page="popup"`。Vite 多页面构建。
- 视觉：温暖纸感底色（#F3F1EA），深松绿（#0F3D33 附近）侧栏/主按钮，琥珀色（#F2B35B）高亮，墨色文字；标题使用系统无衬线（Aptos/Segoe UI Variable/Microsoft YaHei UI），数字/URL 可用等宽（Cascadia Code/Consolas）。紧凑、精致、有编辑感的工具界面，避免通用紫色渐变 SaaS 模板。支持 1440 工作台与 780×600 popup；响应式 `@media (max-width: 900px)` 隐藏侧栏改用顶部品牌栏与导航。
- 路由/视图：`resources`（默认）、`parser`、`settings`；从 `location.search` 读取 `view` 与 `tabId`；切换视图/标签时用 history.replaceState 更新 query，保持页面不刷新。
- 页面目标：
  - 优先显式 `tabId` query（验证 tab 可扫描且仍存在）；否则用 `chrome.tabs.query({active:true,currentWindow:true})` 选活动页；若活动页不是 http/https（如工作台自身），退化选最近访问的 http/https 标签；无可用目标显示空状态。popup 正常打开时活动页就是网页。
  - 用 `chrome.runtime.connect({name:'shilian-ui'})` 发 WATCH 并监听 TAB_CHANGED/TABS_CHANGED/PARSE_CHANGED 后重取快照（可 150ms 去抖）；初次加载/切换目标调用 `RESCAN_TAB`（自动扫描之外保证最新）；监听 port 断开重连。命令用 `sendMessage` 并解包 `RpcResponse`。
  - 顶部/侧栏显示当前目标 favicon（onError 隐藏）+ 标题 + host + 切换页面；切换弹窗列出 `GET_OPEN_TABS` 的页面（favicon、标题、host），选择后更新 tabId、重取快照、更新 URL。原页面关闭时显示「原页面已关闭」并可切换。不受支持页面显示原因和选择其他页面入口。
  - popup 顶栏含「在工作台打开」：`chrome.tabs.create({url: chrome.runtime.getURL('app.html?tabId=...&view=...')})`；普通按钮打开新标签即可（UI 自己调用 chrome.tabs.create，不必走 RPC）。
  - 解析服务状态与设置：从 `chrome.storage.local.get('shilian.settings')` 读取（默认 DEFAULT_SETTINGS），变化时同步。打开 parser 视图时自动 `TEST_PARSER` 一次（每个 origin 每次会话可缓存，提供重试按钮）。
- 资源视图：
  - 页头：当前页标题/域 + 实时采集状态 + 「重新扫描」「重置列表」按钮；三张统计卡（资源总数、类型数/已捕获大小、发现的网盘链接数，后者点击去 parser 视图）。
  - 筛选条：横向滚动分类 pills：全部 + RESOURCE_KIND_ORDER 有数量的项；搜索框（名称/URL/域名）；排序下拉（最新发现、体积从大到小、名称 A-Z）；全选当前筛选 checkbox；选中时显示批量操作：「复制链接」「下载」「导出 ▾」（JSON/CSV/TXT，导出当前选中；无选中时导出当前筛选结果；至少 JSON/CSV 两种）。
  - 列表：行含 checkbox、48px 缩略图（image/video/stream 有可用 URL 时用懒加载缩略图并处理 onError 回退彩色类型图标；音频/字体/文档/脚本/样式/接口等用图标色块）、名称、二级 URL/主机、来源小徽标（网络/DOM/CSS/脚本/链接，最多列 2-3 个）、大小、类型、快捷按钮（复制、下载、新窗口打开、更多/详情）。点击行（非按钮/checkbox）打开右侧详情抽屉：大预览（image→img；video→video controls，stream 不作原生播放只提示；audio→audio controls；onError 显示不可预览）、名称、URL、类型、来源、MIME、大小、状态、首次发现时间；复制/下载/新窗口。
  - 空态：资源为 0 时显示风格统一的 SVG/CSS 小插画 + 文案 + 重新扫描；筛选无结果时给清除筛选按钮。列表区域内部滚动，弹窗不撑破 600px 高度。大量条目渲染上限/分页：一次显示前 300 条 + 「加载更多」按钮（避免 2500 行卡顿），切换筛选/搜索时重置。
  - 复制用 navigator.clipboard.writeText（失败 fallback textarea + execCommand）；toast 统一右下（popup 居中底部）反馈。
- 网盘直链视图：
  - 页头/服务状态条：显示解析服务 origin、公共节点/自建节点 badge、在线测试结果（绿/红/灰点 + 延迟/统计/错误信息）+「重新检测」+「更改服务」去设置。自动检测一次。
  - 手动解析卡：URL 输入 + 提取码（选填）+「解析直链」按钮（loading/禁用）。校验 URL 为 http(s)。调用 PARSE_SHARE 后把 key 记入 `manualResults`（本地 state，最多几个）；下方展示该结果。手动输入若为支持的分享链接，可顺带用 detectNetdisk 在本地提取链接中的 pwd 填入/使用（URL 中的提取码随 URL 解析也无妨，后台会规范化；但要确保 URL 中 pwd 与输入框不同时，用户输入优先）。
  - 页面识别卡：snapshot.netdisk 列表；无候选时显示空态说明「这个页面里还没发现... 可在上方手动解析」。每张卡：provider 色块 badge + providerName + 标题 + 原分享链接（单行省略、复制/打开）+「提取码」输入（本地 pwdDrafts，初值 candidate.pwd；placeholder「无/选填」）+「解析直链」按钮。卡头有「解析全部」位于列表区顶部；逐个顺序解析未成功/未过期/无结果的候选（候选没有密码也尝试），按钮显示进度 `解析中 2/5`，单个失败继续，全部完成后 toast 汇总。手动修改的 pwd 参与 key 计算和解析。
  - 结果展示（ResultPanel 组件供候选卡与手动结果复用）：按 snapshot.parseResults[makeParseKey(url,pwd)] 查找；若正在解析显示 spinner 条；无结果不显示；过期（isRecordExpired）显示「直链已过期」+ 重新解析按钮（不使用旧链接高亮）。成功：文件图标 + 文件名 + 大小 + 缓存命中可选 + 到期倒计时（≤1 分钟显示秒，≤1 小时显示分钟，否则日期/时间；无 expiration 但有 expires 显示「服务端有效期至 …」；无有效期显示「有效期以网盘为准」）；直链 URL 单行等宽 + 复制直链（主按钮）+ 下载 + 打开；若 hasDownloadHeaders/needDownloader 显示琥珀提示「该直链需要解析器配套请求头，浏览器直接下载可能失败；可尝试打开链接，或在自建解析服务中获取下载命令」。错误：淡红面板显示 message（限高可展开/title）+ hint + 「重试」。文件夹：文件列表（文件名、大小；每项「转直链」→ RPC RESOLVE_FOLDER_FILE → 显示复制/下载；已解析的直接展示动作；file.error 显示；needDownloader/hasDownloadHeaders 标记提示），最多显示 50 个文件并提示总数。结果 key 用 makeParseKey(候选当前 URL, 当前 pwdDraft 或手动 URL,pwd)。
  - 底部说明：开源引擎署名/链接（可点击，`chrome.tabs.create` 或新标签）+ 公共节点频率/登录态/直链过期提示。
- 设置视图：
  - 解析服务分段卡：公共节点（https://lz.qaiu.top，即开即用，有频率限制）/ 自定义（输入 self-host 地址，默认 http://127.0.0.1:6401），输入校验/保存/恢复默认；保存后 toast 并通知 parser 视图重测（state settings 更新即可让 ParserView effect 重测）。切换服务不自动删除历史解析结果。
  - 自动采集开关（autoScan），说明关闭后仅手动打开拾链时扫描（后台仍记录网络资源）。
  - 自建服务指引：简短步骤（Docker 跑 ghcr.io/qaiu/netdisk-fast-download:latest，映射 6401，配置 auths 以支持需要登录态的网盘），复制 Docker 命令按钮，GitHub 项目链接。用真实上游说明：Docker `docker run -d --name shilian-nfd -p 6401:6401 --restart unless-stopped -e TZ=Asia/Shanghai ghcr.io/qaiu/netdisk-fast-download:latest`，然后扩展选自定义 `http://127.0.0.1:6401`；需要登录态的网盘在自建实例 `app-dev.yml` 配置 `auths`。
  - 采集范围与边界、隐私说明、版本与开源署名。
- 共享 UI 辅助建议（可自定）：`src/ui/api.ts` 封装 `rpc<T>(request): Promise<T>`（解包 RpcResponse，失败 throw Error(error)）；`chrome.storage.local` 设置读取/保存函数；`src/ui/hooks.ts` 可选。不要直接改动后台文件。
- 可访问性：按钮有 `aria-label`/title，checkbox 有标签，focus-visible 轮廓，颜色对比 >4.5:1，弹窗/抽屉 Esc 可关，点击遮罩关闭；不要用会破坏键盘的 div onClick（用 button）。
- 不引入 router 包、状态库、UI 框架；只用已安装依赖。

## 7. 构建产物

- `npm run build` → `dist/`：`manifest.json`（public 拷贝）、`background.js`（esbuild ESM）、`scanner.js`（esbuild IIFE）、`app.html`、`popup.html`、`assets/*`（Vite 生成，含 hashed JS/CSS）、`icons/*`。`scripts/build.mjs` 由 Lead 编写。
- `manifest.json` 会声明 `background.service_worker = "background.js"`、`"type":"module"`、popup/app 路径、icons。HTML 里 script 用 `<script type="module" src="/src/ui/main.tsx"></script>`，Vite 负责。
- 单元测试 `npm test`（vitest）；类型检查 `npm run typecheck`；端到端 `npm run test:e2e`（Lead）。

## 8. 验收要点

- 核心纯函数有单元测试覆盖（各主要网盘识别、提取码、分类、parser 成功/失败/文件夹/过期）。
- `npm run typecheck` 与 `npm run build` 通过。
- 在 Chromium 加载 dist：访问含图片/视频/音频/字体/脚本/样式/CSS 背景/懒加载/noscript/iframe/fetch 接口以及网盘链接+提取码的本地 fixture，弹窗或工作台能看到全部类别、能搜索筛选、能打开详情、导出不报错；手动/候选解析用本地 mock parser 显示直链，复制/下载按钮调用正常；真实公共解析服务能成功返回至少一条直链（E2E 由 Lead 跑真实网络验证，不要求在单测中访问网络）。
- 读码审查：无未捕获 Promise、无重复监听、不保存 parser 的下载 headers、不把密码/直链发到除解析服务之外的地方、不注入远程代码。
