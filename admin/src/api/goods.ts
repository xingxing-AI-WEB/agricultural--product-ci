import { get, post } from '@/utils/request'
import type { PageResult } from './types'

export interface GoodsListItem {
  id: number
  name: string
  categoryKey: string
  categoryName: string
  farmerId: number
  farmerName: string
  priceFen: number
  stock: number
  status: 0 | 1
  image: string
  isCharity: boolean
  isHandmade: boolean
  sales: number
}

export interface SkuItem {
  skuId: number
  spec: string
  priceFen: number
  stock: number
  image: string
}

export interface GoodsDetail extends GoodsListItem {
  skus: SkuItem[]
  swiper: string[]
  description: string
  specs: string[]
}

export const goodsApi = {
  list: (params: Record<string, unknown>) => get<PageResult<GoodsListItem>>('/admin/goods/list', params),
  detail: (goodsId: number) => get<GoodsDetail>('/admin/goods/detail', { goodsId }),
  save: (data: Record<string, unknown>) => post<GoodsListItem>('/admin/goods/save', data),
  status: (goodsId: number, status: number) => post<GoodsListItem>('/admin/goods/status', { goodsId, status }),
  categories: () => get<{ categoryKey: string; name: string }[]>('/admin/goods/categories'),
  specTemplates: () =>
    get<{ name: string; values: string[] }[]>('/admin/goods/spec-templates'),
  uploadImage: () => post<{ url: string }>('/admin/upload/image', {}),
}
