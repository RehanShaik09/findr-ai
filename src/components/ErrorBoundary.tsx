import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected application error occurred.',
    };
  }

  componentDidCatch(error: Error) {
    console.error('FINDR AI ErrorBoundary caught error:', error);
  }

  render() {
    if (this.state.hasError) {
      let friendly = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message) as { error?: string; path?: string };
        if (parsed.error) {
          friendly = `Database access issue${parsed.path ? ` (${parsed.path})` : ''}: ${parsed.error}`;
        }
      } catch {
        // Plain error message
      }

      return (
        <div className="min-h-screen bg-[#F7F6F2] text-[#191919] flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-white border border-[#E5E3DE] p-8 space-y-5">
            <p className="font-mono-tech text-xs tracking-wider text-[#C66A42]">FINDR AI · RECOVERY NOTICE</p>
            <h1 className="font-display text-2xl font-semibold tracking-tight">
              Something interrupted this session.
            </h1>
            <p className="text-sm text-[#777777] leading-relaxed">{friendly}</p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="px-5 py-2.5 bg-[#191919] text-[#F7F6F2] text-sm font-medium hover:bg-[#C66A42] transition-colors cursor-pointer"
            >
              Return to FINDR
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
