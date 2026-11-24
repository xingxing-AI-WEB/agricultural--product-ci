import { get, post, postRaw } from '@/utils/request'
import type { PageResult } from './types'

export interface StoryVideoItem {
  storyVideoId: number
  farmerId: number
  shopId: number
  goodsId: number
  primaryGoodsId: number
  scopeType: string
  displayName: string
  title: string
  description: string
  farmerName: string
  merchantContactName: string
  productName: string
  relatedGoods: {
    goodsId: number
    name: string
    status: number
    mainImage: string
    priceFen: number
  }[]
  region: string
  videoUrl: string
  posterUrl: string
  durationSec: number
  width: number
  height: number
  status: 'uploaded' | 'queued' | 'processing' | 'ready' | 'failed' | 'disabled'
  statusText: string
  enabled: boolean
  errorMessage: string
  attemptCount: number
  uploadAdminName: string
  publishTime: number
  createTime: string
  updateTime: string
  canPublish: boolean
  canRetry: boolean
  canDisable: boolean
}

export interface StoryVideoOption {
  farmerId: number
  name: string
  contactName: string
  regionText: string
  goods: {
    goodsId: number
    name: string
    status: number
    defaultDisplayName: string
  }[]
}

export const storyVideoApi = {
  options: () => get<{
    farmers: StoryVideoOption[]
    maxDurationSec: number
    maxVideoMB: number
    maxVideoBytes: number
  }>('/admin/story-videos/options'),
  /** silent=true 用于后台轮询：失败由页面统一提示，不再每条弹 toast */
  list: (params: Record<string, unknown>, silent = false) =>
    get<PageResult<StoryVideoItem>>('/admin/story-videos/list', params, silent),
  detail: (storyVideoId: number) =>
    get<StoryVideoItem>('/admin/story-videos/detail', { storyVideoId }),
  upload: (name: string, file: Blob) =>
    postRaw<{ storyVideoId: number; status: string; sourceUrl: string }>(
      '/admin/story-videos/upload',
      { name },
      file,
    ),
  save: (data: {
    storyVideoId: number
    farmerId: number
    goodsIds: number[]
    primaryGoodsId?: number
    scopeType?: string
    displayName: string
    title?: string
    description?: string
    sort?: number
  }) => post<StoryVideoItem>('/admin/story-videos/save', data),
  action: (storyVideoId: number, action: 'retry' | 'publish' | 'disable' | 'remove') =>
    post<StoryVideoItem>('/admin/story-videos/action', { storyVideoId, action }),
}
