import { Component, type ErrorInfo, type ReactNode } from 'react'
import styles from './ErrorBoundary.module.css'

interface Props {
  children: ReactNode
  title?: string
  onRecover?: () => void
  onGoHome?: () => void
}

interface State {
  hasError: boolean
  message: string
}

/**
 * Isolates rendering errors in viewer/tool subtrees so the entire browser tab
 * never collapses to a blank screen, offering one-click recovery or safe return home.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'An unexpected rendering error occurred.',
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack)
  }

  private handleRetry = () => {
    this.setState({ hasError: false, message: '' })
    this.props.onRecover?.()
  }

  private handleHome = () => {
    this.setState({ hasError: false, message: '' })
    this.props.onGoHome?.()
  }

  render() {
    if (!this.state.hasError) return this.props.children

    return (
      <div className={styles.wrap} role="alert">
        <div className={styles.card}>
          <div className={styles.badge}>Recovery Mode</div>
          <h2 className={styles.title}>{this.props.title ?? 'Something interrupted this view'}</h2>
          <p className={styles.msg}>{this.state.message}</p>
          <div className={styles.actions}>
            <button type="button" className={styles.primaryBtn} onClick={this.handleRetry}>
              Recover view
            </button>
            {this.props.onGoHome && (
              <button type="button" className={styles.secondaryBtn} onClick={this.handleHome}>
                Return home
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }
}
