import type { Router } from 'vue-router'
import { useUserStore } from '@/store/user'
import { LOGIN_PATH } from './routes'

export function setupGuard(router: Router): void {
  router.beforeEach(async (to) => {
    const user = useUserStore()

    if (to.meta.public) {
      // 商家登录后不该落到平台工作台（它没有 dashboard:view，会撞 403）
      if (to.path === LOGIN_PATH && user.isLogin) {
        return { path: user.isMerchant ? '/merchant/dashboard' : '/dashboard' }
      }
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

    // 商家误入平台首页时直接送回自己的工作台，比甩一个 403 更像个正常产品
    if (user.isMerchant && to.path === '/dashboard') {
      return { path: '/merchant/dashboard' }
    }

    const permission = to.meta.permission as string | undefined
    if (permission && !user.hasPerm(permission)) {
      return { path: '/403' }
    }

    return true
  })

  router.afterEach((to) => {
    const title = (to.meta.title as string) || ''
    document.title = title ? `${title} · 乡善集运营平台` : '乡善集 · 运营管理平台'
  })
}
