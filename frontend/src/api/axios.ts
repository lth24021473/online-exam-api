import axios from 'axios'
import type { AxiosError, InternalAxiosRequestConfig } from 'axios'

export const ACCESS_TOKEN_KEY = 'online-exam.access-token'
export const REFRESH_TOKEN_KEY = 'online-exam.refresh-token'
export const SESSION_EXPIRED_EVENT = 'online-exam:session-expired'
export const TOKENS_REFRESHED_EVENT = 'online-exam:tokens-refreshed'

let memoryAccessToken: string | null = null
let memoryRefreshToken: string | null = null
let useMemoryStorage = false

function readStorage(key: string, memoryFallback: string | null): string | null {
  if (useMemoryStorage) return memoryFallback
  try {
    return localStorage.getItem(key)
  } catch {
    useMemoryStorage = true
    return memoryFallback
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
    useMemoryStorage = false
  } catch {
    useMemoryStorage = true
  }
}

export function getAccessToken(): string | null {
  memoryAccessToken = readStorage(ACCESS_TOKEN_KEY, memoryAccessToken)
  return memoryAccessToken
}

export function setAccessToken(token: string | null): void {
  memoryAccessToken = token
  writeStorage(ACCESS_TOKEN_KEY, token)
}

export function getRefreshToken(): string | null {
  memoryRefreshToken = readStorage(REFRESH_TOKEN_KEY, memoryRefreshToken)
  return memoryRefreshToken
}

export function setRefreshToken(token: string | null): void {
  memoryRefreshToken = token
  writeStorage(REFRESH_TOKEN_KEY, token)
}

export function setTokens(accessToken: string | null, refreshToken?: string | null): void {
  setAccessToken(accessToken)
  if (refreshToken !== undefined) {
    setRefreshToken(refreshToken)
  }
}

export function clearTokens(): void {
  setAccessToken(null)
  setRefreshToken(null)
}

export function expireSession(message = 'Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại.'): void {
  clearTokens()
  window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT, { detail: { message } }))
}

const baseURL =
  import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/+$/, '') ||
  import.meta.env.VITE_API_URL?.trim().replace(/\/+$/, '') ||
  '/api/v1'

export const api = axios.create({
  baseURL,
  withCredentials: true,
  timeout: 15_000,
  headers: { Accept: 'application/json' },
})

interface RetryableRequestConfig extends InternalAxiosRequestConfig {
  _retry?: boolean
}

let refreshPromise: Promise<string> | null = null

async function refreshAccessToken(): Promise<string> {
  const currentRefreshToken = getRefreshToken()
  if (!currentRefreshToken) {
    throw new Error('Missing refresh token')
  }

  if (!refreshPromise) {
    refreshPromise = axios
      .post<{ accessToken: string; refreshToken?: string }>(
        `${baseURL}/auth/refresh`,
        { refreshToken: currentRefreshToken },
        {
          withCredentials: true,
          timeout: 15_000,
          headers: { Accept: 'application/json' },
        },
      )
      .then(({ data }) => {
        setTokens(data.accessToken, data.refreshToken ?? currentRefreshToken)
        window.dispatchEvent(
          new CustomEvent(TOKENS_REFRESHED_EVENT, {
            detail: { accessToken: data.accessToken },
          }),
        )
        return data.accessToken
      })
      .finally(() => {
        refreshPromise = null
      })
  }

  return refreshPromise
}

api.interceptors.request.use((config) => {
  const token = getAccessToken()
  if (token) config.headers.set('Authorization', `Bearer ${token}`)
  return config
})

api.interceptors.response.use(
  (response) => response,
  async (error: unknown) => {
    if (!axios.isAxiosError(error) || error.response?.status !== 401) {
      return Promise.reject(error)
    }

    const originalConfig = error.config as RetryableRequestConfig | undefined
    const url = originalConfig?.url ?? ''
    const isAuthPublicEndpoint =
      /\/auth\/(login|register|refresh|forgot-password|reset-password)\/?$/.test(url)

    const requestAuth = originalConfig?.headers?.get?.('Authorization')
    const currentToken = getAccessToken()

    if (
      originalConfig &&
      !originalConfig._retry &&
      !isAuthPublicEndpoint &&
      getRefreshToken()
    ) {
      originalConfig._retry = true
      try {
        const newAccessToken = await refreshAccessToken()
        originalConfig.headers.set('Authorization', `Bearer ${newAccessToken}`)
        return api(originalConfig)
      } catch (refreshError: unknown) {
        if (currentToken && requestAuth === `Bearer ${currentToken}`) {
          expireSession(getApiErrorMessage(refreshError))
        } else {
          expireSession()
        }
        return Promise.reject(refreshError)
      }
    }

    if (currentToken && requestAuth === `Bearer ${currentToken}` && !isAuthPublicEndpoint) {
      expireSession(getApiErrorMessage(error))
    }

    return Promise.reject(error)
  },
)

