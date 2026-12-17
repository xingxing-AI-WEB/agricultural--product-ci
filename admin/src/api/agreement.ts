/**
 * 协议同意记录（运营端，只读）
 *
 * 定位：合规自证材料 —— 监管问询 / 用户投诉时回答
 * 「这个用户在哪一版协议上、什么时间、从哪个 IP 点过同意 / 撤回」。
 */
import { get } from '@/utils/request'
import type { PageResult } from './types'

/** 版本快照里的一项 */
export interface AgreementVersionItem {
  key: string
  title: string
  version: string
}

/** 一条同意记录 */
export interface AgreementConsentItem {
  consentId: number
  userId: number
  bundleVersion: string
  versions: AgreementVersionItem[]
  source: string
  scene: string
  ip: string
  ua: string
  revoked: boolean
  revokeTime: number
  createTime: number
  /** 是否为当前生效版本（运营最关心） */
  isCurrent: boolean
}

/** 列表返回（额外带当前版本指纹） */
export interface AgreementConsentPage extends PageResult<AgreementConsentItem> {
  currentVersion: string
}

export interface AgreementSummary {
  total: number
  currentVersion: number
  revoked: number
  users: number
  bundleVersion: string
}

/* ---------------- 爱心捐赠协议留档（L4，2026-12-15） ---------------- */

export interface DonationAgreementConsentItem {
  id: number
  userId: number
  nickname: string
  /** 签署时的协议版本（服务端定义） */
  version: string
  scene: string
  ip: string
  ua: string
  revoked: boolean
  revokeTime: number
  createTime: number
  createTimeText: string
  revokeTimeText: string
  /** 是否签署的是当前生效版本 */
  isCurrent: boolean
}

export interface DonationAgreementSummary {
  total: number
  valid: number
  revoked: number
  users: number
  currentVersion: number
  version: string
}

export interface DonationAgreementPage extends PageResult<DonationAgreementConsentItem> {
  version: string
  title: string
}

export const agreementApi = {
  /** 同意记录列表；filter：userId / bundleVersion / onlyRevoked / startTime / endTime */
  consents: (params: Record<string, unknown>) =>
    get<AgreementConsentPage>('/admin/agreement/consents', params),
  /** 统计：总记录 / 当前版本 / 已撤回 / 覆盖用户数 */
  summary: () =>
    get<{ summary: AgreementSummary; docs: AgreementVersionItem[] }>('/admin/agreement/summary'),
  /** 捐赠协议签署留档（L4）：只读、不可删（撤回只能用户自己触发） */
  donationConsents: (params: Record<string, unknown>) =>
    get<DonationAgreementPage>('/admin/agreement/donations', params),
  donationSummary: () =>
    get<{ summary: DonationAgreementSummary; doc: { version: string; title: string } }>(
      '/admin/agreement/donations/summary',
    ),
}
