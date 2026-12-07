import { useState } from 'react'
import type { FormEvent } from 'react'
import { CircleCheck, KeyRound } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { authApi } from '../api/auth.api'
import { getApiErrorMessage } from '../api/axios'
import PasswordField from '../components/PasswordField'

export default function ForgotPasswordPage() {
  const [searchParams] = useSearchParams()
  const initialEmail = searchParams.get('email') ?? ''
  const initialToken = searchParams.get('token') ?? ''

  const [step, setStep] = useState<'request' | 'reset' | 'done'>(
    initialToken ? 'reset' : 'request',
  )
  const [email, setEmail] = useState(initialEmail)
  const [token, setToken] = useState(initialToken)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [notice, setNotice] = useState(
    initialToken
      ? 'Hãy nhập mật khẩu mới của bạn để hoàn tất đặt lại mật khẩu.'
      : '',
  )
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  async function handleRequestCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    const normalized = email.trim().toLowerCase()
    if (!normalized) {
      setError('Vui lòng nhập địa chỉ email đã đăng ký.')
      return
    }
    setError('')
    setNotice('')
    setSubmitting(true)
    try {
      await authApi.forgotPassword(normalized)
      setEmail(normalized)
      setNotice('Nếu email đã được đăng ký, mã xác thực 6 số đã được gửi tới hộp thư của bạn.')
      setStep('reset')
    } catch (cause) {
      setError(getApiErrorMessage(cause))
    } finally {
      setSubmitting(false)
    }
  }

  async function handleResetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    const normalizedEmail = email.trim().toLowerCase()
    const trimmedToken = token.trim()
    setError('')

    if (!normalizedEmail) {
      setError('Vui lòng nhập địa chỉ email.')
      return
    }
    if (!trimmedToken) {
      setError('Vui lòng nhập mã xác thực 6 số nhận qua email.')
      return
    }
    if (newPassword.length < 6) {
      setError('Mật khẩu mới cần có ít nhất 6 ký tự.')
      return
    }
    if (new TextEncoder().encode(newPassword).length > 72) {
      setError('Mật khẩu quá dài (tối đa 72 byte).')
      return
    }
    if (newPassword !== confirmPassword) {
      setError('Mật khẩu xác nhận chưa khớp.')
      return
    }

    setSubmitting(true)
    try {
      await authApi.resetPassword({
        email: normalizedEmail,
        token: trimmedToken,
        newPassword,
      })
      setStep('done')
    } catch (cause) {
      setError(getApiErrorMessage(cause))
    } finally {
      setSubmitting(false)
    }
  }

  if (step === 'done') {
    return (
      <div className="auth-message">
        <span className="message-icon">
          <CircleCheck size={28} aria-hidden="true" />
        </span>
        <h2 className="auth-title">Đặt lại mật khẩu thành công</h2>
        <p>Mật khẩu của bạn đã được cập nhật. Bạn có thể đăng nhập bằng mật khẩu mới ngay bây giờ.</p>
        <Link className="button button-primary" to="/login">
          Đăng nhập ngay
        </Link>
      </div>
    )
  }

  if (step === 'reset') {
    return (
      <>
        <h2 className="auth-title">Đặt lại mật khẩu</h2>
        <p className="auth-subtitle">Nhập mã xác thực 6 số từ email và mật khẩu mới.</p>
        {notice && (
          <p className="form-success" role="status">
            <CircleCheck size={18} aria-hidden="true" />
            <span>{notice}</span>
          </p>
        )}
        <form className="auth-form" onSubmit={handleResetPassword} aria-busy={submitting}>
          <fieldset disabled={submitting}>
            <label className="sr-only" htmlFor="reset-email">
              Email
            </label>
            <input
              id="reset-email"
              type="email"
              placeholder="Địa chỉ email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
            <label className="sr-only" htmlFor="reset-token">
              Mã xác thực 6 số
            </label>
            <input
              id="reset-token"
              type="text"
              inputMode="numeric"
              placeholder="Mã xác thực 6 số"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              required
            />
            <PasswordField
              id="newPassword"
              label="Mật khẩu mới (ít nhất 6 ký tự)"
              autoComplete="new-password"
              value={newPassword}
              onChange={setNewPassword}
            />
            <PasswordField
              id="confirmNewPassword"
              label="Nhập lại mật khẩu mới"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={setConfirmPassword}
            />
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button className="button button-primary" type="submit">
              {submitting ? 'Đang cập nhật…' : 'Xác nhận đặt lại mật khẩu'}
            </button>
          </fieldset>
        </form>
        <button
          type="button"
          className="forgot-link"
          style={{ border: 0, background: 'transparent' }}
          onClick={() => {
            setStep('request')
            setError('')
            setNotice('')
          }}
        >
          Gửi lại mã khác
        </button>
        <p className="auth-switch">
          Nhớ mật khẩu rồi? <Link to="/login">Quay lại đăng nhập</Link>
        </p>
      </>
    )
  }

  return (
    <>
      <div className="auth-message" style={{ marginBottom: '12px' }}>
        <span className="message-icon">
          <KeyRound size={26} aria-hidden="true" />
        </span>
        <h2 className="auth-title">Quên mật khẩu?</h2>
        <p style={{ marginBottom: '16px' }}>
          Nhập email tài khoản của bạn để nhận mã xác thực 6 số đặt lại mật khẩu.
        </p>
      </div>
      <form className="auth-form" onSubmit={handleRequestCode} aria-busy={submitting}>
        <fieldset disabled={submitting}>
          <label className="sr-only" htmlFor="forgot-email">
            Địa chỉ email
          </label>
          <input
            id="forgot-email"
            type="email"
            placeholder="Địa chỉ email đã đăng ký"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <button className="button button-primary" type="submit">
            {submitting ? 'Đang gửi mã…' : 'Gửi mã đặt lại mật khẩu'}
          </button>
        </fieldset>
      </form>
      <p className="auth-switch">
        Đã có mã?{' '}
        <button
          type="button"
          style={{
            border: 0,
            background: 'transparent',
            fontWeight: 800,
            textTransform: 'uppercase',
            textDecoration: 'underline',
            padding: 0,
          }}
          onClick={() => {
            setError('')
            setStep('reset')
          }}
        >
          Nhập mã ngay
        </button>
      </p>
      <p className="auth-switch">
        <Link to="/login">Quay lại đăng nhập</Link>
      </p>
    </>
  )
}