const errorTranslations: Record<string, string> = {
  'Email or password is incorrect': 'Email hoặc mật khẩu chưa đúng.',
  'Email is already registered': 'Email này đã được đăng ký. Bạn hãy đăng nhập.',
  'Invalid or expired token': 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
  'Token has been revoked': 'Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại.',
  'Bearer token is required': 'Vui lòng đăng nhập để tiếp tục.',
  'Account no longer exists': 'Tài khoản không còn tồn tại.',
  'Account permissions have changed. Please sign in again':
    'Quyền tài khoản đã thay đổi. Vui lòng đăng nhập lại.',
  'Invalid, expired, or revoked refresh token':
    'Phiên làm việc đã hết hạn. Vui lòng đăng nhập lại.',
  'Refresh token is required': 'Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại.',
  'Invalid or expired password reset token':
    'Mã xác thực không hợp lệ hoặc đã hết hạn.',
  'Password reset token has expired. Please request a new one':
    'Mã đặt lại mật khẩu đã hết hạn. Vui lòng yêu cầu mã mới.',
  'Reset token is required': 'Vui lòng nhập mã xác thực 6 số.',
  'Current password is incorrect': 'Mật khẩu hiện tại chưa chính xác.',
  'Current password is required': 'Vui lòng nhập mật khẩu hiện tại.',
  'New password must be different from current password':
    'Mật khẩu mới phải khác mật khẩu hiện tại.',
  'Password must be at least 6 characters': 'Mật khẩu mới cần ít nhất 6 ký tự.',
  'Password cannot exceed 72 bytes': 'Mật khẩu không được vượt quá 72 byte.',
  'Invalid email address': 'Địa chỉ email chưa hợp lệ.',
  'email must be an email': 'Vui lòng nhập địa chỉ email hợp lệ.',
  'password must be longer than or equal to 6 characters': 'Mật khẩu cần có ít nhất 6 ký tự.',
  'password must be shorter than or equal to 72 bytes': 'Mật khẩu không được vượt quá 72 byte.',
  'fullName should not be empty': 'Vui lòng nhập họ và tên.',
  'fullName must be shorter than or equal to 100 characters': 'Họ và tên không được quá 100 ký tự.',
  'avatar must be a URL address': 'URL ảnh đại diện không hợp lệ (cần domain hoặc IP công khai hợp lệ, tối đa 500 ký tự).',
  'cover must be a URL address': 'URL ảnh bìa không hợp lệ (cần domain hoặc IP công khai hợp lệ, tối đa 500 ký tự).',
  'User not found': 'Không tìm thấy tài khoản.',
}

export function getApiErrorMessage(error: unknown): string {
  if (!axios.isAxiosError<{ message?: string | string[] }>(error)) {
    return 'Có lỗi xảy ra. Vui lòng thử lại.'
  }
  const axiosError = error as AxiosError<{ message?: string | string[] }>
  if (axiosError.code === 'ECONNABORTED' || axiosError.code === 'ETIMEDOUT') {
    return 'Máy chủ phản hồi quá lâu. Vui lòng thử lại.'
  }
  if (!axiosError.response) {
    return 'Không thể kết nối máy chủ. Vui lòng kiểm tra kết nối và thử lại.'
  }

  const message = axiosError.response.data?.message
  const messages = Array.isArray(message) ? message : [message]
  const translated = messages
    .filter((item): item is string => typeof item === 'string')
    .map((item) => errorTranslations[item] ?? (/[à-ỹÀ-Ỹ]/.test(item) ? item : ''))
    .filter(Boolean)
  if (translated.length) return [...new Set(translated)].join(' ')

  switch (axiosError.response.status) {
    case 400:
      return 'Thông tin chưa hợp lệ. Vui lòng kiểm tra và thử lại.'
    case 401:
      return 'Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.'
    case 403:
      return 'Bạn chưa có quyền truy cập chức năng này.'
    case 404:
      return 'Không tìm thấy tài nguyên yêu cầu trên máy chủ.'
    case 409:
      return 'Thông tin này đã bị xung đột hoặc đã được sử dụng. Vui lòng kiểm tra lại.'
    case 429:
      return 'Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút.'
    case 503:
      return 'Dịch vụ tạm thời chưa sẵn sàng trên máy chủ.'
    default:
      return 'Máy chủ đang gặp sự cố. Vui lòng thử lại sau.'
  }
}

export default api
