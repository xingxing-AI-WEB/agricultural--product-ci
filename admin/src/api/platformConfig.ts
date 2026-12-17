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
  /**
   * 以下 5 项仍由服务端返回（兼容历史数据行），但**本页不再提交**：
   * 真实口径在结算参数配置（settlement_configs），这里只用于只读展示。
   */
  serviceFeeBp: number
  techFeeMode: 'order' | 'paid'
  taxRateBp: number
  autoConfirmDays: number
  afterSaleDays: number
  foodQualRequired: number

  /* ---------- 本页真正可保存、且已接入业务判定的字段 ---------- */
  /** 坏果包赔窗口（天）：售后申请有效期口径；0 = 关闭 */
  damageWindowDays: number
  /** 发货时效（小时）：支付后多久未发货算超时；0 = 不设时限。判定见 platformConfig.shipSla */
  deliverHours: number
  /** 超时提醒（小时）：发货时限前多少小时开始预警 */
  overtimeRemindHours: number
  /** 快递公司白名单，逗号分隔；空 = 不限。发货时校验 */
  expressWhitelist: string
  /** 偏远省份，逗号分隔；用于新建运费模板的默认值 */
  remoteProvinces: string
  /** 经营主体证照公示开关，控制店铺页/商品页是否展示证照 */
  licensePublic: number
  /** 认证材料自动删除（法定必开，强制为 0） */
  materialAutoDelete: number
  /** 敏感信息脱敏开关，控制 maskPhone / maskName 是否脱敏 */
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
