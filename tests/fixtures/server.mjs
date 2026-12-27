/** Local fixture site + deterministic mock of the netdisk-fast-download API.
 *  Used by tests/e2e.mjs. Not part of the packed extension. */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const assetDir = resolve(here, 'public', 'assets');

const svg = (label, bg, fg = '#F4EBD8') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">` +
  `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${bg}"/><stop offset="1" stop-color="#0B2B25"/></linearGradient></defs>` +
  `<rect width="640" height="400" rx="32" fill="url(#g)"/>` +
  `<circle cx="552" cy="72" r="110" fill="none" stroke="${fg}" stroke-opacity=".18" stroke-width="18"/>` +
  `<circle cx="552" cy="72" r="58" fill="none" stroke="${fg}" stroke-opacity=".2" stroke-width="14"/>` +
  `<text x="44" y="316" fill="${fg}" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="42" font-weight="700">${label}</text>` +
  `<text x="46" y="354" fill="${fg}" fill-opacity=".64" font-family="Cascadia Code, Consolas, monospace" font-size="20">SHILIAN / FIXTURE</text>` +
  `</svg>`;

const SVG_ASSETS = {
  'hero.svg': svg('主视觉 · hero', '#1F6E5B', '#FFE6BF'),
  'lazy.svg': svg('懒加载 · lazy', '#8A5A2B'),
  'wide.svg': svg('高分图 · srcset', '#3B4C86'),
  'poster.svg': svg('视频封面 · poster', '#6B2F40'),
  'css-bg.svg': svg('CSS 背景 · class', '#17615A'),
  'inline-rule.svg': svg('样式表 · inline-rule', '#805A20'),
  'inline-bg.svg': svg('内联样式 · style', '#455A7A'),
  'attr-bg.svg': svg('样式属性 · attr', '#5A3C7A'),
  'noscript.svg': svg('Noscript · fallback', '#5B4A36'),
  'template.svg': svg('Template · 模板', '#2D5960'),
  'shadow.svg': svg('Shadow DOM · 影子根', '#335C3D'),
  'dynamic.svg': svg('动态加载 · dynamic', '#273A6A'),
  'jsonld-thumb.svg': svg('JSON-LD · thumbnail', '#6A3B2E'),
  'config-hero.svg': svg('内联配置 · hero', '#3A365E'),
  'iframe.svg': svg('Iframe · 子框架', '#365A6B'),
  'favicon.svg': svg('拾', '#174D42'),
  'hover-bg.svg': svg('CSS :hover · 相对地址', '#7A4D1E'),
  'import-bg.svg': svg('@import · 相对地址', '#2D5F56'),
  'hover-extra.svg': svg('@import :hover · 相对地址', '#5D355C'),
};

const FIXTURE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>山野设计工作室 · 资源与资料分享</title>
  <link rel="icon" href="/assets/favicon.svg">
  <link rel="stylesheet" href="/assets/demo.css">
  <link rel="preload" as="image" href="/assets/hero.svg">
  <meta property="og:image" content="/assets/hero.svg">
  <script type="application/ld+json">
    {"@context":"https://schema.org","@type":"VideoObject","name":"拾链演示短片","contentUrl":"/assets/jsonld-video.mp4","thumbnailUrl":["/assets/jsonld-thumb.svg"]}
  </script>
  <script>window.__APP_CONFIG__ = { heroImage: "/assets/config-hero.svg", apiBase: "/api" };</script>
  <script src="/assets/app.js" defer></script>
  <style>
    .inline-banner { background-image: url('/assets/inline-rule.svg'); }
  </style>
