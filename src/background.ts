/**
 * 拾链 · MV3 service worker（ESM）
 *
 * 职责：
 *  - chrome.webRequest 采集网络资源（按 tab 串行队列，内存状态可从 storage.session 恢复）
 *  - chrome.scripting 按需注入 scanner.js 并合并 DOM 扫描结果
 *  - 网盘分享解析 / 文件夹单文件转直链 / 解析服务测试
 *  - chrome.runtime RPC 与端口广播、badge、下载、打开链接
 *
 * 所有监听器都在模块顶层同步注册；状态改动走 per-tab promise 队列，避免竞态。
 */
import {
  APP_NAME,
  DEFAULT_SETTINGS,
  MAX_NETDISK_PER_TAB,
  MAX_PARSE_RECORDS,
  MAX_RESOURCES_PER_TAB,
  MAX_URL_LENGTH,
  PARSE_TIMEOUT_MS,
  PARSER_MIN_INTERVAL_MS,
  PUBLIC_PARSER_FALLBACK_ORIGIN,
  RESOURCE_KIND_ORDER,
  TEST_TIMEOUT_MS,
} from './shared/constants';
import {
  classifyResource,
  getDisplayName,
  hashString,
  isDirectHttpUrl,
  isScannableUrl,
  kindFromRequestType,
  normalizePageUrl,
  normalizeResourceUrl,
} from './shared/url';
import { detectNetdisk, makeNetdiskId, makeParseKey } from './shared/netdisk';
import {
  buildFileDownInfoUrl,
  buildFolderListUrl,
  buildParserJsonUrl,
  buildParserTestUrl,
  extractFolderFileEndpoint,
  hintForError,
  normalizeParserOrigin,
  parseFileDownInfoJson,
  parseFolderListJson,
  parseParserJson,
  parseStatisticsJson,
  resolveParserOrigin,
} from './shared/parser';
import type {
  BackgroundEvent,
  DownloadItemInput,
  DownloadResult,
  FolderFile,
  FrameScanResult,
  NetdiskCandidate,
  OpenTabInfo,
  ParseRecord,
  ParserTestResult,
  RawNetdiskCandidate,
  ResourceItem,
  ResourceKind,
  ResourceSource,
  RpcRequest,
  RpcResponse,
  Settings,
  TabSnapshot,
  TabStateInternal,
} from './shared/types';

// ---------------------------------------------------------------------------
// Constants & global state
// ---------------------------------------------------------------------------

const TAB_KEY_PREFIX = 'shilian.tab.';
const PARSE_KEY = 'shilian.parseResults';
const SETTINGS_KEY = 'shilian.settings';
const BADGE_BG = '#174D42';
const BADGE_FG = '#F3F1EA';
const PARSER_REFERER = 'https://github.com/qaiu/netdisk-fast-download';
/** Soft per-tab byte budget for chrome.storage.session (the whole area is ~10 MB shared by all tabs). */
const TAB_PERSIST_BUDGET_BYTES = 1_500_000;
const TAB_PERSIST_MAX_ATTEMPTS = 5;
const SUBFOLDER_MESSAGE = '该文件是子目录，暂不支持转为直链，请在原分享页打开。';

type Timer = ReturnType<typeof setTimeout>;

/** In-memory tab states, created lazily from chrome.storage.session. */
const tabs = new Map<number, TabStateInternal>();
/** In-flight session reads for a tab (dedupe so only one load per tab happens). */
const loading = new Map<number, Promise<TabStateInternal | null>>();
/** Per-tab serial queue tail (network events + reset + scan merge). */
const tabLocks = new Map<number, Promise<void>>();
/** Per-tab scan queue tail (auto / manual scans never overlap). */
const scanChains = new Map<number, Promise<void>>();
/** Incremented whenever a tab is closed; used to drop late async loads. */
const tabLifecycle = new Map<number, number>();
/** Incremented whenever the tab's document is reset (navigation / SPA route / manual reset). */
const tabEpochs = new Map<number, number>();
/**
 * requestId -> (tabId, document epoch) captured at onBeforeRequest.
 * onHeadersReceived / onCompleted / onErrorOccurred only touch a tab's current state when the mapping
 * still matches the tab's current epoch, so keepalive / slow requests from an old document cannot
 * pollute a freshly navigated page. A new onBeforeRequest with the same requestId simply overwrites it.
 */
const requestGenerations = new Map<string, { tabId: number; epoch: number }>();
/** Scan diagnostics (memory only). */
const scanStates = new Map<number, { inProgress: boolean; error?: string }>();
const tabPersistTimers = new Map<number, Timer>();
const autoScanTimers = new Map<number, Timer>();
/** Per-tab chain of persistence writes (keeps storage.session writes ordered; latest state wins). */
const tabWriteChains = new Map<number, Promise<void>>();
/** Last persistence diagnostics per tab (memory only, for debugging). */
const persistDiagnostics = new Map<number, { at: number; ok: boolean; dropped: number; items: number; attempts: number }>();
/** Tabs for which a "trimmed to fit the persistence budget" warning was already logged. */
const persistTrimWarned = new Set<number>();
const pendingBroadcasts = new Map<number, { timer: Timer; urgent: boolean }>();
let tabsChangedTimer: Timer | null = null;
/**
 * A main_frame request was observed for this tab (state already reset) and its
 * tabs.onUpdated URL notification / status=complete has not been consumed yet.
 */
const pendingMainNav = new Map<number, { url: string; at: number }>();
/**
 * Same-document navigations (pure hash change) also make Chrome fire
 * tabs.onUpdated status='complete'; ignore that one complete so it does not trigger a scan.
 */
const suppressComplete = new Map<number, number>();

/** Global parse results (LRU by updatedAt, max MAX_PARSE_RECORDS). */
const parseResults = new Map<string, ParseRecord>();
let parseLoadPromise: Promise<void> | null = null;
let parseWriteChain: Promise<void> = Promise.resolve();
/**
 * Parse key -> generation of the most recently *started* PARSE_SHARE request for that key.
 * Only the newest request may persist/broadcast its result; older in-flight requests become stale
 * (their public-fallback errors must never overwrite a newer success).
 */
const parseGenerations = new Map<string, number>();

/** UI ports named `shilian-ui`. */
const watchers = new Map<chrome.runtime.Port, { tabId: number | null }>();

