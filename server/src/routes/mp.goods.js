/** 分类 / 商品 / 搜索（7.2、7.3） */

const rules = require('../rules');
const distribute = require('../distribute');
const merchantOwnership = require('../merchantOwnership');
const goodsMedia = require('../goodsMedia');
const { bizError } = require('../http');

/**
 * 推广承诺面（US29）
 *
 * 商家口径：商品售罄后自动停止佣金分发，避免卖空后仍产生推广承诺。
 * 落地为「不再向分享页/推广入口下发承诺」——售罄时 enabled=false 且比例置空，
 * 前端据此隐藏「分享得爱心值」。已成交订单的快照与佣金不受影响：
 * 那是成交时点已经产生的承诺，事后取消等于单方改约。
 */
function promotionOf(d, g, soldOut) {
  if (soldOut) {
    return {
      enabled: false,
      soldOut: true,
      reason: '该商品已售罄，已停止推广分发',
      promoterRateText: '',
      promoterRateConfigured: false,
    };
  }
  const bp = distribute.promoterRateBpOf(d);
  return {
    enabled: true,
    soldOut: false,
    reason: '',
    promoterRateText: distribute.promoterRateText(d),
    promoterRateConfigured: bp !== null,
  };
}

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
    deliveryEnabled: Number(s.deliveryEnabled) === 1,
    deliveryFeeFen: s.deliveryFeeFen || 0,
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
      // 「她的店」按农户列商品：按 farmerId 命中，别拿名字过滤（同名农户会串）
      if (q.farmerId) list = list.filter(function (g) { return String(g.farmerId) === String(q.farmerId); });
      if (q.categoryKey) list = list.filter(function (g) { return g.categoryKey === q.categoryKey; });
      if (q.keyword) {
        const kw = String(q.keyword).trim().toLowerCase();
        list = list.filter(function (g) { return g.name.toLowerCase().indexOf(kw) > -1; });
      }
      // 月销从订单实时算；整个列表只算一次，逐件复用
      const soldMap = rules.monthSoldMap(ctx.d);
      if (q.sort === 'sales') {
        // 按「本月实际成交」排序，而不是从未维护的 goods.soldCount
        list = list.slice().sort(function (a, b) {
          return Number(soldMap[String(b.goodsId)] || 0) - Number(soldMap[String(a.goodsId)] || 0);
        });
      }
      else if (q.sort === 'price_asc') list = list.slice().sort(function (a, b) { return a.price - b.price; });
      else if (q.sort === 'price_desc') list = list.slice().sort(function (a, b) { return b.price - a.price; });
      else list = list.slice().sort(function (a, b) { return b.sort - a.sort; });
      return rules.paginate(list.map(function (g) {
        return rules.briefGoods(g, ctx.d, soldMap);
      }), q.pageNum, q.pageSize);
    },
  },

  'GET /api/mp/goods/detail': {
    auth: 'mp-optional',
    handle: function (ctx) {
      const g = rules.findGoods(ctx.q.goodsId);
      if (!g) throw bizError(40401, '商品不存在或已删除');
      const farmer = ctx.d.farmers.filter(function (f) { return f.farmerId === g.farmerId; })[0] || {};
      const soldOut = rules.isSoldOut(ctx.d, g.goodsId);

      // 运费预览：用于详情页「再买 ¥X 包邮」进度条（按当前商品单价算）
      const shop = (ctx.d.shops || []).filter(function (s) { return Number(s.shopId) === Number(g.shopId); })[0] || {};
      const policy = require('../freightTemplates').ofShop(ctx.d, shop);
      const baseFeeFen = policy ? Number(policy.baseFeeFen) : Number(shop.deliveryFeeFen || 300);
      const freeThresholdFen = policy ? Number(policy.freeThresholdFen) : Number(shop.freeDeliveryFen || 0);
      const needFen = freeThresholdFen > 0 ? Math.max(0, freeThresholdFen - Number(g.price || 0)) : 0;
      const itemWeightG = Number(g.weightG || 0);
      const firstWeightG = policy ? Number(policy.firstWeightG || 1000) : 0;
      const extraWeightFeeFen = policy && policy.weightBilling ? Number(policy.extraWeightFeeFen || 0) : 0;
      const itemWeightFeeFen = (extraWeightFeeFen > 0 && itemWeightG > firstWeightG)
        ? Math.ceil((itemWeightG - firstWeightG) / firstWeightG) * extraWeightFeeFen : 0;
      const freightPreview = {
        feeFen: baseFeeFen,
        freeThresholdFen: freeThresholdFen,
        needFen: needFen,
        reached: freeThresholdFen > 0 && needFen === 0,
        weightG: itemWeightG,
        weightText: itemWeightG ? (itemWeightG / 1000).toFixed(1) + 'kg' : '',
        weightBilling: !!(policy && policy.weightBilling),
        firstWeightG: firstWeightG,
        extraWeightFeeFen: extraWeightFeeFen,
        weightFeeFen: itemWeightFeeFen,
        singleFreightFen: baseFeeFen + itemWeightFeeFen,
      };

      const monthSold = rules.monthSoldOf(ctx.d, g.goodsId);
      return {
        goodsId: g.goodsId,
        name: g.name,
        price: g.price,
        weightG: Number(g.weightG || 0),
        freightPreview: freightPreview,
        originPrice: g.originPrice,
        soldText: '月销' + monthSold,
        soldCount: monthSold,
        images: g.images,
        tags: (g.tags || []).filter(function (tag) {
          return ['助残直供', '助残手作', '农户'].indexOf(String(tag)) === -1;
        }),
        services: g.services,
        stock: g.stock,
        soldOut: soldOut,
        isOwnGoods: merchantOwnership.ownsGoods(ctx.d, ctx.user && ctx.user.userId, g),
        promotion: promotionOf(ctx.d, g, soldOut),
        status: g.status,
        desc: g.desc,
        categoryKey: g.categoryKey,
        goodsType: Number(g.goodsType || 1),
        videoUrl: g.videoUrl || '',
        videoPoster: g.videoPoster || '',
        /*
         * 商品媒体列表（《商品详情处理方案》第二/一阶段）：
         * 优先取 goods_media（运营端统一媒体区维护，支持拖拽排序与转码状态），
         * 只下发 ready 的视频；没有媒体行的老商品按「视频第一 + 主图副图」推导，
         * 与第一阶段客户端口径完全一致。
         * 旧字段 images / videoUrl / videoPoster 原样保留：列表卡片、分享卡片、
         * 购物车批量接口与旧客户端继续走老口径，互不影响。
         */
        media: goodsMedia.published(ctx.d, g),
        skus: g.skus.map(function (s) {
          return { skuId: s.skuId, spec: s.specName, price: s.price, stock: s.stock };
        }),
        farmer: {
          farmerId: farmer.farmerId,
          name: farmer.name,
          region: farmer.regionFull,
          disabilityType: farmer.disabilityType,
          businessType: farmer.businessType,
          desc: '认证农户经营 · 商家发货 · 平台售后协调',
          storyEntry: !!farmer.story,
          // 海报要一句能带走的话：给完整故事，由客户端按版面截断并补省略号。
          // 这里先 slice(0,40) 会让海报拿到半句（「6 户残疾」直接断掉）。
          storyBrief: farmer.story || '',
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
          weightG: Number(g.weightG || 0),
          // 售罄即停止推广分发（购物车/结算页据此置灰并隐藏分享入口）
          soldOut: rules.isSoldOut(ctx.d, g.goodsId),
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
