/** 订单管理（/admin/order/*）：催付 / 售后；履约发货在 admin/fulfill.js */

const adminRules = require('../../adminRules');
const merchantScope = require('../../merchantScope');
const merchantOrders = require('../../merchantOrders');
const rules = require('../../rules');
const util = require('../../util');
const payment = require('../../payment');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

const STATUS_BY_TAB = { pay: 0, ship: 1, receive: 2, done: 3, aftersale: 5 };

function filterStatus(value) {
  const key = str(value).trim();
  if (key in STATUS_BY_TAB) return STATUS_BY_TAB[key];
  return num(key, NaN);
}

/** 商家只能碰自己的单；不归自己时按不存在返回，避免泄露单号。 */
function scopedOrder(ctx, orderNo) {
  const o = rules.findOrder(str(orderNo));
  if (!o) throw bizError(40005, '订单不存在');
  const m = merchantScope.merchantOf(ctx.d, ctx.admin);
  if (m.kind !== 'platform' && !merchantScope.ownsOrder(m, o)) throw bizError(40005, '订单不存在');
  return o;
}

/** 买家昵称：订单表只存 userId，昵称在 users 表里 */
function nicknameOf(d, userId) {
  const u = (d.users || []).filter(function (x) { return Number(x.userId) === Number(userId); })[0];
  return u ? String(u.nickname || '') : '';
}

/**
 * 订单关键词检索：订单号 / 买家姓名 / 买家昵称 / 用户 ID / 手机号（支持只输后四位）
 *
 * 为什么不能只按订单号搜：客服接到的诉求几乎都是「张三说没收到货」「尾号 8899 的要退款」
 * 「这个用户 ID 下的单退一下」，手上根本没有订单号。原实现只匹配 orderNo，
 * 运营必须先绕到别的模块把单号翻出来才查得到 —— 一个「有入口但没有前提条件」的空功能。
 *
 * 手机号只参与服务端匹配，回包里的买家信息仍然是脱敏的（adminOrderRow），
 * 因此放开模糊匹配不会多泄露一位号码；真要打电话走 order/contact 受控接口。
 */
function matchKeyword(d, o, kw) {
  if (String(o.orderNo || '').indexOf(kw) > -1) return true;
  if (String(o.receiverName || '').indexOf(kw) > -1) return true;
  if (String(o.receiverPhone || '').indexOf(kw) > -1) return true;
  if (String(o.userId || '').indexOf(kw) > -1) return true;
  return nicknameOf(d, o.userId).indexOf(kw) > -1;
}

