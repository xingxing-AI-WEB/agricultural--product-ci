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
            region: f.regionFull || f.region || '',
            disabilityType: f.disabilityType || '',
            businessType: f.businessType || '',
            story: f.story || '',
            // 封面用首个在售商品主图：故事流要的是画面，农户资料本身没有图
            coverImage: cover,
            goodsCount: goods.length,
            minPriceFen: prices.length ? Math.min.apply(null, prices) : 0,
            // 视频通道：无视频时给空串 / 0；封面留空则回落到商品主图（起播前画面不空白）
            videoUrl: f.videoUrl || '',
            videoPoster: f.videoPoster || cover,
            videoDurationSec: Number(f.videoDurationSec) || 0,
          };
        })
        .filter(function (s) { return s.goodsCount > 0; });

      // 内容与荣誉（E 批次）：故事流穿插曝光位运营卡
      // 启用 + 时段内，按 sort 小在前，每 FEED_INTERVAL 张故事卡插一张，剩余追加尾部
      const now = Date.now();
      const cards = (ctx.d.exposures || [])
        .filter(function (e) {
          return e.enabled && (!e.startAt || e.startAt <= now) && (!e.endAt || e.endAt >= now);
        })
        .sort(function (a, b) { return a.sort - b.sort; });
      const FEED_INTERVAL = 3;
      const mixed = [];
      let ci = 0;
      list.forEach(function (item, idx) {
        mixed.push(item);
        while (ci < cards.length && idx + 1 === (ci + 1) * FEED_INTERVAL) {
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
        }
      });
      while (ci < cards.length) {
        const c = cards[ci];
        mixed.push({
          cardType: 'exposure',
          exposureId: c.id,
          title: c.title,
          image: c.image,
          linkType: c.linkType,
          linkValue: c.linkValue,
        });
        c.viewCount = (Number(c.viewCount) || 0) + 1;
        ci++;
      }
      if (ci > 0) ctx.save(); // 有曝光计数才落盘

      return { list: mixed, total: list.length };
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
