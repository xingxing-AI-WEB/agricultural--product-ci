import { get, post } from '@/utils/request'
import type { PageResult } from './types'

export interface BannerItem {
  id: number
  title: string
  image: string
  position: string
  linkType: string
  linkValue: string
  status: 0 | 1
  impressions: number
  clickCount: number
  ctr: number
  sort: number
  startTime: string
  endTime: string
}

export interface ContentItem {
  id: number
  title: string
  contentType: string
  coverImage: string
  body: string
  farmerId: number | null
  readCount: number
  status: number
  auditStatus: number
  auditBy: string
  auditTime: string
  publishTime: string
  submitBy: string
  createTime: string
}

export interface CharitySummary {
  visitTotal: number
  visitDelta: number
  orderCount: number
  avgAmountFen: number
  goodsCount: number
  handmadeCount: number
}

export const charityApi = {
  summary: () => get<CharitySummary>('/admin/charity/summary'),
  bannerList: () => get<PageResult<BannerItem>>('/admin/charity/banner/list'),
  bannerSave: (data: Record<string, unknown>) => post<BannerItem>('/admin/charity/banner/save', data),
  bannerStatus: (bannerId: number, status: number) =>
    post<BannerItem>('/admin/charity/banner/status', { bannerId, status }),
  contentList: (params: Record<string, unknown>) =>
    get<PageResult<ContentItem>>('/admin/charity/content/list', params),
  contentSave: (data: Record<string, unknown>) => post<ContentItem>('/admin/charity/content/save', data),
  contentAudit: (data: { contentId: number; result: 1 | 2; reason: string }) =>
    post<ContentItem>('/admin/charity/content/audit', data as unknown as Record<string, unknown>),
  contentPublish: (contentId: number, status: number) =>
    post<ContentItem>('/admin/charity/content/publish', { contentId, status }),
}
