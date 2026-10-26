/** 结算快照查询（/admin/settlement-snapshot/*）：只读，供运营端对账与排障 */

const settlementSnapshot = require('../../settlementSnapshot');
const { str } = require('./_shared');

module.exports = {
  'GET /api/admin/settlement-snapshot/list': {
    auth: 'admin',
    perm: 'fund:settlement:view',
    handle: function (ctx) {
      return settlementSnapshot.list(ctx.d, ctx.q);
    },
  },

  'GET /api/admin/settlement-snapshot/detail': {
    auth: 'admin',
    perm: 'fund:settlement:view',
    handle: function (ctx) {
      return settlementSnapshot.detail(ctx.d, str(ctx.q.orderNo));
    },
  },
};
