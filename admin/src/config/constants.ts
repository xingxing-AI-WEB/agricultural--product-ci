/**
 * 全局业务常量（单一数据源）
 * 与《乡善集-运营端开发设计文档》第 11 章、wx-app/config/index.js 口径保持一致。
 */

/** 金额与阈值（一律以「分」为单位） */
export const BIZ = {
  /** 待接单超时：按支付时间起算 24 小时（v0.4 社区履约口径） */
  ACCEPT_TIMEOUT_MS: 24 * 60 * 60 * 1000,
  /** 催付：同订单最多 2 次，15 分钟 / 2 小时（主文档 Q13） */
  URGE_MAX_TIMES: 2,
  URGE_INTERVALS_MIN: [15, 120],
  /** 认证材料 24 小时内删除或匿名化（主文档 Q8 / C-1） */
  MATERIAL_RETENTION_MS: 24 * 60 * 60 * 1000,
  /** 列表分页 */
  PAGE_SIZE: 20,
  /**
   * QA 严重项：与 server/src/rules.js 的 MAX_PAGE_SIZE(50) 对齐。
   * 此前写 100，服务端 paginate 静默截到 50 —— 前端以为拿到 100 条、下拉以为能选 200 个，
   * 实际都只有前 50。单一来源必须与服务端一致。
   */
  MAX_PAGE_SIZE: 50,
  /** 导出同步上限（超出走异步任务） */
  EXPORT_SYNC_LIMIT: 50000,
  /** Banner 规格（主文档 Q20 待设计确认，先按默认常量） */
  BANNER_RATIO: '750×300',
  BANNER_MAX_SIZE_MB: 0.5,
  /** 商品轮播图上限 */
  GOODS_SWIPER_LIMIT: 5,
  /** 超管账号数上限（主文档 Q8） */
  SUPER_ADMIN_LIMIT: 2,
} as const

/** 一级分类（7 类，Q14 不做二级） */
export interface CategoryItem {
  categoryKey: string
  name: string
  natureCode: 'primary' | 'processed_food' | 'craft'
}

export const CATEGORIES: CategoryItem[] = [
  { categoryKey: 'veg', name: '时令蔬菜', natureCode: 'primary' },
  { categoryKey: 'fruit', name: '新鲜水果', natureCode: 'primary' },
  { categoryKey: 'grain', name: '粮油作物', natureCode: 'primary' },
  { categoryKey: 'egg', name: '散养禽蛋', natureCode: 'primary' },
  { categoryKey: 'wild_fresh', name: '山野鲜货', natureCode: 'primary' },
  { categoryKey: 'grain_processed', name: '米面粮油制品', natureCode: 'processed_food' },
  { categoryKey: 'dry', name: '腌制与干货', natureCode: 'processed_food' },
  { categoryKey: 'honey', name: '蜂蜜及蜂产品', natureCode: 'processed_food' },
  { categoryKey: 'cooked', name: '熟食与烘焙', natureCode: 'processed_food' },
  { categoryKey: 'sauce', name: '调味酱料', natureCode: 'processed_food' },
  { categoryKey: 'beverage', name: '饮品', natureCode: 'processed_food' },
  { categoryKey: 'hand', name: '手工编织', natureCode: 'craft' },
  { categoryKey: 'textile_craft', name: '布艺', natureCode: 'craft' },
  { categoryKey: 'wood_craft', name: '木作', natureCode: 'craft' },
  { categoryKey: 'craft_accessory', name: '饰品', natureCode: 'craft' },
  { categoryKey: 'other_craft', name: '其他手作', natureCode: 'craft' },
]

export const CATEGORY_MAP: Record<string, string> = CATEGORIES.reduce(
  (acc, cur) => {
    acc[cur.categoryKey] = cur.name
    return acc
  },
  {} as Record<string, string>,
)

export const CATEGORIES_BY_NATURE: Record<string, CategoryItem[]> = CATEGORIES.reduce(
  (acc, cur) => {
    ;(acc[cur.natureCode] ||= []).push(cur)
    return acc
  },
  {} as Record<string, CategoryItem[]>,
)

/** 订单状态机（0–6，两端同一映射） */
export type Tone = 'g' | 'o' | 'r' | 'b' | 'n'

export interface OrderStatusMeta {
  text: string
  tone: Tone
  adminActions: string[]
}

export const ORDER_STATUS: Record<number, OrderStatusMeta> = {
  0: { text: '待付款', tone: 'o', adminActions: ['urge'] },
  1: { text: '待发货', tone: 'b', adminActions: [] },
  2: { text: '待收货', tone: 'n', adminActions: [] },
  3: { text: '已完成', tone: 'g', adminActions: [] },
  4: { text: '已取消', tone: 'n', adminActions: [] },
  5: { text: '售后中', tone: 'r', adminActions: ['aftersale'] },
  6: { text: '已退款', tone: 'n', adminActions: [] },
}

