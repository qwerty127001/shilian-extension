# 拾链 · LINKHOUND

> **把网页里的资源捡干净，把网盘分享变成可用的直链。**
>
> 一个 Chrome / Edge（Manifest V3）浏览器扩展：采集当前页面的全部可见与隐藏资源，并借助开源项目 [`qaiu/netdisk-fast-download`](https://github.com/qaiu/netdisk-fast-download) 将页面中的网盘分享链接解析为直链。

![拾链工作台 · 资源采集](tests/artifacts/workbench-resources.png)

<p align="center"><img src="tests/artifacts/popup-resources.png" alt="拾链弹窗 780×600" width="520"></p>

![拾链 · 直链工坊](tests/artifacts/workbench-parser.png)

## 功能

### 1. 当前页面资源全量采集

- **网络层**：`chrome.webRequest` 记录当前标签页（含 iframe）已加载的文档、脚本、样式、图片、字体、媒体、XHR/Fetch、WebSocket 等请求，并补充 HTTP 状态、MIME、大小、缓存命中、来源类型。
- **页面静态层**：
  - `img`（`src`、`currentSrc`、`srcset`、常见 `data-src` 等懒加载属性）、`picture/source`、`video/audio/track/poster`、`script`、资源型 `link`、`iframe/embed/object`、SVG `image/use/feImage`、`meta` 分享图；
  - 可下载文件链接（`download` 属性或文档/音视频/压缩包/图片扩展名）；
  - `<style>`、内联 `style`、同源 CSSOM、`@import`、`image-set()` 与计算样式里的背景图、遮罩、光标、`::before/::after` 资源；
  - `<noscript>` 与 `<template>` 内部资源、开放 Shadow DOM；
  - JSON-LD / 内联 JSON / 内联脚本配置中的静态资源 URL。
- **统一整理**：按 图片 / 视频 / 音频 / 流媒体 / 样式 / 脚本 / 字体 / 文档 / 接口 / 压缩包 / 其他 分类，合并网络与 DOM 来源，网络元数据优先保留。
- **浏览与操作**：搜索、分类筛选、排序、多选、全选当前筛选结果、复制链接、批量下载、导出 JSON / CSV / TXT；点击行打开详情抽屉，图片/视频/音频可直接预览；缩略图与预览失败自动回退。
- **工作台 + 弹窗双形态**：工具栏弹窗 780×600 快速查看；完整工作台可切换任意已打开标签页，实时接收新请求与新资源。

### 2. 网盘分享 → 直链

- 自动识别页面中的分享链接（`<a>`、`data-url` / `data-link` 等属性、正文纯文本），支持开放 Shadow DOM 与 iframe 聚合。
- 自动提取 **提取码 / 访问码 / 密码 / pwd / password**：优先取 URL 参数，其次取链接文本、标题、属性、最近卡片容器、正文 URL 前后文。
- 覆盖上游开源版的主要公开分享：蓝奏云 / 蓝奏优享、夸克、UC、123 网盘（含镜像域名）、小飞机、亿方云、移动云云空间、联想乐云、文叔叔、城通、永硕 E 盘、QQ 邮箱云盘、QQ 闪传、飞书、WPS 云文档、超星、Google Drive、OneDrive、Dropbox、iCloud、已知 Cloudreve 演示域，以及网易云 / QQ 音乐 / 酷狗 / 酷我 / 咪咕的音乐分享。
- **单文件解析**：点击「解析直链」得到文件名、大小、有效期和直链；支持复制直链、浏览器下载、打开链接。
- **文件夹分享**：单文件接口失败时自动回退到 `/v2/getFileList` 列出文件；对单个文件调用 `/v2/getFileDownInfo` 取真实直链。带特殊请求头要求的直链会明确提示，且**不会保存或显示请求头值**。
- **手动解析 + 批量解析**：页面没有识别到链接也能粘贴分享 URL 解析；「一键解析全部」逐个请求，不并发轰炸公共节点。
- **可切换解析服务**：
  - 默认公共节点 `https://lz.qaiu.top`（即开即用，有频率限制，公共模式失败时会对网络错误/5xx 尝试上游备选 `https://lz0.qaiu.top`）；
  - 自定义/自建实例（默认 `http://127.0.0.1:6401`），适合大文件、需要登录态的网盘与长期使用。
- **结果状态**：成功、文件夹、解析失败（含登录态 / 限流 / 失效 / 不支持等中文提示）、直链过期与时区无关的毫秒级过期判断。解析结果只保存在当前浏览器会话中。

### 3. 设置与隐私

- 设置项：解析服务（公共 / 自定义）、自定义地址校验、自动采集开关、在线检测、Docker 启动命令一键复制、自建服务指引。
- 采集结果与解析结果保存在 `chrome.storage.session`（浏览器会话内存，关闭浏览器后清空）；设置保存在 `chrome.storage.local`；**不加载远程脚本，不接入统计或遥测**。
- 只有在你点击解析时，分享链接和提取码才会发送到**你配置的解析服务**；预览原始资源/直链会直接请求对应资源地址。
- 解析服务端返回的 `downloadHeaders` / Cookie 只用于判断「是否需要特殊请求头」，不会写入扩展存储或界面。

## 安装

### 方式 A：加载已解压的扩展（推荐开发/自用）

```powershell
npm.cmd install
npm.cmd run build
```

1. 打开 Chrome 的 `chrome://extensions`（Edge 为 `edge://extensions`），开启右上角 **开发者模式**；
2. 点击 **加载已解压的扩展程序**，选择本项目的 `dist` 目录；
3. 将「拾链」固定到工具栏，打开任意网页点击图标即可。
4. 完整工作台：点击弹窗右上角「在工作台打开」，或右键扩展图标选择「选项」。

> 发布包：运行 `npm.cmd run package` 会生成 `release/shilian-extension-v1.0.0.zip` 与 `.sha256`。解压后加载其中的目录即可。

### 方式 B：直接安装发布包

解压 `release/shilian-extension-v1.0.0.zip` 到任意目录，在 `chrome://extensions` 开发者模式下选择 **加载已解压的扩展程序** 指向解压目录。

## 使用

1. **采集**：打开网页 → 点击拾链图标。弹窗会自动重新扫描当前页；也可在工作台选择其他已打开的页面进行切换。工作台会实时更新新出现的请求与资源。
2. **筛选资源**：在「资源」页用分类、搜索、排序定位素材；点击行打开详情和预览。勾选左侧复选框（或全选框）后，底部/顶部批量操作栏可复制链接、下载、导出 JSON / CSV / TXT；不勾选时导出当前筛选结果。
3. **解析网盘**：切到「直链」页。页面中识别到的分享会列为卡片，提取码可修改；点击「解析直链」，或在顶部手动粘贴分享链接。成功后复制直链或交给浏览器下载。
4. **切换解析服务**：打开「设置」→ 解析服务。选择公共节点，或选择自定义并填入自建实例地址（如 `http://127.0.0.1:6401`），点击保存，再到「直链」页重新检测与解析。

## 接入开源项目：netdisk-fast-download

拾链的直链能力来自 GitHub 开源项目 **[qaiu/netdisk-fast-download](https://github.com/qaiu/netdisk-fast-download)**（MIT，Java 17 + Vert.x）。它是独立的解析服务，拾链只调用其公开 API：

| 用途 | 请求 |
|---|---|
| 单文件 / 分享解析 | `GET {origin}/json/parser?url={URL 编码后的分享链接}&pwd={提取码}` |
| 文件夹列表 | `GET {origin}/v2/getFileList?url=...&pwd=...` |
| 文件夹内单文件转直链 | `GET {origin}/v2/getFileDownInfo/{type}/{param}` |
| 服务在线检测 | `GET {origin}/v2/statisticsInfo` |

**快速自建（Docker）：**

```bash
docker run -d --name shilian-nfd -p 127.0.0.1:6401:6401 --restart unless-stopped -e TZ=Asia/Shanghai ghcr.io/qaiu/netdisk-fast-download:latest
```

随后在拾链设置中切到「自定义」，填写 `http://127.0.0.1:6401`。仓库附带了 [`deploy/docker-compose.yml`](deploy/docker-compose.yml) 与更完整的 [`deploy/README.md`](deploy/README.md)（含 Windows 发行包、登录态 `auths` 配置、排错）。

**公开节点的边界（请知悉）：**

- 上游公开节点有频率限制，批量解析已串行节流；不要高频滥用。
- 根据上游 README：夸克/UC 约 10 MiB 以上通常需要有效会员 Cookie；UC 不能免登录；123 云盘大文件/风控通常需要自己的 `Authorization`；小飞机、蓝奏优享的大文件也可能需要认证。公开节点没有共享的 123 账号。
- 这些限制由上游解析服务和网盘策略决定，不是拾链能绕过的。需要登录态时请自建并在服务端 `resources/app-dev.yml` 的 `auths` 中配置**你自己的**凭据。
- 上游支持的网盘列表、API 与限制会随其版本更新变化；若某个网盘突然解析失败，先查看上游 README / Issues，或在自建实例里更新镜像。手动解析框可以尝试新的受支持链接。

## 权限说明

| 权限 | 用途 |
|---|---|
| `webRequest` + `<all_urls>` | 观察所有标签页的网络请求并读取响应头元数据；向任意自建解析服务发请求；预览/下载原始资源。 |
| `tabs` | 列出可切换的标签页、获取标题/图标、在标签页状态变化时更新计数。 |
| `scripting` + `<all_urls>` | 用户打开拾链或自动采集时，在标签页及各 iframe 的隔离环境里注入本地 `scanner.js`，读取 DOM/CSS 资源；不修改页面。 |
| `storage` | `session` 保存当前会话的采集与解析结果；`local` 保存设置。 |
| `downloads` | 「下载」按钮与批量下载。 |

扩展无法读取浏览器内置页（`chrome://`、扩展商店等）和受保护页面；Chrome 的 PDF 内置查看器仅能采集网络层资源。`file://` 页面需要在扩展详情中额外开启「允许访问文件网址」。

## 采集边界（“所有资源”的实际含义）

- **是**：当前标签页及其 iframe 在扩展运行期间已通过网络加载的资源 + 页面当前 DOM / 内联样式 / 可访问 CSSOM / `noscript` / `template` / 开放 Shadow DOM / 内联静态配置里能推导出的资源 URL。
- **不是**：递归抓取整站、自动翻页、点击“加载更多”；不下载/保存资源正文（除用户主动点击下载外）；不执行外部 JS 去挖掘仅运行时才生成且尚未请求的隐藏地址。
- `data:`、`blob:` 等无稳定地址的临时资源不计入清单；`ping` / `csp_report` 等上报请求已忽略。
- 单标签页最多保留 **2500** 条资源、**200** 个网盘候选；每个 iframe 扫描有资源数量与计算样式元素预算（约 3500 个元素），避免拖慢页面。结果列表一次渲染 300 条，可点击「加载更多」。
- 为适应 `chrome.storage.session` 的会话配额，每个标签页的持久化副本另有约 **1.5 MB** 的软预算：极大页面或超长签名 URL 下，内存与当前界面仍保留最新资源，但 Service Worker 被回收后只会恢复预算内的最新条目（最旧的先省略）。普通页面不受影响。
- 关闭页面/标签页后，该标签页的采集结果会被清理；浏览器会话结束后解析记录也会清空（设置保留）。

## 项目结构

```text
shilian-extension/
├─ app.html / popup.html          # 工作台与弹窗入口（Vite 多页面）
├─ public/
│  ├─ manifest.json               # MV3 清单
│  └─ icons/                      # 16/32/48/128 PNG + 矢量图标
├─ src/
│  ├─ background.ts               # Service Worker：采集、状态、RPC、解析、下载
│  ├─ scanner.ts                  # 注入页面的 IIFE 扫描器（DOM/CSS/Shadow DOM/懒加载/网盘）
│  ├─ shared/                     # 类型、常量、URL 分类、网盘识别、解析响应归一化
│  └─ ui/                         # React 工作台/弹窗（资源、直链、设置）
├─ scripts/                       # 构建、打包、图标生成
├─ deploy/                        # docker-compose 与自建解析服务指南
├─ tests/
│  ├─ unit/                       # Vitest 纯函数单测
│  ├─ fixtures/                   # 本地多资源测试页 + 确定性解析服务 mock
│  ├─ e2e.mjs                     # Playwright 加载真实扩展的端到端验收
│  ├─ live-parser.mjs             # 真实公共解析节点连通 / 直链冒烟
│  ├─ live-extension.mjs          # 真实公共节点 × 真实扩展的端到端冒烟
│  └─ artifacts/                  # 验收截图
└─ docs/ARCHITECTURE.md           # 团队实现契约
```

## 开发与测试

```powershell
npm.cmd install

npm.cmd run typecheck      # TypeScript strict 类型检查
npm.cmd test               # Vitest 单元测试
npm.cmd run build          # 生成 dist（可加载到浏览器）
npm.cmd run test:e2e       # 真实 Chromium 加载扩展 + 本地 fixture + mock 解析服务
npm.cmd run test:live      # 可选：真实公共节点 API 与直链探测
npm.cmd run test:live:ext  # 可选：真实公共节点 × 真实扩展端到端
npm.cmd run package        # 生成 release/*.zip 与 SHA-256
npm.cmd run dev            # 监听重建（修改后到 chrome://extensions 点刷新）
```

- **E2E 说明**：当前共 **34 项检查**，覆盖真实 Chromium 加载 MV3 扩展、32 个基础资源 + 跨域 iframe、5 个网盘候选、网络/静态来源合并、外链 CSS 与 `@import` 相对地址、分类与元数据、搜索/分类筛选/详情预览、多选导出、浏览器下载、页面切换器、候选解析、复制与下载、文件夹回退及单文件转直链、子目录拦截、错误提示、手动解析、批量解析、设置保存、popup 780×600 布局与「在工作台打开」、无 `tabId` 的选项页自动选择网页、360×720 窄工作台。

- 自动寻找本机 Playwright Chromium / Chrome / Edge，找不到时设置环境变量 `CHROME_PATH`。默认无头模式；需要看界面时用 `HEADFUL=1 npm.cmd run test:e2e`。
- 测试页由 [`tests/fixtures/server.mjs`](tests/fixtures/server.mjs) 提供，包含 SVG、CSS 背景、字体、视频、音频、HLS 链接、懒加载 `data-src`、`noscript`、`template`、开放 Shadow DOM、同源与跨域 iframe、动态脚本、JSON-LD、内联配置、API 请求与多种网盘分享格式；同一服务还模拟上游解析 API 的成功、错误、文件夹、特殊下载头场景。
- E2E 会验证直接设置的 `downloadHeaders` 值不会进入存储/快照，检查弹窗 780×600 无溢出，并生成 `tests/artifacts/*.png`。
- **真实上游冒烟**：`node tests/live-parser.mjs` 直接调用 `https://lz.qaiu.top`，依次尝试上游公开的 123 网盘（带提取码）、蓝奏云、联想乐云样例，验证是否返回 http(s) 直链并探测直链 Range 响应；`node tests/live-extension.mjs` 则加载真实扩展、切到公共节点，在界面依次尝试联想乐云、蓝奏云、123 网盘候选，任意一个成功即通过并检查真实直链展示。公共节点的样例与可用性随时可能变化；脚本失败不等于扩展或自建实例必然故障，可查看输出或切换到自己的实例测试。
- **本次验收（2026-12-27）**：`npm run typecheck` 0 错误；`npm test` 67/67 通过；`npm run test:e2e` 34/34 通过；`live-parser` 多次运行均至少 1 条样例成功（其中一次 3/3；最后一次因公共节点上游超时，仅联想乐云 1/3 成功）。123 网盘直链探测返回 403，属于其上游直链需要配套请求头的已知情形；蓝奏云、联想乐云直链探测为 206。`live-extension` 经公共节点在扩展界面解析联想乐云成功并展示直链。

## 已知限制

- 受浏览器安全模型限制，不能采集内置页；跨域 iframe 在无权限或沙箱限制下可能只得到部分结果，此时仍有网络层记录。
- CSSOM 只能读取同源样式表；跨域样式表中的未使用规则不在静态扫描范围内（已加载/应用的背景资源仍会进入网络或计算样式采集）。
- 外链脚本如未请求某个资源，拾链不会执行或反混淆脚本来猜测地址。
- 网盘直链有时效，过期后需重新解析；部分直链依赖解析器返回的请求头，浏览器直接下载可能失败（界面会提示）。
- 上游新出现/变更的镜像域名、登录风控、验证码与地区限制可能导致自动识别或解析失败；手动解析与更新自建镜像可缓解。
- 不提供上游专业版的付费网盘（百度、迅雷、天翼、移动云盘等）；自动识别列表以开源版为准。
- 直链解析服务返回的 `expiration` 以服务端/权威时间戳为准；若服务未返回时间戳，界面只显示上游的有效期文本，不做本地时区换算。

## 许可与致谢

- 本项目代码使用 MIT License，见 [`LICENSE`](LICENSE)。
- 直链解析能力来自 **[qaiu/netdisk-fast-download](https://github.com/qaiu/netdisk-fast-download)**（MIT License），感谢项目作者与贡献者。
- 图标与界面全部本地绘制/实现，无外部字体、图片、脚本或统计依赖。
