import type { Router } from 'vue-router'
import { useUserStore } from '@/store/user'
import { PERM } from '@/config/constants'
import { ADMIN_PORTAL, MERCHANT_PORTAL } from './routes'
import { homeOf, portalOf, isMerchantPath, isPortalPath } from '@/auth/portal'

export function setupGuard(router: Router): void {
  router.beforeEach(async (to) => {
    const user = useUserStore()

    if (to.meta.public) {
      // 两个入口都是「登录页」。已登录且入口与身份一致 → 直接回工作台；
      // 已登录但入口与身份不符（例如运营账号点开 /merch）→ 放行到登录页，
      // 让用户能切换账号，而不是被原地弹回（否则永远无法在同一个浏览器登另一个端）。
      if (isPortalPath(to.path) && user.isLogin) {
        if (to.path === portalOf(user)) {
          return { path: homeOf(user) }
        }
        // 入口与身份不符：放行，登录页会提示「这是另一端的入口」
        return true
      }
      return true
    }

    if (!user.isLogin) {
      // 商家路由去 /merch，其余去 /adm；带上 redirect 保证登录后回到原页面
      const portal = isMerchantPath(to.path) ? MERCHANT_PORTAL : ADMIN_PORTAL
      return { path: portal, query: { redirect: to.fullPath } }
    }

    // 刷新后补拉账号信息与权限码
    if (!user.loaded) {
      try {
        await user.fetchProfile()
      } catch {
        // 先记住身份再清会话：clearSession 之后 isMerchant 已不可用
        const portal = portalOf(user)
        user.clearSession()
        return { path: portal, query: { redirect: to.fullPath } }
      }
    }

    // 商家误入平台首页时直接送回自己的工作台，比甩一个 403 更像个正常产品
    if (user.isMerchant && to.path === '/dashboard') {
      return { path: '/merchant/dashboard' }
    }

    const permission = to.meta.permission as string | string[] | undefined
    const required = Array.isArray(permission) ? permission : (permission ? [permission] : [])
    if (required.length && !required.every((p) => user.hasPerm(p))) {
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
    // 商家页在进入后 title 也要带「商家中心」后缀；用身份而不是 route.meta（meta 只挂在入口上）
    const user = useUserStore()
    const title = (to.meta.title as string) || ''
    const suffix = user.isMerchant ? '乡善集商家中心' : '乡善集运营平台'
    document.title = title ? `${title} · ${suffix}` : `乡善集 · ${suffix}`
  })
}
