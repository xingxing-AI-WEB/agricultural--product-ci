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

/** 侧栏菜单（按权限过滤后渲染） */
export const MENU_GROUPS: MenuGroup[] = [
  {
    title: '总览',
    items: [{ title: '工作台', path: '/dashboard', permission: PERM.DASHBOARD_VIEW, icon: 'Odometer' }],
  },
  {
    title: '业务管理',
    items: [
      { title: '商品管理', path: '/goods', permission: PERM.GOODS_VIEW, icon: 'Goods' },
      { title: '订单管理', path: '/order', permission: PERM.ORDER_VIEW, icon: 'Tickets' },
      { title: '门店管理', path: '/shop', permission: PERM.SHOP_VIEW, icon: 'Shop' },
      { title: '代理管理', path: '/agent', permission: PERM.AGENT_VIEW, icon: 'Location' },
      { title: '农户管理', path: '/farmer', permission: PERM.FARMER_VIEW, icon: 'User' },
      { title: '履约管理', path: '/fulfill', permission: PERM.ORDER_VIEW, icon: 'Van' },
    ],
  },
  {
    title: '内容与数据',
    items: [
      { title: '助残专区', path: '/charity', permission: PERM.CHARITY_BANNER_VIEW, icon: 'Present' },
      { title: '数据统计', path: '/stats', permission: PERM.STATS_VIEW, icon: 'DataLine' },
    ],
  },
  {
    title: '财务',
    items: [
      { title: '资金台账', path: '/finance', permission: PERM.LEDGER_VIEW, icon: 'Wallet' },
      { title: '结算管理', path: '/settlement', permission: PERM.SETTLEMENT_VIEW, icon: 'Money' },
      { title: '分销佣金', path: '/commission', permission: PERM.COMMISSION_VIEW, icon: 'Coin' },
      { title: '分账参数配置', path: '/fund/settlement-config', permission: PERM.FUND_SETTLEMENT_VIEW, icon: 'Setting' },
      { title: '结算对账', path: '/fund/settlement-audit', permission: PERM.FUND_SETTLEMENT_VIEW, icon: 'DocumentChecked' },
      { title: '爱心值台账', path: '/fund/love', permission: PERM.FUND_LOVE_VIEW, icon: 'Star' },
      { title: '爱心值兑换单', path: '/fund/love-exchange', permission: PERM.FUND_LOVE_VIEW, icon: 'Wallet' },
    ],
  },
  {
    title: '系统',
    items: [
      { title: '消息中心', path: '/message', permission: PERM.MESSAGE_VIEW, icon: 'Bell' },
      { title: '角色管理', path: '/system/role', permission: PERM.ROLE_VIEW, icon: 'Key' },
      { title: '账号管理', path: '/system/admin', permission: PERM.ADMIN_VIEW, icon: 'Avatar' },
      { title: '操作日志', path: '/system/audit', permission: PERM.AUDIT_VIEW, icon: 'Document' },
    ],
  },
]