const FOUND_BY_RANK: Record<RawNetdiskCandidate['foundBy'], number> = { anchor: 0, attribute: 1, text: 2 };
const VALID_KINDS = new Set<string>(RESOURCE_KIND_ORDER);
const VALID_SOURCES = new Set<string>(['dom', 'css', 'script', 'link']);
const NETDISK_TONES = new Set<string>(['amber', 'sky', 'violet', 'rose', 'teal', 'green', 'slate', 'orange']);

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function errorMessage(err: unknown): string {
  if (err == null) return '';
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message || '';
  if (typeof err === 'object') {
    const m = (err as { message?: unknown }).message;
    if (typeof m === 'string') return m;
    try {
      return JSON.stringify(err);
    } catch {
      return '';
    }
  }
  return String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function truncateText(text: string, max: number): string {
  const s = (text || '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)) + '…';
}

function protocolOf(url: string): string | undefined {
  try {
    return new URL(url).protocol;
  } catch {
    return undefined;
  }
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host || origin;
  } catch {
    return origin;
  }
}

function safeNormalizeResourceUrl(raw: string): string | null {
  try {
    return normalizeResourceUrl(raw);
  } catch {
    return null;
  }
}

function cleanInitiator(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  if (!v || v === 'null' || v.length > MAX_URL_LENGTH) return undefined;
  return /^(https?|wss?):\/\//i.test(v) ? v : undefined;
}

function hintFor(message: string, fallback = '请稍后重试或切换解析节点。'): string {
  try {
    const h = hintForError(message);
    if (h) return h;
  } catch {
    /* ignore */
  }
  return fallback;
}

function samePage(a: string, b: string): boolean {
  const na = normalizePageUrl(a || '');
  const nb = normalizePageUrl(b || '');
  if (na && nb) return na === nb;
  return (a || '') === (b || '');
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function sanitizeSettings(raw: unknown): Settings {
  const r = raw && typeof raw === 'object' ? (raw as Partial<Settings>) : {};
  const parserMode: Settings['parserMode'] = r.parserMode === 'custom' ? 'custom' : 'public';
  const customParserOrigin =
    typeof r.customParserOrigin === 'string' && r.customParserOrigin.trim()
      ? r.customParserOrigin.trim()
      : DEFAULT_SETTINGS.customParserOrigin;
  const autoScan = typeof r.autoScan === 'boolean' ? r.autoScan : DEFAULT_SETTINGS.autoScan;
  return { parserMode, customParserOrigin, autoScan };
}

/** Always read the latest settings from storage.local (UI writes them directly). */
async function getSettings(): Promise<Settings> {
  try {
    const got = await chrome.storage.local.get(SETTINGS_KEY);
    return sanitizeSettings(got ? got[SETTINGS_KEY] : undefined);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

async function ensureDefaultSettings(): Promise<void> {
  try {
    const got = await chrome.storage.local.get(SETTINGS_KEY);
    const raw = got ? got[SETTINGS_KEY] : undefined;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      await chrome.storage.local.set({ [SETTINGS_KEY]: { ...DEFAULT_SETTINGS } });
      return;
    }
    const r = raw as Record<string, unknown>;
    if (!('parserMode' in r) || !('customParserOrigin' in r) || !('autoScan' in r)) {
      await chrome.storage.local.set({ [SETTINGS_KEY]: sanitizeSettings(raw) });
    }
  } catch {
    /* storage unavailable: defaults apply in memory */
  }
}

// ---------------------------------------------------------------------------
// Badge
// ---------------------------------------------------------------------------

async function applyBadgeDefaults(): Promise<void> {
  try {
    await chrome.action.setBadgeBackgroundColor({ color: BADGE_BG });
  } catch {
    /* ignore */
  }
  try {
    const action = chrome.action as unknown as { setBadgeTextColor?: (details: { color: string }) => Promise<void> | void };
    if (typeof action.setBadgeTextColor === 'function') {
      await Promise.resolve(action.setBadgeTextColor({ color: BADGE_FG }));
    }
  } catch {
    /* setBadgeTextColor is optional (Chrome 110+) */
  }
}

function badgeTextFor(count: number): string {
  if (count <= 0) return '';
  return count > 999 ? '999+' : String(count);
}

async function updateBadge(tabId: number, state?: TabStateInternal | null): Promise<void> {
  const st = state === undefined ? tabs.get(tabId) : state;
  const count = st ? Object.keys(st.items).length : 0;
  const title = count > 0 ? `${APP_NAME} · 已捕获 ${count} 项资源` : APP_NAME;
  try {
    await chrome.action.setBadgeText({ tabId, text: badgeTextFor(count) });
  } catch {
    /* tab may be gone */
  }
  try {
    await chrome.action.setTitle({ tabId, title });
  } catch {
    /* tab may be gone */
  }
}

async function refreshBadgeOnActivate(tabId: number): Promise<void> {
  let state: TabStateInternal | null = null;
  try {
    state = await peekTabState(tabId);
  } catch {
    state = null;
  }
  await updateBadge(tabId, state);
}

// ---------------------------------------------------------------------------
// Broadcast (ports) & debounced TAB_CHANGED
// ---------------------------------------------------------------------------

function broadcast(event: BackgroundEvent): void {
  for (const [port, meta] of Array.from(watchers.entries())) {
    if (event.type === 'TAB_CHANGED' && meta.tabId !== event.tabId) continue;
    try {
      port.postMessage(event);
    } catch {
      watchers.delete(port);
    }
  }
}

function scheduleTabsChanged(delayMs = 350): void {
  if (tabsChangedTimer) clearTimeout(tabsChangedTimer);
  tabsChangedTimer = setTimeout(() => {
    tabsChangedTimer = null;
    broadcast({ type: 'TABS_CHANGED' });
  }, delayMs);
}

/**
 * Debounced TAB_CHANGED + badge refresh for one tab.
 * `urgent` (scan / reset completion) flushes on the next macrotask instead of waiting the debounce.
 */
function scheduleTabChanged(tabId: number, delayMs = 320, urgent = false): void {
  const existing = pendingBroadcasts.get(tabId);
  if (existing) clearTimeout(existing.timer);
  const isUrgent = urgent || !!existing?.urgent;
  const timer = setTimeout(() => {
    const cur = pendingBroadcasts.get(tabId);
    if (cur && cur.timer === timer) pendingBroadcasts.delete(tabId);
    const state = tabs.get(tabId);
    const event: BackgroundEvent = { type: 'TAB_CHANGED', tabId, revision: state?.revision ?? 0 };
    if (isUrgent) event.urgent = true;
    broadcast(event);
    void updateBadge(tabId);
  }, isUrgent ? 0 : Math.max(0, delayMs));
  pendingBroadcasts.set(tabId, { timer, urgent: isUrgent });
}

// ---------------------------------------------------------------------------
// Tab state: load / sanitize / persist / reset
// ---------------------------------------------------------------------------

function tabKey(tabId: number): string {
  return TAB_KEY_PREFIX + tabId;
}

function createEmptyState(tabId: number): TabStateInternal {
  return { tabId, pageUrl: '', title: '', items: {}, netdisk: [], createdAt: Date.now(), revision: 0 };
}

function evictOldestItem(state: TabStateInternal): void {
  let oldestId: string | null = null;
  let oldest = Infinity;
  for (const [id, item] of Object.entries(state.items)) {
    const t = typeof item.lastSeen === 'number' ? item.lastSeen : 0;
    if (t < oldest) {
      oldest = t;
      oldestId = id;
    }
  }
  if (oldestId !== null) delete state.items[oldestId];
}

function sanitizeStoredState(tabId: number, raw: unknown): TabStateInternal {
  const state = createEmptyState(tabId);
  if (!raw || typeof raw !== 'object') return state;
  const r = raw as Partial<TabStateInternal>;
  if (typeof r.pageUrl === 'string') state.pageUrl = r.pageUrl;
  if (typeof r.title === 'string') state.title = r.title;
  if (typeof r.favIconUrl === 'string' && r.favIconUrl) state.favIconUrl = r.favIconUrl;
  if (typeof r.scannedAt === 'number') state.scannedAt = r.scannedAt;
  if (typeof r.createdAt === 'number' && r.createdAt > 0) state.createdAt = r.createdAt;
  if (typeof r.revision === 'number' && Number.isFinite(r.revision) && r.revision >= 0) state.revision = Math.floor(r.revision);
  if (r.items && typeof r.items === 'object') {
    for (const [k, v] of Object.entries(r.items as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const item = v as ResourceItem;
      if (typeof item.url !== 'string' || !item.url) continue;
      if (typeof item.id !== 'string' || !item.id) item.id = k;
      if (!Array.isArray(item.sources) || item.sources.length === 0) item.sources = ['network'];
      state.items[item.id] = item;
    }
    while (Object.keys(state.items).length > MAX_RESOURCES_PER_TAB) evictOldestItem(state);
  }
  if (Array.isArray(r.netdisk)) {
    const list = r.netdisk.filter(
      (c): c is NetdiskCandidate => !!c && typeof c === 'object' && typeof (c as NetdiskCandidate).url === 'string',
    );
    state.netdisk = list.slice(0, MAX_NETDISK_PER_TAB);
  }
  return state;
}

/**
 * Read a tab's state from memory, or from storage.session if not loaded yet.
 * Returns null when nothing is stored; never creates a state entry.
 * Only one storage read per tab is in flight; all callers share it.
 */
function readStoredState(tabId: number): Promise<TabStateInternal | null> {
  const existing = tabs.get(tabId);
  if (existing) return Promise.resolve(existing);
  const pending = loading.get(tabId);
  if (pending) return pending;
  const gen = tabLifecycle.get(tabId) ?? 0;
  const p = (async (): Promise<TabStateInternal | null> => {
    let stored: unknown = undefined;
    let ok = false;
    try {
      const got = await chrome.storage.session.get(tabKey(tabId));
      stored = got ? got[tabKey(tabId)] : undefined;
      ok = true;
    } catch {
      ok = false;
    }
    const again = tabs.get(tabId);
    if (again) return again;
    if (!ok || !stored || typeof stored !== 'object') return null;
    const st = sanitizeStoredState(tabId, stored);
    if ((tabLifecycle.get(tabId) ?? 0) !== gen) return st; // tab closed meanwhile: detached state
    tabs.set(tabId, st);
    return st;
  })();
  loading.set(tabId, p);
  const clear = (): void => {
    if (loading.get(tabId) === p) loading.delete(tabId);
  };
  void p.then(clear, clear);
  return p;
}

async function peekTabState(tabId: number): Promise<TabStateInternal | null> {
  return await readStoredState(tabId);
}

/** Load or create a tab's state (memory -> storage.session -> fresh empty state). */
async function loadTabState(tabId: number): Promise<TabStateInternal> {
  const gen = tabLifecycle.get(tabId) ?? 0;
  const existing = tabs.get(tabId);
  if (existing) return existing;
  const stored = await readStoredState(tabId);
  if (stored) return stored; // already in `tabs`, or detached because the tab closed during the read
  const again = tabs.get(tabId);
  if (again) return again;
  const fresh = createEmptyState(tabId);
  if ((tabLifecycle.get(tabId) ?? 0) !== gen) return fresh; // tab closed while loading: do not retain
  tabs.set(tabId, fresh);
  return fresh;
}

function schedulePersist(tabId: number, delayMs = 300): void {
  const prev = tabPersistTimers.get(tabId);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    tabPersistTimers.delete(tabId);
    void persistTab(tabId);
  }, delayMs);
  tabPersistTimers.set(tabId, timer);
}

function jsonByteLength(value: unknown): number {
  try {
    const json = JSON.stringify(value);
    if (typeof json !== 'string') return Infinity;
    return new TextEncoder().encode(json).length;
  } catch {
    return Infinity;
  }
}

/**
 * Build a persistence-safe copy of a tab state. When its serialized size exceeds `maxBytes`,
 * the oldest resources (by lastSeen) are dropped from the COPY; the in-memory state is never mutated.
 */
function trimStateForPersist(state: TabStateInternal, maxBytes: number): { payload: TabStateInternal; dropped: number } {
  const base: TabStateInternal = { ...state, items: { ...state.items }, netdisk: state.netdisk };
  if (jsonByteLength(base) <= maxBytes) return { payload: base, dropped: 0 };

  let netdisk = state.netdisk;
  if (jsonByteLength({ ...base, items: {}, netdisk }) > maxBytes) {
    // netdisk is already capped at 200; only trim its tail when even an empty resource set is too large
    netdisk = netdisk.slice();
    while (netdisk.length > 0 && jsonByteLength({ ...base, items: {}, netdisk }) > maxBytes) {
      netdisk = netdisk.slice(0, Math.floor(netdisk.length / 2));
    }
  }
  const ids = Object.keys(state.items).sort((a, b) => (state.items[a].lastSeen || 0) - (state.items[b].lastSeen || 0)); // oldest first
  const build = (drop: number): Record<string, ResourceItem> => {
    const out: Record<string, ResourceItem> = {};
    for (let i = drop; i < ids.length; i++) out[ids[i]] = state.items[ids[i]];
    return out;
  };
  // Even with zero resources it does not fit (very rare): persist the smallest possible payload.
  if (ids.length > 0 && jsonByteLength({ ...base, items: {}, netdisk }) > maxBytes) {
    return { payload: { ...base, items: {}, netdisk }, dropped: ids.length };
  }
  // Binary search the smallest number of oldest resources to drop so that the payload fits the budget.
  let lo = 0;
  let hi = ids.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (jsonByteLength({ ...base, items: build(mid), netdisk }) <= maxBytes) hi = mid;
    else lo = mid + 1;
  }
  const dropped = Math.min(lo, ids.length);
  return { payload: { ...base, items: build(dropped), netdisk }, dropped };
}

/** Queue a persistence write for a tab behind any earlier write; the latest state is read when the write runs. */
function persistTab(tabId: number): Promise<void> {
  const prev = tabWriteChains.get(tabId) || Promise.resolve();
  const run = prev.then(
    () => writeTabState(tabId),
    () => writeTabState(tabId),
  );
  const settled: Promise<void> = run.then(
    () => undefined,
    () => undefined,
  );
  tabWriteChains.set(tabId, settled);
  void settled.then(() => {
    if (tabWriteChains.get(tabId) === settled) tabWriteChains.delete(tabId);
  });
  return run;
}

/**
 * Persist one tab within the chrome.storage.session quota.
 *  - serialized byte budget: oldest resources are dropped from the persisted copy first;
 *  - if `storage.session.set` still rejects (quota is shared with other tabs / parse results), shed another
 *    batch of the oldest resources from the persisted copy and retry a few times;
 *  - never throws; every later persistTab call starts afresh from the current in-memory state,
 *    so a single failed write cannot wedge persistence.
 */
async function writeTabState(tabId: number): Promise<void> {
  const state = tabs.get(tabId);
  if (!state) return;
  const key = tabKey(tabId);
  const initial = trimStateForPersist(state, TAB_PERSIST_BUDGET_BYTES);
  let payload = initial.payload;
  let dropped = initial.dropped;
  let attempts = 0;
  for (let attempt = 0; attempt < TAB_PERSIST_MAX_ATTEMPTS; attempt++) {
    if (tabs.get(tabId) !== state) return; // tab closed or replaced while waiting in the write queue
    attempts = attempt + 1;
    try {
      await chrome.storage.session.set({ [key]: payload });
      persistDiagnostics.set(tabId, { at: Date.now(), ok: true, dropped, items: Object.keys(payload.items).length, attempts });
      if (dropped > 0 && !persistTrimWarned.has(tabId)) {
        persistTrimWarned.add(tabId);
        console.warn(
          `[拾链] tab ${tabId} 状态较大：为适配 storage.session 预算/配额，本次仅保存最新 ${Object.keys(payload.items).length} 条资源，省略 ${dropped} 条最旧资源（内存中仍保留完整列表）`,
        );
      }
      return;
    } catch {
      // Quota exceeded: shed another batch of the oldest resources from the persisted copy and retry.
      const ids = Object.keys(payload.items).sort((a, b) => (payload.items[a].lastSeen || 0) - (payload.items[b].lastSeen || 0));
      if (ids.length === 0) break;
      const dropCount = Math.min(ids.length, Math.max(1, Math.ceil(ids.length * 0.25)));
      const nextItems: Record<string, ResourceItem> = { ...payload.items };
      for (let i = 0; i < dropCount; i++) delete nextItems[ids[i]];
      dropped += dropCount;
      payload = { ...payload, items: nextItems };
    }
  }
  persistDiagnostics.set(tabId, { at: Date.now(), ok: false, dropped, items: Object.keys(payload.items).length, attempts });
  console.warn(`[拾链] 保存标签页 ${tabId} 状态失败（storage.session 配额不足），已尝试 ${attempts} 次`);
}

async function persistTabNow(tabId: number): Promise<void> {
  const prev = tabPersistTimers.get(tabId);
  if (prev) {
    clearTimeout(prev);
    tabPersistTimers.delete(tabId);
  }
  await persistTab(tabId);
}

/** Drop all requestId -> epoch mappings of a tab (called on every document reset). */
function clearRequestGenerationsForTab(tabId: number): void {
  for (const [requestId, gen] of requestGenerations) {
    if (gen.tabId === tabId) requestGenerations.delete(requestId);
  }
}

function bumpEpoch(tabId: number): void {
  tabEpochs.set(tabId, (tabEpochs.get(tabId) ?? 0) + 1);
  // Requests started by the previous document are no longer allowed to enrich/complete items.
  clearRequestGenerationsForTab(tabId);
}

function cancelAutoScan(tabId: number): void {
  const t = autoScanTimers.get(tabId);
  if (t) {
    clearTimeout(t);
    autoScanTimers.delete(tabId);
  }
}

function clearTabRuntime(tabId: number): void {
  cancelAutoScan(tabId);
  const p = tabPersistTimers.get(tabId);
  if (p) {
    clearTimeout(p);
    tabPersistTimers.delete(tabId);
  }
  const b = pendingBroadcasts.get(tabId);
  if (b) {
    clearTimeout(b.timer);
    pendingBroadcasts.delete(tabId);
  }
  pendingMainNav.delete(tabId);
  suppressComplete.delete(tabId);
}

/** Rebuild a tab's collected data for a new document (keeps tabId / createdAt, bumps revision). */
function resetStateFields(state: TabStateInternal, newPageUrl: string): void {
  state.pageUrl = newPageUrl;
  state.title = '';
  state.favIconUrl = undefined;
  state.items = {};
  state.netdisk = [];
  state.scannedAt = undefined;
  state.revision += 1;
  if (!state.createdAt) state.createdAt = Date.now();
}

/**
 * Serialise all state mutations for one tab.
 * The map keeps the latest tail; settled tails remove themselves when nothing else is queued.
 */
function withTabLock<T>(tabId: number, task: () => Promise<T>): Promise<T> {
  const prev = tabLocks.get(tabId) || Promise.resolve();
  const run = prev.then(task, task);
  const settled: Promise<void> = run.then(
    () => undefined,
    () => undefined,
  );
  tabLocks.set(tabId, settled);
  void settled.then(() => {
    if (tabLocks.get(tabId) === settled) tabLocks.delete(tabId);
  });
  return run;
}

// ---------------------------------------------------------------------------
// Network capture
// ---------------------------------------------------------------------------

function isTrackableRequest(details: { tabId: number; type: string; url: string }): boolean {
  if (!details || typeof details.tabId !== 'number' || details.tabId < 0) return false;
  if (details.type === 'ping' || details.type === 'csp_report') return false;
  if (typeof details.url !== 'string') return false;
  return /^(https?|wss?):\/\//i.test(details.url);
}

/** Insert or merge a network resource; never overwrites non-other kind / existing metadata. */
function upsertNetworkItem(
  state: TabStateInternal,
  url: string,
  requestType: string,
  now: number,
  initiator?: string,
): ResourceItem {
  const id = hashString(url);
  const existing = state.items[id];
  if (!existing) {
    if (Object.keys(state.items).length >= MAX_RESOURCES_PER_TAB) evictOldestItem(state);
    const item: ResourceItem = {
      id,
      url,
      kind: kindFromRequestType(requestType, url),
      name: getDisplayName(url),
      sources: ['network'],
      via: 'network',
      requestType,
      firstSeen: now,
      lastSeen: now,
    };
    const fr = cleanInitiator(initiator);
    if (fr) item.frameUrl = fr;
    const proto = protocolOf(url);
    if (proto) item.protocol = proto;
    state.items[id] = item;
    state.revision += 1;
    return item;
  }
  if (!Array.isArray(existing.sources)) existing.sources = ['network'];
  if (existing.sources.indexOf('network') === -1) existing.sources.push('network');
  if (existing.kind === 'other') {
    const k = kindFromRequestType(requestType, url, existing.mime);
    if (k !== 'other') existing.kind = k;
  }
  if (!existing.requestType) existing.requestType = requestType;
  if (!existing.frameUrl) {
    const fr = cleanInitiator(initiator);
    if (fr) existing.frameUrl = fr;
  }
  if (!existing.protocol) {
    const proto = protocolOf(url);
    if (proto) existing.protocol = proto;
  }
  if (typeof existing.firstSeen !== 'number') existing.firstSeen = now;
  existing.lastSeen = now;
  state.revision += 1;
  return existing;
}

function headerValue(headers: chrome.webRequest.HttpHeader[] | undefined, name: string): string {
  if (!Array.isArray(headers)) return '';
  for (const h of headers) {
    if (h && typeof h.name === 'string' && h.name.toLowerCase() === name) {
      if (typeof h.value === 'string') return h.value.trim();
      return '';
    }
  }
  return '';
}

function parseResponseSize(headers: chrome.webRequest.HttpHeader[] | undefined): number | undefined {
  const len = headerValue(headers, 'content-length');
  if (len) {
    const n = Number(len);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  const range = headerValue(headers, 'content-range');
  if (range) {
    const m = /\/(\d+)\s*$/.exec(range);
    if (m) {
      const total = Number(m[1]);
      if (Number.isFinite(total) && total >= 0) return total;
    }
  }
  return undefined;
}

async function handleBeforeRequest(details: chrome.webRequest.OnBeforeRequestDetails): Promise<void> {
  if (!isTrackableRequest(details)) return;
  const url = safeNormalizeResourceUrl(details.url);
  if (!url || url.length > MAX_URL_LENGTH) return;
  const tabId = details.tabId;
  const now = Date.now();
  await withTabLock(tabId, async () => {
    const state = await loadTabState(tabId);
    if (details.type === 'main_frame') {
      // 主文档导航：重建本 tab 采集状态（保留 tab），并记录主文档本身
      const pageUrl = normalizePageUrl(details.url) || details.url;
      resetStateFields(state, pageUrl);
      bumpEpoch(tabId);
      cancelAutoScan(tabId);
      scanStates.delete(tabId);
      const item = upsertNetworkItem(state, url, 'main_frame', now, details.initiator);
      item.kind = 'document';
      pendingMainNav.set(tabId, { url: pageUrl, at: now });
      suppressComplete.delete(tabId);
      await persistTabNow(tabId);
    } else {
      upsertNetworkItem(state, url, details.type, now, details.initiator);
      schedulePersist(tabId);
    }
    // 记录发起时的文档世代：后续 headers/completed/error 只有在世代仍匹配时才允许更新状态
    requestGenerations.set(details.requestId, { tabId, epoch: tabEpochs.get(tabId) ?? 0 });
  });
  scheduleTabChanged(tabId, 320, false);
}

async function handleHeadersReceived(details: chrome.webRequest.OnHeadersReceivedDetails): Promise<void> {
  if (!isTrackableRequest(details)) return;
  const url = safeNormalizeResourceUrl(details.url);
  if (!url || url.length > MAX_URL_LENGTH) return;
  const tabId = details.tabId;
  const headers = Array.isArray(details.responseHeaders) ? details.responseHeaders : [];
  const mimeRaw = headerValue(headers, 'content-type');
  const mime = mimeRaw ? (mimeRaw.split(';')[0] || '').trim().toLowerCase() : '';
  const size = parseResponseSize(headers);
  const rawCache = (details as unknown as { fromCache?: unknown }).fromCache;
  const fromCache = typeof rawCache === 'boolean' ? rawCache : undefined;
  let touched = false;
  await withTabLock(tabId, async () => {
    const gen = requestGenerations.get(details.requestId);
    if (!gen || gen.tabId !== tabId || gen.epoch !== (tabEpochs.get(tabId) ?? 0)) return; // 旧文档 / 未跟踪的请求：忽略
    const state = await loadTabState(tabId);
    const now = Date.now();
    const item = upsertNetworkItem(state, url, details.type, now, details.initiator);
    if (typeof details.statusCode === 'number' && details.statusCode > 0) item.status = details.statusCode;
    if (mime) {
      item.mime = mime;
      if (item.kind === 'other') {
        const k = classifyResource(url, { requestType: item.requestType || details.type, mime });
        if (k !== 'other') item.kind = k;
      }
    }
    if (typeof size === 'number') item.size = size;
    if (fromCache !== undefined) item.fromCache = fromCache;
    if (details.type === 'main_frame') item.kind = 'document';
    schedulePersist(tabId);
    touched = true;
  });
  if (touched) scheduleTabChanged(tabId, 320, false);
}

async function handleCompleted(details: chrome.webRequest.OnCompletedDetails): Promise<void> {
  if (!isTrackableRequest(details)) return;
  const url = safeNormalizeResourceUrl(details.url);
  if (!url || url.length > MAX_URL_LENGTH) return;
  const tabId = details.tabId;
  const now = Date.now();
  let touched = false;
  await withTabLock(tabId, async () => {
    const gen = requestGenerations.get(details.requestId);
    if (!gen) return; // 未跟踪的请求（例如 SW 启动前发起）：不做补写
    requestGenerations.delete(details.requestId); // 终态事件：映射用完即删，避免无限增长
    if (gen.tabId !== tabId || gen.epoch !== (tabEpochs.get(tabId) ?? 0)) return; // 旧文档的慢请求/keepalive：不污染新页面
    const state = await loadTabState(tabId);
    const item = upsertNetworkItem(state, url, details.type, now, details.initiator);
    if (typeof details.fromCache === 'boolean') item.fromCache = details.fromCache;
    if (typeof details.statusCode === 'number' && details.statusCode > 0 && item.status === undefined) {
      item.status = details.statusCode;
    }
    if (details.type === 'main_frame') item.kind = 'document';
    schedulePersist(tabId);
    touched = true;
  });
  if (touched) scheduleTabChanged(tabId, 320, false);
}

/** Minimal handling: only bump lastSeen on an already-known in-memory item of the same document generation. */
function handleErrorOccurred(details: chrome.webRequest.OnErrorOccurredDetails): void {
  if (!isTrackableRequest(details)) return;
  const gen = requestGenerations.get(details.requestId);
  if (!gen) return;
  requestGenerations.delete(details.requestId);
  if (gen.tabId !== details.tabId) return;
  if (gen.epoch !== (tabEpochs.get(details.tabId) ?? 0)) return; // 旧文档请求的错误：忽略
  const state = tabs.get(details.tabId);
  if (!state) return;
  const url = safeNormalizeResourceUrl(details.url);
  if (!url) return;
  const item = state.items[hashString(url)];
  if (item) item.lastSeen = Date.now();
}

// ---------------------------------------------------------------------------
// DOM scan: injection + merge
// ---------------------------------------------------------------------------

interface FrameOutcome {
  frameId: number;
  result: FrameScanResult;
}

/** Executed in the page's isolated world; must be fully self-contained. */
function scanInvoker(): FrameScanResult | null {
  try {
    const g = globalThis as unknown as { __SHILIAN_SCAN__?: () => FrameScanResult };
    return typeof g.__SHILIAN_SCAN__ === 'function' ? g.__SHILIAN_SCAN__() : null;
  } catch {
    return null;
  }
}

async function injectScan(
  tabId: number,
  allFrames: boolean,
): Promise<Array<chrome.scripting.InjectionResult<FrameScanResult | null>>> {
  const target: chrome.scripting.InjectionTarget = allFrames ? { tabId, allFrames: true } : { tabId, frameIds: [0] };
  // 先注入 scanner.js（挂载 globalThis.__SHILIAN_SCAN__），再执行读取函数
  await chrome.scripting.executeScript({ target, files: ['scanner.js'] });
  return await chrome.scripting.executeScript({ target, func: scanInvoker });
}

function parseInjectionResults(raw: Array<chrome.scripting.InjectionResult<FrameScanResult | null>> | null | undefined): FrameOutcome[] {
  const list: FrameOutcome[] = [];
  if (!Array.isArray(raw)) return list;
  for (const r of raw) {
    if (!r || !r.result || typeof r.result !== 'object') continue;
    const res = r.result;
    if (typeof res.pageUrl !== 'string' || !Array.isArray(res.resources) || !Array.isArray(res.netdisks)) continue;
    list.push({ frameId: typeof r.frameId === 'number' ? r.frameId : 0, result: res });
  }
  return list;
}

function describeScanError(err: unknown): string {
  const m = errorMessage(err);
  if (!m) return '页面限制注入（浏览器内置页、扩展页或受保护页面）';
  if (/No tab with id|tab was closed|No tab/i.test(m)) return '标签页不存在或已关闭';
  if (
    /Cannot access|extensions gallery|chrome:\/\/|chrome-extension:\/\/|edge:\/\/|must request permission|permission to access|Missing host permission|host permission|not allowed/i.test(
      m,
    )
  ) {
    return '页面限制注入（浏览器内置页、扩展页或受保护页面）';
  }
  if (/frame.*(removed|navigat)|navigat|document.*(changed|destroyed)|page has been|tab.*(closed|discarded)/i.test(m)) {
    return '页面正在导航或已刷新，请重试重新扫描';
  }
  return `扫描失败：${truncateText(m, 160)}`;
}

function describeUnscannable(tabUrl: string): string {
  const raw = (tabUrl || '').trim();
  if (!raw) return '当前页面地址未知（仅支持 http/https 网页）';
  if (/^(chrome|edge|about|chrome-extension|edge-extension|devtools|view-source|chrome-search|brave|opera|vivaldi|moz-extension):/i.test(raw)) {
    return '页面限制注入（浏览器内置页、扩展页或受保护页面）';
  }
  if (/^file:/i.test(raw)) return '本地文件页面暂不支持扫描（可在扩展详情中开启“允许访问文件网址”后重试）';
  return '当前页面不是可扫描的网页（仅支持 http/https）';
}

/** Inject into all frames, falling back to the main frame when every frame was skipped or injection failed. */
async function collectFrames(tabId: number): Promise<{ frames: FrameOutcome[]; error: string }> {
  let firstError: unknown = null;
  let frames: FrameOutcome[] = [];
  try {
    frames = parseInjectionResults(await injectScan(tabId, true));
  } catch (e) {
    firstError = e;
    frames = [];
  }
  if (frames.length === 0) {
    // 退化到主帧（allFrames 在某些跨域/受限 frame 下会整体失败或不返回结果）
    try {
      const main = parseInjectionResults(await injectScan(tabId, false));
      if (main.length > 0) frames = main;
      else if (!firstError) firstError = new Error('主帧未返回扫描结果');
    } catch (mainErr) {
      return { frames: [], error: describeScanError(mainErr) };
    }
  }
  if (frames.length === 0) return { frames: [], error: describeScanError(firstError) };
  frames.sort((a, b) => {
    const am = a.frameId === 0 ? 0 : 1;
    const bm = b.frameId === 0 ? 0 : 1;
    return am - bm || a.frameId - b.frameId;
  });
  return { frames, error: '' };
}

/** Merge static DOM resources into the tab state, preserving network metadata. */
function mergeDomResources(state: TabStateInternal, frames: FrameOutcome[], now: number): void {
  for (const frame of frames) {
    const result = frame.result;
    const frameUrl = typeof result.pageUrl === 'string' ? result.pageUrl : '';
    const raws = Array.isArray(result.resources) ? result.resources : [];
    for (const raw of raws) {
      if (!raw || typeof raw.url !== 'string' || !raw.url) continue;
      let url: string | null = null;
      try {
        url = normalizeResourceUrl(raw.url, frameUrl || state.pageUrl || undefined);
      } catch {
        url = null;
      }
      if (!url || url.length > MAX_URL_LENGTH) continue;
      const id = hashString(url);
      const source = (VALID_SOURCES.has(raw.source) ? raw.source : 'dom') as ResourceSource;
      const labelRaw = typeof raw.label === 'string' ? raw.label.replace(/\s+/g, ' ').trim().slice(0, 140) : '';
      const label = labelRaw || undefined;
      const via = typeof raw.via === 'string' ? raw.via.slice(0, 60) : undefined;
      const rawKind: ResourceKind = VALID_KINDS.has(raw.kind) ? raw.kind : 'other';
      const existing = state.items[id];
      if (existing) {
        if (!Array.isArray(existing.sources)) existing.sources = ['network'];
        if (existing.sources.indexOf(source) === -1) existing.sources.push(source);
        if (!existing.via) existing.via = via || source;
        if (!existing.label && label) existing.label = label;
        if (existing.kind === 'other' && rawKind !== 'other') existing.kind = rawKind;
        if (!existing.frameUrl && frameUrl) existing.frameUrl = frameUrl;
        existing.lastSeen = now;
        continue;
      }
      if (Object.keys(state.items).length >= MAX_RESOURCES_PER_TAB) evictOldestItem(state);
      const kind: ResourceKind = rawKind !== 'other' ? rawKind : classifyResource(url);
      const item: ResourceItem = {
        id,
        url,
        kind,
        name: getDisplayName(url, label),
        sources: [source],
        via: via || source,
        firstSeen: now,
        lastSeen: now,
      };
      if (label) item.label = label;
      if (frameUrl) item.frameUrl = frameUrl;
      const proto = protocolOf(url);
      if (proto) item.protocol = proto;
      state.items[id] = item;
    }
  }
}

/** DOM is authoritative for netdisk candidates: dedupe across frames and replace the tab's list. */
function mergeNetdisks(frames: FrameOutcome[]): NetdiskCandidate[] {
  const byId = new Map<string, NetdiskCandidate>();
  for (const frame of frames) {
    const frameUrl = typeof frame.result.pageUrl === 'string' ? frame.result.pageUrl : '';
    const raws = Array.isArray(frame.result.netdisks) ? frame.result.netdisks : [];
    for (const raw of raws) {
      if (!raw || typeof raw !== 'object' || typeof raw.url !== 'string' || !raw.url) continue;
      let id = '';
      try {
        id = makeNetdiskId(raw.url);
      } catch {
        id = '';
      }
      if (!id) continue;
      const provider = typeof raw.provider === 'string' ? raw.provider : '';
      const title = typeof raw.title === 'string' ? raw.title.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
      const pwd = typeof raw.pwd === 'string' ? raw.pwd.trim() : '';
      const foundBy: RawNetdiskCandidate['foundBy'] =
        raw.foundBy === 'anchor' || raw.foundBy === 'attribute' || raw.foundBy === 'text' ? raw.foundBy : 'text';
      const cand: NetdiskCandidate = {
        id,
        url: raw.url,
        pwd,
        provider,
        providerName: typeof raw.providerName === 'string' && raw.providerName ? raw.providerName : provider,
        badge: typeof raw.badge === 'string' && raw.badge ? raw.badge.slice(0, 4) : provider.slice(0, 2),
        tone: (typeof raw.tone === 'string' && NETDISK_TONES.has(raw.tone) ? raw.tone : 'slate') as NetdiskCandidate['tone'],
        foundBy,
      };
      if (title) cand.title = title;
      if (frameUrl) cand.frameUrl = frameUrl;
      const prev = byId.get(id);
      if (!prev) {
        byId.set(id, cand);
        continue;
      }
      const merged: NetdiskCandidate = { ...prev };
      merged.pwd = prev.pwd || cand.pwd;
      const mergedTitle = title.length > (prev.title || '').trim().length ? title : (prev.title || '').trim();
      if (mergedTitle) merged.title = mergedTitle;
      if (FOUND_BY_RANK[cand.foundBy] < FOUND_BY_RANK[prev.foundBy]) merged.foundBy = cand.foundBy;
      merged.frameUrl = prev.frameUrl || cand.frameUrl;
      byId.set(id, merged);
    }
  }
  const list = Array.from(byId.values());
  list.sort((a, b) => {
    const pa = a.pwd ? 0 : 1;
    const pb = b.pwd ? 0 : 1;
    return (
      pa - pb ||
      FOUND_BY_RANK[a.foundBy] - FOUND_BY_RANK[b.foundBy] ||
      a.providerName.localeCompare(b.providerName, 'zh-CN') ||
      a.url.localeCompare(b.url)
    );
  });
  return list.slice(0, MAX_NETDISK_PER_TAB);
}

/** Queue scans per tab so auto / manual scans never overlap. */
function scanTab(tabId: number, opts?: { reason?: string }): Promise<TabSnapshot> {
  const prev = scanChains.get(tabId) ?? Promise.resolve();
  const run = prev.then(
    () => scanTabInner(tabId, opts),
    () => scanTabInner(tabId, opts),
  );
  const settled: Promise<void> = run.then(
    () => undefined,
    () => undefined,
  );
  scanChains.set(tabId, settled);
  void settled.then(() => {
    if (scanChains.get(tabId) === settled) scanChains.delete(tabId);
  });
  return run;
}

async function scanTabInner(tabId: number, _opts?: { reason?: string }): Promise<TabSnapshot> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    throw new Error('标签页不存在或已关闭');
  }
  const tabUrl = tab.url || tab.pendingUrl || '';
  if (!isScannableUrl(tabUrl)) {
    scanStates.set(tabId, { inProgress: false, error: describeUnscannable(tabUrl) });
    scheduleTabChanged(tabId, 0, true);
    return await buildSnapshot(tabId, tab);
  }

  cancelAutoScan(tabId);
  const startLifecycle = tabLifecycle.get(tabId) ?? 0;

  // 记录扫描开始时的页面世代，用于丢弃导航后才返回的陈旧结果
  let startEpoch = 0;
  let startPage = '';
  await withTabLock(tabId, async () => {
    if ((tabLifecycle.get(tabId) ?? 0) !== startLifecycle) return; // tab closed meanwhile
    const state = await loadTabState(tabId);
    startEpoch = tabEpochs.get(tabId) ?? 0;
    if (!state.pageUrl) {
      const live = normalizePageUrl(tabUrl) || tabUrl;
      state.pageUrl = live;
      state.revision += 1;
    }
    startPage = state.pageUrl;
    // 同步 live tab 的标题 / favicon
    if (typeof tab.title === 'string' && tab.title && tab.title !== state.title) {
      state.title = tab.title;
      state.revision += 1;
    }
    if (tab.favIconUrl && tab.favIconUrl !== state.favIconUrl) {
      state.favIconUrl = tab.favIconUrl;
    }
  });
  if ((tabLifecycle.get(tabId) ?? 0) !== startLifecycle) {
    scanStates.delete(tabId);
    throw new Error('标签页不存在或已关闭');
  }

  scanStates.set(tabId, { inProgress: true });
  scheduleTabChanged(tabId, 0, true);

  const { frames, error } = await collectFrames(tabId);

  const merged = await withTabLock(tabId, async () => {
    if ((tabLifecycle.get(tabId) ?? 0) !== startLifecycle) {
      // tab closed while injecting: drop the result and do not resurrect any state
      scanStates.delete(tabId);
      return { stale: true as const, revision: 0 };
    }
    const state = await loadTabState(tabId);
    const stale = (tabEpochs.get(tabId) ?? 0) !== startEpoch || state.pageUrl !== startPage;
    if (stale) {
      // 扫描期间发生了导航：丢弃旧页结果；新页面的自动扫描会由 onUpdated 触发
      scanStates.set(tabId, { inProgress: false });
      return { stale: true as const, revision: state.revision };
    }
    if (frames.length === 0) {
      scanStates.set(tabId, { inProgress: false, error: error || '扫描失败' });
      return { stale: false as const, revision: state.revision };
    }
    const now = Date.now();
    const mainFrame = frames.find((f) => f.frameId === 0)?.result || null;
    let pageUrl = state.pageUrl;
    if (mainFrame) {
      const p = normalizePageUrl(mainFrame.pageUrl) || mainFrame.pageUrl || '';
      if (p) pageUrl = p;
    }
    mergeDomResources(state, frames, now);
    state.netdisk = mergeNetdisks(frames);
    state.pageUrl = pageUrl;
    if (mainFrame && typeof mainFrame.title === 'string' && mainFrame.title) state.title = mainFrame.title;
    else if (!state.title && tab.title) state.title = tab.title;
    if (tab.favIconUrl) state.favIconUrl = tab.favIconUrl;
    state.scannedAt = now;
    state.revision += 1;
    scanStates.set(tabId, { inProgress: false });
    await persistTabNow(tabId);
    return { stale: false as const, revision: state.revision };
  });

  scheduleTabChanged(tabId, 0, true);
  void merged;
  return await buildSnapshot(tabId);
}

