import { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  CircleAlert,
  CircleCheck,
  Copy,
  ExternalLink,
  Globe,
  Layers,
  LockKeyhole,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
} from 'lucide-react';
import {
  APP_NAME,
  APP_NAME_EN,
  APP_VERSION,
  DEFAULT_SETTINGS,
  PROVIDER_GITHUB_LABEL,
  PROVIDER_GITHUB_URL,
  PUBLIC_PARSER_ORIGIN,
} from '../shared/constants';
import { normalizeParserOrigin } from '../shared/parser';
import type { ParserTestResult, Settings } from '../shared/types';
import {
  copyText,
  errorMessage,
  openUrl,
  rpc,
} from './api';
import { compactCount, truncateText } from './format';
import type { Notify } from './hooks';
import { BrandMark, Spinner } from './Primitives';

interface SettingsViewProps {
  settings: Settings;
  onSave: (next: Settings, successMessage?: string) => Promise<boolean>;
  notify: Notify;
}

interface SettingsTestState {
  status: 'idle' | 'loading' | 'done';
  origin?: string;
  result?: ParserTestResult;
}

const DOCKER_COMMAND =
  'docker run -d --name shilian-nfd -p 6401:6401 --restart unless-stopped -e TZ=Asia/Shanghai ghcr.io/qaiu/netdisk-fast-download:latest';

function testStats(result: ParserTestResult): string {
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
  return parts.join(' · ') || '节点已回应';
}

