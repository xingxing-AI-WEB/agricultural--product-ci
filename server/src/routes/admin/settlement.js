/** 结算与欠款（/admin/settlement/*） */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const util = require('../../util');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

const STATUS_TEXT = ['待确认', '已确认', '已打款', '已结算'];

/**
 * 结算确认的并发保护（同 farmer/audit 的 claimCert 思路）。
 *
 * 快照模型下两个请求会各自读到「待确认」从而双双确认成功 —— 结算单一旦被确认
 * 就可能触发打款，重复确认等于重复打款。这里让数据库仲裁：
 * 只允许状态向前推进，且不能越过终态 3。
 */
async function claimSettlement(ctx, s, target) {
  const store = require('../../store');
  if (store.driverName !== 'mysql' || typeof store.query !== 'function') return; // JSON 演示库不仲裁
  const res = await store.query(
    'UPDATE settlements SET status = ? WHERE settlement_no = ? AND status < 3 AND status < ?',
    [target, s.settlementNo, target]
  );
  const affected = Number((res && (res.affectedRows || res.changedRows)) || 0);
  if (!affected) throw bizError(40906, '该结算单已被确认或已结算，请刷新');
}

module.exports = {
  'GET /api/admin/settlement/list': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      let list = ctx.d.settlements.slice();
      const status = ctx.q.status;
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter(function (s) { return s.status === num(status); });
      }
      const farmerId = ctx.q.farmerId;
      if (farmerId !== undefined && farmerId !== '' && farmerId !== null) {
        list = list.filter(function (s) { return String(s.farmerId) === String(num(farmerId)); });
      }
      return rules.paginate(list, ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
    },
  },

  'GET /api/admin/settlement/detail': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      const s = ctx.d.settlements.filter(function (x) { return x.settlementNo === str(ctx.q.settlementNo); })[0];
      if (!s) throw bizError(40012, '结算单不存在');
      return Object.assign({}, s, {
        items: ctx.d.orders
          .filter(function (o) {
            return o.status === 3 && o.items.some(function (it) { return it.farmerId === s.farmerId; });
          })
          .slice(0, 10)
          .map(function (o) {
            return {
              orderNo: o.orderNo,
              date: adminRules.dayKey(o.createTime),
              incomeFen: o.items.filter(function (it) { return it.farmerId === s.farmerId; })
                .reduce(function (sum, it) { return sum + (it.farmerIncome || 0); }, 0),
            };
          }),
        debts: ctx.d.debts.filter(function (d) { return d.deductSettlementNo === s.settlementNo; }),
      });
    },
  },

  /** 生成结算单：欠款抵扣**只在此处**批量计算（主文档 Q18/Q21） */
  'POST /api/admin/settlement/generate': {
    auth: 'admin',
    perm: 'settlement:settlement:confirm',
    handle: function (ctx) {
      let deducted = 0;
      ctx.d.debts
        .filter(function (d) { return d.status === 0; })
        .forEach(function (d) {
          d.status = 1;
          d.deductSettlementNo = 'JS-T+' + String(Date.now()).slice(-8);
          deducted += d.amountFen;
        });
      adminRules.writeOperationLog(ctx.d, ctx.admin, '结算管理', '生成结算单', '', '抵扣欠款 ' + deducted + ' 分', {}, { deducted: deducted });
      adminRules.pushAdminMessage(ctx.d, 'fund', '结算单已生成',
        '本次生成结算单并批量抵扣欠款 ' + (deducted / 100).toFixed(2) + ' 元', '/settlement');
      ctx.save();
      return { deductedFen: deducted };
    },
  },

  'POST /api/admin/settlement/confirm': {
    auth: 'admin',
    perm: 'settlement:settlement:confirm',
    handle: async function (ctx) {
      const s = ctx.d.settlements.filter(function (x) { return x.settlementNo === str(ctx.q.settlementNo); })[0];
      if (!s) throw bizError(40012, '结算单不存在');
      const target = num(ctx.q.status, 3);
      // 已到终态（3 已结算）不允许再动：结算是打款动作，重复确认 = 重复打款
      if (Number(s.status) >= 3) throw bizError(40906, '该结算单已结算，请刷新');
      await claimSettlement(ctx, s, target);
      const before = { status: s.status };
      s.status = target;
      s.voucherUrl = str(ctx.q.voucherUrl, s.voucherUrl);
      s.remark = str(ctx.q.remark, s.remark);
      s.operatorId = ctx.admin.adminId;
      s.settleTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      adminRules.writeOperationLog(ctx.d, ctx.admin, '结算管理', '标记已结算', s.settlementNo, s.farmerName, before, { status: s.status });
      ctx.save();
      return s;
    },
  },

  'GET /api/admin/settlement/debt/list': {
    auth: 'admin',
    perm: 'settlement:debt:view',
    handle: function (ctx) {
      let list = ctx.d.debts.slice();
      const status = ctx.q.status;
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter(function (x) { return x.status === num(status); });
      }
      return rules.paginate(list, ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
    },
  },

  'GET /api/admin/settlement/export': {
    auth: 'admin',
    perm: 'settlement:settlement:export',
    handle: function (ctx) {
      adminRules.writeOperationLog(ctx.d, ctx.admin, '结算管理', '导出结算单', '', '导出 ' + ctx.d.settlements.length + ' 条', {}, {});
      ctx.save();
      return {
        filename: '结算单',
        header: ['结算单号', '农户', '结算周期', '订单数', '应结(元)', '抵扣欠款(元)', '实结(元)', '状态'],
        rows: ctx.d.settlements.map(function (s) {
          return [
            s.settlementNo,
            s.farmerName,
            s.periodStart + ' ~ ' + s.periodEnd,
            s.orderCount,
            (s.incomeFen / 100).toFixed(2),
            (s.deductDebtFen / 100).toFixed(2),
            (s.actualFen / 100).toFixed(2),
            STATUS_TEXT[s.status] || '-',
          ];
        }),
      };
    },
  },
};
