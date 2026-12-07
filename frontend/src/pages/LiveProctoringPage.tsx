import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError } from '../lib/api';
import {
  type AuthUser,
  type ClassroomExamItem,
  getCurrentUser,
  listPublicExams,
  loginWithPassword,
} from '../lib/classrooms.api';
import {
  type ProctorConnectionStatus,
  type ProctorExamLiveSnapshot,
  type ProctorRecentViolation,
  type ProctorStudentSnapshot,
  type ViolationType,
  createProctoringSocket,
  getExamLiveSnapshot,
} from '../lib/proctoring.api';

const TOKEN_STORAGE_KEY = 'online_exam_access_token';

type StudentFilter = 'ALL' | 'ONLINE' | 'VIOLATIONS' | 'OFFLINE' | 'FINISHED';
type WsState = 'disconnected' | 'connecting' | 'connected';

interface LiveProctoringPageProps {
  examId: string | null;
  onSelectExamId: (examId: string) => void;
}

function formatConnectionLabel(status: ProctorConnectionStatus): string {
  switch (status) {
    case 'ONLINE':
      return 'Đang thi';
    case 'IDLE':
      return 'Tạm dừng';
    case 'OFFLINE':
      return 'Mất kết nối';
    case 'SUBMITTED':
      return 'Đã nộp bài';
    case 'TERMINATED':
      return 'Đình chỉ thi';
  }
}

function getConnectionBadgeClass(status: ProctorConnectionStatus): string {
  switch (status) {
    case 'ONLINE':
      return 'badge badge-ok';
    case 'IDLE':
      return 'badge badge-pending';
    case 'OFFLINE':
    case 'TERMINATED':
      return 'badge badge-err';
    case 'SUBMITTED':
      return 'badge badge-info';
  }
}

function formatViolationType(type: ViolationType): string {
  switch (type) {
    case 'TAB_SWITCH':
      return 'Chuyển tab';
    case 'FULLSCREEN_EXIT':
      return 'Thoát toàn màn hình';
    case 'DEVTOOLS_OPEN':
      return 'Mở DevTools';
    case 'CLIPBOARD_ACTION':
      return 'Sao chép / Dán';
    case 'MULTIPLE_FACES':
      return 'Nhiều khuôn mặt';
    case 'NO_FACE_DETECTED':
      return 'Không thấy khuôn mặt';
  }
}

