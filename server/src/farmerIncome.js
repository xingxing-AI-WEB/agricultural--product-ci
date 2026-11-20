/**
 * 农户收益账单（真实订单写入，2026-11-06）
 *
 * 改造前 farmer_income 只有种子数据：农户端「收益账单」永远停在演示数字，
 * 新订单完成后没有任何写入方。本模块把「订单完成 → 待结算行」和
 * 「分账完成 → 已结算」接上，金额以结算快照的 supplierFen 为唯一来源，
 * 不另算一套比例（否则账会和 merchant_settlements 对不上）。
 */

const util = require('./util');

function rowsOf(d) {
  if (!d.farmerIncome) d.farmerIncome = [];
  return d.farmerIncome;
}

function nextIncomeId(d) {
  const max = rowsOf(d).reduce(function (m, r) { return Math.max(m, Number(r.incomeId) || 0); }, 0);
  if (!d.seq) d.seq = {};
  d.seq.farmerIncome = Math.max(Number(d.seq.farmerIncome || 0), max) + 1;
  return d.seq.farmerIncome;
}

function dateOf(ts) {
  return util.formatTime(Number(ts || Date.now()), 'YYYY-MM-DD');
}

/** 同一订单同一农户同一商品规格只记一行（幂等，可反复扫描） */
function hasRow(d, orderNo, farmerId, goodsName, spec) {
  return rowsOf(d).some(function (r) {
    return String(r.orderNo) === String(orderNo) &&
      Number(r.farmerId) === Number(farmerId) &&
      String(r.goodsName || '') === String(goodsName || '') &&
      String(r.spec || '') === String(spec || '');
  });
}

/**
 * 订单完成时落「待结算」行。
 * 金额优先取结算快照的 supplierFen（与分账同一口径）；快照未配置时退回
 * order_items.farmer_income（下单时按当时配置算的近似值），两者都没有就不记。
 *
 * @returns {number} 本次新增行数
 */
function ensureForOrder(d, order) {
  if (!order || Number(order.status) !== 3) return 0;
  let snap = null;
  try {
    snap = require('./settlementSnapshot').find(d, order.orderNo);
  } catch (e) {
    snap = null;
  }
  const lines = (snap && snap.lines) || [];
  const date = dateOf(order.receiveTime || order.finishTime || Date.now());
  let created = 0;

  (order.items || []).forEach(function (it, idx) {
    const line = lines.filter(function (l) {
      return String(l.goodsId) === String(it.goodsId) && String(l.skuId) === String(it.skuId);
    })[0] || lines[idx];
    const incomeFen = line && line.supplierFen !== null && line.supplierFen !== undefined
      ? Number(line.supplierFen) : Number(it.farmerIncome || 0);
    if (!(incomeFen > 0)) return;
    const farmerId = Number(it.farmerId || 0);
    if (!farmerId) return;
    if (hasRow(d, order.orderNo, farmerId, it.goodsName, it.spec)) return;

    rowsOf(d).push({
      incomeId: nextIncomeId(d),
      farmerId: farmerId,
      orderNo: order.orderNo,
      date: date,
      goodsName: String(it.goodsName || ''),
      spec: String(it.spec || ''),
      qty: Number(it.qty || 0),
      amountFen: Number(it.price || 0) * Number(it.qty || 0),
      incomeFen: incomeFen,
      settleStatus: 0,
      settleDate: '',
    });
    created += 1;
  });
  return created;
}

/**
 * 无有效推广员且佣金池归供货方时，追加一条已结算收益行。
 * 主商品收益仍按行供应商科目记账；这里只记录额外受让的佣金池，
 * 避免“商家结算单 80 元、农户收益账单仍是 70 元”。
 */
function ensureNoReferrerPool(d, order, amountFen) {
  const amount = Number(amountFen || 0);
  if (!order || Number(order.status) !== 3 || !(amount > 0)) return 0;
  const item = (order.items || [])[0] || {};
  const farmerId = Number(item.farmerId || 0);
  if (!farmerId) return 0;
  const exists = rowsOf(d).some(function (row) {
    return String(row.orderNo) === String(order.orderNo) &&
      String(row.entryType || 'income') === 'no_referrer_pool';
  });
  if (exists) return 0;
  rowsOf(d).push({
    incomeId: nextIncomeId(d),
    farmerId: farmerId,
    orderNo: order.orderNo,
    date: dateOf(order.receiveTime || order.finishTime || Date.now()),
    goodsName: '无推荐人佣金池',
    spec: '',
    qty: 0,
    amountFen: 0,
    incomeFen: amount,
    entryType: 'no_referrer_pool',
    settleStatus: 1,
    settleDate: dateOf(Date.now()),
  });
  return 1;
}

/**
 * 分账完成 → 把该单的待结算行置为已结算。
 * 只动 settleStatus=0 的行；重复调用幂等。
 * @returns {number} 本次更新行数
 */
