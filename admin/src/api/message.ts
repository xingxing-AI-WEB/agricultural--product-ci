import { get, post } from '@/utils/request'
import type { PageResult } from './types'

export interface MessageItem {
  id: number
  type: 'cert' | 'order' | 'fund' | 'goods' | 'lead' | 'content'
  title: string
  content: string
  link: string
  readFlag: boolean
  createTime: string
}

export const messageApi = {
  list: (params: Record<string, unknown>) => get<PageResult<MessageItem>>('/admin/message/list', params),
  unreadCount: () => get<{ count: number }>('/admin/message/unread-count', undefined, true),
  read: (ids: number[] = []) => post<boolean>('/admin/message/read', { ids }),
}
