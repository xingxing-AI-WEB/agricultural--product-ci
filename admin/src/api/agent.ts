import { get, post } from '@/utils/request'
import type { PageResult } from './types'

/**
 * v0.4 D5/D7 · 代理管理（区域代理人）
 *
 * 与 docx/修改设计文档.md §8.3 一一对应，字段名与后端
 * server/src/routes/admin/agent.js 的 agentListRow 严格对齐。
 */

/** 代理列表行（运营视角） */
export interface AgentListItem {
  agentId: number
  name: string
  contact: string
  phone: string
  agentLevel: number
  agentLevelText: string
  regionCode: string
  regionName: string
  commissionRate: number
  entryBonusFen: number
  fulfillBonusFen: number
  depositFen: number
  referralCode: string
  settleCycle: string
  status: number
  statusText: string
  createTime: string
  shopCount: number
  commissionTotalFen: number
}

/** 列表上方四态汇总 KPI */
export interface AgentListSummary {
  total: number
  normal: number
  pending: number
  disabled: number
  terminated: number
}

export type AgentListResult = PageResult<AgentListItem> & { summary: AgentListSummary }

/** 名下商家 */
export interface AgentShopBrief {
  shopId: number
  name: string
  city: string
  district: string
  status: number
  platformRate: number
}

/** 返点汇总 */
export interface AgentCommissionSummary {
  totalFen: number
  settledFen: number
  pendingFen: number
  count: number
}

/** 代理详情附加字段 */
export interface AgentDetail extends AgentListItem {
  userId: number
  parentAgentId: number
  boundary: string
  referralBonusFen: number
  auditTime: string
  auditReason: string
  shops: AgentShopBrief[]
  commissionSummary: AgentCommissionSummary
}

/** 新建 / 编辑代理 payload */
export interface AgentSavePayload {
  agentId?: number
  name: string
  contact?: string
  phone?: string
  agentLevel: number
  regionCode?: string
  regionName: string
  commissionRate: number
  entryBonusFen: number
  fulfillBonusFen: number
  depositFen: number
  userId?: number
  parentAgentId?: number
  settleCycle?: string
}

export const agentApi = {
  /** 代理列表（支持 status / region / keyword 筛选） */
  list: (params: Record<string, unknown>) => get<AgentListResult>('/admin/agent/list', params),
  /** 代理详情（含名下商家、返点汇总） */
  detail: (agentId: number) => get<AgentDetail>('/admin/agent/detail', { agentId }),
  /** 新建 / 编辑（含返点率校验） */
  save: (payload: AgentSavePayload) => post<AgentListItem>('/admin/agent/save', payload as unknown as Record<string, unknown>),
  /** 准入审核（result: 1 通过 / 2 驳回） */
  audit: (data: { agentId: number; result: 1 | 2; reason?: string }) =>
    post<AgentListItem>('/admin/agent/audit', data as unknown as Record<string, unknown>),
  /** 停用 / 恢复 / 解约（status: 1 正常 / 2 停用 / 3 解约） */
  status: (data: { agentId: number; status: 1 | 2 | 3; reason?: string }) =>
    post<AgentListItem>('/admin/agent/status', data as unknown as Record<string, unknown>),
}
