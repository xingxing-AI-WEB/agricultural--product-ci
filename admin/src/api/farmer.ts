import { get, post, postRaw } from '@/utils/request'
import { uploadVideoChunked } from '@/utils/uploadChunk'
import type { MerchantAccountView, PageResult } from './types'

export interface FarmerListItem {
  id: number
  name: string
  /** 认领商家的小程序 userId（0=未认领，二期入驻码机制） */
  userId?: number
  region: string
  disabilityType: string
  manageType: string
  goodsCount: number
  incomeFen: number
  certStatus: number
  submitTime: string
  auditTime: string
  auditReason: string
}

export interface FarmerSummary {
  total: number
  villageCount: number
  certified: number
  certRate: number
  incomeTotalFen: number
  avgIncomeFen: number
  pending: number
}

export interface FarmerDetail extends FarmerListItem {
  phone: string
  materialDeleted: boolean
  materialCount: number
  goods: { id: number; name: string; priceFen: number; stock: number; status: number }[]
  incomeList: { orderNo: string; date: string; incomeFen: number }[]
}

export interface ExportPayload {
  filename: string
  header: string[]
  rows: (string | number)[][]
}

export const farmerApi = {
  list: (params: Record<string, unknown>) => get<PageResult<FarmerListItem>>('/admin/farmer/list', params),
  summary: () => get<FarmerSummary>('/admin/farmer/summary'),
  detail: (farmerId: number) => get<FarmerDetail>('/admin/farmer/detail', { farmerId }),
  /** 认证审核（result: 1 通过 / 2 驳回）。通过时服务端同步开通商家后台账号 */
  audit: (data: { farmerId: number; result: 1 | 2; reason: string }) =>
    post<{ farmerId: number; certStatus: number; merchantAccount: MerchantAccountView | null }>(
      '/admin/farmer/audit', data as unknown as Record<string, unknown>),
  material: (farmerId: number, type: string) =>
    get<{ type: string; name: string; url: string }>('/admin/farmer/material', { farmerId, type }),
  exportList: () => get<ExportPayload>('/admin/farmer/export'),
  /** 拉当前故事文案（详情接口不返回 story，编辑弹窗单独取） */
  getStory: (farmerId: number) => get<{ farmerId: number; story: string }>('/admin/farmer/story', { farmerId }),
  /** 代编辑故事文案（F 批次代发布）：写入 farmers.story，C 端故事流直接消费 */
  saveStory: (data: { farmerId: number; story: string }) =>
    post<{ farmerId: number; story: string }>('/admin/farmer/story', data),
  /** 代建商家档案（二期）：返回 6 位入驻码供商家小程序输码认领，同时开通后台工号 */
  create: (data: { name: string; contactName: string; phone: string; regionText?: string; disabilityType?: string; story?: string }) =>
    post<{ farmerId: number; name: string; enrollCode: string; merchantAccount: MerchantAccountView }>(
      '/admin/farmer/create', data),
  /** 重置入驻码（clearOwner=1 同时解绑原认领人） */
  enrollReset: (data: { farmerId: number; clearOwner?: number }) =>
    post<{ farmerId: number; enrollCode: string; unbound: boolean }>('/admin/farmer/enroll-reset', data),
}

/* ---------------- 故事视频（C 端故事流 videoUrl 通道） ---------------- */

export interface FarmerVideoConfig {
  farmerId: number
  /** /uploads/xxx.mp4，相对路径，各端自行拼域名 */
  videoUrl: string
  /** 可空：留空回落到首个在售商品主图 */
  videoPoster: string
  videoDurationSec: number
}

export const farmerVideoApi = {
  /**
   * raw 直传 mp4（服务端仅收 mp4、上限 120MB），返回 /uploads/xxx.mp4。
   * opts：onProgress 上传进度透传 / signal 取消上传（中断不算失败）。
   */
  upload: (
    name: string,
    file: File,
    opts?: { onProgress?: (pct: number, loaded: number, total: number) => void; signal?: AbortSignal },
  ) =>
    postRaw<{ url: string; bytes: number }>('/admin/upload/video', { name }, file, {
      onProgress: opts?.onProgress,
      signal: opts?.signal,
      // 120MB 在慢网 120s 必然误杀：给到 5 分钟，配合进度条 + 可取消 + 失败自动重试
      timeoutMs: 300000,
    }),
  /** 把上传好的视频挂到农户，小程序首页故事流即时生效 */
  /**
   * 分片上传（断点续传）：120MB 大文件走这条，失败只重传缺的片。
   * 对应服务端 `server/src/uploadChunked.js`，见 `utils/uploadChunk.ts`。
   * 小文件/老链路仍可用上面的 `upload` 整块直传，两条路径最终 URL 口径一致。
   */
  uploadChunked: (opts: {
    name: string
    file: Blob
    onProgress?: (pct: number, loaded: number, total: number) => void
    signal?: AbortSignal
    uploadId?: string
  }) => uploadVideoChunked(opts),

  save: (data: FarmerVideoConfig) =>
    post<FarmerVideoConfig>('/admin/farmer/video', data as unknown as Record<string, unknown>),
}