export function SettingsView({ settings, onSave, notify }: SettingsViewProps) {
  const [mode, setMode] = useState<Settings['parserMode']>(settings.parserMode);
  const [originInput, setOriginInput] = useState(settings.customParserOrigin);
  const [originError, setOriginError] = useState('');
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [autoSaving, setAutoSaving] = useState(false);
  const [testState, setTestState] = useState<SettingsTestState>({ status: 'idle' });
  const testSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    setMode(settings.parserMode);
    setOriginInput(settings.customParserOrigin);
    setOriginError('');
  }, [settings.parserMode, settings.customParserOrigin]);

  useEffect(
    () => () => {
      mountedRef.current = false;
      testSeqRef.current += 1;
    },
    [],
  );

  // Editing the draft address makes an earlier probe stale.
  useEffect(() => {
    testSeqRef.current += 1;
    setTestState({ status: 'idle' });
  }, [mode, originInput]);

  async function openExternal(url: string): Promise<void> {
    try {
      await openUrl(url);
    } catch (error) {
      notify(errorMessage(error, '打开链接没有成功'), 'error');
    }
  }

  async function handleSave(): Promise<void> {
    if (saving || resetting) return;
    let next: Settings = { ...settings, parserMode: mode };
    if (mode === 'custom') {
      try {
        const normalized = normalizeParserOrigin(originInput);
        next = { ...next, customParserOrigin: normalized };
        setOriginInput(normalized);
        setOriginError('');
      } catch (error) {
        setOriginError(errorMessage(error, '请输入有效的 http(s) 解析服务地址'));
        return;
      }
    }
    setSaving(true);
    try {
      await onSave(
        next,
        mode === 'custom' ? '自建解析服务地址已保存' : '已切换为公共解析节点',
      );
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  async function handleReset(): Promise<void> {
    if (saving || resetting) return;
    const previousMode = mode;
    const previousOrigin = originInput;
    setOriginError('');
    setMode(DEFAULT_SETTINGS.parserMode);
    setOriginInput(DEFAULT_SETTINGS.customParserOrigin);
    setResetting(true);
    try {
      const ok = await onSave({ ...DEFAULT_SETTINGS }, '已恢复默认设置');
      if (!ok && mountedRef.current) {
        setMode(previousMode);
        setOriginInput(previousOrigin);
      }
    } finally {
      if (mountedRef.current) setResetting(false);
    }
  }

  async function handleToggleAuto(next: boolean): Promise<void> {
    if (autoSaving || saving || resetting) return;
    setAutoSaving(true);
    try {
      await onSave(
        { ...settings, autoScan: next },
        next ? '已开启自动采集' : '已关闭自动采集：之后只在你手动打开拾链时扫描页面',
      );
    } finally {
      if (mountedRef.current) setAutoSaving(false);
    }
  }

  async function handleTestDraft(): Promise<void> {
    let origin: string;
    if (mode === 'custom') {
      try {
        origin = normalizeParserOrigin(originInput);
        setOriginError('');
      } catch (error) {
        setOriginError(errorMessage(error, '请输入有效的 http(s) 解析服务地址'));
        return;
      }
    } else {
      origin = PUBLIC_PARSER_ORIGIN;
    }

    const seq = ++testSeqRef.current;
    setTestState({ status: 'loading', origin });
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
    if (!mountedRef.current || seq !== testSeqRef.current) return;
    setTestState({ status: 'done', origin, result });
  }

  async function handleCopyDocker(): Promise<void> {
    const ok = await copyText(DOCKER_COMMAND);
    notify(
      ok ? 'Docker 命令已复制，粘贴到终端即可启动' : '复制没有成功，请手动选中命令复制',
      ok ? 'success' : 'error',
    );
  }

  const testLoading = testState.status === 'loading';
  const testResult = testState.status === 'done' ? testState.result : undefined;
  const testFailed = Boolean(testResult && !testResult.ok);

  return (
    <div className="view-scroll settings-view">
      <header className="page-head page-head--editorial settings-head">
        <div className="page-head__copy">
          <div className="eyebrow">
            <span className="eyebrow__line" aria-hidden="true" />
            PREFERENCES / 偏好设置
          </div>
          <h1 className="page-title page-title--display">把拾链，调成顺手的样子。</h1>
          <p className="page-subtitle">
            选择解析节点，决定是否自动采集。所有设置只保存在这台设备的浏览器里，随时可以恢复默认。
          </p>
        </div>
        <div className="settings-head__emblem" aria-hidden="true">
          <span className="settings-head__emblem-ring" />
          <SlidersHorizontal size={24} strokeWidth={1.6} />
        </div>
      </header>

      <div className="settings-layout">
        <div className="settings-main">
          <section className="settings-card settings-card--service" aria-labelledby="settings-service-title">
            <header className="settings-card__head">
              <span className="settings-card__step">01</span>
              <div className="settings-card__heading">
                <div className="eyebrow eyebrow--tight">PARSER NODE / 解析服务</div>
                <h2 id="settings-service-title">选择由谁把分享链接换成直链</h2>
                <p>公共节点开箱即用；如果你经常解析、需要登录态或想要更稳定的速度，可以换成自建服务。</p>
              </div>
            </header>

            <div className="mode-grid" role="radiogroup" aria-labelledby="settings-service-title">
              <label
                className={`mode-option ${mode === 'public' ? 'is-active' : ''}`}
                htmlFor="mode-public"
              >
                <input
                  id="mode-public"
                  type="radio"
                  name="parser-mode"
                  className="mode-radio"
                  value="public"
                  checked={mode === 'public'}
                  onChange={() => {
                    setMode('public');
                    setOriginError('');
                  }}
                  data-testid="settings-mode-public"
                />
                <span className="mode-option__icon" aria-hidden="true">
                  <Globe size={18} strokeWidth={1.9} />
                </span>
                <span className="mode-option__copy">
                  <span className="mode-option__title">
                    公共节点
                    <em>即开即用</em>
                  </span>
                  <span className="mode-option__desc">
                    无需部署，适合偶尔解析。共享节点有频率限制，部分网盘需要登录态。
                  </span>
                  <code className="mode-option__origin">lz.qaiu.top</code>
                </span>
              </label>

              <label
                className={`mode-option ${mode === 'custom' ? 'is-active' : ''}`}
                htmlFor="mode-custom"
              >
                <input
                  id="mode-custom"
                  type="radio"
                  name="parser-mode"
                  className="mode-radio"
                  value="custom"
                  checked={mode === 'custom'}
                  onChange={() => {
                    setMode('custom');
                    setOriginError('');
                  }}
                  data-testid="settings-mode-custom"
                />
                <span className="mode-option__icon" aria-hidden="true">
                  <Server size={18} strokeWidth={1.9} />
                </span>
                <span className="mode-option__copy">
                  <span className="mode-option__title">
                    自建服务
                    <em>更稳定</em>
                  </span>
                  <span className="mode-option__desc">
                    跑在自己的电脑或服务器上，可配置登录态，也适合批量解析文件夹。
                  </span>
                  <code className="mode-option__origin">127.0.0.1:6401</code>
                </span>
              </label>
            </div>

            <div className={`custom-origin-block ${mode === 'custom' ? 'is-active' : ''}`}>
              <label className="field-label" htmlFor="settings-custom-origin">
                自建服务地址
              </label>
              <div className="custom-origin-row">
                <div className={`input-wrap ${originError ? 'has-error' : ''}`}>
                  <Server
                    size={15}
                    strokeWidth={1.9}
                    className="input-wrap__icon"
                    aria-hidden="true"
                  />
                  <input
                    id="settings-custom-origin"
                    type="url"
                    className="text-input"
                    data-testid="settings-custom-origin"
                    value={originInput}
                    onChange={(event) => {
                      setOriginInput(event.target.value);
                      if (originError) setOriginError('');
                    }}
                    placeholder="http://127.0.0.1:6401"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={mode !== 'custom'}
                    aria-invalid={Boolean(originError)}
                    aria-describedby="custom-origin-help"
                  />
                </div>
                <button
                  type="button"
                  className="btn btn--secondary settings-test-btn"
                  data-testid="test-parser-settings"
                  onClick={() => void handleTestDraft()}
                  disabled={testLoading || saving}
                >
                  {testLoading ? (
                    <Spinner size={14} />
                  ) : (
                    <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
                  )}
                  {testLoading ? '检测中…' : '测试此地址'}
                </button>
              </div>
              <p
                id="custom-origin-help"
                className={`field-hint ${originError ? 'field-hint--error' : ''}`}
                role={originError ? 'alert' : undefined}
              >
                {originError ||
                  (mode === 'custom'
                    ? '仅支持 http(s)，保存时会规范化为服务 origin（去掉路径与末尾斜杠）；默认 http://127.0.0.1:6401。'
                    : '切到「自建服务」后可编辑地址并测试。')}
              </p>

              {testState.status !== 'idle' && (
                <div
                  className={`settings-test-result ${
                    testLoading ? 'is-loading' : testResult?.ok ? 'is-on' : 'is-offline'
                  }`}
                  data-testid="settings-test-result"
                  data-ok={testLoading ? 'pending' : String(Boolean(testResult?.ok))}
                  role="status"
                  title={testResult?.message || testState.origin || ''}
                >
                  {testLoading ? (
                    <Spinner size={14} />
                  ) : testResult?.ok ? (
                    <CircleCheck size={15} strokeWidth={2} aria-hidden="true" />
                  ) : (
                    <CircleAlert size={15} strokeWidth={2} aria-hidden="true" />
                  )}
                  <span className="settings-test-result__copy">
                    {testLoading ? (
                      <>正在检测 {testState.origin}…</>
                    ) : testResult?.ok ? (
                      <>
                        服务在线 · {testStats(testResult)}
                        {testResult.origin && (
                          <code className="settings-test-result__origin">{testResult.origin}</code>
                        )}
                      </>
                    ) : (
                      <>
                        服务离线 · {truncateText(testResult?.message || '节点没有回应', 150)}
                      </>
                    )}
                  </span>
                </div>
              )}
            </div>

            <div className="settings-actions">
              <button
                type="button"
                className="btn btn--primary"
                data-testid="save-settings"
                onClick={() => void handleSave()}
                disabled={saving || resetting}
              >
                {saving ? (
                  <Spinner size={15} />
                ) : (
                  <Check size={15} strokeWidth={2.2} aria-hidden="true" />
                )}
                {saving ? '保存中…' : '保存设置'}
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                data-testid="reset-settings"
                onClick={() => void handleReset()}
                disabled={saving || resetting}
              >
                {resetting ? (
                  <Spinner size={15} />
                ) : (
                  <RotateCcw size={15} strokeWidth={1.9} aria-hidden="true" />
                )}
                {resetting ? '恢复中…' : '恢复默认'}
              </button>
              <span className="settings-actions__hint">切换服务不会删除历史解析结果。</span>
            </div>
          </section>

          <section className="settings-card settings-card--auto" aria-labelledby="auto-title">
            <div className="auto-row">
              <span className="settings-square-icon settings-square-icon--pine" aria-hidden="true">
                <ScanLine size={20} strokeWidth={1.8} />
              </span>
              <div className="auto-row__copy">
                <div className="eyebrow eyebrow--tight">AUTO CAPTURE / 自动采集</div>
                <h2 id="auto-title">打开网页时自动扫描</h2>
                <p>
                  {settings.autoScan
                    ? '已开启。网页加载完成或 SPA 路由变化后，拾链会自动扫描页面里的静态资源与分享链接。'
                    : '已关闭。只有在你手动打开拾链时才会扫描页面；后台仍会记录网络资源。'}
                </p>
              </div>
              <span className="switch-wrap">
                {autoSaving && <Spinner size={14} className="switch-spinner" />}
                <input
                  type="checkbox"
                  role="switch"
                  className="switch-input"
                  data-testid="auto-scan-toggle"
                  checked={settings.autoScan}
                  disabled={autoSaving || saving || resetting}
                  onChange={(event) => void handleToggleAuto(event.target.checked)}
                  aria-labelledby="auto-title"
                  title="自动采集开关"
                />
              </span>
            </div>
          </section>

          <section className="settings-card settings-guide" aria-labelledby="guide-title">
            <header className="settings-card__head">
              <span className="settings-card__step">03</span>
              <div className="settings-card__heading">
                <div className="eyebrow eyebrow--tight">SELF-HOST / 自建服务</div>
                <h2 id="guide-title">把解析服务握在自己手里</h2>
                <p>一条 Docker 命令就能跑起来。解析仍由开源引擎完成，拾链只负责把链接和提取码送过去。</p>
              </div>
            </header>

            <div className="docker-block">
              <div className="docker-block__bar">
                <span className="docker-block__label">
                  <Terminal size={13} strokeWidth={1.9} aria-hidden="true" />
                  Docker · 映射本机 6401 端口
                </span>
                <button
                  type="button"
                  className="text-btn text-btn--small docker-copy"
                  data-testid="copy-docker-command"
                  onClick={() => void handleCopyDocker()}
                >
                  <Copy size={13} strokeWidth={1.9} aria-hidden="true" />
                  复制 Docker 命令
                </button>
              </div>
              <pre className="docker-code" tabIndex={0} aria-label="Docker 启动命令">
                <code>{DOCKER_COMMAND}</code>
              </pre>
            </div>

            <ol className="guide-steps">
              <li>
                <span className="guide-step__num">1</span>
                <div>
                  <strong>运行命令，启动自建解析服务</strong>
                  <p>把上面的命令粘贴到终端，镜像会拉取并运行在 <code>127.0.0.1:6401</code>。</p>
                </div>
              </li>
              <li>
                <span className="guide-step__num">2</span>
                <div>
                  <strong>回到拾链，切换到自建节点</strong>
                  <p>
                    在上方选择「自建服务」，地址填 <code>http://127.0.0.1:6401</code>，测试并保存。
                  </p>
                </div>
              </li>
              <li>
                <span className="guide-step__num">3</span>
                <div>
                  <strong>需要登录态的网盘，在实例里配置 <code>auths</code></strong>
                  <p>
                    部分网盘或音乐分享需要你的登录态。在自建实例的 <code>app-dev.yml</code> 中配置{' '}
                    <code>auths</code>；公共节点不会持有你的登录信息。
                  </p>
                </div>
              </li>
            </ol>

            <div className="guide-footer">
              <button
                type="button"
                className="link-button guide-footer__link"
                onClick={() => void openExternal(PROVIDER_GITHUB_URL)}
                title="在 GitHub 查看上游项目"
              >
                <BookOpen size={15} strokeWidth={1.8} aria-hidden="true" />
                {PROVIDER_GITHUB_LABEL}
                <ExternalLink size={13} strokeWidth={2} aria-hidden="true" />
              </button>
              <span>配置细节、镜像说明与支持的网盘，以项目文档为准。</span>
            </div>
          </section>
        </div>

        <aside className="settings-aside" aria-label="采集说明与隐私">
          <section className="aside-card">
            <header className="aside-card__head">
              <span className="aside-card__icon aside-card__icon--amber" aria-hidden="true">
                <Layers size={17} strokeWidth={1.9} />
              </span>
              <h2>采集范围与边界</h2>
            </header>
            <ul className="aside-list">
              <li>
                <span className="aside-list__dot" aria-hidden="true" />
                采集当前网页已加载的网络资源，以及 DOM、内联样式与脚本中写明的静态资源。
              </li>
              <li>
                <span className="aside-list__dot" aria-hidden="true" />
                覆盖图片、音视频、流媒体清单、脚本、样式、字体、接口、文档与压缩包等。
              </li>
              <li>
                <span className="aside-list__dot" aria-hidden="true" />
                只读页面，不修改页面状态；浏览器内置页、扩展页与受保护页面不开放扫描。
              </li>
            </ul>
          </section>

          <section className="aside-card aside-card--privacy">
            <header className="aside-card__head">
              <span className="aside-card__icon aside-card__icon--pine" aria-hidden="true">
                <ShieldCheck size={17} strokeWidth={1.9} />
              </span>
              <h2>数据留在本机</h2>
            </header>
            <p>
              资源清单、解析结果和设置只保存在这台设备的{' '}
              <code>chrome.storage.session</code> / <code>chrome.storage.local</code>，不引入远程脚本、远程字体或第三方统计。
            </p>
            <p>
              只有在你主动点击解析时，分享链接与提取码才会发送给当前选择的解析服务；不会发往其他位置。
            </p>
            <div className="privacy-chips">
              <span>
                <LockKeyhole size={12} strokeWidth={1.9} aria-hidden="true" />
                本地存储
              </span>
              <span>
                <ShieldCheck size={12} strokeWidth={1.9} aria-hidden="true" />
                无第三方统计
              </span>
              <span>
                <Globe size={12} strokeWidth={1.9} aria-hidden="true" />
                无远程资源
              </span>
            </div>
          </section>

          <section className="aside-card aside-card--about">
            <div className="about-brand">
              <BrandMark size={38} />
              <div>
                <strong>
                  {APP_NAME} <span>{APP_NAME_EN}</span>
                </strong>
                <small>版本 {APP_VERSION} · 本地优先的网页拾取工具</small>
              </div>
            </div>
            <p>
              解析能力来自开源项目{' '}
              <button
                type="button"
                className="link-button link-button--inline"
                onClick={() => void openExternal(PROVIDER_GITHUB_URL)}
              >
                {PROVIDER_GITHUB_LABEL}
                <ExternalLink size={11} strokeWidth={2} aria-hidden="true" />
              </button>
              。感谢上游作者与所有贡献者。
            </p>
            <div className="about-rule" aria-hidden="true" />
            <span className="about-motto">把散落的资源，重新拾起来。</span>
          </section>
        </aside>
      </div>
    </div>
  );
}
