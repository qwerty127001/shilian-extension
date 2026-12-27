/**
 * 真实公共解析节点 × 真实扩展的端到端冒烟（可选、依赖外网）。
 * 用法：node tests/live-extension.mjs
 * 前置：npm run build；本机 Chromium（可用 CHROME_PATH 指定）。
 * 流程：加载扩展 → 打开测试页 → 切到公共节点 → 在直链视图依次尝试「联想乐云」「蓝奏云」
 *       「123 网盘」候选的「解析直链」→ 任意一个成功后验证真实直链并展示在结果面板。
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startFixtureServer } from './fixtures/server.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const artifacts = resolve(root, 'tests', 'artifacts');
const candidates = [
  process.env.CHROME_PATH,
  join(process.env.LOCALAPPDATA || '', 'ms-playwright', 'chromium-1260', 'chrome-win64', 'chrome.exe'),
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);
const chromePath = candidates.find((candidate) => existsSync(candidate));
if (!chromePath || !existsSync(resolve(dist, 'manifest.json'))) {
  console.error('缺少 Chromium 或 dist，请先 npm run build / 设置 CHROME_PATH');
  process.exit(1);
}
await mkdir(artifacts, { recursive: true });
const userDataDir = await mkdtemp(join(tmpdir(), 'shilian-live-'));
const fixture = await startFixtureServer();
let context;
try {
  context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: chromePath,
    headless: process.env.HEADFUL === '1' ? false : true,
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    args: [
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--no-sandbox',
    ],
  });
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  const extensionId = await sw.evaluate(() => chrome.runtime.id);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(fixture.url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__fixtureReady === true, null, { timeout: 10_000 });
  await page.waitForTimeout(1200);
  const tabId = await sw.evaluate(async (prefix) => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((tab) => tab.url && tab.url.startsWith(prefix))?.id;
  }, fixture.origin);
  await sw.evaluate(() =>
    chrome.storage.local.set({
      'shilian.settings': { parserMode: 'public', customParserOrigin: 'http://127.0.0.1:6401', autoScan: true },
    }),
  );
  const app = await context.newPage();
  await app.goto(`chrome-extension://${extensionId}/app.html?tabId=${tabId}&view=parser`, { waitUntil: 'domcontentloaded' });
  await app.waitForSelector('[data-testid="netdisk-card"]', { timeout: 15_000 });
  await app.waitForFunction(
    () => document.querySelector('[data-testid="parser-status"]')?.getAttribute('data-ok') === 'true',
    null,
    { timeout: 15_000 },
  );
  // Public upstream samples are outside our control and can time out intermittently.
  // Try Lenovo first (usually fastest), then Lanzou, then 123pan; pass when any one succeeds.
  const samples = [
    { provider: 'lenovo', host: 'lecloud.lenovo.com', label: '联想乐云' },
    { provider: 'lanzou', host: 'lanzoue.com', label: '蓝奏云' },
    { provider: 'pan123', host: '123pan.com', label: '123 网盘' },
  ];
  let record = null;
  let successCard = null;
  for (const sample of samples) {
    const card = app.locator(`[data-testid="netdisk-card"][data-provider="${sample.provider}"]`).first();
    if (!(await card.isVisible().catch(() => false))) continue;
    await card.scrollIntoViewIfNeeded();
    await card.locator('[data-testid="netdisk-parse-button"]').click();
    const hit = await (async () => {
      const started = Date.now();
      while (Date.now() - started < 55_000) {
        const response = await app.evaluate(async (id) => chrome.runtime.sendMessage({ type: 'GET_TAB_SNAPSHOT', tabId: id }), tabId);
        const found = Object.values(response?.data?.parseResults || {}).find((r) => r.shareUrl?.includes(sample.host));
        if (found && (found.status === 'success' || found.status === 'error' || found.status === 'folder')) return found;
        await new Promise((r) => setTimeout(r, 500));
      }
      return null;
    })();
    if (!hit) {
      console.log(`${sample.label}: 55 秒内没有解析记录`);
      continue;
    }
    console.log(`${sample.label} 解析状态: ${hit.status} · origin: ${hit.parserOrigin}`);
    if (hit.status === 'success') {
      record = hit;
      successCard = card;
      break;
    }
    console.log(`${sample.label} 暂不可用: ${String(hit.message || '').slice(0, 240)}`);
  }
  assert.ok(record, '公共节点的三个样例均未解析成功（公共节点限流或上游超时，稍后重试或使用自建实例）');
  assert.match(record.directLink || '', /^https?:\/\//);
  console.log(`✓ 真实公共节点解析成功: 文件=${record.fileName || '(未提供)'} · 有效期文本=${record.expires || '(未提供)'}`);
  console.log(`  直链主机=${new URL(record.directLink).host} · 路径长度=${new URL(record.directLink).pathname.length}`);
  await successCard.locator('[data-testid="result-panel"][data-status="success"]').waitFor({ state: 'visible', timeout: 5000 });
  await successCard.scrollIntoViewIfNeeded();
  await app.waitForTimeout(400);
  await app.screenshot({ path: join(artifacts, 'live-parser.png') });
  console.log('✓ 扩展界面已显示真实解析结果（tests/artifacts/live-parser.png）');
} catch (error) {
  console.error('✗ 真实链路验证失败:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  if (context) await context.close().catch(() => {});
  await fixture.close().catch(() => {});
  await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
}
