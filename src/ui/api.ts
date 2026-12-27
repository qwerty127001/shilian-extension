import { DEFAULT_SETTINGS } from '../shared/constants';
import { normalizeParserOrigin } from '../shared/parser';
import { isDirectHttpUrl, isScannableUrl } from '../shared/url';
import type {
  DownloadItemInput,
  DownloadResult,
  OpenTabInfo,
  PageView,
  ParserTestResult,
  RpcRequest,
  RpcResponse,
  Settings,
  TabSnapshot,
} from '../shared/types';

export const SETTINGS_KEY = 'shilian.settings';

function chromeApi(): typeof chrome | undefined {
  return typeof chrome !== 'undefined' ? chrome : undefined;
}

export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  return fallback;
}

/** Send a typed RPC to the service worker and unwrap its `{ok,data|error}` envelope. */
export async function rpc<T>(request: RpcRequest): Promise<T> {
  const runtime = chromeApi()?.runtime;
  if (!runtime?.sendMessage) {
    throw new Error('扩展运行环境尚未就绪，请刷新页面后再试');
  }
  let response: RpcResponse<T>;
  try {
    response = (await runtime.sendMessage(request)) as RpcResponse<T>;
  } catch (error) {
    throw new Error(errorMessage(error, '与扩展后台通信没有成功，请重试'));
  }
  if (!response || typeof response !== 'object') {
    throw new Error('扩展后台返回了无效响应，请重试');
  }
  if (!response.ok) {
    throw new Error(response.error || '操作没有成功，请稍后重试');
  }
  return response.data;
}

export function normalizeSettings(raw: unknown): Settings {
  const value = raw && typeof raw === 'object' ? (raw as Partial<Settings>) : {};
  let customParserOrigin = DEFAULT_SETTINGS.customParserOrigin;
  if (typeof value.customParserOrigin === 'string' && value.customParserOrigin.trim()) {
    try {
      customParserOrigin = normalizeParserOrigin(value.customParserOrigin);
    } catch {
      customParserOrigin = DEFAULT_SETTINGS.customParserOrigin;
    }
  }
  return {
    parserMode: value.parserMode === 'custom' ? 'custom' : 'public',
    customParserOrigin,
    autoScan: typeof value.autoScan === 'boolean' ? value.autoScan : DEFAULT_SETTINGS.autoScan,
  };
}

export function settingsEqual(a: Settings, b: Settings): boolean {
  return (
    a.parserMode === b.parserMode &&
    a.customParserOrigin === b.customParserOrigin &&
    a.autoScan === b.autoScan
  );
}

export async function getLocalSettings(): Promise<Settings> {
  const area = chromeApi()?.storage?.local;
  if (!area?.get) return { ...DEFAULT_SETTINGS };
  try {
    const stored = await area.get(SETTINGS_KEY);
    return normalizeSettings(stored?.[SETTINGS_KEY]);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveLocalSettings(settings: Settings): Promise<Settings> {
  const area = chromeApi()?.storage?.local;
  if (!area?.set) throw new Error('本地存储暂不可用，请刷新页面后再试');
  const normalized = normalizeSettings(settings);
  await area.set({ [SETTINGS_KEY]: normalized });
  return normalized;
}

/** Add a listener for local settings changes; returns an unsubscribe callback. */
export function onLocalSettingsChanged(listener: (settings: Settings) => void): () => void {
  const storage = chromeApi()?.storage;
  if (!storage?.onChanged?.addListener) return () => undefined;
  const handler = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== 'local' || !changes[SETTINGS_KEY]) return;
    listener(normalizeSettings(changes[SETTINGS_KEY].newValue));
  };
  storage.onChanged.addListener(handler);
  return () => storage.onChanged.removeListener(handler);
}

export type TabAvailability = 'ok' | 'closed' | 'unscannable';

/** Check a tab through chrome.tabs, used when an explicit target disappears. */
export async function checkTabAvailability(tabId: number): Promise<TabAvailability> {
  const tabs = chromeApi()?.tabs;
  if (!tabs?.get) return 'closed';
  try {
    const tab = await tabs.get(tabId);
    if (tab.id == null) return 'closed';
    return isScannableUrl(tab.url) ? 'ok' : 'unscannable';
  } catch {
    return 'closed';
  }
}

