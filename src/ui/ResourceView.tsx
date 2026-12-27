import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  ArrowUpDown,
  ArrowUpRight,
  ChevronDown,
  CircleAlert,
  CloudDownload,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  FileJson,
  FileSpreadsheet,
  FileText,
  LayoutGrid,
  Layers,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import {
  RESOURCE_KIND_LABELS,
  RESOURCE_KIND_ORDER,
  RESOURCE_SOURCE_LABELS,
} from '../shared/constants';
import { formatBytes, getHostname, isDirectHttpUrl } from '../shared/url';
import type {
  ResourceItem,
  ResourceKind,
  TabSnapshot,
} from '../shared/types';
import {
  copyText,
  errorMessage,
  openUrl,
  requestDownload,
} from './api';
import {
  downloadResourceExport,
  type ExportFormat,
} from './export';
import { formatClock } from './format';
import type { Notify } from './hooks';
import { EmptyIllustration } from './Illustrations';
import { Checkbox, KindIcon, Spinner } from './Primitives';
import { ResourceDrawer } from './ResourceDrawer';

interface ResourceViewProps {
  snapshot: TabSnapshot;
  watchConnected: boolean;
  rescanning: boolean;
  resetting: boolean;
  onRescan: () => void;
  onReset: () => void;
  onOpenParser: () => void;
  onOpenPicker: () => void;
  notify: Notify;
}

type KindFilter = 'all' | ResourceKind;
type SortMode = 'newest' | 'largest' | 'name';

const PAGE_SIZE = 300;
const INITIAL_SELECTION = new Set<string>();

function prettyUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    const tail = `${parsed.pathname}${parsed.search}`;
    return `${parsed.host}${tail === '/' ? '' : tail}`;
  } catch {
    return raw;
  }
}

function ResourceThumb({ item }: { item: ResourceItem }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [item.url]);
  const odd = item.kind === 'video' || item.kind === 'stream';
  const tryImage = item.kind === 'image' || odd;
  const canTry = tryImage && !failed && isDirectHttpUrl(item.url);
  return (
    <span className={`resource-thumb resource-thumb--${item.kind}`} aria-hidden="true">
      {canTry ? (
        <img
          src={item.url}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailed(true)}
        />
      ) : (
        <KindIcon kind={item.kind} size={22} />
      )}
      <span className="resource-thumb__edge" />
    </span>
  );
}

