import { get, post } from '@/utils/request'
import type { MerchantAccountView, PageResult } from './types'

/**
 * v0.4 D7 · 店铺管理（商家管理）
 *
 * 与 docx/修改设计文档.md §8.3 一一对应，字段名与后端
 * server/src/routes/admin/shop.js 的 shopListRow 严格对齐。
 */

/**
 * 主体证照状态：
 * missing 未登记 / incomplete 待补齐 / expired 已过期 / pending 待核验 /
 * rejected 已驳回（运营看过材料并给了理由，等商家改）/ verified 已核验
 */
export type ShopLicenseState = 'missing' | 'incomplete' | 'expired' | 'pending' | 'rejected' | 'verified'

/** 主体证照摘要（列表行下发；照片与主体名在详情里） */
export interface ShopLicenseSummary {
  entityType: string
  entityTypeLabel: string
  licenseNo: string
  licenseExpire: string
  /** 运营核验通过时间（ms）；0 = 未核验 */
  verifiedAt: number
  /** 商家最近一次自助提交时间（ms）；0 = 从未自助提交，走的是运营录入 */
  submitAt: number
  /** 运营驳回且尚未核验通过 */
  rejected: boolean
  /** 驳回原因（列表里截到 80 字，详情是全量；核验通过后为空） */
  rejectReason: string
  /** 四要素齐备，可过审核（豁免主体只要挂上农户即可） */
  eligible: boolean
  /** 个人销售自产农副产品，依《电商法》第十条免于市场主体登记 */
  exempt: boolean
  /** 证照是否已过期。与 state 分开给：已驳回的店也可能是过期证 */
  expired: boolean
  state: ShopLicenseState
  stateText: string
  /**
   * 30 天内到期。刻意不并进 state：
   * state 是「核验到哪一步」，临期是「核验过了但快失效」，两个维度，
   * 合并会让运营以为换证也算一种核验状态。
   */
  expiring: boolean
  /** 不可审核的原因（可审核时为空串） */
  reason: string
}

/** 主体证照详情（详情接口下发，含主体名称与执照照片） */
export interface ShopLicenseDetail extends ShopLicenseSummary {
  licenseName: string
  licenseImg: string
  options: { key: string; name: string; desc: string; needLicense: boolean }[]
}

/** 店铺列表行（运营视角） */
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
  /** 店主助残农户；0 = 还没关联（商家端爱心页走空态） */
  farmerId: number
  farmerName: string
  /** 店主 C 端 id；编辑店铺是全量提交，必须原样回传，否则会被清零 */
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
  /** 主体证照摘要（《电商法》第二十七条核验登记） */
  license: ShopLicenseSummary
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
  /** 证照口径：missing=未登记/待补齐（合并）、expired 已过期、pending 待核验、rejected 已驳回 */
  license: {
    missing: number
    expired: number
    /** 30 天内到期（仍算已核验，但需要排期换证） */
    expiring: number
    pending: number
    /** 其中「商家自助提交」待核验的店数：这批是商家在等结果，优先处理 */
    merchantSubmitted: number
    rejected: number
    exempt: number
    verified: number
  }
}

export type ShopListResult = PageResult<ShopListItem> & { summary: ShopListSummary }

/** 店铺详情附加字段（列表行已有字段不再重复声明） */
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

export interface ShopDetail extends ShopListItem {
  logo: string
  intro: string
  phone: string
  province: string
  geoHash: string
  settleCycle: string
  totalRateBp: number
  maxTotalRateBp: number
  /** 详情里的 license 是摘要的超集（含主体名称、执照照片、主体类型下拉） */
  license: ShopLicenseDetail
  goods: ShopGoodsBrief[]
  orders: ShopOrderBrief[]
}

/** 新建 / 编辑店铺 payload */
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
  /** 运费模板；0 = 回退店铺自身运费字段 */
  freightTemplateId?: number
  businessHours: string
  avgPrepareMin: number
  /**
   * 关联助残农户；0 = 主动解除关联。
   * 不传 = 本次不改（服务端据此区分「没传」与「传 0」，避免误清已有归属）
   */
  farmerId?: number
  platformRate: number
  settleCycle?: string
  /**
   * 主体证照。整组字段只有传了 entityType 才生效：
   * 不传 = 本次不改（服务端据此保护已核验的证照，避免改个电话就清零核验）。
   */
  entityType?: string
  licenseNo?: string
  licenseName?: string
  licenseImg?: string
  /** '长期' 或 YYYY-MM-DD */
  licenseExpire?: string
}

export const shopApi = {
  /** 店铺列表（支持 status / city / keyword / noCoord / shopType 筛选） */
  list: (params: Record<string, unknown>) => get<ShopListResult>('/admin/shop/list', params),
  /** 店铺详情（含商品 / 近期订单） */
  detail: (shopId: number) => get<ShopDetail>('/admin/shop/detail', { shopId }),
  /** 新建 / 编辑（含费率合计校验） */
  save: (payload: ShopSavePayload) => post<ShopListItem>('/admin/shop/save', payload as unknown as Record<string, unknown>),
  /** 入驻审核（result: 1 通过 / 2 驳回） */
  audit: (data: { shopId: number; result: 1 | 2; reason?: string }) =>
    post<ShopListItem>('/admin/shop/audit', data as unknown as Record<string, unknown>),
  /** 驳回后重新提交，重新进入待审核 */
  resubmit: (shopId: number) =>
    post<ShopListItem>('/admin/shop/resubmit', { shopId }),
  /**
   * 确认证照已核验（营业中店铺换证后使用）。
   * 编辑店铺改动任一证照字段都会把核验时间清零，运营核对原件后点这里恢复。
   */
  verifyLicense: (shopId: number) =>
    post<ShopLicenseSummary>('/admin/shop/verify-license', { shopId }),
  /**
   * 驳见证照：必须写原因，否则商家不知道改哪里。
   * 驳回不要求四要素齐全 —— 材料不齐正是要驳回的情形。
   * 驳回后商家会收到站内信，改完可在小程序里自助重新提交。
   */
  rejectLicense: (shopId: number, reason: string) =>
    post<ShopLicenseSummary>('/admin/shop/verify-license', { shopId, action: 'reject', reason }),
  /** 启停店铺（status: 1 营业 / 3 停业） */
  status: (data: { shopId: number; status: 1 | 3 }) =>
    post<ShopListItem>('/admin/shop/status', data as unknown as Record<string, unknown>),
  /** 批量刷新坐标缺失店铺的 geo_hash */
  refreshGeo: () => post<{ refreshed: number; total: number }>('/admin/shop/refresh-geo'),
}