/** 运营端订单列表 Tab（沿用设计稿 6 项） */
export const ORDER_TABS = [
  { key: 'all', name: '全部', status: null as number | null },
  { key: 'pay', name: '待付款', status: 0 },
  { key: 'ship', name: '待发货', status: 1 },
  { key: 'receive', name: '待收货', status: 2 },
  { key: 'done', name: '已完成', status: 3 },
  { key: 'aftersale', name: '售后', status: 5 },
]

/** 时间筛选 */
export const TIME_RANGES = [
  { key: '7d', name: '近 7 天', days: 7 },
  { key: '30d', name: '近 30 天', days: 30 },
  { key: 'month', name: '本月', days: 0 },
  { key: 'custom', name: '自定义', days: -1 },
]

/** 农户认证状态 */
export const CERT_STATUS: Record<number, { text: string; tone: Tone }> = {
  0: { text: '待审核', tone: 'o' },
  1: { text: '已认证', tone: 'g' },
  2: { text: '已驳回', tone: 'r' },
}

/** 残疾类型（列表仅展示类型，展示层脱敏硬要求） */
export const DISABILITY_TYPES = ['肢体残疾', '听力障碍', '言语残疾', '视力残疾']

/** 残疾等级 1–4（1 级最重），与 server/src/rules.js 同源 */
export const DISABILITY_LEVELS = ['1级', '2级', '3级', '4级']

/** 农户认证材料类型（与 server/src/rules.js FARMER_MATERIAL_TYPES 同源） */
export const FARMER_MATERIAL_TYPES = [
  { key: 'id_card_front', name: '身份证正面', required: true },
  { key: 'id_card_back', name: '身份证反面', required: true },
  { key: 'disability_card', name: '残疾人证', required: true },
  { key: 'food_license', name: '食品加工资质', required: false },
  { key: 'village_proof', name: '村委会证明', required: false },
  { key: 'gov_recommend', name: '政府推荐文件', required: false },
  { key: 'farm_photo', name: '种植养殖 / 制作实拍', required: false },
]

/** 经营类型已于 2026-11-06 删除；保留空数组兼容仍引用它的旧页面 */
export const MANAGE_TYPES: string[] = []

/** Banner 位置与跳转类型（主文档 Q7） */
export const BANNER_POSITIONS = [
  { key: 'home_main', name: '首页主 Banner' },
  { key: 'charity', name: '专区 Banner' },
]

export const BANNER_LINK_TYPES = [
  { key: 'goods', name: '商品' },
  { key: 'category', name: '分类' },
  { key: 'content', name: '内容' },
  { key: 'url', name: '外链' },
]

/** 专区内容类型 */
export const CONTENT_TYPES = ['助残手作故事', '农户故事', '专题报告']

/**
 * 内容状态：0 草稿 / 1 已发布 / 2 已撤回；审核：0 待审核 / 1 通过 / 2 驳回
 *
 * 问题6 根因（2026-11-27 查实）：这里原写作「已下线」，而项目有明文合规扫描
 * （admin/运营端改动文档-v2.0.md:129「运营端所有用户可见文案里不能有
 * 提现 / 兑现金 / **下线** / 团队 / 志愿北京」，docs/ui-design-system-v1.html:226 同款禁语表）。
 * 运营在结算/欠款页看到的「下线」就是这个状态文案泄漏过去被误认的。
 * 合规词改为「已撤回」，与商品的「上架/下架」区分开。
 */
export const CONTENT_STATUS: Record<number, { text: string; tone: Tone }> = {
  0: { text: '草稿', tone: 'n' },
  1: { text: '已发布', tone: 'g' },
  2: { text: '已撤回', tone: 'n' },
}

export const AUDIT_STATUS: Record<number, { text: string; tone: Tone }> = {
  0: { text: '待审核', tone: 'o' },
  1: { text: '审核通过', tone: 'g' },
  2: { text: '审核驳回', tone: 'r' },
}

/** 结算单状态 */
export const SETTLEMENT_STATUS: Record<number, { text: string; tone: Tone }> = {
  0: { text: '待确认', tone: 'o' },
  1: { text: '已确认', tone: 'b' },
  2: { text: '已打款', tone: 'n' },
  3: { text: '已结算', tone: 'g' },
}

/** 欠款挂账状态 */
export const DEBT_STATUS: Record<number, { text: string; tone: Tone }> = {
  0: { text: '挂账中', tone: 'o' },
  1: { text: '已抵扣', tone: 'g' },
  2: { text: '追讨中', tone: 'r' },
  3: { text: '已核销', tone: 'n' },
}

/* ---------------- v0.4 社区电商：履约 ---------------- */

/**
 * 履约方式文案（批次 4：履约只剩全国快递）。
 * 1 = 历史自提单的业务不认值，label 仅用于历史数据兜底显示，不允许新单出现。
 */
export const FULFILL_TYPE_LABEL: Record<number, string> = {
  1: '到店自提（历史订单）',
  2: '快递配送',
}