export function ResourceView({
  snapshot,
  watchConnected,
  rescanning,
  resetting,
  onRescan,
  onReset,
  onOpenParser,
  onOpenPicker,
  notify,
}: ResourceViewProps) {
  const resources = useMemo<ResourceItem[]>(
    () => (Array.isArray(snapshot.resources) ? snapshot.resources : []),
    [snapshot.resources],
  );
  const netdiskCount = snapshot.netdisk?.length ?? 0;
  const scanError = snapshot.scanError?.trim() ?? '';

  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [sortMode, setSortMode] = useState<SortMode>('newest');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(INITIAL_SELECTION));
  const [drawerId, setDrawerId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);

  const kindCounts = useMemo(() => {
    const counts = new Map<ResourceKind, number>();
    for (const item of resources) {
      if (!item || !item.kind) continue;
      counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
    }
    return counts;
  }, [resources]);

  const presentKinds = useMemo(
    () => RESOURCE_KIND_ORDER.filter((kind) => (kindCounts.get(kind) ?? 0) > 0),
    [kindCounts],
  );

  const totalBytes = useMemo(
    () =>
      resources.reduce(
        (sum, item) =>
          typeof item.size === 'number' && Number.isFinite(item.size) && item.size > 0
            ? sum + item.size
            : sum,
        0,
      ),
    [resources],
  );

  const normalizedQuery = deferredQuery.trim().toLowerCase();

  const filtered = useMemo(() => {
    const list = resources.filter((item) => {
      if (!item) return false;
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
      if (!normalizedQuery) return true;
      const haystack = [
        item.name ?? '',
        item.url ?? '',
        item.label ?? '',
        item.mime ?? '',
        getHostname(item.url),
      ];
      return haystack.some((value) => value.toLowerCase().includes(normalizedQuery));
    });

    const sorted = [...list];
    if (sortMode === 'largest') {
      sorted.sort((a, b) => {
        const sizeA = typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : -1;
        const sizeB = typeof b.size === 'number' && Number.isFinite(b.size) ? b.size : -1;
        if (sizeB !== sizeA) return sizeB - sizeA;
        return (b.firstSeen ?? 0) - (a.firstSeen ?? 0);
      });
    } else if (sortMode === 'name') {
      sorted.sort((a, b) =>
        (a.name || '').localeCompare(b.name || '', 'zh-CN', {
          numeric: true,
          sensitivity: 'base',
        }),
      );
    } else {
      sorted.sort((a, b) => {
        const seen = (b.firstSeen ?? 0) - (a.firstSeen ?? 0);
        return seen !== 0 ? seen : (b.lastSeen ?? 0) - (a.lastSeen ?? 0);
      });
    }
    return sorted;
  }, [resources, kindFilter, normalizedQuery, sortMode]);

  const filteredIds = useMemo(() => filtered.map((item) => item.id), [filtered]);
  const visibleResources = useMemo(() => filtered.slice(0, visibleLimit), [filtered, visibleLimit]);

  const selectedResources = useMemo(
    () => resources.filter((item) => selectedIds.has(item.id)),
    [resources, selectedIds],
  );

  const selectedFilteredCount = useMemo(() => {
    let count = 0;
    for (const id of filteredIds) if (selectedIds.has(id)) count += 1;
    return count;
  }, [filteredIds, selectedIds]);

  const allFilteredSelected = filtered.length > 0 && selectedFilteredCount === filtered.length;
  const someFilteredSelected = selectedFilteredCount > 0 && !allFilteredSelected;

  const drawerItem = drawerId ? resources.find((item) => item.id === drawerId) ?? null : null;

  // Reset paging when the result set changes or the target switches (the view remounts on switch).
  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [kindFilter, deferredQuery, sortMode, snapshot.tabId]);

  // Drop selections whose resources vanished after a rescan.
  useEffect(() => {
    const valid = new Set(resources.map((item) => item.id));
    setSelectedIds((previous) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of previous) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : previous;
    });
  }, [resources]);

  // Switch back to "all" when a chosen category disappears from the page.
  useEffect(() => {
    if (kindFilter !== 'all' && !(kindCounts.get(kindFilter) ?? 0)) setKindFilter('all');
  }, [kindFilter, kindCounts]);

  // Close stale drawers and export menus.
  useEffect(() => {
    if (drawerId && !resources.some((item) => item.id === drawerId)) setDrawerId(null);
  }, [drawerId, resources]);

  useEffect(() => {
    if (!exportOpen) return;
    const onPointerDown = (event: MouseEvent): void => {
      if (exportRef.current && !exportRef.current.contains(event.target as Node)) {
        setExportOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setExportOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [exportOpen]);

  async function handleCopy(text: string, successMessage = '链接已复制'): Promise<void> {
    if (!text) return;
    const ok = await copyText(text);
    if (ok) notify(successMessage, 'success');
    else notify('复制没有成功，请手动选择链接后复制', 'error');
  }

  async function downloadItems(items: ResourceItem[]): Promise<void> {
    const downloadable = items.filter((item) => isDirectHttpUrl(item.url));
    if (downloadable.length === 0) {
      notify('所选资源里没有可直接下载的 http(s) 链接', 'info');
      return;
    }
    if (downloading) return;
    setDownloading(true);
    try {
      const results = await requestDownload(
        downloadable.map((item) => ({ url: item.url, fileName: item.name })),
        false,
      );
      const started = Array.isArray(results) ? results.filter((result) => result?.ok).length : 0;
      const skipped = downloadable.length - started;
      if (started > 0 && skipped === 0) {
        notify(`已开始下载 ${started} 个资源`, 'success');
      } else if (started > 0) {
        notify(`已开始下载 ${started} 个，${skipped} 个没有启动`, 'info');
      } else {
        notify('下载没有启动，请稍后再试一次', 'error');
      }
    } catch (error) {
      notify(errorMessage(error, '下载请求没有成功，请稍后再试'), 'error');
    } finally {
      setDownloading(false);
    }
  }

  async function openItem(item: ResourceItem): Promise<void> {
    try {
      await openUrl(item.url);
    } catch (error) {
      notify(errorMessage(error, '打开链接没有成功'), 'error');
    }
  }

  function toggleSelection(id: string, checked: boolean): void {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function handleSelectAll(checked: boolean): void {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (checked) for (const id of filteredIds) next.add(id);
      else for (const id of filteredIds) next.delete(id);
      return next;
    });
  }

  function clearFilters(): void {
    setQuery('');
    setKindFilter('all');
  }

  function handleExport(format: ExportFormat): void {
    const target = selectedResources.length > 0 ? selectedResources : filtered;
    if (target.length === 0) {
      setExportOpen(false);
      notify('当前没有可导出的资源', 'info');
      return;
    }
    try {
      downloadResourceExport(target, format);
      setExportOpen(false);
      notify(`已导出 ${target.length} 条资源（${format.toUpperCase()}）`, 'success');
    } catch (error) {
      notify(errorMessage(error, '导出没有成功，请稍后再试'), 'error');
    }
  }

  const pageTitle =
    snapshot.title?.trim() || getHostname(snapshot.pageUrl) || '未命名页面';
  const pageHost = getHostname(snapshot.pageUrl) || '当前页面';
  const hasActiveFilters = kindFilter !== 'all' || query.trim().length > 0;
  const isScanning = Boolean(snapshot.scanInProgress) || rescanning || resetting;
  const exportCount = selectedResources.length > 0 ? selectedResources.length : filtered.length;
  const exportScope = selectedResources.length > 0 ? '所选' : '当前筛选';
  const filteredCountLabel = filtered.length.toLocaleString('zh-CN');
  const selectedCountLabel = selectedResources.length.toLocaleString('zh-CN');

  return (
    <div className="resource-page">
      <header className="page-head">
        <div className="page-head__copy">
          <div className="eyebrow">
            <span className="eyebrow__line" aria-hidden="true" />
            资源工作台 / {pageHost}
          </div>
          <h1 className="page-title" title={pageTitle}>
            {pageTitle}
          </h1>
          <div className="page-head__meta">
            <span className={`live-pill ${watchConnected ? 'is-on' : ''}`}>
              <span className="live-dot" aria-hidden="true" />
              {watchConnected ? '实时采集' : '连接中…'}
            </span>
            <span className="meta-divider" aria-hidden="true" />
            <span>
              {isScanning
                ? '正在扫描页面…'
                : snapshot.scannedAt
                  ? `上次扫描 ${formatClock(snapshot.scannedAt)}`
                  : '等待首次扫描'}
            </span>
          </div>
        </div>
        <div className="page-head__actions">
          <button
            type="button"
            className="btn btn--secondary"
            data-testid="rescan-button"
            onClick={onRescan}
            disabled={rescanning || resetting}
            title="重新扫描当前页面"
          >
            {rescanning ? <Spinner size={15} /> : <RefreshCw size={15} strokeWidth={1.9} aria-hidden="true" />}
            {rescanning ? '扫描中…' : '重新扫描'}
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            data-testid="reset-button"
            onClick={onReset}
            disabled={rescanning || resetting}
            title="清空当前页面的资源并重新扫描"
          >
            {resetting ? <Spinner size={15} /> : <RotateCcw size={15} strokeWidth={1.9} aria-hidden="true" />}
            {resetting ? '重置中…' : '重置列表'}
          </button>
        </div>
      </header>

      <section className="stat-grid" aria-label="当前页面概览">
        <div className="stat-card">
          <div className="stat-card__top">
            <span className="stat-card__icon stat-card__icon--pine" aria-hidden="true">
              <Layers size={17} strokeWidth={1.9} />
            </span>
            <span className="stat-card__label">资源总数</span>
          </div>
          <div className="stat-card__value">
            {resources.length.toLocaleString('zh-CN')}
            <span className="stat-card__unit">项</span>
          </div>
          <p className="stat-card__note">网络与页面静态资源，合并去重</p>
        </div>

        <div className="stat-card">
          <div className="stat-card__top">
            <span className="stat-card__icon stat-card__icon--amber" aria-hidden="true">
              <LayoutGrid size={17} strokeWidth={1.9} />
            </span>
            <span className="stat-card__label">类型覆盖</span>
          </div>
          <div className="stat-card__value">
            {presentKinds.length}
            <span className="stat-card__unit">类</span>
            <span className="stat-card__aside">已捕获 {totalBytes > 0 ? formatBytes(totalBytes) : '—'}</span>
          </div>
          <p className="stat-card__note">
            {presentKinds.length > 0
              ? `含 ${presentKinds
                  .slice(0, 3)
                  .map((kind) => RESOURCE_KIND_LABELS[kind])
                  .join('、')}${presentKinds.length > 3 ? ' 等' : ''}`
              : '等待资源出现'}
          </p>
        </div>

        <button
          type="button"
          className="stat-card stat-card--netdisk"
          onClick={onOpenParser}
          aria-label={`发现 ${netdiskCount} 个网盘链接，前往解析`}
        >
          <span className="stat-card__glow" aria-hidden="true" />
          <div className="stat-card__top">
            <span className="stat-card__icon stat-card__icon--amber-solid" aria-hidden="true">
              <CloudDownload size={17} strokeWidth={1.9} />
            </span>
            <span className="stat-card__label">发现的网盘链接</span>
            <span className="stat-card__arrow" aria-hidden="true">
              <ArrowUpRight size={17} strokeWidth={2} />
            </span>
          </div>
          <div className="stat-card__value">
            {netdiskCount}
            <span className="stat-card__unit">个</span>
          </div>
          <p className="stat-card__note">去直链工坊，换一条可下载的地址</p>
        </button>
      </section>

      {resources.length === 0 ? (
        <section className="resource-card resource-card--empty" aria-label="空资源列表">
          <div className="resource-empty">
            <EmptyIllustration variant="resources" />
            <div className="eyebrow eyebrow--tight resource-empty__eyebrow">
              {scanError ? '页面反馈 / SCAN NOTICE' : '等待第一条资源 / NOTHING YET'}
            </div>
            <h2>{scanError ? '这个页面暂时扫描不到资源' : '这张页面还没留下可拾取的资源'}</h2>
            <p>
              {scanError
                ? `${scanError}。可以重新扫描一次，或换一个普通的 http(s) 网页继续。`
                : '让页面加载、滚动或播放内容，懒加载的图片、字体和接口就会出现在这里。'}
            </p>
            <div className="resource-empty__actions">
              <button
                type="button"
                className="btn btn--primary"
                onClick={onRescan}
                disabled={rescanning || resetting}
              >
                {rescanning ? <Spinner size={15} /> : <RefreshCw size={15} strokeWidth={1.9} aria-hidden="true" />}
                重新扫描
              </button>
              <button type="button" className="btn btn--ghost" onClick={onOpenPicker}>
                切换页面
              </button>
            </div>
          </div>
        </section>
      ) : (
        <>
          {scanError && (
            <div className="inline-notice inline-notice--amber resource-warning" role="status">
              <CircleAlert size={15} aria-hidden="true" />
              <span>最近一次扫描提示：{scanError}</span>
              <button type="button" className="text-btn text-btn--small" onClick={onRescan}>
                重试
              </button>
            </div>
          )}

          <section className="filter-card" aria-label="筛选、导出与批量操作">
            <div className="filter-toolbar">
              <div className="kind-pills" role="group" aria-label="按资源类型筛选">
                <button
                  type="button"
                  className={`kind-pill-btn ${kindFilter === 'all' ? 'is-active' : ''}`}
                  data-testid="kind-filter"
                  data-kind="all"
                  aria-pressed={kindFilter === 'all'}
                  onClick={() => setKindFilter('all')}
                >
                  全部
                  <span className="kind-pill-btn__count">{resources.length}</span>
                </button>
                {presentKinds.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    className={`kind-pill-btn ${kindFilter === kind ? 'is-active' : ''}`}
                    data-testid="kind-filter"
                    data-kind={kind}
                    aria-pressed={kindFilter === kind}
                    onClick={() => setKindFilter(kind)}
                  >
                    <span className={`kind-pill__dot kind-pill__dot--${kind}`} aria-hidden="true" />
                    {RESOURCE_KIND_LABELS[kind]}
                    <span className="kind-pill-btn__count">{kindCounts.get(kind) ?? 0}</span>
                  </button>
                ))}
              </div>

              <div className="filter-tools">
                <div className="search-field">
                  <Search size={15} strokeWidth={1.9} className="search-field__icon" aria-hidden="true" />
                  <input
                    type="search"
                    className="search-field__input"
                    data-testid="search-input"
                    placeholder="搜索名称、URL 或域名…"
                    aria-label="搜索资源"
                    value={query}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => setQuery(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {query && (
                    <button
                      type="button"
                      className="search-field__clear"
                      aria-label="清空搜索"
                      title="清空搜索"
                      onClick={() => setQuery('')}
                    >
                      <X size={13} strokeWidth={2} aria-hidden="true" />
                    </button>
                  )}
                </div>
                <div className="sort-field">
                  <ArrowUpDown size={14} strokeWidth={1.9} className="sort-field__icon" aria-hidden="true" />
                  <select
                    className="sort-field__select"
                    data-testid="sort-select"
                    aria-label="排序方式"
                    value={sortMode}
                    onChange={(event: ChangeEvent<HTMLSelectElement>) =>
                      setSortMode(event.target.value as SortMode)
                    }
                  >
                    <option value="newest">最新发现</option>
                    <option value="largest">体积从大到小</option>
                    <option value="name">名称 A–Z</option>
                  </select>
                  <ChevronDown size={14} className="sort-field__chevron" aria-hidden="true" />
                </div>
              </div>
            </div>

            <div className="selection-row">
              <div className="selection-row__left">
                <label
                  className="check-label"
                  title={`选择当前筛选结果中的全部 ${filteredCountLabel} 项（包括尚未加载显示的条目）`}
                >
                  <Checkbox
                    checked={allFilteredSelected}
                    indeterminate={someFilteredSelected}
                    onChange={handleSelectAll}
                    label={`全选筛选结果（共 ${filteredCountLabel} 项）`}
                    testId="select-all"
                  />
                  <span>全选筛选结果</span>
                </label>
                <span className="selection-count" aria-live="polite">
                  {selectedResources.length > 0 ? (
                    <>
                      已选 <strong>{selectedCountLabel}</strong> 项
                      <span className="selection-count__sep" aria-hidden="true">·</span>
                      筛选结果 <strong>{filteredCountLabel}</strong> 项
                    </>
                  ) : (
                    <>
                      筛选结果 <strong>{filteredCountLabel}</strong> 项
                    </>
                  )}
                </span>
              </div>

              <div className="selection-row__actions">
                {selectedResources.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="btn btn--soft btn--xs"
                      data-testid="batch-copy"
                      onClick={() =>
                        void handleCopy(
                          selectedResources.map((item) => item.url).join('\n'),
                          `已复制 ${selectedResources.length} 条链接`,
                        )
                      }
                    >
                      <Copy size={13} strokeWidth={2} aria-hidden="true" />
                      复制链接
                    </button>
                    <button
                      type="button"
                      className="btn btn--soft btn--xs"
                      data-testid="batch-download"
                      onClick={() => void downloadItems(selectedResources)}
                      disabled={downloading}
                    >
                      {downloading ? (
                        <Spinner size={13} />
                      ) : (
                        <Download size={13} strokeWidth={2} aria-hidden="true" />
                      )}
                      下载
                    </button>
                  </>
                )}

                {selectedResources.length === 0 && hasActiveFilters && (
                  <button
                    type="button"
                    className="text-btn text-btn--small selection-clear-filters"
                    onClick={clearFilters}
                  >
                    <RotateCcw size={12} aria-hidden="true" />
                    清除筛选
                  </button>
                )}

                <div className="export-menu" ref={exportRef}>
                  <button
                    type="button"
                    className="btn btn--soft btn--xs export-button"
                    data-testid="export-button"
                    aria-haspopup="menu"
                    aria-expanded={exportOpen}
                    onClick={() => setExportOpen((previous) => !previous)}
                    disabled={exportCount === 0}
                    title={`导出${exportScope}的 ${exportCount} 条资源`}
                  >
                    <Download size={13} strokeWidth={2} aria-hidden="true" />
                    导出
                    <span className="export-button__scope">{exportScope}</span>
                    <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
                  </button>
                  {exportOpen && (
                    <div className="export-menu__popover" role="menu" aria-label="导出格式">
                      <div className="export-menu__head">
                        <span>导出{exportScope}的 {exportCount} 条资源</span>
                        <small>在本机生成文件</small>
                      </div>
                      <button
                        type="button"
                        role="menuitem"
                        className="export-menu__item"
                        data-testid="export-json"
                        onClick={() => handleExport('json')}
                      >
                        <span className="format-chip format-chip--json" aria-hidden="true">
                          <FileJson size={16} />
                        </span>
                        <span className="export-menu__item-copy">
                          <strong>导出 JSON</strong>
                          <small>完整字段，便于二次处理</small>
                        </span>
                        <span className="format-tag">.json</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="export-menu__item"
                        data-testid="export-csv"
                        onClick={() => handleExport('csv')}
                      >
                        <span className="format-chip format-chip--csv" aria-hidden="true">
                          <FileSpreadsheet size={16} />
                        </span>
                        <span className="export-menu__item-copy">
                          <strong>导出 CSV</strong>
                          <small>名称、地址、类型与来源</small>
                        </span>
                        <span className="format-tag">.csv</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="export-menu__item"
                        data-testid="export-txt"
                        onClick={() => handleExport('txt')}
                      >
                        <span className="format-chip format-chip--txt" aria-hidden="true">
                          <FileText size={16} />
                        </span>
                        <span className="export-menu__item-copy">
                          <strong>导出 TXT</strong>
                          <small>每行一条链接</small>
                        </span>
                        <span className="format-tag">.txt</span>
                      </button>
                    </div>
                  )}
                </div>

                {selectedResources.length > 0 && (
                  <button
                    type="button"
                    className="text-btn text-btn--small selection-clear"
                    onClick={() => setSelectedIds(new Set())}
                  >
                    取消选择
                  </button>
                )}
              </div>
            </div>
          </section>

          <section className="resource-card" aria-label="资源列表">
            <div className="resource-list-head" aria-hidden="true">
              <span />
              <span>资源名称与地址</span>
              <span>大小</span>
              <span>类型</span>
              <span>来源</span>
              <span className="resource-list-head__actions">操作</span>
            </div>

            {visibleResources.length > 0 ? (
              <>
                <ul className="resource-list" aria-label="扫描到的资源">
                  {visibleResources.map((item) => {
                    const selected = selectedIds.has(item.id);
                    const direct = isDirectHttpUrl(item.url);
                    const sources = item.sources ?? [];
                    const shownSources = sources.slice(0, 2);
                    const extraSources = Math.max(0, sources.length - shownSources.length);
                    const name = item.name || '未命名资源';
                    return (
                      <li
                        key={item.id}
                        className={`resource-row ${selected ? 'is-selected' : ''}`}
                        data-testid="resource-row"
                        data-url={item.url}
                        data-kind={item.kind}
                      >
                        <label className="row-check" title="选择资源">
                          <Checkbox
                            checked={selected}
                            onChange={(checked) => toggleSelection(item.id, checked)}
                            label={`选择：${name}`}
                            testId="resource-checkbox"
                          />
                        </label>
                        <button
                          type="button"
                          className="row-hit"
                          tabIndex={-1}
                          aria-label={`查看详情：${name}`}
                          onClick={() => setDrawerId(item.id)}
                        />

                        <div className="row-main">
                          <ResourceThumb item={item} />
                          <div className="row-copy">
                            <span className="row-name" title={name}>
                              {name}
                            </span>
                            <span className="row-url" title={item.url}>
                              {prettyUrl(item.url)}
                            </span>
                          </div>
                        </div>

                        <div className="row-size mono">
                          {typeof item.size === 'number' && item.size >= 0
                            ? formatBytes(item.size)
                            : '—'}
                        </div>

                        <div className="row-kind">
                          <span className={`kind-tag kind-tag--${item.kind}`}>
                            <span className="kind-pill__dot" aria-hidden="true" />
                            {RESOURCE_KIND_LABELS[item.kind] ?? '其他'}
                          </span>
                        </div>

                        <div className="row-sources" title={sources.map((source) => RESOURCE_SOURCE_LABELS[source] ?? source).join(' · ')}>
                          {shownSources.length > 0 ? (
                            <>
                              {shownSources.map((source, index) => (
                                <span
                                  key={`${source}-${index}`}
                                  className={`source-pill source-pill--${source}`}
                                >
                                  {RESOURCE_SOURCE_LABELS[source] ?? source}
                                </span>
                              ))}
                              {extraSources > 0 && (
                                <span className="source-more">+{extraSources}</span>
                              )}
                            </>
                          ) : (
                            <span className="source-more">—</span>
                          )}
                        </div>

                        <div className="row-actions">
                          <button
                            type="button"
                            className="row-action"
                            aria-label={`复制链接：${name}`}
                            title="复制链接"
                            onClick={() => void handleCopy(item.url)}
                          >
                            <Copy size={15} strokeWidth={1.9} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="row-action"
                            aria-label={`下载：${name}`}
                            title={direct ? '下载资源' : '这个地址暂不支持下载'}
                            disabled={!direct}
                            onClick={() => void downloadItems([item])}
                          >
                            <Download size={15} strokeWidth={1.9} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="row-action"
                            aria-label={`在新标签打开：${name}`}
                            title={direct ? '在新标签打开' : '这个地址暂不支持打开'}
                            disabled={!direct}
                            onClick={() => void openItem(item)}
                          >
                            <ExternalLink size={15} strokeWidth={1.9} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="row-action row-action--more"
                            aria-label={`查看详情：${name}`}
                            title="查看详情"
                            onClick={() => setDrawerId(item.id)}
                          >
                            <Ellipsis size={16} strokeWidth={1.9} aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>

                <div className="resource-list-foot">
                  <span className="resource-list-foot__count">
                    已显示 {visibleResources.length.toLocaleString('zh-CN')} /{' '}
                    {filtered.length.toLocaleString('zh-CN')} 项
                  </span>
                  {filtered.length > visibleResources.length ? (
                    <button
                      type="button"
                      className="btn btn--ghost btn--xs"
                      data-testid="load-more"
                      onClick={() => setVisibleLimit((previous) => previous + PAGE_SIZE)}
                    >
                      <ChevronDown size={14} strokeWidth={2} aria-hidden="true" />
                      加载更多
                      <span className="load-more__remain">
                        还有 {(filtered.length - visibleResources.length).toLocaleString('zh-CN')} 项
                      </span>
                    </button>
                  ) : (
                    <span className="resource-list-foot__mark">
                      <span className="resource-list-foot__mark-dot" aria-hidden="true" />
                      已到列表末尾
                    </span>
                  )}
                </div>
              </>
            ) : (
              <div className="resource-empty resource-empty--filtered">
                <EmptyIllustration variant="search" />
                <div className="eyebrow eyebrow--tight resource-empty__eyebrow">
                  没有匹配 / NO MATCH
                </div>
                <h2>没有找到匹配的资源</h2>
                <p>换一个关键词，或清除当前的分类筛选再试一次。</p>
                <button type="button" className="btn btn--secondary btn--sm" onClick={clearFilters}>
                  <RotateCcw size={14} strokeWidth={1.9} aria-hidden="true" />
                  清除筛选
                </button>
              </div>
            )}
          </section>
        </>
      )}

      {drawerItem && (
        <ResourceDrawer
          item={drawerItem}
          onClose={() => setDrawerId(null)}
          onCopy={(text, message) => void handleCopy(text, message)}
          onDownload={(item) => void downloadItems([item])}
          onOpen={(item) => void openItem(item)}
        />
      )}
    </div>
  );
}
