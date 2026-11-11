/**
 * 结算管理（/admin/settlement/*）
 *
 * 2026-11-06 口径：
 *   - merchantSettlements 是唯一新主账，承接确认、打款、凭证、结清与回冲；
 *   - 旧 settlements 只提供历史查询/导出，不再允许确认或打款；
 *   - 所有资金状态推进都必须经过 merchantSettlement.transition。
 */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const merchantSettlement = require('../../merchantSettlement');
const { bizError } = require('../../http');
const { num } = require('./_shared');

module.exports = {
  'GET /api/admin/settlement/list': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      return merchantSettlement.list(ctx.d, ctx.q);
    },
  },

  'GET /api/admin/settlement/detail': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      return merchantSettlement.detail(ctx.d, ctx.q.settlementNo);
    },
  },

  /**
   * 状态只能逐级推进：
   *   status=1 确认应付，status=2 登记打款（必须凭证），status=3 结清。
   */
  'POST /api/admin/settlement/confirm': {
    auth: 'admin',
    perm: 'settlement:settlement:confirm',
    handle: async function (ctx) {
      const target = num(ctx.q.status, -1);
      if ([1, 2, 3].indexOf(target) === -1) {
        throw bizError(40011, '结算状态只能是 1 已确认 / 2 已打款 / 3 已结清');
      }
      const row = await merchantSettlement.transition(ctx, ctx.q.settlementNo, target, {
        voucherUrl: ctx.q.voucherUrl,
        remark: ctx.q.remark,
      });
      ctx.save();
      return merchantSettlement.viewOf(row);
    },
  },

  /** 旧生成接口随旧账下线，避免再次造成第二套结算口径。 */
  'POST /api/admin/settlement/generate': {
    auth: 'admin',
    perm: 'settlement:settlement:confirm',
    handle: function () {
      throw bizError(40011, '旧农户结算生成已停用，请在商家结算主账中逐单确认与登记打款');
    },
  },

  'GET /api/admin/settlement/debt/list': {
    auth: 'admin',
    perm: 'settlement:debt:view',
    handle: function (ctx) {
      let list = (ctx.d.debts || []).slice();
      const status = ctx.q.status;
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter(function (x) { return Number(x.status) === num(status); });
      }
      return rules.paginate(list, ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
    },
  },

  /** 历史农户结算：只读，不提供确认/打款/生成动作。 */
  'GET /api/admin/settlement/legacy/list': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      return merchantSettlement.legacyList(ctx.d, ctx.q);
    },
  },

  'GET /api/admin/settlement/legacy/detail': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      const settlementNo = String(ctx.q.settlementNo || '');
      const s = (ctx.d.settlements || []).filter(function (x) {
        return String(x.settlementNo) === settlementNo;
      })[0];
      if (!s) throw bizError(40012, '历史结算单不存在');
      return Object.assign({ readOnly: true }, s, {
        items: (ctx.d.orders || [])
          .filter(function (o) {
            return Number(o.status) === 3 && (o.items || []).some(function (it) {
              return Number(it.farmerId) === Number(s.farmerId);
            });
          })
          .slice(0, 50)
          .map(function (o) {
            return {
              orderNo: o.orderNo,
              date: adminRules.dayKey(o.createTime),
              incomeFen: (o.items || []).filter(function (it) {
                return Number(it.farmerId) === Number(s.farmerId);
              }).reduce(function (sum, it) {
                return sum + Number(it.farmerIncome || 0);
              }, 0),
            };
          }),
      });
    },
  },

  'GET /api/admin/settlement/export': {
    auth: 'admin',
    perm: 'settlement:settlement:export',
    handle: function (ctx) {
      const payload = merchantSettlement.exportPayload(ctx.d, ctx.q);
      adminRules.writeOperationLog(
        ctx.d, ctx.admin, '结算管理', '导出商家结算单', '',
        '导出 ' + payload.rows.length + ' 行', {}, {}
      );
      ctx.save();
      return payload;
    },
  },

  'GET /api/admin/settlement/legacy/export': {
    auth: 'admin',
    perm: 'settlement:settlement:export',
    handle: function (ctx) {
      const payload = merchantSettlement.legacyExportPayload(ctx.d, ctx.q);
      adminRules.writeOperationLog(
        ctx.d, ctx.admin, '结算管理', '导出历史农户结算', '',
        '导出 ' + payload.rows.length + ' 行', {}, {}
      );
      ctx.save();
      return payload;
    },
  },
};
