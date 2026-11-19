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

/** 商品多媒体（图片/视频统一轮播） */
export interface GoodsMediaItem {
  id: number
  type: 'image' | 'video'
  role: 'cover' | 'gallery' | 'product_video'
  url: string
  posterUrl: string
  thumbnailUrl?: string
  durationMs?: number
  sort?: number
  /** uploaded/queued/processing/ready/failed */
  status?: string
  statusText?: string
  errorMessage?: string
}

export interface GoodsDetail extends GoodsListItem {
  skus: SkuItem[]
  swiper: string[]
  description: string
  specs: string[]
  primaryVideoId?: number
  media?: GoodsMediaItem[]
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

export interface BannedWordItem {
  id: number
  word: string
  category: string
  level: 'block' | 'warn'
  enabled: number
  createTime: string
  updateTime: string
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
  /**
   * 商品视频上传（raw mp4，受服务端 XZ_MAX_VIDEO_UPLOAD_MB 限制，默认 96MB）
   * 上传即建媒体草稿行并异步转码，返回 mediaId；转码完成前不会出现在买家端
   */
  uploadVideo: (file: Blob, name: string, goodsId?: number) =>
    postRaw<{ id: number; mediaId: number; url: string; status: string; statusText: string; bytes: number }>(
      '/admin/upload/goods-video',
      // postRaw 自己拼 query，goodsId 必须放进 params，不能拼在 url 上
      { name, ...(goodsId ? { goodsId } : {}) },
      file,
    ),
  /** 转码状态轮询：运营端上传后每 3 秒拉一次 */
  mediaStatus: (ids: number[]) =>
    get<(GoodsMediaItem & { missing?: boolean })[]>('/admin/goods/media-status', { ids: ids.join(',') }),
  /** 重新转码（失败/中断的视频，原始素材仍在时可用） */
  retranscodeMedia: (mediaId: number) =>
    post<GoodsMediaItem>('/admin/goods/media-retranscode', { mediaId }),
  /** 删除草稿媒体（还没保存到商品上的上传物） */
  deleteMedia: (mediaId: number) => post<{ ok: boolean }>('/admin/goods/media-delete', { mediaId }),
  /** 违禁词库：列表 / 新增 / 修改 / 删除 */
  bannedWords: (params: Record<string, unknown>) =>
    get<PageResult<BannedWordItem>>('/admin/goods/banned-words', params),
  saveBannedWord: (data: Partial<BannedWordItem> & { word: string }) =>
    post<BannedWordItem>('/admin/goods/banned-word/save', data),
  deleteBannedWord: (id: number) =>
    post<{ ok: boolean; id: number }>('/admin/goods/banned-word/delete', { id }),
}