function formatTime(iso?: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function recomputeSummary(students: ProctorStudentSnapshot[]) {
  const summary = {
    total: students.length,
    online: 0,
    idle: 0,
    offline: 0,
    submitted: 0,
    terminated: 0,
    totalViolations: 0,
  };
  for (const s of students) {
    summary.totalViolations += s.violationCount;
    switch (s.connectionStatus) {
      case 'ONLINE':
        summary.online += 1;
        break;
      case 'IDLE':
        summary.idle += 1;
        break;
      case 'OFFLINE':
        summary.offline += 1;
        break;
      case 'SUBMITTED':
        summary.submitted += 1;
        break;
      case 'TERMINATED':
        summary.terminated += 1;
        break;
    }
  }
  return summary;
}

export function LiveProctoringPage({
  examId,
  onSelectExamId,
}: LiveProctoringPageProps) {
  const [token, setToken] = useState<string>(
    () => localStorage.getItem(TOKEN_STORAGE_KEY) || '',
  );
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(Boolean(token));
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [notice, setNotice] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const [managedExams, setManagedExams] = useState<ClassroomExamItem[]>([]);
  const [manualExamId, setManualExamId] = useState(examId || '');
  const [snapshot, setSnapshot] = useState<ProctorExamLiveSnapshot | null>(null);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [wsState, setWsState] = useState<WsState>('disconnected');
  const [filter, setFilter] = useState<StudentFilter>('ALL');
  const [searchText, setSearchText] = useState('');

  const canProctor = user?.role === 'EXAM_MANAGER' || user?.role === 'ADMIN';

  const showError = useCallback((err: unknown, fallback: string) => {
    const text =
      err instanceof ApiError || err instanceof Error ? err.message : fallback;
    setNotice({ type: 'err', text });
  }, []);

  useEffect(() => {
    setManualExamId(examId || '');
  }, [examId]);

  useEffect(() => {
    if (!token) {
      setUser(null);
      setAuthLoading(false);
      return;
    }

    let cancelled = false;
    setAuthLoading(true);
    getCurrentUser(token)
      .then(async (me) => {
        if (cancelled) return;
        setUser(me);
        if (me.role === 'EXAM_MANAGER' || me.role === 'ADMIN') {
          try {
            const list = await listPublicExams(token);
            if (!cancelled) setManagedExams(list);
          } catch {
            // Non-blocking
          }
        }
      })
      .catch(() => {
        if (cancelled) return;
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        setToken('');
        setUser(null);
      })
      .finally(() => {
        if (!cancelled) setAuthLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  const fetchSnapshot = useCallback(async () => {
    if (!token || !examId || !canProctor) return;
    setLoadingSnapshot(true);
    setNotice(null);
    try {
      const data = await getExamLiveSnapshot(token, examId);
      setSnapshot(data);
    } catch (err) {
      showError(err, 'Không thể tải dữ liệu phòng thi trực tiếp');
    } finally {
      setLoadingSnapshot(false);
    }
  }, [token, examId, canProctor, showError]);

  useEffect(() => {
    if (!token || !examId || !canProctor) {
      setSnapshot(null);
      setWsState('disconnected');
      return;
    }

    void fetchSnapshot();

    setWsState('connecting');
    const socket = createProctoringSocket(token);

    socket.on('connect', () => {
      setWsState('connected');
      socket.emit('proctor:join', { examId });
    });

    socket.on('disconnect', () => {
      setWsState('disconnected');
    });

    socket.on('connect_error', (err: Error) => {
      setWsState('disconnected');
      setNotice({
        type: 'err',
        text: `Lỗi kết nối WebSocket: ${err.message}`,
      });
    });

    socket.on('proctor:error', (payload: { message?: string }) => {
      if (payload?.message) {
        setNotice({ type: 'err', text: payload.message });
      }
    });

    socket.on('proctor:snapshot', (incoming: ProctorExamLiveSnapshot) => {
      setSnapshot(incoming);
    });

    socket.on(
      'student:presence',
      (payload: {
        attemptId: string;
        connectionStatus: ProctorConnectionStatus;
        timestamp?: string;
      }) => {
        setSnapshot((prev) => {
          if (!prev) return prev;
          const exists = prev.students.some(
            (s) => s.attemptId === payload.attemptId,
          );
          if (!exists) {
            void fetchSnapshot();
            return prev;
          }
          const students = prev.students.map((s) =>
            s.attemptId === payload.attemptId
              ? {
                  ...s,
                  connectionStatus: payload.connectionStatus,
                  lastHeartbeatAt: payload.timestamp ?? s.lastHeartbeatAt,
                }
              : s,
          );
          return {
            ...prev,
            students,
            summary: recomputeSummary(students),
          };
        });
      },
    );

    socket.on(
      'student:heartbeat',
      (payload: {
        attemptId: string;
        connectionStatus: ProctorConnectionStatus;
        isFullscreen: boolean | null;
        tabFocused: boolean | null;
        answeredCount: number | null;
        lastHeartbeatAt: string;
      }) => {
        setSnapshot((prev) => {
          if (!prev) return prev;
          const students = prev.students.map((s) =>
            s.attemptId === payload.attemptId
              ? {
                  ...s,
                  connectionStatus: payload.connectionStatus,
                  isFullscreen: payload.isFullscreen ?? s.isFullscreen,
                  tabFocused: payload.tabFocused ?? s.tabFocused,
                  answeredCount:
                    payload.answeredCount !== null &&
                    payload.answeredCount !== undefined
                      ? payload.answeredCount
                      : s.answeredCount,
                  lastHeartbeatAt: payload.lastHeartbeatAt,
                }
              : s,
          );
          return {
            ...prev,
            students,
            summary: recomputeSummary(students),
          };
        });
      },
    );

    socket.on(
      'student:violation',
      (payload: {
        id: string;
        attemptId: string;
        userId: string;
        fullName?: string;
        type: ViolationType;
        detail: string | null;
        violationCount: number;
        maxViolations: number;
        terminated: boolean;
        createdAt: string;
      }) => {
        setSnapshot((prev) => {
          if (!prev) return prev;
          let studentName = payload.fullName || 'Thí sinh';
          const students = prev.students.map((s) => {
            if (s.attemptId !== payload.attemptId) return s;
            studentName = s.fullName;
            return {
              ...s,
              violationCount: payload.violationCount,
              connectionStatus: payload.terminated
                ? ('TERMINATED' as ProctorConnectionStatus)
                : s.connectionStatus,
              terminatedReason: payload.terminated
                ? 'EXCEEDED_VIOLATIONS'
                : s.terminatedReason,
              lastViolation: {
                id: payload.id,
                type: payload.type,
                detail: payload.detail,
                createdAt: payload.createdAt,
              },
            };
          });

          const nextViolation: ProctorRecentViolation = {
            id: payload.id,
            attemptId: payload.attemptId,
            userId: payload.userId,
            fullName: studentName,
            type: payload.type,
            detail: payload.detail,
            createdAt: payload.createdAt,
          };

          const recentViolations = [
            nextViolation,
            ...prev.recentViolations.filter((v) => v.id !== payload.id),
          ].slice(0, 30);

          return {
            ...prev,
            students,
            recentViolations,
            summary: recomputeSummary(students),
          };
        });
      },
    );

    socket.on(
      'student:submitted',
      (payload: {
        attemptId: string;
        connectionStatus: ProctorConnectionStatus;
        terminatedReason?: string | null;
        submittedAt?: string;
      }) => {
        setSnapshot((prev) => {
          if (!prev) return prev;
          const students = prev.students.map((s) =>
            s.attemptId === payload.attemptId
              ? {
                  ...s,
                  attemptStatus: 'SUBMITTED' as const,
                  connectionStatus: payload.connectionStatus,
                  terminatedReason:
                    payload.terminatedReason ?? s.terminatedReason,
                  submittedAt: payload.submittedAt ?? new Date().toISOString(),
                }
              : s,
          );
          return {
            ...prev,
            students,
            summary: recomputeSummary(students),
          };
        });
      },
    );

    return () => {
      socket.emit('proctor:leave', { examId });
      socket.disconnect();
    };
  }, [token, examId, canProctor, fetchSnapshot]);

  const filteredStudents = useMemo(() => {
    if (!snapshot) return [];
    const q = searchText.trim().toLowerCase();
    return snapshot.students.filter((s) => {
      if (q) {
        const matched =
          s.fullName.toLowerCase().includes(q) ||
          s.email.toLowerCase().includes(q);
        if (!matched) return false;
      }
      switch (filter) {
        case 'ONLINE':
          return s.connectionStatus === 'ONLINE' || s.connectionStatus === 'IDLE';
        case 'VIOLATIONS':
          return s.violationCount > 0;
        case 'OFFLINE':
          return s.connectionStatus === 'OFFLINE';
        case 'FINISHED':
          return (
            s.connectionStatus === 'SUBMITTED' ||
            s.connectionStatus === 'TERMINATED'
          );
        default:
          return true;
      }
    });
  }, [snapshot, filter, searchText]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    try {
      const res = await loginWithPassword(loginEmail.trim(), loginPassword);
      localStorage.setItem(TOKEN_STORAGE_KEY, res.accessToken);
      setToken(res.accessToken);
      setLoginPassword('');
    } catch (err) {
      showError(err, 'Đăng nhập thất bại');
    }
  };

  if (authLoading) {
    return (
      <section className="panel">
        <p className="subtitle">Đang kiểm tra quyền giám thị...</p>
      </section>
    );
  }

  if (!user) {
    return (
      <section className="panel narrow">
        <h2 className="section-title">Đăng nhập Giám thị Phòng thi</h2>
        <p className="subtitle">
          Sử dụng tài khoản <code>EXAM_MANAGER</code> hoặc <code>ADMIN</code> để
          giám sát thí sinh trực tiếp qua WebSocket.
        </p>
        {notice && (
          <div className={`alert alert-${notice.type}`}>{notice.text}</div>
        )}
        <form className="form-stack" onSubmit={(e) => void handleLogin(e)}>
          <label className="field">
            <span>Email</span>
            <input
              type="email"
              required
              value={loginEmail}
              onChange={(e) => setLoginEmail(e.target.value)}
              placeholder="teacher@example.com"
            />
          </label>
          <label className="field">
            <span>Mật khẩu</span>
            <input
              type="password"
              required
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
              placeholder="••••••••"
            />
          </label>
          <button type="submit" className="btn-primary">
            Đăng nhập
          </button>
        </form>
      </section>
    );
  }

  if (!canProctor) {
    return (
      <section className="panel">
        <h2 className="section-title">Không đủ quyền truy cập</h2>
        <p className="subtitle">
          Dashboard giám sát trực tiếp chỉ dành cho giáo viên (
          <code>EXAM_MANAGER</code>) hoặc quản trị viên (<code>ADMIN</code>).
        </p>
      </section>
    );
  }

  return (
    <div className="classes-layout">
      <section className="panel">
        <div className="detail-header">
          <div>
            <h2 className="section-title">
              Giám sát Phòng thi Trực tiếp (Live Proctoring)
            </h2>
            <p className="subtitle">
              {snapshot
                ? `${snapshot.exam.title} · Giới hạn vi phạm: ${snapshot.exam.maxViolations}`
                : 'Chọn đề thi hoặc nhập Exam ID để bắt đầu giám sát realtime.'}
            </p>
          </div>
          <div className="row-gap">
            <span
              className={
                wsState === 'connected'
                  ? 'badge badge-ok'
                  : wsState === 'connecting'
                    ? 'badge badge-pending'
                    : 'badge badge-err'
              }
            >
              {wsState === 'connected'
                ? 'WS Trực tuyến'
                : wsState === 'connecting'
                  ? 'WS Đang kết nối...'
                  : 'WS Ngoại tuyến'}
            </span>
            {examId && (
              <button
                type="button"
                onClick={() => void fetchSnapshot()}
                disabled={loadingSnapshot}
              >
                Làm mới
              </button>
            )}
          </div>
        </div>

        <form
          className="row-gap"
          onSubmit={(e) => {
            e.preventDefault();
            if (manualExamId.trim()) onSelectExamId(manualExamId.trim());
          }}
        >
          {managedExams.length > 0 && (
            <select
              className="proctor-select"
              value={examId || ''}
              onChange={(e) => {
                if (e.target.value) onSelectExamId(e.target.value);
              }}
            >
              <option value="">-- Chọn đề thi của bạn --</option>
              {managedExams.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} ({item.status})
                </option>
              ))}
            </select>
          )}
          <input
            className="proctor-input"
            type="text"
            value={manualExamId}
            onChange={(e) => setManualExamId(e.target.value)}
            placeholder="Hoặc nhập Exam ObjectId (24 ký tự)..."
          />
          <button type="submit" className="btn-primary">
            Mở phòng giám sát
          </button>
        </form>
      </section>

      {notice && (
        <div className={`alert alert-${notice.type}`}>{notice.text}</div>
      )}

      {snapshot && (
        <>
          <section className="stat-grid">
            <div className="stat-card">
              <span className="muted small">Tổng thí sinh</span>
              <strong>{snapshot.summary.total}</strong>
            </div>
            <div className="stat-card">
              <span className="muted small">Đang thi (Online)</span>
              <strong>{snapshot.summary.online}</strong>
            </div>
            <div className="stat-card">
              <span className="muted small">Mất kết nối</span>
              <strong>{snapshot.summary.offline}</strong>
            </div>
            <div className="stat-card">
              <span className="muted small">Đã nộp bài</span>
              <strong>{snapshot.summary.submitted}</strong>
            </div>
            <div className="stat-card">
              <span className="muted small">Đình chỉ thi</span>
              <strong>{snapshot.summary.terminated}</strong>
            </div>
            <div className="stat-card">
              <span className="muted small">Tổng vi phạm</span>
              <strong>{snapshot.summary.totalViolations}</strong>
            </div>
          </section>

          <div className="proctor-split">
            <section className="panel">
              <div className="detail-header">
                <div className="filter-bar">
                  {(
                    [
                      ['ALL', 'Tất cả'],
                      ['ONLINE', 'Đang thi'],
                      ['VIOLATIONS', 'Có vi phạm'],
                      ['OFFLINE', 'Mất kết nối'],
                      ['FINISHED', 'Đã kết thúc'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={filter === val ? 'chip active' : 'chip'}
                      onClick={() => setFilter(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <input
                  className="proctor-input"
                  type="search"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Tìm thí sinh..."
                />
              </div>

              {filteredStudents.length === 0 ? (
                <p className="muted">Chưa có thí sinh nào phù hợp bộ lọc.</p>
              ) : (
                <div className="class-grid">
                  {filteredStudents.map((student) => {
                    const progressPct =
                      student.totalQuestions > 0
                        ? Math.min(
                            100,
                            Math.round(
                              (student.answeredCount / student.totalQuestions) *
                                100,
                            ),
                          )
                        : 0;
                    return (
                      <article
                        key={student.attemptId}
                        className={`class-card ${
                          student.violationCount > 0 ? 'warn-card' : ''
                        }`}
                      >
                        <div className="class-card-head">
                          <div>
                            <strong>{student.fullName}</strong>
                            <div className="muted small">{student.email}</div>
                          </div>
                          <span
                            className={getConnectionBadgeClass(
                              student.connectionStatus,
                            )}
                          >
                            {formatConnectionLabel(student.connectionStatus)}
                          </span>
                        </div>

                        <div className="progress-track">
                          <div
                            className="progress-fill"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>

                        <div className="meta-row small">
                          <span>
                            Tiến độ: <strong>{student.answeredCount}</strong>/
                            {student.totalQuestions}
                          </span>
                          <span
                            className={
                              student.violationCount > 0
                                ? 'badge badge-err'
                                : 'badge badge-ok'
                            }
                          >
                            Vi phạm: {student.violationCount}/
                            {student.maxViolations}
                          </span>
                        </div>

                        <div className="meta-row muted small">
                          <span>
                            Heartbeat: {formatTime(student.lastHeartbeatAt)}
                          </span>
                          {student.isFullscreen !== null && (
                            <span>
                              {student.isFullscreen
                                ? 'Toàn màn hình'
                                : 'Thoát FS'}
                            </span>
                          )}
                        </div>

                        {student.lastViolation && (
                          <div className="violation-note small">
                            Gần nhất:{' '}
                            <strong>
                              {formatViolationType(student.lastViolation.type)}
                            </strong>{' '}
                            ({formatTime(student.lastViolation.createdAt)})
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            <aside className="panel">
              <h3 className="section-title">
                Nhật ký vi phạm realtime ({snapshot.recentViolations.length})
              </h3>
              {snapshot.recentViolations.length === 0 ? (
                <p className="muted small">Chưa ghi nhận vi phạm nào.</p>
              ) : (
                <div className="list-stack">
                  {snapshot.recentViolations.map((v) => (
                    <div key={v.id} className="violation-item">
                      <div className="class-card-head">
                        <strong>{v.fullName}</strong>
                        <span className="muted small">
                          {formatTime(v.createdAt)}
                        </span>
                      </div>
                      <div className="row-gap">
                        <span className="badge badge-err">
                          {formatViolationType(v.type)}
                        </span>
                        {v.detail && (
                          <span className="muted small">{v.detail}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
