/** 结算快照与分账台账查询（/admin/settlement-snapshot/*、/admin/merchant-settlement/*）：只读，供运营端对账与排障 */

const settlementSnapshot = require('../../settlementSnapshot');
const settlementEngine = require('../../settlementEngine');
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

  /** 商家结算台账（分账产物：一单一行的供货方应收，pending 只记账） */
  'GET /api/admin/merchant-settlement/list': {
    auth: 'admin',
    perm: 'fund:settlement:view',
    handle: function (ctx) {
      return settlementEngine.listMerchantSettlements(ctx.d, ctx.q);
    },
  },
};
