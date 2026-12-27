import { useId, useState } from 'react';
import {
  CircleAlert,
  Copy,
  Download,
  ExternalLink,
  Music,
  X,
} from 'lucide-react';
import {
  RESOURCE_KIND_LABELS,
  RESOURCE_SOURCE_LABELS,
} from '../shared/constants';
import { formatBytes, getHostname, isDirectHttpUrl } from '../shared/url';
import type { ResourceItem } from '../shared/types';
import { formatLongDateTime } from './format';
import { useDialog } from './hooks';
import { KindIcon } from './Primitives';

interface ResourceDrawerProps {
  item: ResourceItem;
  onClose: () => void;
  onCopy: (text: string, successMessage?: string) => void;
  onDownload: (item: ResourceItem) => void;
  onOpen: (item: ResourceItem) => void;
}

function PreviewFallback({
  item,
  failed,
}: {
  item: ResourceItem;
  failed: boolean;
}) {
  const stream = item.kind === 'stream';
  return (
    <div className="preview-fallback">
      <span className="preview-fallback__icon" aria-hidden="true">
        <KindIcon kind={item.kind} size={40} />
      </span>
      <strong>
        {failed
          ? '这个资源暂时没有可预览的版本'
          : stream
            ? '流媒体清单交给播放器'
            : `${RESOURCE_KIND_LABELS[item.kind] ?? '其他'}资源`}
      </strong>
      <span>
        {failed
          ? '来源站点可能限制了预览。复制链接后，可以在新标签页里再试一次。'
          : stream
            ? '这里不直接播放播放列表；可复制链接，或在支持 HLS / DASH 的播放器里打开。'
            : '这类资源以链接与元数据为主，复制或在新标签页打开即可继续使用。'}
      </span>
    </div>
  );
}

function ResourcePreview({ item }: { item: ResourceItem }) {
  const [failed, setFailed] = useState(false);
  const direct = isDirectHttpUrl(item.url);

  if (!direct || failed) {
    return (
      <div className="preview-shell preview-shell--fallback">
        <PreviewFallback item={item} failed={failed} />
      </div>
    );
  }

  if (item.kind === 'image') {
    return (
      <div className="preview-shell">
        <img
          data-testid="preview-image"
          className="preview-image"
          src={item.url}
          alt={item.label?.trim() || item.name}
          onError={() => setFailed(true)}
        />
      </div>
    );
  }

  if (item.kind === 'video') {
    return (
      <div className="preview-shell">
        <video
          data-testid="preview-video"
          className="preview-video"
          src={item.url}
          controls
          preload="metadata"
          playsInline
          onError={() => setFailed(true)}
        >
          当前浏览器不支持直接预览这个视频。
        </video>
      </div>
    );
  }

  if (item.kind === 'audio') {
    return (
      <div className="preview-shell preview-shell--audio">
        <div className="preview-audio-art" aria-hidden="true">
          <span className="preview-audio-art__ring" />
          <Music size={38} strokeWidth={1.5} />
        </div>
        <audio
          data-testid="preview-audio"
          className="preview-audio"
          src={item.url}
          controls
          preload="metadata"
          onError={() => setFailed(true)}
        >
          当前浏览器不支持直接预览这段音频。
        </audio>
      </div>
    );
  }

  return (
    <div className="preview-shell preview-shell--fallback">
      <PreviewFallback item={item} failed={false} />
    </div>
  );
}

