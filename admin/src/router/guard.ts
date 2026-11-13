import type { Router } from 'vue-router'
import { useUserStore } from '@/store/user'
import { PERM } from '@/config/constants'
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
      // 商家误入平台页面（常见于登录前带着 /finance 之类的 redirect）：
      // 这些权限商家本来就不该有，送回自己的工作台，而不是甩一个 403。
      // 商家页自身缺权限时仍走 403 —— 那说明商家权限确实没配好，必须暴露出来。
      if (user.isMerchant && to.path !== '/merchant/dashboard' && user.hasPerm(PERM.MERCHANT_VIEW)) {
        return { path: '/merchant/dashboard' }
      }
      return { path: '/403' }
    }

    return true
  })

  router.afterEach((to) => {
    const title = (to.meta.title as string) || ''
    document.title = title ? `${title} · 乡善集运营平台` : '乡善集 · 运营管理平台'
  })
}