function scheduleAutoScan(tabId: number): void {
  cancelAutoScan(tabId);
  const timer = setTimeout(() => {
    autoScanTimers.delete(tabId);
    void (async () => {
      const settings = await getSettings();
      if (!settings.autoScan) return;
      try {
        await scanTab(tabId, { reason: 'auto' });
      } catch {
        /* tab closed / navigated: ignore */
      }
    })().catch(() => undefined);
  }, 600);
  autoScanTimers.set(tabId, timer);
}

async function manualScanTab(tabId: number): Promise<TabSnapshot> {
  cancelAutoScan(tabId);
  return await scanTab(tabId, { reason: 'manual' });
}

async function handleResetTab(tabId: number): Promise<TabSnapshot> {
  cancelAutoScan(tabId);
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    throw new Error('标签页不存在或已关闭');
  }
  await withTabLock(tabId, async () => {
    const state = await loadTabState(tabId);
    const live = tab.url || tab.pendingUrl || state.pageUrl || '';
    resetStateFields(state, normalizePageUrl(live) || live);
    bumpEpoch(tabId);
    scanStates.delete(tabId);
    pendingMainNav.delete(tabId);
    suppressComplete.delete(tabId);
    await persistTabNow(tabId);
  });
  scheduleTabChanged(tabId, 0, true);
  return await scanTab(tabId, { reason: 'reset' });
}

