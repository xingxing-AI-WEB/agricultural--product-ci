/**
 * 海报（原型 v2 第三屏 / MVP 里的「推广链接 + 海报」）
 *
 *   GET /api/mp/poster/wxacode   取带推荐码的小程序码（未配置 AppSecret 时降级）
 *
 * 海报上只有三样东西：一张农户的图、一句她自己的话、一个能扫进来找到她的码。
 * 不含「佣金 / 返利 / 代理」等字样 —— 这张图是要发到朋友圈和微信群里的，
 * 措辞一旦像招代理，转发的人自己就会先删掉。
 *
 * scene 用推荐码而不是订单号：推荐关系是在「点进来」这一刻建立的，
 * 不是在下单那一刻。
 */

const distribute = require('../distribute');
const wxPoster = require('../wxPoster');
const { bizError } = require('../http');

/**
 * 允许出码的落地页白名单
 * 不放开任意 page：码指向哪里由服务端决定，避免有人拿它生成指向别的路径的码。
 */
const PAGES = ['pages/home/index', 'pages/goods-detail/index', 'pages/farmer-story/index'];

module.exports = {
  'GET /api/mp/poster/wxacode': {
    auth: 'mp',
    handle: function (ctx) {
      const self = distribute.ensureDistributor(ctx);
      const page = String(ctx.q.page || PAGES[0]);
      if (PAGES.indexOf(page) === -1) throw bizError(40002, '不支持的海报落地页');

      return wxPoster.getUnlimitedCode(self.inviteCode, page).then(function (r) {
        return {
          configured: !!r.configured,
          scene: self.inviteCode,
          page: page,
          mimeType: 'image/png',
          // 未配置时一律空串：前端据此改画推荐码区块，而不是画一个扫不出东西的方框
          imageBase64: r.buffer ? r.buffer.toString('base64') : '',
          reason: r.reason || '',
          tip: r.configured
            ? ''
            : '朋友在微信里搜「乡助优选」小程序，填推荐码 ' + self.inviteCode + ' 也能找到你',
        };
      });
    },
  },
};
