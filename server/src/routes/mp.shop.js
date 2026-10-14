/**
 * M2 · 门店与 LBS（文档 v0.4 第 3 章 / 8.1）
 *
 * 设计要点：
 *   1. 定位可缺省：前端拿不到授权时不传 lng/lat，服务端回落配置的兜底中心点，
 *      并在响应里回传 location.fallback=true，让前端提示「未使用你的位置」。
 *   2. 距离分层由服务端算好（tier + distanceM + distanceText），前端不重复实现。
 *   3. 只展示营业中（status=1）且有坐标的门店；老农产路径门店（无坐标）不参与 LBS 排序。
 *   4. 商品列表的「附近优先」与门店列表共用 geo.sortByDistance，口径一致。
 */

const geo = require('../geo');
const rules = require('../rules');
const { bizError } = require('../http');
const BIZ = require('../config').BIZ;

/** 门店状态：仅营业中可被 C 端看到 */
const SHOP_OPEN = BIZ.enums.shopStatus.OPEN;

/** 门店类型文案 */
const SHOP_TYPE_LABEL = {
  1: '社区水果店',
  2: '便利店',
  3: '农场直供点',
  4: '社区自提点',
};

/** 取当前定位（缺省回落兜底点） */
function locate(ctx) {
  const loc = geo.resolveLocation(ctx.q.lng, ctx.q.lat);
  return {
    lng: loc.lng,
    lat: loc.lat,
    fallback: loc.fallback,
    source: loc.source,
  };
}

/** 门店是否可被 C 端展示 */
function visible(shop) {
  return shop && shop.status === SHOP_OPEN;
}

/** 门店是否有坐标（没坐标 = 老农产路径，不进 LBS） */
function hasGeo(shop) {
  return shop && Number(shop.lng) !== 0 && Number(shop.lat) !== 0;
}

/** 门店对外视图（不泄漏 ownerUserId / 费率 / 保证金等内部字段） */
function shopView(shop, loc) {
  const distance = loc ? geo.distanceM(loc.lng, loc.lat, Number(shop.lng), Number(shop.lat)) : null;
  const tier = distance === null ? 2 : geo.tierOf(distance);
  return {
    shopId: shop.shopId,
    name: shop.name,
    shopType: shop.shopType,
    shopTypeLabel: SHOP_TYPE_LABEL[shop.shopType] || '门店',
    logo: shop.logo || '',
    cover: shop.cover || [],
    intro: shop.intro || '',
    phone: shop.phone || '',
    province: shop.province || '',
    city: shop.city || '',
    district: shop.district || '',
    address: shop.address || '',
    lng: Number(shop.lng),
    lat: Number(shop.lat),
    businessHours: shop.businessHours || '',
    avgPrepareMin: shop.avgPrepareMin || BIZ.fulfill.avgPrepareMin,
    score: shop.score === undefined ? 5 : shop.score,
    soldCount: shop.soldCount || 0,
    status: shop.status,
    // 履约能力（C 端只看到「支持/不支持」，不看到具体费率）
    // 注意：库/seed 里是 0/1 数字，这里统一按「非 1 即关闭」判断，避免 false/0 类型不一致
    pickupEnabled: Number(shop.pickupEnabled === undefined ? 1 : shop.pickupEnabled) ? 1 : 0,
    deliveryEnabled: Number(shop.deliveryEnabled === undefined ? 1 : shop.deliveryEnabled) ? 1 : 0,
    deliveryRangeM: shop.deliveryRangeM || BIZ.fulfill.deliveryRangeM,
    deliveryFeeFen: shop.deliveryFeeFen === undefined ? BIZ.fulfill.deliveryFeeFen : shop.deliveryFeeFen,
    freeDeliveryFen: shop.freeDeliveryFen || 0,
    minOrderFen: shop.minOrderFen || 0,
    // 距离信息
    distanceM: distance,
    distanceText: distance === null ? '' : geo.describe(distance),
    tier: tier,
    tierLabel: geo.TIER_LABEL[tier],
    tierDesc: geo.TIER_DESC[tier],
  };
}