</head>
<body>
  <header class="hero-band">
    <p class="eyebrow">FIELD NOTES · VOL. 07</p>
    <h1>山野设计工作室</h1>
    <p class="lede">一份关于品牌、影像与网页素材的开放资料页。下面的每一个素材，拾链都能替你找出来。</p>
  </header>
  <main class="page-grid">
    <section class="panel showcase">
      <h2>本页素材</h2>
      <div class="media-row">
        <figure>
          <img class="hero-img" src="/assets/hero.svg" alt="主视觉海报">
          <figcaption>主视觉海报</figcaption>
        </figure>
        <figure>
          <img data-src="/assets/lazy.svg" alt="懒加载插画" width="240" height="150">
          <figcaption>data-src 懒加载插画</figcaption>
        </figure>
      </div>
      <div class="poster">CSS 背景（外链样式表）</div>
      <div class="attr-banner" style="background-image:url('/assets/attr-bg.svg')">内联 style 背景</div>
      <div class="inline-banner">样式表规则背景</div>
      <picture>
        <source srcset="/assets/wide.svg 2x">
        <img src="/assets/hero.svg" alt="响应式图片" width="240" height="150">
      </picture>
      <video src="/assets/clip.mp4" poster="/assets/poster.svg" controls preload="metadata" width="320"></video>
      <audio src="/assets/song.mp3" controls preload="metadata"></audio>
      <noscript><img src="/assets/noscript.svg" alt="Noscript 回退图片"></noscript>
      <template><img src="/assets/template.svg" alt="模板里的图片"></template>
      <div id="shadow-mount"></div>
      <div id="dynamic-mount"></div>
      <iframe src="/fixture/frame.html" title="嵌入的资料卡" width="460" height="220"></iframe>
    </section>

    <aside class="panel shares">
      <h2>资料分享</h2>
      <article class="share-card">
        <a id="quark-share" href="https://pan.quark.cn/s/abc123def456" target="_blank" rel="noreferrer">夸克网盘 · 品牌设计素材</a>
        <p>提取码：Qk88</p>
      </article>
      <p class="share-line" id="plain-share">链接：https://www.123pan.com/s/iaKtVv-6OECd.html 提取码：DcGe</p>
      <article class="share-card">
        <a id="lanzou-share" href="https://wwsd.lanzoue.com/iLany1e9bbbi">蓝奏云 · 示例程序</a>
        <p>无需提取码，直接解析即可。</p>
      </article>
      <article class="share-card">
        <a id="lenovo-share" href="https://lecloud.lenovo.com/share/4DANWdRQsHHyiFB4a">联想乐云 · 示例文件</a>
      </article>
      <div class="share-card" data-link="https://pan.quark.cn/s/fromattr001?pwd=At01">属性里的分享链接（data-link）</div>
      <p><a id="not-share" href="https://example.com/s/not-a-netdisk">不是网盘分享的普通链接</a></p>
      <h3>打包下载</h3>
      <ul class="file-links">
        <li><a href="/assets/archive.zip" download>完整品牌资料包.zip</a></li>
        <li><a href="/assets/handbook.pdf" download>品牌手册.pdf</a></li>
        <li><a href="/assets/manifest.m3u8" download>演示流媒体.m3u8</a></li>
        <li><a href="/fixture/about.html">普通页面（不应作为资源）</a></li>
      </ul>
    </aside>
  </main>
  <p class="footer-note">SHILIAN FIELD FIXTURE · 所有链接仅用于本地测试</p>
</body>
</html>`;

const FRAME_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>嵌入资料卡</title>
<style>body{margin:0;padding:16px;background:#e9e2d3;font-family:Segoe UI,Microsoft YaHei,sans-serif;color:#173b32}img{border-radius:12px;width:180px;height:112px;object-fit:cover}strong{display:block;margin-bottom:8px}</style></head>
<body><strong>iframe 里的资料卡</strong><img src="/assets/iframe.svg" alt="iframe 内图片"><script>fetch('/api/frame').then(r=>r.json());</script></body></html>`;

