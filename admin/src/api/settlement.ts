import { get, post } from '@/utils/request'
import type { PageResult } from './types'
import type { ExportPayload } from './farmer'

export interface SettlementItem {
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

export const settlementApi = {
  list: (params: Record<string, unknown>) => get<PageResult<SettlementItem>>('/admin/settlement/list', params),
  detail: (settlementNo: string) =>
    get<SettlementItem & { items: { orderNo: string; date: string; incomeFen: number }[]; debts: DebtItem[] }>(
      '/admin/settlement/detail',
      { settlementNo },
    ),
  generate: () => post<{ deductedFen: number }>('/admin/settlement/generate', {}),
  confirm: (data: { settlementNo: string; status: number; voucherUrl?: string; remark?: string }) =>
    post<SettlementItem>('/admin/settlement/confirm', data),
  debtList: (params: Record<string, unknown>) =>
    get<PageResult<DebtItem>>('/admin/settlement/debt/list', params),
  exportList: () => get<ExportPayload>('/admin/settlement/export'),
}
