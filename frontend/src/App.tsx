import { useCallback, useEffect, useState } from 'react';
import {
  API_BASE_URL,
  type ApiInfoResponse,
  type HealthLiveResponse,
  getApiInfo,
  getHealthLive,
} from './lib/api';
import { ClassesPage } from './pages/ClassesPage';
import { ProfilePage } from './pages/ProfilePage';

type ConnectionState =
  | { status: 'loading' }
  | {
      status: 'connected';
      info: ApiInfoResponse;
      health: HealthLiveResponse;
    }
  | { status: 'error'; message: string };

type RoutePath = '/' | '/classes' | '/profile';

function resolveRoute(pathname: string): RoutePath {
  if (pathname.startsWith('/classes')) return '/classes';
  if (pathname.startsWith('/profile')) return '/profile';
  return '/';
}

export function App() {
  const [route, setRoute] = useState<RoutePath>(() =>
    resolveRoute(window.location.pathname),
  );
  const [state, setState] = useState<ConnectionState>({ status: 'loading' });

  const navigate = useCallback((target: RoutePath) => {
    if (window.location.pathname !== target) {
      window.history.pushState({}, '', target);
    }
    setRoute(target);
  }, []);

  useEffect(() => {
    const onPopState = () => setRoute(resolveRoute(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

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
    <div className="app-shell">
      <header className="top-nav">
        <div className="brand">Online Exam System</div>
        <nav className="nav-links">
          <button
            type="button"
            className={route === '/' ? 'nav-btn active' : 'nav-btn'}
            onClick={() => navigate('/')}
          >
            Trạng thái hệ thống
          </button>
          <button
            type="button"
            className={route === '/classes' ? 'nav-btn active' : 'nav-btn'}
            onClick={() => navigate('/classes')}
          >
            Lớp học (/classes)
          </button>
          <button
            type="button"
            className={route === '/profile' ? 'nav-btn active' : 'nav-btn'}
            onClick={() => navigate('/profile')}
          >
            Hồ sơ &amp; Nhiệm vụ (/profile)
          </button>
          <a
            className="link-btn"
            href="/docs"
            target="_blank"
            rel="noreferrer"
          >
            Swagger (/docs)
          </a>
        </nav>
      </header>

      {route === '/classes' ? (
        <ClassesPage />
      ) : route === '/profile' ? (
        <ProfilePage />
      ) : (
        <main className="card">
          <h1 className="title">Online Exam Frontend</h1>
          <p className="subtitle">
            Workspace tích hợp <code>frontend/</code> &amp;{' '}
            <code>backend/</code> — API Base: <code>{API_BASE_URL}</code>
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
            <button
              type="button"
              className="btn-primary"
              onClick={() => navigate('/classes')}
            >
              Mở Quản lý Lớp học (/classes)
            </button>
            <button
              type="button"
              onClick={() => navigate('/profile')}
            >
              Mở Nhiệm vụ trong Hồ sơ (/profile)
            </button>
            <button type="button" onClick={() => void checkConnection()}>
              Kiểm tra lại kết nối
            </button>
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
      )}
    </div>
  );
}
