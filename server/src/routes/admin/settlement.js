/** 结算与欠款（/admin/settlement/*） */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const util = require('../../util');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');
const { claim } = require('../../claim');

const STATUS_TEXT = ['待确认', '已确认', '已打款', '已结算'];

/**
 * 问题6：老系统迁移数据隔离。
 *
 * 迁移过来的历史行带 `dataVersion: 0`（或 `migrationFlag: 1`），新数据一律是 1。
 * 默认**不返回**历史行，避免老账混进当前结算口径；运营要看再显式带 `includeLegacy=1`，
 * 返回时打 `legacy: true`，前端据此标「历史迁移」。
 *
 * 兼容：老记录既没有 dataVersion 也没有 migrationFlag → 视为正常数据（宁可多展示也不误伤）。
 */
function isLegacyRow(r) {
  if (!r) return false;
  if (r.migrationFlag !== undefined && r.migrationFlag !== null) return Number(r.migrationFlag) === 1;
  if (r.dataVersion !== undefined && r.dataVersion !== null) return Number(r.dataVersion) !== 1;
  return false;
}

/** 只留当前口径的数据；要历史数据时传 includeLegacy=1 */
function filterLegacy(list, q) {
  const include = q && (q.includeLegacy === '1' || q.includeLegacy === 1 || q.includeLegacy === true);
  return include ? list : list.filter(function (r) { return !isLegacyRow(r); });
}

/** 给行打 legacy 标记（前端打「历史迁移」标签用） */
function markLegacy(list) {
  return list.map(function (r) {
    if (!isLegacyRow(r)) return r;
    return Object.assign({}, r, { legacy: true });
  });
}

/**
 * 结算确认的并发保护（同 farmer/audit 的 claimCert 思路）。
 *
 * 快照模型下两个请求会各自读到「待确认」从而双双确认成功 —— 结算单一旦被确认
 * 就可能触发打款，重复确认等于重复打款。这里让数据库仲裁：
 * 只允许状态向前推进，且不能越过终态 3。
 */
async function claimSettlement(ctx, s, target) {
  await claim({
    table: 'settlements',
    pk: 'settlement_no',
    id: String(s.settlementNo),
    // 只允许向前推进，且不越过终态 3
    expect: 'status < 3 AND status < ' + Number(target),
    set: { status: Number(target) },
    conflictCode: 40906,
    conflictMessage: '该结算单已被确认或已结算，请刷新',
  });
}

module.exports = {
  'GET /api/admin/settlement/list': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      let list = filterLegacy(ctx.d.settlements.slice(), ctx.q);
      const status = ctx.q.status;
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter(function (s) { return s.status === num(status); });
      }
      const farmerId = ctx.q.farmerId;
      if (farmerId !== undefined && farmerId !== '' && farmerId !== null) {
        list = list.filter(function (s) { return String(s.farmerId) === String(num(farmerId)); });
      }
      const page = rules.paginate(list, ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
      page.list = markLegacy(page.list);
      return page;
    },
  },

  'GET /api/admin/settlement/detail': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      const s = ctx.d.settlements.filter(function (x) { return x.settlementNo === str(ctx.q.settlementNo); })[0];
      if (!s) throw bizError(40012, '结算单不存在');
      // 问题6：老系统迁移数据在明细里也要打标，前端一致显示「历史迁移」
      return Object.assign({}, markLegacy([s])[0], {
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
        // 问题6：明细里的欠款同样打 legacy 标记，前端一致显示「历史迁移」
        debts: markLegacy(ctx.d.debts.filter(function (d) { return d.deductSettlementNo === s.settlementNo; })),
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
      let list = filterLegacy(ctx.d.debts.slice(), ctx.q);
      const status = ctx.q.status;
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter(function (x) { return x.status === num(status); });
      }
      const page = rules.paginate(list, ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
      page.list = markLegacy(page.list);
      return page;
    },
  },

  'GET /api/admin/settlement/export': {
    auth: 'admin',
    perm: 'settlement:settlement:export',
    handle: function (ctx) {
      // 问题6：导出同样要隔离老数据，否则导出的 CSV 会把迁移数据混进当前口径
      const exportList = filterLegacy(ctx.d.settlements.slice(), ctx.q);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '结算管理', '导出结算单', '', '导出 ' + exportList.length + ' 条', {}, {});
      ctx.save();
      return {
        filename: '结算单',
        header: ['结算单号', '农户', '结算周期', '订单数', '应结(元)', '抵扣欠款(元)', '实结(元)', '状态'],
        rows: exportList.map(function (s) {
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
