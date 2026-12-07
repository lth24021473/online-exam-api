import { useEffect, useRef, useState } from 'react'
import { Search, ShieldCheck, UsersRound } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { AuthRole, AuthUser } from '../api/auth.api'
import { adminUsersApi, getAdminErrorMessage } from '../api/admin-users'
import type { AdminUserListResponse, UpdatedAdminUser } from '../api/admin-users'
import { expireSession, getAccessToken } from '../api/axios'
import { useAuth } from '../auth/useAuth'
import { accountRoles, roleLabels } from '../auth/roles'
import { useAutoDismissNotice } from '../hooks/useAutoDismissNotice'
import { formatDate } from '../utils/date'
import './AdminUsersPage.css'

type LoadState<T> = { key: string; value: T } | { key: string; error: string }

function AdminUserDetail({
  id,
  revision,
  currentUserId,
  onUpdate,
  onBusy,
}: {
  id: string
  revision: number
  currentUserId: string
  onUpdate: (user: UpdatedAdminUser) => void
  onBusy: (busy: boolean) => void
}) {
  const navigate = useNavigate()
  const [loaded, setLoaded] = useState<LoadState<AuthUser> | null>(null)
  const [role, setRole] = useState<AuthRole>('STUDENT')
  const [confirmRole, setConfirmRole] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useAutoDismissNotice()
  const mutationLock = useRef(false)
  const confirmCancel = useRef<HTMLButtonElement>(null)
  const key = `${id}:${revision}`

  useEffect(() => {
    const controller = new AbortController()
    adminUsersApi
      .detail(id, controller.signal)
      .then((account) => {
        if (!controller.signal.aborted) {
          setLoaded({ key, value: account })
          setRole(account.role)
        }
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded({ key, error: getAdminErrorMessage(failure) })
        }
      })
    return () => controller.abort()
  }, [id, key])

  useEffect(() => {
    if (confirmRole) confirmCancel.current?.focus()
  }, [confirmRole])

  const current = loaded?.key === key ? loaded : null
  const account = current && 'value' in current ? current.value : null
  function clearFeedback() {
    setError('')
    setNotice('')
  }

  const finishOwnSession = (message: string, requestToken: string | null) => {
    if (!requestToken || getAccessToken() !== requestToken) return
    expireSession(message)
    navigate('/login', { replace: true })
  }

  async function confirmUpdateRole() {
    if (!account || !confirmRole || mutationLock.current) return
    mutationLock.current = true
    const requestToken = getAccessToken()
    setBusy(true)
    onBusy(true)
    clearFeedback()
    try {
      const updated = await adminUsersApi.updateRole(account.id, role)
      if (account.id === currentUserId) {
        finishOwnSession('Vai trò của bạn đã thay đổi. Vui lòng đăng nhập lại.', requestToken)
        return
      }
      setLoaded({ key, value: { ...account, ...updated } })
      setRole(updated.role)
      onUpdate(updated)
      setNotice('Đã cập nhật vai trò. Người dùng cần đăng nhập lại.')
      setConfirmRole(false)
    } catch (failure) {
      setConfirmRole(false)
      setError(getAdminErrorMessage(failure))
    } finally {
      mutationLock.current = false
      setBusy(false)
      onBusy(false)
    }
  }

  return (
    <section className="exam-panel admin-user-detail" aria-label="Chi tiết tài khoản" aria-busy={busy}>
      {!current ? (
        <p role="status">Đang tải tài khoản…</p>
      ) : 'error' in current ? (
        <p className="form-error" role="alert">
          {current.error}
        </p>
      ) : (
        account && (
          <>
            <p className="exam-eyebrow">THÔNG TIN TÀI KHOẢN</p>
            <h2>{account.fullName}</h2>
            <dl className="admin-user-facts">
              <div>
                <dt>Email</dt>
                <dd>{account.email}</dd>
              </div>
              <div>
                <dt>Vai trò hiện tại</dt>
                <dd>{roleLabels[account.role]}</dd>
              </div>
              <div>
                <dt>Ngày tạo</dt>
                <dd>{formatDate(account.createdAt)}</dd>
              </div>
              <div>
                <dt>Cập nhật</dt>
                <dd>{formatDate(account.updatedAt)}</dd>
              </div>
            </dl>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            {notice && (
              <p className="form-success" role="status">
                {notice}
              </p>
            )}
            <form
              className="admin-role-form"
              onSubmit={(event) => {
                event.preventDefault()
                if (!busy && role !== account.role) {
                  clearFeedback()
                  setConfirmRole(true)
                }
              }}
            >
              <label htmlFor="admin-user-role">Vai trò</label>
              <select
                id="admin-user-role"
                value={role}
                disabled={busy || confirmRole}
                onChange={(event) => {
                  setRole(event.target.value as AuthRole)
                  clearFeedback()
                }}
              >
                {accountRoles.map((value) => (
                  <option key={value} value={value}>
                    {roleLabels[value]}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="button button-primary button-inline"
                disabled={busy || confirmRole || role === account.role}
              >
                Lưu vai trò
              </button>
            </form>
            <p className="exam-muted admin-role-help">
              Đổi vai trò sẽ kết thúc các phiên đăng nhập hiện tại của tài khoản.
            </p>

            {confirmRole && (
              <section
                className="admin-confirm"
                role="dialog"
                aria-labelledby="admin-confirm-title"
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && !busy) setConfirmRole(false)
                }}
              >
                <h3 id="admin-confirm-title">Đổi vai trò tài khoản?</h3>
                <p>
                  Đổi vai trò của {account.email} thành {roleLabels[role]}. Người dùng sẽ phải đăng
                  nhập lại.
                </p>
                {account.id === currentUserId && (
                  <p className="form-error">
                    Đây là tài khoản bạn đang dùng. Bạn sẽ được đưa về trang đăng nhập.
                  </p>
                )}
                <div className="exam-actions">
                  <button
                    ref={confirmCancel}
                    type="button"
                    className="button button-secondary button-inline"
                    disabled={busy}
                    onClick={() => setConfirmRole(false)}
                  >
                    Giữ nguyên
                  </button>
                  <button
                    type="button"
                    className="button button-primary button-inline"
                    disabled={busy}
                    onClick={() => {
                      void confirmUpdateRole()
                    }}
                  >
                    {busy ? 'Đang xử lý…' : 'Xác nhận đổi vai trò'}
                  </button>
                </div>
              </section>
            )}
          </>
        )
      )}
    </section>
  )
}

