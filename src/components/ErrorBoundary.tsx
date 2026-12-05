import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'

type Props = { children: ReactNode }
type State = { error: Error | null }

/** Prevents a rendering failure from leaving a blank page and exposes a recovery action. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('ClipAnything rendering error', error, info.componentStack)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="error-boundary" role="alert">
        <div className="error-boundary-card">
          <h1>ClipAnything hit an unexpected error</h1>
          <p>The application stopped rendering to avoid showing inconsistent results. Your source video was not uploaded.</p>
          <pre>{this.state.error.message}</pre>
          <div className="error-boundary-actions">
            <button type="button" className="primary-button" onClick={() => this.setState({ error: null })}>
              Try again
            </button>
            <button type="button" className="ghost-button" onClick={() => window.location.reload()}>
              Reload ClipAnything
            </button>
          </div>
        </div>
      </div>
    )
  }
}
