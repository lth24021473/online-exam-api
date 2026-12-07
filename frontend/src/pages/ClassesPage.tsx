import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError } from '../lib/api';
import {
  type AuthUser,
  type ClassroomExamItem,
  type ClassroomItem,
  type ClassroomMemberItem,
  type ClassroomMemberStatus,
  type JoinedClassroomItem,
  approveClassroomMember,
  assignExamToClassroom,
  createClassroom,
  createClassroomExam,
  deleteClassroom,
  getCurrentUser,
  joinClassroom,
  leaveClassroom,
  listClassroomExams,
  listClassroomMembers,
  listJoinedClassrooms,
  listManagedClassrooms,
  listPublicExams,
  loginWithPassword,
  regenerateClassroomCode,
  rejectClassroomMember,
  removeClassroomMember,
  unassignExamFromClassroom,
  updateClassroom,
} from '../lib/classrooms.api';

const TOKEN_STORAGE_KEY = 'online_exam_access_token';

type MemberFilter = 'ALL' | ClassroomMemberStatus;
type DetailTab = 'members' | 'exams' | 'settings';

function formatStatusLabel(status: ClassroomMemberStatus): string {
  switch (status) {
    case 'APPROVED':
      return 'Đã duyệt';
    case 'PENDING':
      return 'Chờ duyệt';
    case 'REJECTED':
      return 'Bị từ chối';
  }
}

function getStatusBadgeClass(status: ClassroomMemberStatus): string {
  switch (status) {
    case 'APPROVED':
      return 'badge badge-ok';
    case 'PENDING':
      return 'badge badge-pending';
    case 'REJECTED':
      return 'badge badge-err';
  }
}

