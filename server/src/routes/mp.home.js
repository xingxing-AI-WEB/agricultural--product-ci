/** 首页（7.1） */

const rules = require('../rules');
const regionUtil = require('../regionText');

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
      const list = ctx.d.goods.filter(function (g) { return g.status === 1; }).map(function (g) {
        return rules.briefGoods(g, ctx.d);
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
      const list = ctx.d.farmers
        .filter(function (f) { return f.certStatus === 1; })
        .map(function (f) {
          const goods = ctx.d.goods.filter(function (g) {
            return Number(g.farmerId) === Number(f.farmerId) && g.status === 1;
          });
          const prices = goods.map(function (g) { return Number(g.price) || 0; })
            .filter(function (p) { return p > 0; });
          const cover = goods[0] ? goods[0].mainImage : '';
          return {
            cardType: 'story',
            farmerId: f.farmerId,
            name: f.name,
            region: regionUtil.dedupeRegionText(f.regionFull || f.region || ''),
            disabilityType: f.disabilityType || '',
            businessType: f.businessType || '',
            story: f.story || '',
            // 封面用首个在售商品主图：故事流要的是画面，农户资料本身没有图
            coverImage: cover,
            goodsCount: goods.length,
            // 首个在售商品：「分享爱」海报落地用（海报页按 goodsId 取图与农户信息），
            // 2026-11-03 客户反馈分享爱报「商品不存在」——故事卡此前没带商品 id
            topGoodsId: goods[0] ? Number(goods[0].goodsId) || 0 : 0,
            minPriceFen: prices.length ? Math.min.apply(null, prices) : 0,
            // 视频通道：无视频时给空串 / 0。
            // 2026-11-03 客户反馈「先显示图片再显示视频，内容不一样」——根因是封面
            // 回落成商品主图，视频起播前先看到商品图、起播后变成视频，两头对不上。
            // 封面没配就给空串：前端用「加载中」占位代替商品图，画面与视频永远同源。
            videoUrl: f.videoUrl || '',
            videoPoster: f.videoPoster || '',
            videoDurationSec: Number(f.videoDurationSec) || 0,
          };
        })
        .filter(function (s) { return s.goodsCount > 0; });

      // 每天不一样：按「用户 + 日期」确定性打散。同一天顺序稳定（刷新不跳），
      // 跨天自动变化；不用随机数，避免同一用户每次进来都换一批。
      const dayKey = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      let seed = ((ctx.user ? Number(ctx.user.userId) : 0) * 2654435761 + Number(dayKey)) % 2147483647;
      for (let i = list.length - 1; i > 0; i--) {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        const j = seed % (i + 1);
        const t = list[i];
        list[i] = list[j];
        list[j] = t;
      }

      // 故事流两穿插：农户购买的固定推荐位（第 2/5/8 位）+ 运营手工卡（每 3 条）
      const now = Date.now();
      const ads = require('../exposureAds');
      const paid = ads.liveCards(ctx.d, now);
      const paidBySlot = {};
      paid.forEach(function (x) { paidBySlot[Number(x.slot)] = x; });
      const usedAd = {};
      const cards = (ctx.d.exposures || [])
        .filter(function (e) {
          return !e.ad && e.enabled && (!e.startAt || e.startAt <= now) && (!e.endAt || e.endAt >= now);
        })
        .sort(function (a, b) { return a.sort - b.sort; });
      const FEED_INTERVAL = 3;
      const mixed = [];
      let ci = 0;
      let counted = 0;

      const pushManual = function () {
        const c = cards[ci];
        mixed.push({
          cardType: 'exposure',
          exposureId: c.id,
          title: c.title,
          image: c.image,
          linkType: c.linkType,
          linkValue: c.linkValue,
        });
        c.viewCount = (Number(c.viewCount) || 0) + 1; // 下发即计一次曝光
        ci++;
        counted++;
      };

      const pushPaid = function (row) {
        if (!row || usedAd[row.id]) return;
        mixed.push(ads.cardOf(row));
        row.viewCount = (Number(row.viewCount) || 0) + 1;
        usedAd[row.id] = true;
        counted++;
      };

      list.forEach(function (item, idx) {
        mixed.push(item);
        // 固定推荐位：第 N 条故事之后；没有付费单就不占位
        pushPaid(paidBySlot[idx + 1]);
        // 运营卡：保持原节奏，每 3 条故事插一张
        while (ci < cards.length && (idx + 1) % FEED_INTERVAL === 0 && (idx + 1) / FEED_INTERVAL > ci) {
          pushManual();
        }
      });
      // 故事不够长时，剩余推荐位与运营卡追加尾部
      paid.forEach(function (row) { pushPaid(row); });
      while (ci < cards.length) pushManual();
      if (counted > 0) ctx.save(); // 有曝光计数才落盘

      // 每日暖心（批次 G）：每天第一次打开故事流 +10 爱心值，连签 7 天额外 +50。
      // 与「关爱他一下」分离（care 红线：关爱不发值）；匿名/未登录不发。
      // 有奖励才需要落盘，无奖励时保持原「无写入不 save」的口径。
      let stay = null;
      if (ctx.user) {
        const orderGift = require('../orderGift');
        stay = orderGift.stayReward(ctx.d, ctx.user.userId);
        if (stay && (stay.granted || stay.streakBonus > 0)) ctx.save();
      }

      return { list: mixed, total: list.length, stay: stay };
    },
  },

  /** 曝光位售卖：档期价格 */
  'GET /api/mp/exposure/slots': {
    handle: function () {
      return { list: require('../exposureAds').slotsView() };
    },
  },

  /** 我的曝光订单 */
  'GET /api/mp/exposure/orders': {
    auth: 'mp',
    handle: function (ctx) {
      return require('../exposureAds').myOrders(ctx.d, ctx.d.farmerSelf);
    },
  },

  /** 下单（待支付） */
  'POST /api/mp/exposure/order': {
    auth: 'mp',
    handle: function (ctx) {
      const r = require('../exposureAds').createOrder(ctx.d, ctx.d.farmerSelf, ctx.q);
      ctx.save();
      return r;
    },
  },

  /** 支付（演示支付；接微信商户号后替换 exposureAds.pay 内部实现） */
  'POST /api/mp/exposure/pay': {
    auth: 'mp',
    handle: function (ctx) {
      const r = require('../exposureAds').pay(ctx.d, ctx.d.farmerSelf, ctx.q.orderNo);
      ctx.save();
      return r;
    },
  },

  /** 曝光卡点击上报（跳转前打点，供运营端看转化漏斗） */
  'POST /api/mp/exposure/click': {
    handle: function (ctx) {
      const c = (ctx.d.exposures || []).filter(function (x) { return x.id === Number(ctx.q.id); })[0];
      if (c) {
        c.clickCount = (Number(c.clickCount) || 0) + 1;
        ctx.save();
      }
      return { ok: true };
    },
  },
};
