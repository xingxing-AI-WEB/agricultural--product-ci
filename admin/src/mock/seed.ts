/** Mock 种子数据：与设计稿 / wx-app 的口径保持一致（8 商品 / 8 农户 / 订单 / 内容 / Banner） */
import { OPERATOR_PERMISSIONS, PERM } from '@/config/constants'
/* ------------------------------ 类型定义 ------------------------------ */
export interface GoodsRow {
  id: number
  name: string
  categoryKey: string
  categoryName: string
  farmerId: number
  farmerName: string
  priceFen: number
  stock: number
  status: 0 | 1
  image: string
  isCharity: boolean
  isHandmade: boolean
  sales: number
  createdAt: string
  specs: string[]
  /** 统一媒体列表（mock 保存商品时落在这里） */
  media?: unknown[]
}
export interface OrderItemRow {
  goodsId: number
  goodsName: string
  spec: string
  qty: number
  priceFen: number
  farmerId: number
  farmerName: string
  farmerIncomeFen: number
}
export interface OrderRow {
  orderNo: string
  buyerName: string
  buyerPhone: string
  address: string
  items: OrderItemRow[]
  goodsAmountFen: number
  freightFen: number
  payAmountFen: number
  farmerIncomeFen: number
  status: number
  createTime: string
  payTime: string
  shipTime: string
  /** 批次 4 履约：只剩全国快递（2）；1 为历史值业务不认 */
  fulfillType: number
  shopId: number
  expressTraces: { time: string; text: string }[]
  expressCompany: string
  expressNo: string
  urgeCount: number
  urgeTimes: string[]
  refundReason: string
  refundRemark: string
  refundVoucher: string
  afterSaleResult: string
  remark: string
}
export interface MockQualificationRow {
  qualificationId: number
  farmerId: number
  typeCode: string
  typeLabel: string
  certificateNo: string
  issuer: string
  validFrom: string
  validTo: string
  status: 'pending' | 'approved' | 'rejected' | 'expired'
  statusText: string
  fileName: string
  fileUrl: string
  source: string
  createTime: string
  updateTime: string
}
export interface FarmerRow {
  id: number
  name: string
  region: string
  village: string
  disabilityType: string
  manageType: string
  goodsCount: number
  incomeFen: number
  certStatus: number
  submitTime: string
  auditTime: string
  auditReason: string
  phone: string
  idCardNo: string
  disabilityCardNo: string
  materialDeleted: boolean
  materials: { type: string; name: string; url: string }[]
  /** 加工食品资质存档（入驻转档 / 商品页上传），运营端可审核 */
  qualifications: MockQualificationRow[]
  /** 故事文案（F 批次代发布可编辑；C 端故事流消费），种子未给 = 空 */
  story?: string
}
export interface BannerRow {
  id: number
  title: string
  image: string
  position: string
  linkType: string
  linkValue: string
  status: 0 | 1
  impressions: number
  clickCount: number
  sort: number
  startTime: string
  endTime: string
  createTime: string
}
export interface ContentRow {
  id: number
  title: string
  contentType: string
  coverImage: string
  body: string
  farmerId: number | null
  readCount: number
  status: number
  auditStatus: number
  auditBy: string
  auditTime: string
  publishTime: string
  submitBy: string
  createTime: string
}
export interface SettlementRow {
  settlementNo: string
  farmerId: number
  farmerName: string
  periodStart: string
  periodEnd: string
  orderCount: number
  incomeFen: number
  deductDebtFen: number
  actualFen: number
  status: number
  voucherUrl: string
  remark: string
  operatorId: number | null
  settleTime: string
  createTime: string
}
export interface DebtRow {
  id: number
  farmerId: number
  farmerName: string
  orderNo: string
  refundNo: string
  amountFen: number
  status: number
  deductSettlementNo: string
  createTime: string
}
export interface RoleRow {
  id: number
  roleCode: string
  roleName: string
  builtin: boolean
  status: number
  remark: string
  permissions: string[]
}
export interface AdminRow {
  id: number
  account: string
  name: string
  password: string
  orgName: string
  status: number
  lastLoginTime: string
  roleCodes: string[]
}
export interface MessageRow {
  id: number
  type: 'cert' | 'order' | 'fund'
  title: string
  content: string
  link: string
  readFlag: boolean
  createTime: string
}
export interface OperationLogRow {
  id: number
  adminId: number
  adminName: string
  module: string
  action: string
  targetId: string
  targetDesc: string
  beforeJson: string
  afterJson: string
  ip: string
  location: string
  createTime: string
}
export interface MaterialLogRow {
  id: number
  farmerId: number
  farmerName: string
  adminId: number
  adminName: string
  materialType: string
  action: string
  purpose: string
  ip: string
  location: string
  createTime: string
}
/** v0.4 D7 店铺（与后端 server/src/seed.js SHOPS 字段一致） */
export interface ShopRow {
  shopId: number
  name: string
  shopType: number
  ownerUserId: number
  logo: string
  intro: string
  phone: string
  province: string
  city: string
  district: string
  address: string
  lng: number
  lat: number
  geoHash: string
  businessHours: string
  avgPrepareMin: number
  deliveryEnabled: number // 0/1
  deliveryFeeFen: number
  freeDeliveryFen: number
  minOrderFen: number
  platformRate: number
  agentId: number
  settleCycle: string
  score: number
  soldCount: number
  status: number // 0 待审核 / 1 营业 / 2 驳回 / 3 停业
  auditTime: string
  auditReason: string
  createTime: string
  /**
   * 主体证照（《电商法》第二十七条核验登记）。
   * 与 server/src/shopLicense.js 同口径：individual = 个人自产农副产品直销，依法免登记。
   */
  entityType?: string
  licenseNo?: string
  licenseName?: string
  licenseImg?: string
  licenseExpire?: string
  /** 核验时间（ms）；0/未定义 = 未核验 */
  licenseVerifiedAt?: number
  /** 商家最近一次自助提交时间（ms）；0/未定义 = 运营代录 */
  licenseSubmitAt?: number
  /** 驳回原因（只有运营能写；核验通过后清空） */
  licenseRejectReason?: string
}
/** v0.4 区域代理 */
export interface AgentRow {
  agentId: number
  userId: number
  name: string
  contact: string
  phone: string
  agentLevel: number
  regionCode: string
  regionName: string
  commissionRate: number
  entryBonusFen: number
  fulfillBonusFen: number
  depositFen: number
  referralCode: string
  settleCycle: string
  parentAgentId: number
  referralBonusFen: number
  boundary: string
  status: number
  auditTime: string
  auditReason: string
  createTime: string
}
/** v0.4 D6 平台资金台账（只增表） */
export interface LedgerRow {
  id: number
  bizType: string
  orderNo: string
  shopId: number
  agentId: number
  userId: number
  direction: number // 1 入账 / -1 出账
  amountFen: number
  balanceFen: number
  reverseOf: number
  /** 非 0 = 已被人工冲正（指向反向分录 id） */
  adjustedBy?: number
  remark: string
  createTime: string
}
/** v0.4 M4 一级分销佣金流水（commissionType: 1=DIST / 2=AGENT） */
export interface CommissionRecordRow {
  id: number
  orderNo: string
  orderItemId: number
  fromUserId: number
  toUserId: number
  commissionType: number
  distLevel: number
  agentId: number
  shopId: number
  baseFen: number
  rate: number
  amountFen: number
  status: number // 0 FROZEN / 1 UNFROZEN（解冻折爱心值）/ 2 SETTLED / 3 INVALID
  /** 份额角色：self=推广份额 / upline=推荐奖励（同一佣金池的两半） */
  shareRole: string
  freezeUntil: number
  settleId: string
  settleNo: string
  createTime: string
}
/** v0.4 M4 分销人 */
export interface DistributorRow {
  userId: number
  inviterUserId: number
  inviteCode: string
  distLevel: number
  totalCommissionFen: number
  withdrawableFen: number
  status: number
  createTime: string
}
/** （已删除）自提核销台账 —— 核销接口与集合已随批次 4 一起下线 */
/** v2.0 分账参数配置记录（与后端 settlementConfigs 集合同构；config 里未设置的字段为 null） */
export interface SettleConfigRow {
  id: number
  level: 1 | 2 | 3
  scopeId: string
  version: number
  config: {
    supplierRateBp: number | null
    platformRateBp: number | null
    promoterRateBp: number | null
    commissionPoolRateBp: number | null
    selfShareRateBp: number | null
    referrerRateBp: number | null
    techFeeMode: string
    taxRateBp: number | null
    settleDays: number | null
    loveRate: number | null
    exchangeEnabled: number | null
    exchangeMinFen: number | null
    exchangeMaxFen: number | null
    /** @deprecated 买货赠送已下线，仅历史配置可能带 */
    buyLoveRateBp?: number | null
    noReferrerOwner: string
  }
  operatorId: number
  operatorName: string
  createTime: string
}
/** v2.0 结算快照行（与后端 settlementSnapshot 视图同构；科目金额未配置时为 null） */
export interface SnapshotRow {
  orderNo: string
  userId: number
  shopId: number
  amountFen: number
  freightFen: number
  amountMismatchFen: number
  supplierFen: number | null
  platformFen: number | null
  promoterFen: number | null
  poolFen: number | null
  subsidyFen: number
  selfBuy: boolean
  loveRate: number | null
  settleDays: number | null
  status: number
  statusText: string
  configured: boolean
  holdReason: string
  settleTime: string
  recalcAt: string
  chain: { level: number; scopeId: string; recordId: number; version: number; fields: string[] }[]
  lines: {
    goodsId: number
    skuId: number
    goodsName: string
    categoryKey: string
    listFen: number
    deductFen: number
    amountFen: number
    sourceLevel: number
    chain: { level: number; scopeId: string; recordId: number; version: number; fields: string[] }[]
    supplierFen: number | null
    platformFen: number | null
    promoterFen: number | null
    poolFen: number | null
    selfShareRateBp: number | null
    referrerRateBp: number | null
    loveRate: number | null
  }[]
}
/** v2.0 商家结算台账行（pending 只记账；MSR 开头 = 冲正行，金额为负） */
export interface MerchantSettlementRow {
  settlementNo: string
  orderNo?: string
  shopId: number
  shopName: string
  periodStart: string
  periodEnd: string
  orderCount: number
  gmvFen: number
  platformFeeFen: number
  distFeeFen: number
  agentFeeFen: number
  deductDebtFen?: number
  actualFen: number
  payChannel: string
  sourceType?: 'income' | 'refund_reverse'
  reverseOf?: string
  status: number
  confirmOperatorId?: number
  confirmTime?: string
  payOperatorId?: number
  paidTime?: string
  voucherUrl?: string
  settleTime?: string
  stateHistory?: { status: number; time: string; operatorId: number; operatorName: string; note: string }[]
  remark: string
  createTime: string
}
/** v2.0 爱心值账户（balance 是爱心值个数，不是分） */
export interface LoveAccountRow {
  userId: number
  balance: number
  /** 仅可捐赠的签到积分（不可换零钱） */
  giftBalance: number
  /** 可换零钱部分 = balance − giftBalance */
  exchangeableBalance: number
  totalIn: number
  totalOut: number
  /** 退款回收导致透支时置位；余额回正后由 credit 路径清除（P1 追偿页消费） */
  overdraft?: boolean
  createTime: string
  updateTime: string
}
export interface LoveTxRow {
  id: number
  userId: number
  type: string
  direction: 1 | -1
  amount: number
  balanceAfter: number
  baseFen: number
  loveRate: number
  refNo: string
  remark: string
  createTime: string
}
export interface LoveExchangeRow {
  exchangeNo: string
  userId: number
  loveAmount: number
  amountFen: number
  loveRate: number
  channel: string
  status: number
  channelNo: string
  voucherUrl?: string
  remark: string
  createTime: string
  updateTime: string
  auditAdminId: number
  auditAdminName: string
  auditTime: string
}
export interface BannedWordRow {
  id: number
  word: string
  category: string
  level: 'block' | 'warn'
  enabled: number
  createTime: string
  updateTime: string
}

