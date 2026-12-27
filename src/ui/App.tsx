import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_SETTINGS } from '../shared/constants';
import type {
  BackgroundEvent,
  OpenTabInfo,
  PageView,
  ParseRecord,
  Settings,
  TabSnapshot,
} from '../shared/types';
import {
  checkTabAvailability,
  clearParserTestCache,
  errorMessage,
  getLocalSettings,
  normalizeSettings,
  onLocalSettingsChanged,
  openWorkbench,
  requestOpenTabs,
  rpc,
  saveLocalSettings,
  settingsEqual,
  resolveInitialTabId,
} from './api';
import { useBackgroundWatch, useCompactLayout, useToasts } from './hooks';
import { CompactHeader, Sidebar } from './Navigation';
import { ParserView } from './ParserView';
import { ResourceView } from './ResourceView';
import { SettingsView } from './SettingsView';
import { TargetGate } from './TargetGate';
import { TargetPicker } from './TargetPicker';
import { Toasts } from './Toasts';
import type { TargetPhase } from './uiTypes';

interface InitialQuery {
  view: PageView;
  tabId: number | null;
}

function readInitialQuery(): InitialQuery {
  const params = new URLSearchParams(window.location.search);
  const rawView = params.get('view');
  const view: PageView =
    rawView === 'parser' || rawView === 'settings' || rawView === 'resources'
      ? rawView
      : 'resources';
  const rawTab = params.get('tabId');
  const parsed = rawTab && /^-?\d+$/.test(rawTab) ? Number(rawTab) : NaN;
  return { view, tabId: Number.isSafeInteger(parsed) ? parsed : null };
}

function syncLocation(view: PageView, tabId: number | null): void {
  try {
    const params = new URLSearchParams(window.location.search);
    params.set('view', view);
    if (tabId != null) params.set('tabId', String(tabId));
    else params.delete('tabId');
    const query = params.toString();
    history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  } catch {
    // History updates can fail on unusual extension URLs; the UI still works.
  }
}

function WorkspaceLoading({ view }: { view: PageView }) {
  return (
    <div className="workspace-loading" role="status" aria-live="polite">
      <div className="eyebrow">
        <span className="eyebrow__line" aria-hidden="true" />
        {view === 'parser' ? '直链工坊 / 准备中' : '拾链 / 正在整理当前页面'}
      </div>
      <div className="skeleton skeleton--heading" />
      <div className="skeleton skeleton--subheading" />
      <div className="workspace-loading__cards" aria-hidden="true">
        <div className="skeleton skeleton--card" />
        <div className="skeleton skeleton--card" />
        <div className="skeleton skeleton--card" />
      </div>
      <div className="workspace-loading__panel">
        <span className="workspace-loading__pulse" aria-hidden="true" />
        <span>
          {view === 'parser'
            ? '正在读取页面里的分享链接与解析服务…'
            : '正在扫描页面、合并资源并整理列表…'}
        </span>
      </div>
    </div>
  );
}