/* ---------------- v0.4 M4 一级分销（口径与后端 config.js 一致） ---------------- */

/**
 * 佣金状态（单轨口径：解冻时按汇率折算爱心值，现金侧不另发佣金，无「提现」态）
 */
export const COMMISSION_STATUS: Record<number, { text: string; tone: Tone }> = {
  0: { text: '冻结中', tone: 'o' },
  1: { text: '已解冻', tone: 'g' },
  2: { text: '已结算', tone: 'b' },
  3: { text: '已失效', tone: 'n' },
}

/** 佣金类型 */
export const COMMISSION_TYPE: Record<number, string> = {
  1: '分销佣金',
  // 2 区域代理佣金已下线：历史数据由后端硬过滤，不再展示
  3: '发货补贴',
  4: '入驻奖励',
  5: '拉新奖励',
}

/** 份额角色（与后端 distribute.SHARE_ROLE_TEXT 同源）：同一佣金池在「本人 / 上级」之间的两半 */
export const COMMISSION_SHARE_ROLE: Record<string, string> = {
  self: '推广份额',
  upline: '推荐奖励',
}

/** 招商线索状态（E 批次）：2/3 为终态，后端 40081 锁定 */
export const LEAD_STATUS: Record<number, { text: string; tone: Tone }> = {
  0: { text: '待跟进', tone: 'o' },
  1: { text: '已联系', tone: 'b' },
  2: { text: '已入驻', tone: 'g' },
  3: { text: '无效', tone: 'n' },
}

/** 拍摄任务状态（F 批次）：0→1→2 正向，0/1→3 作废，2 为终态（40082 锁定） */
export const SHOOT_STATUS: Record<number, { text: string; tone: Tone }> = {
  0: { text: '待拍摄', tone: 'o' },
  1: { text: '已回传', tone: 'b' },
  2: { text: '已采用', tone: 'g' },
  3: { text: '已作废', tone: 'n' },
}

/** 公益时长申请状态（F 批次，与后端 DURATION_STATUS 同源） */
export const DURATION_STATUS: Record<number, { text: string; tone: Tone }> = {
  0: { text: '待审核', tone: 'o' },
  1: { text: '已发放', tone: 'g' },
  2: { text: '已拒绝', tone: 'r' },
}

/** 捐赠证书类型（2026-11-02 收口：只保留捐赠证书，与后端 CERT_TYPE 同源） */
export const CERT_TYPE: Record<number, string> = {
  1: '捐赠感谢卡',
}

/** 捐赠证书状态（作废不回收编号；注意与农户认证 CERT_STATUS 区分） */
export const HONOR_CERT_STATUS: Record<number, { text: string; tone: Tone }> = {
  1: { text: '有效', tone: 'g' },
  0: { text: '已作废', tone: 'n' },
}

/** 拍摄任务类型（F 批次） */
export const SHOOT_TYPE: Record<number, string> = {
  1: '商品图',
  2: '故事视频',
  3: '布景',
}

/** 曝光位跳转类型 */
export const EXPOSURE_LINK_TYPE: Record<string, string> = {
  goods: '商品详情',
  form: '供货表单',
  none: '纯展示',
}

/* ---------------- v0.4 D7 店铺管理 ---------------- */

/** 店铺状态（与后端 config.js BIZ.enums.shopStatus 同源） */
export const SHOP_STATUS: Record<number, { text: string; tone: Tone }> = {
  0: { text: '待审核', tone: 'o' },
  1: { text: '营业中', tone: 'g' },
  2: { text: '已驳回', tone: 'r' },
  3: { text: '已停业', tone: 'n' },
}

/** 店铺类型（与后端 mp.shop.js SHOP_TYPE_LABEL 同源） */
export const SHOP_TYPE: Record<number, string> = {
  1: '社区水果店',
  2: '便利店',
  3: '农场直供点',
  4: '直供服务点',
}

/** 店铺类型选项（用于筛选与表单） */
export const SHOP_TYPE_OPTIONS = [
  { key: '1', name: '社区水果店' },
  { key: '2', name: '便利店' },
  { key: '3', name: '农场直供点' },
  { key: '4', name: '直供服务点' },
]

/* ---------------- v0.4 D6/D7 资金台账 ---------------- */

/** 台账业务类型文案（与后端 config.js BIZ.enums.ledgerBizType 同源；withdraw 为历史枚举位，单轨下不再产生新记录） */
export const LEDGER_BIZ_TYPE: Record<string, string> = {
  order_in: '买家付款',
  refund_out: '退款',
  platform_fee: '平台服务费',
  dist_commission: '分享成交奖励',
  shop_settle: '店铺结算',
  charity_pool: '公益池',
  freight_settle: '运费结算',
  love_exchange_out: '爱心值换零钱',
  withdraw: '历史提现',
  adjust: '账目更正',
}

