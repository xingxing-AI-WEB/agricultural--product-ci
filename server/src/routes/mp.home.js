/** 首页（7.1） */

const rules = require('../rules');

module.exports = {
  'GET /api/mp/home/banner': {
    handle: function (ctx) {
      // 只下发运营端「启用」状态的 Banner（下架后小程序首页立即不可见）
      return ctx.d.banners
        .filter(function (b) { return b.status === undefined || b.status === 1; })
        .slice()
        .sort(function (a, b) { return a.sort - b.sort; });
    },
  },
  'GET /api/mp/home/nav': {
    handle: function (ctx) {
      const navs = ctx.d.categories.map(function (c, i) {
        const meta = rules.CATEGORY_META[c.categoryKey] || {};
        return {
          categoryKey: c.categoryKey,
          name: c.name,
          icon: meta.icon,
          iconColor: meta.iconColor,
          bg: meta.bg,
          sort: i + 1,
        };
      });
      navs.push({ categoryKey: '', name: '更多', icon: 'cat-more', iconColor: 'ink3', bg: '#EFEBE0', sort: 8 });
      return navs;
    },
  },
  'GET /api/mp/home/platform-stat': {
    handle: function (ctx) {
      return rules.platformStat(ctx.d);
    },
  },
  'GET /api/mp/home/charity-zone': {
    handle: function (ctx) {
      return ctx.d.charityZone;
    },
  },
  'GET /api/mp/home/recommend': {
    handle: function (ctx) {
      const list = ctx.d.goods.filter(function (g) { return g.status === 1; }).map(function (g) {
        return rules.briefGoods(g, ctx.d);
      });
      return rules.paginate(list, ctx.q.pageNum, ctx.q.pageSize || 6);
    },
  },
};
