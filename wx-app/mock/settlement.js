/**
 * Mock · 结算配置层（模拟运营端「分账参数配置」）
 *
 * 真实环境这份配置由运营端超管填写，后端 settlementConfig 按 L1/L2/L3 就近生效，
 * 订单成交时定格进结算快照。Mock 里没有配置界面，因此写一份演示配置，
 * 只暴露「C 端能看到的那些字段」——与 server/src/routes/mp.settlement.js 完全同构，
 * 内部口径（供货方/平台科目、佣金池内部分配、技术服务费、税金、T+N）一律不下发。
 *
 * setConfigured(false) 用于演示运营端尚未配置时的降级态：
 * 返回 status='pending' + 比例 null，前端据此隐藏推广模块但不影响浏览下单。
 */

/** 演示配置：三科目 70/10/20，佣金池 20%，推荐奖励 20%（本人 80%），T+7，1 元 = 10 爱心值 */
const DEMO = {
  supplierRateBp: 7000,
  platformRateBp: 1000,
  promoterRateBp: 2000,
  commissionPoolRateBp: 2000,
  selfShareRateBp: 8000,
  referrerRateBp: 2000,
  settleDays: 7,
  loveRate: 10,
  exchangeEnabled: 0,
  buyLoveRateBp: null,
};

/** 未配置：三科目与佣金池全空（T+N / 汇率仍可展示默认说明文案） */
const EMPTY = {
  supplierRateBp: null,
  platformRateBp: null,
  promoterRateBp: null,
  commissionPoolRateBp: null,
  selfShareRateBp: null,
  referrerRateBp: null,
  settleDays: 7,
  loveRate: 10,
  exchangeEnabled: 0,
  buyLoveRateBp: null,
};

let configured = true;

function isConfigured() {
  return configured;
}

/** 冒烟自测用：切到「运营端还没配」的降级态 */
function setConfigured(v) {
  configured = !!v;
}

/** 当前生效配置（Mock 不做三层，只有一份） */
function cfg() {
  return Object.assign({}, configured ? DEMO : EMPTY);
}

/** 万分比 → 百分比文案（2000 → '20%'，2555 → '25.55%'） */
function pct(bp) {
  if (bp === null || bp === undefined) return null;
  return String(Math.round(bp) / 100) + '%';
}

/** GET /api/mp/settlement/params 的响应体（字段顺序与后端一致，便于对照） */
function paramsView() {
  const c = cfg();
  return {
    configured: configured,
    status: configured ? 'configured' : 'pending',
    statusText: configured ? '' : '推广奖励规则待平台公布',
    promoterRateBp: configured ? c.promoterRateBp : null,
    promoterRateText: configured ? pct(c.promoterRateBp) : null,
    selfPurchaseRateBp: configured ? c.commissionPoolRateBp : null,
    selfPurchaseText: configured ? pct(c.commissionPoolRateBp) : null,
    loveRate: c.loveRate,
    exchangeEnabled: !!c.exchangeEnabled,
  };
}

function promoterRateBp() {
  return configured ? cfg().promoterRateBp : null;
}

/** 对外文案：未配置时明示「未配置」，不兜默认比例 */
function promoterRateText() {
  return configured ? pct(cfg().promoterRateBp) : '未配置';
}

function poolRateBp() {
  return configured ? cfg().commissionPoolRateBp : null;
}

function loveRate() {
  return cfg().loveRate;
}

function exchangeEnabled() {
  return !!cfg().exchangeEnabled;
}

function settleDays() {
  return cfg().settleDays;
}

/** 供货方科目比例（农户到手额与之一致：Mock 种子收益按此计算） */
function supplierRateBp() {
  return configured ? cfg().supplierRateBp : 0;
}

module.exports = {
  DEMO: DEMO,
  EMPTY: EMPTY,
  isConfigured: isConfigured,
  setConfigured: setConfigured,
  cfg: cfg,
  pct: pct,
  paramsView: paramsView,
  promoterRateBp: promoterRateBp,
  promoterRateText: promoterRateText,
  poolRateBp: poolRateBp,
  loveRate: loveRate,
  exchangeEnabled: exchangeEnabled,
  settleDays: settleDays,
  supplierRateBp: supplierRateBp,
};
