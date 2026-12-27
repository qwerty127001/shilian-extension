import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  Clock3,
  Copy,
  Download,
  ExternalLink,
  FolderClosed,
  FolderOpen,
  Info,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react';
import { classifyResource, formatBytes, getDisplayName, isDirectHttpUrl } from '../shared/url';
import {
  isRecordExpired,
  makeParseKey,
  hintForError,
} from '../shared/parser';
import type { FolderFile, ParseRecord, ResourceKind } from '../shared/types';
import {
  copyText,
  errorMessage,
  openUrl,
  requestDownload,
  rpc,
} from './api';
import { formatDateTime, formatExpiry, truncateText } from './format';
import { useNow, type Notify } from './hooks';
import { KindIcon, Spinner } from './Primitives';

interface ResultPanelProps {
  shareUrl: string;
  pwd: string;
  lookupKey?: string;
  parseResults: Record<string, ParseRecord>;
  loading?: boolean;
  onRetry: () => void;
  onRecordUpdate: (record: ParseRecord) => void;
  notify: Notify;
}

function friendlyFileKind(nameOrUrl: string): ResourceKind {
  const kind = classifyResource(nameOrUrl || '');
  return kind === 'other' ? 'document' : kind;
}

/** Folder entries are navigation placeholders from the parser, never a single file to convert. */
function isSubdirectoryFile(file: Pick<FolderFile, 'fileType' | 'parserUrl'>): boolean {
  if ((file.fileType ?? '').trim().toLowerCase() === 'folder') return true;
  const parserUrl = (file.parserUrl ?? '').trim();
  if (!parserUrl) return false;
  const folderListPath = /\/v2\/getfilelist(?:\/|$)/i;
  try {
    return folderListPath.test(new URL(parserUrl).pathname);
  } catch {
    const pathOnly = parserUrl.split(/[?#]/)[0] ?? '';
    return folderListPath.test(pathOnly);
  }
}

function ExpandableMessage({ text }: { text: string }) {
  const full = text.trim() || '解析服务没有返回更多说明。';
  const shown = full.length > 500 ? `${full.slice(0, 500)}…` : full;
  const canExpand = shown.length > 150;
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="result-error__message-wrap">
      <p
        className={`result-error__message ${canExpand && !expanded ? 'is-clamped' : ''}`}
        title={full}
        data-testid="result-error-message"
      >
        {shown}
      </p>
      {canExpand && (
        <button
          type="button"
          className="text-btn text-btn--small result-error__toggle"
          onClick={() => setExpanded((previous) => !previous)}
          aria-expanded={expanded}
        >
          {expanded ? '收起' : '展开全部'}
          {expanded ? (
            <ChevronUp size={13} aria-hidden="true" />
          ) : (
            <ChevronDown size={13} aria-hidden="true" />
          )}
        </button>
      )}
    </div>
  );
}

export function ResultPanel({
  shareUrl,
  pwd,
  lookupKey,
  parseResults,
  loading = false,
  onRetry,
  onRecordUpdate,
  notify,
}: ResultPanelProps) {
  const resultKey = lookupKey ?? makeParseKey(shareUrl, pwd);
  const record = parseResults?.[resultKey];
  const expiration = record?.expiration;
  const ticking = Boolean(record && typeof expiration === 'number' && Number.isFinite(expiration));
  const now = useNow(1000, ticking);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [resolvingIndex, setResolvingIndex] = useState<number | null>(null);
  const [fileErrors, setFileErrors] = useState<Record<number, string>>({});
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // A different password/URL selects a different result; old per-file UI state must not leak.
  useEffect(() => {
    setResolvingIndex(null);
    setFileErrors({});
    setDownloadBusy(false);
  }, [resultKey]);

  if (loading) {
    return (
      <div className="result-loading" role="status" data-testid="result-loading">
        <div className="result-loading__bar">
          <span className="result-loading__scan" aria-hidden="true" />
        </div>
        <div className="result-loading__copy">
          <Spinner size={15} />
          <span>正在向解析服务换取直链，请稍候…</span>
        </div>
      </div>
    );
  }

  if (!record) return null;

  const expired = isRecordExpired(record, now);
  const rawMessage = record.message?.trim() || '';
  const hint = record.hint?.trim() || (rawMessage ? hintForError(rawMessage) : '');
  // Only add the "missing password" nudge when the service gave no hint of its own and
  // the message is specifically about a required/incorrect extraction code. Generic
  // error descriptions often mention 提取码 in passing and should keep their real hint.
  const pwdMissing =
    !record.hint &&
    !record.pwd &&
    /(提取码|密码|pwd|password).{0,12}(未填写|错误|不正确|为空|必填)|请输入.{0,8}(提取码|密码|pwd|password)/i.test(
      rawMessage,
    );
  const statusForTest = record.status;

  async function copyLink(link: string, message: string): Promise<void> {
    const ok = await copyText(link);
    notify(ok ? message : '复制没有成功，请手动选择链接后复制', ok ? 'success' : 'error');
  }

  async function downloadLink(link: string, fileName?: string): Promise<void> {
    if (!isDirectHttpUrl(link)) {
      notify('这个地址不是可直接下载的 http(s) 链接', 'info');
      return;
    }
    if (downloadBusy) return;
    setDownloadBusy(true);
    try {
      const results = await requestDownload([{ url: link, fileName }], false);
      const first = Array.isArray(results) ? results[0] : undefined;
      if (first?.ok) notify('已开始下载', 'success');
      else if (first?.error) notify(`下载没有启动：${first.error}`, 'error');
      else notify('下载没有启动，请稍后再试', 'error');
    } catch (error) {
      notify(errorMessage(error, '下载请求没有成功，请稍后再试'), 'error');
    } finally {
      if (mountedRef.current) setDownloadBusy(false);
    }
  }

  async function openLink(link: string): Promise<void> {
    try {
      await openUrl(link);
    } catch (error) {
      notify(errorMessage(error, '打开链接没有成功'), 'error');
    }
  }

  async function resolveFolderFile(index: number): Promise<void> {
    if (resolvingIndex !== null || !record) return;
    const selectedFile = record.files?.[index];
    if (selectedFile && isSubdirectoryFile(selectedFile)) {
      notify('暂不支持子目录，请在原分享页打开', 'info');
      return;
    }
    setResolvingIndex(index);
    setFileErrors((previous) => {
      if (!(index in previous)) return previous;
      const next = { ...previous };
      delete next[index];
      return next;
    });
    try {
      const updated = await rpc<ParseRecord>({
        type: 'RESOLVE_FOLDER_FILE',
        key: record.key,
        fileIndex: index,
      });
      onRecordUpdate(updated);
      const resolved = updated.files?.[index];
      if (resolved && !resolved.directLink && !resolved.error) {
        notify('这个文件还没有取得直链，可以稍后再试一次', 'info');
      }
    } catch (error) {
      const message = errorMessage(error, '转换直链没有成功，请稍后再试');
      if (mountedRef.current) {
        setFileErrors((previous) => ({ ...previous, [index]: message }));
      }
    } finally {
      if (mountedRef.current) setResolvingIndex(null);
    }
  }

  // Expired results never expose old direct links as usable actions.
  if (expired) {
    return (
      <div
        className="result-card result-card--expired"
        data-testid="result-panel"
        data-status={statusForTest}
        data-key={resultKey}
      >
        <div className="result-expired" data-testid="result-expired" role="status">
          <span className="result-emblem result-emblem--warning" aria-hidden="true">
            <Clock3 size={22} strokeWidth={1.9} />
          </span>
          <div className="result-expired__copy">
            <strong>直链已过期</strong>
            <p>
              {record.expires
                ? `服务端有效期至 ${record.expires}，这份结果已经超过有效期。`
                : typeof record.expiration === 'number' && record.expiration > 0
                  ? `这份结果在 ${formatDateTime(record.expiration)} 到期。`
                  : '这份结果已经超过有效期。'}
              重新解析后即可继续使用。
            </p>
          </div>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            data-testid="result-retry"
            onClick={onRetry}
          >
            <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
            重新解析
          </button>
        </div>
      </div>
    );
  }

  if (record.status === 'error') {
    return (
      <div
        className="result-card result-card--error"
        data-testid="result-panel"
        data-status="error"
        data-key={resultKey}
      >
        <div className="result-error" data-testid="result-error" role="alert">
          <div className="result-error__head">
            <span className="result-emblem result-emblem--error" aria-hidden="true">
              <CircleAlert size={21} strokeWidth={1.9} />
            </span>
            <div>
              <div className="result-kicker">解析未完成</div>
              <strong className="result-error__title">这次没有拿到直链</strong>
            </div>
          </div>
          <ExpandableMessage text={rawMessage || '解析服务没有返回可用直链，请稍后再试。'} />
          {(hint || pwdMissing) && (
            <div className="result-hint">
              <Info size={14} strokeWidth={1.9} aria-hidden="true" />
              <span>
                {pwdMissing ? '这条分享可能需要提取码，补充后再试一次。' : hint}
              </span>
            </div>
          )}
          <div className="result-error__actions">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              data-testid="result-retry"
              onClick={onRetry}
            >
              <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
              重试
            </button>
            <span className="result-error__meta">
              解析服务于 {formatDateTime(record.updatedAt)} 返回
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (record.status === 'folder') {
    const allFiles = Array.isArray(record.files) ? record.files : [];
    const shownFiles = allFiles.slice(0, 50);
    const subdirectoryCount = allFiles.filter(isSubdirectoryFile).length;
    const convertibleCount = allFiles.length - subdirectoryCount;
    const expiryText = formatExpiry(record, now);
    return (
      <div
        className="result-card result-card--folder"
        data-testid="result-panel"
        data-status="folder"
        data-key={resultKey}
      >
        <div className="result-folder-head">
          <span className="result-emblem result-emblem--folder" aria-hidden="true">
            <FolderOpen size={22} strokeWidth={1.8} />
          </span>
          <div className="result-folder-head__copy">
            <div className="result-kicker">
              文件夹结果
              {record.cacheHit && <span className="result-cache">缓存命中</span>}
            </div>
            <strong className="result-folder-title">
              {record.fileName?.trim() || '分享文件夹'}
              <span className="result-folder-count">
                {convertibleCount} 个文件
                {subdirectoryCount > 0 ? ` · ${subdirectoryCount} 个子目录` : ''}
              </span>
            </strong>
            <div className="result-file-meta">
              <span className="result-expiry">
                <Clock3 size={13} strokeWidth={1.9} aria-hidden="true" />
                {expiryText}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            onClick={onRetry}
            aria-label="重新解析文件夹"
            title="重新解析文件夹"
            data-testid="result-retry"
          >
            <RefreshCw size={15} strokeWidth={1.9} aria-hidden="true" />
          </button>
        </div>

        {allFiles.length === 0 ? (
          <div className="folder-empty">
            <p>解析结果里没有可列出的文件。</p>
            <button type="button" className="btn btn--secondary btn--sm" onClick={onRetry}>
              <RefreshCw size={14} aria-hidden="true" />
              重新解析
            </button>
          </div>
        ) : (
          <div className="folder-list" role="list" aria-label="文件夹文件列表">
            {shownFiles.map((file, index) => {
              const subdirectory = isSubdirectoryFile(file);
              const direct =
                !subdirectory && file.directLink && isDirectHttpUrl(file.directLink)
                  ? file.directLink
                  : '';
              const localError = subdirectory ? '' : fileErrors[index] || file.error || '';
              const resolving = !subdirectory && resolvingIndex === index;
              const busy = resolvingIndex !== null;
              const warning =
                !subdirectory && Boolean(file.needDownloader || file.hasDownloadHeaders);
              const fileKind: ResourceKind = subdirectory
                ? 'other'
                : friendlyFileKind(file.fileName || file.parserUrl || '');
              const sizeLabel =
                file.sizeStr?.trim() ||
                (typeof file.size === 'number' && file.size >= 0 ? formatBytes(file.size) : '—');
              const warningText = file.hasDownloadHeaders
                ? file.needDownloader
                  ? '需解析器请求头，建议使用下载命令'
                  : '该直链需解析器配套请求头'
                : '此文件需下载器';
              return (
                <div
                  className={`folder-file ${
                    subdirectory ? 'is-subdirectory' : direct ? 'is-ready' : ''
                  }`}
                  key={`${file.fileName}-${index}`}
                  data-testid="folder-file-row"
                  data-index={index}
                  data-entry-type={subdirectory ? 'subdirectory' : 'file'}
                  role="listitem"
                >
                  <span className="folder-file__icon" aria-hidden="true">
                    {subdirectory ? (
                      <FolderClosed size={18} strokeWidth={1.8} />
                    ) : (
                      <KindIcon kind={fileKind} size={18} />
                    )}
                  </span>
                  <div className="folder-file__main">
                    <div className="folder-file__name" title={file.fileName}>
                      {file.fileName || `文件 ${index + 1}`}
                    </div>
                    <div className="folder-file__meta">
                      {!subdirectory && <span>{sizeLabel}</span>}
                      {!subdirectory && file.fileType && (
                        <>
                          <span className="meta-dot" aria-hidden="true" />
                          <span>{file.fileType}</span>
                        </>
                      )}
                      {subdirectory && (
                        <>
                          <span className="folder-subdir-chip">
                            <FolderClosed size={11} strokeWidth={1.9} aria-hidden="true" />
                            子目录
                          </span>
                          <span className="meta-dot" aria-hidden="true" />
                          <span>暂不支持直接转换</span>
                        </>
                      )}
                      {warning && (
                        <span
                          className="folder-warning"
                          data-testid="folder-warning"
                          title={warningText}
                        >
                          <TriangleAlert size={11} strokeWidth={2} aria-hidden="true" />
                          {file.hasDownloadHeaders ? '需解析器请求头' : '需下载器'}
                        </span>
                      )}
                    </div>
                    {direct && (
                      <div className="folder-file__direct mono" title={direct}>
                        {direct}
                      </div>
                    )}
                    {subdirectory && (
                      <p className="folder-file__subdir-note" data-testid="folder-subdir-note">
                        暂不支持子目录，请在原分享页打开。
                      </p>
                    )}
                    {warning && (
                      <p className="folder-file__warning-copy">{warningText}，浏览器直接下载可能失败。</p>
                    )}
                    {localError && (
                      <div className="folder-file__error" title={localError}>
                        <CircleAlert size={12} strokeWidth={2} aria-hidden="true" />
                        <span>{truncateText(localError, 180)}</span>
                      </div>
                    )}
                  </div>
                  <div className="folder-file__actions">
                    {subdirectory ? (
                      <button
                        type="button"
                        className="mini-action mini-action--subdir"
                        data-testid="folder-subdir-button"
                        disabled
                        aria-label={`子目录（暂不支持转换）：${file.fileName || '未命名子目录'}`}
                        title="暂不支持子目录，请在原分享页打开"
                      >
                        <FolderClosed size={13} strokeWidth={1.9} aria-hidden="true" />
                        <span>子目录</span>
                      </button>
                    ) : direct ? (
                      <>
                        <button
                          type="button"
                          className="mini-action mini-action--primary"
                          data-testid="folder-copy-link"
                          onClick={() =>
                            void copyLink(direct, `已复制「${file.fileName || '文件'}」的直链`)
                          }
                          aria-label={`复制直链：${file.fileName}`}
                          title="复制直链"
                        >
                          <Copy size={13} strokeWidth={2} aria-hidden="true" />
                          <span>复制</span>
                        </button>
                        <button
                          type="button"
                          className="mini-action"
                          data-testid="folder-download-link"
                          onClick={() => void downloadLink(direct, file.fileName)}
                          disabled={downloadBusy}
                          aria-label={`下载：${file.fileName}`}
                          title="下载文件"
                        >
                          <Download size={13} strokeWidth={2} aria-hidden="true" />
                          <span>下载</span>
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn--sm"
                          onClick={() => void openLink(direct)}
                          aria-label={`打开直链：${file.fileName}`}
                          title="打开直链"
                        >
                          <ExternalLink size={14} strokeWidth={1.9} aria-hidden="true" />
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="mini-action mini-action--resolve"
                        data-testid="folder-resolve-button"
                        onClick={() => void resolveFolderFile(index)}
                        disabled={busy}
                        aria-label={`${localError ? '重试' : '转换直链'}：${file.fileName}`}
                        title={localError ? '再试一次，把这个文件转成直链' : '把这个文件转成直链'}
                      >
                        {resolving ? (
                          <Spinner size={13} />
                        ) : (
                          <RefreshCw size={13} strokeWidth={2} aria-hidden="true" />
                        )}
                        {resolving ? '转换中…' : localError ? '重试' : '转直链'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {allFiles.length > 50 && (
          <div className="folder-limit-note">
            当前显示前 50 项，共 {allFiles.length} 项
            {subdirectoryCount > 0
              ? `（${convertibleCount} 个可转换文件、${subdirectoryCount} 个子目录）`
              : ''}
            。
          </div>
        )}
      </div>
    );
  }

  // Successful single-file result (or a malformed success response without a usable link).
  const link = record.directLink?.trim() || '';
  if (!isDirectHttpUrl(link)) {
    return (
      <div
        className="result-card result-card--error"
        data-testid="result-panel"
        data-status="error"
        data-key={resultKey}
      >
        <div className="result-error" data-testid="result-error" role="alert">
          <div className="result-error__head">
            <span className="result-emblem result-emblem--error" aria-hidden="true">
              <CircleAlert size={21} strokeWidth={1.9} />
            </span>
            <div>
              <div className="result-kicker">结果不完整</div>
              <strong className="result-error__title">解析服务没有返回可用的直链</strong>
            </div>
          </div>
          <p className="result-error__message">
            解析结果显示已完成，但里面的下载地址不是有效的 http(s) 链接。请重新解析一次。
          </p>
          <div className="result-error__actions">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              data-testid="result-retry"
              onClick={onRetry}
            >
              <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
              重试
            </button>
          </div>
        </div>
      </div>
    );
  }

  const fileName =
    record.fileName?.trim() || getDisplayName(link) || '未命名文件';
  const sizeLabel =
    record.sizeStr?.trim() ||
    (typeof record.size === 'number' && record.size >= 0 ? formatBytes(record.size) : '—');
  const expiryText = formatExpiry(record, now);
  const needsSpecialDownload = Boolean(record.needDownloader || record.hasDownloadHeaders);
  const fileKind = friendlyFileKind(record.fileName || link);

  return (
    <div
      className="result-card result-card--success"
      data-testid="result-panel"
      data-status={record.status}
      data-key={resultKey}
    >
      <div className="result-success-head">
        <span className="result-emblem result-emblem--success" aria-hidden="true">
          <KindIcon kind={fileKind} size={22} />
        </span>
        <div className="result-success-head__copy">
          <div className="result-kicker">
            <CircleCheck size={14} strokeWidth={2} aria-hidden="true" />
            直链已就绪
            {record.cacheHit && <span className="result-cache">缓存命中</span>}
          </div>
          <div
            className="result-file-name"
            data-testid="result-file-name"
            title={fileName}
          >
            {fileName}
          </div>
          <div className="result-file-meta">
            <span>{sizeLabel}</span>
            <span className="meta-dot" aria-hidden="true" />
            <span className="result-expiry" title={record.expires || ''}>
              <Clock3 size={13} strokeWidth={1.9} aria-hidden="true" />
              {expiryText}
            </span>
          </div>
        </div>
      </div>

      <div className="result-link-box">
        <span className="result-link-label">DIRECT LINK</span>
        <code
          className="result-direct-link mono"
          data-testid="result-direct-link"
          data-url={link}
          title={link}
        >
          {link}
        </code>
      </div>

      {needsSpecialDownload && (
        <div className="result-warning" data-testid="result-warning" role="note">
          <TriangleAlert size={16} strokeWidth={1.9} aria-hidden="true" />
          <span>
            该直链需要解析器配套请求头，浏览器直接下载可能失败；可尝试打开链接，或在自建解析服务中获取下载命令。
          </span>
        </div>
      )}

      <div className="result-actions">
        <button
          type="button"
          className="btn btn--primary btn--sm"
          data-testid="result-copy-link"
          onClick={() => void copyLink(link, '直链已复制')}
        >
          <Copy size={14} strokeWidth={2} aria-hidden="true" />
          复制直链
        </button>
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          data-testid="result-download-link"
          onClick={() => void downloadLink(link, fileName)}
          disabled={downloadBusy}
        >
          {downloadBusy ? (
            <Spinner size={14} />
          ) : (
            <Download size={14} strokeWidth={1.9} aria-hidden="true" />
          )}
          下载
        </button>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          data-testid="result-open-link"
          onClick={() => void openLink(link)}
        >
          <ExternalLink size={14} strokeWidth={1.9} aria-hidden="true" />
          打开
        </button>
        <button
          type="button"
          className="icon-btn icon-btn--sm result-reparse"
          onClick={onRetry}
          aria-label="重新解析"
          title="重新解析"
          data-testid="result-reparse"
        >
          <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
