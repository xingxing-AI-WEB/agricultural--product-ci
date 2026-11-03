/** 订单管理（/admin/order/*）：催付 / 售后；履约接单核销在 admin/fulfill.js */

const adminRules = require('../../adminRules');
const merchantScope = require('../../merchantScope');
const rules = require('../../rules');
const util = require('../../util');
const distribute = require('../../distribute');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

/** 商家只能碰自己的单：不归自己时按「不存在」返回，别用 403 暴露单号存在性 */
function scopedOrder(ctx, orderNo) {
  const o = rules.findOrder(str(orderNo));
  if (!o) throw bizError(40005, '订单不存在');
  const m = merchantScope.merchantOf(ctx.d, ctx.admin);
  if (m.kind !== 'platform' && !merchantScope.ownsOrder(m, o)) throw bizError(40005, '订单不存在');
  return o;
}

module.exports = {
  'GET /api/admin/order/list': {
    auth: 'admin',
    perm: 'order:order:view',
    handle: function (ctx) {
      // 商家视角：先按归属收窄再筛选，否则分页总数会把别人家的单算进来
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      let list = merchantScope.filterOrders(m, ctx.d.orders.slice());
      const status = ctx.q.status;
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter(function (o) { return o.status === num(status); });
      }
      const range = str(ctx.q.timeRange);
      if (range && range !== 'all') {
        list = list.filter(function (o) { return adminRules.withinRange(o.createTime, range); });
      }
      const orderNo = str(ctx.q.orderNo).trim();
      if (orderNo) list = list.filter(function (o) { return String(o.orderNo).indexOf(orderNo) > -1; });
      const buyer = str(ctx.q.buyer).trim();
      if (buyer) list = list.filter(function (o) { return String(o.receiverName).indexOf(buyer) > -1; });
      list.sort(function (a, b) { return b.createTime - a.createTime; });
      const page = rules.paginate(list, ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
      page.list = page.list.map(function (o) { return adminRules.adminOrderRow(o, ctx.d); });
      return page;
    },
  },

  'GET /api/admin/order/detail': {
    auth: 'admin',
    perm: 'order:order:view',
    handle: function (ctx) {
      const o = scopedOrder(ctx, ctx.q.orderNo);
      return adminRules.adminOrderDetail(o, ctx.d);
    },
  },

  'POST /api/admin/order/urge': {
    auth: 'admin',
    perm: 'order:order:urge',
    handle: function (ctx) {
      const o = scopedOrder(ctx, ctx.q.orderNo);
      if (o.status !== 0) throw bizError(40902, '仅待付款订单可催付');
      o.urgeCount = o.urgeCount || 0;
      if (o.urgeCount >= adminRules.BIZ.URGE_MAX_TIMES) {
        throw bizError(40903, '催付已达上限（同一订单最多 ' + adminRules.BIZ.URGE_MAX_TIMES + ' 次）');
      }
      o.urgeCount += 1;
      o.urgeTimes = o.urgeTimes || [];
      o.urgeTimes.push(util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'));
      adminRules.pushAdminMessage(ctx.d, 'order', '已催付', '订单 ' + o.orderNo + ' 第 ' + o.urgeCount + ' 次催付已发送（订阅消息）', '/order');
      adminRules.writeOperationLog(ctx.d, ctx.admin, '订单管理', '催付', o.orderNo, '第 ' + o.urgeCount + ' 次催付', {}, { urgeCount: o.urgeCount });
      ctx.save();
      return { urgeCount: o.urgeCount, max: adminRules.BIZ.URGE_MAX_TIMES };
    },
  },

  'POST /api/admin/order/aftersale/handle': {
    auth: 'admin',
    perm: 'order:order:aftersale',
    handle: function (ctx) {
      const o = scopedOrder(ctx, ctx.q.orderNo);
      if (o.status !== 5) throw bizError(40904, '订单状态已变更，请刷新');
      const result = str(ctx.q.result);
      const before = { status: o.status };
      if (result === 'agree') {
        o.status = 6;
        o.afterSaleResult = '同意';
        // v0.4 一级分销：退款 → 该单佣金置失效，避免「下单返佣再退款」套利
        const invalidCount = distribute.invalidateByOrder(ctx, o.orderNo);
        if (invalidCount) {
          adminRules.pushAdminMessage(ctx.d, 'fund', '分销佣金已置失效',
            '订单 ' + o.orderNo + ' 退款，其 ' + invalidCount + ' 条分销佣金已置失效', '/commission');
        }
        // 客户 2026-10-26 拍板：退款要回收已发放的爱心值。
        // 只回收「已解冻入账」的那部分；没解冻就退款的单本来就没有流水（佣金失效即永不产生）。
        const revoke = require('../../loveValue').revokeByOrder(ctx.d, o.orderNo);
        if (revoke.count) {
          adminRules.pushAdminMessage(ctx.d, 'fund', '爱心值已回收',
            '订单 ' + o.orderNo + ' 退款：收回 ' + revoke.count + ' 笔共 ' + revoke.amount +
              ' 爱心值' + (revoke.overdraft.length ? '，其中 ' + revoke.overdraft.length +
              ' 个账户余额不足已扣成负数（需人工核对）' : ''), '/love-records');
        }
        // T6：结算快照回冲 —— 已分账的按快照比例反向写台账，未分账的直接作废
        const rev = require('../../settlementEngine').reverse(ctx.d, o);
        if (rev.reversed) {
          adminRules.pushAdminMessage(ctx.d, 'fund', '结算台账已回冲',
            '订单 ' + o.orderNo + ' 退款：' + rev.reason, '/settlement-config');
        }
        // 场景 B：农户已结算后退款 → 生成欠款挂账，下期结算批量抵扣（Q18/Q21）
        const farmerId = o.items[0] && o.items[0].farmerId;
        const settled = ctx.d.settlements.some(function (s) {
          return s.farmerId === farmerId && s.status === 3;
        });
        if (settled) {
          ctx.d.seq.debt += 1;
          ctx.d.debts.unshift({
            id: ctx.d.seq.debt,
            farmerId: farmerId,
            farmerName: o.items[0].farmerName,
            orderNo: o.orderNo,
            refundNo: 'TK' + String(o.orderNo).slice(-6),
            amountFen: adminRules.orderFarmerIncome(o),
            status: 0,
            deductSettlementNo: '',
            createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
          });
          adminRules.pushAdminMessage(ctx.d, 'fund', '已生成农户欠款挂账', '订单 ' + o.orderNo + ' 已结算后退款，生成挂账待下期抵扣', '/settlement');
        }
        if (o.refund) {
          o.refund.status = 3;
          o.refund.finishTime = util.formatTime(Date.now());
        }
        adminRules.pushAdminMessage(ctx.d, 'order', '售后已同意并退款', '订单 ' + o.orderNo + ' 已退款给用户', '/order');
        require('../../sweep').pushMessage(ctx.d, 'order', '售后已处理', '订单 ' + o.orderNo + ' 的售后申请已通过，退款将原路返回。');
      } else {
        o.status = 3;
        o.afterSaleResult = '驳回';
        if (o.refund) o.refund.status = 2;
        require('../../sweep').pushMessage(ctx.d, 'order', '售后已驳回', '订单 ' + o.orderNo + ' 的售后申请未通过。');
      }
      o.remark = str(ctx.q.remark, o.remark || '');
      adminRules.writeOperationLog(ctx.d, ctx.admin, '订单管理', result === 'agree' ? '售后同意' : '售后驳回',
        o.orderNo, o.orderNo, before, { status: o.status, remark: o.remark });
      ctx.save();
      return adminRules.adminOrderDetail(o, ctx.d);
    },
  },
};
