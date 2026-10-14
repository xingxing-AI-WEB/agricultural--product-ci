/**
 * M3 · 履约路由（自提 / 配送）
 *
 * C 端：
 *   GET  /api/mp/fulfill/options   结算页履约方式选项（含不可选原因）
 *   POST /api/mp/order/confirm      配送确认收货（老路径语义不变）
 *   GET  /api/mp/order/pickup-code  自提码查询（用户出示给商家）
 *
 * 状态机复用既有 0–6，服务端唯一口径；本文件只做「入口 + 校验 + 文案」，
 * 规则本身在 src/fulfill.js，避免两端各写一套。
 */

const rules = require('../rules');
const util = require('../util');
const fulfill = require('../fulfill');
const distribute = require('../distribute');
const geo = require('../geo');
const { bizError } = require('../http');

const TYPE = fulfill.TYPE;

module.exports = {
  /**
   * 履约方式选项
   * 查询参数：shopId、goodsAmountFen、lng、lat
   * 返回两种方式（自提 / 配送）是否可选、费用、预计耗时、不可选原因。
   */
  'GET /api/mp/fulfill/options': {
    auth: 'mp',
    handle: function (ctx) {
      const q = ctx.q;
      const shopId = Number(q.shopId || 0);
      if (!shopId) throw bizError(40008, '请先选择门店');

      const shop = (ctx.d.shops || []).filter(function (s) { return s.shopId === shopId; })[0];
      if (!shop) throw bizError(40011, '门店不存在，请重新选择');
      if (Number(shop.status) !== 1) throw bizError(40011, '该门店暂停营业，请选择其他门店');

      const amount = Number(q.goodsAmountFen || 0);
      const loc = geo.resolveLocation(q.lng, q.lat);
      const hasGeo = Number(shop.lng) !== 0 && Number(shop.lat) !== 0;
      // 门店没坐标、或用户位置不可信（退到兜底点）时，距离是算不出来的，
      // 必须传 null 让前端把配送置灰，而不是拿兜底点算出一个假的「在范围内」
      const distanceM = hasGeo && !loc.fallback
        ? geo.distanceM(loc.lng, loc.lat, Number(shop.lng), Number(shop.lat))
        : null;

      const options = fulfill.optionsFor(shop, amount, distanceM);
      return {
        shopId: shop.shopId,
        shopName: shop.name,
        distanceM: distanceM === null ? 0 : Math.round(distanceM),
        distanceText: distanceM === null ? '' : (distanceM < 1000
          ? Math.round(distanceM) + 'm'
          : (distanceM / 1000).toFixed(1) + 'km'),
        // 距离算不出来时，前端据此提示「需补充位置信息」
        distanceKnown: distanceM !== null,
        options: options,
        // 默认推荐：优先自提（免运费），不可用再退配送
        recommendType: (options.filter(function (o) { return o.available; })[0] || {}).type || 0,
        address: q.addressId
          ? (ctx.d.addresses.filter(function (a) {
            return a.userId === ctx.user.userId && String(a.addressId) === String(q.addressId);
          })[0] || {}).detail || ''
          : '',
      };
    },
  },

  /**
   * 自提码查询（用户出示给商家）
   * 只在「自提 + 待取货」时返回码，避免用户提前拿到码
   */
  'GET /api/mp/order/pickup-code': {
    auth: 'mp',
    handle: function (ctx) {
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      if (Number(o.fulfillType || 0) !== TYPE.PICKUP) throw bizError(40006, '该订单不是到店自提');
      if (o.status !== 2) throw bizError(40006, '商家尚未接单，请稍后再试');
      return {
        orderNo: o.orderNo,
        pickupCode: o.pickupCode,
        shopName: (ctx.d.shops || []).filter(function (s) {
          return s.shopId === Number(o.shopId);
        })[0].name,
        readyAtText: o.pickupTime ? util.formatTime(o.pickupTime, 'YYYY-MM-DD HH:mm') : '',
        statusText: '请向门店店员出示此码',
      };
    },
  },

  /**
   * 配送确认收货
   * 商家配送记录 deliverTime；自提由商家核销完成，不走本接口。
   */
  'POST /api/mp/order/confirm': {
    auth: 'mp',
    handle: function (ctx) {
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      if (o.status !== 2) throw bizError(40006, '仅待收货订单可确认收货');
      o.status = 3;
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
