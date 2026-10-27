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
    farmerIncomeFen: number
  }[]
  goodsAmountFen: number
  freightFen: number
  payAmountFen: number
  farmerIncomeFen: number
  createTime: string
  payTime: string
  shipTime: string
  expressCompany: string
  expressNo: string
  urgeCount: number
  refundReason: string
  refundRemark: string
  refundVoucher: string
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
