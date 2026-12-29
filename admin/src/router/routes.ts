import type { RouteRecordRaw } from 'vue-router'
import { PERM } from '@/config/constants'

export const LOGIN_PATH = '/login'
/** 运营端 / 商家端独立入口（hash 路由：`/#/adm`、`/#/merch`） */
export const ADMIN_PORTAL = '/adm'
export const MERCHANT_PORTAL = '/merch'

export const routes: RouteRecordRaw[] = [
  {
    path: ADMIN_PORTAL,
    name: 'portal-admin',
    component: () => import('@/views/login/index.vue'),
    meta: { public: true, title: '运营人员登录', portal: 'admin' },
  },
  {
    path: MERCHANT_PORTAL,
    name: 'portal-merchant',
    component: () => import('@/views/login/index.vue'),
    meta: { public: true, title: '商家登录', portal: 'merchant' },
  },
  {
    // 兼容旧链接：统一落到运营端入口，保留 query（尤其 redirect=...）
    path: LOGIN_PATH,
    name: 'login',
    redirect: (to) => ({ path: ADMIN_PORTAL, query: to.query }),
    meta: { public: true, title: '登录' },
  },
  {
    path: '/',
    component: () => import('@/layouts/BasicLayout.vue'),
    redirect: '/dashboard',
    children: [
      {
        path: 'dashboard',
        name: 'dashboard',
        component: () => import('@/views/dashboard/index.vue'),
        meta: { title: '工作台', permission: PERM.DASHBOARD_VIEW },
      },
      /* ---- 商家端（AU 角色）：只用这两个独立页，商品/发货复用上面的页面 ---- */
      {
        path: 'merchant/dashboard',
        name: 'merchant-dashboard',
        component: () => import('@/views/merchant/dashboard.vue'),
        meta: { title: '经营工作台', permission: PERM.MERCHANT_VIEW },
      },
      {
        path: 'merchant/shop',
        name: 'merchant-shop',
        component: () => import('@/views/merchant/shop.vue'),
        meta: { title: '店铺设置', permission: PERM.MERCHANT_VIEW },
      },
      {
        path: 'merchant/settlement',
        name: 'merchant-settlement',
        component: () => import('@/views/merchant/settlement.vue'),
        meta: { title: '货款结算', permission: PERM.MERCHANT_VIEW },
      },
      {
        path: 'merchant/stats',
        name: 'merchant-stats',
        component: () => import('@/views/merchant/stats.vue'),
        meta: { title: '数据统计', permission: PERM.MERCHANT_VIEW },
      },
      {
        // 只对助残农户开放（菜单里按 merchantKind 控制）；店铺商家直接访问会拿到 40307
        path: 'merchant/care',
        name: 'merchant-care',
        component: () => import('@/views/merchant/care.vue'),
        meta: { title: '爱心与荣誉', permission: PERM.MERCHANT_VIEW },
      },
      {
        path: 'goods',
        name: 'goods',
        component: () => import('@/views/goods/index.vue'),
        meta: { title: '商品管理', permission: PERM.GOODS_VIEW },
      },
      {
        path: 'goods/edit/:id?',
        name: 'goods-edit',
        component: () => import('@/views/goods/edit.vue'),
        meta: { title: '新增/编辑', permission: [PERM.GOODS_VIEW, PERM.GOODS_SAVE], hidden: true },
      },
      {
        path: 'goods/banned-words',
        name: 'goods-banned-words',
        component: () => import('@/views/goods/banned-words.vue'),
        meta: { title: '违禁词库', permission: PERM.GOODS_VIEW, hidden: true },
      },
      {
        path: 'order',
        name: 'order',
        component: () => import('@/views/order/index.vue'),
        meta: { title: '订单管理', permission: PERM.ORDER_VIEW },
      },
      {
        path: 'order/detail/:orderNo',
        name: 'order-detail',
        component: () => import('@/views/order/detail.vue'),
        meta: { title: '订单详情', permission: PERM.ORDER_VIEW, hidden: true },
      },
      {
        path: 'farmer',
        name: 'farmer',
        component: () => import('@/views/farmer/index.vue'),
        meta: { title: '农户管理', permission: PERM.FARMER_VIEW },
      },
      {
        path: 'farmer/detail/:id',
        name: 'farmer-detail',
        component: () => import('@/views/farmer/detail.vue'),
        meta: { title: '农户详情', permission: PERM.FARMER_VIEW, hidden: true },
      },
      {
        // 用户聚合（只读）：其余台账都是业务对象视角，只有这一页是「人」的视角
        path: 'users',
        name: 'users',
        component: () => import('@/views/user/index.vue'),
        meta: { title: '用户查询', permission: PERM.USER_VIEW },
      },
      {
        path: 'user/:userId',
        name: 'user-detail',
        component: () => import('@/views/user/detail.vue'),
        meta: { title: '用户详情', permission: PERM.USER_VIEW, hidden: true },
      },
      {
        path: 'stores',
        name: 'stores',
        component: () => import('@/views/store/index.vue'),
        meta: { title: '店铺管理', permission: PERM.SHOP_VIEW },
      },
      {
        path: 'pickup-points',
        name: 'pickup-points',
        component: () => import('@/views/store/pickup.vue'),
        meta: { title: '履约点管理', permission: PERM.SHOP_VIEW },
      },
      {
        path: 'shop',
        name: 'shop',
        component: () => import('@/views/shop/index.vue'),
        meta: { title: '旧店铺管理', permission: PERM.SHOP_VIEW, hidden: true },
      },
      {
        path: 'freight',
        name: 'freight',
        component: () => import('@/views/freight/index.vue'),
        meta: { title: '运费模板', permission: PERM.SHOP_VIEW },
      },
      {
        path: 'finance',
        name: 'finance',
        component: () => import('@/views/finance/index.vue'),
        meta: { title: '资金台账', permission: PERM.LEDGER_VIEW },
      },
      {
        path: 'stats',
        name: 'stats',
        component: () => import('@/views/stats/index.vue'),
        meta: { title: '数据统计', permission: PERM.STATS_VIEW },
      },
      {
        path: 'fulfill',
        name: 'fulfill',
        component: () => import('@/views/fulfill/index.vue'),
        meta: { title: '发货与收货', permission: PERM.ORDER_VIEW },
      },
      {
        path: 'commission',
        name: 'commission',
        component: () => import('@/views/commission/index.vue'),
        meta: { title: '分销佣金', permission: PERM.COMMISSION_VIEW },
      },
      {
        path: 'settlement',
        name: 'settlement',
        component: () => import('@/views/settlement/index.vue'),
        meta: { title: '结算管理', permission: PERM.SETTLEMENT_VIEW },
      },
      {
        path: 'fund/settlement-config',
        name: 'fund-settlement-config',
        component: () => import('@/views/fund/settlement-config.vue'),
        meta: { title: '分账参数配置', permission: PERM.FUND_SETTLEMENT_VIEW },
      },
      {
        path: 'fund/settlement-audit',
        name: 'fund-settlement-audit',
        component: () => import('@/views/fund/settlement-audit.vue'),
        meta: { title: '结算对账', permission: PERM.FUND_SETTLEMENT_VIEW },
      },
      {
        path: 'fund/love',
        name: 'fund-love',
        component: () => import('@/views/fund/love.vue'),
        meta: { title: '爱心值台账', permission: PERM.FUND_LOVE_VIEW },
      },
      {
        path: 'fund/love-exchange',
        name: 'fund-love-exchange',
        component: () => import('@/views/fund/love-exchange.vue'),
        meta: { title: '爱心值兑换单', permission: PERM.FUND_LOVE_VIEW },
      },
      {
        // 爱心捐赠台账（F 批次，只读）
        path: 'fund/donation',
        name: 'fund-donation',
        component: () => import('@/views/fund/donation.vue'),
        meta: { title: '爱心捐赠台账', permission: PERM.FUND_DONATION_VIEW },
      },
      {
        // 公益时长台账（购物自动发放 + 运营发放；仅保留历史兑换单审核）
        path: 'fund/duration',
        name: 'fund-duration',
        component: () => import('@/views/fund/duration.vue'),
        meta: { title: '公益时长台账', permission: PERM.FUND_DURATION_VIEW },
      },
      {
        // 自捐拦截复核（P1）：商家自捐拦截事件的 B 端复核页
        path: 'fund/risk-events',
        name: 'fund-risk-events',
        component: () => import('@/views/fund/risk-events.vue'),
        meta: { title: '自捐拦截复核', permission: PERM.FUND_RISK_VIEW },
      },
      {
        path: 'content/story-videos',
        name: 'content-story-videos',
        component: () => import('@/views/content/story-videos.vue'),
        meta: { title: '短视频内容', permission: PERM.FARMER_STORY_EDIT },
      },
      {
        path: 'charity/projects',
        name: 'charity-projects',
        component: () => import('@/views/charity/projects.vue'),
        meta: { title: '助残项目', permission: PERM.CHARITY_CONTENT_VIEW },
      },
      {
        path: 'content/exposure-orders',
        name: 'content-exposure-orders',
        component: () => import('@/views/content/exposure-orders.vue'),
        meta: { title: '视频加热订单', permission: PERM.CONTENT_EXPOSURE_VIEW },
      },
      {
        // 内容数据看板（S3/C3）：故事流完播/停留/进店/下单归因 + 视频加热 ROI
        path: 'content/content-stats',
        name: 'content-content-stats',
        component: () => import('@/views/content/content-stats.vue'),
        meta: { title: '内容数据看板', permission: PERM.STATS_VIEW },
      },
      {
        // 拍摄任务（F 批次，2026-10-28）
        path: 'content/shoot',
        name: 'content-shoot',
        component: () => import('@/views/content/shoot.vue'),
        meta: { title: '拍摄任务', permission: PERM.CONTENT_SHOOT_VIEW },
      },
      {
        // 短视频内容管理（问题10/11：状态筛选栏换行 + 失败态阻断绑定/发布）
        path: 'content/video',
        name: 'content-video',
        component: () => import('@/views/content/video.vue'),
        meta: { title: '短视频管理', permission: PERM.CONTENT_VIDEO_VIEW },
      },
      {
        // 捐赠证书（F 批次：2026-11-02 收口为捐赠场景，只保留捐赠证书）
        path: 'content/cert',
        name: 'content-cert',
        component: () => import('@/views/content/cert.vue'),
        meta: { title: '捐赠证书', permission: PERM.CONTENT_CERT_VIEW },
      },
      {
        /* 内容审核（设计稿 A40）：跨商品/视频/评价的违禁词命中聚合与审核留痕 */
        path: 'content/audit',
        name: 'content-audit',
        component: () => import('@/views/content/audit.vue'),
        meta: { title: '内容审核', permission: PERM.CONTENT_AUDIT_VIEW },
      },
      {
        path: 'message',
        name: 'message',
        component: () => import('@/views/message/index.vue'),
        meta: { title: '消息中心', permission: PERM.MESSAGE_VIEW },
      },
      {
        path: 'system/role',
        name: 'system-role',
        component: () => import('@/views/system/role.vue'),
        meta: { title: '角色管理', permission: PERM.ROLE_VIEW },
      },
      {
        path: 'system/admin',
        name: 'system-admin',
        component: () => import('@/views/system/admin.vue'),
        meta: { title: '账号管理', permission: PERM.ADMIN_VIEW },
      },
      {
        path: 'system/audit',
        name: 'system-audit',
        component: () => import('@/views/system/audit.vue'),
        meta: { title: '操作日志', permission: PERM.AUDIT_VIEW },
      },
      {
        /* 协议同意记录（2026-12-10）：合规自证材料，只读 */
        path: 'system/agreement',
        name: 'system-agreement',
        component: () => import('@/views/system/agreement.vue'),
        meta: { title: '协议同意记录', permission: PERM.AGREEMENT_VIEW },
      },
      {
        /* 平台设置（设计稿 A45）：全站级配置，单行表 */
        path: 'system/platform-settings',
        name: 'system-platform-settings',
        component: () => import('@/views/system/platform-settings.vue'),
        meta: { title: '平台设置', permission: PERM.ADMIN_VIEW },
      },
      {
        /* 爱心值规则（设计稿 A44）：爱心值口径的独立入口，
           数据复用 settlement-config 的 L1 记录，不另建表/接口 */
        path: 'fund/love-rules',
        name: 'fund-love-rules',
        component: () => import('@/views/fund/love-rules.vue'),
        meta: { title: '爱心值规则', permission: PERM.FUND_SETTLEMENT_VIEW },
      },
      /*
       * 403 / 404：设计稿 A29 是「侧栏 + 顶栏 + 内容区」的完整外壳，
       * 所以放进 BasicLayout 的 children，而不是顶层独立路由（那样会渲染成空白页）。
       * meta.public 保留：未登录访问也直接展示错误页，不跳登录。
       */
      {
        path: '403',
        name: 'forbidden',
        component: () => import('@/views/error/403.vue'),
        meta: { public: true, title: '无权限' },
      },
      {
        path: ':pathMatch(.*)*',
        name: 'not-found',
        component: () => import('@/views/error/404.vue'),
        meta: { public: true, title: '页面不存在' },
      },
    ],
  },
]