// ---------------------------------------------------------------------------
// Tab snapshot
// ---------------------------------------------------------------------------

function getParseResultsCopy(): Record<string, ParseRecord> {
  const out: Record<string, ParseRecord> = {};
  for (const [k, v] of parseResults) out[k] = v;
  return out;
}

async function buildSnapshot(tabId: number, knownTab?: chrome.tabs.Tab | null): Promise<TabSnapshot> {
  await ensureParseLoaded();
  let tab: chrome.tabs.Tab | null = null;
  if (knownTab !== undefined) {
    tab = knownTab;
  } else {
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      tab = null;
    }
  }
  let state: TabStateInternal | null = null;
  try {
    state = await peekTabState(tabId);
  } catch {
    state = null;
  }
  const liveRaw = tab ? tab.url || tab.pendingUrl || '' : '';
  if (!state && tab) {
    // 没有状态：为存在的 tab 创建一个内存空态（不立即写 storage）
    const fresh = createEmptyState(tabId);
    fresh.pageUrl = normalizePageUrl(liveRaw) || liveRaw;
    fresh.title = tab.title || '';
    if (tab.favIconUrl) fresh.favIconUrl = tab.favIconUrl;
    const raced = tabs.get(tabId);
    if (raced) {
      state = raced;
    } else {
      tabs.set(tabId, fresh);
      state = fresh;
    }
  }
  const scan = scanStates.get(tabId);
  if (!state) {
    const snap: TabSnapshot = {
      tabId,
      pageUrl: tab ? normalizePageUrl(liveRaw) || liveRaw : '',
      title: tab ? tab.title || '' : '',
      resources: [],
      netdisk: [],
      parseResults: getParseResultsCopy(),
      scanInProgress: !!scan?.inProgress,
      scanError: scan?.error || '标签页不存在或已关闭',
      revision: 0,
      createdAt: Date.now(),
    };
    if (tab && tab.favIconUrl) snap.favIconUrl = tab.favIconUrl;
    return snap;
  }
  const resources: ResourceItem[] = [];
  for (const item of Object.values(state.items)) {
    resources.push({ ...item, sources: Array.isArray(item.sources) ? item.sources.slice() : ['network'] });
  }
  const favicon = (tab && tab.favIconUrl) || state.favIconUrl || undefined;
  const scanError = scan?.error || (!tab ? '标签页不存在或已关闭' : undefined);
  const snap: TabSnapshot = {
    tabId,
    pageUrl: liveRaw ? normalizePageUrl(liveRaw) || liveRaw : state.pageUrl,
    title: (tab && tab.title) || state.title || '',
    resources,
    netdisk: state.netdisk.map((c) => ({ ...c })),
    parseResults: getParseResultsCopy(),
    scannedAt: state.scannedAt,
    scanInProgress: !!scan?.inProgress,
    revision: state.revision,
    createdAt: state.createdAt,
  };
  if (favicon) snap.favIconUrl = favicon;
  if (scanError) snap.scanError = scanError;
  return snap;
}

