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
      <div className="min-h-screen flex items-center justify-center p-6">
        <div
          role="alert"
          className="max-w-md w-full rounded-[var(--r-lg)] border border-[var(--line)] bg-[var(--panel)] p-6 shadow-[var(--shadow-pop)] backdrop-blur-xl"
        >
          <h1 className="m-0 text-base font-semibold text-[var(--text)]">Interface error</h1>
          <p className="mt-2 mb-4 text-xs leading-relaxed text-[var(--muted)] break-words">
            {this.state.message}
          </p>
          <div className="flex items-center gap-2">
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
