import { get, post } from '@/utils/request'
import type { LoginResult, ProfileResult } from './types'

export const authApi = {
  login: (data: { account: string; password: string }) =>
    post<LoginResult>('/admin/auth/login', data),
  mfa: (data: { mfaToken: string; code: string }) =>
    post<LoginResult>('/admin/auth/mfa', data),
  logout: () => post<boolean>('/admin/auth/logout'),
  profile: () => get<ProfileResult>('/admin/auth/profile', undefined, true),
}