// ---------------------------------------------------------------------------
// Parse results store (session, LRU 60)
// ---------------------------------------------------------------------------

function ensureParseLoaded(): Promise<void> {
  if (!parseLoadPromise) {
    parseLoadPromise = (async () => {
      try {
        const got = await chrome.storage.session.get(PARSE_KEY);
        const raw = got ? got[PARSE_KEY] : undefined;
        if (raw && typeof raw === 'object') {
          const values: unknown[] = Array.isArray(raw) ? raw : Object.values(raw as Record<string, unknown>);
          for (const v of values) {
            if (!v || typeof v !== 'object') continue;
            const rec = v as ParseRecord;
            if (typeof rec.key !== 'string' || !rec.key) continue;
            if (rec.status !== 'success' && rec.status !== 'folder' && rec.status !== 'error') continue;
            parseResults.set(rec.key, rec);
          }
          if (parseResults.size > MAX_PARSE_RECORDS) {
            const sorted = Array.from(parseResults.values()).sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
            const remove = parseResults.size - MAX_PARSE_RECORDS;
            for (let i = 0; i < remove; i++) parseResults.delete(sorted[i].key);
          }
        }
      } catch {
        parseLoadPromise = null; // allow a retry on the next call
      }
    })();
  }
  return parseLoadPromise;
}

function persistParseResults(): Promise<void> {
  parseWriteChain = parseWriteChain.then(
    async () => {
      try {
        await chrome.storage.session.set({ [PARSE_KEY]: getParseResultsCopy() });
      } catch {
        /* quota / storage unavailable */
      }
    },
    async () => {
      try {
        await chrome.storage.session.set({ [PARSE_KEY]: getParseResultsCopy() });
      } catch {
        /* ignore */
      }
    },
  );
  return parseWriteChain;
}

/** Store a parse record (success / folder / error), persist immediately, evict LRU, broadcast. */
async function rememberParseRecord(record: ParseRecord): Promise<void> {
  await ensureParseLoaded();
  parseResults.set(record.key, record);
  if (parseResults.size > MAX_PARSE_RECORDS) {
    const others = Array.from(parseResults.values())
      .filter((r) => r.key !== record.key)
      .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
    for (const r of others) {
      if (parseResults.size <= MAX_PARSE_RECORDS) break;
      parseResults.delete(r.key);
    }
  }
  await persistParseResults();
  broadcast({ type: 'PARSE_CHANGED', key: record.key });
}

// ---------------------------------------------------------------------------
// Parser HTTP helpers
// ---------------------------------------------------------------------------

type FetchOutcome =
  | { kind: 'response'; status: number; text: string; contentType: string }
  | { kind: 'network'; message: string }
  | { kind: 'timeout' };

/** fetch + text() with a hard AbortController timeout; the timer is always cleared. */
async function fetchText(url: string, timeoutMs: number): Promise<FetchOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      controller.abort();
    } catch {
      /* ignore */
    }
  }, timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'follow',
      cache: 'no-store',
      credentials: 'omit',
      headers: {
        Accept: 'application/json, text/plain, */*',
        // 尽力附带 Referer；浏览器若丢弃此头也无害（扩展 SW 中属于 forbidden header）
        Referer: PARSER_REFERER,
      },
    });
    let text = '';
    try {
      text = await response.text();
    } catch (readErr) {
      if (timedOut || controller.signal.aborted) return { kind: 'timeout' };
      return { kind: 'network', message: errorMessage(readErr) || '读取响应失败' };
    }
    return { kind: 'response', status: response.status, text, contentType: response.headers.get('content-type') || '' };
  } catch (err) {
    if (timedOut || controller.signal.aborted) return { kind: 'timeout' };
    return { kind: 'network', message: errorMessage(err) || '网络错误' };
  } finally {
    clearTimeout(timer);
  }
}