module.exports = {
  'GET /api/admin/order/list': {
    auth: 'admin',
    perm: 'order:order:view',
    handle: function (ctx) {
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      let list = merchantScope.filterOrders(m, ctx.d.orders.slice());
      const status = ctx.q.status;
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        const wanted = filterStatus(status);
        if (!Number.isFinite(wanted)) throw bizError(40011, '订单状态筛选值无效');
        list = list.filter(function (o) { return o.status === wanted; });
      }
      const range = str(ctx.q.timeRange);
      if (range && range !== 'all') {
        list = list.filter(function (o) { return adminRules.withinRange(o.createTime, range); });
      }
      const orderNo = str(ctx.q.orderNo).trim();
      if (orderNo) list = list.filter(function (o) { return String(o.orderNo).indexOf(orderNo) > -1; });
      const buyer = str(ctx.q.buyer).trim();
      if (buyer) list = list.filter(function (o) { return String(o.receiverName).indexOf(buyer) > -1; });
      // keyword 是统一检索口（订单号 / 姓名 / 昵称 / 用户 ID / 手机号后四位）；orderNo 保留兼容老调用
      const keyword = str(ctx.q.keyword).trim();
      if (keyword) list = list.filter(function (o) { return matchKeyword(ctx.d, o, keyword); });
      list.sort(function (a, b) { return b.createTime - a.createTime; });
      const page = rules.paginate(list, ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
      page.list = page.list.map(function (o) {
        return adminRules.adminOrderRow(merchantOrders.scopedOrder(m, o), ctx.d);
      });
      return page;
    },
  },

  'GET /api/admin/order/detail': {
    auth: 'admin',
    perm: 'order:order:view',
    handle: function (ctx) {
      const o = scopedOrder(ctx, ctx.q.orderNo);
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      const view = adminRules.adminOrderDetail(merchantOrders.scopedOrder(m, o), ctx.d);
      if (m.kind === 'farmer') {
        view.farmerIncomeFen = (merchantScope.orderItemsFor(m, o) || []).reduce(function (s, it) {
          return s + Number(it.farmerIncome || 0);
        }, 0);
      }
      return view;
    },
  },

  /**
   * 查看完整收件信息（客服回电 / 核对地址用）
   *
   * 为什么单独一个接口：详情页的手机号与姓名在 adminRules.adminOrderDetail 里
   * 是强制脱敏的（合规要求），但客服「用户说没收到货」时必须能打通电话。
   * 数据本来就在订单里（发货清单早已下发完整 receiverPhone），
   * 缺的是一个受控的查看入口 —— 所以这里用独立权限点 + 落操作日志。
   */
  'GET /api/admin/order/contact': {
    auth: 'admin',
    perm: 'order:contact:view',
    handle: function (ctx) {
      const o = scopedOrder(ctx, ctx.q.orderNo);
      const out = {
        orderNo: o.orderNo,
        receiverName: o.receiverName || '',
        receiverPhone: o.receiverPhone || '',
        receiverAddress: o.receiverAddress || '',
      };
      adminRules.writeOperationLog(ctx.d, ctx.admin, '订单管理', '查看完整收件信息',
        o.orderNo, adminRules.maskName(out.receiverName, ctx.d) + ' / ' + adminRules.maskPhone(out.receiverPhone, ctx.d),
        {}, { userId: Number(o.userId || 0) });
      ctx.save();
      return out;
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
      // 真正发给买家：之前只写运营消息，买家端完全不知道被催付
      require('../../notify').push(
        ctx.d, o.userId, 'order', '订单待支付提醒',
        '订单 ' + o.orderNo + ' 尚未支付，请尽快完成支付，避免超时自动取消。',
        { noticeKey: 'urge:' + o.orderNo + ':' + o.urgeCount }
      );
      adminRules.pushAdminMessage(
        ctx.d, 'order', '已催付',
        '订单 ' + o.orderNo + ' 第 ' + o.urgeCount + ' 次催付已发送（站内信）', '/order',
        'urge-admin:' + o.orderNo + ':' + o.urgeCount
      );
      adminRules.writeOperationLog(
        ctx.d, ctx.admin, '订单管理', '催付', o.orderNo,
        '第 ' + o.urgeCount + ' 次催付', {}, { urgeCount: o.urgeCount }
      );
      ctx.save();
      return { urgeCount: o.urgeCount, max: adminRules.BIZ.URGE_MAX_TIMES };
    },
  },

  /**
   * 售后审核。
   *
   * 审核通过后先进入“审核通过 / 渠道退款中”，渠道确认成功才把订单置为已退款。
   * JSON/mock 环境自动模拟渠道成功；真实环境由退款通知或主动查单推进终态。
   */
  'POST /api/admin/order/aftersale/handle': {
    auth: 'admin',
    perm: 'order:order:aftersale',
    handle: async function (ctx) {
      const o = scopedOrder(ctx, ctx.q.orderNo);
      merchantOrders.assertWholeOrder(merchantScope.merchantOf(ctx.d, ctx.admin), o);
      if (o.status !== 5) throw bizError(40904, '订单状态已变更，请刷新');
      const result = str(ctx.q.result);
      if (result !== 'agree' && result !== 'reject') {
        throw bizError(40008, '售后处理结果只能是 agree / reject');
      }
      const before = { status: o.status, refundStatus: o.refund && o.refund.status };
      let output;
      if (result === 'agree') {
        output = await payment.approveAndProcessRefund(ctx, ctx.admin, o);
        adminRules.writeOperationLog(
          ctx.d, ctx.admin, '订单管理', '售后审核通过', o.orderNo, o.orderNo,
          before, {
            refundStatus: o.refund && o.refund.status,
            channelRefundNo: o.refund && o.refund.channelRefundNo,
            channelPending: !!output.channelPending,
          }
        );
      } else {
        payment.rejectRefund(ctx, ctx.admin, o, str(ctx.q.remark, ''));
        adminRules.writeOperationLog(
          ctx.d, ctx.admin, '订单管理', '售后驳回', o.orderNo, o.orderNo,
          before, { status: o.status, refundStatus: o.refund && o.refund.status }
        );
      }
      o.remark = str(ctx.q.remark, o.remark || '');
      ctx.save();
      return adminRules.adminOrderDetail(o, ctx.d);
    },
  },

  /**
   * 退款失败重试（2026-11-13 资金对账审查 P0-1）。
   * 渠道退款失败后此前只能线下人工处理；现在运营可直接把退款单
   * 重新提交渠道（同一 outRefundNo，渠道侧幂等），stateHistory 保留重试轨迹。
   */
  'POST /api/admin/order/refund/retry': {
    auth: 'admin',
    perm: 'order:order:aftersale',
    handle: async function (ctx) {
      const o = scopedOrder(ctx, ctx.q.orderNo);
      merchantOrders.assertWholeOrder(merchantScope.merchantOf(ctx.d, ctx.admin), o);
      const before = { status: o.status, refundStatus: o.refund && o.refund.status };
      const output = await payment.retryFailedRefund(ctx, ctx.admin, o);
      adminRules.writeOperationLog(
        ctx.d, ctx.admin, '订单管理', '退款失败重试', o.orderNo, o.orderNo,
        before, { refundStatus: o.refund && o.refund.status, channelPending: !!output.channelPending }
      );
      ctx.save();
      return adminRules.adminOrderDetail(o, ctx.d);
    },
  },
};
