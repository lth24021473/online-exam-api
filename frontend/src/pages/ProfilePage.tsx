import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError } from '../lib/api';
import {
  type AssignmentTaskStatus,
  type AuthUser,
  type JoinedClassroomItem,
  type StudentAssignmentsResponse,
  getCurrentUser,
  listJoinedClassrooms,
  listMyAssignments,
  loginWithPassword,
  updateMyProfile,
} from '../lib/classrooms.api';

const TOKEN_STORAGE_KEY = 'online_exam_access_token';

type ProfileTab = 'tasks' | 'profile';
type TaskFilter = 'ALL' | AssignmentTaskStatus;

function formatTaskStatusLabel(status: AssignmentTaskStatus): string {
  switch (status) {
    case 'TODO':
      return 'Cần làm';
    case 'IN_PROGRESS':
      return 'Đang làm';
    case 'COMPLETED':
      return 'Đã hoàn thành';
    case 'OVERDUE':
      return 'Quá hạn';
    case 'UPCOMING':
      return 'Sắp mở';
  }
}

function getTaskStatusBadgeClass(status: AssignmentTaskStatus): string {
  switch (status) {
    case 'COMPLETED':
      return 'badge badge-ok';
    case 'IN_PROGRESS':
      return 'badge badge-info';
    case 'TODO':
    case 'UPCOMING':
      return 'badge badge-pending';
    case 'OVERDUE':
      return 'badge badge-err';
  }
}