export default function App() {
  const [initialQuery] = useState<InitialQuery>(() => readInitialQuery());
  const [view, setView] = useState<PageView>(initialQuery.view);
  const [selectedTabId, setSelectedTabId] = useState<number | null>(null);
  const [targetReloadNonce, setTargetReloadNonce] = useState(0);
  const [snapshot, setSnapshot] = useState<TabSnapshot | null>(null);
  const [targetPhase, setTargetPhase] = useState<TargetPhase>('resolving');
  const [targetReason, setTargetReason] = useState('');
  const [rescanning, setRescanning] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [watchConnected, setWatchConnected] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [openTabs, setOpenTabs] = useState<OpenTabInfo[]>([]);
  const [tabsLoading, setTabsLoading] = useState(false);
  const [tabsError, setTabsError] = useState('');
  const [settings, setSettings] = useState<Settings>({ ...DEFAULT_SETTINGS });
  const [settingsRevision, setSettingsRevision] = useState(0);

  const { toasts, notify, dismissToast } = useToasts();
  const compact = useCompactLayout();
  const isPopup = typeof document !== 'undefined' && document.body.dataset.page === 'popup';

  const viewRef = useRef<PageView>(view);
  const targetIdRef = useRef<number | null>(null);
  const pickerOpenRef = useRef(pickerOpen);
  const settingsRef = useRef(settings);
  const targetLoadRef = useRef(0);
  const refreshSeqRef = useRef(0);
  const refreshTimerRef = useRef<number | null>(null);
  const tabsReqRef = useRef(0);
  const watchHadConnectedRef = useRef(false);
  viewRef.current = view;
  pickerOpenRef.current = pickerOpen;
  settingsRef.current = settings;

  // Boot: choose an initial target (explicit query tab, active web tab, then recent web tab).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const id = await resolveInitialTabId(initialQuery.tabId);
        if (cancelled) return;
        if (id == null) {
          targetIdRef.current = null;
          setSelectedTabId(null);
          setSnapshot(null);
          setTargetPhase('no-target');
          setTargetReason('');
          syncLocation(viewRef.current, null);
          return;
        }
        targetIdRef.current = id;
        setSelectedTabId(id);
        syncLocation(viewRef.current, id);
      } catch (error) {
        if (cancelled) return;
        setTargetPhase('no-target');
        setTargetReason(errorMessage(error, ''));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialQuery]);

  // Every target switch (and explicit retry) performs a fresh RESCAN_TAB.
  useEffect(() => {
    const id = selectedTabId;
    targetIdRef.current = id;
    const requestId = ++targetLoadRef.current;
    if (id == null) {
      setSnapshot(null);
      return;
    }
    let cancelled = false;
    setRescanning(false);
    setResetting(false);
    setTargetPhase('loading');
    setTargetReason('');

    const markMissing = (status: 'closed' | 'unscannable'): void => {
      if (cancelled || requestId !== targetLoadRef.current || targetIdRef.current !== id) return;
      setSnapshot(null);
      if (status === 'closed') {
        setTargetPhase('closed');
        setTargetReason('原页面已关闭');
      } else {
        setTargetPhase('unavailable');
        setTargetReason('浏览器没有向扩展开放这个页面的扫描权限');
      }
    };

    void (async () => {
      try {
        const next = await rpc<TabSnapshot>({ type: 'RESCAN_TAB', tabId: id });
        if (cancelled || requestId !== targetLoadRef.current || targetIdRef.current !== id) return;
        const hasResources = Array.isArray(next.resources) && next.resources.length > 0;
        if (next.scanError && !hasResources) {
          const status = await checkTabAvailability(id);
          if (cancelled || requestId !== targetLoadRef.current || targetIdRef.current !== id) return;
          if (status !== 'ok') {
            markMissing(status);
            return;
          }
        }
        setSnapshot(next);
        setTargetPhase('ready');
        setTargetReason('');
      } catch (error) {
        if (cancelled || requestId !== targetLoadRef.current || targetIdRef.current !== id) return;
        const status = await checkTabAvailability(id);
        if (cancelled || requestId !== targetLoadRef.current || targetIdRef.current !== id) return;
        if (status !== 'ok') {
          markMissing(status);
          return;
        }
        setSnapshot(null);
        setTargetPhase('unavailable');
        setTargetReason(errorMessage(error, '读取页面资源时出了点状况，请稍后重试'));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedTabId, targetReloadNonce]);

  useEffect(
    () => () => {
      if (refreshTimerRef.current != null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    },
    [],
  );

  const refreshSnapshot = useCallback(
    async (options?: { silent?: boolean }): Promise<void> => {
      const id = targetIdRef.current;
      if (id == null) return;
      const seq = ++refreshSeqRef.current;
      try {
        const next = await rpc<TabSnapshot>({ type: 'GET_TAB_SNAPSHOT', tabId: id });
        if (targetIdRef.current !== id || seq !== refreshSeqRef.current) return;
        setSnapshot((previous) => {
          if (
            previous &&
            previous.tabId === next.tabId &&
            typeof next.revision === 'number' &&
            typeof previous.revision === 'number' &&
            next.revision < previous.revision
          ) {
            return previous;
          }
          return next;
        });
        setTargetPhase('ready');
      } catch (error) {
        if (targetIdRef.current !== id || seq !== refreshSeqRef.current) return;
        const status = await checkTabAvailability(id);
        if (targetIdRef.current !== id || seq !== refreshSeqRef.current) return;
        if (status === 'closed') {
          targetLoadRef.current += 1;
          setSnapshot(null);
          setTargetPhase('closed');
          setTargetReason('原页面已关闭');
        } else if (status === 'unscannable') {
          targetLoadRef.current += 1;
          setSnapshot(null);
          setTargetPhase('unavailable');
          setTargetReason('浏览器没有向扩展开放这个页面的扫描权限');
        } else if (!options?.silent) {
          notify(errorMessage(error, '刷新页面资源时出了点状况，请重新扫描'), 'error');
        }
      }
    },
    [notify],
  );

  const scheduleRefresh = useCallback(
    (delay = 150): void => {
      if (refreshTimerRef.current != null) return;
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null;
        void refreshSnapshot({ silent: true });
      }, delay);
    },
    [refreshSnapshot],
  );

  const verifyTargetAlive = useCallback(async (): Promise<void> => {
    const id = targetIdRef.current;
    if (id == null) return;
    const status = await checkTabAvailability(id);
    if (targetIdRef.current !== id) return;
    if (status === 'ok') return;
    targetLoadRef.current += 1;
    refreshSeqRef.current += 1;
    setSnapshot(null);
    if (status === 'closed') {
      setTargetPhase('closed');
      setTargetReason('原页面已关闭');
    } else {
      setTargetPhase('unavailable');
      setTargetReason('这个标签页已经切换到了不可扫描的地址');
    }
  }, []);

  const loadOpenTabs = useCallback(async (): Promise<void> => {
    const seq = ++tabsReqRef.current;
    setTabsLoading(true);
    setTabsError('');
    try {
      const list = await requestOpenTabs();
      if (seq !== tabsReqRef.current) return;
      setOpenTabs(Array.isArray(list) ? list : []);
    } catch (error) {
      if (seq !== tabsReqRef.current) return;
      setTabsError(errorMessage(error, '读取打开的页面时出了点状况'));
    } finally {
      if (seq === tabsReqRef.current) setTabsLoading(false);
    }
  }, []);

  const handleOpenPicker = useCallback((): void => {
    setPickerOpen(true);
    void loadOpenTabs();
  }, [loadOpenTabs]);

  const handleWatchConnection = useCallback(
    (connected: boolean): void => {
      setWatchConnected(connected);
      if (connected) {
        if (watchHadConnectedRef.current && targetIdRef.current != null) {
          scheduleRefresh(160);
        }
        watchHadConnectedRef.current = true;
      }
    },
    [scheduleRefresh],
  );

  const handlePortEvent = useCallback(
    (event: BackgroundEvent): void => {
      if (event.type === 'TAB_CHANGED') {
        if (targetIdRef.current != null && event.tabId === targetIdRef.current) {
          scheduleRefresh(120);
        }
      } else if (event.type === 'PARSE_CHANGED') {
        if (targetIdRef.current != null) scheduleRefresh(80);
      } else if (event.type === 'TABS_CHANGED') {
        if (pickerOpenRef.current) void loadOpenTabs();
        if (targetIdRef.current != null) void verifyTargetAlive();
      }
    },
    [scheduleRefresh, loadOpenTabs, verifyTargetAlive],
  );

  useBackgroundWatch(selectedTabId, {
    onEvent: handlePortEvent,
    onConnectionChange: handleWatchConnection,
  });

  // Settings: initial read from chrome.storage.local plus live sync for external edits.
  useEffect(() => {
    let cancelled = false;
    void getLocalSettings().then((loaded) => {
      if (cancelled) return;
      settingsRef.current = loaded;
      setSettings(loaded);
    });
    const unsubscribe = onLocalSettingsChanged((next) => {
      if (settingsEqual(next, settingsRef.current)) return;
      settingsRef.current = next;
      setSettings(next);
      setSettingsRevision((previous) => previous + 1);
      clearParserTestCache();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const saveSettings = useCallback(
    async (next: Settings, successMessage = '设置已保存'): Promise<boolean> => {
      try {
        const saved = await saveLocalSettings(normalizeSettings(next));
        settingsRef.current = saved;
        setSettings(saved);
        setSettingsRevision((previous) => previous + 1);
        clearParserTestCache();
        notify(successMessage, 'success');
        return true;
      } catch (error) {
        notify(errorMessage(error, '保存设置没有成功，请稍后再试'), 'error');
        return false;
      }
    },
    [notify],
  );

  const handleViewChange = useCallback((nextView: PageView): void => {
    if (viewRef.current === nextView) return;
    viewRef.current = nextView;
    setView(nextView);
    syncLocation(nextView, targetIdRef.current);
  }, []);

  const handleSelectTab = useCallback(
    (tab: OpenTabInfo): void => {
      setPickerOpen(false);
      if (tab.tabId === targetIdRef.current && targetPhase === 'ready') return;
      targetLoadRef.current += 1;
      refreshSeqRef.current += 1;
      targetIdRef.current = tab.tabId;
      setSnapshot(null);
      setTargetPhase('loading');
      setTargetReason('');
      setRescanning(false);
      setResetting(false);
      setSelectedTabId(tab.tabId);
      setTargetReloadNonce((previous) => previous + 1);
      syncLocation(viewRef.current, tab.tabId);
    },
    [targetPhase],
  );

  const retryTarget = useCallback((): void => {
    const id = targetIdRef.current;
    if (id == null) return;
    targetLoadRef.current += 1;
    refreshSeqRef.current += 1;
    setSnapshot(null);
    setTargetPhase('loading');
    setTargetReason('');
    setTargetReloadNonce((previous) => previous + 1);
  }, []);

  const applyParseRecord = useCallback((record: ParseRecord): void => {
    setSnapshot((previous) => {
      if (!previous) return previous;
      const existing = previous.parseResults?.[record.key];
      if (existing && existing.updatedAt > record.updatedAt) return previous;
      return {
        ...previous,
        parseResults: { ...previous.parseResults, [record.key]: record },
      };
    });
  }, []);

  async function handleRescan(): Promise<void> {
    const id = targetIdRef.current;
    if (id == null || rescanning || resetting) return;
    setRescanning(true);
    try {
      const next = await rpc<TabSnapshot>({ type: 'RESCAN_TAB', tabId: id });
      if (targetIdRef.current !== id) return;
      setSnapshot((previous) => {
        if (
          previous &&
          previous.tabId === next.tabId &&
          typeof next.revision === 'number' &&
          typeof previous.revision === 'number' &&
          next.revision < previous.revision
        ) {
          return previous;
        }
        return next;
      });
      setTargetPhase('ready');
      setTargetReason('');
      if (next.scanError) notify(next.scanError, 'info');
      else notify('页面已重新扫描', 'success');
    } catch (error) {
      if (targetIdRef.current !== id) return;
      const status = await checkTabAvailability(id);
      if (targetIdRef.current !== id) return;
      if (status === 'closed') {
        targetLoadRef.current += 1;
        setSnapshot(null);
        setTargetPhase('closed');
        setTargetReason('原页面已关闭');
      } else if (status === 'unscannable') {
        targetLoadRef.current += 1;
        setSnapshot(null);
        setTargetPhase('unavailable');
        setTargetReason('浏览器没有向扩展开放这个页面的扫描权限');
      } else {
        notify(errorMessage(error, '重新扫描没有成功，请稍后再试'), 'error');
      }
    } finally {
      if (targetIdRef.current === id) setRescanning(false);
    }
  }

  async function handleReset(): Promise<void> {
    const id = targetIdRef.current;
    if (id == null || rescanning || resetting) return;
    setResetting(true);
    try {
      const next = await rpc<TabSnapshot>({ type: 'RESET_TAB', tabId: id });
      if (targetIdRef.current !== id) return;
      setSnapshot((previous) => {
        if (
          previous &&
          previous.tabId === next.tabId &&
          typeof next.revision === 'number' &&
          typeof previous.revision === 'number' &&
          next.revision < previous.revision
        ) {
          return previous;
        }
        return next;
      });
      setTargetPhase('ready');
      setTargetReason('');
      if (next.scanError) notify(`列表已重置；${next.scanError}`, 'info');
      else notify('列表已重置，页面已重新扫描', 'success');
    } catch (error) {
      if (targetIdRef.current !== id) return;
      const status = await checkTabAvailability(id);
      if (targetIdRef.current !== id) return;
      if (status === 'closed') {
        targetLoadRef.current += 1;
        setSnapshot(null);
        setTargetPhase('closed');
        setTargetReason('原页面已关闭');
      } else if (status === 'unscannable') {
        targetLoadRef.current += 1;
        setSnapshot(null);
        setTargetPhase('unavailable');
        setTargetReason('浏览器没有向扩展开放这个页面的扫描权限');
      } else {
        notify(errorMessage(error, '重置列表没有成功，请稍后再试'), 'error');
      }
    } finally {
      if (targetIdRef.current === id) setResetting(false);
    }
  }

  async function handleOpenWorkbench(): Promise<void> {
    try {
      await openWorkbench(viewRef.current, targetIdRef.current);
    } catch (error) {
      notify(errorMessage(error, '打开工作台没有成功，请稍后再试'), 'error');
    }
  }

  const gateVariant: 'no-target' | 'closed' | 'unavailable' | null =
    targetPhase === 'no-target' || targetPhase === 'closed' || targetPhase === 'unavailable'
      ? targetPhase
      : null;

  let mainContent: ReactNode;
  if (view === 'settings') {
    mainContent = <SettingsView settings={settings} onSave={saveSettings} notify={notify} />;
  } else if (gateVariant) {
    mainContent = (
      <TargetGate
        variant={gateVariant}
        reason={targetReason}
        onPick={handleOpenPicker}
        onRetry={gateVariant === 'unavailable' ? retryTarget : undefined}
      />
    );
  } else if (targetPhase !== 'ready' || !snapshot) {
    mainContent = <WorkspaceLoading view={view} />;
  } else if (view === 'resources') {
    mainContent = (
      <ResourceView
        key={`resources:${snapshot.tabId}:${snapshot.pageUrl}`}
        snapshot={snapshot}
        watchConnected={watchConnected}
        rescanning={rescanning}
        resetting={resetting}
        onRescan={() => void handleRescan()}
        onReset={() => void handleReset()}
        onOpenParser={() => handleViewChange('parser')}
        onOpenPicker={handleOpenPicker}
        notify={notify}
      />
    );
  } else {
    mainContent = (
      <ParserView
        key={`parser:${snapshot.tabId}:${snapshot.pageUrl}`}
        snapshot={snapshot}
        settings={settings}
        settingsRevision={settingsRevision}
        notify={notify}
        onNavigateSettings={() => handleViewChange('settings')}
        onRecordUpdate={applyParseRecord}
      />
    );
  }

  return (
    <div className="app-shell">
      {compact ? (
        <CompactHeader
          view={view}
          onViewChange={handleViewChange}
          snapshot={snapshot}
          targetPhase={targetPhase}
          onOpenPicker={handleOpenPicker}
          watchConnected={watchConnected}
          isPopup={isPopup}
          onOpenWorkbench={() => void handleOpenWorkbench()}
        />
      ) : (
        <Sidebar
          view={view}
          onViewChange={handleViewChange}
          snapshot={snapshot}
          targetPhase={targetPhase}
          onOpenPicker={handleOpenPicker}
          watchConnected={watchConnected}
          onOpenWorkbench={() => void handleOpenWorkbench()}
        />
      )}

      <main className="app-main" id="main-content" data-view={view}>
        {mainContent}
      </main>

      {pickerOpen && (
        <TargetPicker
          tabs={openTabs}
          loading={tabsLoading}
          error={tabsError}
          currentTabId={selectedTabId}
          onRefresh={() => void loadOpenTabs()}
          onSelect={handleSelectTab}
          onClose={() => setPickerOpen(false)}
        />
      )}

      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