export interface MockDb {
  version: number
  goods: GoodsRow[]
  orders: OrderRow[]
  farmers: FarmerRow[]
  banners: BannerRow[]
  contents: ContentRow[]
  settlements: SettlementRow[]
  debts: DebtRow[]
  roles: RoleRow[]
  admins: AdminRow[]
  messages: MessageRow[]
  operationLogs: OperationLogRow[]
  materialLogs: MaterialLogRow[]
  /* v0.4 D7 店铺 + 代理 */
  shops: ShopRow[]
  agents: AgentRow[]
  /* v0.4 D6 资金台账 */
  platformLedger: LedgerRow[]
  /* v0.4 M4 一级分销（只记账） */
  commissionRecords: CommissionRecordRow[]
  distributors: DistributorRow[]
  /* v2.0 分账参数配置（只增不删，回滚 = 写新版本） */
  settlementConfigs: SettleConfigRow[]
  /* v2.0 结算对账 / 爱心值台账 */
  settlementSnapshots: SnapshotRow[]
  merchantSettlements: MerchantSettlementRow[]
  loveAccounts: LoveAccountRow[]
  loveTxs: LoveTxRow[]
  loveExchanges: LoveExchangeRow[]
  exposures: ExposureRow[]
  storyVideos: StoryVideoRow[]
  leads: LeadRow[]
  shootTasks: ShootTaskRow[]
  donations: DonationRow[]
  durationOrders: DurationRow[]
  certificates: CertRow[]
  bannedWords: BannedWordRow[]
  /* P1 公益项目审核 + 风控事件复核（admin-bend 批次） */
  charityProjects: CharityProjectRow[]
  riskEvents: RiskEventRow[]
  /** L4（2026-12-15）：爱心捐赠协议签署留档（只读） */
  donationAgreementConsents: DonationAgreementConsentRow[]
  seq: Record<string, number>
}
/* ------------------------------ 工具 ------------------------------ */
const DAY = 86400000
/** 确定性伪随机，保证每次生成的种子数据稳定 */
function mulberry32(seed: number) {
  let a = seed
  return function rnd() {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const rnd = mulberry32(20260930)
/** 内联 SVG 占位图：离线可用，避免外链图片在演示环境加载失败 */
export function placeholder(text: string, color: string, w = 300, h = 300): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0%" stop-color="${color}" stop-opacity="0.92"/>
<stop offset="100%" stop-color="${color}" stop-opacity="0.62"/>
</linearGradient></defs>
<rect width="${w}" height="${h}" rx="18" fill="url(#g)"/>
<text x="50%" y="52%" text-anchor="middle" font-family="Noto Sans SC, PingFang SC, sans-serif"
 font-size="${Math.round(Math.min(w, h) / 8)}" fill="#ffffff" fill-opacity="0.94">${text}</text>
</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}
const CAT_COLOR: Record<string, string> = {
  veg: '#3E8E5F',
  fruit: '#D97A2E',
  grain: '#8A6A3B',
  egg: '#C96A20',
  dry: '#6F6A5E',
  honey: '#E8933F',
  hand: '#2E6B4A',
}
function iso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString()
}
/* ------------------------------ 种子数据 ------------------------------ */
const GOODS_SEED: Array<[string, string, string, number, number, 0 | 1, boolean, number, string[]]> = [
  ['高山有机番茄 3斤装', 'veg', '李大哥家庭农场', 1280, 356, 1, false, 486, ['3斤装', '5斤装']],
  ['现摘菜心 2斤装', 'veg', '王阿姨蔬菜基地', 890, 520, 1, false, 372, ['2斤装', '4斤装']],
  ['红富士苹果 5斤装', 'fruit', '赵大叔果园', 1990, 280, 1, false, 615, ['5斤装', '10斤装']],
  ['生态五常大米 5kg', 'grain', '陈大哥合作社', 3990, 640, 1, false, 268, ['5kg', '10kg']],
  ['散养土鸡蛋 30枚', 'egg', '刘姐生态养殖场', 2580, 190, 1, false, 431, ['30枚', '60枚']],
  ['野生黑木耳 250g', 'dry', '孙叔山货坊', 2250, 120, 0, false, 96, ['250g', '500g']],
  ['深山土蜂蜜 500g', 'honey', '周叔养蜂场', 5800, 85, 1, false, 152, ['500g']],
  ['手工竹编收纳篮', 'hand', '张大姐竹编工坊', 4500, 63, 1, true, 88, ['小号', '中号', '大号']],
]
const QUALIFICATION_LABELS: Record<string, string> = {
  food_production: '食品生产许可证',
  food_workshop: '食品小作坊登记证',
  food_business: '食品经营许可证',
  legacy_food_license: '历史食品资质',
}
const FARMER_SEED: Array<[string, string, string, string, string, number, number]> = [
  ['李大哥家庭农场', '湖南湘西', '十八洞村', '肢体残疾', '种植', 1, 4_200_000],
  ['王阿姨蔬菜基地', '贵州遵义', '赤水', '听力障碍', '种植', 1, 2_800_000],
  ['赵大叔果园', '陕西延安', '洛川', '肢体残疾', '种植', 1, 3_500_000],
  ['陈大哥合作社', '黑龙江', '五常', '视力残疾', '种植', 1, 5_100_000],
  ['刘姐生态养殖场', '河南信阳', '固始', '言语残疾', '养殖', 1, 3_900_000],
  ['孙叔山货坊', '云南昭通', '昭阳', '肢体残疾', '加工', 0, 1_600_000],
  ['周叔养蜂场', '四川阿坝', '若尔盖', '听力障碍', '养殖', 1, 4_800_000],
  ['张大姐竹编工坊', '浙江湖州', '安吉', '肢体残疾', '手作', 1, 2_200_000],
]
const BUYER_NAMES = [
  '张伟', '李芳', '王军', '赵敏', '钱华', '孙杰', '周丽', '吴珍',
  '郑国', '冯宇', '陈静', '褚磊', '卫红', '蒋涛', '沈燕', '韩雪',
]
const VILLAGE_POOL = ['湖南湘西', '贵州遵义', '陕西延安', '黑龙江', '河南信阳', '云南昭通', '四川阿坝', '浙江湖州']
export function createSeed(): MockDb {
  /* ---------------- 农户 ---------------- */
  const farmers: FarmerRow[] = FARMER_SEED.map((f, i) => {
    const [name, province, village, disabilityType, manageType, certStatus, incomeFen] = f
    const goodsCount = GOODS_SEED.filter((g) => g[2] === name).length
    const submitTime = iso(-1 * (12 + i * 3) * DAY)
    const certStatusVal = certStatus as number
    // 演示数据：已认证农户保留历史食品资质；孙叔山货坊留一条待审核资质，便于走复核流程
    const qualifications: MockQualificationRow[] = []
    if (i === 0 || i === 3) {
      const typeCode = i === 0 ? 'food_production' : 'food_business'
      qualifications.push({
        qualificationId: i + 1,
        farmerId: i + 1,
        typeCode,
        typeLabel: QUALIFICATION_LABELS[typeCode],
        certificateNo: `SC${String(120000 + i * 37)}****01`,
        issuer: '州市场监督管理局',
        validFrom: '2024-01-01',
        validTo: '2030-12-31',
        status: 'approved',
        statusText: '有效',
        fileName: '入驻食品资质.jpg',
        fileUrl: placeholder('食品资质', '#2E6B4A', 320, 200),
        source: 'onboarding',
        createTime: iso(-1 * (20 + i) * DAY),
        updateTime: iso(-1 * (20 + i) * DAY),
      })
    }
    if (i === 5) {
      qualifications.push({
        qualificationId: 100,
        farmerId: i + 1,
        typeCode: 'food_workshop',
        typeLabel: QUALIFICATION_LABELS.food_workshop,
        certificateNo: 'XK****0098',
        issuer: '昭通市市场监督管理局',
        validFrom: '2025-01-01',
        validTo: '2028-12-31',
        status: 'pending',
        statusText: '审核中',
        fileName: '商家上传食品资质.jpg',
        fileUrl: placeholder('小作坊登记证', '#8A6A3B', 320, 200),
        source: 'goods',
        createTime: iso(-2 * DAY),
        updateTime: iso(-2 * DAY),
      })
    }
    return {
      id: i + 1,
      name,
      region: `${province}·${village}`,
      village,
      disabilityType,
      manageType,
      goodsCount,
      incomeFen,
      certStatus: certStatusVal,
      submitTime,
      auditTime: certStatusVal === 1 ? iso(-1 * (10 + i * 3) * DAY) : '',
      auditReason: '',
      phone: `13${8 + (i % 3)}${String(10000000 + i * 1234567).slice(0, 8)}`,
      idCardNo: `43${String(10000000000000000 + i * 987654321).slice(0, 16)}`,
      disabilityCardNo: `CJ${String(10000000000 + i * 777777).slice(0, 11)}`,
      // 已认证农户材料已完成 24h 内删除（合规演示）
      materialDeleted: certStatusVal === 1,
      materials: certStatusVal === 1 ? [] : [
        { type: 'id_card_front', name: '身份证正面.jpg', url: placeholder('身份证正面', '#8A6A3B', 320, 200) },
        { type: 'id_card_back', name: '身份证反面.jpg', url: placeholder('身份证反面', '#8A6A3B', 320, 200) },
        { type: 'disability_card', name: '残疾人证.jpg', url: placeholder('残疾人证', '#2E6B4A', 320, 200) },
      ],
      qualifications,
    }
  })
  /* ---------------- 商品 ---------------- */
  const goods: GoodsRow[] = GOODS_SEED.map((g, i) => {
    const [name, categoryKey, farmerName, priceFen, stock, status, isHandmade, sales, specs] = g
    const farmer = farmers.find((f) => f.name === farmerName)
    const catName = {
      veg: '时令蔬菜', fruit: '新鲜水果', grain: '生态粮油', egg: '散养禽蛋',
      dry: '山野干货', honey: '天然蜂蜜', hand: '手作工艺',
    }[categoryKey] ?? ''
    return {
      id: i + 1,
      name,
      categoryKey,
      categoryName: catName,
      farmerId: farmer?.id ?? 1,
      farmerName,
      priceFen,
      stock,
      status: status as 0 | 1,
      image: placeholder(name.slice(0, 4), CAT_COLOR[categoryKey] ?? '#3E8E5F'),
      isCharity: !isHandmade,
      isHandmade,
      sales,
      createdAt: iso(-1 * (40 - i * 3) * DAY),
      specs,
    }
  })
  /* ---------------- 订单 ---------------- */
  const orders: OrderRow[] = []
  // 状态分布：待付款 6 / 待接单 9 / 待收货 10 / 已完成 30 / 售后中 4 / 已退款 2 / 已取消 2
  const statusPlan: number[] = [
    ...Array(6).fill(0),
    ...Array(9).fill(1),
    ...Array(10).fill(2),
    ...Array(30).fill(3),
    ...Array(4).fill(5),
    ...Array(2).fill(6),
    ...Array(2).fill(4),
  ]
  statusPlan.forEach((status, idx) => {
    const g = goods[Math.floor(rnd() * goods.length)]
    const qty = 1 + Math.floor(rnd() * 3)
    const goodsAmountFen = g.priceFen * qty
    // 批次 4 履约：全国快递，运费 = 店铺固定快递费（与店铺 deliveryFeeFen=300 一致，满额包邮门槛由结算页按单判断）
    const fulfillType = 2
    const freightFen = 300
    const farmerIncomeFen = Math.round(goodsAmountFen * 0.68)
    // 已完成订单分散在近 30 天；在途订单集中在近 5 天
    const dayOffset = status === 3 ? -(2 + Math.floor(rnd() * 28)) : -(Math.floor(rnd() * 5))
    const createTime = iso(dayOffset * DAY - Math.floor(rnd() * 10) * 3600000)
    const paid = status !== 0 && status !== 4
    const payTime = paid ? iso(new Date(createTime).getTime() + 3 * 60000) : ''
    const inProgress = [2, 3, 5, 6].includes(status)
    // 快递单：接单即发货，express 承载快递轨迹（文案与后端 accept 写入格式一致）
    const deliverTime = inProgress && fulfillType === 2 ? iso(new Date(payTime || createTime).getTime() + 18 * 3600000) : ''
    const fmt = (v: string) => v.slice(0, 16).replace('T', ' ')
    const expressTraces =
      fulfillType === 2 && deliverTime
        ? [
            { time: fmt(iso(new Date(deliverTime).getTime() + 40 * 60000)), text: '【运输中】包裹已到达长沙转运中心' },
            { time: fmt(deliverTime), text: '【已发货】中通快递 ZT7852012345678，包裹已交快递揽收' },
          ]
        : []
    const buyer = BUYER_NAMES[Math.floor(rnd() * BUYER_NAMES.length)]
    const area = VILLAGE_POOL[Math.floor(rnd() * VILLAGE_POOL.length)]
    orders.push({
      orderNo: `2026${String(930 - dayOffset * 0).padStart(4, '0')}${String(100 + idx)}`.slice(0, 12),
      buyerName: buyer,
      buyerPhone: `139${String(10000000 + idx * 13571).slice(0, 8)}`,
      address: `${area}××街道××社区 ${100 + idx} 号`,
      items: [
        {
          goodsId: g.id,
          goodsName: g.name,
          spec: g.specs[0],
          qty,
          priceFen: g.priceFen,
          farmerId: g.farmerId,
          farmerName: g.farmerName,
          farmerIncomeFen,
        },
      ],
      goodsAmountFen,
      freightFen,
      payAmountFen: goodsAmountFen + freightFen,
      farmerIncomeFen,
      status,
      createTime,
      payTime,
      shipTime: deliverTime,
      fulfillType,
      shopId: 9,
      expressTraces,
      expressCompany: fulfillType === 2 && deliverTime ? '中通快递' : '',
      expressNo: fulfillType === 2 && deliverTime ? `ZT${String(100000000 + idx * 137).slice(0, 14)}` : '',
      urgeCount: status === 0 && idx % 3 === 0 ? 1 : 0,
      urgeTimes: status === 0 && idx % 3 === 0 ? [iso(-1 * 3600000)] : [],
      refundReason: status === 5 || status === 6 ? '商品变质或损坏' : '',
      refundRemark: status === 5 || status === 6 ? '收到时已有挤压破损，申请仅退款' : '',
      refundVoucher: status === 5 || status === 6 ? placeholder('凭证图', '#D64541', 240, 240) : '',
      afterSaleResult: status === 6 ? '审核通过' : '',
      remark: '',
    })
  })
  // 修正逾期单：第 2 笔待接单单，支付时间改到 4 天前（>24h）
  const overdue = orders.filter((o) => o.status === 1)[1]
  if (overdue) {
    overdue.createTime = iso(-4 * DAY)
    overdue.payTime = iso(-4 * DAY + 3 * 60000)
  }
  /* ---------------- Banner ---------------- */
  const banners: BannerRow[] = [
    {
      id: 1,
      title: '助残增收 · 农货直供',
      image: placeholder('助残增收 · 农货直供', '#2E6B4A', 750, 300),
      position: 'home_main',
      linkType: 'category',
      linkValue: 'veg',
      status: 1,
      impressions: 324000,
      clickCount: 22032,
      sort: 1,
      startTime: '',
      endTime: '',
      createTime: iso(-30 * DAY),
    },
    {
      id: 2,
      title: '助残手作 · 爱心直达',
      image: placeholder('助残手作 · 爱心直达', '#D97A2E', 750, 300),
      position: 'charity',
      linkType: 'goods',
      linkValue: '8',
      status: 1,
      impressions: 182000,
      clickCount: 16562,
      sort: 2,
      startTime: '',
      endTime: '',
      createTime: iso(-20 * DAY),
    },
  ]
  /* ---------------- 专区内容 ---------------- */
  const contents: ContentRow[] = [
    {
      id: 1,
      title: '张大姐的竹编人生',
      contentType: '助残手作故事',
      coverImage: placeholder('竹编人生', '#2E6B4A', 400, 240),
      body: '张大姐因肢体残疾，从 2018 年开始学习竹编，如今带动周边 6 户残疾人家庭一起做手作……（运营后台录入，一级审核后发布）',
      farmerId: 8,
      readCount: 23000,
      status: 1,
      auditStatus: 1,
      auditBy: '运营管理员',
      auditTime: iso(-15 * DAY),
      publishTime: iso(-14 * DAY),
      submitBy: '运营专员',
      createTime: iso(-16 * DAY),
    },
    {
      id: 2,
      title: '丰收季 · 十八洞村番茄熟了',
      contentType: '农户故事',
      coverImage: placeholder('丰收季', '#D97A2E', 400, 240),
      body: '十八洞村的高山番茄进入采收季，李大哥家庭农场今年扩种 12 亩……',
      farmerId: 1,
      readCount: 18000,
      status: 1,
      auditStatus: 1,
      auditBy: '运营管理员',
      auditTime: iso(-12 * DAY),
      publishTime: iso(-11 * DAY),
      submitBy: '运营专员',
      createTime: iso(-13 * DAY),
    },
    {
      id: 3,
      title: '助残增收 · 9 月公益报告',
      contentType: '专题报告',
      coverImage: placeholder('9月公益报告', '#8A6A3B', 400, 240),
      body: '9 月累计带动助残增收 128 万元，覆盖 12 个乡村……（草稿，待提交审核）',
      farmerId: null,
      readCount: 9000,
      status: 0,
      auditStatus: 0,
      auditBy: '',
      auditTime: '',
      publishTime: '',
      submitBy: '运营管理员',
      createTime: iso(-2 * DAY),
    },
  ]
  /* ---------------- 结算单与欠款 ---------------- */
  const settlements: SettlementRow[] = farmers
    .filter((f) => f.certStatus === 1)
    .map((f, i) => {
      const incomeFen = Math.round(f.incomeFen * 0.28)
      const deductDebtFen = i === 1 ? 12000 : 0
      const status = i < 2 ? 3 : i < 4 ? 2 : 0
      return {
        settlementNo: `JS202609${String(10 + i).padStart(2, '0')}00${i + 1}`,
        farmerId: f.id,
        farmerName: f.name,
        periodStart: iso(-32 * DAY),
        periodEnd: iso(-2 * DAY),
        orderCount: 3 + i * 2,
        incomeFen,
        deductDebtFen,
        actualFen: incomeFen - deductDebtFen,
        status,
        voucherUrl: status === 3 ? placeholder('打款凭证', '#7DBB99', 240, 160) : '',
        remark: status === 3 ? '已按协议月结打款' : '',
        operatorId: status === 3 ? 1 : null,
        settleTime: status === 3 ? iso(-1 * DAY) : '',
        createTime: iso(-2 * DAY),
      }
    })
  const debts: DebtRow[] = [
    {
      id: 1,
      farmerId: 2,
      farmerName: '王阿姨蔬菜基地',
      orderNo: orders[0]?.orderNo ?? '20260900100',
      refundNo: 'TK202609001',
      amountFen: 12000,
      status: 1,
      deductSettlementNo: settlements[1]?.settlementNo ?? '',
      createTime: iso(-3 * DAY),
    },
    {
      // 待抵扣欠款：演示「生成结算单时批量抵扣」（主文档 Q18/Q21）
      id: 2,
      farmerId: 5,
      farmerName: '刘姐生态养殖场',
      orderNo: orders[1]?.orderNo ?? '20260900101',
      refundNo: 'TK202609002',
      amountFen: 8800,
      status: 0,
      deductSettlementNo: '',
      createTime: iso(-2 * DAY),
    },
  ]
  /* ---------------- 角色与账号 ---------------- */
  const roles: RoleRow[] = [
    {
      id: 1,
      roleCode: 'SUPER_ADMIN',
      roleName: '超级管理员',
      builtin: true,
      status: 1,
      remark: '内置角色，拥有全部权限；账号数 ≤ 2',
      permissions: ['*'],
    },
    {
      id: 2,
      roleCode: 'OPERATOR',
      roleName: '运营专员',
      builtin: false,
      status: 1,
      remark: '日常运营：商品上下架、履约接单核销、专区内容',
      permissions: [...OPERATOR_PERMISSIONS],
    },
    {
      id: 3,
      roleCode: 'AUDITOR',
      roleName: '农户审核员',
      builtin: false,
      status: 1,
      remark: '仅农户认证审核相关权限，任务完成即收回材料查看权',
      permissions: [
        PERM.DASHBOARD_VIEW,
        PERM.FARMER_VIEW,
        PERM.FARMER_AUDIT,
        PERM.FARMER_MATERIAL_VIEW,
      ],
    },
  ]
  const admins: AdminRow[] = [
    {
      id: 1,
      account: 'superadmin',
      name: '超级管理员',
      password: '123456',
      orgName: '乡村振兴项目组',
      status: 1,
      lastLoginTime: iso(-3600000),
      roleCodes: ['SUPER_ADMIN'],
    },
    {
      id: 2,
      account: 'operator',
      name: '运营管理员',
      password: '123456',
      orgName: '乡村振兴项目组',
      status: 1,
      lastLoginTime: iso(-6 * 3600000),
      roleCodes: ['OPERATOR'],
    },
    {
      id: 3,
      account: 'auditor',
      name: '农户审核员',
      password: '123456',
      orgName: '乡村振兴项目组',
      status: 1,
      lastLoginTime: iso(-2 * DAY),
      roleCodes: ['AUDITOR'],
    },
  ]
  /* ---------------- 消息 ---------------- */
  const messages: MessageRow[] = [
    {
      id: 1, type: 'cert', title: '1 位农户认证待审核',
      content: '孙叔山货坊 · 提交于 2 天前', link: '/farmer', readFlag: false, createTime: iso(-2 * DAY),
    },
    {
      id: 2, type: 'order', title: '2 笔订单待发货',
      content: '最早 2026-09-28 下单 · 超时 1 笔', link: '/fulfill', readFlag: false, createTime: iso(-1 * DAY),
    },
    {
      id: 3, type: 'order', title: '1 笔订单已超 24 小时未接单',
      content: '订单号 2026092xxxxx，请尽快处理', link: '/fulfill', readFlag: false, createTime: iso(-5 * 3600000),
    },
    {
      id: 4, type: 'fund', title: '结算单已生成',
      content: '本期结算单共 6 笔，含 1 笔欠款抵扣', link: '/settlement', readFlag: false, createTime: iso(-1 * DAY),
    },
    {
      id: 5, type: 'cert', title: '农户认证已通过',
      content: '李大哥家庭农场 · 已短信通知农户', link: '/farmer', readFlag: true, createTime: iso(-10 * DAY),
    },
    {
      id: 6, type: 'order', title: '售后申请待处理',
      content: '订单 202609xxxxx 申请仅退款', link: '/order', readFlag: true, createTime: iso(-3 * DAY),
    },
    {
      id: 7, type: 'fund', title: '打款回执已上传',
      content: '结算单 JS20260910001 已标记已结算', link: '/settlement', readFlag: true, createTime: iso(-1 * DAY),
    },
  ]
  /* ---------------- 审计日志 ---------------- */
  const operationLogs: OperationLogRow[] = [
    {
      id: 1, adminId: 1, adminName: '超级管理员', module: '发货与收货', action: '快递发货',
      targetId: orders[10]?.orderNo ?? '', targetDesc: '接单发货（中通快递，运单号已录入）',
      beforeJson: '{"status":2}', afterJson: '{"status":3}', ip: '10.10.1.21', location: '内网',
      createTime: iso(-2 * DAY),
    },
    {
      id: 2, adminId: 2, adminName: '运营管理员', module: '商品管理', action: '下架',
      targetId: '6', targetDesc: '野生黑木耳 250g',
      beforeJson: '{"status":1}', afterJson: '{"status":0}', ip: '10.10.1.35', location: '内网',
      createTime: iso(-3 * DAY),
    },
    {
      id: 3, adminId: 1, adminName: '超级管理员', module: '农户管理', action: '审核通过',
      targetId: '1', targetDesc: '李大哥家庭农场',
      beforeJson: '{"certStatus":0}', afterJson: '{"certStatus":1}', ip: '10.10.1.21', location: '内网',
      createTime: iso(-10 * DAY),
    },
    {
      id: 4, adminId: 2, adminName: '运营管理员', module: '助残专区', action: '发布内容',
      targetId: '1', targetDesc: '张大姐的竹编人生',
      beforeJson: '{"status":0}', afterJson: '{"status":1}', ip: '10.10.1.35', location: '内网',
      createTime: iso(-14 * DAY),
    },
    {
      id: 5, adminId: 1, adminName: '超级管理员', module: '结算管理', action: '标记已结算',
      targetId: settlements[0]?.settlementNo ?? '', targetDesc: '李大哥家庭农场 结算单',
      beforeJson: '{"status":2}', afterJson: '{"status":3}', ip: '10.10.1.21', location: '内网',
      createTime: iso(-1 * DAY),
    },
  ]
  const materialLogs: MaterialLogRow[] = [
    {
      id: 1, farmerId: 6, farmerName: '孙叔山货坊', adminId: 3, adminName: '农户审核员',
      materialType: 'id_card_front', action: 'view', purpose: '农户认证审核',
      ip: '10.10.2.11', location: '内网', createTime: iso(-2 * DAY + 3600000),
    },
    {
      id: 2, farmerId: 6, farmerName: '孙叔山货坊', adminId: 3, adminName: '农户审核员',
      materialType: 'disability_card', action: 'view', purpose: '农户认证审核',
      ip: '10.10.2.11', location: '内网', createTime: iso(-2 * DAY + 3620000),
    },
  ]
  /* ---------------- v0.4 D7 店铺 + 代理 ---------------- */
  // 与后端 server/src/seed.js SHOPS 字段一致；14 家覆盖全部演示场景：
  //   1-8 农场直供点（与 farmer 同 ID） / 9 社区水果店 / 10 直供服务点
  //   11-12 便利店与水果店（1km/2km 档位演示）/ 13 待审核 / 14 缺坐标
  /**
   * mock 店铺的主体证照。
   *
   * 真实口径在 server/src/shopLicense.js，这里是离线演示用的最小复刻：
   *   - 直供点/自提点（shopType 3/4）是农户自产农副产品直销，依法免登记
   *   - 社区水果店/便利店（shopType 1/2）按个体工商户补一套演示证照
   * 特意只给 9 / 11 / 13 三家补齐（13 是待审核店，用来演示「审核通过即落核验」），
   * 12 留空演示「未登记被拦」—— 全是绿标反而看不出这套门禁在做什么。
   */
  const MOCK_LICENSE_IMG =
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400">' +
        '<rect width="600" height="400" fill="#f7f7f7" stroke="#dddddd"/>' +
        '<text x="300" y="205" font-size="26" text-anchor="middle" fill="#999999">营业执照（演示图）</text></svg>',
    )
  function mockLicenseOf(s: { shopId: number; shopType: number; name: string }): Partial<ShopRow> {
    if (s.shopType !== 1 && s.shopType !== 2) {
      return { entityType: 'individual', licenseNo: '', licenseName: '', licenseImg: '', licenseExpire: '', licenseVerifiedAt: 0 }
    }
    if (s.shopId === 9 || s.shopId === 11 || s.shopId === 13) {
      return {
        entityType: 'individual_business',
        licenseNo: '92430104MA4L3K2X' + String(s.shopId).padStart(2, '0'),
        licenseName: s.name.split('·')[0] + '（个体工商户）',
        licenseImg: MOCK_LICENSE_IMG,
        licenseExpire: '长期',
        // 9 已核验、11 已驳回（商家自助提交被打回）、13 待核验（待审核店，走一遍审核就能看到「核验时间被落下」）
        licenseVerifiedAt: s.shopId === 9 ? Date.now() - 5 * DAY : 0,
        // 11 的提交/驳回时间：演示「运营驳回 → 商家在小程序改完重提」这条闭环
        licenseSubmitAt: s.shopId === 11 ? Date.now() - 2 * DAY : 0,
        licenseRejectReason: s.shopId === 11 ? '执照照片反光，主体名称看不清' : '',
      }
    }
    // 12：未登记，用来演示审核被拦
    return { entityType: '', licenseNo: '', licenseName: '', licenseImg: '', licenseExpire: '', licenseVerifiedAt: 0 }
  }

  const shops: ShopRow[] = [
    { shopId: 1, name: '李大哥家庭农场·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区西湖街道十八洞村直供点', lng: 112.93, lat: 28.22, businessHours: '06:00-20:00', avgPrepareMin: 30, platformRate: 0.06, status: 1 },
    { shopId: 2, name: '王阿姨蔬菜基地·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '雨花区', address: '雨花区侯家塘潭头村直供点', lng: 112.998, lat: 28.137, businessHours: '06:00-20:00', avgPrepareMin: 25, platformRate: 0.06, status: 1 },
    { shopId: 3, name: '赵大叔果园·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '天心区', address: '天心区坡子街梁家河村直供点', lng: 112.973, lat: 28.19, businessHours: '07:00-21:00', avgPrepareMin: 40, platformRate: 0.06, status: 1 },
    { shopId: 4, name: '陈大哥合作社·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '开福区', address: '开福区芙蓉北路民乐村直供点', lng: 112.985, lat: 28.245, businessHours: '07:00-20:00', avgPrepareMin: 30, platformRate: 0.06, status: 1 },
    { shopId: 5, name: '刘姐生态养殖场·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '芙蓉区', address: '芙蓉区五一大道郝堂村直供点', lng: 113.018, lat: 28.196, businessHours: '06:00-19:00', avgPrepareMin: 20, platformRate: 0.06, status: 1 },
    { shopId: 6, name: '孙叔山货坊·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '望城区', address: '望城区高塘岭街道洒渔村直供点', lng: 112.815, lat: 28.295, businessHours: '08:00-19:00', avgPrepareMin: 30, platformRate: 0.06, status: 3 },
    { shopId: 7, name: '周叔养蜂场·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区梅溪湖红举村直供点', lng: 112.88, lat: 28.18, businessHours: '08:00-20:00', avgPrepareMin: 30, platformRate: 0.06, status: 1 },
    { shopId: 8, name: '张大姐竹编工坊·社区直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '雨花区', address: '雨花区洞井街道兰沟村直供点', lng: 113.02, lat: 28.105, businessHours: '09:00-18:00', avgPrepareMin: 60, platformRate: 0.06, status: 1 },
    { shopId: 9, name: '鲜果园·麓山店', shopType: 1, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区麓山南路 168 号', lng: 112.948, lat: 28.171, businessHours: '07:00-22:00', avgPrepareMin: 15, platformRate: 0.08, status: 1, agentId: 1 },
    { shopId: 10, name: '直供服务点·金星中路', shopType: 4, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区金星中路 288 号 1 楼', lng: 112.95, lat: 28.175, businessHours: '08:00-21:00', avgPrepareMin: 10, platformRate: 0.05, status: 1, deliveryEnabled: 0 },
    { shopId: 11, name: '好邻居便利店·梅溪湖店', shopType: 2, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区梅溪湖街道枫林三路 32 号', lng: 112.9481, lat: 28.1873, businessHours: '07:00-23:00', avgPrepareMin: 12, platformRate: 0.06, status: 1 },
    { shopId: 12, name: '果鲜生·观沙岭店', shopType: 1, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区观沙岭路 66 号', lng: 112.9481, lat: 28.1819, businessHours: '07:00-22:00', avgPrepareMin: 15, platformRate: 0.07, status: 1 },
    // 13 待审核：演示「入驻审核」流程
    { shopId: 13, name: '鲜果篮·洋湖店', shopType: 1, ownerUserId: 0, city: '长沙', district: '岳麓区', address: '岳麓区洋湖街道先导路 88 号', lng: 112.9461, lat: 28.146, businessHours: '08:00-22:00', avgPrepareMin: 18, platformRate: 0.06, status: 0 },
    // 14 缺坐标：演示「批量刷新坐标」与「坐标缺失」筛选
    { shopId: 14, name: '蔬菜公社·望城直供点', shopType: 3, ownerUserId: 0, city: '长沙', district: '望城区', address: '望城区月亮岛街道办', lng: 0, lat: 0, businessHours: '07:00-19:00', avgPrepareMin: 25, platformRate: 0.06, status: 1 },
  ].map((s) => ({
    ...s,
    ...mockLicenseOf(s),
    logo: '',
    intro: '',
    phone: '',
    province: '湖南',
    geoHash: s.lng !== 0 && s.lat !== 0 ? `mock_${s.lng.toFixed(3)}_${s.lat.toFixed(3)}` : '',
    deliveryEnabled: s.deliveryEnabled === 0 ? 0 : 1,
    deliveryFeeFen: 300,
    freeDeliveryFen: 0,
    minOrderFen: 0,
    agentId: s.agentId ?? 0,
    settleCycle: 'T+1',
    score: 5,
    soldCount: Math.floor(rnd() * 500),
    auditTime: '',
    auditReason: '',
    createTime: iso(-10 * DAY),
  }))
  const agents: AgentRow[] = [
    {
      agentId: 1, userId: 0, name: '岳麓区·王代理', contact: '王代理', phone: '13800000001', agentLevel: 3,
      regionCode: '430104', regionName: '长沙市·岳麓区', commissionRate: 0.02,
      entryBonusFen: 20000, fulfillBonusFen: 50, depositFen: 1000000, status: 1,
      createTime: iso(-30 * DAY),
    },
    // 2 待审核：演示「准入审核」流程
    {
      agentId: 2, userId: 0, name: '雨花区·李代理', contact: '李代理', phone: '13800000002', agentLevel: 3,
      regionCode: '430111', regionName: '长沙市·雨花区', commissionRate: 0.015,
      entryBonusFen: 15000, fulfillBonusFen: 50, depositFen: 500000, status: 0,
      createTime: iso(-3 * DAY),
    },
    // 3 停用：演示「停用 / 恢复 / 解约」流程
    {
      agentId: 3, userId: 0, name: '天心区·张代理', contact: '张代理', phone: '13800000003', agentLevel: 3,
      regionCode: '430103', regionName: '长沙市·天心区', commissionRate: 0.018,
      entryBonusFen: 18000, fulfillBonusFen: 40, depositFen: 800000, status: 2,
      createTime: iso(-20 * DAY),
    },
  ].map((a) => ({
    ...a,
    referralCode: 'AGENT0' + a.agentId,
    settleCycle: 'T+1',
    parentAgentId: 0,
    referralBonusFen: 0,
    boundary: '',
    auditTime: '',
    auditReason: '',
  }))
  /* ---------------- v0.4 D6 平台资金台账（演示数据） ----------------
   * INV-5：Σ(direction × amount_fen) = 末条 balance_fen
   */
  const platformLedger: LedgerRow[] = [
    // 订单 1：¥100 收单 → 平台费 ¥5 → 分销佣金 ¥5 → 代理返点 ¥1
    { id: 1, bizType: 'order_in', orderNo: '20260927151220', shopId: 9, agentId: 1, userId: 0, direction: 1, amountFen: 10000, balanceFen: 10000, reverseOf: 0, remark: '收单入账：高山有机番茄 5斤装', createTime: iso(-16 * DAY + 51220000) },
    { id: 2, bizType: 'platform_fee', orderNo: '20260927151220', shopId: 9, agentId: 1, userId: 0, direction: -1, amountFen: 500, balanceFen: 9500, reverseOf: 0, remark: '平台技术服务费 5%', createTime: iso(-16 * DAY + 51221000) },
    { id: 3, bizType: 'dist_commission', orderNo: '20260927151220', shopId: 9, agentId: 1, userId: 0, direction: -1, amountFen: 500, balanceFen: 9000, reverseOf: 0, remark: '一级分销佣金 5%（冻结 7 天）', createTime: iso(-16 * DAY + 51222000) },
    { id: 4, bizType: 'agent_bonus', orderNo: '20260927151220', shopId: 9, agentId: 1, userId: 0, direction: -1, amountFen: 100, balanceFen: 8900, reverseOf: 0, remark: '区域代理返点 1%（岳麓区·王代理）', createTime: iso(-16 * DAY + 51223000) },
    // 订单 2：¥25.60 收单 → 平台费 ¥1.28 → 分销佣金 ¥1.28
    { id: 5, bizType: 'order_in', orderNo: '20260928150231', shopId: 9, agentId: 1, userId: 0, direction: 1, amountFen: 2560, balanceFen: 11460, reverseOf: 0, remark: '收单入账：高山有机番茄 3斤装 × 2', createTime: iso(-15 * DAY + 54151000) },
    { id: 6, bizType: 'platform_fee', orderNo: '20260928150231', shopId: 9, agentId: 1, userId: 0, direction: -1, amountFen: 128, balanceFen: 11332, reverseOf: 0, remark: '平台技术服务费 5%', createTime: iso(-15 * DAY + 54152000) },
    { id: 7, bizType: 'dist_commission', orderNo: '20260928150231', shopId: 9, agentId: 1, userId: 0, direction: -1, amountFen: 128, balanceFen: 11204, reverseOf: 0, remark: '一级分销佣金 5%（冻结 7 天）', createTime: iso(-15 * DAY + 54153000) },
    // 退款演示：订单 2 用户退款 → 原路退回 ¥25.60
    { id: 8, bizType: 'refund_out', orderNo: '20260928150231', shopId: 9, agentId: 1, userId: 0, direction: -1, amountFen: 2560, balanceFen: 8644, reverseOf: 5, remark: '退款出账（原路退回），冲正 id=5', createTime: iso(-14 * DAY + 58200000) },
    // 人工冲正演示：客服核查发现 id=3 分销佣金多计提 ¥1，冲正补回
    { id: 9, bizType: 'adjust', orderNo: '20260927151220', shopId: 9, agentId: 1, userId: 0, direction: 1, amountFen: 100, balanceFen: 8744, reverseOf: 3, remark: '人工冲正：id=3 分销佣金多计提 ¥1.00，由 superadmin 核查后冲回', createTime: iso(-13 * DAY + 64800000) },
  ]
  /* ---------------- v0.4 M4 分销佣金流水（与 platform_ledger 一一对应） ---------------- */
  const now = Date.now()
  const commissionRecords: CommissionRecordRow[] = [
    // 订单 20260927151220：分销佣金（UNFROZEN，已解冻 → 折爱心值）—— upline 推荐奖励
    { id: 1, orderNo: '20260927151220', orderItemId: 0, fromUserId: 1, toUserId: 2, commissionType: 1, distLevel: 1, agentId: 1, shopId: 9, baseFen: 10000, rate: 0.05, amountFen: 500, status: 1, shareRole: 'upline', freezeUntil: now - 2 * DAY, settleId: '', settleNo: '', createTime: iso(-16 * DAY + 51222000) },
    // 订单 20260927151220：代理返点 1%（SETTLED，已结算）
    { id: 2, orderNo: '20260927151220', orderItemId: 0, fromUserId: 1, toUserId: 0, commissionType: 2, distLevel: 0, agentId: 1, shopId: 9, baseFen: 10000, rate: 0.01, amountFen: 100, status: 2, shareRole: '', freezeUntil: 0, settleId: 'SETTLE-20261001-001', settleNo: 'BANK-2026100101', createTime: iso(-16 * DAY + 51223000) },
    // 订单 20260928150231：分销佣金（FROZEN，冻结中）—— self 推广份额
    { id: 3, orderNo: '20260928150231', orderItemId: 0, fromUserId: 1, toUserId: 2, commissionType: 1, distLevel: 1, agentId: 1, shopId: 9, baseFen: 2560, rate: 0.05, amountFen: 128, status: 0, shareRole: 'self', freezeUntil: now + 5 * DAY, settleId: '', settleNo: '', createTime: iso(-15 * DAY + 54153000) },
    // 订单 20260928150231：退款触发 → 分销佣金失效（INVALID）
    { id: 4, orderNo: '20260928150231', orderItemId: 0, fromUserId: 1, toUserId: 2, commissionType: 1, distLevel: 1, agentId: 1, shopId: 9, baseFen: 2560, rate: 0.05, amountFen: 128, status: 3, shareRole: 'self', freezeUntil: 0, settleId: '', settleNo: '', createTime: iso(-14 * DAY + 58200000) },
  ]
  const distributors: DistributorRow[] = [
    { userId: 2, inviterUserId: 0, inviteCode: 'XZ2026', distLevel: 1, totalCommissionFen: 628, withdrawableFen: 500, status: 1, createTime: iso(-23 * DAY) },
  ]
  /* ---------------- v2.0 分账参数配置（比例一律万分比；selfShare/referrer 互补 80/20） ---------------- */
  const settlementConfigs: SettleConfigRow[] = [
    {
      id: 101, level: 1, scopeId: '0', version: 1,
      config: {
        supplierRateBp: 6800, platformRateBp: 600, promoterRateBp: 2600,
        commissionPoolRateBp: 2000, selfShareRateBp: 8000, referrerRateBp: 2000,
        techFeeMode: 'inside', taxRateBp: 0, settleDays: 7, loveRate: 10,
        exchangeEnabled: 1, exchangeMinFen: 100, exchangeMaxFen: 0,
        noReferrerOwner: '',
      },
      operatorId: 1, operatorName: '超级管理员', createTime: '2026-10-26 10:20:31',
    },
    {
      // L2 品类演示「字段级回退」：只覆盖佣金池与推广员科目，其余字段继承 L1
      id: 110, level: 2, scopeId: 'fruit', version: 1,
      config: {
        supplierRateBp: null, platformRateBp: null, promoterRateBp: 2800,
        commissionPoolRateBp: 2500, selfShareRateBp: null, referrerRateBp: null,
        techFeeMode: '', taxRateBp: null, settleDays: null, loveRate: null,
        exchangeEnabled: null, exchangeMinFen: null, exchangeMaxFen: null,
        noReferrerOwner: '',
      },
      operatorId: 1, operatorName: '超级管理员', createTime: '2026-10-26 14:02:11',
    },
  ]
  /* ---------------- v2.0 结算对账 / 爱心值台账演示数据 ---------------- */
  // 快照 3 条：已分账 / 未配置挂起（带原因）/ 已配置待分账；恒等式 supplier+platform+promoter净 ≡ 行实付
  const chain1 = [
    { level: 1, scopeId: '0', recordId: 101, version: 1, fields: ['supplierRateBp', 'platformRateBp', 'promoterRateBp'] },
  ]
  const settlementSnapshots: SnapshotRow[] = [
    {
      orderNo: '20261026142233', userId: 1001, shopId: 9,
      amountFen: 9600, freightFen: 300, amountMismatchFen: 0,
      supplierFen: 6528, platformFen: 576, promoterFen: 2496, poolFen: 1920,
      subsidyFen: 0, selfBuy: false,
      loveRate: 10, settleDays: 7,
      status: 2, statusText: '已分账', configured: true, holdReason: '',
      settleTime: '2026-10-27 10:00:00', recalcAt: '',
      chain: chain1,
      lines: [
        { goodsId: 1, skuId: 101, goodsName: '高山有机番茄 3 斤装', categoryKey: 'veg', listFen: 9600, deductFen: 0, amountFen: 9600, sourceLevel: 1, chain: chain1, supplierFen: 6528, platformFen: 576, promoterFen: 2496, poolFen: 1920, selfShareRateBp: 8000, referrerRateBp: 2000, loveRate: 10 },
      ],
    },
    {
      orderNo: '20261025130101', userId: 1002, shopId: 9,
      amountFen: 5600, freightFen: 300, amountMismatchFen: 0,
      supplierFen: null, platformFen: null, promoterFen: null, poolFen: null,
      subsidyFen: 0, selfBuy: false,
      loveRate: null, settleDays: null,
      status: 0, statusText: '未配置挂起', configured: false,
      holdReason: '下单时无可用分账配置（挂起，补算回填后自动记账）',
      settleTime: '', recalcAt: '',
      chain: [],
      lines: [
        { goodsId: 2, skuId: 201, goodsName: '散养土鸡蛋 30 枚', categoryKey: 'egg', listFen: 5600, deductFen: 0, amountFen: 5600, sourceLevel: 0, chain: [], supplierFen: null, platformFen: null, promoterFen: null, poolFen: null, selfShareRateBp: null, referrerRateBp: null, loveRate: null },
      ],
    },
    {
      // 自购单：三科目按行原价拆（68/6/26），抵扣 1741（佣金池 20%）只从推广员科目扣净额
      // 恒等式：list 8704 − 抵扣 1741 = 6963 = 供货 5919 + 平台 522 + 推广员净额 522
      orderNo: '20261024091200', userId: 1001, shopId: 9,
      amountFen: 6963, freightFen: 0, amountMismatchFen: 0,
      supplierFen: 5919, platformFen: 522, promoterFen: 522, poolFen: 1741,
      subsidyFen: 1741, selfBuy: true,
      loveRate: 10, settleDays: 7,
      status: 1, statusText: '已配置', configured: true, holdReason: '',
      settleTime: '', recalcAt: '2026-10-26 18:00:00',
      chain: chain1,
      lines: [
        { goodsId: 3, skuId: 301, goodsName: '自购演示商品', categoryKey: 'veg', listFen: 8704, deductFen: 1741, amountFen: 6963, sourceLevel: 1, chain: chain1, supplierFen: 5919, platformFen: 522, promoterFen: 522, poolFen: 1741, selfShareRateBp: 8000, referrerRateBp: 2000, loveRate: 10 },
      ],
    },
  ]
  const merchantSettlements: MerchantSettlementRow[] = [
    { settlementNo: 'MS20261027100001', shopId: 9, shopName: '鲜果园·麓山店', periodStart: '2026-10-27', periodEnd: '2026-10-27', orderCount: 1, gmvFen: 9600, platformFeeFen: 576, distFeeFen: 2496, agentFeeFen: 0, actualFen: 6528, payChannel: 'pending', status: 0, remark: '按结算快照自动分账（推广员科目不进现金）', createTime: '2026-10-27 10:00:01' },
    { settlementNo: 'MS20261026143012', shopId: 9, shopName: '鲜果园·麓山店', periodStart: '2026-10-26', periodEnd: '2026-10-26', orderCount: 1, gmvFen: 8704, platformFeeFen: 522, distFeeFen: 2263, agentFeeFen: 0, actualFen: 5919, payChannel: 'pending', status: 0, remark: '按结算快照自动分账（推广员科目不进现金）', createTime: '2026-10-26 14:30:12' },
    { settlementNo: 'MSR20261025120001', shopId: 9, shopName: '鲜果园·麓山店', periodStart: '2026-10-25', periodEnd: '2026-10-25', orderCount: 1, gmvFen: -5600, platformFeeFen: -336, distFeeFen: -1456, agentFeeFen: 0, deductDebtFen: 0, actualFen: -3808, payChannel: 'pending', sourceType: 'refund_reverse', reverseOf: 'MS20261025120001', status: 3, settleTime: '2026-10-25 12:00:00', remark: '订单全额退款 → 供货方应收回冲', createTime: '2026-10-25 12:00:00' },
  ]
  // 账户恒等式 balance === totalIn − totalOut；余额是「爱心值个数」
  const loveAccounts: LoveAccountRow[] = [
    { userId: 1001, balance: 800, giftBalance: 0, exchangeableBalance: 800, totalIn: 800, totalOut: 0, createTime: '2026-10-20 09:12:00', updateTime: '2026-10-26 10:00:00' },
    { userId: 1002, balance: 120, giftBalance: 0, exchangeableBalance: 120, totalIn: 120, totalOut: 0, createTime: '2026-10-21 14:00:00', updateTime: '2026-10-25 09:00:00' },
    { userId: 1003, balance: 180, giftBalance: 0, exchangeableBalance: 180, totalIn: 300, totalOut: 120, createTime: '2026-10-22 11:30:00', updateTime: '2026-10-27 10:08:00' },
    /*
     * P1 退款回滚/透支追偿演示户：订单 XZ2026112599 退款回收把已发放的 130 爱心值收走，
     * 用户此前已换零钱消耗 → 余额 -100、overdraft 置位
     * （恒等式 totalIn − totalOut = 130 − 230 = -100 仍成立，/love/check 不误报）。
     */
    { userId: 1004, balance: -100, giftBalance: 0, exchangeableBalance: -100, totalIn: 130, totalOut: 230, overdraft: true, createTime: '2026-11-10 09:00:00', updateTime: '2026-11-25 18:20:00' },
  ]
  const loveTxs: LoveTxRow[] = [
    { id: 31, userId: 1001, type: 'commission', direction: 1, amount: 585, balanceAfter: 585, baseFen: 5850, loveRate: 10, refNo: '20261026142233', remark: '订单完成，佣金份额解冻折算爱心值', createTime: '2026-10-26 10:05:11' },
    { id: 32, userId: 1001, type: 'buy_bonus', direction: 1, amount: 215, balanceAfter: 800, baseFen: 7680, loveRate: 10, refNo: '20261024091200', remark: '买货赠送（按实付货款 × 系数）', createTime: '2026-10-26 10:05:12' },
    { id: 33, userId: 1002, type: 'referral', direction: 1, amount: 120, balanceAfter: 120, baseFen: 1200, loveRate: 10, refNo: '20261025130101', remark: '推荐奖励解冻折算爱心值', createTime: '2026-10-25 09:00:00' },
    { id: 34, userId: 1003, type: 'commission', direction: 1, amount: 300, balanceAfter: 300, baseFen: 3000, loveRate: 10, refNo: '20261024090001', remark: '订单完成，佣金份额解冻折算爱心值', createTime: '2026-10-24 09:00:00' },
    { id: 35, userId: 1003, type: 'exchange', direction: -1, amount: 120, balanceAfter: 180, baseFen: 1200, loveRate: 10, refNo: 'EX20261027000045', remark: '兑换零钱 ¥12.00', createTime: '2026-10-27 10:08:00' },
    { id: 36, userId: 1003, type: 'self_deduct', direction: 1, amount: 0, balanceAfter: 300, baseFen: 0, loveRate: 10, refNo: '20261023120000', remark: '（历史流水）自购抵扣，2026-10-27 起不再产生', createTime: '2026-10-23 12:00:00' },
    /* P1 退款回滚演示链：佣金入账 → 换零钱消耗 → 订单退款全额回收 → 余额扣穿（-100） */
    { id: 37, userId: 1004, type: 'commission', direction: 1, amount: 130, balanceAfter: 130, baseFen: 1300, loveRate: 10, refNo: 'XZ2026112599', remark: '订单完成，佣金份额解冻折算爱心值', createTime: '2026-11-20 09:00:00' },
    { id: 38, userId: 1004, type: 'exchange', direction: -1, amount: 100, balanceAfter: 30, baseFen: 1000, loveRate: 10, refNo: 'EX20261122000321', remark: '兑换零钱 ¥10.00', createTime: '2026-11-22 10:00:00' },
    { id: 39, userId: 1004, type: 'refund_reverse', direction: -1, amount: 130, balanceAfter: -100, baseFen: 1300, loveRate: 10, refNo: 'XZ2026112599:commission', remark: '订单 XZ2026112599 退款，收回卖货佣金 130 爱心值', createTime: '2026-11-25 18:20:00' },
  ]
  // 待打款 2 / 已打款 1 / 已拒绝 1；loveAmount === amountFen / 100 × loveRate
  const loveExchanges: LoveExchangeRow[] = [
    { exchangeNo: 'EX20261027000123', userId: 1003, loveAmount: 250, amountFen: 2500, loveRate: 10, channel: 'manual', status: 0, channelNo: '', remark: '', createTime: '2026-10-27 14:08:00', updateTime: '2026-10-27 14:08:00', auditAdminId: 0, auditAdminName: '', auditTime: '' },
    { exchangeNo: 'EX20261027000045', userId: 1003, loveAmount: 120, amountFen: 1200, loveRate: 10, channel: 'manual', status: 0, channelNo: '', remark: '', createTime: '2026-10-27 10:08:00', updateTime: '2026-10-27 10:08:00', auditAdminId: 0, auditAdminName: '', auditTime: '' },
    { exchangeNo: 'EX20261026000031', userId: 1002, loveAmount: 80, amountFen: 800, loveRate: 10, channel: 'manual', status: 1, channelNo: 'BANK20261026888', remark: '', createTime: '2026-10-26 09:12:00', updateTime: '2026-10-26 15:40:00', auditAdminId: 1, auditAdminName: '超级管理员', auditTime: '2026-10-26 15:40:00' },
    { exchangeNo: 'EX20261025000012', userId: 1002, loveAmount: 30, amountFen: 300, loveRate: 10, channel: 'manual', status: 2, channelNo: '', remark: '收款账户信息有误，请修改后重新提交', createTime: '2026-10-25 16:00:00', updateTime: '2026-10-25 17:10:00', auditAdminId: 1, auditAdminName: '超级管理员', auditTime: '2026-10-25 17:10:00' },
  ]
  return {
    version: CURRENT_DB_VERSION,
    goods,
    orders,
    farmers,
    banners,
    contents,
    settlements,
    debts,
    roles,
    admins,
    messages,
    operationLogs,
    materialLogs,
    shops,
    agents,
    platformLedger,
    commissionRecords,
    distributors,
    settlementConfigs,
    settlementSnapshots,
    merchantSettlements,
    loveAccounts,
    loveTxs,
    loveExchanges,
    // 图片曝光卡已下线；exposures 只保存视频加热订单。
    exposures: [],
    storyVideos: [],
    leads: [
      { id: 2, name: '李果商', phone: '13800008888', region: '浏阳市大瑶镇', category: '柑橘', scale: '20 亩', note: '自家果园想上平台', status: 0, followNote: '', followTime: '', followAdminName: '', fromUserId: 1003, createTimeMs: 1793148000000, createTime: '2026-10-28 10:20:00', updateTime: '2026-10-28 10:20:00' },
      { id: 1, name: '王农户', phone: '13800007777', region: '湘西州十八洞村', category: '猕猴桃', scale: '10 亩', note: '想加入平台卖山货', status: 1, followNote: '已电话联系，约定下周看果园', followTime: '2026-10-27 15:30:00', followAdminName: '超级管理员', fromUserId: 1002, createTimeMs: 1792000000000, createTime: '2026-10-26 14:05:00', updateTime: '2026-10-27 15:30:00' },
    ],
    shootTasks: [
      { id: 1, farmerId: 1, goodsId: 0, type: 2, title: '李大哥果园故事视频', note: '竖版 30s，讲采摘', assignee: '小刘', dueDate: '2026-11-05', status: 1, resultNote: '素材已微信传回', resultTime: '2026-10-28 11:40:00', createTime: '2026-10-27 10:00:00', updateTime: '2026-10-28 11:40:00' },
      { id: 2, farmerId: 2, goodsId: 0, type: 1, title: '王阿姨菜地商品图', note: '日光下的成把蔬菜特写', assignee: '', dueDate: '', status: 0, resultNote: '', resultTime: '', createTime: '2026-10-28 09:30:00', updateTime: '2026-10-28 09:30:00' },
    ],
    donations: [
      /* 项目捐赠：拆分恒等式 amountFen = platformFen + merchantFen 逐行成立（勾稽演示数据） */
      { id: 1, donationNo: 'DN20261125101001', userId: 1001, loveAmount: 100, amountFen: 1000, platformFen: 200, merchantFen: 800, loveRate: 10, targetFarmerId: 0, targetProjectId: 1, giftLove: 0, cashLove: 100, welfareLove: 0, merchantGiftFen: 0, merchantCashFen: 800, createTime: '2026-11-25 10:10:01' },
      { id: 2, donationNo: 'DN20261126101002', userId: 1002, loveAmount: 200, amountFen: 2000, platformFen: 400, merchantFen: 1600, loveRate: 10, targetFarmerId: 0, targetProjectId: 1, giftLove: 0, cashLove: 200, welfareLove: 0, merchantGiftFen: 0, merchantCashFen: 1600, createTime: '2026-11-26 10:10:02' },
      /* 定向农户捐赠（welfare 全归商家份额，R3 矩阵）：不进项目勾稽（无项目科目） */
      { id: 3, donationNo: 'DN20261127101003', userId: 1003, loveAmount: 50, amountFen: 500, platformFen: 0, merchantFen: 500, loveRate: 10, targetFarmerId: 2, targetProjectId: 0, giftLove: 0, cashLove: 0, welfareLove: 50, merchantGiftFen: 0, merchantCashFen: 0, createTime: '2026-11-27 10:10:03' },
    ],
    /* P1：公益项目审核 + 风控事件复核种子（函数声明在 createSeed 之后，声明提升可用） */
    charityProjects: seedCharityProjects(),
    riskEvents: seedRiskEvents(),
    /* L4：捐赠协议签署留档演示数据（三条：有效 / 有效 / 已撤回） */
    donationAgreementConsents: [
      { id: 1, userId: 1001, version: 'v1.0', scene: 'donate', ip: '116.52.11.20', ua: 'MicroMessenger/8.0', revoked: 0, revokeTime: 0, createTime: Date.parse('2026-11-25T10:10:01+08:00') },
      { id: 2, userId: 1002, version: 'v1.0', scene: 'donate', ip: '116.52.11.21', ua: 'MicroMessenger/8.0', revoked: 0, revokeTime: 0, createTime: Date.parse('2026-11-26T10:10:02+08:00') },
      { id: 3, userId: 1003, version: 'v1.0', scene: 'donate', ip: '116.52.11.22', ua: 'MicroMessenger/8.0', revoked: 1, revokeTime: Date.parse('2026-11-28T09:00:00+08:00'), createTime: Date.parse('2026-11-27T10:10:03+08:00') },
    ],
    durationOrders: [
      { id: 5, userId: 1002, amount: 0, hours: 3, status: 1, source: 'order', direction: 1, refNo: 'XZ202611120001', remark: '购物实付 ¥32.00，得 3 小时', code: 'GD20261112000105', reviewNote: '', reviewTime: '', reviewAdminId: 0, reviewAdminName: '系统', createTime: '2026-11-12 10:06:00' },
      { id: 4, userId: 1003, amount: 0, hours: 5, status: 1, source: 'admin_grant', direction: 1, refNo: 'GD20261111000204', remark: '公益活动回馈', code: 'GD20261111000204', reviewNote: '', reviewTime: '2026-11-11 15:20:00', reviewAdminId: 1, reviewAdminName: '超级管理员', createTime: '2026-11-11 15:20:00' },
      { id: 1, userId: 1002, amount: 500, hours: 10, status: 0, source: 'love_exchange', direction: 1, refNo: '', remark: '爱心值兑换 10 小时（待审核）', code: '', reviewNote: '', reviewTime: '', reviewAdminId: 0, reviewAdminName: '', createTime: '2026-10-28 09:20:00' },
      { id: 2, userId: 1003, amount: 100, hours: 2, status: 1, source: 'love_exchange', direction: 1, refNo: 'GD20261027000088', remark: '爱心值兑换 2 小时', code: 'GD20261027000088', reviewNote: '', reviewTime: '2026-10-27 16:40:00', reviewAdminId: 1, reviewAdminName: '超级管理员', createTime: '2026-10-27 10:05:00' },
      { id: 3, userId: 1004, amount: 300, hours: 0, status: 2, source: 'love_exchange', direction: 1, refNo: '', remark: '', code: '', reviewNote: '档位已调整，请按新档位重新申请', reviewTime: '2026-10-26 15:00:00', reviewAdminId: 1, reviewAdminName: '超级管理员', createTime: '2026-10-26 11:30:00' },
    ],
    certificates: [
      { id: 2, certNo: 'CERT-2026-0004', userId: 1003, holderName: '爱心用户 5678', type: 1, refNo: 'DN20261027665544', title: '爱心捐赠 20.00 元 · 捐赠证书', issueTime: '2026-10-27 18:05:00', status: 1, revokeNote: '', revokeAdminName: '', createTime: '2026-10-27 18:05:00', amountText: '20.00', partnerSeq: 1047, targetName: '李大哥家庭农场' },
      { id: 3, certNo: 'CERT-2026-0005', userId: 1004, holderName: '爱心用户 9012', type: 1, refNo: 'DN20261028103322', title: '爱心捐赠 1.00 元 · 捐赠证书', issueTime: '2026-10-28 10:33:22', status: 1, revokeNote: '', revokeAdminName: '', createTime: '2026-10-28 10:33:22', amountText: '1.00', partnerSeq: 1048, targetName: '王阿姨蔬菜基地' },
    ],
    bannedWords: [
      '最好', '最佳', '最优', '最强', '最高级', '最低价', '第一', '顶级',
      '国家级', '世界级', '绝无仅有', '独一无二', '史无前例', '万能', '百分百', '100%有效',
      '治疗', '治愈', '根治', '包治百病', '药效', '抗癌', '降血压', '降血糖',
      '增强免疫', '预防疾病', '疗效',
      '微信号', '加微信', '加V', 'QQ号', '联系方式', '扫码加', '私聊',
    ].map((word, index) => ({
      id: index + 1,
      word,
      category: index < 16 ? '极限词' : index < 27 ? '医疗功效' : '站外导流',
      level: 'block' as const,
      enabled: 1,
      createTime: iso(-20 * DAY),
      updateTime: iso(-20 * DAY),
    })),
    seq: { goods: 100, banner: 100, content: 100, role: 100, admin: 100, settlement: 100, debt: 100, shop: 100, agent: 100, platformLedger: 100, commission: 100, settleConfig: 100, loveTx: 40, cert: 3, certNo: 5, project: 3, riskEvent: 2 },
  }
}

/* ---------------- P1 公益项目审核 + 风控事件复核：种子集合 ---------------- */

/** 三种审核状态各一条，让审核列/审核操作/勾稽区块在离线演示里都有数可点 */
function seedCharityProjects(): CharityProjectRow[] {
  return [
    {
      projectId: 1, title: '助残帮扶计划', subTitle: '你捐的每一笔，都变成看得见的帮扶动作',
      cover: '', intro: '残疾人农户最缺的不是订单，而是生产工具和安全防护。本计划把爱心捐赠折算成一项项具体帮扶，每落实一项都在这里公示。',
      goalFen: 30000, outcomes: [], updates: [], status: 1, recommended: true, sort: 0,
      startTime: '', endTime: '', updateTime: '2026-11-20 10:00:00',
      // 存量项目：审核通过（auditStatus 缺失的服务端兜底也是 1）
      auditStatus: 1, auditNote: '', auditTime: '2026-11-01 09:00:00', auditAdminName: '超级管理员',
    },
    {
      projectId: 2, title: '竹编工坊设备更新', subTitle: '为 6 户竹编工坊更换防割设备与分拣台',
      cover: '', intro: '工坊设备老化，亟需更换防割垫与分拣台，预算明细已附。',
      goalFen: 18000, outcomes: [], updates: [], status: 1, recommended: false, sort: 1,
      startTime: '', endTime: '', updateTime: '2026-11-28 15:20:00',
      // 新建待审：C 端不可见，运营端列表可审核
      auditStatus: 0, auditNote: '', auditTime: '', auditAdminName: '',
    },
    {
      projectId: 3, title: '冬日暖心补贴', subTitle: '为特困残疾人家庭发放过冬物资',
      cover: '', intro: '采暖补贴与御寒物资采购计划。',
      goalFen: 9000, outcomes: [], updates: [], status: 1, recommended: false, sort: 2,
      startTime: '', endTime: '', updateTime: '2026-11-27 11:00:00',
      // 已驳回（审核历史演示）：附驳回原因，修改后重新提交会清空这份意见
      auditStatus: 2, auditNote: '资金来源未说明，请补充预算明细后重新提交', auditTime: '2026-11-28 09:30:00', auditAdminName: '超级管理员',
    },
  ]
}

/** 两种复核状态各一条：待复核（新拦截）与已放行（含复核意见/人/时间） */
function seedRiskEvents(): RiskEventRow[] {
  return [
    {
      id: 2, type: 'self_donation', rule: 'SELF_DONATION_DELEGATE', userId: 1003,
      targetFarmerId: 2, targetProjectId: 0, amount: 0, blocked: true,
      createTime: '2026-11-27 15:02:11',
      status: 2, reviewNote: '家人代管误操作，已电话确认非套利', reviewAdminId: 1,
      reviewAdminName: '超级管理员', reviewTime: '2026-11-27 16:40:00',
    },
    {
      id: 1, type: 'self_donation', rule: 'SELF_DONATION_DIRECT', userId: 1002,
      targetFarmerId: 2, targetProjectId: 0, amount: 0, blocked: true,
      createTime: '2026-11-29 09:12:00',
      status: 0, reviewNote: '', reviewAdminId: 0, reviewAdminName: '', reviewTime: '',
    },
  ]
}
/* ---------------- 内容与荣誉（E 批次）：曝光位 / 招商线索 ---------------- */
export interface ExposureRow {
  id: number
  title: string
  image: string
  linkType: 'goods' | 'form' | 'none'
  linkValue: string
  sort: number
  enabled: boolean
  startAt: number
  endAt: number
  viewCount: number
  clickCount: number
  createTime: string
  updateTime: string
}
export interface LeadRow {
  id: number
  name: string
  phone: string
  region: string
  category: string
  scale: string
  note: string
  status: number
  followNote: string
  followTime: string
  followAdminName: string
  fromUserId: number
  createTimeMs: number
  createTime: string
  updateTime: string
}
export const MOCK_DB_KEY = 'mock_db'
/* ---------------- 内容与荣誉（F 批次）：爱心捐赠 ---------------- */

export interface DonationRow {
  id: number
  donationNo: string
  userId: number
  loveAmount: number
  amountFen: number
  platformFen: number
  merchantFen: number
  loveRate: number
  targetFarmerId: number
  createTime: string
  /* P1 勾稽/拆分扩展字段（与 server loveValue 拆分矩阵同口径；mock 存量行为 undefined → 按 0 计） */
  /** 目标公益项目（0 = 公共池/无项目） */
  targetProjectId?: number
  /** 签到积分部分（爱心值个数） */
  giftLove?: number
  /** 可兑爱心值部分（爱心值个数） */
  cashLove?: number
  /** 公益积分部分（爱心值个数，P1 新列） */
  welfareLove?: number
  merchantGiftFen?: number
  merchantCashFen?: number
}

/* ---------------- P1 公益项目审核（charity_projects 审核列契约） ---------------- */

export interface CharityProjectRow {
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
  updateTime: string
  /** 0 待审 / 1 通过 / 2 驳回 */
  auditStatus: number
  auditNote: string
  auditTime: string
  auditAdminName: string
  /** L4 受益农户：逗号分隔 id 串（空 = 未设置）；同时是自捐拦截的判定输入 */
  beneficiaryFarmerIds?: string
}

/* ---------------- L4 爱心捐赠协议签署留档（与 server donationAgreement 同构） ---------------- */

export interface DonationAgreementConsentRow {
  id: number
  userId: number
  version: string
  scene: string
  ip: string
  ua: string
  revoked: number
  revokeTime: number
  createTime: number
}

/* ---------------- P1 风控事件（risk_events + 复核列契约） ---------------- */

export interface RiskEventRow {
  id: number
  type: string
  rule: string
  userId: number
  targetFarmerId: number
  targetProjectId: number
  /** 尝试捐赠个数（拦截发生在金额校验前，多数为 0 = 未知） */
  amount: number
  blocked: boolean
  createTime: string
  /** 0 待复核 / 1 确认违规 / 2 误报放行（P0 存量行 mock 直接带 0） */
  status: number
  reviewNote: string
  reviewAdminId: number
  reviewAdminName: string
  reviewTime: string
}

/* ---------------- 内容与荣誉（F 批次）：公益时长申请 ---------------- */

export interface DurationRow {
  id: number
  userId: number
  /** 历史爱心值兑换消耗（新记录恒 0） */
  amount: number
  /** 公益时长（小时，正数；方向看 direction） */
  hours: number
  /** 0 待审核 / 1 已发放 / 2 已拒绝 */
  status: number
  /** order 购物 / admin_grant 运营发放 / order_refund 退款收回 / love_exchange 历史兑换 / service 服务兑换 */
  source: string
  /** 1 入账 / -1 出账 */
  direction: number
  /** 关联单号（订单号 / 发放编号） */
  refNo: string
  /** 备注：购物金额 / 发放原因 / 退款收回 */
  remark: string
  /** 发放编号（GD+日期+6位） */
  code: string
  reviewNote: string
  reviewTime: string
  reviewAdminId: number
  reviewAdminName: string
  createTime: string
}

/* ---------------- 内容与荣誉（F 批次）：拍摄任务 ---------------- */

export interface ShootTaskRow {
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

/* ---------------- 内容与荣誉（F 批次）：捐赠证书 ---------------- */

export interface CertRow {
  id: number
  /** 编号 CERT-YYYY-XXXX，全局唯一，作废不回收 */
  certNo: string
  /** 持有人账号（0=无账号的持有人） */
  userId: number
  holderName: string
  /** 恒为 1 捐赠证书（其余类型已下线） */
  type: number
  /** 业务单号（捐赠编号，幂等键） */
  refNo: string
  title: string
  issueTime: string
  /** 1 有效 / 0 已作废 */
  status: number
  revokeNote: string
  revokeAdminName: string
  createTime: string
  /** 以下为展示字段：真实后端由 certificate.certView 联查捐赠单/农户，mock 直接存 */
  amountText?: string
  partnerSeq?: number | null
  targetName?: string
}

/** 种子数据结构版本：调整种子数据时递增，使浏览器中的旧缓存自动失效 */
export interface StoryVideoRow {
  storyVideoId: number
  farmerId: number
  shopId: number
  goodsId: number
  displayName: string
  title: string
  description: string
  sourceName: string
  sourceUrl: string
  videoUrl: string
  posterUrl: string
  durationSec: number
  width: number
  height: number
  status: 'uploaded' | 'queued' | 'processing' | 'ready' | 'failed' | 'disabled'
  enabled: boolean
  sort: number
  errorMessage: string
  attemptCount: number
  uploadAdminName: string
  publishTime: number
  createTime: string
  updateTime: string
}

/**
 * mock 数据集版本。
 * 改 seed 结构就要 +1，否则本地已缓存的旧库不会重建 ——
 * v18：店铺新增主体证照字段（2026-11-20），旧库缺字段时列表全是「未登记」。
 */
export const CURRENT_DB_VERSION = 19
