/**
 * 爱心值购物抵扣。
 *
 * 口径：
 *   - 只使用用户可兑桶（cash），签到桶和农户公益桶不可用；
 *   - 仅爱心推广员或商家可用，且只能购买其他经营主体的商品；
 *   - 单笔最高为货款的 loveDeductMaxBp，且只能由平台科目承担；
 *   - 不抵运费；
 *   - 订单退款或未支付取消时，抵扣爱心值按订单号幂等退回。
 */

const loveValue = require('./loveValue');
const settlementConfig = require('./settlementConfig');
const merchantOwnership = require('./merchantOwnership');

function money(value) {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n : 0;
}

function lineInfo(d, items) {
  return (items || []).map(function (item) {
    const lineFen = Math.max(0, Math.round(money(item.price) * money(item.qty)));
    const goods = item.categoryKey ? null : (d.goods || []).filter(function (row) {
      return Number(row.goodsId) === Number(item.goodsId);
    })[0];
    const eff = settlementConfig.effective(d, {
      categoryKey: String(item.categoryKey || (goods && goods.categoryKey) || ''),
      skuId: item.skuId,
    });
    const breakdown = settlementConfig.isConfigured(eff.config)
      ? settlementConfig.breakdown(lineFen, eff.config)
      : { platformFen: 0 };
    return {
      item: item,
      lineFen: lineFen,
      platformFen: Math.max(0, Number(breakdown.platformFen || 0)),
    };
  });
}

function roleOf(d, userId, items) {
  const promoter = (d.distributors || []).some(function (row) {
    return Number(row.userId) === Number(userId) &&
      Number(row.status) === 1 &&
      row.isLocked !== false;
  });
  const identity = merchantOwnership.identityOf(d, userId);
  const merchant = !!(identity.shopIds.length || identity.farmerIds.length || identity.adminIds.length);
  let ownGoods = false;
  (items || []).forEach(function (item) {
    const goods = (d.goods || []).filter(function (row) {
      return Number(row.goodsId) === Number(item.goodsId);
    })[0];
    if (goods && merchantOwnership.ownsGoods(d, userId, goods)) ownGoods = true;
  });
  return {
    promoter: promoter,
    merchant: merchant,
    ownGoods: ownGoods,
    eligible: (promoter || merchant) && !ownGoods,
    roleText: promoter && merchant ? '爱心推广员/商家' : (promoter ? '爱心推广员' : (merchant ? '商家' : '')),
  };
}

function quote(d, userId, items, useLoveDeduct, requestedLove) {
  const cfg = settlementConfig.effective(d, {}).config;
  const capBp = Math.max(0, Number(cfg.loveDeductMaxBp || 0));
  const loveRate = Math.max(0, Number(cfg.loveRate || 0));
  const role = roleOf(d, userId, items);
  const summary = loveValue.summaryOf(d, userId);
  const availableLove = Math.max(0, Number(summary.exchangeableBalance || 0));
  const lines = lineInfo(d, items);
  const byCap = lines.reduce(function (sum, line) {
    return sum + Math.floor(line.lineFen * capBp / 10000);
  }, 0);
  const byPlatform = lines.reduce(function (sum, line) {
    return sum + Math.min(
      Math.floor(line.lineFen * capBp / 10000),
      line.platformFen
    );
  }, 0);
  const availableFen = loveRate > 0 ? Math.floor(availableLove * 100 / loveRate) : 0;
  const maxFen = Math.max(0, Math.min(byCap, byPlatform, availableFen));
  const maxLove = loveRate > 0 ? loveValue.roundLove(maxFen * loveRate / 100) : 0;
  const eligible = role.eligible && capBp > 0 && loveRate > 0 && maxLove > 0;
  let reason = '';
  if (!role.eligible) {
    reason = role.ownGoods
      ? '不能购买自己的商品，也不能使用爱心值抵扣自己的订单'
      : '仅爱心推广员或商家购买他人商品时可使用爱心值抵扣';
  } else if (capBp <= 0 || loveRate <= 0) {
    reason = '当前未开放爱心值抵扣';
  } else if (availableLove <= 0) {
    reason = '当前没有可用于抵扣的可兑爱心值';
  } else if (maxLove <= 0) {
    reason = '本单可抵扣额度不足';
  }

  let appliedLove = 0;
  if (eligible && (useLoveDeduct === true || Number(useLoveDeduct) === 1)) {
    const wanted = requestedLove === undefined || requestedLove === null || requestedLove === ''
      ? maxLove : Math.max(0, loveValue.roundLove(requestedLove));
    appliedLove = Math.min(maxLove, wanted);
  }
  let remainingFen = loveRate > 0 ? Math.floor(appliedLove * 100 / loveRate) : 0;
  const appliedLines = lines.map(function (line) {
    const lineCap = Math.min(
      Math.floor(line.lineFen * capBp / 10000),
      line.platformFen
    );
    const take = Math.min(remainingFen, lineCap);
    remainingFen -= take;
    return take;
  });
  const appliedFen = appliedLines.reduce(function (sum, value) { return sum + value; }, 0);
  return {
    eligible: eligible,
    roleEligible: role.eligible,
    roleType: role.promoter && role.merchant ? 'both' : (role.promoter ? 'promoter' : (role.merchant ? 'merchant' : '')),
    roleText: role.roleText,
    reason: reason,
    availableLove: availableLove,
    loveRate: loveRate,
    capBp: capBp,
    maxLove: maxLove,
    maxFen: maxFen,
    appliedLove: appliedLove,
    appliedFen: appliedFen,
    lines: appliedLines,
  };
}

function spend(d, userId, orderNo, deduction) {
  const amount = Math.max(0, loveValue.roundLove(deduction && deduction.appliedLove));
  if (!amount) return null;
  return loveValue.debit(d, {
    userId: userId,
    type: loveValue.TX_TYPE.ORDER_DEDUCT,
    bucket: 'cash',
    amount: amount,
    baseFen: Number(deduction.appliedFen || 0),
    loveRate: Number(deduction.loveRate || 0),
    refNo: String(orderNo || ''),
    remark: '订单 ' + orderNo + ' 使用 ' + amount + ' 爱心值抵扣货款',
  });
}

function refund(d, order) {
  const amount = Math.max(0, Number(
    order && (order.loveDeductLove ||
      (order.discountDetail && order.discountDetail.loveDeductLove)) || 0
  ));
  if (!amount) return null;
  return loveValue.credit(d, {
    userId: Number(order.userId || 0),
    type: loveValue.TX_TYPE.ORDER_DEDUCT_REFUND,
    bucket: 'cash',
    amount: amount,
    baseFen: Number(order.loveDeductFen ||
      (order.discountDetail && order.discountDetail.loveDeductFen) || 0),
    loveRate: Number(order.loveDeductRate ||
      (order.discountDetail && order.discountDetail.loveDeductRate) || 0),
    refNo: String(order.orderNo || ''),
    remark: '订单 ' + order.orderNo + ' 取消或退款，退回抵扣爱心值',
    notifyTitle: '购物抵扣退回 爱心值 +' + amount,
    notifyBody: '订单 ' + order.orderNo + ' 已取消或退款，抵扣使用的 ' + amount +
      ' 爱心值已退回可兑余额。',
  });
}

module.exports = { quote, spend, refund };