function extractMessage(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const p = payload as Record<string, unknown>;
  for (const k of ['msg', 'message', 'error', 'errorMsg', 'error_message']) {
    const v = p[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

/** Serialised, rate-limited parser access: at most one request start per PARSER_MIN_INTERVAL_MS. */
let parserQueue: Promise<void> = Promise.resolve();
let lastParserRequestAt = 0;

function throttledParser<T>(task: () => Promise<T>): Promise<T> {
  const run = parserQueue.then(async () => {
    const wait = lastParserRequestAt + PARSER_MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait + 5);
    lastParserRequestAt = Date.now();
    return await task();
  });
  parserQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

interface ParseAttempt {
  record: ParseRecord;
  /** true when the failure was a network error / timeout / HTTP 5xx (public mode may retry the fallback node). */
  retryable: boolean;
}

const GENERIC_PARSE_ERROR_PREFIXES = ['无法连接解析服务', '解析服务响应超时', '解析服务返回异常', '解析失败（HTTP', '解析失败：'];

function isGenericParseMessage(message: string): boolean {
  const m = (message || '').trim();
  if (!m) return true;
  return GENERIC_PARSE_ERROR_PREFIXES.some((p) => m.indexOf(p) === 0);
}

function networkFailureMessage(origin: string, out: FetchOutcome): string {
  if (out.kind === 'timeout') return `解析服务响应超时（${Math.round(PARSE_TIMEOUT_MS / 1000)} 秒）`;
  const detail = out.kind === 'network' ? out.message : '未知错误';
  return `无法连接解析服务（${hostOf(origin)}）：${detail}`;
}

/**
 * Try one parser origin: GET /json/parser first; if that fails, GET /v2/getFileList for folders.
 * Non-2xx responses are still parsed as JSON (the upstream returns 500 + JSON error bodies).
 */
async function attemptParseOrigin(origin: string, shareUrl: string, pwd: string, key: string): Promise<ParseAttempt> {
  const fail = (rawMessage: string, retryable: boolean, serverHint?: string): ParseAttempt => {
    const message = truncateText(rawMessage || '解析失败', 500);
    return {
      retryable,
      record: {
        key,
        shareUrl,
        pwd,
        parserOrigin: origin,
        status: 'error',
        message,
        hint: serverHint || hintFor(message),
        updatedAt: Date.now(),
      },
    };
  };
  const success = (rec: ParseRecord): ParseAttempt => ({
    retryable: false,
    record: {
      ...rec,
      key,
      shareUrl,
      pwd,
      parserOrigin: origin,
      updatedAt: typeof rec.updatedAt === 'number' && rec.updatedAt > 0 ? rec.updatedAt : Date.now(),
    },
  });

  // 1) /json/parser
  let first: FetchOutcome;
  try {
    first = await fetchText(buildParserJsonUrl(origin, shareUrl, pwd), PARSE_TIMEOUT_MS);
  } catch (e) {
    return fail(`无法连接解析服务（${hostOf(origin)}）：${errorMessage(e) || '网络错误'}`, true);
  }
  if (first.kind !== 'response') {
    return fail(networkFailureMessage(origin, first), true);
  }
  let payloadA: unknown = null;
  let jsonA = false;
  if (first.text && first.text.trim()) {
    try {
      payloadA = JSON.parse(first.text);
      jsonA = true;
    } catch {
      jsonA = false;
    }
  }
  let primaryMessage = '';
  let primaryHint = '';
  if (jsonA) {
    let rec: ParseRecord | null = null;
    try {
      rec = parseParserJson(payloadA, origin, shareUrl, pwd);
    } catch {
      rec = null;
    }
    if (rec && (rec.status === 'success' || rec.status === 'folder')) return success(rec);
    if (rec && rec.status === 'error') {
      primaryMessage = (rec.message || '').trim();
      primaryHint = (rec.hint || '').trim();
    }
  }

  // 2) /v2/getFileList（文件夹）
  let second: FetchOutcome;
  try {
    second = await fetchText(buildFolderListUrl(origin, shareUrl, pwd), PARSE_TIMEOUT_MS);
  } catch (e) {
    if (primaryMessage) return fail(primaryMessage, true, primaryHint);
    return fail(`无法连接解析服务（${hostOf(origin)}）：${errorMessage(e) || '网络错误'}`, true);
  }
  if (second.kind !== 'response') {
    if (primaryMessage) return fail(primaryMessage, true, primaryHint);
    return fail(networkFailureMessage(origin, second), true);
  }
  let payloadB: unknown = null;
  let jsonB = false;
  if (second.text && second.text.trim()) {
    try {
      payloadB = JSON.parse(second.text);
      jsonB = true;
    } catch {
      jsonB = false;
    }
  }
  if (jsonB) {
    let rec: ParseRecord | null = null;
    try {
      rec = parseFolderListJson(payloadB, origin, shareUrl, pwd);
    } catch {
      rec = null;
    }
    if (rec && rec.status === 'folder') return success(rec);
  }
  const bMessage = jsonB ? extractMessage(payloadB) : '';
  let message = primaryMessage || (bMessage ? bMessage : '');
  if (!message) {
    if (!jsonA && !jsonB) {
      const status = second.status !== 200 ? second.status : first.status;
      message = `解析服务返回异常（HTTP ${status}，非 JSON 响应）`;
    } else {
      const status = second.status >= 400 ? second.status : first.status;
      message = `解析失败（HTTP ${status}）`;
    }
  }
  const retryable = first.status >= 500 || second.status >= 500;
  return fail(message, retryable, primaryHint);
}

async function handleParseShare(req: { url?: unknown; pwd?: unknown }): Promise<ParseRecord> {
  const rawInput = typeof req.url === 'string' ? req.url.trim() : '';
  if (!rawInput) throw new Error('请输入分享链接');
  let validInput = false;
  try {
    validInput = isDirectHttpUrl(rawInput);
  } catch {
    validInput = false;
  }
  if (!validInput) throw new Error('请输入有效的 http(s) 分享链接');
  const userPwd = typeof req.pwd === 'string' ? req.pwd.trim() : '';
  let detected: ReturnType<typeof detectNetdisk> = null;
  try {
    detected = detectNetdisk(rawInput);
  } catch {
    detected = null;
  }
  // 支持的分享链接使用检测结果（pwd 参数已搬运并剥离）；用户输入的 pwd 优先
  const shareUrl = detected && detected.url ? detected.url : rawInput;
  const pwd = userPwd || (detected && detected.pwd ? detected.pwd : '') || '';
  const key = makeParseKey(shareUrl, pwd);

  // 同一 key 的并发请求：以“发起顺序”取递增 generation，只有最新发起的请求可以写入 parseResults / 广播。
  // 过期请求返回时：若已有更新结果则返回之；否则返回自己的结果但不落库（等待中的最新请求随后会写入）。
  const generation = (parseGenerations.get(key) ?? 0) + 1;
  parseGenerations.set(key, generation);
  const finish = async (result: ParseRecord): Promise<ParseRecord> => {
    if (parseGenerations.get(key) === generation) {
      await rememberParseRecord(result);
      return result;
    }
    await ensureParseLoaded();
    const latest = parseResults.get(key);
    return latest || result;
  };

  await ensureParseLoaded();
  const settings = await getSettings();
  let origin = '';
  let originError = '';
  try {
    // 自定义模式要求地址合法（resolveParserOrigin 对非法自定义地址会静默回退公共节点，这里不静默）
    if (settings.parserMode === 'custom') origin = normalizeParserOrigin(settings.customParserOrigin);
    else origin = resolveParserOrigin(settings);
  } catch (e) {
    originError = errorMessage(e) || '解析服务地址无效';
  }
  if (originError || !origin) {
    const message = truncateText(`解析服务地址无效：${originError}`, 500);
    const rec: ParseRecord = {
      key,
      shareUrl,
      pwd,
      parserOrigin: settings.customParserOrigin || '',
      status: 'error',
      message,
      hint: hintFor(message, '请在设置中检查解析服务地址。'),
      updatedAt: Date.now(),
    };
    return await finish(rec);
  }

  let attempt: ParseAttempt;
  try {
    attempt = await throttledParser(() => attemptParseOrigin(origin, shareUrl, pwd, key));
  } catch (e) {
    const message = truncateText(`解析失败：${errorMessage(e) || '未知错误'}`, 500);
    attempt = {
      retryable: false,
      record: { key, shareUrl, pwd, parserOrigin: origin, status: 'error', message, hint: hintFor(message), updatedAt: Date.now() },
    };
  }

  // 公共模式：主节点网络错误 / HTTP 5xx（或超时）时尝试备选公共节点
  if (attempt.record.status === 'error' && attempt.retryable && settings.parserMode === 'public' && origin !== PUBLIC_PARSER_FALLBACK_ORIGIN) {
    let fallback: ParseAttempt | null = null;
    try {
      fallback = await throttledParser(() => attemptParseOrigin(PUBLIC_PARSER_FALLBACK_ORIGIN, shareUrl, pwd, key));
    } catch (e) {
      const message = truncateText(`无法连接解析服务（${hostOf(PUBLIC_PARSER_FALLBACK_ORIGIN)}）：${errorMessage(e) || '未知错误'}`, 500);
      fallback = {
        retryable: true,
        record: {
          key,
          shareUrl,
          pwd,
          parserOrigin: PUBLIC_PARSER_FALLBACK_ORIGIN,
          status: 'error',
          message,
          hint: hintFor(message),
          updatedAt: Date.now(),
        },
      };
    }
    if (fallback.record.status !== 'error') {
      attempt = fallback;
    } else if (!isGenericParseMessage(attempt.record.message || '')) {
      // 主节点返回了服务端的具体错误（如需要登录态）：保留更有信息量的主节点错误
      attempt = { ...attempt, record: { ...attempt.record, updatedAt: Date.now() } };
    } else {
      attempt = fallback;
    }
  }

  const finalRecord = attempt.record;
  return await finish(finalRecord);
}

async function handleResolveFolderFile(req: { key?: unknown; fileIndex?: unknown }): Promise<ParseRecord> {
  const key = typeof req.key === 'string' ? req.key : '';
  const fileIndex = typeof req.fileIndex === 'number' ? req.fileIndex : Number(req.fileIndex);
  if (!key) throw new Error('缺少解析结果标识');
  if (!Number.isInteger(fileIndex) || fileIndex < 0) throw new Error('文件序号无效');
  await ensureParseLoaded();
  const initial = parseResults.get(key);
  if (!initial) throw new Error('解析结果不存在或已过期，请重新解析分享链接');
  if (initial.status !== 'folder' || !Array.isArray(initial.files)) throw new Error('该解析结果不包含文件夹列表');
  const initialFile = initial.files[fileIndex];
  if (!initialFile) throw new Error('文件序号超出范围');

  // 目标文件的稳定身份：重新解析可能整体替换 files 列表（顺序/数量/文件名变化），所以 commit/failFile
  // 永远在“最新记录”里按 parserUrl + fileName 重新定位目标；找不到就丢弃本次结果，绝不按旧 index 写错文件。
  const targetParserUrl = typeof initialFile.parserUrl === 'string' ? initialFile.parserUrl.trim() : '';
  const targetFileName = typeof initialFile.fileName === 'string' ? initialFile.fileName : '';

  const locateTarget = (record: ParseRecord): { index: number; file: FolderFile } | null => {
    if (record.status !== 'folder' || !Array.isArray(record.files)) return null;
    const files = record.files;
    const matches = (f: FolderFile | undefined): f is FolderFile => {
      if (!f) return false;
      const fUrl = typeof f.parserUrl === 'string' ? f.parserUrl.trim() : '';
      if (targetParserUrl) {
        if (fUrl !== targetParserUrl) return false;
        return targetFileName ? (f.fileName || '') === targetFileName : true;
      }
      if (targetFileName) return (f.fileName || '') === targetFileName;
      // 两个身份字段都为空（极少见）：仅当原 index 处仍是同样“空身份”的条目时按 index 回退
      return !fUrl && !(f.fileName || '');
    };
    if (matches(files[fileIndex])) return { index: fileIndex, file: files[fileIndex] };
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (i !== fileIndex && matches(f)) return { index: i, file: f };
    }
    return null;
  };

  const originRecord = parseResults.get(key) || initial;
  const startLoc = locateTarget(originRecord);
  if (!startLoc) return originRecord; // 列表已被重新解析替换：放弃旧请求
  const parserOrigin = originRecord.parserOrigin || initial.parserOrigin || '';
  const targetFile = startLoc.file;
  const parserUrl = typeof targetFile.parserUrl === 'string' ? targetFile.parserUrl.trim() : '';

  /** Commit a patch onto the latest stored record, re-locating the target by stable identity first. */
  const commit = async (patch: Partial<FolderFile>, clearRecordError: boolean): Promise<ParseRecord> => {
    const latest = parseResults.get(key) || originRecord;
    const loc = locateTarget(latest);
    if (!loc) return latest; // 目标已不在最新列表里：丢弃旧结果
    const files = (latest.files as FolderFile[]).slice();
    files[loc.index] = { ...loc.file, ...patch };
    const updated: ParseRecord = { ...latest, files, updatedAt: Date.now() };
    if (clearRecordError) {
      delete updated.message;
      delete updated.hint;
    }
    await rememberParseRecord(updated);
    return updated;
  };

  const failFile = async (rawMessage: string): Promise<ParseRecord> => {
    const message = truncateText(rawMessage || '获取直链失败', 500);
    const latest = parseResults.get(key) || originRecord;
    const loc = locateTarget(latest);
    if (!loc) return latest; // 目标已不在最新列表里：丢弃旧结果
    const files = (latest.files as FolderFile[]).slice();
    files[loc.index] = { ...loc.file, error: message };
    const updated: ParseRecord = { ...latest, files, message, hint: hintFor(message), updatedAt: Date.now() };
    await rememberParseRecord(updated);
    return updated;
  };

  // --- 子目录：fileType==='folder' 或 parserUrl 指向 /v2/getFileList → 绝不当作直链 ---
  const subfolderByType = typeof targetFile.fileType === 'string' && targetFile.fileType.trim().toLowerCase() === 'folder';
  let subfolderByUrl = false;
  if (parserUrl) {
    try {
      const pu = new URL(parserUrl, parserOrigin ? parserOrigin + '/' : undefined);
      const po = parserOrigin ? new URL(parserOrigin) : null;
      if ((!po || pu.origin === po.origin) && /^\/v2\/getFileList(?:\/|$)/i.test(pu.pathname)) subfolderByUrl = true;
    } catch {
      subfolderByUrl = false;
    }
  }
  if (subfolderByType || subfolderByUrl) {
    // 只在该文件上写明确提示；不把整个分享记录标成失败（不污染 record.message/hint）。
    // 顺带清掉旧版本可能误写到子目录上的 directLink。
    return await commit({ error: SUBFOLDER_MESSAGE, directLink: undefined, resolvedAt: undefined }, false);
  }

  // 已解析过（本请求开始时已存在，或并发的另一次请求已写好）且不是子目录：直接返回最新记录，不重复请求
  if (initialFile.directLink || targetFile.directLink) return originRecord;

  let endpoint: { origin: string; type: string; param: string } | null = null;
  if (parserUrl) {
    try {
      endpoint = extractFolderFileEndpoint(parserUrl, parserOrigin);
    } catch {
      endpoint = null;
    }
  }

  // 已经是直接的 http 文件地址（不是解析服务的 redirectUrl/getFileDownInfo 重定向，即使该重定向地址畸形也不当作直链）
  let redirectLike = false;
  if (parserUrl) {
    try {
      const pu = new URL(parserUrl, parserOrigin ? parserOrigin + '/' : undefined);
      const po = parserOrigin ? new URL(parserOrigin) : null;
      if (po && pu.origin === po.origin && /^\/v2\/(?:redirectUrl|getFileDownInfo)(?:\/|$)/.test(pu.pathname)) redirectLike = true;
    } catch {
      redirectLike = false;
    }
  }
  if (parserUrl && !endpoint && !redirectLike) {
    let directOk = false;
    try {
      directOk = isDirectHttpUrl(parserUrl);
    } catch {
      directOk = false;
    }
    if (directOk) {
      return await commit({ directLink: parserUrl, error: undefined, resolvedAt: Date.now() }, true);
    }
  }
  if (!parserUrl || !endpoint) {
    return await failFile('该文件缺少可用的解析服务下载地址，请重新解析分享链接');
  }

  // 保留 parserUrl 的 query（例如 ?auth=...）：append 到 getFileDownInfo 地址上
  const downOrigin = endpoint.origin || parserOrigin;
  let downUrl = buildFileDownInfoUrl(downOrigin, endpoint.type, endpoint.param);
  let parserSearch = '';
  try {
    parserSearch = new URL(parserUrl, downOrigin || undefined).search;
  } catch {
    parserSearch = '';
  }
  if (parserSearch) downUrl += parserSearch;
  let outcome: FetchOutcome;
  try {
    outcome = await throttledParser(() => fetchText(downUrl, PARSE_TIMEOUT_MS));
  } catch (e) {
    return await failFile(`获取直链失败：${errorMessage(e) || '未知错误'}`);
  }
  if (outcome.kind !== 'response') {
    return await failFile(networkFailureMessage(downOrigin, outcome));
  }
  let payload: unknown = null;
  let isJson = false;
  if (outcome.text && outcome.text.trim()) {
    try {
      payload = JSON.parse(outcome.text);
      isJson = true;
    } catch {
      isJson = false;
    }
  }
  if (!isJson) {
    const msg =
      outcome.status >= 200 && outcome.status < 300
        ? '解析服务返回了无法识别的响应（非 JSON）'
        : `解析服务响应异常（HTTP ${outcome.status}）`;
    return await failFile(msg);
  }
  let info: ReturnType<typeof parseFileDownInfoJson> = {};
  try {
    info = parseFileDownInfoJson(payload) || {};
  } catch {
    info = { message: extractMessage(payload) || undefined };
  }
  const direct = typeof info.directLink === 'string' ? info.directLink.trim() : '';
  let directOk = false;
  if (direct) {
    try {
      directOk = isDirectHttpUrl(direct);
    } catch {
      directOk = false;
    }
  }
  if (directOk) {
    // 只保存 boolean 标记；绝不读取 / 保存 downloadHeaders 的值
    const patch: Partial<FolderFile> = {
      directLink: direct,
      needDownloader: !!info.needDownloader,
      hasDownloadHeaders: !!info.hasDownloadHeaders,
      resolvedAt: Date.now(),
      error: undefined,
    };
    if (typeof info.fileName === 'string' && info.fileName.trim() && !targetFile.fileName) patch.fileName = info.fileName.trim();
    return await commit(patch, true);
  }
  let message = typeof info.message === 'string' && info.message.trim() ? info.message.trim() : extractMessage(payload);
  if (!message) {
    message = outcome.status >= 200 && outcome.status < 300 ? '解析服务未返回可用的直链' : `解析服务响应异常（HTTP ${outcome.status}）`;
  }
  return await failFile(message);
}

async function handleTestParser(req: { origin?: unknown }): Promise<ParserTestResult> {
  let origin = '';
  try {
    if (typeof req.origin === 'string' && req.origin.trim()) origin = normalizeParserOrigin(req.origin);
    else {
      const settings = await getSettings();
      origin = resolveParserOrigin(settings);
    }
  } catch (e) {
    return {
      ok: false,
      origin: typeof req.origin === 'string' ? req.origin.trim() : '',
      message: errorMessage(e) || '解析服务地址无效',
    };
  }
  const started = Date.now();
  let out: FetchOutcome;
  try {
    out = await fetchText(buildParserTestUrl(origin), TEST_TIMEOUT_MS);
  } catch (e) {
    return { ok: false, origin, message: `连接失败：${errorMessage(e) || '未知错误'}`, latencyMs: Date.now() - started };
  }
  const latencyMs = Date.now() - started;
  if (out.kind === 'timeout') {
    return { ok: false, origin, message: `连接超时（${Math.round(TEST_TIMEOUT_MS / 1000)} 秒）`, latencyMs };
  }
  if (out.kind === 'network') {
    return { ok: false, origin, message: truncateText(`无法连接解析服务（${hostOf(origin)}）：${out.message}`, 300), latencyMs };
  }
  let payload: unknown = null;
  let isJson = false;
  if (out.text && out.text.trim()) {
    try {
      payload = JSON.parse(out.text);
      isJson = true;
    } catch {
      isJson = false;
    }
  }
  const serverMsg = isJson ? truncateText(extractMessage(payload), 200) : '';
  if (out.status < 200 || out.status >= 300) {
    return {
      ok: false,
      origin,
      message: `解析服务响应异常（HTTP ${out.status}）${serverMsg ? `：${serverMsg}` : ''}`,
      latencyMs,
    };
  }
  if (!isJson) return { ok: false, origin, message: '解析服务返回的不是有效 JSON', latencyMs };
  let stats: { parserTotal?: number; total?: number } | null = null;
  try {
    stats = parseStatisticsJson(payload);
  } catch {
    stats = null;
  }
  if (!stats) return { ok: false, origin, message: serverMsg || '解析服务返回了无法识别的统计信息', latencyMs };
  const result: ParserTestResult = { ok: true, origin, message: '解析服务运行正常', latencyMs };
  if (typeof stats.parserTotal === 'number') result.parserTotal = stats.parserTotal;
  if (typeof stats.total === 'number') result.total = stats.total;
  return result;
}

// ---------------------------------------------------------------------------
// Downloads / open URL / tab list
// ---------------------------------------------------------------------------

function sanitizeDownloadFilename(input: unknown): string {
  if (typeof input !== 'string') return '';
  let name = input;
  try {
    name = name.normalize('NFC');
  } catch {
    /* ignore */
  }
  name = name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  name = name.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (name.length > 150) name = name.slice(0, 150).replace(/[.\s]+$/, '');
  return name;
}

async function handleDownloadItems(req: { items?: unknown; saveAs?: unknown }): Promise<DownloadResult[]> {
  const items: unknown[] = Array.isArray(req.items) ? req.items : [];
  const saveAs = !!req.saveAs;
  const results: DownloadResult[] = [];
  for (const rawItem of items) {
    try {
      const item: Partial<DownloadItemInput> = rawItem && typeof rawItem === 'object' ? (rawItem as Partial<DownloadItemInput>) : {};
      const url = typeof item.url === 'string' ? item.url.trim() : '';
      let valid = false;
      try {
        valid = !!url && isDirectHttpUrl(url);
      } catch {
        valid = false;
      }
      if (!valid) {
        results.push({ ok: false, error: '仅支持下载 http/https 链接' });
        continue;
      }
      const filename = sanitizeDownloadFilename(item.fileName);
      const options: chrome.downloads.DownloadOptions = { url, saveAs, conflictAction: 'uniquify' };
      if (filename) options.filename = filename;
      const id = await chrome.downloads.download(options);
      results.push({ ok: true, id });
    } catch (e) {
      results.push({ ok: false, error: errorMessage(e) || '下载失败' });
    }
  }
  return results;
}

async function handleOpenUrl(raw: unknown): Promise<true> {
  const url = typeof raw === 'string' ? raw.trim() : '';
  let valid = false;
  try {
    valid = !!url && isDirectHttpUrl(url);
  } catch {
    valid = false;
  }
  if (!valid) throw new Error('仅支持打开 http/https 链接');
  await chrome.tabs.create({ url, active: true });
  return true;
}

async function handleGetOpenTabs(): Promise<OpenTabInfo[]> {
  const all = await chrome.tabs.query({});
  const rows: Array<{ info: OpenTabInfo; active: number; lastAccessed: number; windowId: number; index: number }> = [];
  for (const t of all) {
    if (typeof t.id !== 'number') continue;
    const url = t.url || t.pendingUrl || '';
    if (!isScannableUrl(url)) continue;
    const info: OpenTabInfo = { tabId: t.id, title: t.title || '', url, active: !!t.active };
    if (t.favIconUrl) info.favIconUrl = t.favIconUrl;
    rows.push({
      info,
      active: t.active ? 1 : 0,
      lastAccessed: typeof t.lastAccessed === 'number' ? t.lastAccessed : 0,
      windowId: typeof t.windowId === 'number' ? t.windowId : 0,
      index: typeof t.index === 'number' ? t.index : 0,
    });
  }
  rows.sort((a, b) => b.active - a.active || b.lastAccessed - a.lastAccessed || a.windowId - b.windowId || a.index - b.index);
  return rows.slice(0, 50).map((r) => r.info);
}

// ---------------------------------------------------------------------------
// RPC dispatch
// ---------------------------------------------------------------------------

function requireTabId(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) throw new Error('无效的标签页 ID');
  return value;
}

async function handleRpc(req: RpcRequest): Promise<unknown> {
  switch (req.type) {
    case 'GET_TAB_SNAPSHOT': {
      const tabId = requireTabId((req as { tabId?: unknown }).tabId);
      return await buildSnapshot(tabId);
    }
    case 'GET_OPEN_TABS':
      return await handleGetOpenTabs();
    case 'RESCAN_TAB': {
      const tabId = requireTabId((req as { tabId?: unknown }).tabId);
      return await manualScanTab(tabId);
    }
    case 'RESET_TAB': {
      const tabId = requireTabId((req as { tabId?: unknown }).tabId);
      return await handleResetTab(tabId);
    }
    case 'PARSE_SHARE':
      return await handleParseShare(req as unknown as { url?: unknown; pwd?: unknown });
    case 'RESOLVE_FOLDER_FILE':
      return await handleResolveFolderFile(req as unknown as { key?: unknown; fileIndex?: unknown });
    case 'TEST_PARSER':
      return await handleTestParser(req as unknown as { origin?: unknown });
    case 'DOWNLOAD_ITEMS':
      return await handleDownloadItems(req as unknown as { items?: unknown; saveAs?: unknown });
    case 'OPEN_URL':
      return await handleOpenUrl((req as unknown as { url?: unknown }).url);
    default:
      throw new Error('未知的请求类型');
  }
}

// ---------------------------------------------------------------------------
// Event listeners (all registered synchronously at top level)
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return undefined;
  if (typeof (message as { type?: unknown }).type !== 'string') return undefined;
  let responded = false;
  const reply = (payload: RpcResponse): void => {
    if (responded) return;
    responded = true;
    try {
      sendResponse(payload);
    } catch {
      /* message channel already closed */
    }
  };
  handleRpc(message as RpcRequest).then(
    (data) => reply({ ok: true, data }),
    (err) => reply({ ok: false, error: errorMessage(err) || '操作失败' }),
  );
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (!port || port.name !== 'shilian-ui') return;
  watchers.set(port, { tabId: null });
  try {
    port.onMessage.addListener((message: unknown) => {
      const meta = watchers.get(port);
      if (!meta) return;
      if (message && typeof message === 'object' && (message as { type?: unknown }).type === 'WATCH') {
        const rawTab = (message as { tabId?: unknown }).tabId;
        meta.tabId = typeof rawTab === 'number' && Number.isFinite(rawTab) ? rawTab : null;
      }
    });
    port.onDisconnect.addListener(() => {
      watchers.delete(port);
    });
  } catch {
    watchers.delete(port);
  }
});

