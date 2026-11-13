import { get, post } from '@/utils/request'
import type { PageResult } from './types'

/**
 * v0.4 D6/D7 · 资金台账（platform_ledger）
 *
 * 与 docx/修改设计文档.md §8.3 一一对应，字段名与后端
 * server/src/routes/admin/finance.js 的 ledgerView 严格对齐。
 */

/** 台账行（运营视角） */
export interface LedgerItem {
  id: number
  bizType: string
  bizTypeText: string
  orderNo: string
  shopId: number
  shopName: string
  userId: number
  direction: number // 1 入账 / -1 出账
  directionText: string
  amountFen: number
  balanceFen: number
  reverseOf: number
  /** 非 0 = 已被冲正（指向反向分录 id），前端隐藏「冲正」按钮 */
  adjustedBy: number
  remark: string
  createTime: string
}

/** 业务类型汇总 */
export interface LedgerBizBreakdown {
  bizType: string
  bizTypeText: string
  count: number
  inFen: number
  outFen: number
}

/** 台账汇总（含借贷平衡校验） */
export interface LedgerSummary {
  totalCount: number
  /** 已下线的历史代理流水，不参与统计但会告知隐藏数量 */
  excludedCount: number
  excludedFen: number
  totalInFen: number
  totalOutFen: number
  lastBalanceFen: number
  /** 平台可提现余额：累计收款 − 累计退款 − 累计结算打款 − 其他现金出账 + 账目更正（平台服务费不扣减） */
  withdrawableFen: number
  /** 再扣掉爱心值换零钱/提现/冲正等其它现金出账 */
  cashBalanceFen: number
  ledgerBalanceFen: number
  orderInFen: number
  refundOutFen: number
  merchantPaidFen: number
  platformFeeNetFen: number
  otherCashOutFen: number
  formulaText: string
  outflowExceedsInflow: boolean
  balanced: boolean
  balanceCheckText: string
  bizBreakdown: LedgerBizBreakdown[]
  filteredCount: number
  filteredInFen: number
  filteredOutFen: number
  filteredNetFen: number
  /** 当前台账实际出现过的门店，供筛选下拉使用 */
  shopOptions: { shopId: number; shopName: string }[]
}

export interface LedgerTrendPoint {
  id: number
  balanceFen: number
  bizType: string
  bizTypeText: string
  createTime: string
}

export type LedgerListResult = PageResult<LedgerItem> & {
  summary: LedgerSummary
  /** 全量筛选结果中最近 20 条，不随当前分页截断 */
  balanceTrend: LedgerTrendPoint[]
}

/** CSV 导出结果 */
export interface LedgerExportResult {
  csv: string
  filename: string
  count: number
}

export const financeApi = {
  /** 台账列表（业务类型 / 期间 / 门店 / 订单号 / 方向筛选） */
  list: (params: Record<string, unknown>) => get<LedgerListResult>('/admin/finance/ledger', params),
  /** 导出 CSV（按当前筛选条件全量） */
  export: (params: Record<string, unknown>) => get<LedgerExportResult>('/admin/finance/ledger/export', params),
  /** 人工冲正（仅 SUPER_ADMIN，写入反向分录） */
  adjust: (data: { originalId: number; reason: string }) =>
    post<LedgerItem>('/admin/finance/ledger/adjust', data as unknown as Record<string, unknown>),
}