/** 台账业务类型选项（用于筛选） */
export const LEDGER_BIZ_TYPE_OPTIONS = [
  { key: 'order_in', name: '买家付款' },
  { key: 'refund_out', name: '退款' },
  { key: 'platform_fee', name: '平台服务费' },
  { key: 'dist_commission', name: '分享成交奖励' },
  { key: 'shop_settle', name: '店铺结算' },
  { key: 'charity_pool', name: '公益池' },
  { key: 'freight_settle', name: '运费结算' },
  { key: 'love_exchange_out', name: '爱心值换零钱' },
  { key: 'withdraw', name: '历史提现' },
  { key: 'adjust', name: '账目更正' },
]

/** 台账方向：1 入账 / -1 出账 */
export const LEDGER_DIRECTION: Record<number, { text: string; tone: Tone }> = {
  1: { text: '钱增加', tone: 'g' },
  [-1]: { text: '钱减少', tone: 'o' },
}

/**
 * 消息类型
 *
 * 运营端消息中心按业务来源分 6 类：
 * - cert/order/fund/goods：认证、订单、资金、商品；
 * - lead：小程序「供货入驻」表单提交的招商线索（原线索池页面已下线，
 *   联系方式直接写在消息正文，点开不跳转死链接）；
 * - content：视频加热订单等内容运营提醒。
 */
export const MESSAGE_TYPES = [
  { key: 'cert', name: '认证' },
  { key: 'order', name: '订单' },
  { key: 'fund', name: '资金' },
  { key: 'goods', name: '商品' },
  { key: 'lead', name: '招商线索' },
  { key: 'content', name: '内容加热' },
]

/** 退款原因（与用户端一致） */
export const REFUND_REASONS = [
  '拍错了 / 不想要了',
  '商品变质或损坏',
  '商品与描述不符',
  '配送超时未送达',
  '其他原因',
]

/* -------------------------------------------------------------------------- */
/*                              权限码与权限树                                 */
/* -------------------------------------------------------------------------- */

