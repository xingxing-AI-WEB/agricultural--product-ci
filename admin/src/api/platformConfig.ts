import { get, post } from '@/utils/request'

/**
 * 平台设置（设计稿 A45）
 *
 * 单行表：id 恒为 1，保存即覆盖；历史留痕走 audit_logs。
 * 读取时若未配置过，服务端返回代码默认值（不是空对象）。
 */
export interface PlatformConfig {
  id: number
  platformName: string
  appId: string
  operatorSubject: string
  icpNo: string
  serviceFeeBp: number
  techFeeMode: 'order' | 'paid'
  taxRateBp: number
  damageWindowDays: number
  autoConfirmDays: number
  afterSaleDays: number
  deliverHours: number
  overtimeRemindHours: number
  expressWhitelist: string
  remoteProvinces: string
  licensePublic: number
  foodQualRequired: number
  materialAutoDelete: number
  sensitiveMask: number
  updateTime: string

  /* ---------- 内容运营（M29 启动页 / M47 证书 / M52 开屏活动位） ---------- */
  launchSloganTop: string
  launchHeroTitle: string
  launchHeroSide: string
  launchNote1: string
  launchNote2: string
  launchNote3: string
  launchGoText: string
  launchFootTip: string
  appSubtitle: string
  certSlogan: string
  certHeroSlogan: string
  certCopyTpl: string
  stayTipSuffix: string
  splashCampaignUrl: string
  splashCampaignEnabled: number

  /* ---------- 客服与主体公示（about 页 / 帮助页） ---------- */
  servicePhone: string
  serviceWechat: string
  serviceQrUrl: string
}

export const platformConfigApi = {
  get: () => get<PlatformConfig>('/admin/system/platform-config'),
  save: (data: Partial<PlatformConfig>) =>
    post<PlatformConfig>('/admin/system/platform-config', data),
}
