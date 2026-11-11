/** 数据统计（/admin/stats/*） */

const adminRules = require('../../adminRules');
const { num, str } = require('./_shared');

function setOf(arr) {
  return arr.filter(function (v, i) { return arr.indexOf(v) === i; });
}

/** 当前区间与等长的上一区间（用于真实环比） */
function rangeWindow(range) {
  const now = Date.now();
  const day = 86400000;
  if (range === 'today') {
    const s = new Date(); s.setHours(0, 0, 0, 0);
    return { start: s.getTime(), end: now, span: now - s.getTime() };
  }
  if (range === '7d') return { start: now - 7 * day, end: now, span: 7 * day };
  if (range === 'month') {
    const n = new Date();
    const start = new Date(n.getFullYear(), n.getMonth(), 1).getTime();
    return { start: start, end: now, span: now - start };
  }
  return { start: now - 30 * day, end: now, span: 30 * day };
}

function pct(cur, prev) {
  // 上一周期没有任何数据时「环比」无定义：返回 null，前端显示「—」，
  // 不要用 100% 冒充（四个指标会同时出现 +100%，看起来像全站翻倍）
  if (!prev) return null;
  return adminRules.round2(((cur - prev) / prev) * 100);
}

/** 同一套口径算区间指标，环比才有可比性 */
function metricsOf(list, allOrders) {
  const amountFen = list.reduce(function (s, o) { return s + o.payAmount; }, 0);
  const count = list.length;
  const buyers = setOf(list.map(function (o) { return o.receiverName; }));
  const repeatBuyers = buyers.filter(function (b) {
    return allOrders.filter(function (o) { return o.receiverName === b && o.status === 3; }).length > 1;
  }).length;
  return {
    amountFen: amountFen,
    orderCount: count,
    avgAmountFen: count ? Math.round(amountFen / count) : 0,
    repurchaseRate: buyers.length ? adminRules.round2((repeatBuyers / buyers.length) * 100) : 0,
  };
}

module.exports = {
  'GET /api/admin/stats/overview': {
    auth: 'admin',
    perm: 'stats:stats:view',
    handle: function (ctx) {
      const d = ctx.d;
      const range = str(ctx.q.range, '30d');
      const w = rangeWindow(range);
      const inWin = function (o) {
        const t = new Date(o.createTime).getTime();
        return t >= w.start && t <= w.end && adminRules.isSalesOrder(o);
      };
      const inPrev = function (o) {
        const t = new Date(o.createTime).getTime();
        return t >= w.start - w.span && t < w.start && adminRules.isSalesOrder(o);
      };
      const cur = metricsOf(d.orders.filter(inWin), d.orders);
      const prev = metricsOf(d.orders.filter(inPrev), d.orders);
      return {
        amountFen: cur.amountFen,
        orderCount: cur.orderCount,
        avgAmountFen: cur.avgAmountFen,
        repurchaseRate: cur.repurchaseRate,
        delta: {
          amount: pct(cur.amountFen, prev.amountFen),
          order: pct(cur.orderCount, prev.orderCount),
          avg: pct(cur.avgAmountFen, prev.avgAmountFen),
          repurchase: pct(cur.repurchaseRate, prev.repurchaseRate),
        },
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
      const names = ['待付款', '待发货', '待收货', '售后中'];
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