export const PERM = {
  DASHBOARD_VIEW: 'dashboard:view',
  /* 商家端（AU 角色）：与运营端同一套权限体系，数据域由后端 merchantScope 收窄到本店 */
  MERCHANT_VIEW: 'merchant:merchant:view',
  MERCHANT_SHOP_SAVE: 'merchant:shop:save',
  GOODS_VIEW: 'goods:goods:view',
  GOODS_SAVE: 'goods:goods:save',
  GOODS_STATUS: 'goods:goods:status',
  GOODS_ONBEHALF: 'goods:goods:onbehalf',
  ORDER_VIEW: 'order:order:view',
  ORDER_URGE: 'order:order:urge',
  ORDER_AFTERSALE: 'order:order:aftersale',
  /* 查看完整收件人姓名/手机号/地址：客服回电与核对地址必需，与「查看订单」分开授权 */
  ORDER_CONTACT_VIEW: 'order:contact:view',
  FARMER_VIEW: 'farmer:farmer:view',
  FARMER_AUDIT: 'farmer:farmer:audit',
  FARMER_SAVE: 'farmer:farmer:save',
  FARMER_EXPORT: 'farmer:farmer:export',
  FARMER_MATERIAL_VIEW: 'farmer:material:view',
  CHARITY_BANNER_VIEW: 'charity:banner:view',
  CHARITY_BANNER_SAVE: 'charity:banner:save',
  CHARITY_BANNER_STATUS: 'charity:banner:status',
  CHARITY_CONTENT_VIEW: 'charity:content:view',
  CHARITY_CONTENT_SAVE: 'charity:content:save',
  CHARITY_CONTENT_PUBLISH: 'charity:content:publish',
  STATS_VIEW: 'stats:stats:view',
  STATS_DRILL: 'stats:stats:drill',
  SETTLEMENT_VIEW: 'settlement:settlement:view',
  SETTLEMENT_EXPORT: 'settlement:settlement:export',
  SETTLEMENT_CONFIRM: 'settlement:settlement:confirm',
  SETTLEMENT_DEBT_VIEW: 'settlement:debt:view',
  MESSAGE_VIEW: 'message:message:view',
  ROLE_VIEW: 'system:role:view',
  ROLE_SAVE: 'system:role:save',
  ROLE_ASSIGN: 'system:role:assign',
  ADMIN_VIEW: 'system:admin:view',
  ADMIN_SAVE: 'system:admin:save',
  AUDIT_VIEW: 'system:audit:view',
  MATERIAL_LOG_VIEW: 'system:material-log:view',
  /* 协议同意记录（2026-12-10）：只读合规自证材料 */
  AGREEMENT_VIEW: 'agreement:view',
  /* ---------------- v0.4 社区电商：履约 + 一级分销 ---------------- */
  FULFILL_ACCEPT: 'order:fulfill:accept',
  // order:fulfill:verify 已随自提核销一起删除（批次 4）
  COMMISSION_VIEW: 'fund:commission:view',
  /* ---------------- v2.0 分账参数配置 / 爱心值台账 ---------------- */
  FUND_SETTLEMENT_VIEW: 'fund:settlement:view',
  FUND_SETTLEMENT_EDIT: 'fund:settlement:edit',
  FUND_LOVE_VIEW: 'fund:love:view',
  /** 处理换零钱（打款/拒绝）：与 view 分离——把爱心值负债变成现金流出，只给超管 */
  FUND_LOVE_EXCHANGE: 'fund:love:exchange',
  /** 手动发放爱心值（仅超管，测试造数 / 客服补偿） */
  FUND_LOVE_GRANT: 'fund:love:grant',
  /* ---------------- v0.4 D7 店铺管理 ---------------- */
  SHOP_VIEW: 'shop:shop:view',
  SHOP_SAVE: 'shop:shop:save',
  SHOP_AUDIT: 'shop:shop:audit',
  SHOP_STATUS: 'shop:shop:status',
  /* ---------------- E 批次 内容与荣誉：曝光位 / 招商线索 ---------------- */
  CONTENT_EXPOSURE_VIEW: 'content:exposure:view',
  CONTENT_EXPOSURE_EDIT: 'content:exposure:edit',
  LEAD_VIEW: 'lead:view',
  LEAD_FOLLOW: 'lead:follow',
  /* ---------------- F 批次 内容与荣誉：拍摄任务流 ---------------- */
  CONTENT_SHOOT_VIEW: 'content:shoot:view',
  CONTENT_SHOOT_EDIT: 'content:shoot:edit',
  /** 短视频内容管理（问题10/11）：查看列表 / 绑定、发布、重转、停用 */
  CONTENT_VIDEO_VIEW: 'content:video:view',
  CONTENT_VIDEO_EDIT: 'content:video:edit',
  /**
   * 内容审核（A40，2026-12-04）：从 goods:goods:view 拆出的专属码。
   * 复用 goods:goods:view 会让 AU（商家）角色天然有权限进平台内容审核页，
   * 看到全平台商品/视频/评价的违规明细 —— 跨商户数据泄露。
   */
  CONTENT_AUDIT_VIEW: 'content:audit:view',
  CONTENT_AUDIT_EDIT: 'content:audit:edit',
  /* ---------------- F 批次 代发布：故事文案代编辑 ---------------- */
  FARMER_STORY_EDIT: 'farmer:story:edit',
  /* ---------------- F 批次：捐赠证书 ---------------- */
  CONTENT_CERT_VIEW: 'content:cert:view',
  CONTENT_CERT_EDIT: 'content:cert:edit',
  /* ---------------- F 批次：爱心捐赠台账 ---------------- */
  FUND_DONATION_VIEW: 'fund:donation:view',
  /* ---------------- P1 风控复核（自捐拦截 / 退款回滚 / 透支追偿） ---------------- */
  /** 查看风控事件与退款回滚（审计角色可给） */
  FUND_RISK_VIEW: 'fund:risk:view',
  /** 复核/处置风控事件（仅超管）：定性 + 追偿登记 */
  FUND_RISK_DISPOSE: 'fund:risk:dispose',
  /** 公益项目审核（超管+运营）：项目先审后上 C 端 */
  CHARITY_PROJECT_AUDIT: 'charity:project:audit',
  /* ---------------- 公益时长台账（2026-11-12：购物自动发放 + 运营发放） ---------------- */
  FUND_DURATION_VIEW: 'fund:duration:view',
  /** 审核历史爱心值兑换单（存量待审核单专用） */
  FUND_DURATION_EDIT: 'fund:duration:edit',
  /** 运营端直接发放公益时长 */
  FUND_DURATION_GRANT: 'fund:duration:grant',
  /* ---------------- v0.4 D6/D7 资金台账 ---------------- */
  LEDGER_VIEW: 'finance:ledger:view',
  LEDGER_EXPORT: 'finance:ledger:export',
  LEDGER_ADJUST: 'finance:ledger:adjust',
  /* ---------------- 用户聚合（只读）：跨台账按 userId 找到同一个人 ---------------- */
  USER_VIEW: 'user:user:view',
} as const

/** 全部权限码 */
export const ALL_PERMISSIONS: string[] = Object.values(PERM)

export interface PermNode {
  label: string
  code?: string
  children?: PermNode[]
}