function markSettled(d, orderNo, settleDate) {
  const no = String(orderNo || '');
  if (!no) return 0;
  const date = String(settleDate || dateOf(Date.now())).slice(0, 10);
  let n = 0;
  rowsOf(d).forEach(function (r) {
    if (String(r.orderNo) !== no) return;
    if (Number(r.settleStatus) === 1) return;
    r.settleStatus = 1;
    r.settleDate = date;
    n += 1;
  });
  return n;
}

/**
 * 退款：未结算的行直接删除（订单没完成，不该出现在收益账单）；
 * 已结算的行保留，由结算引擎回冲记录体现，避免农户账单凭空少一行。
 * @returns {number} 删除行数
 */
function removeUnsettled(d, orderNo) {
  const no = String(orderNo || '');
  if (!no) return 0;
  const before = rowsOf(d).length;
  d.farmerIncome = rowsOf(d).filter(function (r) {
    return !(String(r.orderNo) === no && Number(r.settleStatus) === 0);
  });
  return before - d.farmerIncome.length;
}

/**
 * 本单已结算的原始收益行。
 * 无推荐人佣金池归供货方时会额外生成 no_referrer_pool，它同样是应回冲的农户收益，
 * 退款欠款不能只统计普通商品行，否则会少记一批已打给供货方的钱。
 */
function settledRowsForOrder(d, orderNo) {
  return rowsOf(d).filter(function (r) {
    const type = String(r.entryType || 'income');
    return String(r.orderNo) === String(orderNo) &&
      Number(r.settleStatus) === 1 &&
      (type === 'income' || type === 'no_referrer_pool');
  });
}

/** 本单已结算收益合计（退款前调用，用于欠款/回冲金额）。 */
function settledAmountForOrder(d, orderNo) {
  return settledRowsForOrder(d, orderNo)
    .reduce(function (sum, r) { return sum + Number(r.incomeFen || 0); }, 0);
}

/**
 * 退款收益回冲：
 *   - 未结算行直接移除；
 *   - 已结算行保留原记录，追加一条负数 refund_reverse，形成可审计冲回；
 *   - refundNo 去重，重复完成退款不会重复冲减。
 */
function reverseForOrder(d, orderNo, refundNo) {
  const no = String(orderNo || '');
  const rn = String(refundNo || '');
  if (!no) return { removed: 0, reversedFen: 0, appended: 0 };
  const rows = rowsOf(d);
  const pending = [];
  const settled = [];
  rows.forEach(function (r) {
    if (String(r.orderNo) !== no) return;
    const type = String(r.entryType || 'income');
    if (type === 'refund_reverse') return;
    if (Number(r.settleStatus) === 0) pending.push(r);
    else if (Number(r.settleStatus) === 1) settled.push(r);
  });
  if (pending.length) {
    d.farmerIncome = rows.filter(function (r) { return pending.indexOf(r) === -1; });
  }
  let reversedFen = 0;
  let appended = 0;
  settled.forEach(function (r) {
    const already = rowsOf(d).some(function (x) {
      return String(x.entryType) === 'refund_reverse' &&
        String(x.orderNo) === no &&
        Number(x.originalIncomeId) === Number(r.incomeId) &&
        (!rn || String(x.refundNo || '') === rn);
    });
    if (already) return;
    const amount = Number(r.incomeFen || 0);
    rowsOf(d).push({
      incomeId: nextIncomeId(d),
      farmerId: Number(r.farmerId || 0),
      orderNo: no,
      date: dateOf(Date.now()),
      goodsName: r.goodsName || '',
      spec: r.spec || '',
      qty: Number(r.qty || 0),
      amountFen: -Number(r.amountFen || 0),
      incomeFen: -amount,
      entryType: 'refund_reverse',
      refundNo: rn,
      originalIncomeId: Number(r.incomeId || 0),
      settleStatus: 2,
      settleDate: dateOf(Date.now()),
    });
    reversedFen += amount;
    appended += 1;
  });
  return { removed: pending.length, reversedFen: reversedFen, appended: appended };
}

/**
 * 农户累计收益（待结算 + 已结算）。
 * 运营端「带动增收」必须读这里，不能读 farmers.income_total 静态字段 ——
 * 那个字段只用于历史基线/演示，不会随真实订单更新。
 */
function totalOf(d, farmerId) {
  const fid = Number(farmerId || 0);
  if (!fid) return 0;
  return rowsOf(d).filter(function (r) {
    return Number(r.farmerId) === fid;
  }).reduce(function (sum, r) {
    return sum + Number(r.incomeFen || 0);
  }, 0);
}

/** 已结算收益（钱已进入分账台账） */
function settledOf(d, farmerId) {
  const fid = Number(farmerId || 0);
  if (!fid) return 0;
  return rowsOf(d).filter(function (r) {
    return Number(r.farmerId) === fid && Number(r.settleStatus) === 1;
  }).reduce(function (sum, r) {
    return sum + Number(r.incomeFen || 0);
  }, 0);
}

module.exports = {
  rowsOf,
  ensureForOrder,
  ensureNoReferrerPool,
  markSettled,
  removeUnsettled,
  settledAmountForOrder,
  settledRowsForOrder,
  reverseForOrder,
  totalOf,
  settledOf,
};
