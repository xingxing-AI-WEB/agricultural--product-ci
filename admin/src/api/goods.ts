import { get, post, postRaw } from '@/utils/request'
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
  status: 0 | 1 | 2
  offlineReason?: string
  offlineSuggestion?: string
  offlineByAdminId?: number
  offlineByName?: string
  offlineTime?: string
  reviewStatus?: string
  reviewSubmitTime?: string
  image: string
  images?: string[]
  isCharity: boolean
  isHandmade: boolean
  /** 1 生鲜/初级、2 加工食品、3 工艺品 */
  goodsType?: number
  licenseType?: string
  licenseUrl?: string
  licenseIssuer?: string
  videoUrl?: string
  videoPoster?: string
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
  primaryVideoId?: number
}

export interface QualificationContext {
  required: boolean
  reusable: boolean
  uploadAllowed: boolean
  uploadRequired: boolean
  acceptedTypes: string[]
  farmerQualificationId?: number
  typeCode?: string
  typeLabel?: string
  status?: string
  validTo?: string
  certificateNo?: string
  qualifications: {
    qualificationId: number
    typeCode: string
    typeLabel: string
    certificateNo: string
    status: string
    validTo: string
  }[]
}

export const goodsApi = {
  list: (params: Record<string, unknown>) => get<PageResult<GoodsListItem>>('/admin/goods/list', params),
  detail: (goodsId: number) => get<GoodsDetail>('/admin/goods/detail', { goodsId }),
  save: (data: Record<string, unknown>) => post<GoodsListItem>('/admin/goods/save', data),
  status: (goodsId: number, status: number, extra?: { reason?: string; suggestion?: string }) =>
    post<GoodsListItem>('/admin/goods/status', { goodsId, status, ...(extra || {}) }),
  batchStatus: (ids: number[], status: number) =>
    post<{ ok: boolean; count: number }>('/admin/goods/batch-status', { ids, status }),
  /** 删除：仅限「自己店的 + 已下架 + 从未卖出」的商品，后端会把关 */
  remove: (goodsId: number) => post<{ ok: boolean }>('/admin/goods/delete', { goodsId }),
  categories: () => get<{ categoryKey: string; name: string }[]>('/admin/goods/categories'),
  /** 商品表单选项：分类 / 商品性质 / 资质类型 / 加工食品开关 */
  options: () =>
    get<{
      categories: { categoryKey: string; name: string; natureCode: string }[]
      goodsTypes: { key: number; name: string }[]
      licenseTypes: { key: string; name: string }[]
      categoriesByNature: Record<string, { categoryKey: string; name: string; natureCode: string }[]>
      allowProcessedFood: boolean
    }>('/admin/goods/options'),
  qualificationContext: (params: { farmerId: number; goodsType: number; categoryKey: string }) =>
    get<QualificationContext>('/admin/goods/qualification-context', params),
  specTemplates: () =>
    get<{ name: string; values: string[] }[]>('/admin/goods/spec-templates'),
  /** 真实图片上传（base64 → /uploads/...），商品场景服务端限 500KB */
  uploadImage: (data?: { data?: string; ext?: string; scene?: string }) =>
    post<{ url: string }>('/admin/upload/image', data || {}),
  /** 商品视频上传（raw mp4，≤50MB） */
  uploadVideo: (file: Blob, name: string) =>
    postRaw<{ url: string; bytes: number }>('/admin/upload/goods-video', { name }, file),
}
