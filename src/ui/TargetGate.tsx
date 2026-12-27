import { ArrowUpRight, Layers, RefreshCw } from 'lucide-react';
import { EmptyIllustration } from './Illustrations';
import type { TargetPhase } from './uiTypes';

interface TargetGateProps {
  variant: Extract<TargetPhase, 'no-target' | 'closed' | 'unavailable'>;
  reason?: string;
  onPick: () => void;
  onRetry?: () => void;
}

const COPY: Record<
  Extract<TargetPhase, 'no-target' | 'closed' | 'unavailable'>,
  { eyebrow: string; title: string; body: string; primary: string }
> = {
  'no-target': {
    eyebrow: '等待目标 / NO PAGE YET',
    title: '先打开一个网页，再开始拾链',
    body: '拾链会读取当前网页已加载的图片、音视频、字体、接口与静态资源，并识别页面里的网盘分享链接。打开网页后，点这里挑选目标。',
    primary: '选择页面',
  },
  closed: {
    eyebrow: '目标已离开 / PAGE CLOSED',
    title: '原页面已关闭',
    body: '它留下的资源暂时不可用。切换到其他打开的网页，继续拾取新的资源与直链。',
    primary: '切换页面',
  },
  unavailable: {
    eyebrow: '暂不可扫描 / RESTRICTED PAGE',
    title: '这个页面暂不可扫描',
    body: '浏览器内置页、扩展页和受保护的页面不会向扩展开放资源。换一个普通的 http(s) 网页，或在当前页稍后再试。',
    primary: '切换页面',
  },
};

export function TargetGate({ variant, reason, onPick, onRetry }: TargetGateProps) {
  const copy = COPY[variant];
  return (
    <section className="target-gate" aria-labelledby="target-gate-title">
      <div className="target-gate__art">
        <span className="target-gate__art-halo" aria-hidden="true" />
        <EmptyIllustration variant={variant === 'closed' ? 'closed' : 'target'} />
      </div>
      <div className="eyebrow target-gate__eyebrow">
        <span className="eyebrow__line" aria-hidden="true" />
        {copy.eyebrow}
      </div>
      <h1 id="target-gate-title" className="target-gate__title">
        {copy.title}
      </h1>
      <p className="target-gate__body">{copy.body}</p>
      {variant === 'unavailable' && reason && (
        <div className="target-gate__reason" role="status">
          <span className="target-gate__reason-label">页面反馈</span>
          <span className="target-gate__reason-text">{reason}</span>
        </div>
      )}
      <div className="target-gate__actions">
        <button type="button" className="btn btn--primary btn--lg" onClick={onPick}>
          <Layers size={17} strokeWidth={1.9} aria-hidden="true" />
          {copy.primary}
          <ArrowUpRight size={16} strokeWidth={2} aria-hidden="true" />
        </button>
        {variant === 'unavailable' && onRetry && (
          <button type="button" className="btn btn--ghost btn--lg" onClick={onRetry}>
            <RefreshCw size={16} strokeWidth={1.9} aria-hidden="true" />
            重新扫描
          </button>
        )}
      </div>
      <p className="target-gate__foot">
        <span className="target-gate__foot-dot" aria-hidden="true" />
        只读取你选择的网页，数据留在这台设备。
      </p>
    </section>
  );
}
