import { get, post } from '@/utils/request'
import type { PageResult } from './types'
import type { ExportPayload } from './farmer'

export interface SettlementItem {
  settlementNo: string
  orderNo: string
  shopId: number
  shopName: string
  periodStart: string
  periodEnd: string
  orderCount: number
  gmvFen: number
  freightFen: number
  freightFenText: string
  platformFeeFen: number
  distFeeFen: number
  feeFen: number
  deductDebtFen: number
  actualFen: number
  sourceType: 'income' | 'refund_reverse'
  sourceTypeText: string
  reverseOf: string
  status: number
  statusText: string
  nextStatus: number | null
  nextActionText: string
  canHandle: boolean
  confirmOperatorId: number
  confirmTime: string
  payOperatorId: number
  paidTime: string
  voucherUrl: string
  remark: string
  settleTime: string
  stateHistory: { status: number; time: string; operatorId: number; operatorName: string; note: string }[]
  createTime: string
}

export interface SettlementSummary {
  pendingCount: number
  pendingFen: number
  paidCount: number
  paidFen: number
  reversalFen: number
}

export interface SettlementDetail extends SettlementItem {
  order: {
    orderNo: string
    status: number
    payAmountFen: number
    completeTime: number
    items: {
      goodsName: string
      spec: string
      qty: number
      priceFen: number
      farmerId: number
      farmerName: string
    }[]
  } | null
  debts: DebtItem[]
}

/** 仅供“历史农户结算”只读页使用，不再有写操作。 */
export interface LegacySettlementItem {
  settlementNo: string
  farmerId: number
  farmerName: string
  periodStart: string
  periodEnd: string
  orderCount: number
  incomeFen: number
  deductDebtFen: number
  actualFen: number
  status: number
  /**
   * 问题6：老系统迁移数据标记。true = 来自迁移，前端打「历史迁移」标签，
   * 不参与当前结算口径。字段缺失时按非历史数据处理。
   */
  legacy?: boolean
  voucherUrl: string
  remark: string
  settleTime: string
  createTime: string
}

export interface DebtItem {
  id: number
  farmerId: number
  farmerName: string
  orderNo: string
  refundNo: string
  amountFen: number
  status: number
  deductSettlementNo: string
  createTime: string
}

export interface PaymentReconcileResult {
  checkedAt: number
  balanced: boolean
  paymentCount: number
  refundCount: number
  merchantSettlementCount: number
  issueCount: number
  criticalCount: number
  highCount: number
  issues: { code: string; severity: string; orderNo: string; message: string }[]
}

export const settlementApi = {
  list: (params: Record<string, unknown>) =>
    get<PageResult<SettlementItem> & { summary: SettlementSummary }>(
      '/admin/settlement/list',
      params,
    ),
  detail: (settlementNo: string) =>
    get<SettlementDetail>('/admin/settlement/detail', { settlementNo }),
  confirm: (data: { settlementNo: string; status: number; voucherUrl?: string; remark?: string }) =>
    post<SettlementItem>('/admin/settlement/confirm', data),
  debtList: (params: Record<string, unknown>) =>
    get<PageResult<DebtItem>>('/admin/settlement/debt/list', params),
  exportList: (params?: Record<string, unknown>) =>
    get<ExportPayload>('/admin/settlement/export', params),
  legacyList: (params: Record<string, unknown>) =>
    get<PageResult<LegacySettlementItem> & { readOnly: boolean; notice: string }>(
      '/admin/settlement/legacy/list',
      params,
    ),
  legacyDetail: (settlementNo: string) =>
    get<LegacySettlementItem & { items: { orderNo: string; date: string; incomeFen: number }[] }>(
      '/admin/settlement/legacy/detail',
      { settlementNo },
    ),
  legacyExport: (params?: Record<string, unknown>) =>
    get<ExportPayload>('/admin/settlement/legacy/export', params),
  reconcilePayments: () => get<PaymentReconcileResult>('/admin/payment/reconcile'),
}
