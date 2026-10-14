import { defineStore } from 'pinia'
import { authApi } from '@/api/auth'
import { storage, TOKEN_KEY, USER_KEY } from '@/utils/storage'
import { matchPerm } from '@/utils/permission'

export interface UserInfo {
  id: number
  account: string
  name: string
  orgName: string
}

interface Session {
  token?: string
  userInfo?: UserInfo
  roleCodes?: string[]
  permissions?: string[]
}

const ROLE_KEY = 'roles'
const PERM_KEY = 'perms'

export const useUserStore = defineStore('user', {
  state: () => ({
    token: storage.get<string>(TOKEN_KEY, ''),
    userInfo: storage.get<UserInfo | null>(USER_KEY, null),
    roleCodes: storage.get<string[]>(ROLE_KEY, []),
    permissions: storage.get<string[]>(PERM_KEY, []),
    loaded: false,
  }),

  getters: {
    isLogin: (s) => !!s.token,
    displayName: (s) => s.userInfo?.name ?? '未登录',
    orgName: (s) => s.userInfo?.orgName ?? '',
    isSuperAdmin: (s) => s.roleCodes.includes('SUPER_ADMIN'),
  },

  actions: {
    hasPerm(code?: string): boolean {
      return matchPerm(this.permissions, code)
    },

    setSession(res: Session): void {
      if (res.token) {
        this.token = res.token
        storage.set(TOKEN_KEY, res.token)
      }
      if (res.userInfo) {
        this.userInfo = res.userInfo
        storage.set(USER_KEY, res.userInfo)
      }
      if (res.roleCodes) {
        this.roleCodes = res.roleCodes
        storage.set(ROLE_KEY, res.roleCodes)
      }
      if (res.permissions) {
        this.permissions = res.permissions
        storage.set(PERM_KEY, res.permissions)
      }
      this.loaded = true
    },

    clearSession(): void {
      this.token = ''
      this.userInfo = null
      this.roleCodes = []
      this.permissions = []
      this.loaded = false
      storage.remove(TOKEN_KEY)
      storage.remove(USER_KEY)
      storage.remove(ROLE_KEY)
      storage.remove(PERM_KEY)
    },

    /** 登录：返回是否仍需 MFA */
    async login(account: string, password: string): Promise<{ mfaRequired: boolean; mfaToken?: string }> {
      const res = await authApi.login({ account, password })
      if (res.mfaRequired) {
        return { mfaRequired: true, mfaToken: res.mfaToken }
      }
      this.setSession(res)
      return { mfaRequired: false }
    },

    async mfaLogin(mfaToken: string, code: string): Promise<void> {
      const res = await authApi.mfa({ mfaToken, code })
      this.setSession(res)
    },

    async fetchProfile(): Promise<void> {
      const res = await authApi.profile()
      this.setSession(res)
    },

    async logout(): Promise<void> {
      try {
        await authApi.logout()
      } catch {
        /* 忽略登出接口异常 */
      }
      this.clearSession()
    },
  },
})
