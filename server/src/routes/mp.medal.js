/** 勋章体系（批次 G）：C 端勋章墙 */

const medal = require('../medal');

module.exports = {
  'GET /api/mp/medal/list': {
    // 可选登录：匿名可看勋章墙（全灰）；登录用户带出点亮状态
    auth: 'mp-optional',
    handle: function (ctx) {
      // farmerId：农户本人看残友组勋章时传自己的 farmerId（农户中心同源）
      const own = ctx.user
        ? (ctx.d.farmers || []).filter(function (f) {
          return Number(f.userId) === Number(ctx.user.userId);
        })[0]
        : null;
      const farmerId = Number(ctx.q.farmerId || (own && own.farmerId) || 0);
      return medal.listOf(ctx.d, ctx.user ? ctx.user.userId : 0, farmerId);
    },
  },
};
