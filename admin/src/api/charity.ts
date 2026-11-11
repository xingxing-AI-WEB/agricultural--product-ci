import { get, post } from '@/utils/request'
import type { PageResult } from './types'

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
  projects: (params?: Record<string, unknown>) =>
    get<PageResult<CharityProjectItem>>('/admin/charity/projects', params),
  projectCreateSave: (data: Record<string, unknown>) =>
    post<CharityProjectItem>('/admin/charity/project/save', data),
  projectStatus: (projectId: number, status: number) =>
    post<CharityProjectItem>('/admin/charity/project/status', { projectId, status }),
  projectRecommend: (projectId: number) =>
    post<CharityProjectItem>('/admin/charity/project/recommend', { projectId }),
}
