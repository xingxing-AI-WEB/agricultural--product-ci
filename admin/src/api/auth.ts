import { get, post } from '@/utils/request'
import type { LoginResult, ProfileResult } from './types'

export const authApi = {
  login: (data: { account: string; password: string }) =>
    post<LoginResult>('/admin/auth/login', data),
  mfa: (data: { mfaToken: string; code: string }) =>
    post<LoginResult>('/admin/auth/mfa', data),
  /** 商家账号激活：凭运营转交的激活码首设密码（密码不走登录，也不经运营的手） */
  activate: (data: { account: string; code: string; password: string }) =>
    post<{ account: string; name: string; merchantBound: boolean }>('/admin/auth/activate', data),
  logout: () => post<boolean>('/admin/auth/logout'),
  profile: () => get<ProfileResult>('/admin/auth/profile', undefined, true),
}
