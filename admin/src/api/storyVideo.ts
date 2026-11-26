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
  status: 'uploaded' | 'queued' | 'processing' | 'ready' | 'published' | 'failed' | 'disabled'
  statusText: string
  /** 后端下发的徽标色调（g/o/r/b/n），前端直接用于 StatusBadge，不再自行推断 */
  statusTone?: 'g' | 'o' | 'r' | 'b' | 'n'
  /**
   * C 端可见性投影。
   * 2026-11-26（P3）起状态判定一律看 status；enabled 仅用于兼容旧数据，
   * 界面文案**不要**再用 `enabled ? '已发布' : statusText` 这种混算。
   */
  enabled: boolean
  errorMessage: string
  attemptCount: number
  uploadAdminName: string
  publishTime: number
  createTime: string
  updateTime: string
  canPublish: boolean
  /** 已发布 → 可撤回为「可发布」（2026-11-26 新增） */
  canUnpublish?: boolean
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
  /**
   * 状态动作。2026-11-26（P3）新增 unpublish：
   * published → ready（下线但保留成品，可再次发布），与 disable 的「停用」语义区分。
   */
  action: (storyVideoId: number, action: 'retry' | 'publish' | 'unpublish' | 'disable' | 'remove') =>
    post<StoryVideoItem>('/admin/story-videos/action', { storyVideoId, action }),
}
