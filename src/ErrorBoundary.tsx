import { Component, type ErrorInfo, type ReactNode } from 'react';
import { CircleAlert, RotateCcw } from 'lucide-react';

type State = { error: Error | null };

export default class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('页面渲染异常：', error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="error-boundary" role="alert">
        <div className="error-boundary-card">
          <span className="error-boundary-icon"><CircleAlert size={28} /></span>
          <h1>页面遇到异常</h1>
          <p>本地账单数据已安全保存，点击下方按钮重新加载即可恢复。</p>
          {this.state.error.message && (
            <div className="error-boundary-detail">{this.state.error.message}</div>
          )}
          <div className="error-boundary-actions">
            <button
              type="button"
              className="button secondary"
              onClick={() => this.setState({ error: null })}
            >
              尝试继续
            </button>
            <button
              type="button"
              className="button primary"
              onClick={() => window.location.reload()}
            >
              <RotateCcw size={15} />重新加载页面
            </button>
          </div>
        </div>
      </div>
    );
  }
}
