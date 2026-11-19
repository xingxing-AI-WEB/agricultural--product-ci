/**
 * C 端分账展示参数（免登录）
 *
 * 只下发展示必需字段：推广员佣金比例、自购抵扣口径、爱心值汇率、兑换开关。
 * 内部资金口径（供货方/平台科目、佣金池内部分配比、技术服务费、税金、无推荐人归属、
 * T+N）一律不下发——那部分只对运营端超管可见（见 routes/admin/settlementConfig.js）。
 *
 * 比例未配置时返回 pending 状态而不是报错：前端据此隐藏/降级推广模块，
 * 但不影响浏览下单。
 */

const settlementConfig = require('../settlementConfig');

/** 万分比 → 可直出的百分比文案（2000 → '20%'，2555 → '25.55%'） */
function pct(bp) {
  if (bp === null || bp === undefined) return null;
  const v = Math.round(bp) / 100;
  return String(v) + '%';
}

module.exports = {
  'GET /api/mp/settlement/params': {
    // 故意不设 auth：游客浏览商品时也能展示分享可得；自购优惠不在公开页宣传。
    handle: function (ctx) {
      const eff = settlementConfig.effective(ctx.d, {
        categoryKey: ctx.q.categoryKey,
        skuId: ctx.q.skuId,
      });
      const c = eff.config;
      const configured = settlementConfig.isConfigured(c);
      return {
        configured: configured,
        status: configured ? 'configured' : 'pending',
        statusText: configured ? '' : '推广奖励规则待平台公布',
        // 推广员所得（三科目中的推广员科目，万分比）
        promoterRateBp: configured && c.promoterRateBp !== null && c.promoterRateBp !== undefined
          ? c.promoterRateBp : null,
        promoterRateText: configured ? pct(c.promoterRateBp) : null,
        // 自购仅适用于“商品归买家本人”的内部场景，不能面向普通浏览用户宣传。
        selfPurchaseRateBp: null,
        selfPurchaseText: null,
        // 爱心值汇率：1 元 = loveRate 爱心值
        loveRate: c.loveRate,
        exchangeEnabled: !!c.exchangeEnabled,
      };
    },
  },
};
