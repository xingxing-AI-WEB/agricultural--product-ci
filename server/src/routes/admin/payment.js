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

  /**
   * 退款主动查询补偿：只有 SUCCESS 才结束订单，异常状态进入退款失败待处理。
   *
   * **运维专用接口**（P3-5）：admin 前端与 wx-app 都没有调用点，设计上是
   * 「回调丢失时由运营在后台手工点一次 / 脚本调一次」，不是页面自动轮询的入口。
   * 权限沿用 settlement:settlement:confirm（确认结算的岗位）。它需要真实微信商户凭据，
   * 演示模式下一律 40920，不会静默空转。
   *
   * 字段名注意：`GET /v3/refund/domestic/refunds/{out_refund_no}` 的应答是 **status**，
   * 而 `refund_status` 是「退款结果通知」解密后的字段名。两套 API 字段不同，早期读错
   * `refund_status` 导致两个分支都进不去 —— 接口回 200、什么都没做、refundStatus 是 undefined。
   */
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
      const status = String((result && result.status) || '');
      /*
       * 幂等键一律用本地必填的 outRefundNo，不要用渠道返回的 refund_id：
       * 渠道字段缺失时 'QUERY-REFUND-' + undefined + '-xxx' 会让所有退款单撞同一个主键，
       * 于是第二笔起永远被判 duplicate、整事务回滚。
       */
      if (status === 'SUCCESS') {
        await payment.completeRefund(ctx, order, {
          channelRefundNo: result.refund_id,
          eventId: 'QUERY-REFUND-' + refund.outRefundNo + '-SUCCESS',
          provider: 'wechat',
          payload: result,
        });
        ctx.save();
      } else if (status === 'ABNORMAL' || status === 'CLOSED') {
        payment.failRefund(ctx, order, {
          reason: status,
          eventId: 'QUERY-REFUND-' + refund.outRefundNo + '-' + status,
          provider: 'wechat',
          payload: result,
        });
        ctx.save();
      } else if (status !== 'PROCESSING') {
        // 空/未知状态：渠道应答异常或新增枚举，查单不能白跑一次
        require('../../logger').warn('退款查单返回未识别状态', {
          refundNo: refund.refundNo,
          outRefundNo: refund.outRefundNo,
          status: status || '(empty)',
        });
      }
      return {
        refundNo: refund.refundNo,
        refundStatus: status,
        localStatus: order.status,
        localRefundStatus: order.refund && order.refund.status,
      };
    },
  },
};
