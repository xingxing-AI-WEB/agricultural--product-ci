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
   * 提交关爱：每日一次防刷在服务端；关爱即静默关注，前端不必再调关注接口。
   * 2026-11-02 起关爱不再发证书（只保留捐赠证书），first 仅用于「第一个关心 TA」提示。
   */
  'POST /api/mp/care': {
    auth: 'mp',
    handle: function (ctx) {
      const out = careValue.care(ctx.d, ctx.user.userId, intOf(ctx.q.farmerId, 0));
      ctx.save();
      return out;
    },
  },

  /**
   * 谁关爱了他（完整列表）
   *
   * 匿名可读：故事流本身匿名可看，"谁关爱了他"是公开的公益氛围信息，
   * 不是个人私密数据 —— 但昵称服务端已脱敏，前端拿不到原始值。
   * 被关爱者关掉展示开关时只回人数、不回头像（见 careValue.careListVisibleOf）。
   */
  'GET /api/mp/care/carers': {
    auth: 'mp-optional',
    handle: function (ctx) {
      const fid = intOf(ctx.q.farmerId, 0);
      const limit = intOf(ctx.q.limit, 5);
      if (!fid) return { farmerId: 0, list: [], total: 0, hidden: false };
      const total = careValue.statsOf(ctx.d, fid).careTotal;
      const visible = careValue.careListVisibleOf(ctx.d, fid);
      const list = visible ? careValue.recentCarersOf(ctx.d, fid, limit, Date.now()) : [];
      const uid = ctx.user ? Number(ctx.user.userId) : 0;
      list.forEach(function (x) { x.mine = !!uid && Number(x.userId) === uid; });
      return { farmerId: fid, list: list, total: total, hidden: !visible };
    },
  },
};
