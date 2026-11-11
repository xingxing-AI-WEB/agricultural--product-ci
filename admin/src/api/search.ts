import { get } from '@/utils/request'

export interface SearchItem {
  entityType: 'order' | 'goods' | 'farmer'
  entityId: string
  title: string
  subtitle: string
  statusText: string
  amountFen?: number
  image?: string
  route: string
}

export interface SearchGroup {
  total: number
  items: SearchItem[]
}

export interface SearchResult {
  q: string
  groups: Partial<Record<'orders' | 'goods' | 'farmers', SearchGroup>>
}

export const searchApi = {
  global: (q: string, limit = 5) => get<SearchResult>('/admin/search', { q, limit }),
}
