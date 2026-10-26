/** 爱心值台账（/admin/love/*）：账户余额、全量流水、余额校验 */

const loveValue = require('../../loveValue');

module.exports = {
  'GET /api/admin/love/accounts': {
    auth: 'admin',
    perm: 'fund:love:view',
    handle: function (ctx) {
      return loveValue.listAccounts(ctx.d, ctx.q);
    },
  },

  'GET /api/admin/love/transactions': {
    auth: 'admin',
    perm: 'fund:love:view',
    handle: function (ctx) {
      return loveValue.listTransactions(ctx.d, ctx.q);
    },
  },

  /** 余额校验：累计发放 − 累计消耗 = 余额，且账户与流水双向对平 */
  'GET /api/admin/love/check': {
    auth: 'admin',
    perm: 'fund:love:view',
    handle: function (ctx) {
      return loveValue.verify(ctx.d);
    },
  },
};
