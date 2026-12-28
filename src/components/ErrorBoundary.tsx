import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let display = error?.message || 'An unexpected error occurred.';
    try {
      const parsed = JSON.parse(display) as { error?: string; path?: string };
      if (parsed && typeof parsed.error === 'string') {
        display = parsed.path
          ? `Permission or data error while accessing ${parsed.path}.`
          : parsed.error;
      }
    } catch {
      // Plain error message
    }
    return { hasError: true, message: display };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('UI ErrorBoundary caught error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="ds-auth-screen">
          <div className="ds-auth-card" style={{ textAlign: 'center' }}>
            <div className="ds-auth-icon-warn">
              <AlertTriangle size={24} />
            </div>
            <h1 className="ds-auth-title">Something went wrong</h1>
            <p className="ds-auth-subtitle">{this.state.message}</p>
            <button
              type="button"
              className="ds-btn ds-btn-primary"
              style={{ width: '100%', justifyContent: 'center', marginTop: 14 }}
              onClick={() => window.location.reload()}
            >
              <RotateCcw size={15} /> Reload DoneSprint
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
