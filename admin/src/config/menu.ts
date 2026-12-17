import { PERM } from './constants'

export interface MenuItem {
  title: string
  path: string
  permission?: string
  icon: string
}

export interface MenuGroup {
  title: string
  items: MenuItem[]
}

/**
 * 侧栏菜单（按权限过滤后渲染）
 *
 * 分组按「分账配置页原型」导航结构对齐：人和货 / 钱 / 内容与荣誉 / 支撑。
 * 「内容与荣誉」组：短视频内容、助残项目、视频加热订单、拍摄任务与证书。
 * 原型中仍未实现的项（代发布 / 证书模板 / 捐赠管理）
 * 见 docs/specs/spec-content-honor-f-v1.md 排期——逐项随 F 批次补齐，不造空壳。
 *
 * 注：店铺管理 /shop 曾在此隐藏，现已恢复显示（下方 MENU_GROUPS「人和货」组保留该项）。
 *
 * 2026-11-11：代理管理已彻底下线 —— 页面、路由、API、后端路由文件、权限码均已删除，
 * 不再保留 XZ_AGENT_ENABLED 恢复开关。
 * 同日助残专区重新开放，但只保留“助残项目”；Banner 和专区图文内容管理已移除。
 */
export const MENU_GROUPS: MenuGroup[] = [
  {
    title: '人和货',
    items: [
      { title: '商品管理', path: '/goods', permission: PERM.GOODS_VIEW, icon: 'Goods' },
      { title: '农户管理', path: '/farmer', permission: PERM.FARMER_VIEW, icon: 'User' },
      { title: '用户查询', path: '/users', permission: PERM.USER_VIEW, icon: 'Search' },
      { title: '店铺管理', path: '/stores', permission: PERM.SHOP_VIEW, icon: 'Shop' },
      { title: '履约点管理', path: '/pickup-points', permission: PERM.SHOP_VIEW, icon: 'Location' },
      { title: '运费模板', path: '/freight', permission: PERM.SHOP_VIEW, icon: 'Van' },
      { title: '订单管理', path: '/order', permission: PERM.ORDER_VIEW, icon: 'Tickets' },
      { title: '发货与收货', path: '/fulfill', permission: PERM.ORDER_VIEW, icon: 'Van' },
    ],
  },
  {
    title: '钱',
    items: [
      { title: '分账参数配置', path: '/fund/settlement-config', permission: PERM.FUND_SETTLEMENT_VIEW, icon: 'Setting' },
      { title: '结算管理', path: '/settlement', permission: PERM.SETTLEMENT_VIEW, icon: 'Money' },
      { title: '分销佣金', path: '/commission', permission: PERM.COMMISSION_VIEW, icon: 'Coin' },
      { title: '资金台账', path: '/finance', permission: PERM.LEDGER_VIEW, icon: 'Wallet' },
      { title: '结算对账', path: '/fund/settlement-audit', permission: PERM.FUND_SETTLEMENT_VIEW, icon: 'DocumentChecked' },
      { title: '爱心值台账', path: '/fund/love', permission: PERM.FUND_LOVE_VIEW, icon: 'Star' },
      { title: '爱心值规则', path: '/fund/love-rules', permission: PERM.FUND_SETTLEMENT_VIEW, icon: 'Setting' },
      { title: '爱心值兑换单', path: '/fund/love-exchange', permission: PERM.FUND_LOVE_VIEW, icon: 'Handbag' },
      { title: '爱心捐赠台账', path: '/fund/donation', permission: PERM.FUND_DONATION_VIEW, icon: 'Present' },
      { title: '公益时长台账', path: '/fund/duration', permission: PERM.FUND_DURATION_VIEW, icon: 'AlarmClock' },
      { title: '自捐拦截复核', path: '/fund/risk-events', permission: PERM.FUND_RISK_VIEW, icon: 'Warning' },
    ],
  },
  {
    title: '内容与荣誉',
    items: [
      { title: '短视频内容', path: '/content/story-videos', permission: PERM.FARMER_STORY_EDIT, icon: 'VideoCamera' },
      { title: '助残项目', path: '/charity/projects', permission: PERM.CHARITY_CONTENT_VIEW, icon: 'Present' },
      { title: '视频加热订单', path: '/content/exposure-orders', permission: PERM.CONTENT_EXPOSURE_VIEW, icon: 'Tickets' },
      { title: '内容数据看板', path: '/content/content-stats', permission: PERM.STATS_VIEW, icon: 'DataAnalysis' },
      { title: '拍摄任务', path: '/content/shoot', permission: PERM.CONTENT_SHOOT_VIEW, icon: 'Camera' },
      { title: '短视频管理', path: '/content/video', permission: PERM.CONTENT_VIDEO_VIEW, icon: 'VideoCamera' },
      { title: '捐赠证书', path: '/content/cert', permission: PERM.CONTENT_CERT_VIEW, icon: 'Postcard' },
      { title: '内容审核', path: '/content/audit', permission: PERM.GOODS_VIEW, icon: 'Warning' },
    ],
  },
  {
    title: '支撑',
    items: [
      { title: '工作台', path: '/dashboard', permission: PERM.DASHBOARD_VIEW, icon: 'Odometer' },
      { title: '数据统计', path: '/stats', permission: PERM.STATS_VIEW, icon: 'DataLine' },
      { title: '消息中心', path: '/message', permission: PERM.MESSAGE_VIEW, icon: 'Bell' },
      { title: '角色管理', path: '/system/role', permission: PERM.ROLE_VIEW, icon: 'Key' },
      { title: '账号管理', path: '/system/admin', permission: PERM.ADMIN_VIEW, icon: 'Avatar' },
      { title: '操作日志', path: '/system/audit', permission: PERM.AUDIT_VIEW, icon: 'Document' },
      /* 协议同意记录（2026-12-10）：合规自证材料，只读 */
      { title: '协议同意记录', path: '/system/agreement', permission: PERM.AGREEMENT_VIEW, icon: 'Tickets' },
      { title: '平台设置', path: '/system/platform-settings', permission: PERM.ADMIN_VIEW, icon: 'Setting' },
    ],
  },
]