/** 三级权限树：模块 → 对象 → 动作 */
export const PERMISSION_TREE: PermNode[] = [
  {
    label: '总览',
    children: [{ label: '工作台', children: [{ label: '查看', code: PERM.DASHBOARD_VIEW }] }],
  },
  {
    label: '商家端',
    children: [
      { label: '经营工作台', children: [{ label: '查看', code: PERM.MERCHANT_VIEW }] },
      { label: '店铺设置', children: [{ label: '保存', code: PERM.MERCHANT_SHOP_SAVE }] },
    ],
  },
  {
    label: '业务管理',
    children: [
      {
        label: '商品管理',
        children: [
          { label: '查看', code: PERM.GOODS_VIEW },
          { label: '新增/编辑', code: PERM.GOODS_SAVE },
          { label: '上架/下架', code: PERM.GOODS_STATUS },
          { label: '代改农户商品', code: PERM.GOODS_ONBEHALF },
        ],
      },
      {
        label: '订单管理',
        children: [
          { label: '查看', code: PERM.ORDER_VIEW },
          { label: '催付', code: PERM.ORDER_URGE },
          { label: '售后处理', code: PERM.ORDER_AFTERSALE },
          { label: '查看完整收件信息', code: PERM.ORDER_CONTACT_VIEW },
          /*
           * 2026-12-14 回归补齐：这两个码在服务端权限树里早就有，
           * 前端 PERM 常量与页面的 v-perm 也都用着，但没进这棵树 ——
           * 结果「快递发货」「佣金台账」对非超管角色永远授不到（门禁检查发现）。
           */
          { label: '快递发货', code: PERM.FULFILL_ACCEPT },
          { label: '佣金台账', code: PERM.COMMISSION_VIEW },
        ],
      },
      {
        label: '店铺管理',
        children: [
          { label: '查看', code: PERM.SHOP_VIEW },
          { label: '新增/编辑', code: PERM.SHOP_SAVE },
          { label: '入驻审核', code: PERM.SHOP_AUDIT },
          { label: '启停店铺', code: PERM.SHOP_STATUS },
        ],
      },
      {
        label: '资金台账',
        children: [
          { label: '查看', code: PERM.LEDGER_VIEW },
          { label: '导出', code: PERM.LEDGER_EXPORT },
          { label: '人工冲正', code: PERM.LEDGER_ADJUST },
        ],
      },
      {
        label: '农户管理',
        children: [
          { label: '查看（脱敏）', code: PERM.FARMER_VIEW },
          { label: '认证审核', code: PERM.FARMER_AUDIT },
          { label: '代建/重置入驻', code: PERM.FARMER_SAVE },
          { label: '导出名单', code: PERM.FARMER_EXPORT },
          { label: '查看认证材料（敏感）', code: PERM.FARMER_MATERIAL_VIEW },
          { label: '代编辑故事文案（代发布）', code: PERM.FARMER_STORY_EDIT },
        ],
      },
      {
        // 只读聚合：客服按昵称/ID 找到同一个人，看全各台账；发放与打款仍在各自模块
        label: '用户查询',
        children: [{ label: '查看用户聚合', code: PERM.USER_VIEW }],
      },
    ],
  },
  {
    label: '内容与数据',
    children: [
      {
        // 与 server/src/adminRules.js 的「助残专区」组对齐：此前前端树整组缺失，
        // 角色编辑器勾不到 charity:* —— 这里补上项目审核要用到的核心码
        label: '助残专区',
        children: [
          /*
           * 2026-12-14 回归补齐：服务端树里有这三条 Banner 权限与「内容发布/撤回」，
           * 前端缺 → 慈善 Banner 上下架、内容发布对非超管完全不可用。
           * 文案与顺序对齐 server/src/adminRules.js。
           */
          { label: 'Banner 查看', code: PERM.CHARITY_BANNER_VIEW },
          { label: 'Banner 编辑', code: PERM.CHARITY_BANNER_SAVE },
          { label: 'Banner 上下架', code: PERM.CHARITY_BANNER_STATUS },
          { label: '内容查看', code: PERM.CHARITY_CONTENT_VIEW },
          { label: '内容编辑', code: PERM.CHARITY_CONTENT_SAVE },
          { label: '内容发布/撤回', code: PERM.CHARITY_CONTENT_PUBLISH },
          { label: '公益项目审核', code: PERM.CHARITY_PROJECT_AUDIT },
          /*
           * 内容审核（设计稿 A40）：2026-12-04 起的专属码。
           * 原先复用 goods:goods:view，而商家（AU）角色持有该码 →
           * 商家能进平台内容审核页看到全平台违规明细，所以必须独立成码；
           * 但独立之后一直没进前端树，等于只有超管能用。
           */
          { label: '内容审核查看', code: PERM.CONTENT_AUDIT_VIEW },
          { label: '内容审核处置', code: PERM.CONTENT_AUDIT_EDIT },
        ],
      },
      {
        label: '数据统计',
        children: [
          { label: '查看', code: PERM.STATS_VIEW },
          { label: '数字下钻', code: PERM.STATS_DRILL },
        ],
      },
    ],
  },
  {
    label: '财务',
    children: [
      {
        label: '结算管理',
        children: [
          { label: '查看结算单', code: PERM.SETTLEMENT_VIEW },
          { label: '导出结算单', code: PERM.SETTLEMENT_EXPORT },
          { label: '标记已结算', code: PERM.SETTLEMENT_CONFIRM },
          { label: '查看欠款挂账', code: PERM.SETTLEMENT_DEBT_VIEW },
        ],
      },
      {
        label: '分账参数配置',
        children: [
          { label: '查看配置', code: PERM.FUND_SETTLEMENT_VIEW },
          { label: '修改配置 / 回滚', code: PERM.FUND_SETTLEMENT_EDIT },
        ],
      },
      {
        label: '结算对账',
        children: [{ label: '查看快照与商家台账', code: PERM.FUND_SETTLEMENT_VIEW }],
      },
      {
        label: '爱心值台账',
        children: [
          { label: '查看账户与流水', code: PERM.FUND_LOVE_VIEW },
          { label: '处理换零钱（打款/拒绝）', code: PERM.FUND_LOVE_EXCHANGE },
          { label: '查看捐赠台账', code: PERM.FUND_DONATION_VIEW },
          { label: '查看公益时长台账', code: PERM.FUND_DURATION_VIEW },
          { label: '审核历史兑换单（发放/拒绝）', code: PERM.FUND_DURATION_EDIT },
          { label: '发放公益时长', code: PERM.FUND_DURATION_GRANT },
          { label: '发放爱心值（仅超管）', code: PERM.FUND_LOVE_GRANT },
          { label: '查看风控事件与退款回滚', code: PERM.FUND_RISK_VIEW },
          { label: '复核/处置风控事件（仅超管）', code: PERM.FUND_RISK_DISPOSE },
        ],
      },
    ],
  },
  {
    // 内容与荣誉（E 批次）：曝光位与线索池组成供货人入驻漏斗
    label: '内容与荣誉',
    children: [
      {
        label: '曝光位管理',
        children: [
          { label: '查看', code: PERM.CONTENT_EXPOSURE_VIEW },
          { label: '新增/编辑/启停/删除', code: PERM.CONTENT_EXPOSURE_EDIT },
        ],
      },
      {
        label: '线索池',
        children: [
          { label: '查看', code: PERM.LEAD_VIEW },
          { label: '跟进（状态流转/备注）', code: PERM.LEAD_FOLLOW },
        ],
      },
      {
        label: '拍摄任务',
        children: [
          { label: '查看', code: PERM.CONTENT_SHOOT_VIEW },
          { label: '派单/回传/采用/作废', code: PERM.CONTENT_SHOOT_EDIT },
          { label: '短视频查看', code: PERM.CONTENT_VIDEO_VIEW },
          { label: '短视频绑定/发布/重转/停用', code: PERM.CONTENT_VIDEO_EDIT },
        ],
      },
      {
        label: '捐赠证书',
        children: [
          { label: '查看台账', code: PERM.CONTENT_CERT_VIEW },
          { label: '补发/作废', code: PERM.CONTENT_CERT_EDIT },
        ],
      },
    ],
  },
  {
    label: '系统',
    children: [
      { label: '消息中心', children: [{ label: '查看', code: PERM.MESSAGE_VIEW }] },
      {
        label: '角色管理',
        children: [
          { label: '查看', code: PERM.ROLE_VIEW },
          { label: '新建/编辑', code: PERM.ROLE_SAVE },
          { label: '分配角色', code: PERM.ROLE_ASSIGN },
        ],
      },
      {
        label: '账号管理',
        children: [
          { label: '查看', code: PERM.ADMIN_VIEW },
          { label: '新建/编辑', code: PERM.ADMIN_SAVE },
        ],
      },
      {
        label: '审计',
        children: [
          { label: '操作日志', code: PERM.AUDIT_VIEW },
          { label: '材料访问记录', code: PERM.MATERIAL_LOG_VIEW },
          { label: '协议同意记录', code: PERM.AGREEMENT_VIEW },
        ],
      },
    ],
  },
]