export function ResourceDrawer({
  item,
  onClose,
  onCopy,
  onDownload,
  onOpen,
}: ResourceDrawerProps) {
  const titleId = useId();
  const dialogRef = useDialog<HTMLElement>(onClose);
  const direct = isDirectHttpUrl(item.url);
  const sources = item.sources?.length ? item.sources : [];
  const host = getHostname(item.url) || '—';

  return (
    <div
      className="drawer-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        ref={dialogRef}
        className="detail-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="resource-detail"
        tabIndex={-1}
      >
        <header className="detail-drawer__head">
          <div>
            <div className="eyebrow eyebrow--tight">
              <span className="eyebrow__line" aria-hidden="true" />
              资源详情 / RESOURCE
            </div>
            <span className="detail-drawer__kind">
              <KindIcon kind={item.kind} size={14} />
              {RESOURCE_KIND_LABELS[item.kind] ?? '其他'}
            </span>
          </div>
          <button
            type="button"
            className="icon-btn icon-btn--md"
            onClick={onClose}
            aria-label="关闭资源详情"
            title="关闭"
            data-autofocus
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="detail-drawer__scroll">
          <ResourcePreview key={`${item.id}:${item.url}`} item={item} />

          <section className="detail-summary">
            <h2 id={titleId} className="detail-title">
              {item.name || '未命名资源'}
            </h2>
            {item.label && item.label.trim() && item.label.trim() !== item.name && (
              <p className="detail-caption">{item.label.trim()}</p>
            )}
          </section>

          <section className="detail-url-card" aria-label="资源地址">
            <div className="detail-url-card__head">
              <span>资源地址</span>
              <button
                type="button"
                className="text-btn text-btn--small"
                onClick={() => onCopy(item.url, '资源链接已复制')}
                aria-label={`复制资源地址：${item.name}`}
                title="复制链接"
              >
                <Copy size={13} aria-hidden="true" />
                复制
              </button>
            </div>
            <code className="detail-url" title={item.url}>
              {item.url}
            </code>
          </section>

          <dl className="detail-meta-grid">
            <div className="detail-meta">
              <dt>类型</dt>
              <dd>{RESOURCE_KIND_LABELS[item.kind] ?? item.kind}</dd>
            </div>
            <div className="detail-meta">
              <dt>大小</dt>
              <dd className="mono">
                {typeof item.size === 'number' && item.size >= 0 ? formatBytes(item.size) : '—'}
              </dd>
            </div>
            <div className="detail-meta">
              <dt>MIME</dt>
              <dd className="mono detail-meta__ellipsis" title={item.mime || '未提供'}>
                {item.mime || '—'}
              </dd>
            </div>
            <div className="detail-meta">
              <dt>状态</dt>
              <dd>
                {typeof item.status === 'number' ? (
                  <span
                    className={`status-code ${
                      item.status >= 400 ? 'status-code--error' : 'status-code--ok'
                    }`}
                  >
                    {item.status}
                    {item.fromCache ? ' · 缓存' : ''}
                  </span>
                ) : item.fromCache ? (
                  '来自缓存'
                ) : (
                  '—'
                )}
              </dd>
            </div>
            <div className="detail-meta detail-meta--wide">
              <dt>来源</dt>
              <dd className="detail-sources">
                {sources.length > 0 ? (
                  sources.map((source) => (
                    <span key={source} className={`source-pill source-pill--${source}`}>
                      {RESOURCE_SOURCE_LABELS[source] ?? source}
                    </span>
                  ))
                ) : (
                  <span>—</span>
                )}
                {item.via && <span className="detail-via">via {item.via}</span>}
              </dd>
            </div>
            <div className="detail-meta">
              <dt>请求类型</dt>
              <dd className="mono">{item.requestType || '—'}</dd>
            </div>
            <div className="detail-meta">
              <dt>协议</dt>
              <dd className="mono">{item.protocol || '—'}</dd>
            </div>
            <div className="detail-meta detail-meta--wide">
              <dt>主机</dt>
              <dd className="mono detail-meta__ellipsis" title={host}>
                {host}
              </dd>
            </div>
            <div className="detail-meta">
              <dt>首次发现</dt>
              <dd className="mono">{formatLongDateTime(item.firstSeen)}</dd>
            </div>
            <div className="detail-meta">
              <dt>最近出现</dt>
              <dd className="mono">{formatLongDateTime(item.lastSeen)}</dd>
            </div>
          </dl>

          {!direct && (
            <div className="inline-notice inline-notice--amber">
              <CircleAlert size={15} aria-hidden="true" />
              <span>这是一个非 http(s) 地址，可以直接复制，下载与打开只对普通网页资源开放。</span>
            </div>
          )}
        </div>

        <footer className="detail-drawer__foot">
          <button
            type="button"
            className="btn btn--primary detail-drawer__primary"
            onClick={() => onCopy(item.url, '资源链接已复制')}
          >
            <Copy size={15} aria-hidden="true" />
            复制链接
          </button>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => onDownload(item)}
            disabled={!direct}
            title={direct ? '下载资源' : '这个地址暂不支持下载'}
          >
            <Download size={15} aria-hidden="true" />
            下载
          </button>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => onOpen(item)}
            disabled={!direct}
            title={direct ? '在新标签页打开' : '这个地址暂不支持打开'}
          >
            <ExternalLink size={15} aria-hidden="true" />
            新标签打开
          </button>
        </footer>
      </aside>
    </div>
  );
}
