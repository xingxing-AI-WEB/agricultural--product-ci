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
   * 店铺绑定了平台运费模板时为 true：此时上面三个字段不生效，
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

/** 货款结算行（店铺 / 农户两套台账已归一） */
export interface MerchantSettlement {
  settlementNo: string
  orderNo: string
  /** 店铺 = 记账日；农户 = 结算周期 */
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
  total: number
  pageNum: number
  pageSize: number
  hasMore: boolean
}

/** 商家域数据统计（服务端已按 merchantScope 收窄，不会带出全平台数据） */
export interface MerchantStats {
  range: number
  summary: {
    gmvFen: number
    gmvPrevFen: number
    /** 环比百分比；上一周期为 0 时为 null（显示「—」而不是 +Infinity） */
    gmvDelta: number | null
    paidCount: number
    paidCountPrev: number
    orderCount: number
    avgAmountFen: number
    refundCount: number
    cancelCount: number
    paidRate: number
  }
  trend: { dates: string[]; orders: number[]; amounts: number[] }
  categoryPie: { key: string; name: string; amountFen: number; qty: number }[]
  topGoods: { goodsId: number; name: string; image: string; qty: number; amountFen: number }[]
  /** 24 个小时桶的已付款订单数，下标即小时 */
  hourDist: number[]
}

/** 商家「爱心与荣誉」（商家 = 助残农户，两类商家都可取） */
export interface MerchantCare {
  /** false = 该店还没关联农户档案，下面字段为空态 */
  linked: boolean
  farmer: {
    farmerId: number
    name: string
    regionText: string
    disabilityType: string
    businessType: string
    certStatus: number
    certStatusText: string
    story: string
  } | null
  kpi: {
    supporterCount: number
    totalLove: number
    totalAmountFen: number
    farmerAmountFen: number
    medalCount: number
  }
  supporters: { nickname: string; loveAmount: number; time: string }[]
  donations: {
    donationNo: string
    nickname: string
    loveAmount: number
    amountFen: number
    farmerFen: number
    createTime: string
    /** 捐赠事由（设计稿明细表列）；后端尚未下发，缺失时显示「—」 */
    reason?: string
  }[]
  /** 24 个小时桶的定向支持笔数（设计稿时段分布图）；后端尚未下发，暂用捐赠时间兜底推断 */
  hourDist?: number[]
  medals: { id: number; code: string; name: string; icon: string; group: string; desc: string; grantedAt: string }[]
  /** 未关联农户时的提示文案 */
  tip: string
}

export const merchantApi = {
  overview: () => get<MerchantOverview>('/admin/merchant/overview'),
  /** silent=true：页面自己 catch 并展示局部错误提示，避免再弹一条全局 toast */
  shop: (silent = false) => get<MerchantShop>('/admin/merchant/shop', undefined, silent),
  saveShop: (data: Record<string, unknown>) => post<{ ok: boolean }>('/admin/merchant/shop/save', data),
  settlements: (params?: Record<string, unknown>, silent = false) =>
    get<MerchantSettlementPage>('/admin/merchant/settlements', params, silent),
  stats: (range: number) => get<MerchantStats>('/admin/merchant/stats', { range }),
  care: () => get<MerchantCare>('/admin/merchant/care'),
}
