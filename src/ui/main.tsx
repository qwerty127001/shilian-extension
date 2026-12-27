import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

class RootErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Keep diagnostics local; this is a user-facing extension page with no telemetry.
    console.error('拾链界面遇到未处理异常', error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="fatal-screen">
          <div className="fatal-card">
            <div className="fatal-card__overline">SHILIAN / RECOVERY</div>
            <h1>界面刚刚绊了一下</h1>
            <p>你的页面和解析记录没有受影响。刷新这个拾链页面，就能继续采集。</p>
            <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>
              重新载入拾链
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>,
  );
}
