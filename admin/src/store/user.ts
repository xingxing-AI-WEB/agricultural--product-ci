import { defineStore } from 'pinia'
import { authApi } from '@/api/auth'
import { storage, TOKEN_KEY, USER_KEY } from '@/utils/storage'
import { matchPerm } from '@/utils/permission'
import type { MerchantBrief, UserInfo } from '@/api/types'

export type { UserInfo }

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

    /**
     * 商家视角判定以服务端下发的 merchant.kind 为准，不看角色码。
     * 前端切换菜单只是体验；真正的数据边界在接口层（merchantScope）。
     */
    merchant: (s): MerchantBrief | undefined => s.userInfo?.merchant,
    isMerchant: (s): boolean => !!s.userInfo?.merchant?.isMerchant,
    merchantKind: (s): string => s.userInfo?.merchant?.kind ?? 'platform',
    /** 商家角色但没绑店铺：功能全灰，需要一个明确的提示而不是空白页 */
    merchantUnbound: (s): boolean => s.userInfo?.merchant?.kind === 'unbound',
    shopName: (s): string => s.userInfo?.merchant?.name ?? '',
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

    /**
     * 登录：账号密码校验通过即签发 token。
     * MFA（动态口令）已于 2026-11-17 下线，不再有第二步。
     */
    async login(account: string, password: string): Promise<void> {
      const res = await authApi.login({ account, password })
      if (!res.token) throw new Error('登录响应缺少 token')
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
