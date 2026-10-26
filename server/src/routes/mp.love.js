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
      const page = loveValue.myRecords(ctx.d, ctx.user.userId, ctx.q);
      // 随页返回汇总：前端翻页时余额/累计不必再打一次 summary（与分销流水页同构）
      page.summary = loveValue.summaryOf(ctx.d, ctx.user.userId);
      return page;
    },
  },
};