function formatDateTime(value?: string | null): string {
  if (!value) return 'Không giới hạn';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ProfilePage() {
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

  const [activeTab, setActiveTab] = useState<ProfileTab>('tasks');
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('ALL');
  const [classroomFilter, setClassroomFilter] = useState<string>('');
  const [approvedClasses, setApprovedClasses] = useState<JoinedClassroomItem[]>(
    [],
  );
  const [assignments, setAssignments] =
    useState<StudentAssignmentsResponse | null>(null);
  const [tasksLoading, setTasksLoading] = useState(false);

  // Profile form state
  const [fullName, setFullName] = useState('');
  const [workplace, setWorkplace] = useState('');
  const [currentResidence, setCurrentResidence] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  const showError = (err: unknown, fallback: string) => {
    const text =
      err instanceof ApiError || err instanceof Error ? err.message : fallback;
    setNotice({ type: 'err', text });
  };

  const loadTasks = useCallback(
    async (
      activeToken: string,
      selectedClassroomId: string,
      selectedStatus: TaskFilter,
    ) => {
      setTasksLoading(true);
      try {
        const data = await listMyAssignments(activeToken, {
          classroomId: selectedClassroomId || undefined,
          taskStatus: selectedStatus === 'ALL' ? undefined : selectedStatus,
        });
        setAssignments(data);
      } catch (err) {
        showError(err, 'Không thể tải danh sách nhiệm vụ');
      } finally {
        setTasksLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!token) {
      setUser(null);
      setAuthLoading(false);
      return;
    }

    let cancelled = false;
    setAuthLoading(true);
    Promise.all([getCurrentUser(token), listJoinedClassrooms(token)])
      .then(([me, joined]) => {
        if (cancelled) return;
        setUser(me);
        setFullName(me.fullName);
        setWorkplace(me.workplace || '');
        setCurrentResidence(me.currentResidence || '');
        setApprovedClasses(
          joined.filter((cls) => cls.membershipStatus === 'APPROVED'),
        );
        void loadTasks(token, '', 'ALL');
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
  }, [token, loadTasks]);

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

  const handleLogout = () => {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken('');
    setUser(null);
    setAssignments(null);
    setApprovedClasses([]);
    setNotice(null);
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setSavingProfile(true);
    setNotice(null);
    try {
      const updated = await updateMyProfile(token, {
        fullName: fullName.trim(),
        workplace: workplace.trim() || null,
        currentResidence: currentResidence.trim() || null,
      });
      setUser(updated);
      setNotice({ type: 'ok', text: 'Đã cập nhật thông tin hồ sơ cá nhân' });
    } catch (err) {
      showError(err, 'Không thể cập nhật hồ sơ');
    } finally {
      setSavingProfile(false);
    }
  };

  if (authLoading) {
    return (
      <section className="panel">
        <p className="subtitle">Đang tải hồ sơ và nhiệm vụ...</p>
      </section>
    );
  }

  if (!user) {
    return (
      <section className="panel narrow">
        <h2 className="section-title">Đăng nhập để xem Hồ sơ &amp; Nhiệm vụ</h2>
        <p className="subtitle">
          Xem các bài thi được giáo viên giao riêng theo từng lớp học của bạn.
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
              placeholder="student@example.com"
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

  const summary = assignments?.summary ?? {
    total: 0,
    todo: 0,
    inProgress: 0,
    completed: 0,
    overdue: 0,
    upcoming: 0,
  };

  return (
    <div className="classes-layout">
      <section className="panel user-bar">
        <div>
          <strong>{user.fullName}</strong>{' '}
          <span className="muted">({user.email})</span>
        </div>
        <div className="row-gap">
          <span className="badge badge-info">{user.role}</span>
          <button type="button" onClick={handleLogout}>
            Đăng xuất
          </button>
        </div>
      </section>

      {notice && (
        <div className={`alert alert-${notice.type}`}>{notice.text}</div>
      )}

      <section className="panel">
        <div className="tabs">
          <button
            type="button"
            className={activeTab === 'tasks' ? 'tab active' : 'tab'}
            onClick={() => setActiveTab('tasks')}
          >
            Nhiệm vụ lớp học ({summary.total})
          </button>
          <button
            type="button"
            className={activeTab === 'profile' ? 'tab active' : 'tab'}
            onClick={() => setActiveTab('profile')}
          >
            Thông tin cá nhân
          </button>
        </div>

        {activeTab === 'tasks' && (
          <div className="classes-layout">
            <div className="stat-grid">
              <div className="stat-card">
                <span className="muted small">Tổng nhiệm vụ</span>
                <strong>{summary.total}</strong>
              </div>
              <div className="stat-card">
                <span className="muted small">Cần làm</span>
                <strong>{summary.todo}</strong>
              </div>
              <div className="stat-card">
                <span className="muted small">Đang làm</span>
                <strong>{summary.inProgress}</strong>
              </div>
              <div className="stat-card">
                <span className="muted small">Đã hoàn thành</span>
                <strong>{summary.completed}</strong>
              </div>
              <div className="stat-card">
                <span className="muted small">Quá hạn</span>
                <strong>{summary.overdue}</strong>
              </div>
            </div>

            <div className="detail-header">
              <div className="filter-bar">
                {(
                  [
                    ['ALL', 'Tất cả'],
                    ['TODO', 'Cần làm'],
                    ['IN_PROGRESS', 'Đang làm'],
                    ['UPCOMING', 'Sắp mở'],
                    ['COMPLETED', 'Đã hoàn thành'],
                    ['OVERDUE', 'Quá hạn'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={taskFilter === value ? 'chip active' : 'chip'}
                    onClick={() => {
                      setTaskFilter(value);
                      void loadTasks(token, classroomFilter, value);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <label className="inline-select">
                <span className="muted small">Lớp học:</span>
                <select
                  value={classroomFilter}
                  onChange={(e) => {
                    const nextClassId = e.target.value;
                    setClassroomFilter(nextClassId);
                    void loadTasks(token, nextClassId, taskFilter);
                  }}
                >
                  <option value="">Tất cả lớp đã duyệt</option>
                  {approvedClasses.map((cls) => (
                    <option key={cls.id} value={cls.id}>
                      {cls.name} ({cls.code})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {tasksLoading ? (
              <p className="muted">Đang tải danh sách nhiệm vụ...</p>
            ) : !assignments || assignments.items.length === 0 ? (
              <p className="muted">
                Không có nhiệm vụ nào phù hợp bộ lọc hiện tại.
              </p>
            ) : (
              <div className="class-grid">
                {assignments.items.map((task) => (
                  <article key={task.id} className="class-card">
                    <div className="class-card-head">
                      <strong>{task.title}</strong>
                      <span className={getTaskStatusBadgeClass(task.taskStatus)}>
                        {formatTaskStatusLabel(task.taskStatus)}
                      </span>
                    </div>

                    {task.classroom && (
                      <div className="meta-row">
                        <span className="badge badge-info">
                          {task.classroom.name} · {task.classroom.code}
                        </span>
                        {task.requiresAccessCode && (
                          <span className="badge badge-pending">
                            Cần mã đề
                          </span>
                        )}
                      </div>
                    )}

                    <div className="muted small">
                      Thời lượng: {task.durationMinutes} phút ·{' '}
                      {task._count?.questions ?? 0} câu hỏi
                    </div>
                    <div className="muted small">
                      Hạn nộp: {formatDateTime(task.closesAt)}
                    </div>
                    <div className="muted small">
                      Lượt làm: {task.attemptsUsed ?? 0}/{task.maxAttempts ?? 1}
                      {task.bestScore !== null && (
                        <> · Điểm cao nhất: <strong>{task.bestScore}</strong></>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'profile' && (
          <form
            className="form-stack narrow"
            onSubmit={(e) => void handleSaveProfile(e)}
          >
            <label className="field">
              <span>Họ và tên</span>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Đơn vị / Trường học</span>
              <input
                type="text"
                value={workplace}
                onChange={(e) => setWorkplace(e.target.value)}
                placeholder="VD: THPT Chuyên ..."
              />
            </label>
            <label className="field">
              <span>Nơi ở hiện tại</span>
              <input
                type="text"
                value={currentResidence}
                onChange={(e) => setCurrentResidence(e.target.value)}
                placeholder="VD: Hà Nội"
              />
            </label>
            <button
              type="submit"
              className="btn-primary"
              disabled={savingProfile}
            >
              {savingProfile ? 'Đang lưu...' : 'Lưu thông tin'}
            </button>
          </form>
        )}
      </section>
    </div>
  );
}