const DEMO_CSS = `
@import url("./extra.css");
@font-face { font-family: "Fixture Serif"; src: url("/assets/demo.ttf") format("truetype"); font-display: swap; }
:root { --ink:#173b32; --paper:#f3eee3; --amber:#e4a64f; --line:#d8cfbe; }
* { box-sizing: border-box; }
body { margin:0; background:var(--paper); color:var(--ink); font-family:"Fixture Serif","Microsoft YaHei",serif; }
.hero-band { padding:46px 6vw 38px; background:radial-gradient(circle at 82% 10%, #2b7664 0, transparent 38%), #123c33; color:#f4ebd8; }
.eyebrow { margin:0 0 10px; letter-spacing:.18em; font:600 12px "Cascadia Code",Consolas,monospace; color:#f1b45e; }
h1 { margin:0 0 10px; font-size:42px; font-weight:500; letter-spacing:.02em; }
.lede { margin:0; max-width:680px; font-size:17px; line-height:1.7; color:#d9ceb9; }
.page-grid { display:grid; grid-template-columns:minmax(0,1.55fr) minmax(300px,1fr); gap:22px; padding:24px 6vw 36px; }
.panel { background:#fffdf8; border:1px solid var(--line); border-radius:20px; padding:22px; box-shadow:0 10px 30px rgba(27,51,45,.06); }
h2 { margin:0 0 16px; font-size:23px; font-weight:600; }
h3 { font-size:18px; margin:20px 0 8px; }
.media-row { display:flex; gap:14px; flex-wrap:wrap; margin-bottom:14px; }
figure { margin:0; width:240px; }
figure img { width:240px; height:150px; object-fit:cover; border-radius:12px; display:block; background:#e5ddcf; }
figcaption { font:12px "Segoe UI",sans-serif; color:#68756e; padding-top:6px; }
.poster,.attr-banner,.inline-banner { width:100%; height:88px; border-radius:12px; background-size:cover; background-position:center; display:flex; align-items:flex-end; padding:10px 14px; margin:10px 0; color:#fff; font:600 12px "Segoe UI",sans-serif; text-shadow:0 1px 3px rgba(0,0,0,.5); }
.poster { background-image:url('/assets/css-bg.svg'); }
.poster:hover { background-image:url('./hover-bg.svg'); }
.attr-banner { width:60%; height:66px; }
.inline-banner { width:40%; height:60px; }
video { display:block; width:320px; max-width:100%; border-radius:12px; margin:12px 0 6px; background:#0d2a24; }
audio { display:block; width:320px; max-width:100%; margin:8px 0 12px; }
iframe { border:1px solid var(--line); border-radius:14px; margin-top:8px; max-width:100%; }
.share-card { border:1px solid var(--line); border-radius:14px; padding:14px 16px; margin-bottom:12px; background:#fbf7ef; }
.share-card a { color:#0f5a4c; font-weight:600; text-decoration:none; }
.share-card p { margin:7px 0 0; font:13px "Segoe UI",sans-serif; color:#7a6650; }
.share-line { font:14px/1.65 "Cascadia Code",Consolas,monospace; color:#4f4134; word-break:break-all; }
.file-links { margin:0; padding-left:18px; font:14px/1.9 "Segoe UI",sans-serif; }
.file-links a { color:#0f5a4c; }
.footer-note { text-align:center; padding:0 0 32px; font:11px "Cascadia Code",Consolas,monospace; letter-spacing:.12em; color:#8f8779; }
#shadow-mount { margin-top:10px; }
.shadow-card { display:flex; align-items:center; gap:12px; padding:10px; border:1px dashed #c8b99f; border-radius:12px; font:13px "Segoe UI",sans-serif; color:#52645d; }
.shadow-card img { width:120px; height:75px; border-radius:8px; object-fit:cover; }
@media (max-width: 900px) { .page-grid { grid-template-columns:1fr; } }
`;