/**
 * Pick the target tab: explicit query tab when still scannable, otherwise the active
 * scannable tab, then the most recently accessed http(s) tab in any window.
 */
export async function resolveInitialTabId(explicitTabId: number | null): Promise<number | null> {
  const tabs = chromeApi()?.tabs;
  if (!tabs?.query) return null;

  if (explicitTabId != null) {
    const explicitStatus = await checkTabAvailability(explicitTabId);
    if (explicitStatus === 'ok') return explicitTabId;
  }

  try {
    const activeTabs = await tabs.query({ active: true, currentWindow: true });
    const candidate = activeTabs.find((tab) => tab.id != null && isScannableUrl(tab.url));
    if (candidate?.id != null) return candidate.id;
  } catch {
    // Fall through to the most recently accessed tab.
  }

  try {
    const allTabs = await tabs.query({});
    const candidates = allTabs.filter((tab) => tab.id != null && isScannableUrl(tab.url));
    candidates.sort((a, b) => {
      const accessed = (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0);
      if (accessed !== 0) return accessed;
      const active = Number(Boolean(b.active)) - Number(Boolean(a.active));
      if (active !== 0) return active;
      return (b.id ?? 0) - (a.id ?? 0);
    });
    return candidates[0]?.id ?? null;
  } catch {
    return null;
  }
}

/** Open an http(s) URL in a new browser tab. */
export async function openUrl(rawUrl: string): Promise<void> {
  if (!isDirectHttpUrl(rawUrl)) throw new Error('这个链接不是可直接打开的 http(s) 地址');
  const tabs = chromeApi()?.tabs;
  if (tabs?.create) {
    await tabs.create({ url: rawUrl, active: true });
    return;
  }
  window.open(rawUrl, '_blank', 'noopener,noreferrer');
}

/** Open the full workspace, carrying the current view and target across. */
export async function openWorkbench(view: PageView, tabId: number | null): Promise<void> {
  const params = new URLSearchParams();
  params.set('view', view);
  if (tabId != null) params.set('tabId', String(tabId));
  const pathWithQuery = `app.html?${params.toString()}`;
  const runtime = chromeApi()?.runtime;
  const targetUrl = runtime?.getURL ? runtime.getURL(pathWithQuery) : pathWithQuery;
  const tabs = chromeApi()?.tabs;
  if (tabs?.create) {
    await tabs.create({ url: targetUrl, active: true });
    return;
  }
  window.open(targetUrl, '_blank', 'noopener,noreferrer');
}

/** Copy using the async Clipboard API, with a selection-based fallback. */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission or focus may be unavailable in a popup; use the fallback below.
  }

  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.setAttribute('aria-hidden', 'true');
    area.style.position = 'fixed';
    area.style.top = '0';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    area.remove();
    if (previousFocus && document.contains(previousFocus)) {
      previousFocus.focus({ preventScroll: true });
    }
    return ok;
  } catch {
    return false;
  }
}

export async function requestDownload(
  items: DownloadItemInput[],
  saveAs = false,
): Promise<DownloadResult[]> {
  return rpc<DownloadResult[]>({ type: 'DOWNLOAD_ITEMS', items, saveAs });
}

/** In-memory, per-page-session cache for parser health checks. */
const parserTestCache = new Map<string, ParserTestResult>();

export function getCachedParserTest(origin: string): ParserTestResult | undefined {
  return parserTestCache.get(origin);
}

export function cacheParserTest(origin: string, result: ParserTestResult): void {
  parserTestCache.set(origin, result);
}

export function clearParserTestCache(): void {
  parserTestCache.clear();
}

/** Open Tabs RPC helper for the tab switcher. */
export async function requestOpenTabs(): Promise<OpenTabInfo[]> {
  return rpc<OpenTabInfo[]>({ type: 'GET_OPEN_TABS' });
}

export async function requestSnapshot(tabId: number): Promise<TabSnapshot> {
  return rpc<TabSnapshot>({ type: 'GET_TAB_SNAPSHOT', tabId });
}
