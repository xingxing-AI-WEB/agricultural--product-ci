/** 工作台（/admin/dashboard/*） */

const adminRules = require('../../adminRules');
const util = require('../../util');

function delta(cur, prev) {
  if (!prev) return cur > 0 ? 100 : 0;
  return adminRules.round2(((cur - prev) / prev) * 100);
}

/**
 * 工作台是「跨模块聚合页」，入口权限只到 dashboard:view。
 * 各数据块必须再按模块权限裁剪，否则审核员能借工作台看到订单、买家与销售额。
 */
function can(ctx, perm) {
  return adminRules.hasPermission(ctx.d, ctx.admin, perm);
}

module.exports = {
  'GET /api/admin/dashboard/kpi': {
    auth: 'admin',
    perm: 'dashboard:view',
    handle: function (ctx) {
      const d = ctx.d;
      const canOrder = can(ctx, 'order:order:view');
      const canStats = can(ctx, 'stats:stats:view');
      const out = { scope: { order: canOrder, stats: canStats } };
      if (canOrder) {
        const todayKey = adminRules.dayKey(Date.now());
        const yestKey = adminRules.dayKey(Date.now() - 86400000);
        const today = d.orders.filter(function (o) {
          return adminRules.dayKey(o.createTime) === todayKey && Number(o.status) !== 4;
        });
        const yesterday = d.orders.filter(function (o) {
          return adminRules.dayKey(o.createTime) === yestKey && Number(o.status) !== 4;
        });
        const todaySales = today.filter(adminRules.isSalesOrder);
        const yesterdaySales = yesterday.filter(adminRules.isSalesOrder);
        const sum = function (list) { return list.reduce(function (s, o) { return s + o.payAmount; }, 0); };
        const pending = d.orders.filter(function (o) { return o.status === 1; });
        out.todayOrder = today.length;
        out.todayOrderDelta = delta(today.length, yesterday.length);
        out.todayAmountFen = sum(todaySales);
        out.todayAmountDelta = delta(sum(todaySales), sum(yesterdaySales));
        out.pendingAccept = pending.length;
        out.pendingAcceptOverdue = pending.filter(function (o) {
          return adminRules.isAcceptOverdue(o, d);
        }).length;
      }
      if (canStats) {
        const stat = adminRules.platformStat(d);
        out.charityIncomeTotalFen = stat.incomeTotal;
        out.farmerCount = stat.farmerCount;
        out.villageCount = stat.villageCount;
      }
      return out;
    },
  },

  'GET /api/admin/dashboard/trend': {
    auth: 'admin',
    perm: 'dashboard:view',
    handle: function (ctx) {
      // 无统计权限返回空图，避免把销售额趋势间接暴露出去
      if (!can(ctx, 'stats:stats:view')) return { dates: [], amounts: [], orders: [] };
      return adminRules.trendData(ctx.d, parseInt(ctx.q.days, 10) || 14);
    },
  },

  'GET /api/admin/dashboard/category-pie': {
    auth: 'admin',
    perm: 'dashboard:view',
    handle: function (ctx) {
      if (!can(ctx, 'stats:stats:view')) return [];
      return adminRules.categoryPie(ctx.d);
    },
  },

  'GET /api/admin/dashboard/todo': {
    auth: 'admin',
    perm: 'dashboard:view',
    handle: function (ctx) {
      const d = ctx.d;
      const canOrder = can(ctx, 'order:order:view') || can(ctx, 'order:fulfill:accept');
      const canFarmer = can(ctx, 'farmer:farmer:view');
      const canGoods = can(ctx, 'goods:goods:view');
      const canDuration = can(ctx, 'fund:duration:view');
      const pending = d.orders.filter(function (o) { return o.status === 1; });
      const overdue = pending.filter(function (o) { return adminRules.isAcceptOverdue(o, d); });
      /*
       * 临近超时（F6）：已进入「超时提醒」窗口但还没超时的单。
       * 这是运营配置 overtimeRemindHours 真正生效的地方 —— 改造前该字段只保存展示，
       * 工作台只有一个「超时 N 笔」的滞后数字，等它变红时发货时限早就过了。
       */
      const platformConfig = require('../../platformConfig');
      const warning = pending.filter(function (o) {
        const sla = platformConfig.shipSla(o, d, Date.now());
        return !!(sla && sla.warn);
      });
      // 待审核农户 = 种子库里待审核 + 小程序端刚提交的
      const waitAudit = d.farmers.filter(function (f) { return f.certStatus === 0; });
      const selfPending = d.farmerSelf && d.farmerSelf.certStatus === 0;
      const items = [];
      if (canOrder && pending.length) {
        const earliest = pending.map(function (o) { return o.createTime; }).sort()[0];
        items.push({
          type: 'order',
          title: pending.length + ' 笔订单待发货',
          desc: '最早 ' + adminRules.dayKey(earliest) + ' 下单 · 超时 ' + overdue.length + ' 笔' +
            (warning.length ? ' · 临近超时 ' + warning.length + ' 笔' : ''),
          targetPage: '/fulfill',
        });
      }
      /*
       * 临近超时单独一条待办：与「待发货」分开展示，运营才能按紧急度处理。
       * 只列进入提醒窗口的单，数量与时逐单明细由 /admin/fulfill 列表按同一口径渲染。
       */
      if (canOrder && warning.length) {
        const tightest = warning.map(function (o) {
          return platformConfig.shipSla(o, d, Date.now());
        }).filter(Boolean).sort(function (a, b) { return a.remainMs - b.remainMs; })[0];
        const remainH = tightest ? Math.max(0, Math.floor(tightest.remainMs / 3600000)) : 0;
        items.push({
          type: 'order_sla',
          title: warning.length + ' 笔订单临近发货时限',
          desc: '最紧急一单还剩 ' + remainH + ' 小时，超时将影响履约考核',
          targetPage: '/fulfill',
        });
      }
      if (canFarmer && (waitAudit.length || selfPending)) {
        const firstName = selfPending ? d.farmerSelf.name : waitAudit[0].name;
        const submitAt = selfPending ? d.farmerSelf.submitTime : Date.parse(waitAudit[0].submitTime || '') || Date.now();
        const days = Math.max(1, Math.floor((Date.now() - submitAt) / 86400000));
        items.push({
          type: 'farmer',
          title: (waitAudit.length + (selfPending ? 1 : 0)) + ' 位农户认证待审核',
          desc: firstName + ' · 提交于 ' + days + ' 天前',
          targetPage: '/farmer?certStatus=0',
        });
      }
      // 售后处理中（mall 首页标配）：status=5 AFTER_SALE 的订单挂起待人工处理
      if (canOrder) {
        const aftersale = d.orders.filter(function (o) { return o.status === 5; });
        if (aftersale.length) {
          items.push({
            type: 'aftersale',
            title: aftersale.length + ' 笔订单售后处理中',
            desc: '用户已发起售后申请，超时未处理会影响体验分',
            targetPage: '/order?status=5',
          });
        }
      }
      // 库存预警（CRMEB 首页标配）：在售商品库存见底
      if (canGoods) {
        const outOfStock = d.goods.filter(function (g) { return g.status === 1 && Number(g.stock) === 0; });
        if (outOfStock.length) {
          items.push({
            type: 'stock',
            title: outOfStock.length + ' 件在售商品已缺货',
            desc: '缺货商品仍展示在 C 端（售罄标），及时补货或下架',
            targetPage: '/goods?stock=0',
          });
        }
      }
      // 公益时长待审（本平台特有）：只剩 2026-11-12 前的历史爱心值兑换单
      if (canDuration) {
        const durationPending = (d.durationOrders || []).filter(function (x) { return Number(x.status) === 0; });
        if (durationPending.length) {
          items.push({
            type: 'duration',
            title: durationPending.length + ' 笔历史公益时长兑换待审核',
            desc: '2026-11-12 前的爱心值兑换申请，处理完即清空；新口径不再产生申请',
            targetPage: '/fund/duration',
          });
        }
      }
      /*
       * 已下线待办，勿再恢复：
       * - 「助残专区素材待更新」：Banner / 专区图文管理已随助残项目改版删除；
       * - 「代建商家尚未认领」：运营端代建商家入口已隐藏，商家统一从小程序进入。
       * 待办只保留当前仍可点击处理的事项，避免工作台指向不存在的页面。
       */
      return items;
    },
  },

  /**
   * 资金对账告警（首页横幅）：
   * 只有具备资金台账查看权限的角色才返回明细，避免订单/财务数据越权。
   * 每次请求实时扫描，和资金台账顶部同一口径。
   */
  'GET /api/admin/dashboard/fund-alerts': {
    auth: 'admin',
    perm: 'dashboard:view',
    handle: function (ctx) {
      if (!can(ctx, 'finance:ledger:view')) {
        return { visible: false, ok: true, issueCount: 0, criticalCount: 0, highCount: 0 };
      }
      const result = require('../../fundAudit').scan(ctx.d);
      return {
        visible: true,
        checkedAt: result.checkedAt,
        checkedAtText: result.checkedAtText,
        ok: result.ok,
        severity: result.severity,
        issueCount: result.issueCount,
        criticalCount: result.criticalCount,
        highCount: result.highCount,
        layers: result.layers,
        issues: result.issues.slice(0, 20),
        balance: result.balance,
        watch: result.watch,
      };
    },
  },

  'GET /api/admin/dashboard/latest-orders': {
    auth: 'admin',
    perm: 'dashboard:view',
    handle: function (ctx) {
      if (!can(ctx, 'order:order:view')) return [];
      const limit = parseInt(ctx.q.limit, 10) || 5;
      return ctx.d.orders
        .slice()
        .sort(function (a, b) { return b.createTime - a.createTime; })
        .slice(0, limit)
        .map(function (o) { return adminRules.adminOrderRow(o, ctx.d); });
    },
  },
};
