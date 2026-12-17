import { get, post } from '@/utils/request'
import type { PageResult } from './types'

export interface OrderListItem {
  orderNo: string
  /** 买家姓名（服务端脱敏：张*山） */
  buyerName: string
  /** 下单用户 ID（内部主键，用于跨模块对账；姓名/手机号仍脱敏） */
  userId: number
  goodsText: string
  payAmountFen: number
  status: number
  createTime: string
  payTime: string
  urgeCount: number
}

export interface OrderDetail {
  orderNo: string
  status: number
  statusText: string
  fulfillType: number
  buyerName: string
  buyerPhone: string
  address: string
  /** 批次 4 履约信息（快递公司 / 运单号轨迹；自提字段已删） */
  fulfillTypeName: string
  shopName: string
  shopAddress: string
  expressTraces: { time: string; text: string }[]
  items: {
    goodsId: number
    goodsName: string
    spec: string
    qty: number
    priceFen: number
    farmerName: string
    /** 农户收益（分）；分账参数未配置挂起时为 null，前端显示「待配置」 */
    farmerIncomeFen: number | null
  }[]
  goodsAmountFen: number
  freightFen: number
  payAmountFen: number
  /** 农户收益合计（分）；未配置挂起时 null */
  farmerIncomeFen: number | null
  /** 结算快照状态：pending=true 表示三科目比例未配齐，收益待补算 */
  settlement?: { pending: boolean; status: number | null; statusText: string }
  createTime: string
  payTime: string
  paymentMode: string
  paymentStatus: string
  paymentStatusText: string
  outTradeNo: string
  transactionId: string
  shipTime: string
  expressCompany: string
  expressNo: string
  /** 微信「发货信息管理」同步结果（uploaded / failed / skipped） */
  wechatShippingUpload?: { status: string; reason?: string; time?: string } | null
  urgeCount: number
  refundReason: string
  refundRemark: string
  /** 售后原因分类（F2）：code / 大类 / 中文名，来自服务端 afterSale 口径 */
  refundReasonCode?: string
  refundCategory?: string
  refundCategoryText?: string
  /** 买家举证图片（F2：全部凭证，不只是第一张） */
  refundImages?: string[]
  refundScenario?: string
  refundScenarioText?: string
  refundVoucher: string
  /** 售后可追溯字段（仅退款单有值） */
  refundNo?: string
  refundAmountFen?: number
  refundApplyTime?: string
  refundFinishTime?: string
  refundStatus?: number
  refundStatusText?: string
  afterSaleResult: string
  acceptOverdue: boolean
  /**
   * 发货时限明细（仅待发货订单有值）：交由服务端按平台设置的
   * 「发货时效 / 超时提醒」计算，前端不再自行用 24h 常量判断。
   */
  shipSla?: {
    deliverHours: number
    dueAt: number
    dueAtText: string
    remainHours: number
    overdue: boolean
    warn: boolean
  } | null
}

export const orderApi = {
  list: (params: Record<string, unknown>) => get<PageResult<OrderListItem>>('/admin/order/list', params),
  detail: (orderNo: string) => get<OrderDetail>('/admin/order/detail', { orderNo }),
  /**
   * 完整收件信息（姓名 / 手机号 / 地址）
   *
   * 详情接口里的买家信息是服务端强制脱敏的；客服回电必须拿到完整号码，
   * 所以单独走这个接口 —— 权限点 order:contact:view，服务端会写操作日志。
   */
  contact: (orderNo: string) =>
    get<{ orderNo: string; receiverName: string; receiverPhone: string; receiverAddress: string }>(
      '/admin/order/contact', { orderNo }),
  urge: (orderNo: string) => post<{ urgeCount: number; max: number }>('/admin/order/urge', { orderNo }),
  handleAfterSale: (data: { orderNo: string; result: 'agree' | 'reject'; remark: string }) =>
    post<unknown>('/admin/order/aftersale/handle', data),
  /** 重试微信「发货信息管理」同步（发货时失败/跳过，修好配置后补同步） */
  retryWechatShipping: (orderNo: string) =>
    post<{ orderNo: string; upload: { status: string; reason?: string; time?: string } }>(
      '/admin/fulfill/wechat-shipping/retry', { orderNo }),
}
