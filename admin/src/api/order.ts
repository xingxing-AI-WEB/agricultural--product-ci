import { get, post } from '@/utils/request'
import type { PageResult } from './types'

export interface OrderListItem {
  orderNo: string
  buyerName: string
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
  urgeCount: number
  refundReason: string
  refundRemark: string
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
}

export const orderApi = {
  list: (params: Record<string, unknown>) => get<PageResult<OrderListItem>>('/admin/order/list', params),
  detail: (orderNo: string) => get<OrderDetail>('/admin/order/detail', { orderNo }),
  urge: (orderNo: string) => post<{ urgeCount: number; max: number }>('/admin/order/urge', { orderNo }),
  handleAfterSale: (data: { orderNo: string; result: 'agree' | 'reject'; remark: string }) =>
    post<unknown>('/admin/order/aftersale/handle', data),
}
