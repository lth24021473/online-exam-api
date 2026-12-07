<<<<<<< HEAD
import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent, KeyboardEvent } from 'react'
import {
  BookOpen,
  BriefcaseBusiness,
  CalendarDays,
  Check,
  ClipboardList,
  Mail,
  MapPin,
  ShieldCheck,
  UsersRound,
} from 'lucide-react'
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import type { AuthUser } from '../api/auth.api'
import { useAuth } from '../auth/useAuth'
import { roleLabels } from '../auth/roles'
import { useAutoDismissNotice } from '../hooks/useAutoDismissNotice'
import { useProfileAvatar } from '../profile/useProfileAvatar'
import { useProfileCover } from '../profile/useProfileCover'
import { useAccountProfile } from '../profile/useAccountProfile'
import './ProfilePage.css'

const tabs = [
  { id: 'about', label: 'Giới thiệu' },
  { id: 'classes', label: 'Lớp học' },
  { id: 'tasks', label: 'Nhiệm vụ' },
  { id: 'edit', label: 'Chỉnh sửa tài khoản' },
] as const

type ProfileTab = (typeof tabs)[number]['id']

function Avatar({ avatar, fullName }: { avatar: string | null; fullName: string }) {
  const initials =
    fullName
      .trim()
      .split(/\s+/)
      .slice(-2)
      .map((word) => Array.from(word)[0])
      .join('')
      .toLocaleUpperCase('vi-VN') || '?'
  return (
    <div className="account-avatar">
      {avatar ? (
        <img src={avatar} alt={`Ảnh đại diện của ${fullName}`} decoding="async" />
      ) : (
        <span
          className="account-avatar-initials"
          role="img"
          aria-label={`Ảnh đại diện của ${fullName}`}
        >
          {initials}
        </span>
      )}
    </div>
  )
}

