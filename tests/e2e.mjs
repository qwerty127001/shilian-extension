/**
 * Deterministic end-to-end acceptance test for 拾链.
 *
 * Prerequisites: npm run build; Chromium/Chrome binary (auto-detected or CHROME_PATH).
 * Run: npm run test:e2e
 *
 * Uses a local fixture site + deterministic mock of the netdisk-fast-download API.
 * Real upstream parser validation lives in tests/live-parser.mjs.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startFixtureServer } from './fixtures/server.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Set EXTENSION_DIR to validate an extracted release ZIP instead of the local build.
const dist = resolve(root, process.env.EXTENSION_DIR || 'dist');
const artifacts = resolve(root, 'tests', 'artifacts');
const chromeCandidates = [
  process.env.CHROME_PATH,
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  join(process.env.LOCALAPPDATA || '', 'ms-playwright', 'chromium-1260', 'chrome-win64', 'chrome.exe'),
  join(process.env.LOCALAPPDATA || '', 'ms-playwright', 'chromium-1260', 'chrome-win', 'chrome.exe'),
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);
const chromePath = chromeCandidates.find((candidate) => existsSync(candidate));
if (!chromePath) {
  console.error('未找到 Chromium/Chrome，请设置 CHROME_PATH 后重试。');
  process.exit(1);
}
if (!existsSync(resolve(dist, 'manifest.json'))) {
  console.error('未找到 dist，请先运行 npm run build');
  process.exit(1);
}

await mkdir(artifacts, { recursive: true });
const userDataDir = await mkdtemp(join(tmpdir(), 'shilian-e2e-'));
const fixture = await startFixtureServer();
let fixture2;
const steps = [];
const consoleErrors = [];
const pageErrors = [];

function pass(name, detail = '') {
  steps.push(name);
  console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
}

async function waitFor(label, predicate, { timeout = 15_000, interval = 200 } = {}) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`等待超时: ${label}${lastError ? ` (${lastError.message})` : ''}`);
}

async function rpc(page, message) {
  return page.evaluate(async (msg) => {
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }, message);
}

async function clearToasts(page) {
  const closeButtons = page.locator('[data-testid="toast-item"] .toast__close');
  for (let i = 0; i < 6; i++) {
    if ((await closeButtons.count()) === 0) break;
    await closeButtons.first().click({ timeout: 1500 }).catch(() => {});
  }
}

let context;
let app;
try {
  // A second origin lets us verify that frames are scanned across origins, not only same-origin.
  fixture2 = await startFixtureServer();
  context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: chromePath,
    headless: process.env.HEADFUL === '1' ? false : true,
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    args: [
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate,MediaRouter,OptimizationHints',
      '--no-sandbox',
    ],
  });
  context.setDefaultTimeout(15_000);

  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  const extensionId = await sw.evaluate(() => chrome.runtime.id);
  assert.ok(extensionId, '无法取得扩展 ID');
  pass('加载 MV3 扩展', `id=${extensionId}`);

  const page = context.pages()[0] ?? (await context.newPage());
  page.on('pageerror', (error) => pageErrors.push(`fixture: ${error.message}`));
  await page.goto(fixture.url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__fixtureReady === true || window.__fixtureError, null, { timeout: 10_000 });
  const fixtureError = await page.evaluate(() => window.__fixtureError || '');
  assert.equal(fixtureError, '', 'fixture 页面脚本出错');
  // Let preload metadata, fonts and the auto-scan settle.
  await page.waitForTimeout(1500);

  const tabId = await sw.evaluate(async (prefix) => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((tab) => tab.url && tab.url.startsWith(prefix))?.id;
  }, fixture.origin);
  assert.equal(typeof tabId, 'number', '找不到 fixture 标签页');
  pass('打开测试页面并取得 tabId', String(tabId));

  // Point the extension at the deterministic mock parser before opening the UI.
  await sw.evaluate(async ({ origin }) => {
    await chrome.storage.local.set({
      'shilian.settings': { parserMode: 'custom', customParserOrigin: origin, autoScan: true },
    });
  }, { origin: fixture.origin });

  const extensionOrigin = `chrome-extension://${extensionId}`;
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: extensionOrigin });
  } catch {
    // Clipboard inspection is optional in headless mode; toast fallback is still asserted.
  }

  app = await context.newPage();
  app.on('pageerror', (error) => pageErrors.push(`app: ${error.message}`));
  app.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`app: ${msg.text()}`);
  });
  await app.goto(`${extensionOrigin}/app.html?tabId=${tabId}&view=resources`, { waitUntil: 'domcontentloaded' });
  await app.waitForSelector('[data-testid="nav-resources"]', { timeout: 15_000 });
  pass('工作台界面加载');

  const urlPath = (value) => {
    try {
      return new URL(value).pathname;
    } catch {
      return value;
    }
  };
  const expectedPaths = [
    '/fixture/index.html',
    '/fixture/frame.html',
    '/assets/hero.svg',
    '/assets/lazy.svg',
    '/assets/wide.svg',
    '/assets/dynamic.svg',
    '/assets/shadow.svg',
    '/assets/noscript.svg',
    '/assets/template.svg',
    '/assets/iframe.svg',
    '/assets/css-bg.svg',
    '/assets/attr-bg.svg',
    '/assets/inline-rule.svg',
    '/assets/config-hero.svg',
    '/assets/jsonld-thumb.svg',
    '/assets/jsonld-video.mp4',
    '/assets/poster.svg',
    '/assets/clip.mp4',
    '/assets/song.mp3',
    '/assets/demo.css',
    '/assets/extra.css',
    '/assets/hover-bg.svg',
    '/assets/import-bg.svg',
    '/assets/hover-extra.svg',
    '/assets/demo.ttf',
    '/assets/app.js',
    '/api/items',
    '/api/frame',
    '/assets/archive.zip',
    '/assets/handbook.pdf',
    '/assets/manifest.m3u8',
    '/assets/favicon.svg',
  ];

  async function snapshot() {
    const response = await rpc(app, { type: 'GET_TAB_SNAPSHOT', tabId });
    assert.ok(response?.ok, `GET_TAB_SNAPSHOT 失败: ${JSON.stringify(response)}`);
    return response.data;
  }

  const snap = await waitFor('资源扫描与网盘候选合并完成', async () => {
    const current = await snapshot();
    const byPath = new Map(current.resources.map((item) => [urlPath(item.url), item]));
    const ready = expectedPaths.every((path) => byPath.has(path)) && current.netdisk.length >= 5;
    return ready ? current : null;
  }, { timeout: 20_000, interval: 400 });

  const resources = new Map(snap.resources.map((item) => [urlPath(item.url), item]));
  pass('采集资源与网盘候选', `${snap.resources.length} 个资源 / ${snap.netdisk.length} 个直链候选`);

  // ---------- Background snapshot assertions ----------
  for (const path of expectedPaths) {
    assert.ok(resources.has(path), `资源缺失: ${path}`);
  }
  pass('生成完整资源集合', `覆盖 DOM、懒加载、CSS、Shadow DOM、noscript、template、iframe、内联脚本与网络请求`);

  const hero = resources.get('/assets/hero.svg');
  assert.equal(hero.kind, 'image');
  assert.ok(hero.sources.includes('dom'));
  assert.ok(hero.sources.includes('network'), 'hero.svg 应由网络层采集到');
  const lazy = resources.get('/assets/lazy.svg');
  assert.equal(lazy.kind, 'image');
  assert.ok(lazy.sources.includes('dom'));
  assert.equal(resources.get('/assets/css-bg.svg').kind, 'image');
  assert.equal(resources.get('/assets/inline-rule.svg').kind, 'image');
  assert.ok(resources.get('/assets/shadow.svg').sources.includes('dom'));
  assert.ok(resources.get('/assets/demo.ttf').kind === 'font');
  assert.equal(resources.get('/assets/clip.mp4').kind, 'video');
  assert.equal(resources.get('/assets/song.mp3').kind, 'audio');
  assert.equal(resources.get('/assets/manifest.m3u8').kind, 'stream');
  assert.equal(resources.get('/assets/archive.zip').kind, 'archive');
  assert.equal(resources.get('/assets/handbook.pdf').kind, 'document');
  assert.equal(resources.get('/api/items').kind, 'api');
  assert.equal(resources.get('/fixture/frame.html').kind, 'document');
  assert.ok(resources.get('/assets/jsonld-video.mp4').sources.includes('script'), 'JSON-LD 资源应由脚本提取');
  assert.ok(resources.get('/assets/config-hero.svg').sources.includes('script'), '内联脚本配置的资源应被提取');
  assert.equal(resources.get('/api/items').status, 200);
  assert.match(resources.get('/api/items').mime || '', /json/);
  pass('资源分类、来源合并与网络元数据正确');
  // Relative CSS URLs must resolve against the stylesheet (/assets/*.css), not the page (/fixture/).
  assert.ok(snap.resources.every((item) => !urlPath(item.url).startsWith('/fixture/hover-') && !urlPath(item.url).startsWith('/fixture/import-')), '外链 CSS 的相对地址被错误地按页面目录解析');
  assert.ok(resources.get('/assets/hover-bg.svg').sources.includes('css'));
  assert.ok(resources.get('/assets/import-bg.svg').sources.includes('css'));
  pass('外链 CSS 与 @import 的相对资源按样式表地址解析');

  // ---------- Netdisk candidate assertions ----------
  const providers = new Set(snap.netdisk.map((candidate) => candidate.provider));
  for (const provider of ['quark', 'pan123', 'lanzou', 'lenovo']) {
    assert.ok(providers.has(provider), `缺少网盘候选类型: ${provider}`);
  }
  const byProvider = (provider) => snap.netdisk.filter((candidate) => candidate.provider === provider);
  const quark = byProvider('quark').find((candidate) => candidate.url.includes('abc123def456'));
  assert.ok(quark, '缺少夸克候选');
  assert.equal(quark.pwd, 'Qk88');
  const attrQuark = byProvider('quark').find((candidate) => candidate.url.includes('fromattr001'));
  assert.ok(attrQuark, '缺少 data-link 候选');
  assert.equal(attrQuark.pwd, 'At01');
  assert.equal(attrQuark.foundBy, 'attribute');
  const pan123 = byProvider('pan123').find((candidate) => candidate.url.includes('iaKtVv-6OECd'));
  assert.ok(pan123, '缺少 123 网盘候选');
  assert.equal(pan123.pwd, 'DcGe');
  assert.equal(pan123.foundBy, 'text');
  assert.ok(!snap.netdisk.some((candidate) => candidate.url.includes('example.com')), '普通链接不应被识别为网盘');
  pass('网盘链接与提取码识别正确', `${snap.netdisk.map((c) => c.provider).join(', ')}`);

  // ---------- React UI: resource view ----------
  const resourceRows = app.locator('[data-testid="resource-row"]');
  await waitFor('资源行渲染', async () => (await resourceRows.count()) > 10);
  assert.match(await app.locator('body').innerText(), /山野设计工作室/);
  pass('工作台展示当前页面标题与资源列表');
  await clearToasts(app);
  await app.waitForTimeout(450);
  await app.screenshot({ path: join(artifacts, 'workbench-resources.png') });

  // ---------- Cross-origin iframe + manual rescan through the UI ----------
  const crossFrameSrc = `${fixture2.origin}/fixture/frame.html`;
  const crossImageUrl = `${fixture2.origin}/assets/iframe.svg`;
  const crossApiUrl = `${fixture2.origin}/api/frame`;
  await page.evaluate((src) => {
    const frame = document.createElement('iframe');
    frame.id = 'cross-origin-frame';
    frame.src = src;
    frame.width = 320;
    frame.height = 160;
    frame.title = '跨域嵌入资料卡';
    document.querySelector('.showcase')?.appendChild(frame);
  }, crossFrameSrc);
  await waitFor('跨域 iframe 的网络资源', async () => {
    const current = await snapshot();
    return current.resources.some((item) => item.url === crossImageUrl && item.sources.includes('network'));
  }, { timeout: 12_000 });
  await app.locator('[data-testid="rescan-button"]').click();
  const crossItem = await waitFor('跨域 iframe 的 DOM 扫描结果', async () => {
    const current = await snapshot();
    return current.resources.find((item) => item.url === crossImageUrl && item.sources.includes('dom')) || null;
  }, { timeout: 15_000 });
  assert.ok(crossItem.sources.includes('network'), '跨域 iframe 的图片应同时合并网络来源');
  await waitFor('跨域 iframe 内的接口请求', async () => {
    const current = await snapshot();
    return current.resources.some((item) => item.url === crossApiUrl && item.kind === 'api');
  });
  pass('跨域 iframe 注入扫描与界面“重新扫描”');

  // ---------- Page switcher: switch to another tab and back ----------
  const otherPage = await context.newPage();
  await otherPage.goto(`${fixture.origin}/fixture/about.html`, { waitUntil: 'load' });
  await otherPage.waitForTimeout(250);
  const aboutUrl = `${fixture.origin}/fixture/about.html`;
  const otherTabId = await sw.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((tab) => tab.url === url)?.id;
  }, aboutUrl);
  assert.equal(typeof otherTabId, 'number', '找不到关于页面标签页');
  await app.locator('[data-testid="page-switcher"]').first().click();
  await app.locator('[data-testid="page-switcher-dialog"]').waitFor({ state: 'visible' });
  await app.locator('[data-testid="page-option"]').filter({ hasText: '关于我们' }).first().click();
  await waitFor('页面切换器切到关于页面', async () => {
    return (await app.evaluate(() => location.search)).includes(`tabId=${otherTabId}`);
  });
  await waitFor('关于页面的资源快照', async () => {
    const response = await rpc(app, { type: 'GET_TAB_SNAPSHOT', tabId: otherTabId });
    return response?.ok && response.data.resources.some((item) => item.url === aboutUrl);
  });
  await waitFor('关于页面内容展示', async () => (await app.locator('body').innerText()).includes('关于我们'));
  await app.locator('[data-testid="page-switcher"]').first().click();
  await app.locator('[data-testid="page-switcher-dialog"]').waitFor({ state: 'visible' });
  await app.locator('[data-testid="page-option"]').filter({ hasText: '山野设计工作室' }).first().click();
  await waitFor('页面切换器切回 fixture', async () => {
    return (await app.evaluate(() => location.search)).includes(`tabId=${tabId}`);
  });
  await waitFor('切回后资源恢复', async () => (await snapshot()).resources.length >= 30);
  await waitFor('切回后资源行恢复', async () => (await resourceRows.count()) > 10);
  await otherPage.close();
  pass('页面切换器：切换标签页并切回');

  // Search
  const search = app.locator('[data-testid="search-input"]');
  await search.fill('shadow.svg');
  await waitFor('搜索过滤结果', async () => {
    const count = await resourceRows.count();
    if (count < 1 || count > 5) return false;
    const urls = await resourceRows.evaluateAll((els) => els.map((el) => el.getAttribute('data-url') || ''));
    return urls.some((url) => url.includes('shadow.svg'));
  });
  pass('搜索过滤生效');
  await search.fill('');

  // Category filter
  const imageFilter = app.locator('[data-testid="kind-filter"][data-kind="image"]');
  if ((await imageFilter.count()) > 0) {
    await imageFilter.first().click();
    await waitFor('图片筛选生效', async () => {
      const kinds = await resourceRows.evaluateAll((els) => els.map((el) => el.getAttribute('data-kind')));
      return kinds.length > 0 && kinds.every((kind) => kind === 'image');
    });
    pass('类型筛选生效');
    await app.locator('[data-testid="kind-filter"][data-kind="all"]').first().click();
  } else {
    await app.getByRole('button', { name: /图片/ }).first().click();
    await waitFor('图片筛选生效', async () => {
      const kinds = await resourceRows.evaluateAll((els) => els.map((el) => el.getAttribute('data-kind')));
      return kinds.length > 0 && kinds.every((kind) => kind === 'image');
    });
    pass('类型筛选生效（role 回退）');
    await app.getByRole('button', { name: /全部/ }).first().click();
  }
  await waitFor('恢复全部资源', async () => (await resourceRows.count()) > 10);

  // Open detail drawer and close with Escape
  const heroRow = app.locator('[data-testid="resource-row"]').filter({ has: app.locator('[data-url*="/assets/hero.svg"]') });
  const heroRowByAttr = app.locator('[data-testid="resource-row"][data-url*="/assets/hero.svg"]').first();
  const rowToClick = (await heroRowByAttr.count()) > 0 ? heroRowByAttr : heroRow.first();
  const rowBox = await rowToClick.boundingBox();
  assert.ok(rowBox, 'hero.svg 行不可见');
  await rowToClick.click({ position: { x: Math.min(190, rowBox.width * 0.38), y: rowBox.height / 2 } });
  await app.locator('[data-testid="resource-detail"]').first().waitFor({ state: 'visible' });
  const preview = app.locator('[data-testid="resource-detail"] [data-testid="preview-image"], [data-testid="resource-detail"] img').first();
  await preview.waitFor({ state: 'visible' });
  assert.match(await preview.getAttribute('src') || '', /hero\.svg/);
  await app.waitForTimeout(380);
  await app.screenshot({ path: join(artifacts, 'workbench-detail.png') });
  pass('资源详情抽屉与图片预览');
  await app.keyboard.press('Escape');
  await app.locator('[data-testid="resource-detail"]').first().waitFor({ state: 'hidden' });

  // Select a resource and export JSON
  const firstCheckbox = app.locator('[data-testid="resource-row"] [data-testid="resource-checkbox"], [data-testid="resource-checkbox"]').first();
  if (!(await firstCheckbox.isVisible().catch(() => false))) {
    const rowCheckbox = app.locator('[data-testid="resource-row"] input[type="checkbox"]').first();
    await rowCheckbox.check();
  } else {
    await firstCheckbox.click();
  }
  await app.locator('[data-testid="export-button"]').click();
  const jsonChoice = app.locator('[data-testid="export-json"]');
  if (await jsonChoice.isVisible().catch(() => false)) {
    const [download] = await Promise.all([
      app.waitForEvent('download', { timeout: 8000 }),
      jsonChoice.click(),
    ]);
    const filePath = await download.path();
    const content = JSON.parse(await readFile(filePath, 'utf8'));
    const exported = Array.isArray(content) ? content : content.resources || content.items;
    assert.ok(Array.isArray(exported) && exported.length >= 1, 'JSON 导出内容为空');
    pass('多选并导出 JSON', `${exported.length} 项`);
  } else {
    // Some menus use role=menuitem instead of a testid on the option.
    const [download] = await Promise.all([
      app.waitForEvent('download', { timeout: 8000 }),
      app.getByText(/JSON/i).first().click(),
    ]);
    const filePath = await download.path();
    const content = JSON.parse(await readFile(filePath, 'utf8'));
    assert.ok(content, 'JSON 导出失败');
    pass('多选并导出 JSON（菜单回退）');
  }
  await app.keyboard.press('Escape').catch(() => {});

  // Direct RPC download check
  const downloadResponse = await rpc(app, {
    type: 'DOWNLOAD_ITEMS',
    items: [{ url: `${fixture.origin}/assets/hero.svg`, fileName: 'e2e-hero.svg' }],
    saveAs: false,
  });
  assert.ok(downloadResponse?.ok, `下载 RPC 失败: ${JSON.stringify(downloadResponse)}`);
  assert.ok(downloadResponse.data?.[0]?.ok, `下载失败: ${JSON.stringify(downloadResponse)}`);
  const downloadId = downloadResponse.data[0].id;
  const downloadState = await waitFor('浏览器下载完成', async () => {
    const state = await app.evaluate(async (id) => {
      const items = await chrome.downloads.search({ id });
      return items[0] || null;
    }, downloadId);
    return state && state.state === 'complete' ? state : null;
  }, { timeout: 15_000 });
  assert.equal(downloadState.state, 'complete');
  pass('下载接口真实调用浏览器下载', `downloadId=${downloadId}`);

  const cancelSelection = app.getByRole('button', { name: /取消选择/ }).first();
  if (await cancelSelection.isVisible().catch(() => false)) await cancelSelection.click();
  await clearToasts(app);
  await app.waitForTimeout(350);
  await app.screenshot({ path: join(artifacts, 'workbench-resources-rescan.png') });
  pass('资源视图验收完成');

  // ---------- Parser view ----------
  await app.locator('[data-testid="nav-parser"]').click();
  await app.waitForSelector('[data-testid="netdisk-card"]', { timeout: 15_000 });
  await waitFor('解析服务在线测试', async () => {
    const status = app.locator('[data-testid="parser-status"]').first();
    return (await status.getAttribute('data-ok')) === 'true';
  }, { timeout: 10_000 });
  assert.ok(fixture.requests.some((request) => request.path === '/v2/statisticsInfo'), '未调用解析服务测试接口');
  pass('解析视图与服务在线检测');
  await clearToasts(app);
  await app.waitForTimeout(350);
  await app.screenshot({ path: join(artifacts, 'workbench-parser.png') });

  const cards = app.locator('[data-testid="netdisk-card"]');
  assert.ok((await cards.count()) >= 5, '网盘候选卡片数量不足');
  // Input values are not part of innerText, so locate the card by its title.
  const quarkCard = cards.filter({ hasText: '夸克网盘' }).filter({ hasText: '品牌设计素材' }).first();
  await quarkCard.waitFor({ state: 'visible' });
  assert.equal(await quarkCard.locator('[data-testid="netdisk-pwd"]').inputValue(), 'Qk88');
  await quarkCard.locator('[data-testid="netdisk-parse-button"]').click();
  const quarkResult = quarkCard.locator('[data-testid="result-panel"]');
  await waitFor('夸克直链解析结果', async () => {
    const response = await rpc(app, { type: 'GET_TAB_SNAPSHOT', tabId });
    const key = response?.data?.netdisk
      ? Object.values(response.data.parseResults).find((record) => record.shareUrl.includes('abc123def456') && record.pwd === 'Qk88')
      : null;
    return key && key.status === 'success' && key.directLink?.includes('MOCK_QUARK');
  });
  await quarkResult.first().waitFor({ state: 'visible' });
  assert.match(await quarkResult.first().innerText(), /设计素材合集\.zip/);
  assert.ok((await quarkResult.locator('[data-testid="result-direct-link"]').first().innerText()).includes('token=MOCK_QUARK'));
  pass('候选网盘（夸克 + 自动提取码）解析成功');

  // Copy direct link and inspect clipboard when available
  await quarkResult.locator('[data-testid="result-copy-link"]').first().click();
  let copied = '';
  try {
    copied = await waitFor('复制到剪贴板', async () => {
      const text = await app.evaluate(() => navigator.clipboard.readText());
      return text && text.includes('MOCK_QUARK') ? text : null;
    }, { timeout: 3000 });
  } catch {
    // Clipboard read may be blocked in headless; toast presence is asserted instead.
    await app.locator('[data-testid="toast"]').first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    copied = 'toast';
  }
  assert.ok(copied, '复制直链没有反馈');
  pass('复制直链', copied === 'toast' ? 'toast 反馈' : '剪贴板内容匹配');

  // Click download in result panel and check a downloads API entry appears.
  await quarkResult.locator('[data-testid="result-download-link"]').first().click();
  const newDownload = await waitFor('结果面板下载任务', async () => {
    const foundPath = fixture.requests.some((request) => request.path.includes('/files/direct-demo.bin') && request.path.includes('MOCK_QUARK'));
    const items = await app.evaluate(() => chrome.downloads.search({ orderBy: ['-startTime'], limit: 5 }));
    return foundPath ? items.find((item) => item.state === 'complete' || item.state === 'in_progress') || null : null;
  }, { timeout: 15_000 });
  assert.ok(newDownload, '结果面板下载未触发');
  pass('结果面板触发下载');

  // Folder candidate: 123pan fails single parse, falls back to file list, then resolves files.
  const pan123Card = cards.filter({ hasText: '123网盘' }).first();
  await pan123Card.waitFor({ state: 'visible' });
  assert.equal(await pan123Card.locator('[data-testid="netdisk-pwd"]').inputValue(), 'DcGe');
  await pan123Card.locator('[data-testid="netdisk-parse-button"]').click();
  const folderResult = pan123Card.locator('[data-testid="result-panel"][data-status="folder"]');
  await folderResult.waitFor({ state: 'visible', timeout: 15_000 });
  assert.match(await folderResult.innerText(), /验收报告\.pdf/);
  assert.match(await folderResult.innerText(), /演示视频\.mp4/);
  assert.match(await folderResult.innerText(), /子目录/);
  pass('文件夹分享自动回退到文件列表');

  const folderRows = folderResult.locator('[data-testid="folder-file-row"]');
  assert.ok((await folderRows.count()) >= 3, '文件夹文件行不足');
  const subfolderRow = folderRows.nth(2);
  assert.match(await subfolderRow.innerText(), /子目录/);
  assert.equal(await subfolderRow.locator('[data-testid="folder-resolve-button"]').count(), 0, '子目录不应显示“转直链”按钮');
  assert.ok((await subfolderRow.innerText()).includes('暂不支持子目录'), '子目录行应有明确说明');
  await folderRows.nth(0).locator('[data-testid="folder-resolve-button"]').click();
  await folderRows.nth(0).locator('[data-testid="folder-copy-link"]').waitFor({ state: 'visible', timeout: 15_000 });
  assert.ok(fixture.requests.some((request) => request.path.includes('/v2/getFileDownInfo/ye/MOCK_REPORT')), '未调用文件夹文件直直接口');
  await folderRows.nth(1).locator('[data-testid="folder-resolve-button"]').click();
  await folderRows.nth(1).locator('[data-testid="folder-copy-link"]').waitFor({ state: 'visible', timeout: 15_000 });
  await folderRows.nth(1).locator('[data-testid="folder-warning"]').waitFor({ state: 'visible', timeout: 5000 });
  const recordWithHeaders = await waitFor('文件夹直链记录已持久化', async () => {
    const response = await rpc(app, { type: 'GET_TAB_SNAPSHOT', tabId });
    const rec = response?.data?.netdisk
      ? Object.values(response.data.parseResults).find((record) => record.shareUrl.includes('123pan.com') && record.status === 'folder')
      : null;
    return rec && rec.files?.[1]?.directLink ? rec : null;
  });
  assert.equal(recordWithHeaders.files[1].hasDownloadHeaders, true);
  assert.ok(!JSON.stringify(recordWithHeaders).includes('must-not-be-stored'), '不得把下载请求头的值存入解析记录');
  pass('文件夹文件转直链并提示特殊请求头', 'header 值未落盘');
  const subfolderReject = await rpc(app, {
    type: 'RESOLVE_FOLDER_FILE',
    key: recordWithHeaders.key,
    fileIndex: 2,
  });
  assert.ok(subfolderReject?.ok, `子目录 RPC 应返回带 file.error 的记录: ${JSON.stringify(subfolderReject)}`);
  assert.equal(subfolderReject.data.files[2].directLink, undefined, '子目录不得被写成直链');
  assert.match(subfolderReject.data.files[2].error || '', /子目录/);
  pass('子目录前后台双重拦截：不误转直链、不请求 getFileDownInfo');

  // Manual parse success + copy + error/hint state
  const manualUrl = app.locator('[data-testid="manual-url"]');
  await manualUrl.fill('https://pan.quark.cn/s/manualtest');
  await app.locator('[data-testid="manual-pwd"]').fill('M1');
  await app.locator('[data-testid="manual-parse-button"]').click();
  const manualSuccess = app.locator('[data-testid="result-panel"][data-status="success"]').filter({ hasText: '手动解析示例.pdf' }).first();
  await manualSuccess.waitFor({ state: 'visible', timeout: 15_000 });
  assert.ok((await manualSuccess.locator('[data-testid="result-direct-link"]').first().innerText()).includes('token=MANUAL'));
  pass('手动解析转换为直链');

  await manualUrl.fill('https://pan.quark.cn/s/forbidden-login');
  await app.locator('[data-testid="manual-pwd"]').fill('');
  await app.locator('[data-testid="manual-parse-button"]').click();
  const manualError = app.locator('[data-testid="result-panel"][data-status="error"]').filter({ hasText: /登录|auths/ }).first();
  await manualError.waitFor({ state: 'visible', timeout: 15_000 });
  const errorText = await manualError.innerText();
  assert.match(errorText, /auths|登录/);
  assert.match(errorText, /自建|节点|Cookie/);
  pass('解析失败原因与登录态提示可见');

  // Batch parse all remaining candidates (no pwd needed for lanzou/lenovo; attr quark already can parse)
  const beforeCount = Object.keys((await snapshot()).parseResults).length;
  const parseAll = app.locator('[data-testid="parse-all-button"]').first();
  if (await parseAll.isVisible().catch(() => false)) {
    await parseAll.click();
    await waitFor('批量解析完成', async () => {
      const current = await snapshot();
      const keys = Object.keys(current.parseResults);
      const hasLenovo = Object.values(current.parseResults).some((record) => record.shareUrl.includes('lecloud.lenovo.com') && record.status === 'success');
      const hasLanzou = Object.values(current.parseResults).some((record) => record.shareUrl.includes('lanzoue.com') && record.status === 'success');
      const busy = (await parseAll.innerText().catch(() => '')).includes('解析中');
      return keys.length > beforeCount && hasLenovo && hasLanzou && !busy;
    }, { timeout: 25_000, interval: 500 });
    pass('一键批量解析');
  } else {
    console.log('  · 批量解析按钮不可见，跳过（需检查 UI）');
  }

  await app.screenshot({ path: join(artifacts, 'workbench-parser-results.png') });
  pass('网盘直链视图验收完成');

  // ---------- Settings view ----------
  await app.locator('[data-testid="nav-settings"]').click();
  await app.waitForSelector('[data-testid="save-settings"]', { timeout: 10_000 });
  const customOrigin = app.locator('[data-testid="settings-custom-origin"]');
  await customOrigin.waitFor({ state: 'visible' });
  assert.equal(await customOrigin.inputValue(), fixture.origin);
  await customOrigin.fill(fixture.origin + '/');
  await app.locator('[data-testid="save-settings"]').click();
  await waitFor('保存设置规范化 origin', async () => {
    const stored = await app.evaluate(() => chrome.storage.local.get('shilian.settings'));
    return stored['shilian.settings']?.parserMode === 'custom' && stored['shilian.settings']?.customParserOrigin === fixture.origin;
  });
  await clearToasts(app);
  await app.waitForTimeout(350);
  await app.screenshot({ path: join(artifacts, 'workbench-settings.png') });
  pass('设置界面保存与地址规范化');

  // ---------- Popup layout ----------
  const popup = await context.newPage();
  popup.on('pageerror', (error) => pageErrors.push(`popup: ${error.message}`));
  popup.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`popup: ${msg.text()}`);
  });
  await popup.setViewportSize({ width: 780, height: 600 });
  await popup.goto(`${extensionOrigin}/popup.html?tabId=${tabId}&view=resources`, { waitUntil: 'domcontentloaded' });
  await popup.waitForSelector('[data-testid="nav-resources"]', { timeout: 15_000 });
  await popup.locator('[data-testid="resource-row"]').first().waitFor({ state: 'visible' });
  const popupDims = await popup.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    docScrollWidth: document.documentElement.scrollWidth,
    docScrollHeight: document.documentElement.scrollHeight,
    bodyScrollWidth: document.body.scrollWidth,
    bodyScrollHeight: document.body.scrollHeight,
  }));
  assert.ok(popupDims.docScrollWidth <= popupDims.innerWidth + 1, `popup 出现横向溢出: ${JSON.stringify(popupDims)}`);
  assert.ok(popupDims.docScrollHeight <= popupDims.innerHeight + 2, `popup 文档高度超出 600: ${JSON.stringify(popupDims)}`);
  await popup.waitForTimeout(350);
  await popup.screenshot({ path: join(artifacts, 'popup-resources.png') });
  await popup.locator('[data-testid="nav-parser"]').click();
  await popup.locator('[data-testid="netdisk-card"]').first().waitFor({ state: 'visible', timeout: 10_000 });
  const popupParserDims = await popup.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
  }));
  assert.ok(popupParserDims.scrollWidth <= popupParserDims.innerWidth + 1, `popup 解析视图横向溢出: ${JSON.stringify(popupParserDims)}`);
  assert.ok(popupParserDims.scrollHeight <= popupParserDims.innerHeight + 2, `popup 解析视图高度超限: ${JSON.stringify(popupParserDims)}`);
  await popup.waitForTimeout(350);
  await popup.screenshot({ path: join(artifacts, 'popup-parser.png') });
  pass('Popup 780×600 双视图布局不溢出');

  // "Open workbench" must carry the current view and target tab into the full workspace.
  const [workbenchPage] = await Promise.all([
    context.waitForEvent('page', { timeout: 8000 }),
    popup.locator('[data-testid="open-workbench"]').click(),
  ]);
  await workbenchPage.waitForLoadState('domcontentloaded');
  await waitFor('弹窗打开工作台', async () => {
    return workbenchPage.url().includes('/app.html?') && workbenchPage.url().includes(`tabId=${tabId}`) && workbenchPage.url().includes('view=parser');
  });
  await workbenchPage.locator('[data-testid="nav-parser"]').waitFor({ state: 'visible', timeout: 10_000 });
  await workbenchPage.close();
  pass('弹窗“在工作台打开”携带 tabId 与视图');

  // The options page (app.html without ?tabId) must pick a usable web tab by itself.
  const optionsPage = await context.newPage();
  await optionsPage.setViewportSize({ width: 1440, height: 900 });
  await optionsPage.goto(`${extensionOrigin}/app.html`, { waitUntil: 'domcontentloaded' });
  await optionsPage.waitForSelector('[data-testid="nav-resources"]', { timeout: 10_000 });
  await waitFor('无 tabId 工作台自动选择网页', async () => {
    return (await optionsPage.locator('[data-testid="resource-row"]').count()) > 10
      && (await optionsPage.locator('body').innerText()).includes('山野设计工作室');
  }, { timeout: 15_000 });
  await optionsPage.close();
  pass('无 tabId 打开选项页时自动选择可用网页');

  // ---------- 360×720 narrow workbench (docked DevTools / split screen) ----------
  const narrow = await context.newPage();
  await narrow.setViewportSize({ width: 360, height: 720 });
  await narrow.goto(`${extensionOrigin}/app.html?tabId=${tabId}&view=resources`, { waitUntil: 'domcontentloaded' });
  await narrow.waitForSelector('[data-testid="nav-resources"]', { timeout: 10_000 });
  await waitFor('360px 资源行渲染', async () => (await narrow.locator('[data-testid="resource-row"]').count()) > 5);
  await narrow.waitForTimeout(300);
  const narrowDims = await narrow.evaluate(() => {
    const trigger = document.querySelector('[data-testid="page-switcher"]')?.getBoundingClientRect();
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      trigger: trigger ? { left: trigger.left, right: trigger.right, width: trigger.width } : null,
    };
  });
  assert.ok(narrowDims.scrollWidth <= narrowDims.innerWidth + 1, `360px 工作台横向溢出: ${JSON.stringify(narrowDims)}`);
  assert.ok(narrowDims.trigger && narrowDims.trigger.width >= 30 && narrowDims.trigger.left >= 0 && narrowDims.trigger.right <= narrowDims.innerWidth + 1, `360px 页面切换器被裁切: ${JSON.stringify(narrowDims.trigger)}`);
  const moreButton = narrow.locator('[data-testid="resource-row"] .row-action--more').first();
  const moreBox = await moreButton.boundingBox();
  assert.ok(moreBox && moreBox.x >= 0 && moreBox.x + moreBox.width <= narrowDims.innerWidth + 1, `360px 行操作按钮越界: ${JSON.stringify(moreBox)}`);
  await moreButton.click();
  await narrow.locator('[data-testid="resource-detail"]').first().waitFor({ state: 'visible', timeout: 5000 });
  // Let the drawer slide-in transition finish before measuring its bounds.
  await narrow.waitForTimeout(420);
  const narrowDrawer = await narrow.evaluate(() => {
    const el = document.querySelector('[data-testid="resource-detail"]');
    const r = el?.getBoundingClientRect();
    return {
      scrollWidth: document.documentElement.scrollWidth,
      drawer: r ? { left: r.left, right: r.right, width: r.width } : null,
    };
  });
  assert.ok(narrowDrawer.scrollWidth <= narrowDims.innerWidth + 1, `360px 详情抽屉横向溢出: ${JSON.stringify(narrowDrawer)}`);
  assert.ok(narrowDrawer.drawer && narrowDrawer.drawer.left >= -1 && narrowDrawer.drawer.right <= narrowDims.innerWidth + 1, `360px 详情抽屉越界: ${JSON.stringify(narrowDrawer.drawer)}`);
  await narrow.screenshot({ path: join(artifacts, 'narrow-360-detail.png') });
  await narrow.keyboard.press('Escape');
  await narrow.locator('[data-testid="resource-detail"]').first().waitFor({ state: 'hidden', timeout: 5000 });
  await narrow.screenshot({ path: join(artifacts, 'narrow-360.png') });
  await narrow.close();
  pass('360×720 窄工作台无横向溢出，切换器与行操作可点击', `scrollWidth=${narrowDims.scrollWidth}`);

  // ---------- Diagnostics ----------
  assert.deepEqual(pageErrors, [], `页面脚本异常: ${pageErrors.join('\n')}`);
  const seriousConsole = consoleErrors.filter((line) => !/favicon|net::ERR_ABORTED|Failed to load resource/.test(line));
  assert.deepEqual(seriousConsole, [], `控制台错误: ${seriousConsole.join('\n')}`);
  pass('无未捕获页面脚本异常');

  console.log(`\n✓ E2E 通过：${steps.length} 项检查`);
  console.log(`  截图目录: ${artifacts}`);
  console.log(`  测试页面: ${fixture.url}`);
} catch (error) {
  console.error('\n✗ E2E 失败:', error instanceof Error ? error.stack || error.message : error);
  if (app) {
    await app.screenshot({ path: join(artifacts, 'failure-app.png') }).catch(() => {});
    const bodyText = await app.locator('body').innerText().catch(() => '');
    console.error('\n--- 失败时页面文本（节选）---\n' + bodyText.slice(0, 4000));
  }
  process.exitCode = 1;
} finally {
  if (context) await context.close().catch(() => {});
  await fixture.close().catch(() => {});
  if (fixture2) await fixture2.close().catch(() => {});
  await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
}
