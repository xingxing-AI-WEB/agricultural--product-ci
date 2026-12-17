export interface PageResult<T> {
  list: T[]
  total: number
  pageNum: number
  pageSize: number
  /** 服务端 rules.paginate 下发；部分旧接口未带，用可选字段避免波及全部调用点 */
  hasMore?: boolean
}

/**
 * 商家上下文（登录响应下发）
 *
 * kind：
 *   platform  平台运营，全量数据
 *   shop      店铺商家，数据域 = 本店
 *   farmer    助残农户，数据域 = 本人
 *   unbound   商家角色但没绑定店铺（运营漏配，功能一律不可用）
 */
export interface MerchantBrief {
  isMerchant: boolean
  kind: 'platform' | 'shop' | 'farmer' | 'unbound'
  shopId: number
  farmerId: number
  name: string
  shopType: number
  address: string
  status: number
}

/**
 * 商家后台账号视图（审核通过 / 代建时由服务端自动开通）
 *
 * 商家 = 店铺 = 助残农户，一家店只对应一个工号。
 * unactivated=true 表示商家还没用激活码设密码，此时登录被 40106 拦下。
 * activateCode 只在「审核通过 / 新建 / 重发」那一次响应里下发，列表接口不带。
 */
export interface MerchantAccountView {
  adminId: number
  account: string
  name?: string
  shopId: number
  farmerId: number
  unactivated?: boolean
  activateCode?: string
  activateExpireAt?: number
}

export interface UserInfo {
  id: number
  account: string
  name: string
  orgName: string
  isMerchant?: boolean
  merchant?: MerchantBrief
}

export interface LoginResult {
  token?: string
  userInfo?: UserInfo
  roleCodes?: string[]
  permissions?: string[]
}

export interface ProfileResult {
  userInfo: UserInfo
  roleCodes: string[]
  permissions: string[]
}

export type Dict = Record<string, unknown>
