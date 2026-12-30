'use client';

import React from 'react';

interface AppErrorBoundaryProps {
  sectionName?: string;
  children: React.ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Isolates runtime render errors inside individual app sections so rapid
 * navigation or unexpected malformed records never crash the whole browser tab.
 */
export default class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected display error occurred.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error(
      `[AppErrorBoundary] Caught error in ${this.props.sectionName || 'section'}:`,
      error,
      info.componentStack
    );
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div style={styles.container} role="alert">
          <h3 style={styles.title}>
            ⚠️ {this.props.sectionName || 'This screen'} ran into a temporary display error
          </h3>
          <p style={styles.message}>{this.state.errorMessage}</p>
          <div style={styles.actions}>
            <button type="button" style={styles.retryBtn} onClick={this.handleRetry}>
              ↻ Reload Section
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    backgroundColor: '#fffbeb',
    border: '1px solid #fde68a',
    borderRadius: '12px',
    padding: '24px',
    color: '#92400e',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
  },
  title: {
    margin: 0,
    fontSize: '1.05rem',
    fontWeight: 700,
    color: '#78350f',
  },
  message: {
    margin: 0,
    fontSize: '0.875rem',
    color: '#92400e',
  },
  actions: {
    display: 'flex',
    gap: '10px',
    marginTop: '4px',
  },
  retryBtn: {
    padding: '8px 16px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: '#2563eb',
    color: '#ffffff',
    fontSize: '0.875rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
};
