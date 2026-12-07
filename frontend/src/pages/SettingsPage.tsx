import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { CircleCheck, Moon } from 'lucide-react'
import { authApi } from '../api/auth.api'
import { getApiErrorMessage, setAccessToken, setRefreshToken } from '../api/axios'
import { useAuth } from '../auth/useAuth'
import PasswordField from '../components/PasswordField'
import { useAutoDismissNotice } from '../hooks/useAutoDismissNotice'
import { useTheme } from '../theme/useTheme'
import './SettingsPage.css'

export default function SettingsPage() {
  const { user, logout } = useAuth()
  const { isDarkMode, toggleTheme } = useTheme()
  const [signingOut, setSigningOut] = useState(false)
  const logoutPending = useRef(false)

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [changingPassword, setChangingPassword] = useState(false)
  const [passwordError, setPasswordError] = useState('')
  const [passwordNotice, setPasswordNotice] = useAutoDismissNotice()

  async function handleLogout() {
    if (logoutPending.current) return
    logoutPending.current = true
    setSigningOut(true)
    try {
      await logout()
    } finally {
      logoutPending.current = false
      setSigningOut(false)
    }
  }

  async function handleChangePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (changingPassword) return
    setPasswordError('')
    setPasswordNotice('')

    if (!currentPassword) {
      setPasswordError('Vui lòng nhập mật khẩu hiện tại.')
      return
    }
    if (newPassword.length < 6) {
      setPasswordError('Mật khẩu mới cần có ít nhất 6 ký tự.')
      return
    }
    if (new TextEncoder().encode(newPassword).length > 72) {
      setPasswordError('Mật khẩu mới quá dài (tối đa 72 byte).')
      return
    }
    if (newPassword === currentPassword) {
      setPasswordError('Mật khẩu mới phải khác mật khẩu hiện tại.')
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('Mật khẩu xác nhận chưa khớp.')
      return
    }

    setChangingPassword(true)
    try {
      const response = await authApi.changePassword({
        currentPassword,
        newPassword,
      })
      // Backend bumps authVersion and revokes older tokens; keep new accessToken and clear old refreshToken.
      setAccessToken(response.accessToken)
      setRefreshToken(null)
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPasswordNotice('Đã đổi mật khẩu thành công.')
    } catch (error) {
      setPasswordError(getApiErrorMessage(error))
    } finally {
      setChangingPassword(false)
    }
  }

  if (!user) return null

  return (
    <div className="settings-page exam-page">
      <header className="exam-page-heading">
        <div>
          <h1>Cài đặt</h1>
          <p>Điều chỉnh giao diện, đổi mật khẩu và quản lý phiên đăng nhập của bạn.</p>
        </div>
      </header>
      <section
        className="account-card account-settings-card"
        aria-labelledby="settings-account-heading"
      >
        <h2 id="settings-account-heading">Cài đặt tài khoản</h2>

        <div className="account-settings-section">
          <h3>Giao diện</h3>
          <div className="account-theme-setting">
            <span className="account-theme-icon">
              <Moon size={21} aria-hidden="true" />
            </span>
            <div className="account-theme-copy">
              <p id="dark-mode-label">Chế độ tối</p>
            </div>
            <button
              className="account-theme-switch"
              type="button"
              role="switch"
              aria-checked={isDarkMode}
              aria-labelledby="dark-mode-label"
              onClick={toggleTheme}
            >
              <span className="account-theme-switch-thumb" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="account-settings-section">
          <h3>Đổi mật khẩu</h3>
          <form
            className="settings-password-form"
            onSubmit={handleChangePassword}
            aria-busy={changingPassword}
          >
            <PasswordField
              id="settings-current-password"
              label="Mật khẩu hiện tại"
              autoComplete="current-password"
              minLength={1}
              value={currentPassword}
              onChange={setCurrentPassword}
            />
            <PasswordField
              id="settings-new-password"
              label="Mật khẩu mới (ít nhất 6 ký tự)"
              autoComplete="new-password"
              value={newPassword}
              onChange={setNewPassword}
            />
            <PasswordField
              id="settings-confirm-password"
              label="Nhập lại mật khẩu mới"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={setConfirmPassword}
            />
            {passwordError && (
              <p className="form-error" role="alert">
                {passwordError}
              </p>
            )}
            {passwordNotice && (
              <p className="form-success" role="status" style={{ marginBottom: 0 }}>
                <CircleCheck size={18} aria-hidden="true" />
                <span>{passwordNotice}</span>
              </p>
            )}
            <button
              type="submit"
              className="button button-primary button-inline"
              disabled={changingPassword}
            >
              {changingPassword ? 'Đang đổi mật khẩu…' : 'Cập nhật mật khẩu'}
            </button>
          </form>
        </div>

        <div className="account-settings-section">
          <h3>Tài khoản</h3>
          <p className="account-settings-email">{user.email}</p>
          <button
            className="account-action-button settings-logout"
            type="button"
            disabled={signingOut}
            onClick={() => {
              void handleLogout()
            }}
          >
            {signingOut ? 'Đang đăng xuất…' : 'Đăng xuất tài khoản'}
          </button>
        </div>
      </section>
    </div>
  )
}
