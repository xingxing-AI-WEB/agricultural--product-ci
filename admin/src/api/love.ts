import { get, post } from '@/utils/request'
import type { PageResult } from './types'

/**
 * 爱心值台账 + 兑换单（改动文档 2.10–2.12、第 8 节 O-09）
 *
 * 单位铁律：balance / amount 是「爱心值个数（最多两位小数）」，不是「分」，
 * 展示直接用数字，绝不能过 fen2yuan()（差 100 倍）。
 */

export interface LoveUserBrief {
  userId: number
  nickname: string
  avatar: string
  roleTag?: string
  createTime?: string
}

export interface LoveAccount {
  userId: number
  /** 小程序昵称：运营靠它把用户和订单/捐赠对上 */
  nickname?: string
  avatar?: string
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
  nickname?: string
  avatar?: string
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
  /**
   * 收款账户（2026-11-13 新增，换零钱的打款前提）
   *
   * 列表接口返回的 payeeAccount 是脱敏后的（脱敏在服务端做，前端不要自己拼），
   * 完整账号只在打款详情接口（超管 + fund:love:exchange）里下发。
   */
  payeeType?: 'wechat' | 'bank' | ''
  payeeTypeText?: string
  payeeName?: string
  payeeAccount?: string
  /** 账号后四位，脱敏展示时用它提示「尾号」 */
  payeeAccountTail?: string
  payeePhone?: string
  /** 存量单（改造前提交）没有收款账户，打不出去，需补录 */
  payeeMissing?: boolean
  /** 打款凭证（运营端可见，确认打款时必填） */
  voucherUrl: string
  /** 拒绝原因 —— C 端会看到这段文字，不是内部备注 */
  remark: string
  createTime: string
  updateTime: string
  auditAdminId: number
  auditAdminName: string
  auditTime: string
}

