import { get, post } from '@/utils/request'
import type { MerchantAccountView, PageResult } from './types'

/**
 * v0.4 D7 · 门店管理（商家管理）
 *
 * 与 docx/修改设计文档.md §8.3 一一对应，字段名与后端
 * server/src/routes/admin/shop.js 的 shopListRow 严格对齐。
 */

/** 门店列表行（运营视角） */
export interface ShopListItem {
  shopId: number
  name: string
  shopType: number
  shopTypeLabel: string
  city: string
  district: string
  address: string
  lng: number
  lat: number
  hasGeo: boolean
  businessHours: string
  avgPrepareMin: number
  deliveryEnabled: boolean
  deliveryFeeFen: number
  freeDeliveryFen: number
  minOrderFen: number
  freightTemplateId?: number
  platformRate: number
  agentId: number
  agentName: string
  /** 店主助残农户；0 = 还没关联（商家端爱心页走空态） */
  farmerId: number
  farmerName: string
  /** 店主 C 端 id；编辑门店是全量提交，必须原样回传，否则会被清零 */
  ownerUserId: number
  /** 微信支付二级商户号（平台收付通）；空 = 尚未进件 */
  wechatSubMchid: string
  /** 商家后台工号（审核通过时自动开通；null = 还没开通） */
  merchantAccount: MerchantAccountView | null
  score: number
  soldCount: number
  status: number
  statusText: string
  createTime: string
  /** 驳回原因（仅已驳回状态有值） */
  auditReason: string
  /** 最近审核时间 */
  auditTime: string
  goodsCount: number
  orderCount: number
  pendingOrders: number
}

/** 列表上方四态汇总 KPI */
export interface ShopListSummary {
  total: number
  open: number
  pending: number
  suspended: number
  noCoord: number
}

export type ShopListResult = PageResult<ShopListItem> & { summary: ShopListSummary }

/** 门店详情附加字段（列表行已有字段不再重复声明） */
export interface ShopGoodsBrief {
  goodsId: number
  name: string
  price: number
  stock: number
  status: number
  soldCount: number
}

export interface ShopOrderBrief {
  orderNo: string
  buyerName: string
  goodsText: string
  payAmountFen: number
  status: number
  statusText: string
  fulfillType: number
  pickupCode: string
  createTime: string
}

export interface ShopAgentBrief {
  agentId: number
  name: string
  regionName: string
  commissionRate: number
}

export interface ShopDetail extends ShopListItem {
  logo: string
  intro: string
  phone: string
  province: string
  geoHash: string
  settleCycle: string
  totalRateBp: number
  maxTotalRateBp: number
  agent: ShopAgentBrief | null
  goods: ShopGoodsBrief[]
  orders: ShopOrderBrief[]
}

/** 新建 / 编辑门店 payload */
export interface ShopSavePayload {
  shopId?: number
  name: string
  shopType: number
  ownerUserId?: number
  wechatSubMchid?: string
  logo?: string
  intro?: string
  phone?: string
  province?: string
  city: string
  district?: string
  address: string
  lng: number
  lat: number
  deliveryEnabled: number
  deliveryFeeFen: number
  freeDeliveryFen: number
  minOrderFen: number
  /** 运费模板；0 = 回退门店自身运费字段 */
  freightTemplateId?: number
  businessHours: string
  avgPrepareMin: number
  agentId?: number
  /**
   * 关联助残农户；0 = 主动解除关联。
   * 不传 = 本次不改（服务端据此区分「没传」与「传 0」，避免误清已有归属）
   */
  farmerId?: number
  platformRate: number
  settleCycle?: string
}

export const shopApi = {
  /** 门店列表（支持 status / city / keyword / noCoord / shopType 筛选） */
  list: (params: Record<string, unknown>) => get<ShopListResult>('/admin/shop/list', params),
  /** 门店详情（含商品 / 近期订单 / 关联代理） */
  detail: (shopId: number) => get<ShopDetail>('/admin/shop/detail', { shopId }),
  /** 新建 / 编辑（含费率合计校验） */
  save: (payload: ShopSavePayload) => post<ShopListItem>('/admin/shop/save', payload as unknown as Record<string, unknown>),
  /** 入驻审核（result: 1 通过 / 2 驳回） */
  audit: (data: { shopId: number; result: 1 | 2; reason?: string }) =>
    post<ShopListItem>('/admin/shop/audit', data as unknown as Record<string, unknown>),
  /** 驳回后重新提交，重新进入待审核 */
  resubmit: (shopId: number) =>
    post<ShopListItem>('/admin/shop/resubmit', { shopId }),
  /** 启停门店（status: 1 营业 / 3 停业） */
  status: (data: { shopId: number; status: 1 | 3 }) =>
    post<ShopListItem>('/admin/shop/status', data as unknown as Record<string, unknown>),
  /** 批量刷新坐标缺失门店的 geo_hash */
  refreshGeo: () => post<{ refreshed: number; total: number }>('/admin/shop/refresh-geo'),
}
