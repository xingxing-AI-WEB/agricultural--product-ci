/** 结算快照与分账台账查询；重算必须显式授权、填写原因并写操作日志。 */

const settlementSnapshot = require('../../settlementSnapshot');
const settlementEngine = require('../../settlementEngine');
const adminRules = require('../../adminRules');
const { bizError } = require('../../http');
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

  'POST /api/admin/settlement-snapshot/recalc': {
    auth: 'admin',
    perm: 'fund:settlement:edit',
    handle: function (ctx) {
      const orderNo = str(ctx.q.orderNo).trim();
      const reason = str(ctx.q.reason).trim();
      if (reason.length < 4) throw bizError(40002, '请填写至少 4 个字的补算原因');
      const rec = settlementSnapshot.find(ctx.d, orderNo);
      if (!rec) throw bizError(40067, '该订单暂无结算快照');
      if (rec.status !== settlementSnapshot.STATUS.PENDING_CONFIG) {
        throw bizError(40911, '仅未配置挂起的快照允许重算');
      }
      const before = settlementSnapshot.viewOf(rec, ctx.d);
      if (!settlementSnapshot.recalc(ctx.d, rec)) {
        throw bizError(40068, '分账配置仍未配齐，无法重算');
      }
      adminRules.writeOperationLog(
        ctx.d,
        ctx.admin,
        '结算管理',
        '重算结算快照',
        orderNo,
        orderNo,
        before,
        settlementSnapshot.viewOf(rec, ctx.d),
      );
      ctx.save();
      return settlementSnapshot.viewOf(rec, ctx.d);
    },
  },

  /** 商家结算台账：一单一行的供货方应付，pending 只记账。 */
  'GET /api/admin/merchant-settlement/list': {
    auth: 'admin',
    perm: 'fund:settlement:view',
    handle: function (ctx) {
      return settlementEngine.listMerchantSettlements(ctx.d, ctx.q);
    },
  },
};
