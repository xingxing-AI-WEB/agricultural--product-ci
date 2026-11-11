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

export interface CharityProjectItem {
  projectId: number
  title: string
  subTitle: string
  cover: string
  intro: string
  goalFen: number
  outcomes: { id: number; text: string; costFen: number; time: string }[]
  updates: { date: string; title: string; text: string }[]
  status: number
  recommended: boolean
  sort: number
  startTime: string
  endTime: string
  raisedFen: number
  supporters: number
  progress: number
  updateTime?: string
}

export const charityApi = {
  summary: () => get<CharitySummary>('/admin/charity/summary'),
  project: () => get<CharityProjectItem>('/admin/charity/project'),
  projects: (params?: Record<string, unknown>) =>
    get<PageResult<CharityProjectItem>>('/admin/charity/projects', params),
  projectSave: (data: Record<string, unknown>) =>
    post<CharityProjectItem>('/admin/charity/project', data),
  projectCreateSave: (data: Record<string, unknown>) =>
    post<CharityProjectItem>('/admin/charity/project/save', data),
  projectStatus: (projectId: number, status: number) =>
    post<CharityProjectItem>('/admin/charity/project/status', { projectId, status }),
  projectRecommend: (projectId: number) =>
    post<CharityProjectItem>('/admin/charity/project/recommend', { projectId }),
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
