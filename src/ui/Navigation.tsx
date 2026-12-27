import {
  ChevronDown,
  CloudDownload,
  Layers,
  PanelTopOpen,
  Settings,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import { APP_NAME, APP_NAME_EN, APP_VERSION } from '../shared/constants';
import { getHostname } from '../shared/url';
import type { PageView, TabSnapshot } from '../shared/types';
import { BrandMark, Favicon } from './Primitives';
import type { TargetPhase } from './uiTypes';

interface NavigationProps {
  view: PageView;
  onViewChange: (view: PageView) => void;
  snapshot: TabSnapshot | null;
  targetPhase: TargetPhase;
  onOpenPicker: () => void;
  watchConnected: boolean;
  isPopup: boolean;
  onOpenWorkbench: () => void;
}

interface NavItem {
  view: PageView;
  label: string;
  shortLabel: string;
  icon: LucideIcon;
}

const NAV_ITEMS: NavItem[] = [
  { view: 'resources', label: '资源采集', shortLabel: '资源', icon: Layers },
  { view: 'parser', label: '网盘直链', shortLabel: '直链', icon: CloudDownload },
  { view: 'settings', label: '设置', shortLabel: '设置', icon: Settings },
];

function formatBadge(value: number): string {
  return value > 999 ? '999+' : String(value);
}

function navCount(item: NavItem, snapshot: TabSnapshot | null): number {
  if (!snapshot) return 0;
  if (item.view === 'resources') return snapshot.resources?.length ?? 0;
  if (item.view === 'parser') return snapshot.netdisk?.length ?? 0;
  return 0;
}

function targetSummary(
  snapshot: TabSnapshot | null,
  phase: TargetPhase,
): { title: string; host: string; favicon?: string } {
  if (phase === 'closed') {
    return { title: '原页面已关闭', host: '切换页面继续' };
  }
  if (phase === 'unavailable') {
    return { title: '当前页面暂不可扫描', host: '换一个网页试试' };
  }
  if (phase === 'no-target') {
    return { title: '选择要拾取的页面', host: '还没有可扫描的网页' };
  }
  if (phase === 'resolving' || !snapshot) {
    return { title: '正在定位页面…', host: '读取当前标签页' };
  }
  const host = getHostname(snapshot.pageUrl) || '网页';
  const title = snapshot.title?.trim() || host || '未命名页面';
  return { title, host, favicon: snapshot.favIconUrl };
}

function liveCopy(watchConnected: boolean): string {
  return watchConnected ? '实时监听中' : '正在连接监听';
}

export function Sidebar({
  view,
  onViewChange,
  snapshot,
  targetPhase,
  onOpenPicker,
  watchConnected,
  onOpenWorkbench,
}: Omit<NavigationProps, 'isPopup'>) {
  const target = targetSummary(snapshot, targetPhase);
  return (
    <aside className="sidebar" aria-label="拾链导航">
      <div className="sidebar__texture" aria-hidden="true" />
      <div className="sidebar__orbit sidebar__orbit--one" aria-hidden="true" />
      <div className="sidebar__orbit sidebar__orbit--two" aria-hidden="true" />

      <div className="sidebar__brand">
        <BrandMark size={42} />
        <div className="sidebar__brand-copy">
          <span className="sidebar__brand-name">{APP_NAME}</span>
          <span className="sidebar__brand-en">{APP_NAME_EN}</span>
        </div>
        <span className="sidebar__brand-tag">WEB PICKER</span>
      </div>

      <div className="sidebar__section">
        <div className="sidebar__overline">
          <span>当前页面</span>
          <span className={`mini-live ${watchConnected ? 'is-on' : ''}`}>
            <span className="live-dot" aria-hidden="true" />
            {liveCopy(watchConnected)}
          </span>
        </div>
        <button
          type="button"
          className="target-trigger target-trigger--dark"
          data-testid="page-switcher"
          onClick={onOpenPicker}
          aria-label={`切换页面，当前：${target.title}`}
          title="切换页面"
        >
          <span className="target-trigger__favicon">
            <Favicon src={target.favicon} size={22} />
          </span>
          <span className="target-trigger__copy">
            <span className="target-trigger__title">{target.title}</span>
            <span className="target-trigger__host">{target.host}</span>
          </span>
          <ChevronDown size={16} className="target-trigger__chevron" aria-hidden="true" />
        </button>
      </div>

      <nav className="sidebar__nav" aria-label="主导航">
        <div className="sidebar__nav-label">工作台</div>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = view === item.view;
          const count = navCount(item, snapshot);
          return (
            <button
              key={item.view}
              type="button"
              className={`sidebar__nav-item ${active ? 'is-active' : ''}`}
              data-testid={`nav-${item.view}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => onViewChange(item.view)}
            >
              <span className="sidebar__nav-icon">
                <Icon size={18} strokeWidth={1.9} aria-hidden="true" />
              </span>
              <span className="sidebar__nav-text">{item.label}</span>
              {count > 0 && <span className="sidebar__nav-count">{formatBadge(count)}</span>}
              {active && <span className="sidebar__nav-mark" aria-hidden="true" />}
            </button>
          );
        })}
      </nav>

      <div className="sidebar__spacer" />

      <div className="sidebar__local-card">
        <span className="sidebar__local-icon" aria-hidden="true">
          <ShieldCheck size={17} />
        </span>
        <div>
          <strong>只在这台设备上</strong>
          <p>资源与解析记录保存在本机，页面数据不做额外上传。</p>
        </div>
      </div>

      <div className="sidebar__foot">
        <span className={`sidebar__connection ${watchConnected ? 'is-on' : ''}`}>
          <span className="live-dot" aria-hidden="true" />
          {watchConnected ? '监听已连接' : '连接中'}
        </span>
        <span className="sidebar__version">v{APP_VERSION}</span>
      </div>
    </aside>
  );
}

export function CompactHeader({
  view,
  onViewChange,
  snapshot,
  targetPhase,
  onOpenPicker,
  watchConnected,
  isPopup,
  onOpenWorkbench,
}: NavigationProps) {
  const target = targetSummary(snapshot, targetPhase);
  return (
    <header className="compact-header">
      <div className="compact-brand">
        <BrandMark size={29} />
        <div className="compact-brand__copy">
          <span className="compact-brand__name">{APP_NAME}</span>
          <span className="compact-brand__en">{APP_NAME_EN}</span>
        </div>
      </div>

      <nav className="compact-nav" aria-label="主导航">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = view === item.view;
          return (
            <button
              key={item.view}
              type="button"
              className={`compact-nav__item ${active ? 'is-active' : ''}`}
              data-testid={`nav-${item.view}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => onViewChange(item.view)}
              title={item.label}
            >
              <Icon size={15} strokeWidth={2} aria-hidden="true" />
              <span>{item.shortLabel}</span>
              {active && <span className="compact-nav__dot" aria-hidden="true" />}
            </button>
          );
        })}
      </nav>

      <div className="compact-header__spacer" />

      <button
        type="button"
        className={`target-trigger target-trigger--light ${watchConnected ? 'is-live' : ''}`}
        data-testid="page-switcher"
        onClick={onOpenPicker}
        aria-label={`切换页面，当前：${target.title}`}
        title="切换页面"
      >
        <span className="target-trigger__favicon">
          <Favicon src={target.favicon} size={17} />
        </span>
        <span className="target-trigger__copy">
          <span className="target-trigger__title">{target.title}</span>
          <span className="target-trigger__host">{target.host}</span>
        </span>
        <ChevronDown size={14} className="target-trigger__chevron" aria-hidden="true" />
      </button>

      {isPopup && (
        <button
          type="button"
          className="workbench-open"
          data-testid="open-workbench"
          onClick={onOpenWorkbench}
          title="在工作台打开"
        >
          <PanelTopOpen size={15} strokeWidth={1.9} aria-hidden="true" />
          <span>在工作台打开</span>
        </button>
      )}
    </header>
  );
}
