import { get, post } from '@/utils/request'

/**
 * 资金三层对账（与 server/src/fundAudit.js 字段严格对齐）
 *
 * 第一层：支付与订单（防漏单）
 * 第二层：退款与结算（防资损）
 * 第三层：总账复核（防算错）
 */

export type FundAuditSeverity = 'critical' | 'high' | 'ok'

export interface FundAuditIssue {
  code: string
  layer: 'payment' | 'refund' | 'ledger'
  layerText: string
  severity: 'critical' | 'high'
  orderNo: string
  message: string
  balanceDiffFen?: number
  splitSumFen?: number
  payGoodsFen?: number
  userId?: number
  balance?: number
}

export interface FundAuditLayer {
  key: 'payment' | 'refund' | 'ledger'
  name: string
  count: number
  criticalCount: number
  highCount: number
  issues: FundAuditIssue[]
}

export interface FundAuditBalance {
  ledgerBalanceFen: number
  chainSumFen: number
  chainBalanced: boolean
  totalInFen: number
  totalOutFen: number
  netInFen: number
  outflowExceedsInflow: boolean
  orderInFen: number
  refundOutFen: number
  merchantPaidFen: number
  platformFeeNetFen: number
  otherCashOutFen: number
  otherCashInFen: number
  /**
   * 平台可提现余额：累计收款 − 累计退款 − 累计结算打款 − 爱心值换零钱/提现等其他出账 + 账目更正。
   * 平台服务费是平台留存收入，不扣减（2026-11-13 口径修正）。
   */
  formulaBalanceFen: number
  cashBalanceFen: number
  formulaText: string
  live: boolean
}

export interface FundAuditSummary {
  visible?: boolean
  checkedAt: number
  checkedAtText?: string
  ok: boolean
  severity: FundAuditSeverity
  issueCount: number
  criticalCount: number
  highCount: number
  layers: Record<'payment' | 'refund' | 'ledger', FundAuditLayer>
  issues: FundAuditIssue[]
  balance: FundAuditBalance
  watch: { candidateCount: number }
}

export interface PaymentStatementResult {
  csv: string
  filename: string
  count: number
  totalAmountFen: number
  columns: string[]
}

export const fundAuditApi = {
  /** 实时对账汇总（每次请求都重算，可提现余额不是缓存值） */
  summary: () => get<FundAuditSummary>('/admin/fund-audit/summary'),
  /** 手动复跑每日对账（仅超管，落审计日志 + 推站内信） */
  run: () => post<{
    day: string
    issueCount: number
    criticalCount: number
    highCount: number
    logged: number
    notified: number
  }>('/admin/fund-audit/run', {}),
  /** 首页横幅：无权限返回 visible=false */
  dashboardAlerts: () => get<FundAuditSummary>('/admin/dashboard/fund-alerts'),
  /** 对账单导出：系统订单号 / 微信交易号 / 支付金额 / 支付状态 */
  paymentStatement: (params: Record<string, unknown>) =>
    get<PaymentStatementResult>('/admin/payment/statement', params),
}
