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
  /* ---------------- 审核契约（P1 T3.4）：0 待审 / 1 通过 / 2 驳回 ---------------- */
  /** 存量行服务端兜底为 1（只对 undefined 兜底，新建行显式 0） */
  auditStatus: number
  /** 审核意见：驳回原因 / 通过备注；重新保存关键内容后会被清空 */
  auditNote: string
  auditTime: string
  auditAdminName: string
  /* ---------------- L4 受益农户（2026-12-15） ---------------- */
  /** 逗号分隔的受益农户 id 串（空 = 未设置）；也是自捐拦截的判定输入 */
  beneficiaryFarmerIds: string
  /** 受益农户视图（id + 名称 + 地区 + 残疾类别，不含联系方式） */
  beneficiaries: { farmerId: number; name: string; regionText: string; disabilityType: string }[]
}

export interface CharityProjectSummary {
  total: number
  activeCount: number
  raisedFen: number
  supporters: number
}

/* ---------------- 额度三方勾稽（P1 T3.3） ---------------- */

export interface CharityReconciliationRow {
  projectId: number
  title: string
  auditStatus: number
  status: number
  donationCount: number
  /** Σ 折算总额（分） */
  amountFen: number
  /** Σ 平台份额（分） */
  platformFen: number
  /** Σ 商家/农户份额（分） */
  merchantFen: number
  /** Σ 公益积分部分（爱心值个数，P1 新列，存量行 0） */
  welfareLove: number
  /** Σ 签到积分部分（爱心值个数） */
  giftLove: number
  /** Σ 可兑爱心值部分（爱心值个数） */
  cashLove: number
  /** welfare + gift + cash 合计（爱心值个数） */
  loveTotal: number
  /** 恒等式差值：amountFen − platformFen − merchantFen；≠0 红标 */
  diffFen: number
  balanced: boolean
}

export interface CharityReconciliation {
  list: CharityReconciliationRow[]
  total: number
  summary: {
    donationCount: number
    amountFen: number
    platformFen: number
    merchantFen: number
    loveTotal: number
    diffFen: number
    balanced: boolean
  }
  /** 公益池资金台账（platform_ledger 的 charity_pool 分录）对照：与捐赠台账是两本账，并列展示 */
  poolLedger: { count: number; inFen: number; outFen: number; lastTime: string }
}

export const charityApi = {
  projects: (params?: Record<string, unknown>) =>
    get<PageResult<CharityProjectItem>>('/admin/charity/projects', params),
  /** 全量汇总：头部 KPI 不能按当前页求和，项目超过一页会静默偏小 */
  projectSummary: () => get<CharityProjectSummary>('/admin/charity/projects/summary'),
  projectCreateSave: (data: Record<string, unknown>) =>
    post<CharityProjectItem>('/admin/charity/project/save', data),
  projectStatus: (projectId: number, status: number) =>
    post<CharityProjectItem>('/admin/charity/project/status', { projectId, status }),
  projectRecommend: (projectId: number) =>
    post<CharityProjectItem>('/admin/charity/project/recommend', { projectId }),
  /**
   * 项目审核（charity:project:audit）：approve=通过（C 端可见）/ reject=驳回（C 端不可见）。
   * 驳回必须填 note；支持改判再审（覆盖审核人/时间/意见）。
   */
  projectAudit: (data: { projectId: number; action: 'approve' | 'reject'; note?: string }) =>
    post<CharityProjectItem>('/admin/charity/project/audit', data),
  /** 额度三方勾稽：按项目汇总拆分恒等式 + 公益池台账对照（charity:content:view 即可读） */
  projectsReconciliation: () => get<CharityReconciliation>('/admin/charity/projects/reconciliation'),
}
