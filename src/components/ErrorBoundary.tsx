import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || "An unexpected interface error occurred.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("UI error boundary caught:", error, info?.componentStack);
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: "" });
  };

  private handleReload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="err-boundary-stage">
        <div role="alert" className="err-boundary-card">
          <h1 className="err-boundary-title">Interface error</h1>
          <p className="err-boundary-msg">{this.state.message}</p>
          <div className="err-boundary-actions">
            <button type="button" className="btn primary" onClick={this.handleReset}>
              Try again
            </button>
            <button type="button" className="btn" onClick={this.handleReload}>
              Reload page
            </button>
          </div>
        </div>
      </div>
    );
  }
}
