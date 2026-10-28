import { get } from '@/utils/request'

export interface DashboardKpi {
  /** 数据块可见范围：后端按模块权限裁剪，前端据此隐藏区块 */
  scope?: { order: boolean; stats: boolean }
  todayOrder?: number
  todayOrderDelta?: number
  todayAmountFen?: number
  todayAmountDelta?: number
  pendingAccept?: number
  pendingAcceptOverdue?: number
  charityIncomeTotalFen?: number
  farmerCount?: number
  villageCount?: number
}

export interface TrendData {
  dates: string[]
  amounts: number[]
  orders: number[]
}

export interface TodoItem {
  type: string
  title: string
  desc: string
  targetPage: string
}

export interface LatestOrder {
  orderNo: string
  buyerName: string
  goodsText: string
  payAmountFen: number
  status: number
  createTime: string
}

export const dashboardApi = {
  kpi: () => get<DashboardKpi>('/admin/dashboard/kpi'),
  trend: (days = 14) => get<TrendData>('/admin/dashboard/trend', { days }),
  categoryPie: () => get<{ name: string; value: number }[]>('/admin/dashboard/category-pie'),
  todo: () => get<TodoItem[]>('/admin/dashboard/todo'),
  latestOrders: (limit = 5) => get<LatestOrder[]>('/admin/dashboard/latest-orders', { limit }),
}
