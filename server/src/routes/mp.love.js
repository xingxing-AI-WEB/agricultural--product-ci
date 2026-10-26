/** 爱心值账户与流水（C 端）：余额/本月累计/全量流水 */
/* 文案约定：不出现「提现」，现金出口只有「换零钱」（兑换接口属批次 3） */

const loveValue = require('../loveValue');

module.exports = {
  'GET /api/mp/love/summary': {
    auth: 'mp',
    handle: function (ctx) {
      return loveValue.summaryOf(ctx.d, ctx.user.userId);
    },
  },

  'GET /api/mp/love/records': {
    auth: 'mp',
    handle: function (ctx) {
      return loveValue.myRecords(ctx.d, ctx.user.userId, ctx.q);
    },
  },
};
