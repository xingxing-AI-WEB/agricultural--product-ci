import { get } from '@/utils/request'
import type { TrendData } from './dashboard'

export interface StatsOverview {
  amountFen: number
  orderCount: number
  avgAmountFen: number
  repurchaseRate: number
  delta: { amount: number; order: number; avg: number; repurchase: number }
}

export const statsApi = {
  overview: (range: string) => get<StatsOverview>('/admin/stats/overview', { range }),
  trend: (days = 30) => get<TrendData>('/admin/stats/trend', { days }),
  orderState: () => get<{ status: number; name: string; value: number }[]>('/admin/stats/order-state'),
  categoryPie: () => get<{ name: string; value: number }[]>('/admin/stats/category-pie'),
  farmerTop: (limit = 5) => get<{ name: string; value: number; incomeFen?: number }[]>('/admin/stats/farmer-top', { limit }),
  drill: (dimension: string, value: string) =>
    get<{ path: string; query: Record<string, string> }>('/admin/stats/drill', { dimension, value }),
}