export function ClassesPage() {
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

  const [managed, setManaged] = useState<ClassroomItem[]>([]);
  const [joined, setJoined] = useState<JoinedClassroomItem[]>([]);
  const [listLoading, setListLoading] = useState(false);

  // Join classroom form state
  const [joinCode, setJoinCode] = useState('');
  const [joinPassword, setJoinPassword] = useState('');
  const [joining, setJoining] = useState(false);

  // Create classroom form state
  const [createName, setCreateName] = useState('');
  const [createDescription, setCreateDescription] = useState('');
  const [createPassword, setCreatePassword] = useState('');
  const [createRequireApproval, setCreateRequireApproval] = useState(false);
  const [creating, setCreating] = useState(false);

  // Selected classroom detail state
  const [selected, setSelected] = useState<ClassroomItem | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>('members');
  const [memberFilter, setMemberFilter] = useState<MemberFilter>('ALL');
  const [members, setMembers] = useState<ClassroomMemberItem[]>([]);
  const [exams, setExams] = useState<ClassroomExamItem[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

  // Edit classroom settings state
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editRequireApproval, setEditRequireApproval] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  // Task 15: Classroom exam assignment state
  const [publicExams, setPublicExams] = useState<ClassroomExamItem[]>([]);
  const [selectedAssignExamId, setSelectedAssignExamId] = useState('');
  const [assigningExam, setAssigningExam] = useState(false);
  const [newExamTitle, setNewExamTitle] = useState('');
  const [newExamDuration, setNewExamDuration] = useState('45');
  const [newExamMaxAttempts, setNewExamMaxAttempts] = useState('1');
  const [creatingExam, setCreatingExam] = useState(false);

  const canManageAny =
    user?.role === 'EXAM_MANAGER' || user?.role === 'ADMIN';
  const isSelectedManager =
    Boolean(selected && user) &&
    (user?.role === 'ADMIN' || selected?.managerId === user?.id);

  const showError = (err: unknown, fallback: string) => {
    const text =
      err instanceof ApiError || err instanceof Error ? err.message : fallback;
    setNotice({ type: 'err', text });
  };

  const loadClassrooms = useCallback(
    async (activeToken: string, activeUser: AuthUser) => {
      setListLoading(true);
      try {
        const joinedPromise = listJoinedClassrooms(activeToken);
        const managedPromise =
          activeUser.role === 'EXAM_MANAGER' || activeUser.role === 'ADMIN'
            ? listManagedClassrooms(activeToken)
            : Promise.resolve<ClassroomItem[]>([]);

        const [joinedData, managedData] = await Promise.all([
          joinedPromise,
          managedPromise,
        ]);
        setJoined(joinedData);
        setManaged(managedData);
      } catch (err) {
        showError(err, 'Không thể tải danh sách lớp học');
      } finally {
        setListLoading(false);
      }
    },
    [],
  );

  const loadClassroomDetails = useCallback(
    async (
      activeToken: string,
      classroom: ClassroomItem,
      filter: MemberFilter,
      isManager: boolean,
    ) => {
      setDetailLoading(true);
      try {
        const statusParam =
          isManager && filter !== 'ALL' ? filter : undefined;
        const [memberList, examList, availablePublicExams] = await Promise.all([
          listClassroomMembers(activeToken, classroom.id, statusParam),
          listClassroomExams(activeToken, classroom.id),
          isManager ? listPublicExams(activeToken) : Promise.resolve([]),
        ]);
        setMembers(memberList);
        setExams(examList);
        setPublicExams(availablePublicExams);
      } catch (err) {
        showError(err, 'Không thể tải thông tin chi tiết lớp học');
      } finally {
        setDetailLoading(false);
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
    getCurrentUser(token)
      .then((me) => {
        if (cancelled) return;
        setUser(me);
        void loadClassrooms(token, me);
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
  }, [token, loadClassrooms]);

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
    setManaged([]);
    setJoined([]);
    setSelected(null);
    setNotice(null);
  };

  const handleSelectClassroom = (classroom: ClassroomItem) => {
    setSelected(classroom);
    setDetailTab('members');
    setMemberFilter('ALL');
    setEditName(classroom.name);
    setEditDescription(classroom.description || '');
    setEditPassword('');
    setEditRequireApproval(Boolean(classroom.requireApproval));
    const managerFlag =
      user?.role === 'ADMIN' || classroom.managerId === user?.id;
    void loadClassroomDetails(token, classroom, 'ALL', managerFlag);
  };

  const handleJoinClassroom = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !user) return;
    setJoining(true);
    setNotice(null);
    try {
      const result = await joinClassroom(token, {
        code: joinCode.trim().toUpperCase(),
        password: joinPassword,
      });
      setJoinCode('');
      setJoinPassword('');
      setNotice({
        type: 'ok',
        text:
          result.membershipStatus === 'PENDING'
            ? `Đã gửi yêu cầu tham gia lớp "${result.name}". Vui lòng chờ giáo viên duyệt.`
            : `Tham gia lớp "${result.name}" thành công!`,
      });
      await loadClassrooms(token, user);
    } catch (err) {
      showError(err, 'Không thể tham gia lớp học');
    } finally {
      setJoining(false);
    }
  };

  const handleCreateClassroom = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !user) return;
    setCreating(true);
    setNotice(null);
    try {
      const created = await createClassroom(token, {
        name: createName.trim(),
        description: createDescription.trim() || undefined,
        password: createPassword,
        requireApproval: createRequireApproval,
      });
      setCreateName('');
      setCreateDescription('');
      setCreatePassword('');
      setCreateRequireApproval(false);
      setNotice({
        type: 'ok',
        text: `Đã tạo lớp "${created.name}" — Mã lớp: ${created.code}`,
      });
      await loadClassrooms(token, user);
      handleSelectClassroom(created);
    } catch (err) {
      showError(err, 'Không thể tạo lớp học');
    } finally {
      setCreating(false);
    }
  };

  const handleUpdateSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !user || !selected) return;
    setSavingSettings(true);
    setNotice(null);
    try {
      const payload: {
        name?: string;
        description?: string;
        password?: string;
        requireApproval?: boolean;
      } = {
        name: editName.trim(),
        description: editDescription.trim(),
        requireApproval: editRequireApproval,
      };
      if (editPassword.trim().length > 0) {
        payload.password = editPassword.trim();
      }
      const updated = await updateClassroom(token, selected.id, payload);
      setSelected(updated);
      setEditPassword('');
      setNotice({ type: 'ok', text: 'Đã cập nhật cài đặt lớp học' });
      await loadClassrooms(token, user);
    } catch (err) {
      showError(err, 'Không thể cập nhật lớp học');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleRegenerateCode = async () => {
    if (!token || !user || !selected) return;
    setNotice(null);
    try {
      const updated = await regenerateClassroomCode(token, selected.id);
      setSelected(updated);
      setNotice({
        type: 'ok',
        text: `Đã tạo mã lớp mới: ${updated.code}`,
      });
      await loadClassrooms(token, user);
    } catch (err) {
      showError(err, 'Không thể tạo mã lớp mới');
    }
  };

  const handleDeleteClassroom = async (classroomId: string) => {
    if (!token || !user) return;
    setNotice(null);
    try {
      await deleteClassroom(token, classroomId);
      if (selected?.id === classroomId) {
        setSelected(null);
      }
      setNotice({ type: 'ok', text: 'Đã xóa lớp học' });
      await loadClassrooms(token, user);
    } catch (err) {
      showError(err, 'Không thể xóa lớp học');
    }
  };

  const handleLeaveClassroom = async (classroomId: string) => {
    if (!token || !user) return;
    setNotice(null);
    try {
      await leaveClassroom(token, classroomId);
      if (selected?.id === classroomId) {
        setSelected(null);
      }
      setNotice({ type: 'ok', text: 'Đã rời khỏi lớp học' });
      await loadClassrooms(token, user);
    } catch (err) {
      showError(err, 'Không thể rời khỏi lớp học');
    }
  };

  const handleApproveMember = async (memberUserId: string) => {
    if (!token || !selected) return;
    setNotice(null);
    try {
      await approveClassroomMember(token, selected.id, memberUserId);
      setNotice({ type: 'ok', text: 'Đã duyệt thành viên vào lớp' });
      await loadClassroomDetails(token, selected, memberFilter, isSelectedManager);
    } catch (err) {
      showError(err, 'Không thể duyệt thành viên');
    }
  };

  const handleRejectMember = async (memberUserId: string) => {
    if (!token || !selected) return;
    setNotice(null);
    try {
      await rejectClassroomMember(token, selected.id, memberUserId);
      setNotice({ type: 'ok', text: 'Đã từ chối yêu cầu tham gia' });
      await loadClassroomDetails(token, selected, memberFilter, isSelectedManager);
    } catch (err) {
      showError(err, 'Không thể từ chối thành viên');
    }
  };

  const handleRemoveMember = async (memberUserId: string) => {
    if (!token || !selected || !user) return;
    setNotice(null);
    try {
      await removeClassroomMember(token, selected.id, memberUserId);
      setNotice({ type: 'ok', text: 'Đã xóa thành viên khỏi lớp' });
      await Promise.all([
        loadClassroomDetails(token, selected, memberFilter, isSelectedManager),
        loadClassrooms(token, user),
      ]);
    } catch (err) {
      showError(err, 'Không thể xóa thành viên');
    }
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setNotice({ type: 'ok', text: `Đã sao chép mã lớp ${code}` });
    } catch {
      setNotice({ type: 'ok', text: `Mã lớp: ${code}` });
    }
  };

  const handleAssignExistingExam = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !selected || !user || !selectedAssignExamId) return;
    setAssigningExam(true);
    setNotice(null);
    try {
      await assignExamToClassroom(token, selected.id, selectedAssignExamId);
      setSelectedAssignExamId('');
      setNotice({ type: 'ok', text: 'Đã giao đề thi vào lớp học' });
      await Promise.all([
        loadClassroomDetails(token, selected, memberFilter, isSelectedManager),
        loadClassrooms(token, user),
      ]);
    } catch (err) {
      showError(err, 'Không thể giao đề thi vào lớp');
    } finally {
      setAssigningExam(false);
    }
  };

  const handleCreateClassroomExam = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !selected || !user) return;
    setCreatingExam(true);
    setNotice(null);
    try {
      const created = await createClassroomExam(token, {
        title: newExamTitle.trim(),
        durationMinutes: Math.max(1, Number(newExamDuration) || 45),
        maxAttempts: Math.max(1, Number(newExamMaxAttempts) || 1),
        classroomId: selected.id,
      });
      setNewExamTitle('');
      setNotice({
        type: 'ok',
        text: `Đã tạo đề thi "${created.title}" (DRAFT) riêng cho lớp ${selected.name}`,
      });
      await Promise.all([
        loadClassroomDetails(token, selected, memberFilter, isSelectedManager),
        loadClassrooms(token, user),
      ]);
    } catch (err) {
      showError(err, 'Không thể tạo đề thi cho lớp');
    } finally {
      setCreatingExam(false);
    }
  };

  const handleUnassignExam = async (examId: string) => {
    if (!token || !selected || !user) return;
    setNotice(null);
    try {
      await unassignExamFromClassroom(token, selected.id, examId);
      setNotice({
        type: 'ok',
        text: 'Đã gỡ đề thi khỏi lớp (chuyển về đề công khai)',
      });
      await Promise.all([
        loadClassroomDetails(token, selected, memberFilter, isSelectedManager),
        loadClassrooms(token, user),
      ]);
    } catch (err) {
      showError(err, 'Không thể gỡ đề thi khỏi lớp');
    }
  };

  if (authLoading) {
    return (
      <section className="panel">
        <p className="subtitle">Đang kiểm tra phiên đăng nhập...</p>
      </section>
    );
  }

  if (!user) {
    return (
      <section className="panel narrow">
        <h2 className="section-title">Đăng nhập để quản lý lớp học</h2>
        <p className="subtitle">
          Sử dụng tài khoản học sinh hoặc giáo viên để tạo lớp, tham gia bằng mã
          6 ký tự và duyệt thành viên.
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

      <div className="grid-two">
        <section className="panel">
          <h2 className="section-title">Tham gia lớp học</h2>
          <p className="subtitle">Nhập mã lớp 6 ký tự và mật khẩu lớp.</p>
          <form
            className="form-stack"
            onSubmit={(e) => void handleJoinClassroom(e)}
          >
            <label className="field">
              <span>Mã lớp (6 ký tự)</span>
              <input
                type="text"
                required
                maxLength={6}
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="VD: ABC234"
              />
            </label>
            <label className="field">
              <span>Mật khẩu lớp</span>
              <input
                type="password"
                required
                value={joinPassword}
                onChange={(e) => setJoinPassword(e.target.value)}
                placeholder="Nhập mật khẩu lớp"
              />
            </label>
            <button type="submit" className="btn-primary" disabled={joining}>
              {joining ? 'Đang gửi...' : 'Tham gia lớp'}
            </button>
          </form>
        </section>

        {canManageAny && (
          <section className="panel">
            <h2 className="section-title">Tạo lớp học mới</h2>
            <p className="subtitle">
              Hệ thống tự sinh mã lớp 6 ký tự duy nhất cho mỗi lớp.
            </p>
            <form
              className="form-stack"
              onSubmit={(e) => void handleCreateClassroom(e)}
            >
              <label className="field">
                <span>Tên lớp học</span>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  placeholder="VD: Lớp Toán 12A1"
                />
              </label>
              <label className="field">
                <span>Mô tả (tùy chọn)</span>
                <input
                  type="text"
                  maxLength={300}
                  value={createDescription}
                  onChange={(e) => setCreateDescription(e.target.value)}
                  placeholder="Ôn thi THPT Quốc Gia"
                />
              </label>
              <label className="field">
                <span>Mật khẩu lớp</span>
                <input
                  type="password"
                  required
                  maxLength={50}
                  value={createPassword}
                  onChange={(e) => setCreatePassword(e.target.value)}
                  placeholder="Nhập mật khẩu lớp"
                />
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={createRequireApproval}
                  onChange={(e) => setCreateRequireApproval(e.target.checked)}
                />
                <span>Yêu cầu giáo viên duyệt thành viên mới</span>
              </label>
              <button
                type="submit"
                className="btn-primary"
                disabled={creating}
              >
                {creating ? 'Đang tạo...' : 'Tạo lớp học'}
              </button>
            </form>
          </section>
        )}
      </div>

      {canManageAny && (
        <section className="panel">
          <h2 className="section-title">
            Lớp học bạn quản lý ({managed.length})
          </h2>
          {listLoading ? (
            <p className="muted">Đang tải...</p>
          ) : managed.length === 0 ? (
            <p className="muted">Bạn chưa tạo lớp học nào.</p>
          ) : (
            <div className="class-grid">
              {managed.map((cls) => (
                <article
                  key={cls.id}
                  className={`class-card ${selected?.id === cls.id ? 'active' : ''}`}
                >
                  <div className="class-card-head">
                    <strong>{cls.name}</strong>
                    <button
                      type="button"
                      className="code-pill"
                      onClick={() => void handleCopyCode(cls.code)}
                      title="Sao chép mã lớp"
                    >
                      {cls.code}
                    </button>
                  </div>
                  {cls.description && (
                    <p className="muted small">{cls.description}</p>
                  )}
                  <div className="meta-row">
                    <span
                      className={
                        cls.requireApproval
                          ? 'badge badge-pending'
                          : 'badge badge-ok'
                      }
                    >
                      {cls.requireApproval ? 'Cần duyệt TV' : 'Vào tự do'}
                    </span>
                    <span className="muted small">
                      {cls._count?.members ?? 0} TV · {cls._count?.exams ?? 0}{' '}
                      đề
                    </span>
                  </div>
                  <div className="actions">
                    <button
                      type="button"
                      onClick={() => handleSelectClassroom(cls)}
                    >
                      Quản lý lớp
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="panel">
        <h2 className="section-title">
          Lớp học đã tham gia ({joined.length})
        </h2>
        {listLoading ? (
          <p className="muted">Đang tải...</p>
        ) : joined.length === 0 ? (
          <p className="muted">Bạn chưa tham gia lớp học nào.</p>
        ) : (
          <div className="class-grid">
            {joined.map((cls) => (
              <article
                key={cls.id}
                className={`class-card ${selected?.id === cls.id ? 'active' : ''}`}
              >
                <div className="class-card-head">
                  <strong>{cls.name}</strong>
                  <span className={getStatusBadgeClass(cls.membershipStatus)}>
                    {formatStatusLabel(cls.membershipStatus)}
                  </span>
                </div>
                {cls.manager && (
                  <p className="muted small">GV: {cls.manager.fullName}</p>
                )}
                <div className="meta-row">
                  <code>{cls.code}</code>
                  <span className="muted small">
                    {cls._count?.members ?? 0} TV · {cls._count?.exams ?? 0} đề
                  </span>
                </div>
                <div className="actions">
                  {cls.membershipStatus === 'APPROVED' && (
                    <button
                      type="button"
                      onClick={() => handleSelectClassroom(cls)}
                    >
                      Xem lớp
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-danger"
                    onClick={() => void handleLeaveClassroom(cls.id)}
                  >
                    {cls.membershipStatus === 'PENDING'
                      ? 'Hủy yêu cầu'
                      : 'Rời lớp'}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {selected && (
        <section className="panel">
          <div className="detail-header">
            <div>
              <h2 className="section-title">{selected.name}</h2>
              <p className="subtitle">
                Mã lớp: <code>{selected.code}</code> ·{' '}
                {selected.requireApproval
                  ? 'Chế độ duyệt thành viên: BẬT'
                  : 'Chế độ duyệt thành viên: TẮT'}
              </p>
            </div>
            <div className="row-gap">
              <button
                type="button"
                onClick={() => void handleCopyCode(selected.code)}
              >
                Sao chép mã
              </button>
              {isSelectedManager && (
                <button
                  type="button"
                  onClick={() => void handleRegenerateCode()}
                >
                  Đổi mã 6 ký tự
                </button>
              )}
              <button type="button" onClick={() => setSelected(null)}>
                Đóng
              </button>
            </div>
          </div>

          <div className="tabs">
            <button
              type="button"
              className={detailTab === 'members' ? 'tab active' : 'tab'}
              onClick={() => setDetailTab('members')}
            >
              Thành viên ({members.length})
            </button>
            <button
              type="button"
              className={detailTab === 'exams' ? 'tab active' : 'tab'}
              onClick={() => setDetailTab('exams')}
            >
              Đề thi của lớp ({exams.length})
            </button>
            {isSelectedManager && (
              <button
                type="button"
                className={detailTab === 'settings' ? 'tab active' : 'tab'}
                onClick={() => setDetailTab('settings')}
              >
                Cài đặt lớp
              </button>
            )}
          </div>

          {detailTab === 'members' && (
            <div>
              {isSelectedManager && (
                <div className="filter-bar">
                  {(
                    [
                      ['ALL', 'Tất cả'],
                      ['PENDING', 'Chờ duyệt'],
                      ['APPROVED', 'Đã duyệt'],
                      ['REJECTED', 'Bị từ chối'],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={
                        memberFilter === value ? 'chip active' : 'chip'
                      }
                      onClick={() => {
                        setMemberFilter(value);
                        void loadClassroomDetails(
                          token,
                          selected,
                          value,
                          isSelectedManager,
                        );
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              {detailLoading ? (
                <p className="muted">Đang tải danh sách thành viên...</p>
              ) : members.length === 0 ? (
                <p className="muted">Không có thành viên nào.</p>
              ) : (
                <div className="list-stack">
                  {members.map((member) => (
                    <div key={member.userId} className="status-row">
                      <div>
                        <strong>{member.fullName}</strong>{' '}
                        <span className="muted small">({member.email})</span>
                      </div>
                      <div className="row-gap">
                        <span className={getStatusBadgeClass(member.status)}>
                          {formatStatusLabel(member.status)}
                        </span>
                        {isSelectedManager && member.status === 'PENDING' && (
                          <>
                            <button
                              type="button"
                              className="btn-primary"
                              onClick={() =>
                                void handleApproveMember(member.userId)
                              }
                            >
                              Duyệt
                            </button>
                            <button
                              type="button"
                              className="btn-danger"
                              onClick={() =>
                                void handleRejectMember(member.userId)
                              }
                            >
                              Từ chối
                            </button>
                          </>
                        )}
                        {isSelectedManager && member.status === 'APPROVED' && (
                          <button
                            type="button"
                            className="btn-danger"
                            onClick={() =>
                              void handleRemoveMember(member.userId)
                            }
                          >
                            Xóa
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {detailTab === 'exams' && (
            <div className="classes-layout">
              {isSelectedManager && (
                <div className="grid-two">
                  <form
                    className="form-stack sub-panel"
                    onSubmit={(e) => void handleCreateClassroomExam(e)}
                  >
                    <strong>Tạo đề thi mới riêng cho lớp</strong>
                    <label className="field">
                      <span>Tiêu đề đề thi</span>
                      <input
                        type="text"
                        required
                        maxLength={200}
                        value={newExamTitle}
                        onChange={(e) => setNewExamTitle(e.target.value)}
                        placeholder="VD: Kiểm tra 15 phút Chương 1"
                      />
                    </label>
                    <div className="row-gap">
                      <label className="field" style={{ flex: 1 }}>
                        <span>Thời lượng (phút)</span>
                        <input
                          type="number"
                          min={1}
                          required
                          value={newExamDuration}
                          onChange={(e) => setNewExamDuration(e.target.value)}
                        />
                      </label>
                      <label className="field" style={{ flex: 1 }}>
                        <span>Số lượt tối đa</span>
                        <input
                          type="number"
                          min={1}
                          required
                          value={newExamMaxAttempts}
                          onChange={(e) =>
                            setNewExamMaxAttempts(e.target.value)
                          }
                        />
                      </label>
                    </div>
                    <button
                      type="submit"
                      className="btn-primary"
                      disabled={creatingExam}
                    >
                      {creatingExam ? 'Đang tạo...' : 'Tạo đề riêng cho lớp'}
                    </button>
                  </form>

                  <form
                    className="form-stack sub-panel"
                    onSubmit={(e) => void handleAssignExistingExam(e)}
                  >
                    <strong>Giao đề thi có sẵn vào lớp</strong>
                    <p className="muted small">
                      Chọn đề thi công khai bạn đang sở hữu để cô lập vào lớp
                      này.
                    </p>
                    <label className="field">
                      <span>Chọn đề thi</span>
                      <select
                        value={selectedAssignExamId}
                        onChange={(e) =>
                          setSelectedAssignExamId(e.target.value)
                        }
                      >
                        <option value="">-- Chọn đề thi --</option>
                        {publicExams.map((exam) => (
                          <option key={exam.id} value={exam.id}>
                            {exam.title} ({exam.status})
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="submit"
                      className="btn-primary"
                      disabled={assigningExam || !selectedAssignExamId}
                    >
                      {assigningExam ? 'Đang giao...' : 'Giao vào lớp'}
                    </button>
                  </form>
                </div>
              )}

              {detailLoading ? (
                <p className="muted">Đang tải đề thi...</p>
              ) : exams.length === 0 ? (
                <p className="muted">Lớp học này chưa có đề thi nào.</p>
              ) : (
                <div className="list-stack">
                  {exams.map((exam) => (
                    <div key={exam.id} className="status-row">
                      <div>
                        <strong>{exam.title}</strong>
                        <div className="muted small">
                          Thời gian: {exam.durationMinutes} phút ·{' '}
                          {exam._count?.questions ?? 0} câu hỏi
                          {typeof exam.attemptsUsed === 'number' && (
                            <>
                              {' '}
                              · Lượt làm: {exam.attemptsUsed}/
                              {exam.maxAttempts ?? 1}
                            </>
                          )}
                        </div>
                      </div>
                      <div className="row-gap">
                        <span className="badge badge-info">{exam.status}</span>
                        {isSelectedManager && (
                          <button
                            type="button"
                            className="btn-danger"
                            onClick={() => void handleUnassignExam(exam.id)}
                          >
                            Gỡ khỏi lớp
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {detailTab === 'settings' && isSelectedManager && (
            <form
              className="form-stack narrow"
              onSubmit={(e) => void handleUpdateSettings(e)}
            >
              <label className="field">
                <span>Tên lớp học</span>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                />
              </label>
              <label className="field">
                <span>Mô tả</span>
                <input
                  type="text"
                  maxLength={300}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                />
              </label>
              <label className="field">
                <span>Mật khẩu lớp mới (để trống nếu giữ nguyên)</span>
                <input
                  type="password"
                  maxLength={50}
                  value={editPassword}
                  onChange={(e) => setEditPassword(e.target.value)}
                  placeholder="••••••••"
                />
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={editRequireApproval}
                  onChange={(e) => setEditRequireApproval(e.target.checked)}
                />
                <span>Yêu cầu giáo viên duyệt thành viên mới</span>
              </label>
              <div className="actions">
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={savingSettings}
                >
                  {savingSettings ? 'Đang lưu...' : 'Lưu thay đổi'}
                </button>
                <button
                  type="button"
                  className="btn-danger"
                  onClick={() => void handleDeleteClassroom(selected.id)}
                >
                  Xóa lớp học
                </button>
              </div>
            </form>
          )}
        </section>
      )}
    </div>
  );
}
