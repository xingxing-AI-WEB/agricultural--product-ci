/**
 * 订单「帮扶可感知」数据（P1-9，2026-11-04）
 *
 * 为什么必须有：用户旅程实测（A7-01）——下单后 balance/totalIn 完全不变，
 * 「帮扶可感知」在关键节点断掉，用户付了钱却感觉钱进了黑洞。
 *
 * 为什么**不**展示「预计可得 X 爱心值」：买家自己的订单根本不产生爱心值 ——
 * 买货赠送已下线（2026-11-02，等价 100% 返现会被循环套利）、首单奖励爱心值停发
 * （2026-11-03 拍板，只留勋章）、自购抵扣不算爱心值（2026-10-27 拍板）。
 * 爱心值只来自「当推广员卖出货」的佣金冻结期满折算。给买家承诺爱心值 = 虚假宣传。
 *
 * 所以这里只展示两件**当下就能确定**的事：
 *   ① 本单计入农户帮扶收益的金额与农户（items[].farmerIncome 快照，人人有）；
 *   ② 推广员身份下本单产生的待解冻回馈（commissionRecords 冻结中的本人份额，
 *      按该单结算快照汇率折算爱心值；冻结期 = 确认收货后 BIZ.dist.freezeDays 天）。
 *
 * 数据全部现成，不新增表、不新增扣减逻辑，只读。
 */
const config = require('./config');
const loveValue = require('./loveValue');

const E = config.BIZ.enums;

function of(d, o, userId) {
  const items = o.items || [];
  const farmerIncomeFen = items.reduce(function (s, it) {
    return s + Number(it.farmerIncome || 0);
  }, 0);
  const farmerNames = [];
  items.forEach(function (it) {
    if (it.farmerName && farmerNames.indexOf(it.farmerName) < 0) farmerNames.push(it.farmerName);
  });

  // 推广员视角：本单产生的、归属当前用户且仍冻结的佣金份额
  // （自己买自己的单不会生成佣金 → pendingLove 恒 0，不误导）
  const frozen = (d.commissionRecords || []).filter(function (c) {
    return String(c.orderNo) === String(o.orderNo) &&
      Number(c.toUserId) === Number(userId || 0) &&
      Number(c.status) === E.commissionStatus.FROZEN;
  });
  const pendingFen = frozen.reduce(function (s, c) { return s + Number(c.amountFen || 0); }, 0);
  const freezeDays = Number(config.BIZ.dist.freezeDays);
  const pendingLove = pendingFen > 0
    ? loveValue.loveOfFen(pendingFen, loveValue.loveRateOf(d, o.orderNo))
    : 0;

  return {
    farmerIncomeFen: farmerIncomeFen,
    farmerIncomeText: (farmerIncomeFen / 100).toFixed(2),
    farmerNames: farmerNames,
    impactNote: farmerIncomeFen > 0
      ? '确认收货后，本单 ' + (farmerIncomeFen / 100).toFixed(2) + ' 元将计入 ' +
        (farmerNames.join('、') || '农户') + ' 的帮扶收益'
      : '',
    pendingLove: pendingLove,
    freezeDays: freezeDays,
    pendingNote: pendingLove > 0
      ? '本单产生待解冻回馈，确认收货 ' + freezeDays + ' 天后折算 ' + pendingLove + ' 爱心值到账'
      : '',
  };
}

module.exports = { of: of };
