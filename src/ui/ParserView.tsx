import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  BadgeCheck,
  BookOpen,
  CircleAlert,
  Clock3,
  Copy,
  ExternalLink,
  Globe,
  Link as LinkIcon,
  ListChecks,
  LockKeyhole,
  RefreshCw,
  Server,
  Settings2,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  PROVIDER_GITHUB_LABEL,
  PROVIDER_GITHUB_URL,
} from '../shared/constants';
import {
  detectNetdisk,
  makeParseKey,
} from '../shared/netdisk';
import {
  isRecordExpired,
  resolveParserOrigin,
} from '../shared/parser';
import {
  isDirectHttpUrl,
} from '../shared/url';
import type {
  NetdiskCandidate,
  ParseRecord,
  ParserTestResult,
  Settings,
  TabSnapshot,
} from '../shared/types';
import {
  cacheParserTest,
  copyText,
  errorMessage,
  getCachedParserTest,
  openUrl,
  rpc,
} from './api';
import { compactCount, truncateText } from './format';
import type { Notify } from './hooks';
import { EmptyIllustration } from './Illustrations';
import { Spinner } from './Primitives';
import { ResultPanel } from './ResultPanel';
import { PUBLIC_PARSER_ORIGIN } from '../shared/constants';

interface ParserViewProps {
  snapshot: TabSnapshot;
  settings: Settings;
  settingsRevision: number;
  notify: Notify;
  onNavigateSettings: () => void;
  onRecordUpdate: (record: ParseRecord) => void;
}

interface TestState {
  origin: string;
  status: 'loading' | 'done';
  result?: ParserTestResult;
}

interface BatchProgress {
  total: number;
  current: number;
  done: number;
}

const MAX_MANUAL_RESULTS = 4;
const FOUND_BY_LABELS: Record<NetdiskCandidate['foundBy'], string> = {
  anchor: '页面链接',
  text: '页面文本',
  attribute: '页面属性',
};

function removeKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function describeStats(result?: ParserTestResult): string {
  if (!result) return '等待检测结果';
  const parts: string[] = [];
  if (typeof result.latencyMs === 'number' && Number.isFinite(result.latencyMs)) {
    parts.push(`延迟 ${Math.max(0, Math.round(result.latencyMs))} ms`);
  }
  if (typeof result.parserTotal === 'number' && Number.isFinite(result.parserTotal)) {
    parts.push(`解析器 ${result.parserTotal} 个`);
  }
  if (typeof result.total === 'number' && Number.isFinite(result.total)) {
    parts.push(`累计解析 ${compactCount(result.total)} 次`);
  }
  return parts.length > 0 ? parts.join(' · ') : '节点已回应';
}

function foundByCopy(value: NetdiskCandidate['foundBy']): string {
  return FOUND_BY_LABELS[value] ?? '页面识别';
}