export default function AdminUsersPage() {
  const { user } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const selectedId = searchParams.get('user') || ''
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [searchInput, setSearchInput] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [loaded, setLoaded] = useState<LoadState<AdminUserListResponse> | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim())
      setPage(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  const key = `${page}:${debouncedSearch}:${revision}`

  useEffect(() => {
    const controller = new AbortController()
    adminUsersApi
      .list({ page, limit: 20, search: debouncedSearch }, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return
        if (page > 1 && page > response.meta.totalPages) {
          setPage(Math.max(1, response.meta.totalPages))
          return
        }
        setLoaded({ key, value: response })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded({ key, error: getAdminErrorMessage(error) })
        }
      })
    return () => controller.abort()
  }, [key, page, debouncedSearch])

  const current = loaded?.key === key ? loaded : null
  const result = current && 'value' in current ? current.value : null
  const accounts = result?.data ?? []
  const meta = result?.meta

  function select(id: string) {
    setSearchParams(id ? { user: id } : {})
  }

  function updateAccount(updated: UpdatedAdminUser) {
    setLoaded((previous) =>
      previous && 'value' in previous
        ? {
            ...previous,
            value: {
              ...previous.value,
              data: previous.value.data.map((account) =>
                account.id === updated.id ? { ...account, ...updated } : account,
              ),
            },
          }
        : previous,
    )
  }

  return (
    <div className="exam-page admin-users-page">
      <header className="exam-page-heading">
        <div>
          <h1>Quản lý tài khoản</h1>
          <p>Tìm kiếm người dùng, xem thông tin và điều chỉnh vai trò truy cập.</p>
        </div>
        <UsersRound size={32} aria-hidden="true" />
      </header>
      <div className="admin-toolbar">
        <label className="admin-search">
          <Search size={17} aria-hidden="true" />
          <span className="sr-only">Tìm tài khoản</span>
          <input
            type="search"
            value={searchInput}
            placeholder="Tìm theo tên hoặc email..."
            onChange={(event) => setSearchInput(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="button button-secondary button-inline"
          disabled={busy}
          onClick={() => setRevision((value) => value + 1)}
        >
          Làm mới
        </button>
      </div>

      {!current ? (
        <section className="exam-state-panel" role="status">
          Đang tải danh sách tài khoản…
        </section>
      ) : 'error' in current ? (
        <section className="exam-state-panel">
          <p className="form-error" role="alert">
            {current.error}
          </p>
          <button
            type="button"
            className="button button-primary button-inline"
            onClick={() => setRevision((value) => value + 1)}
          >
            Thử lại
          </button>
        </section>
      ) : (
        <div className="admin-users-workspace">
          <section className="exam-panel admin-users-list" aria-label="Danh sách tài khoản">
            <p className="exam-muted">
              Hiển thị {accounts.length} / {meta?.total ?? accounts.length} tài khoản
            </p>
            {accounts.length === 0 ? (
              <p>Không có tài khoản phù hợp.</p>
            ) : (
              <ul>
                {accounts.map((account) => (
                  <li key={account.id}>
                    <button
                      type="button"
                      className={selectedId === account.id ? 'is-selected' : ''}
                      aria-label={`Xem ${account.email}`}
                      aria-pressed={selectedId === account.id}
                      disabled={busy}
                      onClick={() => select(account.id)}
                    >
                      <span>
                        <strong>{account.fullName}</strong>
                        <span className="admin-user-email">{account.email}</span>
                      </span>
                      <span className="admin-role-badge">{roleLabels[account.role]}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {meta && meta.totalPages > 1 && (
              <nav
                className="exam-pagination"
                aria-label="Phân trang danh sách tài khoản"
                style={{ marginTop: '16px' }}
              >
                <button
                  type="button"
                  disabled={page <= 1 || busy}
                  onClick={() => setPage((value) => value - 1)}
                >
                  Trang trước
                </button>
                <span>
                  Trang {meta.page} / {meta.totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= meta.totalPages || busy}
                  onClick={() => setPage((value) => value + 1)}
                >
                  Trang sau
                </button>
              </nav>
            )}
          </section>

          {selectedId && user ? (
            <AdminUserDetail
              key={selectedId}
              id={selectedId}
              revision={revision}
              currentUserId={user.id}
              onUpdate={updateAccount}
              onBusy={setBusy}
            />
          ) : (
            <section className="exam-panel admin-user-placeholder">
              <ShieldCheck size={32} aria-hidden="true" />
              <h2>Chọn một tài khoản</h2>
              <p className="exam-muted">
                Xem thông tin và điều chỉnh vai trò trong danh sách bên cạnh.
              </p>
            </section>
          )}
        </div>
      )}
    </div>
  )
}
