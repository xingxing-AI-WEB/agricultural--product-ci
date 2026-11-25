import type { Router } from 'vue-router'
import { useUserStore } from '@/store/user'
import { PERM } from '@/config/constants'
import { ADMIN_PORTAL, MERCHANT_PORTAL } from './routes'

/** 按账号身份选登录入口；已登录用户访问任一入口都直接回自己的工作台 */
function homeOf(user: ReturnType<typeof useUserStore>): string {
  return user.isMerchant ? '/merchant/dashboard' : '/dashboard'
}

function portalOf(user: ReturnType<typeof useUserStore>): string {
  return user.isMerchant ? MERCHANT_PORTAL : ADMIN_PORTAL
}

export function setupGuard(router: Router): void {
  router.beforeEach(async (to) => {
    const user = useUserStore()

    if (to.meta.public) {
      // 两个入口都是「登录页」：已登录就别再显示表单，回自己工作台
      if ((to.path === ADMIN_PORTAL || to.path === MERCHANT_PORTAL) && user.isLogin) {
        return { path: homeOf(user) }
      }
      return true
    }

    if (!user.isLogin) {
      // 商家路由去 /merch，其余去 /adm；带上 redirect 保证登录后回到原页面
      const portal = to.path.startsWith('/merchant') ? MERCHANT_PORTAL : ADMIN_PORTAL
      return { path: portal, query: { redirect: to.fullPath } }
    }

    // 刷新后补拉账号信息与权限码
    if (!user.loaded) {
      try {
        await user.fetchProfile()
      } catch {
        user.clearSession()
        return { path: portalOf(user), query: { redirect: to.fullPath } }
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
    const suffix = to.meta.portal === 'merchant' ? '乡善集商家中心' : '乡善集运营平台'
    document.title = title ? `${title} · ${suffix}` : `乡善集 · ${suffix}`
  })
}
