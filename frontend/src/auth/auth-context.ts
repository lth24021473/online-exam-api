import { createContext } from 'react'
import type { AuthResponse, AuthUser } from '../api/auth.api'

interface AuthContextValue {
  user: AuthUser | null
  loading: boolean
  isAuthenticated: boolean
  sessionNotice: string
  authenticate: (response: AuthResponse) => void
  logout: () => Promise<void>
  updateUser: (user: AuthUser) => void
  refreshUser: () => Promise<AuthUser | null>
}

export const AuthContext = createContext<AuthContextValue | null>(null)