/** 商品对外视图的 LBS 附加字段（保持原商品字段不变，只追加） */
function goodsWithDistance(goods, shopMap, loc, opts) {
  const out = Object.assign({}, goods);
  const shop = shopMap[goods.shopId];
  if (shop && hasGeo(shop) && loc) {
    const d = geo.distanceM(loc.lng, loc.lat, Number(shop.lng), Number(shop.lat));
    out.shopName = shop.name;
    out.distanceM = d;
    out.distanceText = geo.describe(d);
    out.tier = geo.tierOf(d);
    out.tierLabel = geo.TIER_LABEL[out.tier];
    // 该商品可用的履约方式（门店不支持的要去掉）
    const shopTypes = [];
    if (shop.pickupEnabled === undefined || Number(shop.pickupEnabled)) shopTypes.push('pickup');
    if (shop.deliveryEnabled === undefined || Number(shop.deliveryEnabled)) shopTypes.push('delivery');
    out.fulfillTypes = (goods.fulfillTypes || []).filter(function (t) {
      return shopTypes.indexOf(t) > -1;
    });
  } else {
    // 老农产路径：无门店、无距离，走原来的物流履约
    out.shopName = '';
    out.distanceM = null;
    out.distanceText = '';
    out.tier = 2;
    out.tierLabel = '';
    out.fulfillTypes = goods.fulfillTypes || [];
  }
  return out;
}