const EXTRA_CSS = `
/* Served from /assets/extra.css. Relative URLs here are relative to this stylesheet, not the page. */
.extra-only-bg { background-image:url('./import-bg.svg'); }
.extra-hover-bg:hover { background-image:url('./hover-extra.svg'); }
`;

const APP_JS = `
(async function () {
  try {
    const data = await fetch('/api/items').then((r) => r.json());
    const mount = document.getElementById('dynamic-mount');
    const img = document.createElement('img');
    img.src = '/assets/dynamic.svg';
    img.alt = '动态加载图片';
    img.width = 200; img.height = 125;
    img.style.cssText = 'border-radius:12px;margin-top:12px;display:block';
    mount.appendChild(img);

    const host = document.createElement('div');
    host.id = 'shadow-host';
    document.getElementById('shadow-mount').appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<div class="shadow-card"><img src="/assets/shadow.svg" alt="Shadow DOM 插画"><span>开放影子根里的图片，共 ' + (data.items || []).length + ' 项资料</span></div>';
    window.__fixtureReady = true;
  } catch (error) {
    window.__fixtureError = String(error);
  }
})();
`;

const DIRECT_DEMO_BYTES = Buffer.from('SHILIAN MOCK DIRECT DOWNLOAD\n'.repeat(600), 'utf8');
const MINIMAL_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 51>>stream\nBT /F1 18 Tf 24 80 Td (Shilian acceptance report) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\nxref\n0 6\n0000000000 65535 f \ntrailer<</Size 6/Root 1 0 R>>\nstartxref\n0\n%%EOF\n',
  'utf8',
);

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(payload);
}

function successSingle({ directLink, fileName, size, sizeStr, shareKey, extra = {} }) {
  return {
    code: 200,
    msg: 'success',
    success: true,
    count: 0,
    data: {
      shareKey,
      directLink,
      cacheHit: false,
      expires: '2099-01-01 00:00:00',
      expiration: Date.now() + 60 * 60 * 1000,
      fileInfo: { fileName, size, sizeStr: sizeStr || null },
      otherParam: {},
      ...extra,
    },
    timestamp: Date.now(),
  };
}

