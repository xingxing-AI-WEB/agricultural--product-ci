import { get, post } from '@/utils/request'
import type { PageResult } from './types'

/* ---------------- v0.4 社区电商：履约（全国快递，批次 4） ---------------- */

/** 履约订单行（与后端 adminOrderRow 字段一致；自提码/距离字段已随自提删除） */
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
  createTime: string
  payTime: string
  urgeCount: number
  /**
   * 收件信息：仅对「有发货权限」的账号下发（商家 / 运营）。
   * 没有该权限的角色只拿得到脱敏的 buyerName，因此这里全部可选。
   */
  receiverName?: string
  receiverPhone?: string
  receiverAddress?: string
  remark?: string
  /**
   * 发货时限（F6）：由服务端按平台设置的「发货时效 / 超时提醒」计算。
   * 前端不再用 BIZ.ACCEPT_TIMEOUT_MS 自行判断 24h —— 那个常量与后台配置脱节。
   */
  acceptOverdue?: boolean
  shipSla?: {
    deliverHours: number
    dueAt: number
    dueAtText: string
    remainHours: number
    overdue: boolean
    warn: boolean
  } | null
}

/** 接单（发货）返回的订单详情（与后端 adminOrderDetail 一致） */
export interface FulfillOrderDetail {
  orderNo: string
  status: number
  statusText: string
  fulfillType: number
  /** 与后端 rules.fulfillView 一致；自提字段已删，ft=1 历史单 tips = 「该订单为历史自提订单」 */
  fulfill: {
    type: number
    typeName: string
    shopId: number
    shopName: string
    shopAddress: string
    shopPhone: string
    deliveryFee: number
    deliverTimeText: string
    tips: string
  } | null
  buyerName: string
  goodsAmountFen: number
  freightFen: number
  payAmountFen: number
  expressTraces: { time: string; text: string }[]
  expressCompany: string
  expressNo: string
}

export interface FulfillShopRow {
  shopId: number
  shopName: string
  status: number
  deliveryEnabled: boolean
  /** 是否由平台运费模板接管配送参数 */
  fromTemplate: boolean
  templateName: string
  deliveryFeeFen: number
  deliveryFeeText: string
  /** 满额包邮门槛（分），0 = 不包邮 */
  freeDeliveryFen: number
  minOrderFen: number
  total: number
  pendingAccept: number
  done: number
  doneToday: number
  amountFen: number
}

export interface FulfillSummary {
  deliveryPending: number
  pendingAccept: number
  todayCount: number
  todayAmountFen: number
  deliveryDoneToday: number
  /** 售后中订单数（买家已申请退款，待商家处理） */
  afterSale: number
  shops: FulfillShopRow[]
}

export const fulfillApi = {
  /** 履约订单列表（只看社区订单，与老农产物流路径隔离） */
  orders: (params: Record<string, unknown>) =>
    get<PageResult<FulfillOrderItem>>('/admin/fulfill/orders', params),
  /**
   * 接单即发货（批次 4）：expressCompany / expressNo 必填，缺一 40002。
   * 不存在「先接单、后补单号」的两步流程 —— 接单和发货是同一个动作。
   */
  accept: (data: { orderNo: string; expressCompany: string; expressNo: string }) =>
    post<FulfillOrderDetail>('/admin/fulfill/accept', data),
  /** 履约看板 */
  summary: () => get<FulfillSummary>('/admin/fulfill/summary'),
}

/* ---------------- v0.4 M4 一级分销（只记账） ---------------- */

export interface CommissionItem {
  id: number
  orderNo: string
  type: number
  typeName: string
  /** 份额角色：self=推广份额 / upline=推荐奖励（同一佣金池的两半，后端下发文案） */
  shareRole: string
  shareRoleText: string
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
  /** 永久 false（单轨口径）：前端不得渲染任何打款 / 出款入口 */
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
