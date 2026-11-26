import { get, post } from '@/utils/request'
import type { MerchantAccountView, PageResult } from './types'

export interface FarmerListItem {
  id: number
  name: string
  /** 认领商家的小程序 userId（0=未认领，二期入驻码机制） */
  userId?: number
  region: string
  disabilityType: string
  disabilityLevel?: number
  disabilityText?: string
  /** 经营类型已删除；字段保留空串兼容旧接口 */
  manageType?: string
  goodsCount: number
  incomeFen: number
  certStatus: number
  submitTime: string
  auditTime: string
  auditReason: string
  /** 实际存在的材料类型（id_card_front / id_card_back / ...）；空数组=没有可查看材料 */
  materialTypes?: string[]
  /** 绑定该农户的小程序 userId：>0 表示这个微信号已经认领了这家农户 */
  boundUserId?: number
  /** 是否已有门店。已认证但无门店 = 异常态，C 端会显示「商家资料待确认」 */
  hasShop?: boolean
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
  materialTypes: string[]
  /** 加工食品资质存档（含入驻材料转档与商家商品页上传，证件号已脱敏） */
  qualifications: {
    qualificationId: number
    typeCode: string
    typeLabel: string
    certificateNo: string
    issuer: string
    validFrom: string
    validTo: string
    status: 'pending' | 'approved' | 'rejected' | 'expired'
    statusText: string
    fileName: string
    /** 原图地址：仅 farmer:material:view 账号下发，否则为空 */
    fileUrl: string
    /** 无材料查看权限时为 true（fileUrl 已被服务端隐去） */
    fileUrlHidden?: boolean
    source: string
    createTime: string
  }[]
  goods: { id: number; name: string; priceFen: number; stock: number; status: number }[]
  incomeList: {
    orderNo: string
    date: string
    incomeFen: number
    entryType: string
    settleStatus: number
    settleStatusText: string
  }[]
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
  material: (farmerId: number, type: string, silent = false) =>
    get<{ type: string; name: string; url: string }>('/admin/farmer/material', { farmerId, type }, silent),
  /** 加工食品资质原图：点开时服务端落材料访问日志 */
  qualificationMaterial: (qualificationId: number) =>
    get<{ type: string; name: string; url: string }>('/admin/farmer/qualification/material', { qualificationId }),
  /** 加工食品资质复核（result: 1 通过 / 2 驳回），通过后商品才可上架 */
  auditQualification: (data: { qualificationId: number; result: 1 | 2; reason?: string }) =>
    post<FarmerDetail['qualifications'][number]>('/admin/farmer/qualification/audit', data),
  exportList: () => get<ExportPayload>('/admin/farmer/export'),
  /** 拉当前故事文案（详情接口不返回 story，编辑弹窗单独取） */
  getStory: (farmerId: number) => get<{ farmerId: number; story: string }>('/admin/farmer/story', { farmerId }),
  /** 代编辑故事文案（F 批次代发布）：写入 farmers.story，C 端故事流直接消费 */
  saveStory: (data: { farmerId: number; story: string }) =>
    post<{ farmerId: number; story: string }>('/admin/farmer/story', data),
  /** 代建商家档案（二期）：返回 6 位入驻码供商家小程序输码认领，同时开通后台工号 */
  create: (data: { name: string; contactName: string; phone: string; regionText?: string; disabilityType?: string; disabilityLevel?: number; story?: string }) =>
    post<{ farmerId: number; name: string; enrollCode: string; shopId?: number; merchantAccount: MerchantAccountView }>(
      '/admin/farmer/create', data),
  /** 重置入驻码（clearOwner=1 同时解绑原认领人） */
  enrollReset: (data: { farmerId: number; clearOwner?: number }) =>
    post<{ farmerId: number; enrollCode: string; unbound: boolean }>('/admin/farmer/enroll-reset', data),
}

/* ---------------- 故事视频 ---------------- */

/*
 * 2026-11-26（待办 ②）：已移除 farmerVideoApi（upload + save）。
 *
 * 原因：它指向旧链路 `POST /admin/upload/video` + `POST /admin/farmer/video`，
 * 直接把地址写进 farmers.video_url，绕开转码队列与状态机——是「状态不一致」的
 * 剩余来源。且经全量检索，该 API 定义后**无任何调用方**（故事视频早已统一走
 * `api/storyVideo.ts`），属于死代码。
 *
 * 后端两个旧接口仍保留（旧脚本/未升级客户端还在调），但内部已收敛到
 * story_videos：写 farmers 投影的同时会创建/复用一条 story_videos 记录，
 * 不再产生「只有 farmers 有、story_videos 没有」的孤儿视频。
 * 前端不应再新增对旧接口的调用；新代码一律走 storyVideoApi。
 */