/** 扁平化权限树 → 全部权限码（用于「全选」） */
export function flattenPermCodes(nodes: PermNode[] = PERMISSION_TREE): string[] {
  const out: string[] = []
  const walk = (list: PermNode[]) => {
    list.forEach((n) => {
      if (n.code) out.push(n.code)
      if (n.children?.length) walk(n.children)
    })
  }
  walk(nodes)
  return out
}

/** 「运营专员」默认角色权限（演示用） */
export const OPERATOR_PERMISSIONS: string[] = [
  PERM.DASHBOARD_VIEW,
  PERM.GOODS_VIEW,
  PERM.GOODS_STATUS,
  PERM.GOODS_SAVE,
  PERM.GOODS_ONBEHALF,
  PERM.ORDER_VIEW,
  PERM.ORDER_URGE,
  /* 客服回电要用完整手机号：默认给运营专员，但每次查看都会落操作日志 */
  PERM.ORDER_CONTACT_VIEW,
  PERM.FULFILL_ACCEPT,
  PERM.FARMER_VIEW,
  PERM.CHARITY_BANNER_VIEW,
  PERM.CHARITY_CONTENT_VIEW,
  PERM.CHARITY_CONTENT_SAVE,
  PERM.STATS_VIEW,
  PERM.MESSAGE_VIEW,
  /* v0.4 D7 店铺管理：演示用，授予查看 + 编辑 + 审核 + 启停 */
  PERM.SHOP_VIEW,
  PERM.SHOP_SAVE,
  PERM.SHOP_AUDIT,
  PERM.SHOP_STATUS,
  /* v0.4 D6/D7 资金台账：演示用，授予查看 + 导出（人工冲正仅 SUPER_ADMIN） */
  PERM.LEDGER_VIEW,
  PERM.LEDGER_EXPORT,
  /* 结算单 / 分账配置与快照：只读。确认结算、改配置、人工冲正仍仅 SUPER_ADMIN */
  PERM.SETTLEMENT_VIEW,
  PERM.FUND_SETTLEMENT_VIEW,
  /* E/F 批次 内容与荣誉：曝光位 / 线索池 / 拍摄任务（与 server seed OPERATOR 同步） */
  PERM.CONTENT_EXPOSURE_VIEW,
  PERM.CONTENT_EXPOSURE_EDIT,
  PERM.LEAD_VIEW,
  PERM.LEAD_FOLLOW,
  PERM.CONTENT_SHOOT_VIEW,
  PERM.CONTENT_SHOOT_EDIT,
  PERM.CONTENT_VIDEO_VIEW,
  PERM.CONTENT_VIDEO_EDIT,
  PERM.FARMER_STORY_EDIT,
  PERM.FUND_DONATION_VIEW,
  PERM.FUND_DURATION_VIEW,
  PERM.FUND_DURATION_EDIT,
  PERM.FUND_DURATION_GRANT,
  PERM.CONTENT_CERT_VIEW,
  PERM.CONTENT_CERT_EDIT,
  /* 公益项目审核（与 server seed OPERATOR 同步：保存即通过，见计划 T3.1 授权表） */
  PERM.CHARITY_PROJECT_AUDIT,
  /* 用户聚合（只读，与 server seed OPERATOR 同步） */
  PERM.USER_VIEW,
]

