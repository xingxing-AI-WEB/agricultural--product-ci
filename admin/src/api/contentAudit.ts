import { get, post } from '@/utils/request'

/**
 * 内容审核（设计稿 A40）
 *
 * 聚合扫描商品名称/简介、故事视频标题、买家评价里的违禁词命中记录。
 * 服务端只读扫描 + 写操作日志，不直接改被审内容的业务状态
 * （下架/整改仍走商品、视频各自的业务接口，避免这里成为绕过状态机的后门）。
 */

export interface ContentAuditRow {
  source: string         // 商品简介 / 商品名称 / 故事视频标题 / 买家评价
  module: string         // 业务模块
  id: number | string
  title: string          // 命中片段（带…省略）
  sub: string            // 副行，如「商品 #1286 高山土蜂蜜」
  text: string           // 原文（用于展开/复核）
  hitWords: string[]
  level: 'block' | 'warn'
  submitter: string
  time: string
}

export interface ContentAuditSummary {
  total: number
  blocked: number
  warned: number
}

export const contentAuditApi = {
  list: (params: {
    level?: string
    source?: string
    keyword?: string
    pageNum?: number
    pageSize?: number
  }) =>
    get<{
      list: ContentAuditRow[]
      total: number
      pageNum: number
      pageSize: number
      summary: ContentAuditSummary
    }>('/admin/content/audit/list', params),

  /** 处置：block=拦截下架 / pass=放行 / reject=驳回整改（拦截与驳回必须填原因） */
  handle: (data: {
    action: 'block' | 'pass' | 'reject'
    id?: number | string
    source?: string
    sub?: string
    title?: string
    level?: string
    hitWords?: string[]
    note?: string
  }) => post<{ ok: boolean }>('/admin/content/audit/handle', data),
}
