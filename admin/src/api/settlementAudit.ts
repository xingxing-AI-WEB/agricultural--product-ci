import { get, post } from '@/utils/request'
import type { PageResult } from './types'

/**
 * 结算对账（改动文档 2.7–2.9）：分账快照 + 商家结算台账，全部只读。
 * 与「分账参数配置」（settlementConfig.ts）和「农户收益结算单」（settlement.ts）互不相干。
 */

export interface SnapshotLine {
  goodsId: number
  skuId: number
  goodsName: string
  categoryKey: string
  listFen: number
  deductFen: number
  loveDeductFen: number
  amountFen: number
  sourceLevel: number
  chain: { level: number; scopeId: string; recordId: number; version: number; fields: string[] }[]
  supplierFen: number | null
  platformFen: number | null
  promoterFen: number | null
  poolFen: number | null
  selfShareRateBp: number | null
  referrerRateBp: number | null
  loveRate: number | null
  /** 取整尾差承担方：0 供货方 / 1 平台 / 2 推广员 / -1 无 */
  roundingOwner?: number
}

export interface SnapshotItem {
  orderNo: string
  userId: number
  shopId: number
  amountFen: number
  freightFen: number
  /** 行合计与实付差额，正常 0，非 0 需人工核查 */
  amountMismatchFen: number
  /** 实付 −（供货方 + 平台 + 推广员净额），正常 0；非 0 红色告警 */
  balanceDiffFen: number
  /** 三科目取整尾差（已按最大余额法重分配，仅用于解释「1 分钱去哪了」） */
  roundingFen: number
  /** 未配置时全为 null；promoterFen 是扣过历史异常自购抵扣后的净额 */
  supplierFen: number | null
  platformFen: number | null
  promoterFen: number | null
  poolFen: number | null
  noReferrerOwner: '' | 'platform' | 'supplier' | 'charity' | null
  /** 历史自购抵扣合计（新订单恒为 0） */
  subsidyFen: number
  /** 爱心值抵扣货款，由平台科目承担 */
  loveSubsidyFen: number
  selfBuy: boolean
  ownershipMismatch: boolean
  loveRate: number | null
  settleDays: number | null
  status: number
  statusText: string
  configured: boolean
  holdReason: string
  settleTime: string
  recalcAt: string
  chain: { level: number; scopeId: string; recordId: number; version: number; fields: string[] }[]
  lines: SnapshotLine[]
}

export interface MerchantSettlementItem {
  settlementNo: string
  shopId: number
  shopName: string
  periodStart: string
  periodEnd: string
  orderCount: number
  gmvFen: number
  platformFeeFen: number
  distFeeFen: number
  charityFeeFen: number
  actualFen: number
  actualText: string
  payChannel: string
  status: number
  remark: string
  createTime: string
}

export const settlementAuditApi = {
  /** 快照列表（status: all/0/1/2/3；挂起行整行标黄） */
  snapshots: (params: Record<string, unknown>) =>
    get<PageResult<SnapshotItem>>('/admin/settlement-snapshot/list', params),
  /** 快照详情（排障主入口；无快照 40067 = 历史老订单，属正常） */
  snapshotDetail: (orderNo: string) => get<SnapshotItem>('/admin/settlement-snapshot/detail', { orderNo }),
  /** 仅补齐“未配置挂起”的历史快照；服务端权限、状态、原因和审计均二次校验 */
  recalcSnapshot: (orderNo: string, reason: string) =>
    post<SnapshotItem>('/admin/settlement-snapshot/recalc', { orderNo, reason }),
  /** 商家结算台账（分账产物，pending 只记账不打款；MSR 开头 = 冲正行，金额为负） */
  merchantSettlements: (params: Record<string, unknown>) =>
    get<PageResult<MerchantSettlementItem> & { totalActualFen: number }>(
      '/admin/merchant-settlement/list',
      params,
    ),
}
