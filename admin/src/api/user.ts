import { get } from '@/utils/request'
import type { PageResult } from './types'

/** 用户列表行（服务端已按人的维度聚合，不含手机号/地址） */
export interface UserListItem {
  userId: number
  nickname: string
  avatar: string
  roleTag: string
  createTime: string
  orderCount: number
  payFen: number
  lastOrderTime: string
  loveBalance: number
  durationHours: number
  /** 该用户是否同时是助残农户 / 商家 —— 决定运营该去哪一页处理 */
  farmerId: number
  farmerName: string
  farmerCertStatus: number
  shopId: number
  shopName: string
}

export interface UserProfile {
  userId: number
  nickname: string
  avatar: string
  roleTag: string
  createTime: string
  inviteCode: string
  inviterUserId: number
  inviterName: string
  farmerId: number
  farmerName: string
  farmerCertStatus: number
  shopId: number
  shopName: string
}

export interface UserDetail {
  profile: UserProfile
  love: {
    balance: number
    giftBalance: number
    welfareBalance: number
    cashBalance: number
    totalIn: number
    totalOut: number
    monthIn: number
    recordCount: number
    durationHours: number
    pendingLove: number
    pendingCount: number
    nextFreezeAt: string
  }
  commission: { count: number; amountFen: number; frozenFen: number }
  orders: { count: number; payFen: number }
  donations: { count: number; loveAmount: number; amountFen: number }
  certs: { count: number; activeCount: number }
  exchanges: { pendingCount: number; pendingFen: number }
  recent: {
    orders: { orderNo: string; status: number; statusText: string; payFen: number; createTime: string }[]
    loveTx: {
      id?: number
      type: string
      typeText: string
      direction: string
      directionText?: string
      amount: number
      balanceAfter?: number
      refNo?: string
      remark?: string
      createTime: string
    }[]
    durations: {
      code: string
      hours: number
      signedHours?: number
      directionText?: string
      status: number
      statusText: string
      source?: string
      sourceText?: string
      createTime: string
    }[]
    donations: { donationNo: string; loveAmount: number; amountText: string; createTime: string }[]
  }
}

export const userApi = {
  list: (params: Record<string, unknown>) => get<PageResult<UserListItem>>('/admin/user/list', params),
  /**
   * 用户聚合详情。
   * 只读接口：余额、流水、佣金、订单、捐赠、证书一次取回，
   * 避免客服在四个台账页之间反复切换（并抄错 userId）。
   */
  detail: (userId: number) => get<UserDetail>('/admin/user/detail', { userId }),
}