// --- webRequest -------------------------------------------------------------

const REQUEST_FILTER: chrome.webRequest.RequestFilter = { urls: ['<all_urls>'] };

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    void handleBeforeRequest(details).catch((err) => {
      console.warn('[拾链] onBeforeRequest 处理失败', err);
    });
    return undefined;
  },
  REQUEST_FILTER,
);

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    void handleHeadersReceived(details).catch((err) => {
      console.warn('[拾链] onHeadersReceived 处理失败', err);
    });
    return undefined;
  },
  REQUEST_FILTER,
  ['responseHeaders'],
);

chrome.webRequest.onCompleted.addListener(
  (details) => {
    void handleCompleted(details).catch((err) => {
      console.warn('[拾链] onCompleted 处理失败', err);
    });
    return undefined;
  },
  REQUEST_FILTER,
);

chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    try {
      handleErrorOccurred(details);
    } catch {
      /* ignore */
    }
  },
  REQUEST_FILTER,
);

// --- tabs -------------------------------------------------------------------

async function handleTabUpdated(tabId: number, changeInfo: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab): Promise<void> {
  const urlChangedRaw = typeof changeInfo.url === 'string' ? changeInfo.url : undefined;
  const hasMeta = typeof changeInfo.title === 'string' || typeof changeInfo.favIconUrl === 'string';
  const isComplete = changeInfo.status === 'complete';
  let urlChanged = false;
  let skipAuto = false;

  // 所有判定（含 complete 是否属于纯 hash 导航）都在同一个 per-tab 队列里按事件到达顺序执行，
  // 避免 complete 事件抢在 url 事件处理完成之前读到旧标记。
  if (urlChangedRaw !== undefined || hasMeta || isComplete) {
    await withTabLock(tabId, async () => {
      let state: TabStateInternal | null = null;
      if (urlChangedRaw !== undefined) {
        if (isScannableUrl(urlChangedRaw)) state = await loadTabState(tabId);
        else state = await peekTabState(tabId);
        const pending = pendingMainNav.get(tabId);
        pendingMainNav.delete(tabId);
        if (state) {
          const newPage = normalizePageUrl(urlChangedRaw) || urlChangedRaw;
          if (!samePage(state.pageUrl, newPage)) {
            // SPA 路由变化 / 未观察到 main_frame 的整页导航：重建采集状态
            resetStateFields(state, newPage);
            bumpEpoch(tabId);
            cancelAutoScan(tabId);
            scanStates.delete(tabId);
            suppressComplete.delete(tabId);
            if (typeof changeInfo.title === 'string') state.title = changeInfo.title;
            if (typeof changeInfo.favIconUrl === 'string') state.favIconUrl = changeInfo.favIconUrl;
            urlChanged = true;
            schedulePersist(tabId);
            scheduleTabChanged(tabId, 120, false);
            return;
          }
          // state.pageUrl 与去 hash 后的 URL 相同：
          //  - 观察到 main_frame 重置（pending 匹配）→ 真实导航，保留 URL 变化触发的自动扫描
          //  - 否则是同文档导航（纯 hash 等）：不重置、不扫描，并吞掉紧随其后的 status=complete
          if (pending && pending.url === newPage) {
            urlChanged = true;
            suppressComplete.delete(tabId);
          } else {
            // 同文档导航：不重置状态；继续走下面的 meta / complete 处理（complete 会被吞掉）
            suppressComplete.set(tabId, Date.now() + 2500);
          }
        } else if (pending && pending.url === (normalizePageUrl(urlChangedRaw) || urlChangedRaw)) {
          urlChanged = true;
        } else {
          suppressComplete.set(tabId, Date.now() + 2500);
        }
      }
      if (hasMeta) {
        const st = state || tabs.get(tabId) || null;
        if (st) {
          let dirty = false;
          if (typeof changeInfo.title === 'string' && changeInfo.title !== st.title) {
            st.title = changeInfo.title;
            dirty = true;
          }
          if (typeof changeInfo.favIconUrl === 'string' && changeInfo.favIconUrl !== st.favIconUrl) {
            st.favIconUrl = changeInfo.favIconUrl;
            dirty = true;
          }
          if (dirty) {
            st.revision += 1;
            schedulePersist(tabId);
            scheduleTabChanged(tabId, 260, false);
          }
        }
      }
      if (isComplete) {
        const expiry = suppressComplete.get(tabId);
        if (expiry !== undefined) {
          suppressComplete.delete(tabId);
          if (Date.now() <= expiry) skipAuto = true;
        }
        pendingMainNav.delete(tabId);
      }
    });
  }

  if (urlChanged || (isComplete && !skipAuto)) {
    const settings = await getSettings();
    if (settings.autoScan) {
      const liveUrl = tab.url || tab.pendingUrl || urlChangedRaw || '';
      if (isScannableUrl(liveUrl)) scheduleAutoScan(tabId);
    }
  }
  if (urlChangedRaw !== undefined || typeof changeInfo.title === 'string' || isComplete) {
    scheduleTabsChanged();
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  void handleTabUpdated(tabId, changeInfo, tab).catch((err) => {
    console.warn('[拾链] tabs.onUpdated 处理失败', err);
  });
});

