/** 订单管理（/admin/order/*）：催付 / 售后；履约接单核销在 admin/fulfill.js */

const adminRules = require('../../adminRules');
const merchantScope = require('../../merchantScope');
const rules = require('../../rules');
const util = require('../../util');
const distribute = require('../../distribute');
const orderState = require('../../orderState');
const store = require('../../store');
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
    handle: async function (ctx) {
      const o = scopedOrder(ctx, ctx.q.orderNo);
      if (o.status !== 5) throw bizError(40904, '订单状态已变更，请刷新');
      const result = str(ctx.q.result);
      const before = { status: o.status };
      /*
       * 并发保护说明（2026-11-03）：orders 集合在 mysqlStore 的 commit 阶段自带
       * 乐观锁 CAS（UPDATE ... WHERE version = 读入值），两个运营同时审核时
       * 后提交者会拿 40905 并整单回滚，不会双写台账 / 双回收爱心值。
       * 这里**不要**再额外做原子抢占：提前改 version 会让 commit 的 CAS 匹配不上，
       * 反而把所有审核都打挂（本次排查已踩过这个坑）。
       */
      // 审核留痕：谁、什么时候审的（出争议时这是唯一证据）
      const auditorId = Number(ctx.admin.adminId || ctx.admin.id || 0);
      const auditAt = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      let rollbackTodo = [];
      if (result === 'agree') {
        /*
         * 状态迁移走状态机：5 → 6 只在白名单内，写流水 + version 自增。
         * 改造前直接 o.status = 6，运营端连点两次「同意」会写两次佣金失效、
         * 两次爱心值回收、两次台账回冲（账就烂了）。
         */
        orderState.transition(ctx, o, orderState.STATUS.REFUNDED, {
          triggerEnd: 'OPS', operatorId: auditorId,
          bizSeq: o.refund ? String(o.refund.refundNo || '') : '',
          remark: '运营审核通过，原路退款',
        });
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
          o.refund.auditorId = auditorId;
          o.refund.auditAt = auditAt;
          /*
           * 渠道退款单号（对账 R17）：没有它就无法证明钱真的退了，
           * 「运营点了同意」不等于「用户收到钱」。
           * 真实接入微信支付后，这里填微信退款回调返回的 refund_id；
           * 演示支付阶段用本地退款单号占位，保证字段不为空且全局唯一可追溯。
           */
          o.refund.channelRefundNo = String(ctx.q.channelRefundNo || '').trim()
            || ('CH' + String(o.refund.refundNo || '').replace(/^RF/, ''));
          o.refund.refundedAt = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
        }
        /*
         * 资金台账兜底：无论是否已分账，退款必须有一条出账流水（R2 / R18）。
         * reverse() 只对已分账单写 refund_out，未分账单会漏。
         */
        require('../../settlementEngine').ensureRefundOut(ctx.d, o);
        /*
         * 库存回滚（修复 2026-11-03）：
         * 本期售后只有「已完成订单的仅退款」（mp/order/refund 要求 status=3），
         * 货不退回仓库，所以已发货单不回滚库存、也不写回滚流水 —— 这是业务规则，
         * 不是缺陷。下面这段只兜底「未发货就进入售后」的异常单（当前正常链路不可达，
         * 但脏数据/未来开放未发货退款时必须有正确行为）。
         *
         * 改造前只调 plan() 写流水、丢掉返回值，从不调 releaseStock()：
         * 结果是「流水说还了 2 件、实际库存一件没加」，且唯一键幂等让这笔永远补不回来，
         * 账实不符比不回滚更隐蔽。这里与取消链路（mp.trade.js）保持一致：
         * plan() 去重出 todo → 末尾 await store.releaseStock(todo) 原子加回。
         */
        if (!o.shipTime) {
          rollbackTodo = require('../../stockRollback').plan(ctx.d, o.orderNo, o.items, 'refund');
        }
        adminRules.pushAdminMessage(ctx.d, 'order', '售后已同意并退款', '订单 ' + o.orderNo + ' 已退款给用户', '/order');
        require('../../sweep').pushMessage(ctx.d, 'order', '售后已处理', '订单 ' + o.orderNo + ' 的售后申请已通过，退款将原路返回。');
      } else {
        /*
         * 驳回：回到「进入售后那一刻」定格的状态（1/2/3 都有可能）。
         * 改造前硬编码回 3（已完成）—— 待发货阶段被驳回的单会被直接判成已完成，
         * 用户没收到货却显示交易成功，商家端也不用发货了，属于严重跨端不一致。
         */
        const back = Number(o.statusBeforeRefund);
        orderState.transition(ctx, o, back < 0 ? orderState.STATUS.DONE : back, {
          triggerEnd: 'OPS', operatorId: auditorId,
          bizSeq: o.refund ? String(o.refund.refundNo || '') : '',
          remark: '运营驳回售后申请',
        });
        o.afterSaleResult = '驳回';
        if (o.refund) {
          o.refund.status = 2;
          o.refund.auditorId = auditorId;
          o.refund.auditAt = auditAt;
          o.refund.rejectReason = str(ctx.q.remark, '');
        }
        require('../../sweep').pushMessage(ctx.d, 'order', '售后已驳回', '订单 ' + o.orderNo + ' 的售后申请未通过。');
      }
      o.remark = str(ctx.q.remark, o.remark || '');
      adminRules.writeOperationLog(ctx.d, ctx.admin, '订单管理', result === 'agree' ? '售后同意' : '售后驳回',
        o.orderNo, o.orderNo, before, { status: o.status, remark: o.remark });
      /*
       * 真正加库存：数据库原子 UPDATE + 流水唯一键幂等仲裁（见 mysqlStore.releaseStock）。
       * 放在所有内存变更之后，避免业务中途抛错导致「库存加了、订单没变」。
       * 并发下即使两个请求都跑到这里，只有抢到 stock_rollback_log 唯一键的那个
       * 会真正加库存，杜绝「加了两次、流水只有一行」。
       */
      if (rollbackTodo.length) {
        await store.releaseStock(rollbackTodo, { orderNo: o.orderNo, reason: 'refund' });
      }
      ctx.save();
      return adminRules.adminOrderDetail(o, ctx.d);
    },
  },
};