export function ParserView({
  snapshot,
  settings,
  settingsRevision,
  notify,
  onNavigateSettings,
  onRecordUpdate,
}: ParserViewProps) {
  const resolvedOrigin = useMemo(() => {
    try {
      return resolveParserOrigin(settings);
    } catch {
      return PUBLIC_PARSER_ORIGIN;
    }
  }, [settings]);

  const [testState, setTestState] = useState<TestState>(() => {
    const cached = getCachedParserTest(resolvedOrigin);
    return cached
      ? { origin: resolvedOrigin, status: 'done', result: cached }
      : { origin: resolvedOrigin, status: 'loading' };
  });
  const testSeqRef = useRef(0);
  const testScopeRef = useRef(`${settingsRevision}:${resolvedOrigin}`);

  const runTest = useCallback(async (origin: string): Promise<void> => {
    const seq = ++testSeqRef.current;
    setTestState({ origin, status: 'loading' });
    let result: ParserTestResult;
    try {
      const raw = await rpc<ParserTestResult>({ type: 'TEST_PARSER', origin });
      if (raw && typeof raw === 'object') {
        result = {
          ...raw,
          origin: raw.origin || origin,
          ok: Boolean(raw.ok),
          message: raw.message || (raw.ok ? '服务在线' : '服务离线'),
        };
      } else {
        result = { ok: false, origin, message: '解析服务返回了无效的检测结果' };
      }
    } catch (error) {
      result = {
        ok: false,
        origin,
        message: errorMessage(error, '解析服务检测没有通过，请稍后再试'),
      };
    }
    cacheParserTest(origin, result);
    if (seq === testSeqRef.current) {
      setTestState({ origin, status: 'done', result });
    }
  }, []);

  useEffect(
    () => () => {
      testSeqRef.current += 1;
    },
    [],
  );

  useEffect(() => {
    const scope = `${settingsRevision}:${resolvedOrigin}`;
    const cached = getCachedParserTest(resolvedOrigin);
    if (cached && testScopeRef.current === scope) {
      setTestState({ origin: resolvedOrigin, status: 'done', result: cached });
      return;
    }
    testScopeRef.current = scope;
    void runTest(resolvedOrigin);
  }, [resolvedOrigin, settingsRevision, runTest]);

  const currentTest = testState.origin === resolvedOrigin ? testState : null;
  const testLoading = !currentTest || currentTest.status === 'loading';
  const testResult = currentTest?.result;
  const testFailed = !testLoading && Boolean(testResult) && !testResult?.ok;
  const modeLabel = settings.parserMode === 'custom' ? '自建节点' : '公共节点';

  const candidates = useMemo<NetdiskCandidate[]>(
    () => (Array.isArray(snapshot.netdisk) ? snapshot.netdisk : []),
    [snapshot.netdisk],
  );
  const parseResults = snapshot.parseResults ?? {};

  const [manualUrl, setManualUrl] = useState('');
  const [manualPwd, setManualPwd] = useState('');
  const [manualError, setManualError] = useState('');
  const [manualPendingKey, setManualPendingKey] = useState<string | null>(null);
  const [manualResults, setManualResults] = useState<string[]>([]);
  const [pwdDrafts, setPwdDrafts] = useState<Record<string, string>>({});
  const [pendingByCandidate, setPendingByCandidate] = useState<Record<string, string>>({});
  const [parseErrors, setParseErrors] = useState<Record<string, string>>({});
  const [batch, setBatch] = useState<BatchProgress | null>(null);

  const manualInputRef = useRef<HTMLInputElement>(null);
  const manualUrlRef = useRef(manualUrl);
  const manualPwdRef = useRef(manualPwd);
  const snapshotRef = useRef(snapshot);
  const onRecordUpdateRef = useRef(onRecordUpdate);
  const notifyRef = useRef(notify);
  const batchTokenRef = useRef(0);
  const mountedRef = useRef(true);
  snapshotRef.current = snapshot;
  onRecordUpdateRef.current = onRecordUpdate;
  notifyRef.current = notify;
  manualUrlRef.current = manualUrl;
  manualPwdRef.current = manualPwd;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      batchTokenRef.current += 1;
    };
  }, []);

  // Add drafts for newly discovered candidates, keep user edits, and drop vanished ones.
  useEffect(() => {
    setPwdDrafts((previous) => {
      const next: Record<string, string> = {};
      let changed = false;
      for (const candidate of candidates) {
        if (!candidate || !candidate.id) continue;
        if (Object.prototype.hasOwnProperty.call(previous, candidate.id)) {
          next[candidate.id] = previous[candidate.id];
        } else {
          next[candidate.id] = candidate.pwd ?? '';
          changed = true;
        }
      }
      const previousKeys = Object.keys(previous);
      const nextKeys = Object.keys(next);
      if (previousKeys.length !== nextKeys.length) {
        changed = true;
      } else {
        for (const key of nextKeys) {
          if (previous[key] !== next[key]) {
            changed = true;
            break;
          }
        }
      }
      return changed ? next : previous;
    });
  }, [candidates]);

  const detectedPreview = useMemo(() => {
    const raw = manualUrl.trim();
    if (!raw) return null;
    try {
      return detectNetdisk(raw);
    } catch {
      return null;
    }
  }, [manualUrl]);

  const manualRecords = useMemo(
    () =>
      manualResults
        .map((key) => parseResults[key])
        .filter((record): record is ParseRecord => Boolean(record)),
    [manualResults, parseResults],
  );

  async function copyShare(url: string): Promise<void> {
    const ok = await copyText(url);
    notify(ok ? '分享链接已复制' : '复制没有成功，请手动选择链接后复制', ok ? 'success' : 'error');
  }

  async function openExternal(url: string): Promise<void> {
    try {
      await openUrl(url);
    } catch (error) {
      notify(errorMessage(error, '打开链接没有成功'), 'error');
    }
  }

  async function parseManual(
    rawUrl: string,
    rawPwd: string,
    syncInputs: boolean,
  ): Promise<void> {
    const inputUrl = rawUrl.trim();
    if (!inputUrl) {
      setManualError('请先粘贴一个分享链接');
      return;
    }
    if (!isDirectHttpUrl(inputUrl)) {
      setManualError('请输入有效的 http(s) 分享链接');
      return;
    }
    let detected: ReturnType<typeof detectNetdisk> = null;
    try {
      detected = detectNetdisk(inputUrl);
    } catch {
      detected = null;
    }
    const shareUrl = detected?.url || inputUrl;
    let pwd = rawPwd.trim();
    if (!pwd && detected?.pwd) pwd = detected.pwd;
    const key = makeParseKey(shareUrl, pwd);

    setManualError('');
    setManualPendingKey(key);
    try {
      const record = await rpc<ParseRecord>({
        type: 'PARSE_SHARE',
        url: shareUrl,
        pwd: pwd || undefined,
      });
      onRecordUpdateRef.current(record);
      if (!mountedRef.current) return;
      setManualResults((previous) =>
        [record.key, ...previous.filter((entry) => entry !== record.key)].slice(
          0,
          MAX_MANUAL_RESULTS,
        ),
      );
      // Never overwrite input edits made while this request was in flight.
      if (syncInputs && manualUrlRef.current === rawUrl && manualPwdRef.current === rawPwd) {
        setManualUrl(shareUrl);
        setManualPwd(pwd);
      }
    } catch (error) {
      if (mountedRef.current) {
        setManualError(errorMessage(error, '解析请求没有成功，请稍后再试'));
      }
    } finally {
      if (mountedRef.current) {
        setManualPendingKey((previous) => (previous === key ? null : previous));
      }
    }
  }

  function handleManualSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (manualPendingKey !== null) return;
    void parseManual(manualUrl, manualPwd, true);
  }

  function handleManualRetry(key: string): void {
    if (manualPendingKey !== null) return;
    const record = snapshotRef.current.parseResults?.[key];
    if (!record) return;
    setManualUrl(record.shareUrl || '');
    setManualPwd(record.pwd || '');
    // Inputs were already populated above; completion must not clobber later edits.
    void parseManual(record.shareUrl || '', record.pwd || '', false);
  }

  async function parseCandidate(candidate: NetdiskCandidate): Promise<void> {
    if (batch || pendingByCandidate[candidate.id]) return;
    const pwd = pwdDrafts[candidate.id] ?? candidate.pwd ?? '';
    const key = makeParseKey(candidate.url, pwd);
    setParseErrors((previous) => removeKey(previous, candidate.id));
    setPendingByCandidate((previous) => ({ ...previous, [candidate.id]: key }));
    try {
      const record = await rpc<ParseRecord>({
        type: 'PARSE_SHARE',
        url: candidate.url,
        pwd: pwd || undefined,
      });
      onRecordUpdateRef.current(record);
      if (mountedRef.current) {
        setParseErrors((previous) => removeKey(previous, candidate.id));
      }
    } catch (error) {
      if (mountedRef.current) {
        const message = errorMessage(error, '解析请求没有成功，请稍后再试');
        setParseErrors((previous) => ({ ...previous, [candidate.id]: message }));
        notifyRef.current('这次解析请求没有成功，请稍后再试', 'error');
      }
    } finally {
      if (mountedRef.current) {
        setPendingByCandidate((previous) => {
          if (previous[candidate.id] !== key) return previous;
          return removeKey(previous, candidate.id);
        });
      }
    }
  }

  async function handleParseAll(): Promise<void> {
    if (batch) return;
    if (candidates.length === 0) {
      notifyRef.current('页面里还没有识别到分享链接，可以先在上方手动解析', 'info');
      return;
    }
    const entries = candidates.map((candidate) => ({
      candidate,
      pwd: pwdDrafts[candidate.id] ?? candidate.pwd ?? '',
    }));
    const initialResults = snapshotRef.current.parseResults ?? {};
    const todo = entries.filter(({ candidate, pwd }) => {
      const key = makeParseKey(candidate.url, pwd);
      const existing = initialResults[key];
      if (!existing) return true;
      if (existing.status === 'error') return true;
      if (isRecordExpired(existing)) return true;
      return false;
    });

    if (todo.length === 0) {
      notifyRef.current('这些分享链接都已有可用结果，无需重复解析', 'info');
      return;
    }

    const token = ++batchTokenRef.current;
    setBatch({ total: todo.length, current: 1, done: 0 });
    let available = 0;
    let failed = 0;

    for (let index = 0; index < todo.length; index += 1) {
      if (token !== batchTokenRef.current || !mountedRef.current) return;
      const { candidate, pwd } = todo[index];
      const key = makeParseKey(candidate.url, pwd);
      setBatch({ total: todo.length, current: index + 1, done: index });
      setPendingByCandidate((previous) => ({ ...previous, [candidate.id]: key }));
      setParseErrors((previous) => removeKey(previous, candidate.id));
      try {
        const record = await rpc<ParseRecord>({
          type: 'PARSE_SHARE',
          url: candidate.url,
          pwd: pwd || undefined,
        });
        onRecordUpdateRef.current(record);
        if (token !== batchTokenRef.current || !mountedRef.current) return;
        if (record.status === 'error' || isRecordExpired(record)) failed += 1;
        else available += 1;
      } catch (error) {
        if (token !== batchTokenRef.current || !mountedRef.current) return;
        failed += 1;
        const message = errorMessage(error, '解析请求没有成功，请稍后再试');
        setParseErrors((previous) => ({ ...previous, [candidate.id]: message }));
      } finally {
        if (mountedRef.current && token === batchTokenRef.current) {
          setPendingByCandidate((previous) => {
            if (previous[candidate.id] !== key) return previous;
            return removeKey(previous, candidate.id);
          });
        }
      }
    }

    if (!mountedRef.current || token !== batchTokenRef.current) return;
    setBatch(null);
    if (failed === 0) {
      notifyRef.current(`解析完成，${available} 个链接已就绪`, 'success');
    } else if (available > 0) {
      notifyRef.current(`解析完成：${available} 个可用，${failed} 个需要处理`, 'info');
    } else {
      notifyRef.current(`这次有 ${failed} 个链接没有解析成功，请查看卡片里的提示`, 'error');
    }
  }

  const batchRunning = Boolean(batch);
  const manualLoading = manualPendingKey !== null;

  return (
    <div className="view-scroll parser-view">
      <header className="page-head page-head--editorial parser-head">
        <div className="page-head__copy">
          <div className="eyebrow">
            <span className="eyebrow__line" aria-hidden="true" />
            NETDISK / 直链工坊
          </div>
          <h1 className="page-title page-title--display">让分享链接，落成一条直链。</h1>
          <p className="page-subtitle">
            采集页面里的网盘与音乐分享，交给解析服务换取有时效的下载地址。提取码只留在这台设备，解析时才会发往你选择的服务。
          </p>
        </div>
        <div className="parser-head__stamp" aria-hidden="true">
          <span className="parser-head__stamp-top">拾链 · 直链工坊</span>
          <span className="parser-head__stamp-mark">
            <LinkIcon size={20} strokeWidth={1.8} />
          </span>
          <span className="parser-head__stamp-bottom">PASTE · PARSE · PICK</span>
        </div>
      </header>

      <section
        className={`service-bar ${testFailed ? 'is-offline' : ''}`}
        data-testid="parser-status"
        data-ok={testLoading ? 'pending' : String(Boolean(testResult?.ok))}
        data-origin={resolvedOrigin}
        aria-label="解析服务状态"
      >
        <span
          className={`service-bar__pulse ${
            testLoading ? 'is-loading' : testResult?.ok ? 'is-on' : 'is-offline'
          }`}
          aria-hidden="true"
        >
          <span className="service-bar__pulse-core" />
        </span>
        <div className="service-bar__copy">
          <div className="service-bar__title-row">
            <span className="service-bar__title">解析服务</span>
            <span className={`node-badge node-badge--${settings.parserMode}`}>
              {settings.parserMode === 'custom' ? (
                <Server size={12} strokeWidth={2} aria-hidden="true" />
              ) : (
                <Globe size={12} strokeWidth={2} aria-hidden="true" />
              )}
              {modeLabel}
            </span>
            <span
              className={`service-state ${
                testLoading ? 'is-loading' : testResult?.ok ? 'is-on' : 'is-offline'
              }`}
            >
              {testLoading ? '正在检测' : testResult?.ok ? '服务在线' : '服务离线'}
            </span>
          </div>
          <div className="service-bar__detail">
            <code className="service-origin" title={resolvedOrigin}>
              {resolvedOrigin}
            </code>
            <span className="meta-dot" aria-hidden="true" />
            <span className="service-stats">
              {testLoading ? '正在连接节点并读取统计…' : describeStats(testResult)}
            </span>
          </div>
          {testFailed && (
            <p className="service-bar__error" title={testResult?.message || '服务检测未通过'}>
              {testResult?.message?.trim() || '解析服务暂时没有通过健康检测'}
            </p>
          )}
        </div>
        <div className="service-bar__actions">
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            data-testid="test-parser-button"
            onClick={() => void runTest(resolvedOrigin)}
            disabled={testLoading}
            title="重新检测解析服务"
          >
            {testLoading ? (
              <Spinner size={14} />
            ) : (
              <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
            )}
            {testLoading ? '检测中…' : '重新检测'}
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={onNavigateSettings}
            title="前往设置更改解析服务"
          >
            <Settings2 size={14} strokeWidth={1.9} aria-hidden="true" />
            更改服务
          </button>
        </div>
      </section>

      {testFailed && (
        <div className="inline-notice inline-notice--amber parser-offline-note" role="status">
          <CircleAlert size={15} aria-hidden="true" />
          <span>
            解析服务暂时离线。仍可粘贴分享链接，稍后重新检测后再试；已有的解析结果不受影响。
          </span>
        </div>
      )}

      <section className="manual-card" aria-labelledby="manual-title">
        <div className="manual-card__head">
          <span className="manual-card__icon" aria-hidden="true">
            <LinkIcon size={20} strokeWidth={1.9} />
          </span>
          <div className="manual-card__heading">
            <div className="eyebrow eyebrow--tight">QUICK PARSE / 手动解析</div>
            <h2 id="manual-title">粘贴一条分享链接</h2>
            <p>如果你在提取码框里另填了内容，会优先使用你的提取码。</p>
          </div>
          <span className="manual-card__stamp" aria-hidden="true">
            PASTE
            <span className="manual-card__stamp-line" />
            PARSE
            <span className="manual-card__stamp-line" />
            PICK
          </span>
        </div>

        <form className="manual-form" onSubmit={handleManualSubmit} noValidate>
          <div className="field field--url">
            <label className="field-label" htmlFor="manual-url">
              分享链接
            </label>
            <div className="input-wrap">
              <LinkIcon size={15} strokeWidth={1.9} className="input-wrap__icon" aria-hidden="true" />
              <input
                ref={manualInputRef}
                id="manual-url"
                type="url"
                inputMode="url"
                className="text-input manual-url-input"
                data-testid="manual-url"
                value={manualUrl}
                onChange={(event) => {
                  setManualUrl(event.target.value);
                  if (manualError) setManualError('');
                }}
                placeholder="https://… 粘贴网盘或音乐分享链接"
                autoComplete="off"
                spellCheck={false}
                aria-describedby="manual-url-hint"
              />
            </div>
            {detectedPreview ? (
              <span className="field-hint field-hint--detected" id="manual-url-hint">
                <BadgeCheck size={13} strokeWidth={2} aria-hidden="true" />
                已识别为 {detectedPreview.providerName || detectedPreview.provider}
                {detectedPreview.pwd && !manualPwd.trim() ? `，将使用链接中的提取码 ${detectedPreview.pwd}` : ''}
              </span>
            ) : (
              <span className="field-hint" id="manual-url-hint">
                支持常见网盘、云文档与音乐分享；任意 http(s) 地址也可以交给解析服务尝试。
              </span>
            )}
          </div>

          <div className="field field--pwd">
            <label className="field-label" htmlFor="manual-pwd">
              提取码 <span className="field-optional">选填</span>
            </label>
            <div className="input-wrap">
              <LockKeyhole size={15} strokeWidth={1.9} className="input-wrap__icon" aria-hidden="true" />
              <input
                id="manual-pwd"
                type="text"
                className="text-input"
                data-testid="manual-pwd"
                value={manualPwd}
                onChange={(event) => {
                  setManualPwd(event.target.value);
                  if (manualError) setManualError('');
                }}
                placeholder="无 / 选填"
                maxLength={64}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </div>

          <div className="field field--submit">
            <button
              type="submit"
              className="btn btn--primary manual-submit"
              data-testid="manual-parse-button"
              disabled={manualLoading}
            >
              {manualLoading ? (
                <Spinner size={16} />
              ) : (
                <Sparkles size={16} strokeWidth={1.9} aria-hidden="true" />
              )}
              {manualLoading ? '解析中…' : '解析直链'}
            </button>
          </div>
        </form>

        {manualError && (
          <div className="manual-error" role="alert" data-testid="manual-error">
            <CircleAlert size={15} strokeWidth={1.9} aria-hidden="true" />
            <span>{manualError}</span>
          </div>
        )}

        {manualRecords.length > 0 && (
          <div className="manual-results" aria-label="本次手动解析结果">
            <div className="manual-results__head">
              <span>本次手动解析</span>
              <small>{manualRecords.length} 条结果</small>
            </div>
            <div className="manual-results__list">
              {manualRecords.map((record) => (
                <ResultPanel
                  key={record.key}
                  shareUrl={record.shareUrl}
                  pwd={record.pwd || ''}
                  lookupKey={record.key}
                  parseResults={parseResults}
                  loading={manualPendingKey === record.key}
                  onRetry={() => handleManualRetry(record.key)}
                  onRecordUpdate={onRecordUpdateRef.current}
                  notify={notify}
                />
              ))}
            </div>
          </div>
        )}
      </section>

      {snapshot.scanError && (
        <div className="inline-notice inline-notice--amber parser-scan-warning" role="status">
          <CircleAlert size={15} aria-hidden="true" />
          <span>页面扫描提示：{snapshot.scanError}。仍可使用上方的手动解析。</span>
        </div>
      )}

      <section className="candidate-panel" aria-labelledby="candidate-title">
        <div className="candidate-panel__head">
          <div>
            <div className="eyebrow eyebrow--tight">
              01 / 页面识别 · {candidates.length > 0 ? `发现 ${candidates.length} 条` : '等待发现'}
            </div>
            <h2 id="candidate-title" className="section-title">
              页面里的分享链接
              {candidates.length > 0 && (
                <span className="section-title__count">{candidates.length}</span>
              )}
            </h2>
            <p className="section-subtitle">
              提取码会随每条链接保存在本地草稿里；点「解析全部」按顺序处理尚未成功的链接。
            </p>
          </div>
          <button
            type="button"
            className="btn btn--amber btn--sm parse-all-btn"
            data-testid="parse-all-button"
            onClick={() => void handleParseAll()}
            disabled={batchRunning || candidates.length === 0}
            title={candidates.length === 0 ? '页面里还没有可解析的分享链接' : '按顺序解析尚未成功的链接'}
          >
            {batchRunning ? (
              <Spinner size={14} />
            ) : (
              <ListChecks size={15} strokeWidth={2} aria-hidden="true" />
            )}
            {batch
              ? `解析中 ${Math.min(batch.current, batch.total)}/${batch.total}`
              : '解析全部'}
          </button>
        </div>

        {candidates.length === 0 ? (
          <div className="candidate-empty">
            <EmptyIllustration variant="netdisk" />
            <div className="eyebrow eyebrow--tight">这里还很安静 / NO SHARE FOUND</div>
            <h3>这个页面里还没发现受支持的分享链接</h3>
            <p>
              拾链会识别页面链接、文本和属性里的网盘与音乐分享。也可以在上方手动解析区粘贴一条链接，立刻换成直链。
            </p>
            <button
              type="button"
              className="btn btn--soft btn--sm"
              onClick={() => manualInputRef.current?.focus()}
            >
              <LinkIcon size={14} strokeWidth={1.9} aria-hidden="true" />
              定位到手动解析
            </button>
          </div>
        ) : (
          <div className="candidate-list">
            {candidates.map((candidate) => {
              const pwd = pwdDrafts[candidate.id] ?? candidate.pwd ?? '';
              const key = makeParseKey(candidate.url, pwd);
              const pendingKey = pendingByCandidate[candidate.id];
              const loading = pendingKey === key;
              const localError = parseErrors[candidate.id];
              const title = candidate.title?.trim() || '未命名分享链接';
              const providerName = candidate.providerName || candidate.provider || '网盘分享';
              const badge = (candidate.badge || providerName.slice(0, 1)).slice(0, 4);
              const rowId = `candidate-pwd-${candidate.id}`;
              return (
                <article
                  key={candidate.id}
                  className="candidate-card"
                  data-testid="netdisk-card"
                  data-provider={candidate.provider}
                  data-candidate-id={candidate.id}
                >
                  <div className="candidate-card__top">
                    <span
                      className={`provider-tile tone-${candidate.tone || 'slate'}`}
                      aria-hidden="true"
                    >
                      {badge}
                    </span>
                    <div className="candidate-card__heading">
                      <div className="candidate-provider">
                        <span className="candidate-provider__name">{providerName}</span>
                        <span className="candidate-foundby">{foundByCopy(candidate.foundBy)}</span>
                      </div>
                      <h3 className="candidate-title" title={title}>
                        {title}
                      </h3>
                    </div>
                  </div>

                  <div className="candidate-url-row">
                    <LinkIcon size={14} strokeWidth={1.9} className="candidate-url-row__icon" aria-hidden="true" />
                    <span className="candidate-url mono" title={candidate.url}>
                      {candidate.url}
                    </span>
                    <div className="candidate-url-actions">
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm"
                        onClick={() => void copyShare(candidate.url)}
                        aria-label={`复制分享链接：${title}`}
                        title="复制分享链接"
                      >
                        <Copy size={14} strokeWidth={1.9} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn--sm"
                        onClick={() => void openExternal(candidate.url)}
                        aria-label={`打开分享链接：${title}`}
                        title="打开分享链接"
                      >
                        <ExternalLink size={14} strokeWidth={1.9} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div className="candidate-controls">
                    <label className="candidate-pwd-field" htmlFor={rowId}>
                      <span className="field-label field-label--inline">提取码</span>
                      <span className="input-wrap input-wrap--compact">
                        <LockKeyhole
                          size={14}
                          strokeWidth={1.9}
                          className="input-wrap__icon"
                          aria-hidden="true"
                        />
                        <input
                          id={rowId}
                          type="text"
                          className="text-input"
                          data-testid="netdisk-pwd"
                          value={pwd}
                          onChange={(event) => {
                            const value = event.target.value;
                            setPwdDrafts((previous) => ({
                              ...previous,
                              [candidate.id]: value,
                            }));
                          }}
                          placeholder="无 / 选填"
                          maxLength={64}
                          autoComplete="off"
                          spellCheck={false}
                          disabled={batchRunning}
                        />
                      </span>
                    </label>
                    <button
                      type="button"
                      className="btn btn--primary btn--sm candidate-parse-btn"
                      data-testid="netdisk-parse-button"
                      onClick={() => void parseCandidate(candidate)}
                      disabled={batchRunning || Boolean(pendingKey)}
                    >
                      {loading ? (
                        <Spinner size={14} />
                      ) : (
                        <Sparkles size={14} strokeWidth={1.9} aria-hidden="true" />
                      )}
                      {loading ? '解析中…' : '解析直链'}
                    </button>
                  </div>

                  {localError && (
                    <div className="candidate-inline-error" role="alert">
                      <CircleAlert size={14} strokeWidth={1.9} aria-hidden="true" />
                      <span>{truncateText(localError, 260)}</span>
                      <button
                        type="button"
                        className="text-btn text-btn--small"
                        onClick={() => void parseCandidate(candidate)}
                        disabled={batchRunning || Boolean(pendingKey)}
                      >
                        重试
                      </button>
                    </div>
                  )}

                  <ResultPanel
                    key={`${candidate.id}:${key}`}
                    shareUrl={candidate.url}
                    pwd={pwd}
                    parseResults={parseResults}
                    loading={loading}
                    onRetry={() => void parseCandidate(candidate)}
                    onRecordUpdate={onRecordUpdateRef.current}
                    notify={notify}
                  />
                </article>
              );
            })}
          </div>
        )}
      </section>

      <footer className="parser-footer">
        <div className="parser-footer__brand">
          <span className="parser-footer__icon" aria-hidden="true">
            <BookOpen size={18} strokeWidth={1.8} />
          </span>
          <div>
            <strong>
              解析能力来自开源引擎{' '}
              <button
                type="button"
                className="link-button"
                onClick={() => void openExternal(PROVIDER_GITHUB_URL)}
                title="在 GitHub 打开上游项目"
              >
                {PROVIDER_GITHUB_LABEL}
                <ExternalLink size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            </strong>
            <p>感谢上游把各家网盘的解析逻辑整理成一套可公开调用、也可自建的 API。</p>
          </div>
        </div>
        <div className="parser-footer__notes">
          <span>
            <Clock3 size={13} strokeWidth={1.9} aria-hidden="true" />
            直链有时效，解析后请尽快保存或下载。
          </span>
          <span>
            <ShieldCheck size={13} strokeWidth={1.9} aria-hidden="true" />
            公共节点有频率限制，也看不到需要登录态的分享；受限网盘请换自建服务。
          </span>
        </div>
      </footer>
    </div>
  );
}
