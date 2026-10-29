/** 关爱他一下（C 端）：汇总查询 + 提交关爱 */

const careValue = require('../careValue');

/** 取整数参数（前端可能传 "12" 或 12） */
function intOf(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : def;
}

module.exports = {
  'GET /api/mp/care/summary': {
    auth: 'mp',
    handle: function (ctx) {
      return careValue.summaryOf(ctx.d, intOf(ctx.q.farmerId, 0), ctx.user.userId);
    },
  },

  /**
   * 提交关爱：每日一次防刷在服务端；首次关爱自动发爱心关爱证书（certNo 随结果带回）。
   * 关爱即静默关注，前端不必再调关注接口。
   */
  'POST /api/mp/care': {
    auth: 'mp',
    handle: function (ctx) {
      const out = careValue.care(ctx.d, ctx.user.userId, intOf(ctx.q.farmerId, 0));
      ctx.save();
      return out;
    },
  },
};
