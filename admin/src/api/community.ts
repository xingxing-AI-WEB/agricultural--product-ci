import { get, post } from '@/utils/request'
import type { PageResult } from './types'

/* ---------------- v0.4 社区电商：履约（自提 / 配送） ---------------- */

/** 履约订单行（与后端 adminOrderRow 字段一致；老路径字段恒为空，不改原表格） */
export interface FulfillOrderItem {
  orderNo: string
  buyerName: string
  goodsText: string
  payAmountFen: number
  status: number
  statusText: string
  fulfillType: number
  fulfillTypeName: string
  shopName: string
  shopId: number
  pickupCode: string
  distanceM: number
  createTime: string
  payTime: string
  urgeCount: number
}

/** 接单 / 核销返回的订单详情（与后端 adminOrderDetail 一致） */
export interface FulfillOrderDetail {
  orderNo: string
  status: number
  statusText: string
  fulfillType: number
  fulfill: {
    type: number
    typeName: string
    shopName: string
    pickupCode: string
    deliveryFee: number
    tips: string
  } | null
  buyerName: string
  goodsAmountFen: number
  freightFen: number
  payAmountFen: number
}

export interface PickupRecordItem {
  id: number
  pickupCode: string
  orderNo: string
  shopId: number
  shopName: string
  goodsAmountFen: number
  status: number
  statusText: string
  verifyAdminName: string
  verifyTime: number
  verifyTimeText: string
}

export interface FulfillShopRow {
  shopId: number
  shopName: string
  status: number
  pickupEnabled: boolean
  deliveryEnabled: boolean
  deliveryRangeM: number
  deliveryRangeText: string
  deliveryFeeFen: number
  deliveryFeeText: string
  minOrderFen: number
  total: number
  pendingAccept: number
  done: number
  doneToday: number
  amountFen: number
}

export interface FulfillSummary {
  pickupPending: number
  deliveryPending: number
  pendingAccept: number
  todayCount: number
  todayAmountFen: number
  pickupDoneToday: number
  deliveryDoneToday: number
  shops: FulfillShopRow[]
}

export const fulfillApi = {
  /** 履约订单列表（只看社区订单，与老农产物流路径隔离） */
  orders: (params: Record<string, unknown>) =>
    get<PageResult<FulfillOrderItem>>('/admin/fulfill/orders', params),
  /** 商家接单（自提生成自提码 / 配送标记发货） */
  accept: (orderNo: string) => post<FulfillOrderItem>('/admin/fulfill/accept', { orderNo }),
  /** 自提核销：按自提码核销（与订单号二选一） */
  verify: (data: { orderNo?: string; pickupCode?: string }) =>
    post<FulfillOrderItem>('/admin/fulfill/verify', data),
  /** 核销台账 */
  pickupRecords: (params: Record<string, unknown>) =>
    get<PageResult<PickupRecordItem>>('/admin/fulfill/pickup-records', params),
  /** 履约看板 */
  summary: () => get<FulfillSummary>('/admin/fulfill/summary'),
}

/* ---------------- v0.4 M4 一级分销（只记账） ---------------- */

export interface CommissionItem {
  id: number
  orderNo: string
  type: number
  typeName: string
  baseFen: number
  rate: number
  amountFen: number
  status: number
  statusText: string
  freezeUntil: number
  freezeUntilText: string
  createTime: string
  shopId: number
  fromUserId: number
  toUserId: number
  distLevel: number
  agentId: number
  fromUserName: string
  toUserName: string
}

export interface CommissionSummary {
  rateText: string
  level: number
  freezeDays: number
  payableFen: number
  payableText: string
  pendingFen: number
  pendingText: string
  invalidFen: number
  invalidText: string
  totalFen: number
  totalText: string
  recordCount: number
  distributorCount: number
  /** 本期只记账：为 false 时前端不得渲染打款 / 提现入口 */
  withdrawEnabled: boolean
  notice: string
  top: {
    userId: number
    nickname: string
    count: number
    amountFen: number
    amountText: string
    frozenFen: number
    frozenText: string
  }[]
  freedCount: number
}

export const commissionApi = {
  list: (params: Record<string, unknown>) =>
    get<PageResult<CommissionItem> & { freedCount: number }>('/admin/commission/list', params),
  summary: () => get<CommissionSummary>('/admin/commission/summary'),
}