function serveRange(req, res, buffer, contentType) {
  const range = req.headers.range;
  if (range) {
    const match = /bytes=(\d*)-(\d*)/.exec(range);
    const start = match && match[1] ? Number(match[1]) : 0;
    const end = match && match[2] ? Math.min(Number(match[2]), buffer.length - 1) : buffer.length - 1;
    if (start > end || start >= buffer.length) {
      res.writeHead(416, { 'Content-Range': `bytes */${buffer.length}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': contentType,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${buffer.length}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(buffer.subarray(start, end + 1));
    return;
  }
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': buffer.length,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(buffer);
}

export async function startFixtureServer(port = 0) {
  const requests = [];

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const origin = `http://${req.headers.host || '127.0.0.1'}`;
      const record = {
        method: req.method,
        path: url.pathname + url.search,
        referer: req.headers.referer || '',
        at: Date.now(),
      };
      requests.push(record);

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
        });
        res.end();
        return;
      }

      if (url.pathname === '/' || url.pathname === '/fixture/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(FIXTURE_HTML);
        return;
      }
      if (url.pathname === '/fixture/frame.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(FRAME_HTML);
        return;
      }
      if (url.pathname === '/fixture/about.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><meta charset="utf-8"><title>关于我们</title><h1>普通页面</h1>');
        return;
      }
      if (url.pathname === '/assets/demo.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(DEMO_CSS);
        return;
      }
      if (url.pathname === '/assets/extra.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(EXTRA_CSS);
        return;
      }
      if (url.pathname === '/assets/app.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(APP_JS);
        return;
      }
      const svgName = url.pathname.startsWith('/assets/') ? url.pathname.slice('/assets/'.length) : '';
      if (svgName && Object.prototype.hasOwnProperty.call(SVG_ASSETS, svgName)) {
        const body = SVG_ASSETS[svgName];
        res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
        res.end(body);
        return;
      }
      if (url.pathname === '/assets/manifest.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8' });
        res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n/assets/segment-001.m4s\n#EXT-X-ENDLIST\n');
        return;
      }
      if (url.pathname === '/assets/archive.zip') {
        const body = Buffer.from('PK\u0005\u0006' + '\0'.repeat(18), 'binary');
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': body.length });
        res.end(body);
        return;
      }
      if (url.pathname === '/assets/handbook.pdf') {
        serveRange(req, res, MINIMAL_PDF, 'application/pdf');
        return;
      }
      if (url.pathname === '/assets/clip.mp4') {
        serveRange(req, res, await readFile(resolve(assetDir, 'clip.mp4')), 'video/mp4');
        return;
      }
      if (url.pathname === '/assets/song.mp3') {
        serveRange(req, res, await readFile(resolve(assetDir, 'song.mp3')), 'audio/mpeg');
        return;
      }
      if (url.pathname === '/assets/demo.ttf') {
        serveRange(req, res, await readFile(resolve(assetDir, 'demo.ttf')), 'font/ttf');
        return;
      }
      if (url.pathname === '/api/items') {
        sendJson(res, 200, { items: [{ id: 1, name: '山野品牌手册' }, { id: 2, name: '主视觉源文件' }], servedAt: Date.now() });
        return;
      }
      if (url.pathname === '/api/frame') {
        sendJson(res, 200, { ok: true, frame: '资料卡' });
        return;
      }

      // ---------- Mock netdisk-fast-download API ----------
      if (url.pathname === '/v2/statisticsInfo') {
        sendJson(res, 200, {
          code: 200,
          msg: 'success',
          success: true,
          data: { parserTotal: 1024, cacheTotal: 2048, total: 3072 },
          timestamp: Date.now(),
        });
        return;
      }
      if (url.pathname === '/json/parser') {
        const share = url.searchParams.get('url') || '';
        const pwd = url.searchParams.get('pwd') || '';
        if (share.includes('pan.quark.cn/s/abc123def456')) {
          if (pwd === 'Qk88') {
            sendJson(res, 200, successSingle({
              directLink: `${origin}/files/direct-demo.bin?token=MOCK_QUARK`,
              fileName: '设计素材合集.zip',
              size: 12345678,
              sizeStr: '11.8 MB',
              shareKey: 'qk:abc123def456',
            }));
          } else {
            sendJson(res, 500, { code: 500, msg: '夸克网盘-qk: 提取码错误，请检查后重试', success: false, data: null });
          }
          return;
        }
        if (share.includes('pan.quark.cn/s/fromattr001')) {
          sendJson(res, 200, successSingle({
            directLink: `${origin}/files/direct-demo.bin?token=ATTR`,
            fileName: '来自属性的素材.fig',
            size: 524288,
            sizeStr: '512 KB',
            shareKey: 'qk:fromattr001',
          }));
          return;
        }
        if (share.includes('pan.quark.cn/s/manualtest')) {
          sendJson(res, 200, successSingle({
            directLink: `${origin}/files/direct-demo.bin?token=MANUAL`,
            fileName: '手动解析示例.pdf',
            size: 88064,
            sizeStr: '86 KB',
            shareKey: 'qk:manualtest',
          }));
          return;
        }
        if (share.includes('123pan.com')) {
          sendJson(res, 500, { code: 500, msg: '123网盘-ye: 分享的是文件夹，请使用文件列表接口', success: false, data: null });
          return;
        }
        if (share.includes('lanzoue.com')) {
          sendJson(res, 200, successSingle({
            directLink: `${origin}/files/direct-demo.bin?token=MOCK_LANZOU`,
            fileName: '蓝奏示例程序.zip',
            size: 7340032,
            sizeStr: '7.0 MB',
            shareKey: 'lz:iLany1e9bbbi',
          }));
          return;
        }
        if (share.includes('lecloud.lenovo.com')) {
          sendJson(res, 200, successSingle({
            directLink: `${origin}/files/direct-demo.bin?token=MOCK_LENOVO`,
            fileName: '联想示例文件.zip',
            size: 1048576,
            sizeStr: '1.0 MB',
            shareKey: 'le:4DANWdRQsHHyiFB4a',
          }));
          return;
        }
        if (share.includes('forbidden-login')) {
          sendJson(res, 500, { code: 500, msg: '该分享需要登录后下载，请配置 auths.qk.cookie（HTTP 5112）', success: false, data: null });
          return;
        }
        sendJson(res, 404, { code: 404, msg: '未找到解析器，请确认链接格式', success: false, data: null });
        return;
      }
      if (url.pathname === '/v2/getFileList') {
        const share = url.searchParams.get('url') || '';
        if (share.includes('123pan.com')) {
          sendJson(res, 200, {
            code: 200,
            msg: 'success',
            success: true,
            data: [
              { fileName: '验收报告.pdf', fileId: '1', size: 34816, sizeStr: '34 KB', fileType: 'pdf', parserUrl: `${origin}/v2/redirectUrl/ye/MOCK_REPORT` },
              { fileName: '演示视频.mp4', fileId: '2', size: 12390, sizeStr: '12 KB', fileType: 'mp4', parserUrl: `${origin}/v2/redirectUrl/ye/MOCK_VIDEO` },
              { fileName: '子目录 · 更多资料', fileId: '3', size: 0, sizeStr: '目录', fileType: 'folder', parserUrl: `${origin}/v2/getFileList?url=${encodeURIComponent(share)}&dirId=mock-dir&stoken=mock` },
            ],
            timestamp: Date.now(),
          });
          return;
        }
        sendJson(res, 500, { code: 500, msg: '该分享不是文件夹', success: false, data: null });
        return;
      }
      if (url.pathname === '/v2/getFileDownInfo/ye/MOCK_REPORT') {
        sendJson(res, 200, {
          code: 200,
          msg: 'success',
          success: true,
          data: {
            downloadUrl: `${origin}/files/acceptance-report.pdf?token=MOCK_REPORT`,
            fileName: '验收报告.pdf',
            needDownloader: false,
            downloadHeaders: {},
          },
        });
        return;
      }
      if (url.pathname === '/v2/getFileDownInfo/ye/MOCK_VIDEO') {
        sendJson(res, 200, {
          code: 200,
          msg: 'success',
          success: true,
          data: {
            downloadUrl: `${origin}/assets/clip.mp4?token=MOCK_VIDEO`,
            fileName: '演示视频.mp4',
            needDownloader: false,
            downloadHeaders: { 'X-Mock-Header': 'must-not-be-stored' },
          },
        });
        return;
      }
      if (url.pathname === '/files/direct-demo.bin') {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': DIRECT_DEMO_BYTES.length,
          'Content-Disposition': 'attachment; filename="shilian-mock-download.bin"',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(DIRECT_DEMO_BYTES);
        return;
      }
      if (url.pathname === '/files/acceptance-report.pdf') {
        serveRange(req, res, MINIMAL_PDF, 'application/pdf');
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Fixture server error: ' + (error instanceof Error ? error.message : String(error)));
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', resolveListen);
  });
  const actualPort = server.address().port;
  const origin = `http://127.0.0.1:${actualPort}`;
  return {
    server,
    port: actualPort,
    origin,
    url: `${origin}/fixture/index.html`,
    requests,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const port = Number(process.env.FIXTURE_PORT || 8877);
  const fixture = await startFixtureServer(port);
  console.log(`Fixture site: ${fixture.url}`);
  console.log(`Mock parser origin: ${fixture.origin}`);
  console.log('Press Ctrl+C to stop.');
  process.on('SIGINT', async () => {
    await fixture.close();
    process.exit(0);
  });
}
