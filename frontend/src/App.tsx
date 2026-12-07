<<<<<<< HEAD
import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from './auth/AuthProvider'
import ErrorBoundary from './components/ErrorBoundary'
import { AccountProfileProvider } from './profile/AccountProfileProvider'
import AppRouter from './router/AppRouter'
import { ThemeProvider } from './theme/ThemeProvider'
import './App.css'
import './Exams.css'
=======
import { useCallback, useEffect, useState } from 'react';
import {
  API_BASE_URL,
  type ApiInfoResponse,
  type HealthLiveResponse,
  getApiInfo,
  getHealthLive,
} from './lib/api';
import { ClassesPage } from './pages/ClassesPage';
import { ExamToolsPage } from './pages/ExamToolsPage';
import { LiveProctoringPage } from './pages/LiveProctoringPage';
import { ProfilePage } from './pages/ProfilePage';

type ConnectionState =
  | { status: 'loading' }
  | {
      status: 'connected';
      info: ApiInfoResponse;
      health: HealthLiveResponse;
    }
  | { status: 'error'; message: string };

type RouteMatch =
  | { page: 'home' }
  | { page: 'classes' }
  | { page: 'profile' }
  | { page: 'live'; examId: string | null }
  | { page: 'tools' };

function resolveRoute(pathname: string): RouteMatch {
  const liveMatch = /^\/manage\/exams\/([^/]+)\/live\/?$/.exec(pathname);
  if (liveMatch) {
    return { page: 'live', examId: liveMatch[1] };
  }
  if (pathname.startsWith('/manage/exams/live')) {
    return { page: 'live', examId: null };
  }
  if (pathname.startsWith('/manage/exams/tools')) {
    return { page: 'tools' };
  }
  if (pathname.startsWith('/classes')) return { page: 'classes' };
  if (pathname.startsWith('/profile')) return { page: 'profile' };
  return { page: 'home' };
}

export function App() {
  const [route, setRoute] = useState<RouteMatch>(() =>
    resolveRoute(window.location.pathname),
  );
  const [state, setState] = useState<ConnectionState>({ status: 'loading' });

  const navigate = useCallback((targetPath: string) => {
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setRoute(resolveRoute(targetPath));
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
>>>>>>> c6cb5fb3269a8ad84a6b38f96fa55d6fa8305698

export default function App() {
  return (
<<<<<<< HEAD
    <ThemeProvider>
      <ErrorBoundary>
        <BrowserRouter>
          <AuthProvider>
            <AccountProfileProvider>
              <AppRouter />
            </AccountProfileProvider>
          </AuthProvider>
        </BrowserRouter>
      </ErrorBoundary>
    </ThemeProvider>
  )
=======
    <div className="app-shell">
      <header className="top-nav">
        <div className="brand">Online Exam System</div>
        <nav className="nav-links">
          <button
            type="button"
            className={route.page === 'home' ? 'nav-btn active' : 'nav-btn'}
            onClick={() => navigate('/')}
          >
            Trạng thái hệ thống
          </button>
          <button
            type="button"
            className={route.page === 'classes' ? 'nav-btn active' : 'nav-btn'}
            onClick={() => navigate('/classes')}
          >
            Lớp học (/classes)
          </button>
          <button
            type="button"
            className={route.page === 'profile' ? 'nav-btn active' : 'nav-btn'}
            onClick={() => navigate('/profile')}
          >
            Hồ sơ &amp; Nhiệm vụ (/profile)
          </button>
          <button
            type="button"
            className={route.page === 'live' ? 'nav-btn active' : 'nav-btn'}
            onClick={() => navigate('/manage/exams/live')}
          >
            Giám sát trực tiếp
          </button>
          <button
            type="button"
            className={route.page === 'tools' ? 'nav-btn active' : 'nav-btn'}
            onClick={() => navigate('/manage/exams/tools')}
          >
            Xuất Excel / Import Đề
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

      {route.page === 'classes' ? (
        <ClassesPage />
      ) : route.page === 'profile' ? (
        <ProfilePage />
      ) : route.page === 'live' ? (
        <LiveProctoringPage
          examId={route.examId}
          onSelectExamId={(id) => navigate(`/manage/exams/${id}/live`)}
        />
      ) : route.page === 'tools' ? (
        <ExamToolsPage />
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
            <button type="button" onClick={() => navigate('/profile')}>
              Mở Nhiệm vụ trong Hồ sơ (/profile)
            </button>
            <button
              type="button"
              onClick={() => navigate('/manage/exams/live')}
            >
              Giám sát phòng thi (/manage/exams/:id/live)
            </button>
            <button type="button" onClick={() => void checkConnection()}>
              Kiểm tra lại kết nối
            </button>
          </div>
        </main>
      )}
    </div>
  );
>>>>>>> c6cb5fb3269a8ad84a6b38f96fa55d6fa8305698
}
