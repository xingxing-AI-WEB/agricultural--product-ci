/**
 * M3 · 履约路由（全国发快递）
 *
 * C 端：
 *   GET  /api/mp/fulfill/options   结算页履约选项（快递单选项，含费用与不可选原因）
 *   POST /api/mp/order/confirm     确认收货
 *
 * 自提（GET /api/mp/order/pickup-code）已随自提一起删除（2026-10-27）。
 * 状态机复用既有 0–6，服务端唯一口径；本文件只做「入口 + 校验 + 文案」，
 * 规则本身在 src/fulfill.js，避免两端各写一套。
 */

const rules = require('../rules');
const fulfill = require('../fulfill');
const distribute = require('../distribute');
const orderState = require('../orderState');
const { bizError } = require('../http');

const TYPE = fulfill.TYPE;

module.exports = {
  /**
   * 履约方式选项
   * 查询参数：shopId、goodsAmountFen
   * 快递是唯一方式：options 恒为 1 项；不再接收/返回定位与距离（全国范围无意义）。
   */
  'GET /api/mp/fulfill/options': {
    auth: 'mp',
    handle: function (ctx) {
      const q = ctx.q;
      const shopId = Number(q.shopId || 0);
      if (!shopId) throw bizError(40008, '请先选择店铺');

      const shop = (ctx.d.shops || []).filter(function (s) { return s.shopId === shopId; })[0];
      if (!shop) throw bizError(40011, '店铺不存在，请重新选择');
      if (Number(shop.status) !== 1) throw bizError(40011, '该店铺暂停营业，请选择其他店铺');

      const addr = q.addressId
        ? (ctx.d.addresses.filter(function (a) {
          return a.userId === ctx.user.userId && String(a.addressId) === String(q.addressId);
        })[0] || {})
        : {};
      // 收货省决定是否偏远：region 形如「新疆维吾尔自治区 乌鲁木齐市 ...」
      const province = String(addr.region || '').trim().split(/\s+/)[0];

      const policy = require('../freightTemplates').ofShop(ctx.d, shop);
      const options = fulfill.optionsFor(shop, Number(q.goodsAmountFen || 0), province, policy, Number(q.weightG || 0));
      return {
        shopId: shop.shopId,
        shopName: shop.name,
        options: options,
        // 快递恒可用（店铺支持时），前端默认选中
        recommendType: (options.filter(function (o) { return o.available; })[0] || {}).type || 0,
        address: addr.detail || '',
      };
    },
  },

  /**
   * 确认收货
   * 商家接单时已记录 deliverTime/shipTime。
   */
  'POST /api/mp/order/confirm': {
    auth: 'mp',
    handle: function (ctx) {
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      if (o.status !== 2) throw bizError(40006, '仅待收货订单可确认收货');
      orderState.transition(ctx, o, orderState.STATUS.DONE, {
        triggerEnd: 'MP', operatorId: ctx.user.userId, remark: '用户确认收货',
      });
      o.receiveTime = Date.now();
      o.finishTime = Date.now();
      o.deliverTime = o.deliverTime || o.receiveTime;
      // v0.4 一级分销：订单完成 → 计提佣金（冻结 7 天）；自购不计佣
      const comm = distribute.createCommissionOnDone(ctx, o);
      ctx.save();
      return { orderNo: o.orderNo, status: o.status };
    },
  },
};
