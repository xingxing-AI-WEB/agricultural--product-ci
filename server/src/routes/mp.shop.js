/**
 * M2 · 店铺与 LBS（文档 v0.4 第 3 章 / 8.1）
 *
 * 设计要点：
 *   1. 定位可缺省：前端拿不到授权时不传 lng/lat，服务端回落配置的兜底中心点，
 *      并在响应里回传 location.fallback=true，让前端提示「未使用你的位置」。
 *   2. 距离分层由服务端算好（tier + distanceM + distanceText），前端不重复实现。
 *   3. 只展示营业中（status=1）且有坐标的店铺；老农产路径店铺（无坐标）不参与 LBS 排序。
 *   4. 商品列表的「附近优先」与店铺列表共用 geo.sortByDistance，口径一致。
 */

const geo = require('../geo');
const rules = require('../rules');
const shopLicense = require('../shopLicense');
const { bizError } = require('../http');
const BIZ = require('../config').BIZ;

/** 店铺状态：仅营业中可被 C 端看到 */
const SHOP_OPEN = BIZ.enums.shopStatus.OPEN;

/** 店铺类型文案 */
const SHOP_TYPE_LABEL = {
  1: '社区水果店',
  2: '便利店',
  3: '农场直供点',
  4: '直供服务点',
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

/** 店铺是否可被 C 端展示 */
function visible(shop) {
  return shop && shop.status === SHOP_OPEN;
}

/** 店铺是否有坐标（没坐标 = 老农产路径，不进 LBS） */
function hasGeo(shop) {
  return shop && Number(shop.lng) !== 0 && Number(shop.lat) !== 0;
}

/** 店铺对外视图（不泄漏 ownerUserId / 费率 / 保证金等内部字段） */
function shopView(shop, loc, fullLicense, d) {
  const distance = loc ? geo.distanceM(loc.lng, loc.lat, Number(shop.lng), Number(shop.lat)) : null;
  const tier = distance === null ? 2 : geo.tierOf(distance);
  const pv = shopLicense.publicView(shop, undefined, d);
  return {
    shopId: shop.shopId,
    name: shop.name,
    shopType: shop.shopType,
    shopTypeLabel: SHOP_TYPE_LABEL[shop.shopType] || '店铺',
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
    // 批次 4：只剩全国快递，自提/距离字段已删
    deliveryEnabled: Number(shop.deliveryEnabled === undefined ? 1 : shop.deliveryEnabled) ? 1 : 0,
    deliveryFeeFen: shop.deliveryFeeFen === undefined ? BIZ.fulfill.deliveryFeeFen : shop.deliveryFeeFen,
    freeDeliveryFen: shop.freeDeliveryFen || 0,
    minOrderFen: shop.minOrderFen || 0,
    // 距离信息
    distanceM: distance,
    distanceText: distance === null ? '' : geo.describe(distance),
    tier: tier,
    tierLabel: geo.TIER_LABEL[tier],
    tierDesc: geo.TIER_DESC[tier],
    /*
     * 《电子商务法》第十五条：公示主体信息。
     * 只有「已核验且有效」的才公示（未核验返回 disclosed:false），且不含执照照片。
     *
     * 列表只带回两个布尔量：附近店铺一次十几家，每家塞一份证照全文纯属浪费；
     * 详情页才下发完整公示内容（fullLicense=true）。
     */
    license: fullLicense ? pv : { disclosed: pv.disclosed, exempt: !!pv.exempt },
  };
}

/** 商品对外视图的 LBS 附加字段（保持原商品字段不变，只追加） */
function goodsWithDistance(goods, shopMap, loc, data, soldMap) {
  const out = Object.assign({}, goods);
  const shop = shopMap[goods.shopId];
  if (shop && hasGeo(shop) && loc) {
    const d = geo.distanceM(loc.lng, loc.lat, Number(shop.lng), Number(shop.lat));
    out.shopName = shop.name;
    out.distanceM = d;
    out.distanceText = geo.describe(d);
    out.tier = geo.tierOf(d);
    out.tierLabel = geo.TIER_LABEL[out.tier];
    // 该商品可用的履约方式：批次 4 只剩快递，店铺不支持则视为无履约方式
    out.fulfillTypes = Number(shop.deliveryEnabled) === 1 ? ['delivery'] : [];
  } else {
    // 老农产路径：无店铺、无距离，走原来的物流履约
    out.shopName = '';
    out.distanceM = null;
    out.distanceText = '';
    out.tier = 2;
    out.tierLabel = '';
    out.fulfillTypes = goods.fulfillTypes || [];
  }
  if (data) {
    // 月销按订单实时算（goods.soldCount 是历史演示字段，支付后不会变）
    const map = soldMap || rules.monthSoldMap(data);
    const sold = Number(map[String(goods.goodsId)] || 0);
    out.soldCount = sold;
    out.soldText = '月销' + sold;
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
   * 首页「周边好店」：按距离分层的店铺列表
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
        list: sorted.list.map(function (s) { return shopView(s, loc, undefined, ctx.d); }),
      };
    },
  },

  /**
   * GET /api/mp/shop/list
   * 店铺列表（支持按层级/类型筛选，支持关键字）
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
        list: list.map(function (s) { return shopView(s, loc, undefined, ctx.d); }),
      };
    },
  },

  /**
   * GET /api/mp/shop/detail
   * 店铺详情 + 在售商品（同样按距离标注）
   * 查询：shopId, lng, lat
   */
  'GET /api/mp/shop/detail': {
    handle: function (ctx) {
      const shopId = parseInt(ctx.q.shopId, 10);
      if (!shopId) throw bizError(40008, '缺少店铺 ID');

      const shop = (ctx.d.shops || []).filter(function (s) { return s.shopId === shopId; })[0];
      if (!shop) throw bizError(40405, '店铺不存在');
      if (!visible(shop)) throw bizError(40405, '店铺暂停营业');

      const loc = locate(ctx);
      // 详情页下发完整公示内容（列表只要两个布尔量，见 shopView 的说明）
      const view = shopView(shop, hasGeo(shop) ? loc : null, true, ctx.d);

      const goods = (ctx.d.goods || []).filter(function (g) {
        return g.shopId === shopId && (g.status === undefined || g.status === 1);
      });
      const goodsMap = { [shopId]: shop };
      const sorted = geo.sortByDistance(goods, loc, {
        limit: 100, maxDistanceM: hasGeo(shop) ? 99999999 : BIZ.lbs.midM,
      });

      const soldMap = rules.monthSoldMap(ctx.d);
      return {
        shop: view,
        location: { lng: loc.lng, lat: loc.lat, fallback: loc.fallback },
        goodsCount: goods.length,
        goods: (sorted.list.length ? sorted.list : goods).map(function (g) {
          return goodsWithDistance(g, goodsMap, hasGeo(shop) ? loc : null, ctx.d, soldMap);
        }),
      };
    },
  },

  /**
   * GET /api/mp/shop/license
   * 商家主体信息公示（《电子商务法》第十五条）
   *
   * 单独立接口而不是塞进 /shop/detail：
   *   1. 公示入口在商品详情页也要能调（那里只拿到 shopId，不想为查个证照
   *      把整个店铺 + 100 条商品拉一遍）；
   *   2. 公示内容可能因换证/过期而变，独立接口便于单独缓存与单独断言。
   *
   * 已停业的店返回 40405：C 端本来就不展示，公示页跟着下线即可。
   */
  'GET /api/mp/shop/license': {
    handle: function (ctx) {
      const shopId = parseInt(ctx.q.shopId, 10);
      if (!shopId) throw bizError(40008, '缺少店铺 ID');

      const shop = (ctx.d.shops || []).filter(function (s) { return s.shopId === shopId; })[0];
      if (!shop) throw bizError(40405, '店铺不存在');
      if (!visible(shop)) throw bizError(40405, '店铺暂停营业');

      /*
       * 2026-11-26（修复②）：附带食品加工资质。
       * 之前只返回 shopLicense.publicView（营业执照），入驻时上传的食品资质
       * 审核通过后存在 farmerQualifications 里，但 C 端店铺页看不到 ——
       * 用户说「审核通过后展示在店铺下面」，现在补上。
       *
       * 只公示「已通过审核且未过期」的资质（与营业执照同一口径）。
       */
      const farmerQualifications = require('../farmerQualifications');
      const productCatalog = require('../productCatalog');
      const foodQualifications = [];
      const farmerId = Number(shop.farmerId || 0);
      if (farmerId) {
        const allTypes = productCatalog.PROCESSED_FOOD_QUALIFICATIONS
          .filter(function (r) { return r.accepted; })
          .map(function (r) { return r.key; });
        farmerQualifications.listValid(ctx.d, farmerId, allTypes).forEach(function (row) {
          foodQualifications.push({
            typeCode: row.typeCode || '',
            typeLabel: (productCatalog.PROCESSED_FOOD_QUALIFICATIONS.filter(function (x) {
              return x.key === row.typeCode;
            })[0] || {}).name || row.typeCode || '',
            issuer: row.issuer || '',
            validTo: row.validTo || '',
            statusText: '有效',
          });
        });
      }

      return {
        shopId: shop.shopId,
        name: shop.name,
        license: shopLicense.publicView(shop, undefined, ctx.d),
        foodQualifications: foodQualifications,
      };
    },
  },

  /**
   * GET /api/mp/goods/nearby
   * 「附近好货」：商品按所属店铺距离排序（替代原「按上架时间」的商品流）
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
        // 社区电商商品：挂了店铺且店铺在营业
        if (g.shopId) {
          const s = shopMap[g.shopId];
          return !!(s && visible(s) && hasGeo(s));
        }
        // 老农产路径：没有店铺，不进「附近好货」
        return false;
      });

      if (ctx.q.categoryKey) {
        const ck = String(ctx.q.categoryKey);
        goods = goods.filter(function (g) { return g.categoryKey === ck; });
      }

      // 按店铺聚合距离（同店商品距离相同，按店排 → 店内在销量）
      const withDist = goods.map(function (g) {
        const shop = shopMap[g.shopId];
        const d = geo.distanceM(loc.lng, loc.lat, Number(shop.lng), Number(shop.lat));
        return { g: g, d: d };
      }).filter(function (x) { return x.d <= radius; });

      const soldMap = rules.monthSoldMap(ctx.d);
      withDist.sort(function (a, b) {
        const ta = geo.tierOf(a.d), tb = geo.tierOf(b.d);
        if (ta !== tb) return ta - tb;
        if (a.d !== b.d) return a.d - b.d;
        // 同距同层按本月实际成交排，而不是从未维护的 soldCount
        return Number(soldMap[String(b.g.goodsId)] || 0) - Number(soldMap[String(a.g.goodsId)] || 0);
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
          return goodsWithDistance(x.g, shopMap, loc, ctx.d, soldMap);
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
          deliveryFeeFen: BIZ.fulfill.deliveryFeeFen,
          types: [enums.fulfillType.DELIVERY],
        },
      };
    },
  },
};