export const loveApi = {
  /** 账户列表（keyword 支持用户 ID / 昵称） */
  accounts: (params: Record<string, unknown>) => get<PageResult<LoveAccount>>('/admin/love/accounts', params),
  /** 用户检索：发放爱心值选人（只回 ID / 昵称 / 头像） */
  users: (params: Record<string, unknown>) => get<PageResult<LoveUserBrief>>('/admin/love/users', params),
  /** 流水列表（type: all/commission/referral/self_deduct/buy_bonus/exchange） */
  transactions: (params: Record<string, unknown>) =>
    get<PageResult<LoveTransaction>>('/admin/love/transactions', params),
  /** 余额校验：账户与流水双向对平（每日对账入口） */
  check: () => get<LoveCheck>('/admin/love/check'),
  /**
   * 手动发放爱心值（仅超管；只增不减，必须填写原因）。
   * requestNo 由前端在打开弹窗时生成并跨重试复用，服务端据此去重，避免超时重试重复发钱。
   */
  grant: (data: { userId: number; amount: number; reason: string; requestNo?: string }) =>
    post<{ userId: number; nickname: string; amount: number; balance: number; txId: number; createTime: string }>(
      '/admin/love/grant', data),
  /** 兑换单列表（后端已排好序：待打款最前，同状态按提交时间倒序，前端别再排一遍） */
  exchanges: (params: Record<string, unknown>) =>
    get<PageResult<LoveExchangeItem>>('/admin/love/exchanges', params),
  /**
   * 兑换单打款详情：返回**完整**收款账号
   *
   * 列表里的账号是脱敏的，打款时必须拿全量照着转账，所以单独一个接口。
   * 服务端限定 fund:love:exchange + 超管，并写一条「查看收款账户」操作日志。
   */
  exchangeDetail: (exchangeNo: string) =>
    get<LoveExchangeItem>('/admin/love/exchanges/detail', { exchangeNo }),
  /**
   * 补录收款账户（存量单专用）
   *
   * 2026-11-13 之前提交的兑换单没有收款账户，只能由超管按用户提供的信息补录后才能打款。
   * 只有待打款的单允许补录。
   */
  backfillPayee: (data: { exchangeNo: string; payeeType: 'wechat' | 'bank'; payeeName: string; payeeAccount: string; payeePhone?: string }) =>
    post<LoveExchangeItem>('/admin/love/exchanges/payee', data),
  /**
   * 处理兑换单（权限 fund:love:exchange，与 view 分开）。
   * action: paid=已打款（channelNo 选填）/ reject=拒绝（remark 必填，原样给 C 端看）。
   * 只有 status=0 可处理，重复处理 40077 → 前端应刷新列表而不是重试。
   */
  handleExchange: (data: { exchangeNo: string; action: 'paid' | 'reject'; channelNo?: string; voucherUrl?: string; remark?: string }) =>
    post<LoveExchangeItem>('/admin/love/exchanges/handle', data),  /** 捐赠台账（F 批次，只读：20/80 拆分独立核算；捐赠不可撤回，无处理动作） */
  donations: (params: Record<string, unknown>) =>
    get<PageResult<DonationItem>>('/admin/donation/list', params),
  /** 公益时长台账：历史待审核单排前面（新口径下不再产生兑换申请） */
  durations: (params: Record<string, unknown>) =>
    get<PageResult<DurationItem>>('/admin/duration/list', params),
  /**
   * 审核历史爱心值兑换单：pass=通过发放（扣爱心值 + 发编号）/ reject=拒绝（不扣）。
   * 只有 status=0 可处理，重复处理 40088 → 前端应刷新列表而不是重试。
   */
  reviewDuration: (data: { id: number; action: 'pass' | 'reject'; reviewNote?: string }) =>
    post<DurationItem>('/admin/duration/review', data),
  /**
   * 运营端发放公益时长：只增不减，必须填写原因。
   * requestNo 同爱心值发放，用于网络重试幂等。
   */
  grantDuration: (data: { userId: number; hours: number; reason: string; requestNo?: string }) =>
    post<DurationItem & { balance: number; nickname: string; duplicated?: boolean }>('/admin/duration/grant', data),
  /* ---------------- 风控复核 + 退款回滚（P1） ---------------- */
  /** 自捐拦截事件列表（fund:risk:view）；rule/userId/status 筛选，服务端分页 */
  riskEvents: (params: Record<string, unknown>) =>
    get<PageResult<RiskEventItem>>('/admin/risk/events', params),
  /**
   * 复核风控事件（fund:risk:dispose）：confirmed=确认违规 / dismissed=误报放行。
   * 同方向重复提交返回 duplicated=true（幂等成功）；反方向改判 40908，前端提示刷新。
   */
  reviewRiskEvent: (data: { id: number; action: 'confirmed' | 'dismissed'; note?: string }) =>
    post<RiskEventItem>('/admin/risk/event/review', data),
  /** 退款回滚审计：refund_reverse 流水（分页）+ 透支户清单 + 汇总 */
  refundAudit: (params?: Record<string, unknown>) => get<RefundAuditResult>('/admin/love/refund-audit', params),
  /**
   * 登记透支追偿（fund:risk:dispose + 超管）。
   * requestId 由前端打开弹窗时生成并跨重试复用（幂等键）；
   * 仅透支户可登记，非透支户 40099。
   */
  overdraftRecovery: (data: { userId: number; note: string; requestId: string }) =>
    post<OverdraftRecoveryResult>('/admin/love/overdraft/recovery', data),
}

/* ---------------- 爱心捐赠台账（F 批次） ---------------- */

export interface DonationItem {
  donationNo: string
  userId: number
  /** 用户昵称（运营端台账展示，取不到时为空串） */
  userName?: string
  /** 捐赠爱心值（整数个） */
  loveAmount: number
  /** 来源拆分：签到积分 / 可兑爱心值 */
  giftLove?: number
  cashLove?: number
  amountFen: number
  amountText: string
  loveRate: number
  createTime: string
  /** 拆分两列仅运营端下发（C 端用户只看个数） */
  platformFen: number
  merchantFen: number
  merchantGiftFen?: number
  merchantCashFen?: number
  targetFarmerId: number
}