module.exports = {
  /** 供其它路由复用的工具 */
  _: {
    locate: locate,
    visible: visible,
    hasGeo: hasGeo,
    shopView: shopView,
    goodsWithDistance: goodsWithDistance,
    shopMapOf: function (d) {
      const map = {};
      (d.shops || []).forEach(function (s) { map[s.shopId] = s; });
      return map;
    },
  },

  /**
   * GET /api/mp/home/nearby
   * 首页「周边好店」：按距离分层的门店列表
   * 查询：lng, lat, radius(可选，默认 2km), limit(可选，默认 10)
   */
  'GET /api/mp/home/nearby': {
    handle: function (ctx) {
      const loc = locate(ctx);
      const radius = Math.min(
        Math.max(parseInt(ctx.q.radius, 10) || BIZ.lbs.midM, 100),
        50000
      );
      const limit = Math.min(Math.max(parseInt(ctx.q.limit, 10) || 10, 1), 50);

      const shops = (ctx.d.shops || []).filter(function (s) { return visible(s) && hasGeo(s); });
      const sorted = geo.sortByDistance(shops, loc, { limit: limit, maxDistanceM: radius });

      return {
        location: {
          lng: loc.lng, lat: loc.lat,
          fallback: loc.fallback,
          notice: loc.fallback ? '未获取到你的位置，已按默认城市推荐' : '',
        },
        radiusM: radius,
        tiers: {
          near: { label: geo.TIER_LABEL[0], desc: geo.TIER_DESC[0], count: sorted.tiers.near },
          mid: { label: geo.TIER_LABEL[1], desc: geo.TIER_DESC[1], count: sorted.tiers.mid },
        },
        total: sorted.matched,
        list: sorted.list.map(function (s) { return shopView(s, loc); }),
      };
    },
  },

  /**
   * GET /api/mp/shop/list
   * 门店列表（支持按层级/类型筛选，支持关键字）
   * 查询：lng, lat, tier(0/1/2，可选), shopType(可选), keyword(可选), radius, limit
   */
  'GET /api/mp/shop/list': {
    handle: function (ctx) {
      const loc = locate(ctx);
      const radius = Math.min(Math.max(parseInt(ctx.q.radius, 10) || BIZ.lbs.midM, 100), 50000);
      const limit = Math.min(Math.max(parseInt(ctx.q.limit, 10) || 30, 1), 100);

      let shops = (ctx.d.shops || []).filter(function (s) { return visible(s) && hasGeo(s); });

      if (ctx.q.shopType) {
        const t = parseInt(ctx.q.shopType, 10);
        shops = shops.filter(function (s) { return s.shopType === t; });
      }
      if (ctx.q.keyword) {
        const kw = String(ctx.q.keyword).trim();
        shops = shops.filter(function (s) {
          return (s.name || '').indexOf(kw) > -1 ||
            (s.address || '').indexOf(kw) > -1 ||
            (s.district || '').indexOf(kw) > -1;
        });
      }

      const sorted = geo.sortByDistance(shops, loc, { limit: limit, maxDistanceM: radius });
      let list = sorted.list;
      if (ctx.q.tier !== undefined && ctx.q.tier !== '') {
        const want = parseInt(ctx.q.tier, 10);
        list = list.filter(function (s) { return s.tier === want; });
      }

      return {
        location: { lng: loc.lng, lat: loc.lat, fallback: loc.fallback },
        tiers: sorted.tiers,
        total: sorted.matched,
        list: list.map(function (s) { return shopView(s, loc); }),
      };
    },
  },

  /**
   * GET /api/mp/shop/detail
   * 门店详情 + 在售商品（同样按距离标注）
   * 查询：shopId, lng, lat
   */
  'GET /api/mp/shop/detail': {
    handle: function (ctx) {
      const shopId = parseInt(ctx.q.shopId, 10);
      if (!shopId) throw bizError(40008, '缺少门店 ID');

      const shop = (ctx.d.shops || []).filter(function (s) { return s.shopId === shopId; })[0];
      if (!shop) throw bizError(40405, '门店不存在');
      if (!visible(shop)) throw bizError(40405, '门店暂停营业');

      const loc = locate(ctx);
      const view = shopView(shop, hasGeo(shop) ? loc : null);

      const goods = (ctx.d.goods || []).filter(function (g) {
        return g.shopId === shopId && (g.status === undefined || g.status === 1);
      });
      const goodsMap = { [shopId]: shop };
      const sorted = geo.sortByDistance(goods, loc, {
        limit: 100, maxDistanceM: hasGeo(shop) ? 99999999 : BIZ.lbs.midM,
      });

      return {
        shop: view,
        location: { lng: loc.lng, lat: loc.lat, fallback: loc.fallback },
        goodsCount: goods.length,
        goods: (sorted.list.length ? sorted.list : goods).map(function (g) {
          return goodsWithDistance(g, goodsMap, hasGeo(shop) ? loc : null);
        }),
      };
    },
  },

  /**
   * GET /api/mp/goods/nearby
   * 「附近好货」：商品按所属门店距离排序（替代原「按上架时间」的商品流）
   * 查询：lng, lat, categoryKey(可选), radius, limit
   */
  'GET /api/mp/goods/nearby': {
    handle: function (ctx) {
      const loc = locate(ctx);
      const radius = Math.min(Math.max(parseInt(ctx.q.radius, 10) || BIZ.lbs.midM, 100), 50000);
      const limit = Math.min(Math.max(parseInt(ctx.q.limit, 10) || 20, 1), 100);

      const shopMap = module.exports._.shopMapOf(ctx.d);
      let goods = (ctx.d.goods || []).filter(function (g) {
        if (g.status !== undefined && g.status !== 1) return false;
        // 社区电商商品：挂了门店且门店在营业
        if (g.shopId) {
          const s = shopMap[g.shopId];
          return !!(s && visible(s) && hasGeo(s));
        }
        // 老农产路径：没有门店，不进「附近好货」
        return false;
      });

      if (ctx.q.categoryKey) {
        const ck = String(ctx.q.categoryKey);
        goods = goods.filter(function (g) { return g.categoryKey === ck; });
      }

      // 按门店聚合距离（同店商品距离相同，按店排 → 店内在销量）
      const withDist = goods.map(function (g) {
        const shop = shopMap[g.shopId];
        const d = geo.distanceM(loc.lng, loc.lat, Number(shop.lng), Number(shop.lat));
        return { g: g, d: d };
      }).filter(function (x) { return x.d <= radius; });

      withDist.sort(function (a, b) {
        const ta = geo.tierOf(a.d), tb = geo.tierOf(b.d);
        if (ta !== tb) return ta - tb;
        if (a.d !== b.d) return a.d - b.d;
        return (b.g.soldCount || 0) - (a.g.soldCount || 0);
      });

      const tiers = { near: 0, mid: 0, far: 0 };
      withDist.forEach(function (x) {
        const t = geo.tierOf(x.d);
        if (t === 0) tiers.near++;
        else if (t === 1) tiers.mid++;
        else tiers.far++;
      });

      return {
        location: { lng: loc.lng, lat: loc.lat, fallback: loc.fallback },
        radiusM: radius,
        tiers: {
          near: { label: geo.TIER_LABEL[0], count: tiers.near },
          mid: { label: geo.TIER_LABEL[1], count: tiers.mid },
        },
        total: withDist.length,
        list: withDist.slice(0, limit).map(function (x) {
          return goodsWithDistance(x.g, shopMap, loc);
        }),
      };
    },
  },

  /**
   * POST /api/mp/location/report
   * 前端上报实际定位（用于埋点与后续缓存策略，本期只落埋点不参与业务判定）
   */
  'POST /api/mp/location/report': {
    handle: function (ctx) {
      const loc = geo.resolveLocation(ctx.q.lng, ctx.q.lat);
      const enums = BIZ.enums;
      return {
        accepted: true,
        fallback: loc.fallback,
        tiers: {
          nearLimitM: BIZ.lbs.nearM,
          midLimitM: BIZ.lbs.midM,
          labels: geo.TIER_LABEL,
        },
        fulfill: {
          pickupFeeFen: BIZ.fulfill.pickupFeeFen,
          deliveryFeeFen: BIZ.fulfill.deliveryFeeFen,
          deliveryRangeM: BIZ.fulfill.deliveryRangeM,
          types: [enums.fulfillType.PICKUP, enums.fulfillType.DELIVERY],
        },
      };
    },
  },
};