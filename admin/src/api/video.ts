import { get, post } from '@/utils/request'
import type { PageResult } from './types'

/**
 * 短视频内容管理（问题10、11）
 *
 * 状态机（与 docs/specs/架构方案-统一视频管线改造-v2.md 的 media_video 口径一致）：
 *   uploaded  待绑定    —— 已上传但还没绑到商品/农户
 *   queued    等待处理  —— 已进入转码队列
 *   processing 转码中
 *   ready     可发布    —— 转码完成，可以发布
 *   published 已发布
 *   failed    上传失败 / 转码失败（带 failReason，**持久记录**）
 *   disabled  已停用
 *
 * 不变式（问题11）：只有 ready/published 能做「绑定商品」「发布」；
 * failed 一律阻断后续动作，避免上传失败还挂着「待绑定」误导运营、产生脏数据。
 */

/** 服务端原始状态码 */
export type VideoRawStatus =
  | 'uploaded'
  | 'queued'
  | 'processing'
  | 'ready'
  | 'published'
  | 'failed'
  | 'disabled'

/** 失败细分：上传失败 / 转码失败 */
export type VideoFailKind = 'upload' | 'transcode' | ''

export interface VideoItem {
  videoId: number
  /** 绑定主体：goods 商品 / farmer 农户（故事视频） */
  bizType: 'goods' | 'farmer'
  bizId: number
  bizName: string
  title: string
  videoUrl: string
  coverUrl: string
  durationSec: number
  status: VideoRawStatus
  /** 服务端已算好的中文状态，前端优先用它 */
  statusText: string
  failKind: VideoFailKind
  /** 失败原因（持久记录，供运营定位） */
  failReason: string
  /** 上传进度 0-100，转码中时可读 */
  progress: number
  createTime: string
  updateTime: string
}

export interface VideoListParams {
  status?: string
  bizType?: string
  keyword?: string
  pageNum?: number
  pageSize?: number
}

export interface VideoStatusCount {
  all: number
  uploaded: number
  queued: number
  processing: number
  ready: number
  published: number
  failed: number
  disabled: number
}

export type VideoListResult = PageResult<VideoItem> & { counts: VideoStatusCount }

export const videoApi = {
  /** 列表（status=all / 关键字 / 业务类型） */
  list: (params: VideoListParams) => get<VideoListResult>('/admin/video/list', params as unknown as Record<string, unknown>),

  /**
   * 绑定商品 / 农户。
   * 服务端会拒绝 failed / uploaded 之外的状态重复绑定；失败状态直接 400，前端不许绕过。
   */
  bind: (data: { videoId: number; bizType: 'goods' | 'farmer'; bizId: number }) =>
    post<VideoItem>('/admin/video/bind', data as unknown as Record<string, unknown>),

  /** 发布（只有 ready 能发布；published 重复点会被服务端拒绝） */
  publish: (videoId: number) => post<VideoItem>('/admin/video/publish', { videoId }),

  /** 重新转码（只对 failed 有意义） */
  retry: (videoId: number) => post<VideoItem>('/admin/video/retry', { videoId }),

  /** 停用 / 启用 */
  status: (data: { videoId: number; status: 'disabled' | 'ready' }) =>
    post<VideoItem>('/admin/video/status', data as unknown as Record<string, unknown>),
}

/**
 * 状态展示元数据。
 *
 * 问题11 的核心：失败态**必须**明确渲染成「上传失败」「转码失败」，
 * 绝不能回落成「待绑定」—— 那正是用户误解的来源。
 */
export function videoStatusMeta(v: Pick<VideoItem, 'status' | 'statusText' | 'failKind'>): {
  text: string
  tone: 'g' | 'o' | 'b' | 'r' | 'n'
} {
  if (v.status === 'failed') {
    return {
      text: v.failKind === 'transcode' ? '转码失败' : '上传失败',
      tone: 'r',
    }
  }
  const map: Record<VideoRawStatus, { text: string; tone: 'g' | 'o' | 'b' | 'r' | 'n' }> = {
    uploaded: { text: '待绑定', tone: 'n' },
    queued: { text: '等待处理', tone: 'o' },
    processing: { text: '转码中', tone: 'b' },
    ready: { text: '可发布', tone: 'b' },
    published: { text: '已发布', tone: 'g' },
    failed: { text: '上传失败', tone: 'r' },
    disabled: { text: '已停用', tone: 'n' },
  }
  return map[v.status] ?? { text: v.statusText || '—', tone: 'n' }
}

/** 是否允许「绑定商品」：只有 uploaded / failed(重新绑定) 之外的正常态可绑，失败态一律阻断 */
export function canBind(v: Pick<VideoItem, 'status'>): boolean {
  return v.status === 'uploaded' || v.status === 'ready'
}

/** 是否允许「发布」：只有 ready 能发布 */
export function canPublish(v: Pick<VideoItem, 'status'>): boolean {
  return v.status === 'ready'
}

/** 是否允许「重新转码」：只对失败态有意义 */
export function canRetry(v: Pick<VideoItem, 'status'>): boolean {
  return v.status === 'failed'
}
