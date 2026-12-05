import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
  details: string | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    message: '',
    details: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    let message = error.message || 'An unexpected runtime error occurred.';
    let details: string | null = null;
    try {
      const parsed = JSON.parse(error.message);
      if (parsed && typeof parsed === 'object' && 'operationType' in parsed) {
        details = JSON.stringify(parsed, null, 2);
        if (String(parsed.error).includes('Quota exceeded')) {
          message =
            'Firestore daily free-tier quota has been reached. Quota resets automatically tomorrow.';
        } else {
          message = `Database security check blocked ${parsed.operationType} on ${parsed.path ?? 'collection'}: ${parsed.error}`;
        }
      }
    } catch {
      // Standard error message
    }
    return { hasError: true, message, details };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught ErrorBoundary exception:', error, errorInfo);
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: '', details: null });
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-black/35 text-[#F3F4F6] flex items-center justify-center p-6">
          <div className="max-w-xl w-full vision-glass rounded-2xl p-6 space-y-4">
            <div className="flex items-center gap-3 text-red-400">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h2 className="text-lg font-semibold text-[#F3F4F6]">Workspace Protection Alert</h2>
            </div>
            <p className="text-sm text-[#9CA3AF] leading-relaxed">{this.state.message}</p>
            {this.state.details && (
              <pre className="vision-input rounded-lg p-3 text-xs font-mono text-[#9CA3AF] overflow-x-auto max-h-56">
                {this.state.details}
              </pre>
            )}
            <div className="pt-2">
              <button
                type="button"
                onClick={this.handleReset}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-amber-400 text-[#0B0D10] hover:bg-amber-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Retry Workspace
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
