/** 分类 / 商品 / 搜索（7.2、7.3） */

const rules = require('../rules');
const { bizError } = require('../http');

/** 商品所属门店摘要（老路径商品返回 null） */
function shopBriefOf(d, g) {
  const shopId = Number(g.shopId || 0);
  if (!shopId) return null;
  const s = (d.shops || []).filter(function (x) { return x.shopId === shopId; })[0];
  if (!s) return null;
  return {
    shopId: s.shopId,
    name: s.name,
    address: s.address || '',
    lng: s.lng,
    lat: s.lat,
    businessHours: s.businessHours || '',
    avgPrepareMin: s.avgPrepareMin || 15,
    pickupEnabled: Number(s.pickupEnabled) === 1,
    deliveryEnabled: Number(s.deliveryEnabled) === 1,
    deliveryFeeFen: s.deliveryFeeFen || 0,
    deliveryRangeM: s.deliveryRangeM || 0,
  };
}

module.exports = {
  'GET /api/mp/category/list': {
    handle: function (ctx) {
      return ctx.d.categories.slice().sort(function (a, b) { return a.sort - b.sort; });
    },
  },

  'GET /api/mp/goods/list': {
    handle: function (ctx) {
      const q = ctx.q;
      let list = ctx.d.goods.filter(function (g) { return g.status === 1; });
      if (q.categoryKey) list = list.filter(function (g) { return g.categoryKey === q.categoryKey; });
      if (q.keyword) {
        const kw = String(q.keyword).trim().toLowerCase();
        list = list.filter(function (g) { return g.name.toLowerCase().indexOf(kw) > -1; });
      }
      if (q.sort === 'sales') list = list.slice().sort(function (a, b) { return b.soldCount - a.soldCount; });
      else if (q.sort === 'price_asc') list = list.slice().sort(function (a, b) { return a.price - b.price; });
      else if (q.sort === 'price_desc') list = list.slice().sort(function (a, b) { return b.price - a.price; });
      else list = list.slice().sort(function (a, b) { return b.sort - a.sort; });
      return rules.paginate(list.map(rules.briefGoods), q.pageNum, q.pageSize);
    },
  },

  'GET /api/mp/goods/detail': {
    handle: function (ctx) {
      const g = rules.findGoods(ctx.q.goodsId);
      if (!g) throw bizError(40401, '商品不存在或已删除');
      const farmer = ctx.d.farmers.filter(function (f) { return f.farmerId === g.farmerId; })[0] || {};
      return {
        goodsId: g.goodsId,
        name: g.name,
        price: g.price,
        originPrice: g.originPrice,
        soldText: g.soldText,
        images: g.images,
        tags: g.tags,
        services: g.services,
        stock: g.stock,
        status: g.status,
        desc: g.desc,
        categoryKey: g.categoryKey,
        skus: g.skus.map(function (s) {
          return { skuId: s.skuId, spec: s.specName, price: s.price, stock: s.stock };
        }),
        farmer: {
          farmerId: farmer.farmerId,
          name: farmer.name,
          region: farmer.regionFull,
          disabilityType: farmer.disabilityType,
          businessType: farmer.businessType,
          desc: '助残农户直供 · 收益直达农户',
          storyEntry: !!farmer.story,
        },
        // v0.4 社区电商：门店与履约能力（结算页据此决定走自提/配送还是老路径）
        shopId: Number(g.shopId || 0),
        isCommunity: Number(g.shopId || 0) > 0,
        fulfillTypes: g.fulfillTypes || [],
        shop: shopBriefOf(ctx.d, g),
      };
    },
  },

  /** 批量取商品（购物车刷新价格 / 库存 / 失效态） */
  'GET /api/mp/goods/batch': {
    handle: function (ctx) {
      const ids = String(ctx.q.goodsIds || '').split(',').filter(Boolean);
      const map = {};
      ids.forEach(function (id) {
        const g = rules.findGoods(id);
        if (!g) return;
        map[g.goodsId] = {
          goodsId: g.goodsId,
          name: g.name,
          mainImage: g.mainImage,
          stock: g.stock,
          status: g.status,
          // v0.4 社区电商：购物车刷新要带回门店归属，否则结算页无法分流履约方式
          shopId: Number(g.shopId || 0),
          fulfillTypes: g.fulfillTypes || [],
          skus: g.skus.map(function (s) {
            return { skuId: s.skuId, spec: s.specName, price: s.price, stock: s.stock };
          }),
        };
      });
      return map;
    },
  },

  /** 热搜词（Q13 仅商品名模糊查询） */
  'GET /api/mp/search/hot': {
    handle: function (ctx) {
      return ctx.d.hotKeywords;
    },
  },
};
