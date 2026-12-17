import { get, post } from '@/utils/request'

/**
 * 分账参数配置（改动文档 2.1–2.6，后端 settlementConfig.js）
 *
 * 与「农户收益结算单」（api/settlement.ts）完全无关 —— 命名相近但业务不同，
 * 不要往 settlement.ts 里塞。
 */

/** 配置记录（2.1/2.3 返回的单条结构） */
export interface SettleConfigRecord {
  id: number
  level: 1 | 2 | 3
  scopeId: string
  version: number
  /** 全字段配置；未设置的值为 null（空 ≠ 0） */
  config: SettleConfigFields
  operatorId: number
  operatorName: string
  createTime: string
}

export interface SettleConfigFields {
  supplierRateBp: number | null
  platformRateBp: number | null
  promoterRateBp: number | null
  commissionPoolRateBp: number | null
  selfShareRateBp: number | null
  referrerRateBp: number | null
  techFeeMode: string
  taxRateBp: number | null
  settleDays: number | null
  loveRate: number | null
  exchangeEnabled: number | null
  exchangeMinFen?: number | null
  exchangeMaxFen?: number | null
  // 1105 会议：签到 / 捐赠 / 售后时效
  dailyStayLove?: number | null
  stayStreak7Love?: number | null
  donateEnabled?: number | null
  donateMinLove?: number | null
  donatePlatformBp?: number | null
  autoConfirmDays?: number | null
  afterSaleDays?: number | null
  loveDeductMaxBp?: number | null
  allowProcessedFood?: number | null
  /** 视频加热价格（分/周期），由运营在分账参数页配置 */
  boostDayFen?: number | null
  boostWeekFen?: number | null
  boostMonthFen?: number | null
  /** L8 爱心值有效期（天，0=永久有效）与到期前提醒窗口（天） */
  loveExpireDays?: number | null
  loveExpireRemindDays?: number | null
  /** @deprecated 买货赠送已下线（2026-11-02），仅历史配置记录里可能带这个字段 */
  buyLoveRateBp?: number | null
  noReferrerOwner: string
}

/** 命中链节点（生效顺序） */
export interface SettleChainNode {
  level: number
  scopeId: string
  recordId: number
  version: number
  fields: string[]
}

/** 试算单侧结果（2.6 before / after） */
export interface TrialSide {
  sourceLevel: number
  amountFen: number
  supplierFen: number | null
  platformFen: number | null
  promoterFen: number | null
  poolFen: number | null
  settleDays: number | null
  loveRate: number | null
  exchangeEnabled: number | null
  techFeeMode: string
  selfShareRateBp: number | null
  referrerRateBp: number | null
}

/** 单品页的 SKU 行（2.2） */
export interface SettleGoodsSku {
  skuId: number
  spec: string
  price: number
  stock: number
  soldOut: boolean
  effective: {
    sourceLevel: number
    chain: SettleChainNode[]
    config: SettleConfigFields
    configured: boolean
  }
  override: SettleConfigFields | null
}

export const settlementConfigApi = {
  /** 三层清单（各层最新版本） */
  list: () =>
    get<{
      global: SettleConfigRecord | null
      category: SettleConfigRecord[]
      sku: SettleConfigRecord[]
    }>('/admin/settlement-config/list'),
  /** 单品配置页数据源：当前生效（只读）+ 自身覆盖（可编辑）已由后端算好 */
  goods: (goodsId: number) =>
    get<{
      goodsId: number
      name: string
      categoryKey: string
      soldOut: boolean
      global: SettleConfigRecord | null
      category: SettleConfigRecord | null
      skus: SettleGoodsSku[]
    }>('/admin/settlement-config/goods', { goodsId }),
  /** 保存为新版本（level 必填；空值不提交，noReferrerOwner='' 例外） */
  save: (data: Record<string, unknown>) => post<SettleConfigRecord>('/admin/settlement-config/save', data),
  /** 版本历史（倒序；beforeConfig = 旧值，v1 为 {}） */
  history: (level: number, scopeId?: string) =>
    get<{ items: (SettleConfigRecord & { beforeConfig: Partial<SettleConfigFields> })[] }>(
      '/admin/settlement-config/history',
      { level, scopeId },
    ),
  /** 回滚 = 写一条新版本，返回新记录 */
  rollback: (id: number) => post<SettleConfigRecord>('/admin/settlement-config/rollback', { id }),
  /** 试算：改前 vs 改后（draft 不落库、不做整层校验） */
  trial: (data: { amountFen: number; categoryKey?: string; skuId?: number; draft?: Record<string, unknown> }) =>
    post<{ sourceLevel: number; chain: SettleChainNode[]; before: TrialSide; after: TrialSide }>(
      '/admin/settlement-config/trial',
      data,
    ),
}
