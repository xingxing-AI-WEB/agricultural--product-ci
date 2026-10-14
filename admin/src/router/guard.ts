import type { Router } from 'vue-router'
import { useUserStore } from '@/store/user'
import { LOGIN_PATH } from './routes'

export function setupGuard(router: Router): void {
  router.beforeEach(async (to) => {
    const user = useUserStore()

    if (to.meta.public) {
      if (to.path === LOGIN_PATH && user.isLogin) return { path: '/dashboard' }
      return true
    }

    if (!user.isLogin) {
      return { path: LOGIN_PATH, query: { redirect: to.fullPath } }
    }

    // 刷新后补拉账号信息与权限码
    if (!user.loaded) {
      try {
        await user.fetchProfile()
      } catch {
        user.clearSession()
        return { path: LOGIN_PATH, query: { redirect: to.fullPath } }
      }
    }

    const permission = to.meta.permission as string | undefined
    if (permission && !user.hasPerm(permission)) {
      return { path: '/403' }
    }

    return true
  })

  router.afterEach((to) => {
    const title = (to.meta.title as string) || ''
    document.title = title ? `${title} · 乡助优选运营平台` : '乡助优选 · 运营管理平台'
  })
}
