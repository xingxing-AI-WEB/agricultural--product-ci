/** 支付/退款主动查询与本地对账（运营端内部接口）。 */

const config = require('../../config');
const payment = require('../../payment');
const wechatPay = require('../../wechatPay');
const rules = require('../../rules');
const { bizError } = require('../../http');
const { str } = require('./_shared');

function requireWechat() {
  if (payment.paymentMode() !== 'wechat') {
    throw bizError(40920, '当前是演示支付模式，主动查单仅用于真实微信支付环境');
  }
  if (!wechatPay.credentialsReady(config.payment.wechat)) {
    throw bizError(50301, '微信支付商户参数未配置完整');
  }
}

module.exports = {
  /** 逐单核对订单、支付、退款、商家结算，不需要微信凭证。 */
  'GET /api/admin/payment/reconcile': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      return payment.reconcileLocal(ctx.d);
    },
  },

  /**
   * 支付主动查询补偿。回调丢失时由运营或定时任务调用；
   * SUCCESS 会复用 completePayment 的金额校验和通知幂等。
   */
  'POST /api/admin/payment/query': {
    auth: 'admin',
    perm: 'settlement:settlement:confirm',
    handle: async function (ctx) {
      requireWechat();
      const order = rules.findOrder(str(ctx.q.orderNo));
      if (!order) throw bizError(40403, '订单不存在');
      const tx = payment.findOrderPayment(ctx.d, order.orderNo);
      if (!tx || tx.provider !== 'wechat') throw bizError(40401, '微信支付流水不存在');
      const shop = (ctx.d.shops || []).filter(function (s) {
        return Number(s.shopId) === Number(order.shopId);
      })[0] || {};
      const result = await wechatPay.queryPayment(tx, { shop: shop });
      if (result.trade_state === 'SUCCESS') {
        await payment.completePayment(ctx, {
          orderNo: order.orderNo,
          outTradeNo: tx.outTradeNo,
          transactionId: result.transaction_id,
          amountFen: Number(result.amount && result.amount.total),
          successTime: result.success_time ? Date.parse(result.success_time) : Date.now(),
          eventId: 'QUERY-' + result.transaction_id + '-SUCCESS',
          provider: 'wechat',
          payload: result,
        });
        ctx.save();
      }
      return {
        orderNo: order.orderNo,
        tradeState: result.trade_state,
        localStatus: order.status,
        localPaymentStatus: order.paymentStatus,
        amountFen: Number(result.amount && result.amount.total || 0),
        transactionId: result.transaction_id || '',
      };
    },
  },

  /** 退款主动查询补偿：只有 SUCCESS 才结束订单，异常状态进入退款失败待处理。 */
  'POST /api/admin/payment/refund/query': {
    auth: 'admin',
    perm: 'settlement:settlement:confirm',
    handle: async function (ctx) {
      requireWechat();
      const refund = payment.findRefund(ctx.d, str(ctx.q.refundNo));
      if (!refund) throw bizError(40401, '退款流水不存在');
      const order = rules.findOrder(refund.orderNo);
      if (!order) throw bizError(40403, '订单不存在');
      const result = await wechatPay.queryRefund(refund);
      if (result.refund_status === 'SUCCESS') {
        await payment.completeRefund(ctx, order, {
          channelRefundNo: result.refund_id,
          eventId: 'QUERY-REFUND-' + result.refund_id + '-SUCCESS',
          provider: 'wechat',
          payload: result,
        });
        ctx.save();
      } else if (result.refund_status === 'ABNORMAL' || result.refund_status === 'CLOSED') {
        payment.failRefund(ctx, order, {
          reason: result.refund_status,
          eventId: 'QUERY-REFUND-' + refund.outRefundNo + '-' + result.refund_status,
          provider: 'wechat',
          payload: result,
        });
        ctx.save();
      }
      return {
        refundNo: refund.refundNo,
        refundStatus: result.refund_status,
        localStatus: order.status,
        localRefundStatus: order.refund && order.refund.status,
      };
    },
  },
};
