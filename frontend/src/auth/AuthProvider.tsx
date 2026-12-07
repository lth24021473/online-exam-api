import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import axios from 'axios'
import { authApi } from '../api/auth.api'
import type { AuthResponse, AuthUser } from '../api/auth.api'
import {
  ACCESS_TOKEN_KEY,
  clearTokens,
  getAccessToken,
  getApiErrorMessage,
  SESSION_EXPIRED_EVENT,
  setTokens,
  TOKENS_REFRESHED_EVENT,
} from '../api/axios'
import { AuthContext } from './auth-context'

interface Session {
  token: string | null
  user: AuthUser | null
  loading: boolean
}

function initialSession(): Session {
  const token = getAccessToken()
  return { token, user: null, loading: Boolean(token) }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>(initialSession)
  const [restoreError, setRestoreError] = useState('')
  const [sessionNotice, setSessionNotice] = useState('')
  const [retry, setRetry] = useState(0)
  const lastRefreshAt = useRef(0)

  const clearSession = useCallback(() => {
    setRestoreError('')
    setSessionNotice('')
    clearTokens()
    setSession({ token: null, user: null, loading: false })
  }, [])

  useEffect(() => {
    if (!session.token || !session.loading) return
    const controller = new AbortController()
    const token = session.token

    authApi
      .me(controller.signal)
      .then((user) => {
        if (controller.signal.aborted) return
        const latestToken = getAccessToken()
        if (!latestToken) return
        setSession({ token: latestToken, user, loading: false })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || axios.isCancel(error)) return
        if (getAccessToken() !== token) return
        if (axios.isAxiosError(error) && [401, 403].includes(error.response?.status ?? 0)) {
          clearSession()
        } else {
          setRestoreError(getApiErrorMessage(error))
        }
      })

    return () => controller.abort()
  }, [session.token, session.loading, clearSession, retry])

  useEffect(() => {
    const onExpired = (event: Event) => {
      const message = (event as CustomEvent<{ message?: string }>).detail?.message
      setSessionNotice(
        typeof message === 'string'
          ? message
          : 'Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại.',
      )
      setRestoreError('')
      setSession({ token: null, user: null, loading: false })
    }

    const onTokensRefreshed = (event: Event) => {
      const accessToken = (event as CustomEvent<{ accessToken?: string }>).detail?.accessToken
      if (!accessToken) return
      setSession((current) =>
        current.token === accessToken ? current : { ...current, token: accessToken },
      )
    }

    const onStorage = (event: StorageEvent) => {
      if (event.key !== ACCESS_TOKEN_KEY && event.key !== null) return
      const token = getAccessToken()
      setRestoreError('')
      setSessionNotice('')
      setSession((current) =>
        current.token === token ? current : { token, user: null, loading: Boolean(token) },
      )
    }

    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired)
    window.addEventListener(TOKENS_REFRESHED_EVENT, onTokensRefreshed)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired)
      window.removeEventListener(TOKENS_REFRESHED_EVENT, onTokensRefreshed)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  useEffect(() => {
    const reconnect = () => {
      setRestoreError('')
      setRetry((value) => value + 1)
    }
    window.addEventListener('online', reconnect)
    return () => window.removeEventListener('online', reconnect)
  }, [])

  const updateUser = useCallback((user: AuthUser) => {
    setSession((cur) => (cur.token && cur.user?.id === user.id ? { ...cur, user } : cur))
  }, [])

  const refreshUser = useCallback(async () => {
    if (!session.token) return null
    const now = Date.now()
    if (now - lastRefreshAt.current < 5000) return null
    lastRefreshAt.current = now
    try {
      const freshUser = await authApi.me()
      setSession((cur) => {
        if (!cur.token || cur.user?.id !== freshUser.id) return cur
        if (
          cur.user?.fullName === freshUser.fullName &&
          cur.user?.avatar === freshUser.avatar &&
          cur.user?.cover === freshUser.cover &&
          cur.user?.workplace === freshUser.workplace &&
          cur.user?.currentResidence === freshUser.currentResidence &&
          cur.user?.role === freshUser.role &&
          cur.user?.updatedAt === freshUser.updatedAt
        ) {
          return cur
        }
        return { ...cur, user: freshUser }
      })
      return freshUser
    } catch {
      return null
    }
  }, [session.token])

  useEffect(() => {
    if (!session.token) return
    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible' && session.token) {
        void refreshUser()
      }
    }
    window.addEventListener('focus', onVisibilityOrFocus)
    document.addEventListener('visibilitychange', onVisibilityOrFocus)
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible' && session.token) {
        void refreshUser()
      }
    }, 30_000)

    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', onVisibilityOrFocus)
      document.removeEventListener('visibilitychange', onVisibilityOrFocus)
    }
  }, [session.token, refreshUser])

  const authenticate = useCallback((response: AuthResponse) => {
    setRestoreError('')
    setSessionNotice('')
    setTokens(response.accessToken, response.refreshToken ?? null)
    setSession({ token: response.accessToken, user: response.user, loading: false })
  }, [])

  const logout = useCallback(async () => {
    const token = getAccessToken()
    try {
      if (token) await authApi.logout()
    } catch {
      // Always end local session even if server is unavailable.
    } finally {
      clearSession()
    }
  }, [clearSession])

  const value = useMemo(
    () => ({
      user: session.user,
      loading: session.loading,
      isAuthenticated: Boolean(session.user),
      sessionNotice,
      authenticate,
      logout,
      updateUser,
      refreshUser,
    }),
    [session.user, session.loading, sessionNotice, authenticate, logout, updateUser, refreshUser],
  )

  return (
    <AuthContext.Provider value={value}>
      {session.token && session.loading && restoreError ? (
        <div className="route-loading">
          <section className="exam-panel">
            <h1>Chưa thể kiểm tra phiên đăng nhập</h1>
            <p className="form-error" role="alert">
              {restoreError}
            </p>
            <p>Kết nối lại để tiếp tục bài làm. Thời gian làm bài vẫn tiếp tục chạy.</p>
            <div className="exam-actions">
              <button
                className="button button-primary button-inline"
                onClick={() => {
                  setRestoreError('')
                  setRetry((value) => value + 1)
                }}
              >
                Thử lại kết nối
              </button>
              <button className="button button-inline exam-button-secondary" onClick={clearSession}>
                Về đăng nhập
              </button>
            </div>
          </section>
        </div>
      ) : (
        children
      )}
    </AuthContext.Provider>
  )
}

export default AuthProvider
