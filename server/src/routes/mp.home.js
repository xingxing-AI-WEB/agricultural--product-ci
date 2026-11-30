/** 首页（7.1） */

const rules = require('../rules');
const farmerProfile = require('../farmerProfile');
const storyVideos = require('../storyVideos');

function currentFarmer(ctx) {
  const uid = Number(ctx.user && ctx.user.userId);
  const own = farmerProfile.findByUserId(ctx.d, uid);
  if (own) return own;
  const self = ctx.d.farmerSelf;
  if (self && Number(self.userId) === uid) return self;
  return null;
}

module.exports = {
  'GET /api/mp/home/banner': {
    handle: function (ctx) {
      // 只下发运营端「启用」且落在投放时间窗内的 Banner
      const today = require('../util').formatTime(Date.now(), 'YYYY-MM-DD');
      return ctx.d.banners
        .filter(function (b) {
          if (!(b.status === undefined || b.status === 1)) return false;
          if (b.startTime && String(b.startTime).slice(0, 10) > today) return false;
          if (b.endTime && String(b.endTime).slice(0, 10) < today) return false;
          return true;
        })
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
  /** 登录页品牌数字：公开只读，避免前端硬编码与库内数据脱节 */
  'GET /api/mp/home/brand-stats': {
    handle: function (ctx) {
      const d = ctx.d;
      return {
        // 农户按「入驻总数」口径（与农户管理列表一致），门店与商品只算在营/在售
        farmers: d.farmers.length,
        shops: d.shops.filter(function (s) { return Number(s.status) === 1; }).length,
        goods: d.goods.filter(function (g) { return Number(g.status) === 1; }).length,
      };
    },
  },
  'GET /api/mp/home/charity-zone': {
    handle: function (ctx) {
      return ctx.d.charityZone;
    },
  },
  'GET /api/mp/home/recommend': {
    handle: function (ctx) {
      const soldMap = rules.monthSoldMap(ctx.d);
      const reviewMap = require('../goodsReviews').summaryMap(ctx.d);
      const list = ctx.d.goods.filter(function (g) { return g.status === 1; }).map(function (g) {
        return rules.briefGoods(g, ctx.d, soldMap, reviewMap);
      });
      return rules.paginate(list, ctx.q.pageNum, ctx.q.pageSize || 6);
    },
  },

  /**
   * 故事流（原型 v2 的首页，取代 banner / 分类宫格 / 推荐位）
   *
   * 一条故事 = 一个已认证助残农户 + 他的一句话 + 一张主图 + 在售商品数。
   * 首页只做这一件事：打开就是一条故事，下面两个按钮（我也来卖 / 看看她的店），
   * 不做主动找货的路径。所以这里一次给全量，前端本地轮换，切换不用再请求。
   *
   * 只收「有在售商品」的农户：故事讲得再好，点进去没货可买就是断链。
   *
   * 视频通道（字段已埋好，开关在小程序端）：`videoUrl` 为空就代表这条没有视频，
   * 前端据此走「商品主图 + 字幕」的老分支。**不返回任何占位视频地址** ——
   * 假视频比没视频更糟：用户点开一片黑，会以为小程序坏了。
   */
  'GET /api/mp/story/feed': {
    // 可选登录：匿名可看故事流；登录用户首刷触发每日暖心（批次 G）
    auth: 'mp-optional',
    handle: function (ctx) {
      /*
       * 故事流已收敛到 storyVideos.feedPage（C 的架构主线）：
       * 统一的视频状态机、加热权重（weightedCycle）、游标分页与曝光计数都在那里，
       * D 这一段是「按农户拼卡片 + 内存洗牌」的老实现，其中
       *   - 排序：每次请求都按用户+日期重算，翻页会重复/漏卡片（没有 cursor）；
       *   - 穿插：农户购买的推荐位与运营手工卡完全没有生效；
       *   - 视频：只取 f.videoUrl 投影，看不到 story_videos 的转码态与加热订单。
       * 故 D 的这段列表构造不再保留；地区文案去重已下沉到 storyVideos.feedCard。
       */
      const now = Date.now();
      const page = storyVideos.feedPage(ctx.d, {
        userId: ctx.user ? ctx.user.userId : 0,
        cursor: ctx.q.cursor,
        pageSize: ctx.q.pageSize,
      }, now);
      if (storyVideos.touchBoostImpressions(ctx.d, page.list, now)) {
        ctx.save();
      }
      const stay = ctx.user
        ? require('../orderGift').stayReward(ctx.d, ctx.user.userId)
        : null;
      if (stay && (stay.granted || stay.streakBonus > 0)) ctx.save();
      return {
        list: page.list,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        stay: stay,
        videoOnly: true,
        boostWeight: 3,
      };
    },
  },

  /** 视频商品点击：只给该商家的活跃加热订单计一次点击。 */
  'POST /api/mp/story/click': {
    auth: 'mp-optional',
    handle: function (ctx) {
      const changed = storyVideos.touchBoostClick(ctx.d, ctx.q.storyVideoId);
      if (changed) ctx.save();
      return { ok: true };
    },
  },

  /** 视频加热套餐：天/周/月，统一提升该商家全部视频权重。 */
  'GET /api/mp/exposure/plans': {
    handle: function (ctx) {
      return {
        list: require('../exposureAds').plansView(ctx.d),
        weight: 3,
      };
    },
  },

  /** 我的曝光订单 */
  'GET /api/mp/exposure/orders': {
    auth: 'mp',
    handle: function (ctx) {
      return require('../exposureAds').myOrders(ctx.d, currentFarmer(ctx));
    },
  },

  /** 下单（待支付） */
  'POST /api/mp/exposure/order': {
    auth: 'mp',
    handle: function (ctx) {
      const farmer = currentFarmer(ctx);
      if (!farmer) throw require('../http').bizError(40030, '请先完成农户认证');
      const r = require('../exposureAds').createOrder(ctx.d, farmer, ctx.q);
      ctx.save();
      return r;
    },
  },

  /** 支付：扣爱心值（公益积分优先，其次可兑）；历史现金单保留兼容 */
  'POST /api/mp/exposure/pay': {
    auth: 'mp',
    handle: async function (ctx) {
      const farmer = currentFarmer(ctx);
      if (!farmer) throw require('../http').bizError(40030, '请先完成农户认证');
      const r = await require('../exposureAds').pay(ctx.d, farmer, ctx.q.orderNo);
      ctx.save();
      return r;
    },
  },

};
