import { useCallback, useEffect, useState } from 'react';
import {
  API_BASE_URL,
  type ApiInfoResponse,
  type HealthLiveResponse,
  getApiInfo,
  getHealthLive,
} from './lib/api';

type ConnectionState =
  | { status: 'loading' }
  | {
      status: 'connected';
      info: ApiInfoResponse;
      health: HealthLiveResponse;
    }
  | { status: 'error'; message: string };

export function App() {
  const [state, setState] = useState<ConnectionState>({ status: 'loading' });

  const checkConnection = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      const [info, health] = await Promise.all([getApiInfo(), getHealthLive()]);
      setState({ status: 'connected', info, health });
    } catch (error) {
      setState({
        status: 'error',
        message:
          error instanceof Error ? error.message : 'Không kết nối được backend',
      });
    }
  }, []);

  useEffect(() => {
    void checkConnection();
  }, [checkConnection]);

  return (
    <main className="card">
      <h1 className="title">Online Exam Frontend</h1>
      <p className="subtitle">
        Workspace tích hợp <code>frontend/</code> &amp; <code>backend/</code>{' '}
        — API Base: <code>{API_BASE_URL}</code>
      </p>

      <div className="status-row">
        <span>Backend API ({API_BASE_URL})</span>
        {state.status === 'loading' && (
          <span className="badge badge-pending">Đang kiểm tra...</span>
        )}
        {state.status === 'connected' && (
          <span className="badge badge-ok">
            {state.info.name} ({state.info.status})
          </span>
        )}
        {state.status === 'error' && (
          <span className="badge badge-err">Chưa kết nối</span>
        )}
      </div>

      <div className="status-row">
        <span>Health Live ({API_BASE_URL}/health/live)</span>
        {state.status === 'loading' && (
          <span className="badge badge-pending">...</span>
        )}
        {state.status === 'connected' && (
          <span className="badge badge-ok">{state.health.status}</span>
        )}
        {state.status === 'error' && (
          <span className="badge badge-err">{state.message}</span>
        )}
      </div>

      <div className="actions">
        <button type="button" onClick={() => void checkConnection()}>
          Kiểm tra lại kết nối
        </button>
        <a
          className="link-btn"
          href="/docs"
          target="_blank"
          rel="noreferrer"
        >
          Mở Swagger (/docs)
        </a>
        <a
          className="link-btn"
          href={`${API_BASE_URL}`}
          target="_blank"
          rel="noreferrer"
        >
          Xem JSON ({API_BASE_URL})
        </a>
      </div>
    </main>
  );
}
