import { get, post } from '@/utils/request'
import type { PageResult } from './types'

/**
 * 内容与荣誉（E 批次，2026-10-28）：曝光位管理 + 招商线索池
 *
 * 业务闭环：曝光位招募卡 → 供货人填表单 → 线索池跟进 → 已入驻走农户认证。
 */

/** 曝光位（运营卡） */
export interface ExposureItem {
  id: number
  title: string
  image: string
  /** goods 商品详情 / form 供货表单 / none 纯展示 */
  linkType: string
  linkValue: string
  /** 展示顺序（小在前），故事流每隔 3 张故事卡插一张 */
  sort: number
  enabled: boolean
  /** 生效时段（毫秒，0=不限） */
  startAt: number
  endAt: number
  /** feed 下发即计一次曝光 */
  viewCount: number
  clickCount: number
  createTime: string
  updateTime: string
}

/** 招商线索 */
export interface LeadItem {
  id: number
  name: string
  phone: string
  region: string
  category: string
  scale: string
  note: string
  /** 0 待跟进 / 1 已联系 / 2 已入驻 / 3 无效（终态） */
  status: number
  followNote: string
  followTime: string
  followAdminName: string
  fromUserId: number
  createTime: string
  updateTime: string
}

export const exposureApi = {
  list: () => get<{ list: ExposureItem[]; total: number }>('/admin/exposure/list'),
  /** 保存（新增不传 id；编辑未传字段保留旧值——后端按 prev 回退） */
  save: (data: Record<string, unknown>) => post<ExposureItem>('/admin/exposure/save', data),
  toggle: (id: number) => post<ExposureItem>('/admin/exposure/toggle', { id }),
  remove: (id: number) => post<{ ok: boolean }>('/admin/exposure/remove', { id }),
}

export const leadApi = {
  list: (params: Record<string, unknown>) => get<PageResult<LeadItem>>('/admin/lead/list', params),
  /**
   * 跟进：status 0 待跟进 / 1 已联系 / 2 已入驻 / 3 无效。
   * 2/3 为终态，再跟进 40081 → 刷新列表不要重试。
   */
  follow: (data: { id: number; status: number; followNote: string }) =>
    post<LeadItem>('/admin/lead/follow', data),
}