function ProfileContent({ user }: { user: AuthUser }) {
  const { profile, saveProfile } = useAccountProfile()
  const fullName = profile.fullName
  const [draft, setDraft] = useState(profile)
  const [prevProfile, setPrevProfile] = useState(profile)
  if (prevProfile !== profile) {
    setPrevProfile(profile)
    setDraft(profile)
  }
  const [editError, setEditError] = useState('')
  const [editNotice, setEditNotice] = useAutoDismissNotice()
  const [searchParams, setSearchParams] = useSearchParams()
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const coverInput = useRef<HTMLInputElement>(null)
  const {
    avatar,
    saving,
    storageUnavailable: avatarStorageUnavailable,
    error,
    notice,
    updateAvatar,
    updateAvatarUrl,
    removeAvatar,
  } = useProfileAvatar(user.id, user.avatar)
  const {
    cover,
    saving: savingCover,
    storageUnavailable: coverStorageUnavailable,
    error: coverError,
    notice: coverNotice,
    updateCover,
    updateCoverUrl,
    removeCover,
  } = useProfileCover(user.id, user.cover)

  const [avatarUrlInput, setAvatarUrlInput] = useState(user.avatar ?? '')
  const [coverUrlInput, setCoverUrlInput] = useState(user.cover ?? '')
  const [showAvatarUrlBox, setShowAvatarUrlBox] = useState(false)
  const [showCoverUrlBox, setShowCoverUrlBox] = useState(false)

  const requestedTab = searchParams.get('tab')
  const activeTab: ProfileTab = tabs.find((tab) => tab.id === requestedTab)?.id ?? 'about'
  const role = roleLabels[user.role]
  const joined = new Date(user.createdAt).toLocaleDateString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
  })

  useEffect(() => {
    function keepActiveTabVisible() {
      const selected = tabRefs.current[tabs.findIndex((tab) => tab.id === activeTab)]
      const bar = selected?.parentElement
      if (!selected || !bar) return
      const buttonBounds = selected.getBoundingClientRect()
      const barBounds = bar.getBoundingClientRect()
      if (buttonBounds.left < barBounds.left) {
        bar.scrollLeft += buttonBounds.left - barBounds.left
      } else if (buttonBounds.right > barBounds.right) {
        bar.scrollLeft += buttonBounds.right - barBounds.right
      }
    }
    keepActiveTabVisible()
    window.addEventListener('resize', keepActiveTabVisible)
    return () => window.removeEventListener('resize', keepActiveTabVisible)
  }, [activeTab])

  function selectTab(tab: ProfileTab) {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous)
      next.set('tab', tab)
      return next
    })
  }

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    switch (event.key) {
      case 'ArrowRight':
        next = (index + 1) % tabs.length
        break
      case 'ArrowLeft':
        next = (index + tabs.length - 1) % tabs.length
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = tabs.length - 1
        break
      default:
        return
    }
    event.preventDefault()
    selectTab(tabs[next].id)
    tabRefs.current[next]?.focus()
  }

  async function handleAvatarChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (file) await updateAvatar(file)
  }

  async function handleCoverChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (file) await updateCover(file)
  }

  function handleProfileSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setEditError('')
    setEditNotice('')
    try {
      setDraft(saveProfile(draft))
      setEditNotice('Đã lưu thay đổi tài khoản.')
    } catch (failure) {
      setEditError(
        failure instanceof Error
          ? failure.message
          : 'Không thể lưu thông tin tài khoản. Vui lòng thử lại.',
      )
    }
  }

  function cancelProfileChanges() {
    setDraft(profile)
    setEditError('')
    setEditNotice('')
  }

  return (
    <div className="account-profile">
      <header className="account-profile-header">
        <div className="account-cover">
          <img
            src={cover ?? '/images/study-background.jpg'}
            alt={`Ảnh bìa của ${fullName}`}
            decoding="async"
          />
        </div>
        <div className="account-identity">
          <div className="account-avatar-shell">
            <Avatar avatar={avatar} fullName={fullName} />
            <button
              className="account-avatar-camera"
              type="button"
              aria-label="Đổi ảnh đại diện"
              disabled={saving}
              onClick={() => fileInput.current?.click()}
            >
              Đổi ảnh
            </button>
          </div>
          <div className="account-name">
            <h1>{fullName}</h1>
          </div>
        </div>
        <div className="account-tab-bar" role="tablist" aria-label="Thông tin tài khoản">
          {tabs.map((tab, index) => (
            <button
              key={tab.id}
              id={`profile-tab-${tab.id}`}
              type="button"
              role="tab"
              ref={(element) => {
                tabRefs.current[index] = element
              }}
              className={`account-tab${activeTab === tab.id ? ' is-active' : ''}`}
              aria-selected={activeTab === tab.id}
              aria-controls={`profile-panel-${tab.id}`}
              tabIndex={activeTab === tab.id ? 0 : -1}
              onClick={() => selectTab(tab.id)}
              onKeyDown={(event) => handleTabKey(event, index)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </header>

      <input
        className="sr-only"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        ref={fileInput}
        aria-label="Chọn ảnh đại diện"
        disabled={saving}
        onChange={handleAvatarChange}
        tabIndex={-1}
      />
      <input
        className="sr-only"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        ref={coverInput}
        aria-label="Chọn ảnh bìa"
        disabled={savingCover}
        onChange={handleCoverChange}
        tabIndex={-1}
      />

      <div className="account-content">
        {coverError && (
          <p className="account-feedback account-feedback-error" role="alert">
            {coverError}
          </p>
        )}
        {coverNotice && (
          <p className="account-feedback account-feedback-success" role="status">
            <Check size={18} aria-hidden="true" />
            {coverNotice}
          </p>
        )}
        {error && (
          <p className="account-feedback account-feedback-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="account-feedback account-feedback-success" role="status">
            <Check size={18} aria-hidden="true" />
            {notice}
          </p>
        )}

        <section
          id="profile-panel-about"
          role="tabpanel"
          aria-labelledby="profile-tab-about"
          hidden={activeTab !== 'about'}
          tabIndex={0}
        >
          <div className="account-about-grid">
            <article className="account-card">
              <h2>Giới thiệu</h2>
              <p className="account-card-description">Thông tin tài khoản của bạn.</p>
              <dl className="account-details">
                <div>
                  <dt>
                    <UsersRound size={16} aria-hidden="true" />
                    Họ và tên
                  </dt>
                  <dd>{fullName}</dd>
                </div>
                <div>
                  <dt>
                    <Mail size={16} aria-hidden="true" />
                    Email
                  </dt>
                  <dd>{user.email}</dd>
                </div>
                <div>
                  <dt>
                    <BriefcaseBusiness size={16} aria-hidden="true" />
                    Nơi làm việc
                  </dt>
                  <dd>{profile.workplace || 'Chưa cập nhật'}</dd>
                </div>
                <div>
                  <dt>
                    <MapPin size={16} aria-hidden="true" />
                    Nơi ở hiện tại
                  </dt>
                  <dd>{profile.currentResidence || 'Chưa cập nhật'}</dd>
                </div>
                <div>
                  <dt>
                    <ShieldCheck size={16} aria-hidden="true" />
                    Vai trò
                  </dt>
                  <dd>{role}</dd>
                </div>
                <div>
                  <dt>
                    <CalendarDays size={16} aria-hidden="true" />
                    Ngày tham gia
                  </dt>
                  <dd>{joined}</dd>
                </div>
              </dl>
            </article>
            <article className="account-card account-learning-card">
              <span className="account-card-icon">
                <BookOpen size={25} aria-hidden="true" />
              </span>
              <h2>Cùng học, cùng tiến bộ</h2>
              <p className="account-card-description">
                Một nơi để xem lớp học, theo dõi nhiệm vụ và quản lý tài khoản của bạn.
              </p>
              <div className="account-shortcuts">
                <button type="button" onClick={() => selectTab('classes')}>
                  <span>Lớp học của tôi</span>
                </button>
                <button type="button" onClick={() => selectTab('tasks')}>
                  <span>Nhiệm vụ của tôi</span>
                </button>
              </div>
            </article>
          </div>
        </section>

        <section
          id="profile-panel-classes"
          role="tabpanel"
          aria-labelledby="profile-tab-classes"
          hidden={activeTab !== 'classes'}
          tabIndex={0}
        >
          <div className="account-card">
            <h2>Lớp học</h2>
            <div className="account-empty-state">
              <span className="account-card-icon">
                <UsersRound size={32} aria-hidden="true" />
              </span>
              <h3>Quản lý lớp học</h3>
              <p>Đi tới trang lớp học để xem danh sách lớp bạn đang tham gia hoặc quản lý.</p>
              <Link
                to={user.role === 'STUDENT' ? '/classes' : '/manage/classes'}
                className="profile-classes-link"
              >
                Đi tới Lớp học
              </Link>
            </div>
          </div>
        </section>

        <section
          id="profile-panel-tasks"
          role="tabpanel"
          aria-labelledby="profile-tab-tasks"
          hidden={activeTab !== 'tasks'}
          tabIndex={0}
        >
          <div className="account-card">
            <h2>Nhiệm vụ</h2>
            <div className="account-empty-state">
              <span className="account-card-icon">
                <ClipboardList size={32} aria-hidden="true" />
              </span>
              <h3>Chưa có nhiệm vụ để hiển thị</h3>
              <p>Khi có nhiệm vụ được giao, bạn có thể theo dõi tại đây.</p>
            </div>
          </div>
        </section>

        <section
          id="profile-panel-edit"
          role="tabpanel"
          aria-labelledby="profile-tab-edit"
          hidden={activeTab !== 'edit'}
          tabIndex={0}
        >
          <div className="account-card account-edit-card">
            <h2>Chỉnh sửa tài khoản</h2>
            <p className="account-card-description">
              Cập nhật thông tin hiển thị và hình ảnh của bạn.
            </p>
            <form className="account-edit-form" onSubmit={handleProfileSave} noValidate>
              <div className="account-edit-fields">
                <div className="account-edit-field account-edit-name">
                  <label htmlFor="profile-name">Tên tài khoản</label>
                  <input
                    id="profile-name"
                    name="fullName"
                    autoComplete="name"
                    maxLength={100}
                    required
                    value={draft.fullName}
                    onChange={(event) => {
                      setDraft({ ...draft, fullName: event.currentTarget.value })
                      setEditNotice('')
                    }}
                  />
                </div>
                <div className="account-edit-field">
                  <label htmlFor="profile-workplace">Nơi làm việc</label>
                  <input
                    id="profile-workplace"
                    name="workplace"
                    autoComplete="organization"
                    maxLength={150}
                    placeholder="Nhập nơi làm việc"
                    value={draft.workplace}
                    onChange={(event) => {
                      setDraft({ ...draft, workplace: event.currentTarget.value })
                      setEditNotice('')
                    }}
                  />
                </div>
                <div className="account-edit-field">
                  <label htmlFor="profile-residence">Nơi ở hiện tại</label>
                  <input
                    id="profile-residence"
                    name="currentResidence"
                    autoComplete="address-level2"
                    maxLength={150}
                    placeholder="Nhập nơi ở hiện tại"
                    value={draft.currentResidence}
                    onChange={(event) => {
                      setDraft({ ...draft, currentResidence: event.currentTarget.value })
                      setEditNotice('')
                    }}
                  />
                </div>
              </div>
              {editError && (
                <p className="account-feedback account-feedback-error" role="alert">
                  {editError}
                </p>
              )}
              {editNotice && (
                <p className="account-feedback account-feedback-success" role="status">
                  <Check size={18} aria-hidden="true" />
                  {editNotice}
                </p>
              )}
              <div className="account-edit-actions">
                <button className="account-action-button account-action-primary" type="submit">
                  Lưu thay đổi
                </button>
                <button className="account-action-button" type="button" onClick={cancelProfileChanges}>
                  Hủy thay đổi
                </button>
              </div>
            </form>

            <div className="account-edit-media">
              <div className="account-edit-image-section">
                <h3>Ảnh đại diện</h3>
                <div className="account-avatar-preview">
                  <Avatar avatar={avatar} fullName={fullName} />
                </div>
                <div className="account-settings-actions">
                  <button
                    className="account-action-button account-action-primary"
                    type="button"
                    disabled={saving}
                    onClick={() => fileInput.current?.click()}
                  >
                    {saving ? 'Đang tải ảnh…' : 'Tải ảnh đại diện (S3)'}
                  </button>
                  <button
                    className="account-action-button"
                    type="button"
                    disabled={saving}
                    onClick={() => setShowAvatarUrlBox((prev) => !prev)}
                  >
                    Dán URL ảnh
                  </button>
                  {avatar && (
                    <button
                      className="account-action-button account-action-danger"
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        void removeAvatar()
                      }}
                    >
                      Xóa ảnh đại diện
                    </button>
                  )}
                </div>
                {(avatarStorageUnavailable || showAvatarUrlBox) && (
                  <div className="account-url-fallback">
                    <input
                      type="url"
                      maxLength={500}
                      placeholder="https://example.com/avatar.jpg"
                      aria-label="URL ảnh đại diện công khai"
                      value={avatarUrlInput}
                      onChange={(event) => setAvatarUrlInput(event.target.value)}
                    />
                    <button
                      type="button"
                      className="account-action-button account-action-primary"
                      disabled={saving}
                      onClick={() => {
                        void updateAvatarUrl(avatarUrlInput)
                      }}
                    >
                      Lưu URL ảnh
                    </button>
                  </div>
                )}
              </div>

              <div className="account-edit-image-section">
                <h3>Ảnh bìa</h3>
                <div className="account-cover-preview">
                  <img
                    src={cover ?? '/images/study-background.jpg'}
                    alt={`Bản xem trước ảnh bìa của ${fullName}`}
                    decoding="async"
                  />
                </div>
                <div className="account-settings-actions">
                  <button
                    className="account-action-button account-action-primary"
                    type="button"
                    disabled={savingCover}
                    onClick={() => coverInput.current?.click()}
                  >
                    {savingCover ? 'Đang tải ảnh…' : 'Tải ảnh bìa (S3)'}
                  </button>
                  <button
                    className="account-action-button"
                    type="button"
                    disabled={savingCover}
                    onClick={() => setShowCoverUrlBox((prev) => !prev)}
                  >
                    Dán URL ảnh
                  </button>
                  {cover && (
                    <button
                      className="account-action-button account-action-danger"
                      type="button"
                      disabled={savingCover}
                      onClick={() => {
                        void removeCover()
                      }}
                    >
                      Xóa ảnh bìa
                    </button>
                  )}
                </div>
                {(coverStorageUnavailable || showCoverUrlBox) && (
                  <div className="account-url-fallback">
                    <input
                      type="url"
                      maxLength={500}
                      placeholder="https://example.com/cover.jpg"
                      aria-label="URL ảnh bìa công khai"
                      value={coverUrlInput}
                      onChange={(event) => setCoverUrlInput(event.target.value)}
                    />
                    <button
                      type="button"
                      className="account-action-button account-action-primary"
                      disabled={savingCover}
                      onClick={() => {
                        void updateCoverUrl(coverUrlInput)
                      }}
                    >
                      Lưu URL ảnh bìa
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}

export default function ProfilePage() {
  const { user } = useAuth()
  const location = useLocation()
  if (!user) return null
  const params = new URLSearchParams(location.search)
  if (params.get('tab') === 'settings') {
    params.delete('tab')
    const query = params.toString()
    return (
      <Navigate
        to={{ pathname: '/settings', search: query ? `?${query}` : '', hash: location.hash }}
        replace
      />
    )
  }
  return <ProfileContent key={user.id} user={user} />
=======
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
>>>>>>> c6cb5fb3269a8ad84a6b38f96fa55d6fa8305698
}
