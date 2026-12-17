/** 快递100订阅轨迹回调。使用原始请求体校验签名，成功必须返回纯文本 ok。 */

const logistics = require('../logistics');

module.exports = {
  'POST /api/mp/logistics/kuaidi100/callback': {
    rawOk: true,
    handle: function (ctx) {
      const payload = logistics.parseKuaidi100Callback(ctx.body, ctx.headers);
      const result = logistics.applyTrackingPayload(ctx.d, payload);
      /*
       * 签收即完成（F4）：轨迹已证明签收时，把订单从「待收货」推进到「已完成」。
       * 迁移必须走 orderState.transition（乐观锁 + 状态流水 + 佣金/公益时长联动），
       * 由 confirmSigned 带 ctx 执行；它内部吞掉并发冲突，不阻断轨迹入库。
       */
      if (result.signed && result.orderNo) {
        const conf = logistics.confirmSigned(ctx.d, result.orderNo);
        result.confirmed = !!conf.done;
        if (conf.done) result.updated = true;
      }
      if (result.updated) ctx.save();
      return result;
    },
  },
};
