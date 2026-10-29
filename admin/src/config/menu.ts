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
 * 「内容与荣誉」组：E 批次（曝光位、线索池）+ F 批次（拍摄任务）。
 * 原型中仍未实现的项（代发布 / 志愿时长 / 证书模板 / 捐赠管理）
 * 见 docs/specs/spec-content-honor-f-v1.md 排期——逐项随 F 批次补齐，不造空壳。
 *
 * 已隐藏（v2 小程序暂不需要，路由保留可直连，恢复 = 加回一行）：
 * - 门店管理 /shop    —— C 端已无门店浏览（附近门店下线），快递费由种子数据配置
 * - 代理管理 /agent   —— v2 无代理界面；区域代理 2% 仅是资金口径，数据不动
 * - 助残专区 /charity —— v2 首页是故事流，Banner/内容暂无 C 端展示位
 */
export const MENU_GROUPS: MenuGroup[] = [
  {
    title: '人和货',
    items: [
      { title: '商品管理', path: '/goods', permission: PERM.GOODS_VIEW, icon: 'Goods' },
      { title: '农户管理', path: '/farmer', permission: PERM.FARMER_VIEW, icon: 'User' },
      { title: '门店管理', path: '/shop', permission: PERM.SHOP_VIEW, icon: 'Shop' },
      { title: '运费模板', path: '/freight', permission: PERM.SHOP_VIEW, icon: 'Van' },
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
      { title: '爱心值兑换单', path: '/fund/love-exchange', permission: PERM.FUND_LOVE_VIEW, icon: 'Handbag' },
      { title: '爱心捐赠台账', path: '/fund/donation', permission: PERM.FUND_DONATION_VIEW, icon: 'Present' },
      { title: '公益时长审核', path: '/fund/duration', permission: PERM.FUND_DURATION_VIEW, icon: 'AlarmClock' },
    ],
  },
  {
    title: '内容与荣誉',
    items: [
      { title: '线索池', path: '/content/leads', permission: PERM.LEAD_VIEW, icon: 'Connection' },
      { title: '曝光位管理', path: '/content/exposure', permission: PERM.CONTENT_EXPOSURE_VIEW, icon: 'Picture' },
      { title: '曝光位订单', path: '/content/exposure-orders', permission: PERM.CONTENT_EXPOSURE_VIEW, icon: 'Tickets' },
      { title: '拍摄任务', path: '/content/shoot', permission: PERM.CONTENT_SHOOT_VIEW, icon: 'Camera' },
      { title: '荣誉证书', path: '/content/cert', permission: PERM.CONTENT_CERT_VIEW, icon: 'Postcard' },
    ],
  },
  {
    title: '支撑',
    items: [
      { title: '工作台', path: '/dashboard', permission: PERM.DASHBOARD_VIEW, icon: 'Odometer' },
      { title: '订单管理', path: '/order', permission: PERM.ORDER_VIEW, icon: 'Tickets' },
      { title: '履约管理', path: '/fulfill', permission: PERM.ORDER_VIEW, icon: 'Van' },
      { title: '数据统计', path: '/stats', permission: PERM.STATS_VIEW, icon: 'DataLine' },
      { title: '消息中心', path: '/message', permission: PERM.MESSAGE_VIEW, icon: 'Bell' },
      { title: '角色管理', path: '/system/role', permission: PERM.ROLE_VIEW, icon: 'Key' },
      { title: '账号管理', path: '/system/admin', permission: PERM.ADMIN_VIEW, icon: 'Avatar' },
      { title: '操作日志', path: '/system/audit', permission: PERM.AUDIT_VIEW, icon: 'Document' },
    ],
  },
]