/**
 * 商家端菜单（AU 角色）
 *
 * 只放商家真正会用的几件事：看经营、上货、看单、发货、看数、收钱、改店铺设置。
 * 刻意不复用运营端菜单再过滤 —— 商家看到「结算管理 / 系统管理」这些
 * 即便点不进去也是噪音，还会让他怀疑自己是不是进错了后台。
 *
 * 路径上商品、订单、发货复用运营端页面（同一套组件 + 后端数据域隔离），
 * 不复制第二份列表页：复制出来的两份迟早会走样。
 */
const MERCHANT_MENU_GROUPS: MenuGroup[] = [
  {
    title: '我的店',
    items: [
      { title: '经营工作台', path: '/merchant/dashboard', permission: PERM.MERCHANT_VIEW, icon: 'Odometer' },
      { title: '商品管理', path: '/goods', permission: PERM.GOODS_VIEW, icon: 'Goods' },
      { title: '订单管理', path: '/order', permission: PERM.ORDER_VIEW, icon: 'Tickets' },
      { title: '订单发货', path: '/fulfill', permission: PERM.ORDER_VIEW, icon: 'Van' },
      { title: '数据统计', path: '/merchant/stats', permission: PERM.MERCHANT_VIEW, icon: 'DataLine' },
      { title: '到账记录', path: '/merchant/settlement', permission: PERM.MERCHANT_VIEW, icon: 'Wallet' },
      { title: '店铺设置', path: '/merchant/shop', permission: PERM.MERCHANT_VIEW, icon: 'Setting' },
    ],
  },
]

/**
 * 「爱心与荣誉」
 *
 * 平台口径是「商家 = 助残农户」，所以这一项对**所有商家**都成立，不再按店铺/农户区分。
 * 店铺商家没关联农户档案时，页面自己给空态（linked=false），不需要菜单层先猜。
 */
const MERCHANT_CARE_ITEM: MenuItem = {
  title: '爱心与荣誉',
  path: '/merchant/care',
  permission: PERM.MERCHANT_VIEW,
  icon: 'Star',
}

/** 按账号身份选菜单：商家一套，平台一套，互不掺杂 */
export function buildMenuGroups(isMerchant: boolean): MenuGroup[] {
  if (!isMerchant) return MENU_GROUPS
  const items = MERCHANT_MENU_GROUPS[0].items.slice()
  // 插在「货款结算」之前：先看荣誉，再看钱；用路径定位而不是硬编码下标
  const at = items.findIndex((it) => it.path === '/merchant/settlement')
  items.splice(at < 0 ? items.length : at, 0, MERCHANT_CARE_ITEM)
  return [{ title: MERCHANT_MENU_GROUPS[0].title, items }]
}
