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
        const today = d.orders.filter(function (o) { return adminRules.dayKey(o.createTime) === todayKey; });
        const yesterday = d.orders.filter(function (o) { return adminRules.dayKey(o.createTime) === yestKey; });
        const sum = function (list) { return list.reduce(function (s, o) { return s + o.payAmount; }, 0); };
        const pending = d.orders.filter(function (o) { return o.status === 1; });
        out.todayOrder = today.length;
        out.todayOrderDelta = delta(today.length, yesterday.length);
        out.todayAmountFen = sum(today);
        out.todayAmountDelta = delta(sum(today), sum(yesterday));
        out.pendingAccept = pending.length;
        out.pendingAcceptOverdue = pending.filter(adminRules.isAcceptOverdue).length;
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
      const canCharity = can(ctx, 'charity:banner:view');
      const pending = d.orders.filter(function (o) { return o.status === 1; });
      const overdue = pending.filter(adminRules.isAcceptOverdue);
      // 待审核农户 = 种子库里待审核 + 小程序端刚提交的
      const waitAudit = d.farmers.filter(function (f) { return f.certStatus === 0; });
      const selfPending = d.farmerSelf && d.farmerSelf.certStatus === 0;
      const items = [];
      if (canOrder && pending.length) {
        const earliest = pending.map(function (o) { return o.createTime; }).sort()[0];
        items.push({
          type: 'order',
          title: pending.length + ' 笔订单待接单',
          desc: '最早 ' + adminRules.dayKey(earliest) + ' 下单 · 超时 ' + overdue.length + ' 笔',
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
      if (canCharity) {
        items.push({
          type: 'charity',
          title: '助残专区素材待更新',
          desc: '建议更新 1 张活动 Banner',
          targetPage: '/charity',
        });
      }
      return items;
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
