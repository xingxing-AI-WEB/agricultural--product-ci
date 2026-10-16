/** 数据统计（/admin/stats/*） */

const adminRules = require('../../adminRules');
const { num, str } = require('./_shared');

function setOf(arr) {
  return arr.filter(function (v, i) { return arr.indexOf(v) === i; });
}

module.exports = {
  'GET /api/admin/stats/overview': {
    auth: 'admin',
    perm: 'stats:stats:view',
    handle: function (ctx) {
      const d = ctx.d;
      const range = str(ctx.q.range, '30d');
      const list = d.orders.filter(function (o) {
        return adminRules.withinRange(o.createTime, range) && o.status !== 4;
      });
      const amountFen = list.reduce(function (s, o) { return s + o.payAmount; }, 0);
      const count = list.length;
      const buyers = setOf(list.map(function (o) { return o.receiverName; }));
      const repeatBuyers = buyers.filter(function (b) {
        return d.orders.filter(function (o) { return o.receiverName === b && o.status === 3; }).length > 1;
      }).length;
      return {
        amountFen: amountFen,
        orderCount: count,
        avgAmountFen: count ? Math.round(amountFen / count) : 0,
        repurchaseRate: buyers.length ? adminRules.round2((repeatBuyers / buyers.length) * 100) : 0,
        delta: { amount: 18.2, order: 9.7, avg: 7.8, repurchase: -1.1 },
      };
    },
  },

  'GET /api/admin/stats/trend': {
    auth: 'admin',
    perm: 'stats:stats:view',
    handle: function (ctx) {
      return adminRules.trendData(ctx.d, parseInt(ctx.q.days, 10) || 30);
    },
  },

  'GET /api/admin/stats/order-state': {
    auth: 'admin',
    perm: 'stats:stats:view',
    handle: function (ctx) {
      // v0.4：status=1 是「待接单」（门店履约），不再是快递时代的「待发货」
      const names = ['待付款', '待接单', '待收货', '售后中'];
      return [0, 1, 2, 5].map(function (s, i) {
        return {
          status: s,
          name: names[i],
          value: ctx.d.orders.filter(function (o) { return o.status === s; }).length,
        };
      });
    },
  },

  'GET /api/admin/stats/category-pie': {
    auth: 'admin',
    perm: 'stats:stats:view',
    handle: function (ctx) {
      return adminRules.categoryPie(ctx.d);
    },
  },

  'GET /api/admin/stats/farmer-top': {
    auth: 'admin',
    perm: 'stats:stats:view',
    handle: function (ctx) {
      return adminRules.farmerTop(ctx.d, num(ctx.q.limit, 5));
    },
  },

  /** 点击图表数字下钻：返回目标页与查询参数 */
  'GET /api/admin/stats/drill': {
    auth: 'admin',
    perm: 'stats:stats:drill',
    handle: function (ctx) {
      const dimension = str(ctx.q.dimension);
      const value = str(ctx.q.value);
      if (dimension === 'category') {
        const hit = Object.keys(adminRules.CATEGORY_NAMES).filter(function (k) {
          return adminRules.CATEGORY_NAMES[k] === value;
        })[0];
        return { path: '/goods', query: { categoryKey: hit || '' } };
      }
      if (dimension === 'village') return { path: '/farmer', query: { keyword: value } };
      if (dimension === 'order') return { path: '/order', query: { status: value } };
      return { path: '/order', query: {} };
    },
  },
};
