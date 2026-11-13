import { get, post } from '@/utils/request'
import type { PageResult } from './types'

/**
 * 内容与荣誉（E 批次，2026-10-28）：曝光位管理 + 招商线索池
 *
 * 业务闭环：曝光位招募卡 → 供货人填表单 → 线索池跟进 → 已入驻走农户认证。
 */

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

export interface ExposureOrderItem {
  id: number
  orderNo: string
  farmerId: number
  shopName: string
  cycle: string
  cycleText: string
  weight: number
  amountFen: number
  amountText: string
  status: number
  statusText: string
  loveCost: number
  lovePaidWelfare: number
  lovePaidCash: number
  startText: string
  endText: string
  payTimeText: string
  cancelNote: string
  viewCount: number
  clickCount: number
  ctr: number | null
}

export const exposureApi = {
  orders: (params: Record<string, unknown>) =>
    get<PageResult<ExposureOrderItem>>('/admin/exposure-order/list', params),
  cancelOrder: (data: { id: number; note: string }) =>
    post<ExposureOrderItem>('/admin/exposure-order/cancel', data),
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

/* ---------------- 拍摄任务流（F 批次） ---------------- */

export interface ShootTaskItem {
  id: number
  farmerId: number
  goodsId: number
  /** 1 商品图 / 2 故事视频 / 3 布景 */
  type: number
  title: string
  note: string
  assignee: string
  dueDate: string
  /** 0 待拍摄 / 1 已回传 / 2 已采用（终态）/ 3 已作废 */
  status: number
  resultNote: string
  resultTime: string
  createTime: string
  updateTime: string
}

export const shootApi = {
  list: (params: Record<string, unknown>) => get<PageResult<ShootTaskItem>>('/admin/shoot/list', params),
  /** 新建不传 id；编辑未传字段保留旧值（后端按 prev 回退） */
  save: (data: Record<string, unknown>) => post<ShootTaskItem>('/admin/shoot/save', data),
  /**
   * 状态流转唯一入口：0→1→2 正向，0/1→3 作废。
   * 越级 / 终态再改 40082 → 刷新列表不要重试。
   */
  status: (data: { id: number; status: number; resultNote?: string }) =>
    post<ShootTaskItem>('/admin/shoot/status', data),
  /** 已采用的任务禁删（素材台账）；其余可删 */
  remove: (id: number) => post<{ ok: boolean }>('/admin/shoot/remove', { id }),
}

/* ---------------- 捐赠证书（F 批次，2026-11-02 收口为捐赠场景） ---------------- */

export interface CertItem {
  id: number
  /** 编号 CERT-YYYY-XXXX，全局唯一，作废不回收 */
  certNo: string
  /** 持有人账号（0=无账号的持有人） */
  userId: number
  holderName: string
  /** 恒为 1 捐赠证书（其余类型已下线） */
  type: number
  typeText: string
  /** 业务单号（捐赠编号，幂等键） */
  refNo: string
  title: string
  issueTime: string
  /** 1 有效 / 0 已作废 */
  status: number
  statusText: string
  /** 捐赠金额（元，两位小数；无关联捐赠单时为空） */
  amountText: string
  /** 全平台「第 N 位爱心伙伴」 */
  partnerSeq: number | null
  targetFarmerId: number
  targetName: string
  copy: string
  brand: { name: string; logo: string; slogan: string }
  template: { header: string; footer: string; issuer: string; bgImage: string }
  revokeNote: string
}

export const certApi = {
  list: (params: Record<string, unknown>) => get<PageResult<CertItem>>('/admin/cert/list', params),
  /**
   * 补发捐赠证书（正常由捐赠流程自动发；同 refNo 重复提交幂等返回已有证书）。
   * 只接受 type=1；userId 可为 0（无账号持有人，holderName 必填）。
   */
  /**
   * 补发证书。幂等键 = refNo（捐赠编号）：同号重放不会重复发证，
   * 服务端回 created=false 并返回已有证书 —— 前端据此区分「新发」与「已存在」，不能都提示「已补发」。
   */
  issue: (data: { type?: number; refNo: string; userId?: number; holderName?: string; title?: string }) =>
    post<CertItem & { created?: boolean }>('/admin/cert/issue', data),
  /** 作废：只改状态不删记录、不回收编号；重复作废 40089 */
  revoke: (data: { id: number; revokeNote?: string }) => post<CertItem>('/admin/cert/revoke', data),
}
