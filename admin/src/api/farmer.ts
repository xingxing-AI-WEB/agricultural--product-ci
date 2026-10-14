import { get, post } from '@/utils/request'
import type { PageResult } from './types'

export interface FarmerListItem {
  id: number
  name: string
  region: string
  disabilityType: string
  manageType: string
  goodsCount: number
  incomeFen: number
  certStatus: number
  submitTime: string
  auditTime: string
  auditReason: string
}

export interface FarmerSummary {
  total: number
  villageCount: number
  certified: number
  certRate: number
  incomeTotalFen: number
  avgIncomeFen: number
  pending: number
}

export interface FarmerDetail extends FarmerListItem {
  phone: string
  materialDeleted: boolean
  materialCount: number
  goods: { id: number; name: string; priceFen: number; stock: number; status: number }[]
  incomeList: { orderNo: string; date: string; incomeFen: number }[]
}

export interface ExportPayload {
  filename: string
  header: string[]
  rows: (string | number)[][]
}

export const farmerApi = {
  list: (params: Record<string, unknown>) => get<PageResult<FarmerListItem>>('/admin/farmer/list', params),
  summary: () => get<FarmerSummary>('/admin/farmer/summary'),
  detail: (farmerId: number) => get<FarmerDetail>('/admin/farmer/detail', { farmerId }),
  audit: (data: { farmerId: number; result: 1 | 2; reason: string }) =>
    post<unknown>('/admin/farmer/audit', data as unknown as Record<string, unknown>),
  material: (farmerId: number, type: string) =>
    get<{ type: string; name: string; url: string }>('/admin/farmer/material', { farmerId, type }),
  exportList: () => get<ExportPayload>('/admin/farmer/export'),
}
