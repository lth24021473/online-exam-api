import axios from 'axios'
import api, { getApiErrorMessage } from './axios'
import type { AuthRole, AuthUser } from './auth.api'

export type UpdatedAdminUser = Pick<AuthUser, 'id' | 'email' | 'fullName' | 'role' | 'updatedAt'>

export interface AdminUserListMeta {
  total: number
  page: number
  limit: number
  totalPages: number
}

export interface AdminUserListResponse {
  data: AuthUser[]
  meta: AdminUserListMeta
}

export const adminUsersApi = {
  async list(
    params: { page?: number; limit?: number; search?: string } = {},
    signal?: AbortSignal,
  ): Promise<AdminUserListResponse> {
    const query = {
      page: params.page ?? 1,
      limit: params.limit ?? 20,
      ...(params.search?.trim() ? { search: params.search.trim() } : {}),
    }
    const { data } = await api.get<AdminUserListResponse | AuthUser[]>('/admin/users', {
      params: query,
      signal,
    })
    if (Array.isArray(data)) {
      return {
        data,
        meta: {
          total: data.length,
          page: query.page,
          limit: query.limit,
          totalPages: Math.max(1, Math.ceil(data.length / query.limit)),
        },
      }
    }
    return data
  },

  async detail(id: string, signal?: AbortSignal): Promise<AuthUser> {
    return (await api.get<AuthUser>(`/admin/users/${id}`, { signal })).data
  },

  async updateRole(id: string, role: AuthRole): Promise<UpdatedAdminUser> {
    return (await api.patch<UpdatedAdminUser>(`/admin/users/${id}/role`, { role })).data
  },
}

export function getAdminErrorMessage(error: unknown): string {
  if (axios.isAxiosError<{ message?: string }>(error)) {
    if (error.response?.status === 404) {
      return 'Tài khoản không còn tồn tại. Hãy làm mới danh sách.'
    }
  }
  return getApiErrorMessage(error)
}
