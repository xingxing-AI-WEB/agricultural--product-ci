import { get, post } from '@/utils/request'
import type { PageResult } from './types'

/**
 * 爱心值台账 + 兑换单（改动文档 2.10–2.12、第 8 节 O-09）
 *
 * 单位铁律：balance / amount 是「爱心值个数（整数）」，不是「分」，
 * 展示直接用数字，绝不能过 fen2yuan()（差 100 倍）。
 */

export interface LoveAccount {
  userId: number
  /** 爱心值个数（整数），不是分 */
  balance: number
  /** 仅可捐赠/公益时长的部分（每日签到积分，2026-11-02 起不可换零钱） */
  giftBalance: number
  /** 可换零钱的部分 = balance − giftBalance */
  exchangeableBalance: number
  totalIn: number
  totalOut: number
  /** 账户恒等式：balance === totalIn - totalOut */
  balanced: boolean
  createTime: string
  updateTime: string
}

export interface LoveTransaction {
  id: number
  userId: number
  type: string
  typeText: string
  /** 1 收入 / -1 支出 */
  direction: number
  directionText: string
  /**
   * 正负号（问题8）：收入 '+' / 支出 '-'，由服务端按 direction 算好下发。
   * 老接口可能缺这个字段，前端按 Number(direction) 兜底，别自己用类型名猜符号。
   */
  sign?: '+' | '-'
  /**
   * 带符号的展示串，如 '+2' / '-2'。
   * 同样是服务端算好下发，前端优先用它，缺了再自己拼 sign + amount。
   */
  amountText?: string
  /** 爱心值个数 */
  amount: number
  /** 逐笔余额（对账关键列） */
  balanceAfter: number
  baseFen: number
  baseText: string
  loveRate: number
  refNo: string
  remark: string
  createTime: string
}

export interface LoveCheck {
  accounts: number
  transactions: number
  totalBalance: number
  totalIn: number
  totalOut: number
  balanced: boolean
  mismatch: { userId: number; balance: number; giftBalance?: number; totalIn: number; totalOut: number; flowIn: number; flowOut: number; reason: string }[]
}

export interface LoveExchangeItem {
  exchangeNo: string
  userId: number
  /** 扣减的爱心值（整数个，不是分） */
  loveAmount: number
  amountFen: number
  /** 直接展示，不要自己除 100 */
  amountText: string
  /** 提交时定格的汇率（事后调汇率不动老单） */
  loveRate: number
  channel: string
  status: 0 | 1 | 2
  statusText: string
  channelNo: string
  /** 拒绝原因 —— C 端会看到这段文字，不是内部备注 */
  remark: string
  createTime: string
  updateTime: string
  auditAdminId: number
  auditAdminName: string
  auditTime: string
}

export const loveApi = {
  /** 账户列表（keyword 按 userId 模糊） */
  accounts: (params: Record<string, unknown>) => get<PageResult<LoveAccount>>('/admin/love/accounts', params),
  /** 流水列表（type: all/commission/referral/self_deduct/buy_bonus/exchange） */
  transactions: (params: Record<string, unknown>) =>
    get<PageResult<LoveTransaction>>('/admin/love/transactions', params),
  /** 余额校验：账户与流水双向对平（每日对账入口） */
  check: () => get<LoveCheck>('/admin/love/check'),
  /** 兑换单列表（后端已排好序：待打款最前，同状态按提交时间倒序，前端别再排一遍） */
  exchanges: (params: Record<string, unknown>) =>
    get<PageResult<LoveExchangeItem>>('/admin/love/exchanges', params),
  /**
   * 处理兑换单（权限 fund:love:exchange，与 view 分开）。
   * action: paid=已打款（channelNo 选填）/ reject=拒绝（remark 必填，原样给 C 端看）。
   * 只有 status=0 可处理，重复处理 40077 → 前端应刷新列表而不是重试。
   */
  handleExchange: (data: { exchangeNo: string; action: 'paid' | 'reject'; channelNo?: string; remark?: string }) =>
    post<LoveExchangeItem>('/admin/love/exchanges/handle', data),  /** 捐赠台账（F 批次，只读：20/80 拆分独立核算；捐赠不可撤回，无处理动作） */
  donations: (params: Record<string, unknown>) =>
    get<PageResult<DonationItem>>('/admin/donation/list', params),
  /** 公益时长申请列表（F 批次）：待审核排前面 */
  durations: (params: Record<string, unknown>) =>
    get<PageResult<DurationItem>>('/admin/duration/list', params),
  /**
   * 审核公益时长申请：pass=通过发放（扣爱心值 + 发编号）/ reject=拒绝（不扣）。
   * 只有 status=0 可处理，重复处理 40088 → 前端应刷新列表而不是重试。
   */
  reviewDuration: (data: { id: number; action: 'pass' | 'reject'; reviewNote?: string }) =>
    post<DurationItem>('/admin/duration/review', data),
}

/* ---------------- 爱心捐赠台账（F 批次） ---------------- */

export interface DonationItem {
  donationNo: string
  userId: number
  /** 用户昵称（运营端台账展示，取不到时为空串） */
  userName?: string
  /** 捐赠爱心值（整数个） */
  loveAmount: number
  amountFen: number
  amountText: string
  loveRate: number
  createTime: string
  /** 拆分两列仅运营端下发（C 端用户只看个数） */
  platformFen: number
  merchantFen: number
  targetFarmerId: number
}

/* ---------------- 公益时长申请（F 批次） ---------------- */

export interface DurationItem {
  id: number
  userId: number
  /** 用户昵称（运营端台账展示，取不到时为空串） */
  userName?: string
  /** 兑换爱心值（整数个，须命中档位） */
  amount: number
  /** 兑换公益时长（小时） */
  hours: number
  /** 0 待审核 / 1 已发放 / 2 已拒绝 */
  status: number
  statusText: string
  /** 发放编号（GD+日期+6位，审核通过时才生成） */
  code: string
  reviewNote: string
  reviewTime: string
  createTime: string
  /** 审核人仅运营端下发 */
  reviewAdminName: string
}
