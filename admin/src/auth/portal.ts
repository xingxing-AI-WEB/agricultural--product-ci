/**
 * 登录入口 / 首页的统一分流
 *
 * 运营端与商家端拆成两个入口后，身份判定散落在 guard / login / topbar / 403 多处，
 * 一旦口径漂移就会出现「商家被送进运营入口」这类问题。这里收敛成一个模块：
 * 商家与否只看服务端下发的 merchant.isMerchant，前端入口不是安全边界。
 */
import { ADMIN_PORTAL, MERCHANT_PORTAL } from '@/router/routes'
import type { useUserStore } from '@/store/user'

type UserStore = ReturnType<typeof useUserStore>

/** 当前账号的工作台首页 */
export function homeOf(user: UserStore): string {
  return user.isMerchant ? '/merchant/dashboard' : '/dashboard'
}

/** 当前账号的登录入口 */
export function portalOf(user: UserStore): string {
  return user.isMerchant ? MERCHANT_PORTAL : ADMIN_PORTAL
}

/** 某条路由属于商家侧 */
export function isMerchantPath(path: string): boolean {
  return path.startsWith('/merchant')
}

/** 入口页路径（/adm / /merch） */
export function isPortalPath(path: string): boolean {
  return path === ADMIN_PORTAL || path === MERCHANT_PORTAL
}
