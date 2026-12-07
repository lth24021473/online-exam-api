import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'

interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
  message: string
}

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'Không thể tải nội dung trang.',
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled render error:', error, info)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="route-loading" role="alert">
          <section className="exam-panel" style={{ maxWidth: '480px', width: '100%' }}>
            <h1>Đã xảy ra lỗi hiển thị</h1>
            <p className="form-error">{this.state.message}</p>
            <p className="exam-muted">
              Có thể phiên bản ứng dụng vừa được cập nhật hoặc kết nối tạm gián đoạn.
            </p>
            <div className="exam-actions" style={{ marginTop: '16px' }}>
              <button
                type="button"
                className="button button-primary button-inline"
                onClick={() => window.location.reload()}
              >
                Tải lại trang
              </button>
            </div>
          </section>
        </div>
      )
    }

    return this.props.children
  }
}
