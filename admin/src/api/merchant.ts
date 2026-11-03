import { get, post } from '@/utils/request'

/** 商家工作台聚合数据（一次请求拿全，避免首屏打 5 个接口） */
export interface MerchantOverview {
  shop: {
    shopId: number
    name: string
    kind: 'shop' | 'farmer'
    kindText: string
    shopType: number
    shopTypeText: string
    address: string
    businessHours: string
    status: number
    statusText: string
    score: number
    /** 平台抽佣比例（0.08 = 8%），商家有权知道自己被抽多少 */
    platformRate: number
    notice: string
  }
  kpi: {
    todayOrderCount: number
    todayPaidCount: number
    todayAmountFen: number
    pendingShip: number
    pendingReceive: number
    afterSale: number
    onSaleCount: number
    offSaleCount: number
    lowStockCount: number
    last30OrderCount: number
    last30AmountFen: number
    goodsTotal: number
  }
  trend: { dates: string[]; orders: number[]; amounts: number[] }
  lowStock: { goodsId: number; name: string; stock: number; image: string }[]
  recentOrders: {
    orderNo: string
    buyerName: string
    goodsText: string
    payAmountFen: number
    status: number
    statusText: string
    createTime: string
  }[]
}

export interface MerchantShop {
  kind: 'shop' | 'farmer'
  shopId?: number
  farmerId?: number
  name: string
  shopType?: number
  shopTypeText?: string
  address?: string
  city?: string
  district?: string
  businessHours?: string
  avgPrepareMin?: number
  deliveryEnabled?: number
  deliveryFeeFen?: number
  freeDeliveryFen?: number
  minOrderFen?: number
  /**
   * 门店绑定了平台运费模板时为 true：此时上面三个字段不生效，
   * 真正生效的是下面三个 effective* 值，前端要禁用输入并提示。
   */
  deliveryFromTemplate?: boolean
  effectiveDeliveryFeeFen?: number
  effectiveFreeDeliveryFen?: number
  effectiveMinOrderFen?: number
  notice?: string
  status?: number
  statusText?: string
  platformRate?: number
  /** 农户资料由平台审核，只能改公告与备货时长 */
  editable: boolean
  tip?: string
  contactName?: string
  phone?: string
  regionText?: string
  disabilityType?: string
  businessType?: string
  certStatus?: number
}

/** 货款结算行（门店 / 农户两套台账已归一） */
export interface MerchantSettlement {
  settlementNo: string
  /** 门店 = 记账日；农户 = 结算周期 */
  periodText: string
  orderCount: number
  /** 销售额 / 结算基数 */
  gmvFen: number
  /** 平台费 + 分销等合计扣减 */
  feeFen: number
  /** 实际应收 / 实收 */
  amountFen: number
  paid: boolean
  statusText: string
  voucherUrl: string
  remark: string
  createTime: string
}

export interface MerchantSettlementPage {
  summary: { pendingCount: number; pendingFen: number; paidCount: number; paidFen: number }
  list: MerchantSettlement[]
}

export const merchantApi = {
  overview: () => get<MerchantOverview>('/admin/merchant/overview'),
  shop: () => get<MerchantShop>('/admin/merchant/shop'),
  saveShop: (data: Record<string, unknown>) => post<{ ok: boolean }>('/admin/merchant/shop/save', data),
  settlements: () => get<MerchantSettlementPage>('/admin/merchant/settlements'),
}