/* ---------------- 公益时长台账（2026-11-12：购物自动发放 + 运营发放） ---------------- */

export interface DurationItem {
  id: number
  userId: number
  /** 用户昵称（运营端台账展示，取不到时为空串） */
  userName?: string
  /** 历史爱心值兑换消耗（新记录恒 0） */
  amount: number
  /** 公益时长（小时，正数；方向看 direction） */
  hours: number
  /** 带方向的变动小时数：入账为正、出账为负 */
  signedHours: number
  /** order 购物 / admin_grant 运营发放 / order_refund 退款收回 / love_exchange 历史兑换 / service 服务兑换 */
  source: string
  sourceText: string
  /** 1 入账 / -1 出账 */
  direction: number
  directionText: string
  /** 0 待审核 / 1 已发放 / 2 已拒绝 */
  status: number
  statusText: string
  /** 发放编号（GD+日期+6位） */
  code: string
  /** 关联单号（订单号 / 发放编号） */
  refNo: string
  /** 备注：购物金额 / 发放原因 / 退款收回 */
  remark: string
  reviewNote: string
  reviewTime: string
  createTime: string
  /** 审核人仅运营端下发 */
  reviewAdminName: string
}

/* ---------------- 风控复核（P1 T3.2：自捐拦截事件） ---------------- */

export interface RiskEventItem {
  id: number
  type: string
  /** 命中规则：SELF_DONATION_DIRECT / SELF_DONATION_DELEGATE / SELF_DONATION_SHOP_OWNER */
  rule: string
  userId: number
  /** 小程序昵称（服务端补全，取不到为空串 → 前端显示 ID） */
  userNickname: string
  targetFarmerId: number
  targetFarmerName: string
  targetProjectId: number
  targetProjectTitle: string
  /** 尝试捐赠的爱心值个数（拦截发生在金额校验前，多数为 0 = 未知） */
  amount: number
  blocked: boolean
  /** 0 待复核 / 1 确认违规 / 2 误报放行 */
  status: number
  statusText: string
  reviewNote: string
  reviewAdminId: number
  reviewAdminName: string
  reviewTime: string
  createTime: string
  /** 同方向重复复核时服务端返回 true（幂等重试，前端提示「已复核过」而非报错） */
  duplicated?: boolean
}

/* ---------------- 退款回滚审计 + 透支追偿（P1 T3.5） ---------------- */

export interface RefundReverseItem {
  id: number
  userId: number
  nickname: string
  typeText: string
  direction: number
  /** 回收的爱心值个数（正数，方向看 direction） */
  amount: number
  /** 回收后的余额（可为负 = 透支） */
  balanceAfter: number
  /** 从 refNo（单号:来源类型）还原的订单号 */
  orderNo: string
  refNo: string
  remark: string
  createTime: string
}

export interface OverdraftAccount {
  userId: number
  nickname: string
  /** 负数 = 透支金额（爱心值个数） */
  balance: number
  totalIn: number
  totalOut: number
  /** 服务端禁止消费旗标（balance<0 或旗标残留都会列出） */
  overdraft: boolean
  /** 最近一笔回收流水：告诉运营这笔钱是怎么被扣穿的 */
  lastReverseTime: string
  lastOrderNo: string
  updateTime: string
}

export interface RefundAuditResult {
  refunds: { list: RefundReverseItem[]; total: number; pageNum: number; pageSize: number }
  overdrafts: OverdraftAccount[]
  summary: { refundCount: number; refundLove: number; overdraftCount: number }
}

export interface OverdraftRecoveryResult {
  userId: number
  nickname: string
  requestId: string
  /** 幂等重试时为 true：已登记过，服务端不再重复写日志/站内信 */
  duplicated?: boolean
  balance?: number
  overdraft?: boolean
  registeredAt?: string
}
