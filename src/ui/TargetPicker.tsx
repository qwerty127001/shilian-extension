import { useId } from 'react';
import { Check, CircleAlert, Globe, RefreshCw, X } from 'lucide-react';
import type { OpenTabInfo } from '../shared/types';
import { getHostname } from '../shared/url';
import { useDialog } from './hooks';
import { EmptyIllustration } from './Illustrations';
import { BrandMark, Favicon, Spinner } from './Primitives';

interface TargetPickerProps {
  tabs: OpenTabInfo[];
  loading: boolean;
  error: string;
  currentTabId: number | null;
  onRefresh: () => void;
  onSelect: (tab: OpenTabInfo) => void;
  onClose: () => void;
}

function tabLabel(tab: OpenTabInfo): string {
  return tab.title?.trim() || getHostname(tab.url) || '未命名页面';
}

function compactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}`.replace(/\/$/, '');
    return `${parsed.host}${path.length > 1 ? path : ''}`;
  } catch {
    return url;
  }
}

export function TargetPicker({
  tabs,
  loading,
  error,
  currentTabId,
  onRefresh,
  onSelect,
  onClose,
}: TargetPickerProps) {
  const titleId = useId();
  const dialogRef = useDialog<HTMLDivElement>(onClose);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="page-switcher-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="page-switcher-dialog"
        tabIndex={-1}
      >
        <header className="page-switcher-modal__head">
          <span className="page-switcher-modal__mark" aria-hidden="true">
            <BrandMark size={34} />
          </span>
          <div className="page-switcher-modal__heading">
            <span className="eyebrow eyebrow--tight">切换目标</span>
            <h2 id={titleId}>选择一个打开的网页</h2>
          </div>
          <button
            type="button"
            className="icon-btn icon-btn--md"
            onClick={onClose}
            aria-label="关闭页面选择"
            title="关闭"
            data-autofocus
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="page-switcher-modal__body">
          {loading && tabs.length === 0 && (
            <div className="tab-skeleton-list" aria-label="正在读取打开的页面" role="status">
              {[0, 1, 2, 3].map((index) => (
                <div className="tab-skeleton" key={index}>
                  <span className="skeleton skeleton--circle" />
                  <span className="tab-skeleton__lines">
                    <span className="skeleton skeleton--line" />
                    <span className="skeleton skeleton--line skeleton--short" />
                  </span>
                </div>
              ))}
            </div>
          )}

          {error && tabs.length === 0 && (
            <div className="modal-state" role="alert">
              <span className="modal-state__icon modal-state__icon--error" aria-hidden="true">
                <CircleAlert size={24} />
              </span>
              <h3>页面列表没有取回来</h3>
              <p>{error}</p>
              <button type="button" className="btn btn--secondary btn--sm" onClick={onRefresh}>
                <RefreshCw size={14} aria-hidden="true" />
                重新读取
              </button>
            </div>
          )}

          {!loading && !error && tabs.length === 0 && (
            <div className="modal-state">
              <EmptyIllustration variant="target" className="empty-art--modal" />
              <h3>还没有可切换的网页</h3>
              <p>先打开一个普通的 http(s) 网页，再回来刷新列表。</p>
              <button type="button" className="btn btn--secondary btn--sm" onClick={onRefresh}>
                <RefreshCw size={14} aria-hidden="true" />
                刷新列表
              </button>
            </div>
          )}

          {tabs.length > 0 && (
            <>
              {error && (
                <div className="inline-notice inline-notice--error" role="alert">
                  <CircleAlert size={15} aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}
              <div className="tab-option-list" aria-label="可扫描的网页">
                {tabs.map((tab) => {
                  const current = tab.tabId === currentTabId;
                  const title = tabLabel(tab);
                  return (
                    <button
                      key={tab.tabId}
                      type="button"
                      className={`tab-option ${current ? 'is-current' : ''}`}
                      data-testid="page-option"
                      data-tab-id={tab.tabId}
                      onClick={() => onSelect(tab)}
                      title={tab.url}
                    >
                      <span className="tab-option__favicon">
                        <Favicon src={tab.favIconUrl} size={24} />
                      </span>
                      <span className="tab-option__copy">
                        <span className="tab-option__title">{title}</span>
                        <span className="tab-option__url">{compactUrl(tab.url)}</span>
                      </span>
                      {current ? (
                        <span className="tab-option__badge tab-option__badge--current">
                          <Check size={12} strokeWidth={2.4} aria-hidden="true" />
                          当前
                        </span>
                      ) : tab.active ? (
                        <span className="tab-option__badge">活动标签</span>
                      ) : (
                        <Globe size={15} className="tab-option__globe" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <footer className="page-switcher-modal__foot">
          <span>只列出可扫描的 http / https 页面</span>
          <button
            type="button"
            className="text-btn"
            onClick={onRefresh}
            disabled={loading}
            data-testid="refresh-open-tabs"
          >
            {loading ? <Spinner size={13} /> : <RefreshCw size={13} aria-hidden="true" />}
            {loading ? '读取中…' : '刷新列表'}
          </button>
        </footer>
      </div>
    </div>
  );
}
