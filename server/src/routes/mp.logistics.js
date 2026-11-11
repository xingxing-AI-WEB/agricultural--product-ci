/** 快递100订阅轨迹回调。使用原始请求体校验签名，成功必须返回纯文本 ok。 */

const logistics = require('../logistics');

module.exports = {
  'POST /api/mp/logistics/kuaidi100/callback': {
    rawOk: true,
    handle: function (ctx) {
      const payload = logistics.parseKuaidi100Callback(ctx.body, ctx.headers);
      const result = logistics.applyTrackingPayload(ctx.d, payload);
      if (result.updated) ctx.save();
      return result;
    },
  },
};