async function handleTabRemoved(tabId: number): Promise<void> {
  tabLifecycle.set(tabId, (tabLifecycle.get(tabId) ?? 0) + 1);
  clearTabRuntime(tabId);
  const state = tabs.get(tabId) || null;
  tabs.delete(tabId);
  scanStates.delete(tabId);
  tabEpochs.delete(tabId);
  clearRequestGenerationsForTab(tabId);
  persistDiagnostics.delete(tabId);
  persistTrimWarned.delete(tabId);
  if (state) {
    broadcast({ type: 'TAB_CHANGED', tabId, revision: state.revision, urgent: true });
  }
  // Let an already in-flight write finish first so it cannot resurrect the key after removal.
  // (Queued writes not started yet see tabs.get(tabId) === undefined and skip.)
  const chain = tabWriteChains.get(tabId);
  if (chain) {
    try {
      await chain;
    } catch {
      /* ignore */
    }
  }
  try {
    await chrome.storage.session.remove(tabKey(tabId));
  } catch {
    /* ignore */
  }
  try {
    await chrome.action.setBadgeText({ tabId, text: '' });
  } catch {
    /* tab already gone */
  }
  scheduleTabsChanged(50);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void handleTabRemoved(tabId).catch(() => undefined);
});

chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  void (async () => {
    await handleTabRemoved(removedTabId);
    try {
      const tab = await chrome.tabs.get(addedTabId);
      const settings = await getSettings();
      if (settings.autoScan && isScannableUrl(tab.url || tab.pendingUrl || '')) scheduleAutoScan(addedTabId);
    } catch {
      /* ignore */
    }
  })().catch(() => undefined);
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  void refreshBadgeOnActivate(activeInfo.tabId).catch(() => undefined);
  scheduleTabsChanged(200);
});

// --- install / startup ------------------------------------------------------

async function cleanupStaleTabStates(): Promise<void> {
  try {
    const all = await chrome.storage.session.get(null);
    if (!all || typeof all !== 'object') return;
    for (const key of Object.keys(all)) {
      if (!key.startsWith(TAB_KEY_PREFIX)) continue;
      const id = Number(key.slice(TAB_KEY_PREFIX.length));
      let alive = false;
      if (Number.isInteger(id)) {
        try {
          await chrome.tabs.get(id);
          alive = true;
        } catch {
          alive = false;
        }
      }
      if (!alive) {
        try {
          await chrome.storage.session.remove(key);
        } catch {
          /* ignore */
        }
        if (Number.isInteger(id)) {
          tabs.delete(id);
          scanStates.delete(id);
          tabEpochs.delete(id);
        }
      }
    }
  } catch {
    /* ignore */
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    await ensureDefaultSettings();
    await applyBadgeDefaults();
    await cleanupStaleTabStates();
  })().catch(() => undefined);
});

chrome.runtime.onStartup.addListener(() => {
  void (async () => {
    await applyBadgeDefaults();
    await cleanupStaleTabStates();
  })().catch(() => undefined);
});

// Badge look is global; (re)apply whenever the worker boots.
void applyBadgeDefaults();