/* ---------------- v2.0 分账参数配置 / 结算快照 / 爱心值台账 ---------------- */

/** 结算快照状态（与后端 settlementSnapshot.STATUS 同源） */
export const SNAPSHOT_STATUS: Record<number, { text: string; tone: Tone }> = {
  0: { text: '未配置挂起', tone: 'r' },
  1: { text: '已配置', tone: 'b' },
  2: { text: '已分账', tone: 'g' },
  3: { text: '已回冲', tone: 'n' },
}

/** 爱心值流水类型（与后端 loveValue.TX_TYPE 同源） */
export const LOVE_TX_TYPE: Record<string, string> = {
  commission: '卖货佣金',
  referral: '推荐奖励',
  first_order: '首单奖励',
  daily_stay: '每日暖心',
  self_deduct: '历史自购抵扣',
  buy_bonus: '买货赠送（已下线）',
  exchange: '兑换消耗',
  exchange_refund: '兑换退回',
  refund_reverse: '退款回收',
  donate: '爱心捐赠',
  duration: '公益时长',
  admin_grant: '运营发放',
  // QA 一般项：以下 6 种服务端会产出（loveValue.js TX_TYPE_TEXT），
  // 前端字典此前缺失 —— 列表里只能退化成显示英文 key。
  donation_income_cash: '爱心捐赠收入',
  donation_income_gift: '公益积分收入',
  exposure: '视频加热',
  exposure_refund: '视频加热退回',
  order_deduct: '购物抵扣',
  order_deduct_refund: '购物抵扣退回',
}

/** 配置层级 */
export const SETTLE_LEVEL: Record<number, string> = { 1: '全局', 2: '品类', 3: '单品' }

/** 技术服务费口径 */
export const TECH_FEE_MODES = [
  { key: 'inside', name: '含在平台服务费内' },
  { key: 'separate', name: '单独收取' },
]

/** 无推荐人时佣金池归属（'' 有意义 = 挂起，不能被 compact 丢掉） */
export const NO_REFERRER_OWNERS = [
  { key: '', name: '暂不决定（挂起）' },
  { key: 'platform', name: '归平台' },
  { key: 'supplier', name: '归供货方' },
  // 问题7：`charity`（归公益池）口径已下线（2026-11-27）——它与爱心值台账的捐赠账
  // （loveValue.donateApply 的 platformFen/merchantFen 20%/80%）不是同一本账，
  // 混在一起会产生「既算佣金池归属、又算慈善支出」的脏数据。这里从可选项里移除。
  // 历史配置里若已存 `charity`，读取时按 NO_REFERRER_OWNER_LEGACY 映射回显，不许静默丢值。
]

/** 历史 `charity` 归属值的回显映射（问题7）：只用于展示，不再接受新写入 */
export const NO_REFERRER_OWNER_LEGACY: Record<string, string> = {
  charity: '归平台（公益池已停用）',
}
