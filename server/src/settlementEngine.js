/**
 * 自动分账引擎（T6）
 *
 * 复用现有定时扫描器（sweep）：确认收货 + T+N 且无售后的订单，按结算快照做**记账级**分账。
 *
 * 单轨口径下的现金侧（硬约束）：
 *   收款方恒为 2 个 —— 供货方（商家结算台账）+ 平台（技术服务费），
 *   推广员科目不进现金分账（它解冻后转爱心值，见 loveValue），
 *   因此天然满足微信服务商分账「≤2 收款方」的限制。
 *
 * pending 通道（资管资质到位前的降级开关）：
 *   只写台账、不发起任何真实打款；台账行 pay_channel 一律 'pending'。
 *
 * 幂等：以快照状态机为准（1 已配置 → 2 已分账 / 3 已回冲），
 *   重复跑扫描不会重复写台账；台账行另以 (orderNo + bizType) 兜底查重。
 */

const config = require('./config');
const util = require('./util');
const rules = require('./rules');
const settlementSnapshot = require('./settlementSnapshot');
const settlementConfig = require('./settlementConfig');
const distribute = require('./distribute');

const BIZ = config.BIZ;
const DAY_MS = 24 * 3600 * 1000;
const STATUS = settlementSnapshot.STATUS;

/** 单轨现金收款方（供货方 + 平台），常量 2 个 */
const CASH_RECEIVERS = ['supplier', 'platform'];

function nowText(ts) {
  return util.formatTime(ts, 'YYYY-MM-DD HH:mm:ss');
}

function orderOf(d, orderNo) {
  return (d.orders || []).filter(function (o) {
    return String(o.orderNo) === String(orderNo);
  })[0] || null;
}

function shopOf(d, shopId) {
  return (d.shops || []).filter(function (s) { return Number(s.shopId) === Number(shopId); })[0] || null;
}

function ledgerOf(d) {
  if (!d.platformLedger) d.platformLedger = [];
  return d.platformLedger;
}

function merchantsOf(d) {
  if (!d.merchantSettlements) d.merchantSettlements = [];
  return d.merchantSettlements;
}

/** 台账余额必须链式衔接（运营端对账做「借贷平衡」校验，断了会报不平） */
function lastBalance(d) {
  const list = ledgerOf(d);
  if (!list.length) return 0;
  let maxId = -Infinity;
  let row = null;
  list.forEach(function (r) {
    if (Number(r.id) >= maxId) { maxId = Number(r.id); row = r; }
  });
  return Number(row.balanceFen || 0);
}

function nextLedgerId(d) {
  let maxId = 0;
  ledgerOf(d).forEach(function (r) { maxId = Math.max(maxId, Number(r.id) || 0); });
  d.seq.platformLedger = Math.max(Number(d.seq.platformLedger || 0), maxId) + 1;
  return d.seq.platformLedger;
}

/** 追加一行平台台账（自动补平衡额与前序余额） */
function appendLedger(d, row) {
  const amount = Math.round(Number(row.amountFen || 0));
  if (!amount) return null;
  const direction = Number(row.direction) === -1 ? -1 : 1;
  const balance = lastBalance(d) + direction * amount;
  const rec = {
    id: nextLedgerId(d),
    bizType: row.bizType,
    orderNo: row.orderNo || '',
    shopId: Number(row.shopId || 0),
    agentId: 0,
    userId: Number(row.userId || 0),
    direction: direction,
    amountFen: amount,
    balanceFen: balance,
    reverseOf: Number(row.reverseOf || 0),
    payChannel: BIZ.platform.payChannel || 'pending',
    remark: row.remark || '',
    createTime: row.createTime || nowText(Date.now()),
  };
  ledgerOf(d).push(rec);
  return rec;
}

/**
 * 现金收款方清单（单轨，恒为 2 个）
 * 推广员科目只在台账里以「非现金」形式留痕，不构成收款方。
 */
function receiversOf(snap) {
  const list = [
    { role: 'supplier', roleText: '供货方', fen: Number(snap.supplierFen || 0) },
    { role: 'platform', roleText: '平台', fen: Number(snap.platformFen || 0) },
  ];
  return list;
}

/**
 * 将三科目中未被任何有效推广员承接的佣金池，按成交快照的 noReferrerOwner
 * 归到平台、供货方或公益池。归属为空时返回 unallocatedFen > 0，由 anomalyOf 挂起。
 */
function allocationOf(d, snap, order) {
  const supplierFen = Number(snap.supplierFen || 0);
  const platformFen = Number(snap.platformFen || 0);
  const promoterFen = Number(snap.promoterFen || 0);
  const split = distribute.splitOf(d, order || {}, snap);
  const allocatedFen = Number(split.selfFen || 0) + Number(split.upFen || 0);
  const unallocatedFen = Math.max(0, promoterFen - allocatedFen);
  const snapshotOwner = snap.noReferrerOwner;
  const owner = String(snapshotOwner === null || snapshotOwner === undefined
    ? settlementConfig.effective(d, {}).config.noReferrerOwner || ''
    : snapshotOwner);

  let supplierCashFen = supplierFen;
  let platformCashFen = platformFen;
  let charityFen = 0;
  let promoterLiabilityFen = Math.max(0, promoterFen - allocatedFen);
  let promoterReportFen = promoterFen;
  if (unallocatedFen > 0 && owner === 'supplier') {
    supplierCashFen += unallocatedFen;
    promoterLiabilityFen = 0;
  } else if (unallocatedFen > 0 && owner === 'platform') {
    platformCashFen += unallocatedFen;
    promoterLiabilityFen = 0;
  } else if (unallocatedFen > 0 && owner === 'charity') {
    charityFen = unallocatedFen;
    promoterLiabilityFen = 0;
  }
  if (unallocatedFen > 0 && owner) promoterReportFen = promoterLiabilityFen;
  return {
    owner: owner,
    allocatedFen: allocatedFen,
    unallocatedFen: unallocatedFen,
    supplierCashFen: supplierCashFen,
    platformCashFen: platformCashFen,
    charityFen: charityFen,
    promoterLiabilityFen: promoterLiabilityFen,
    promoterReportFen: promoterReportFen,
  };
}

/** 分账台账是否已写过该单该类型（幂等兜底） */
function hasLedger(d, orderNo, bizType) {
  return ledgerOf(d).some(function (r) {
    return String(r.orderNo) === String(orderNo) && r.bizType === bizType;
  });
}

/**
 * 异常订单挂起（等人工真实性审核）
 * @returns {string} 挂起原因；正常返回空串
 */
function anomalyOf(d, snap, order) {
  if (settlementSnapshot.ownershipMismatchOf(d, snap)) {
    return '历史自购抵扣与商品归属不符，禁止自动分账，请人工核验';
  }
  const allocation = allocationOf(d, snap, order);
  if (allocation.unallocatedFen > 0 && !allocation.owner) {
    return '无有效推广员承接佣金池，且“无推荐人归属”未配置';
  }
  const sum = Number(snap.supplierFen || 0) + Number(snap.platformFen || 0) + Number(snap.promoterFen || 0);
  if (sum !== Number(snap.amountFen || 0)) {
    return '三科目合计与实付不符（' + sum + ' ≠ ' + snap.amountFen + '）';
  }
  if (Number(snap.amountMismatchFen || 0) !== 0) {
    return '明细行合计与实付不符（差额 ' + snap.amountMismatchFen + ' 分）';
  }
  if (!shopOf(d, snap.shopId)) return '店铺不存在（shopId=' + snap.shopId + '）';
  if (!order.receiveTime) return '缺少确认收货时间';
  return '';
}

/** 是否到分账点：确认收货 + T+N，且订单已完成（无售后中） */
function dueAt(snap, order, now) {
  if (!order || order.status !== BIZ.enums.orderStatus.DONE) return false;
  const base = Number(order.receiveTime || order.finishTime || 0);
  if (!base) return false;
  const days = snap.settleDays === null || snap.settleDays === undefined
    ? Number(BIZ.dist.freezeDays) : Number(snap.settleDays);
  const t = now === undefined || now === null ? Date.now() : Number(now);
  return base + days * DAY_MS <= t;
}

/**
 * 真正落账：平台台账 3 行（收单 / 结算供货方 / 平台费）+ 商家结算台账 1 行
 *
 * 推广员科目不写现金行 —— 它留在平台侧作为「待转爱心值」负债，
 * 台账余额因此会增加推广员科目的金额，这是单轨口径的正常结果。
 */
function settle(d, snap, order, ts) {
  const amountFen = Number(snap.amountFen || 0);
  const supplierFen = Number(snap.supplierFen || 0);
  const platformFen = Number(snap.platformFen || 0);
  const promoterFen = Number(snap.promoterFen || 0);
  const allocation = allocationOf(d, snap, order);
  const shop = shopOf(d, snap.shopId);
  const shopName = shop ? shop.name : '店铺' + snap.shopId;
  const payChannel = order.paymentMode === 'wechat'
    ? (String(config.payment.wechat.mode || 'direct').toLowerCase() === 'direct'
      ? 'wechat_direct' : 'wechat_partner')
    : 'mock';

  /*
   * 收单行在支付回调时已写过（见 mp.trade.js pay），这里只在缺失时补写：
   * 分账点不再重复入账，否则同一笔单在台账里出现两次收入，余额虚增。
   */
  if (!hasLedger(d, snap.orderNo, 'order_in')) {
    appendLedger(d, {
      bizType: 'order_in', orderNo: snap.orderNo, shopId: snap.shopId,
      direction: 1, amountFen: amountFen,
      remark: '分账收单入账：实付 ¥' + (amountFen / 100).toFixed(2) + '（不含运费）',
      createTime: ts,
    });
  }
  if (!hasLedger(d, snap.orderNo, 'shop_settle')) {
    appendLedger(d, {
      bizType: 'shop_settle', orderNo: snap.orderNo, shopId: snap.shopId,
      direction: -1, amountFen: allocation.supplierCashFen,
      remark: '结算供货方「' + shopName + '」供货方科目 ¥' + (allocation.supplierCashFen / 100).toFixed(2),
      createTime: ts,
    });
  }
  if (!hasLedger(d, snap.orderNo, 'platform_fee')) {
    appendLedger(d, {
      bizType: 'platform_fee', orderNo: snap.orderNo, shopId: snap.shopId,
      direction: -1, amountFen: allocation.platformCashFen,
      remark: '平台技术服务费 ¥' + (allocation.platformCashFen / 100).toFixed(2) +
        (allocation.unallocatedFen > 0 && allocation.owner === 'platform'
          ? '（含无有效推广员佣金池 ¥' + (allocation.unallocatedFen / 100).toFixed(2) + '，归平台）'
          : (allocation.promoterLiabilityFen > 0
            ? '（推广员科目 ¥' + (allocation.promoterLiabilityFen / 100).toFixed(2) +
              ' 转爱心值，不参与现金分账）'
            : '')),
      createTime: ts,
    });
  }
  if (allocation.charityFen > 0 && !hasLedger(d, snap.orderNo, 'charity_pool')) {
    appendLedger(d, {
      bizType: 'charity_pool', orderNo: snap.orderNo, shopId: snap.shopId,
      direction: -1, amountFen: allocation.charityFen,
      remark: '无有效推广员，佣金池 ¥' +
        (allocation.charityFen / 100).toFixed(2) + ' 归入公益池',
      createTime: ts,
    });
  }

  // 商家结算台账：一单一行的供货方应收（pending：只记账不打款）
  const settlementNo = 'MS' + snap.orderNo;
  const exists = merchantsOf(d).some(function (m) { return m.settlementNo === settlementNo; });
  if (!exists) {
    merchantsOf(d).push({
      settlementNo: settlementNo,
      orderNo: snap.orderNo,
      shopId: Number(snap.shopId),
      shopName: shopName,
      periodStart: String(ts).slice(0, 10),
      periodEnd: String(ts).slice(0, 10),
      orderCount: 1,
      gmvFen: amountFen,
      freightFen: Number(snap.freightFen || 0),
      platformFeeFen: allocation.platformCashFen,
      distFeeFen: allocation.promoterReportFen,
      charityFeeFen: allocation.charityFen,
      agentFeeFen: 0,
      deductDebtFen: 0,
      actualFen: allocation.supplierCashFen + Number(snap.freightFen || 0),
      payChannel: payChannel,
      sourceType: 'income',
      reverseOf: '',
      status: 0,
      confirmOperatorId: 0,
      confirmTime: '',
      payOperatorId: 0,
      paidTime: '',
      voucherUrl: '',
      remark: '按结算快照自动分账（推广员科目不进现金）',
      operatorId: null,
      settleTime: '',
      stateHistory: [{
        status: 0,
        time: ts,
        operatorId: 0,
        operatorName: 'SYSTEM',
        note: '自动分账生成商家结算单',
      }],
      createTime: ts,
    });
  }

  /*
   * 农户收益账单：分账完成即把该单置“已结算”。
   * 先 ensure 再 mark —— 补算路径（下单时未配置、后来补配置）也能补出账单行。
   */
  const farmerIncome = require('./farmerIncome');
  farmerIncome.ensureForOrder(d, order);
  if (allocation.unallocatedFen > 0 && allocation.owner === 'supplier') {
    farmerIncome.ensureNoReferrerPool(d, order, allocation.unallocatedFen);
  }
  farmerIncome.markSettled(d, order.orderNo, String(ts).slice(0, 10));

  snap.status = STATUS.SETTLED;
  snap.settleTime = ts;
  snap.updateTime = ts;
  snap.holdReason = '';
  snap.version = Number(snap.version || 0) + 1;
  return snap;
}

/**
 * 退款回冲（挂在售后同意退款的处理点）
 *
 * 已分账（status=2）→ 反向写台账（每行 reverseOf 指回原行）+ 商家结算台账冲正行 + 置 status=3
 * 未分账（status=0/1）→ 直接作废，无需冲正（钱没动过）
 * 已回冲 → 幂等返回
 */
function reverse(d, order) {
  const snap = settlementSnapshot.find(d, order.orderNo);
  if (!snap) return { reversed: false, reason: '无结算快照' };
  if (snap.status === STATUS.REVERSED) return { reversed: false, reason: '已回冲' };

  const ts = nowText(Date.now());
  if (snap.status !== STATUS.SETTLED) {
    snap.status = STATUS.REVERSED;
    snap.updateTime = ts;
    snap.holdReason = '';
    snap.version = Number(snap.version || 0) + 1;
    return { reversed: true, cash: false, reason: '未分账，直接作废' };
  }

  const amountFen = Number(snap.amountFen || 0);
  const supplierFen = Number(snap.supplierFen || 0);
  const platformFen = Number(snap.platformFen || 0);
  const promoterFen = Number(snap.promoterFen || 0);
  const allocation = allocationOf(d, snap, order);
  const shop = shopOf(d, snap.shopId);
  const shopName = shop ? shop.name : '店铺' + snap.shopId;
  const payment = (d.paymentTransactions || []).filter(function (p) {
    return String(p.orderNo) === String(snap.orderNo) && p.status === 'paid';
  })[0];
  const payChannel = payment && payment.provider === 'wechat'
    ? (payment.providerMode === 'partner' ? 'wechat_partner' : 'wechat_direct')
    : 'mock';

  const findRow = function (bizType) {
    return ledgerOf(d).filter(function (r) {
      return String(r.orderNo) === String(snap.orderNo) && r.bizType === bizType;
    })[0];
  };

  /*
   * 出账金额必须等于**当初入账的实付**（含运费），不是快照里的货款额：
   * 用户付了多少就退多少，台账进出才净额为 0（对账 R18）。
   */
  const refundFen = Number(order && order.payAmount ? order.payAmount : amountFen);

  // 三行反向冲正：金额取反、方向取反、reverseOf 指原行
  const inRow = findRow('order_in');
  const inId = inRow ? Number(inRow.id) : 0;
  if (inRow && !hasLedger(d, snap.orderNo, 'refund_out')) {
    appendLedger(d, {
      bizType: 'refund_out', orderNo: snap.orderNo, shopId: snap.shopId,
      direction: -1, amountFen: refundFen, reverseOf: inId,
      remark: '退款回冲：原路退回用户 ¥' + (refundFen / 100).toFixed(2) + '，冲正 id=' + inId,
      createTime: ts,
    });
  }
  const settleRow = findRow('shop_settle');
  const settledSupplierFen = settleRow
    ? Number(settleRow.amountFen || allocation.supplierCashFen)
    : allocation.supplierCashFen;
  if (settleRow) {
    appendLedger(d, {
      bizType: 'shop_settle', orderNo: snap.orderNo, shopId: snap.shopId,
      direction: 1, amountFen: settledSupplierFen, reverseOf: Number(settleRow.id),
      remark: '退款回冲：向「' + shopName + '」冲回供货方科目 ¥' +
        (settledSupplierFen / 100).toFixed(2),
      createTime: ts,
    });
  }
  const feeRow = findRow('platform_fee');
  const settledPlatformFen = feeRow
    ? Number(feeRow.amountFen || allocation.platformCashFen)
    : allocation.platformCashFen;
  if (feeRow) {
    appendLedger(d, {
      bizType: 'platform_fee', orderNo: snap.orderNo, shopId: snap.shopId,
      direction: 1, amountFen: settledPlatformFen, reverseOf: Number(feeRow.id),
      remark: '退款回冲：平台技术服务费冲正 ¥' +
        (settledPlatformFen / 100).toFixed(2),
      createTime: ts,
    });
  }
  const charityRow = findRow('charity_pool');
  const settledCharityFen = charityRow
    ? Number(charityRow.amountFen || allocation.charityFen)
    : allocation.charityFen;
  if (charityRow) {
    appendLedger(d, {
      bizType: 'charity_pool', orderNo: snap.orderNo, shopId: snap.shopId,
      direction: 1, amountFen: settledCharityFen, reverseOf: Number(charityRow.id),
      remark: '退款回冲：公益池冲正 ¥' + (settledCharityFen / 100).toFixed(2),
      createTime: ts,
    });
  }
  const freightRow = findRow('freight_settle');
  if (freightRow) {
    appendLedger(d, {
      bizType: 'freight_settle', orderNo: snap.orderNo, shopId: snap.shopId,
      direction: 1, amountFen: Number(snap.freightFen || 0), reverseOf: Number(freightRow.id),
      remark: '退款回冲：运费结算冲正 ¥' + (Number(snap.freightFen || 0) / 100).toFixed(2),
      createTime: ts,
    });
  }

  // 商家结算台账冲正行（台账只增不删，用负数行表达回冲）
  const revNo = 'MSR' + snap.orderNo;
  const originalMerchant = merchantsOf(d).filter(function (m) {
    return m.settlementNo === 'MS' + snap.orderNo;
  })[0];
  const settledDistFeeFen = originalMerchant
    ? Number(originalMerchant.distFeeFen || 0) : allocation.promoterReportFen;
  if (!merchantsOf(d).some(function (m) { return m.settlementNo === revNo; })) {
    merchantsOf(d).push({
      settlementNo: revNo,
      orderNo: snap.orderNo,
      shopId: Number(snap.shopId),
      shopName: shopName,
      periodStart: String(ts).slice(0, 10),
      periodEnd: String(ts).slice(0, 10),
      orderCount: 0,
      gmvFen: -amountFen,
      freightFen: -Number(snap.freightFen || 0),
      platformFeeFen: -settledPlatformFen,
      distFeeFen: -settledDistFeeFen,
      charityFeeFen: -settledCharityFen,
      agentFeeFen: 0,
      deductDebtFen: 0,
      actualFen: -(settledSupplierFen + Number(snap.freightFen || 0)),
      payChannel: payChannel,
      sourceType: 'refund_reverse',
      reverseOf: 'MS' + snap.orderNo,
      // 负向回冲不是待打款单，生成即作为已回冲会计分录保留。
      status: 3,
      confirmOperatorId: 0,
      confirmTime: ts,
      payOperatorId: 0,
      paidTime: '',
      voucherUrl: '',
      remark: '退款回冲（原结算单 MS' + snap.orderNo + '）',
      operatorId: null,
      settleTime: ts,
      stateHistory: [{
        status: 3,
        time: ts,
        operatorId: 0,
        operatorName: 'SYSTEM',
        note: '退款完成，自动生成负数回冲分录',
      }],
      createTime: ts,
    });
  }

  /*
   * 原结算单作废（未打款时）。
   *
   * 只写 MSR 负数行还不够：原 MS 行仍是「已确认」，运营列表还会给出
   * 「登记打款」按钮，退款后仍能点，等于退款 + 打款双出。
   * 这里把 status 0/1 的原单置为 4「已回冲」；已打款（2/3）不改历史状态，
   * 由 MSR 负数行承担回冲，后续如需追偿另行生成欠款。
   */
  const originalNo = 'MS' + snap.orderNo;
  const original = merchantsOf(d).filter(function (m) {
    return String(m.settlementNo) === originalNo;
  })[0];
  if (original) {
    // 无论是否已打款都推进版本：正在“登记打款”的并发请求会因 CAS 冲突而失败
    original.version = Number(original.version || 0) + 1;
  }
  if (original && Number(original.status) < 2) {
    original.status = 4;
    original.remark = '订单退款，原结算单作废（对应回冲行 ' + revNo + '）';
    if (!Array.isArray(original.stateHistory)) original.stateHistory = [];
    original.stateHistory.push({
      status: 4,
      time: ts,
      operatorId: 0,
      operatorName: 'SYSTEM',
      note: '退款完成，原结算单自动作废',
    });
  }

  snap.status = STATUS.REVERSED;
  snap.updateTime = ts;
  snap.version = Number(snap.version || 0) + 1;
  return { reversed: true, cash: true, reason: '已分账，按快照回冲' };
}

/**
 * 保证「已退款订单必有一条出账流水」（对账 R2 / R18）
 *
 * reverse() 只在**已分账**时写 refund_out；未分账就退款的单（待发货/待收货阶段）
 * 改造前一条台账都没有 —— 用户钱已付、订单已退，平台账户却没有出账记录，
 * 对账必然断裂。这里在所有退款路径之后统一兜底，幂等（已有则不写）。
 *
 * @returns {object|null} 本次新写的台账行
 */
function ensureRefundOut(d, order) {
  if (!order) return null;
  if (hasLedger(d, order.orderNo, 'refund_out')) return null;
  const inRow = ledgerOf(d).filter(function (r) {
    return String(r.orderNo) === String(order.orderNo) && r.bizType === 'order_in';
  })[0];
  const fen = Number(order.payAmount || 0);
  return appendLedger(d, {
    bizType: 'refund_out', orderNo: order.orderNo, shopId: Number(order.shopId || 0),
    userId: Number(order.userId || 0), direction: -1, amountFen: fen,
    reverseOf: inRow ? Number(inRow.id) : 0,
    remark: '退款出账：原路退回用户 ¥' + (fen / 100).toFixed(2),
  });
}

/**
 * 扫描一遍到期订单（供 sweep 调用，也可单独跑补算）
 *
 * 补算成功后**立即补记佣金**：T7 删掉旧 5% 兜底口径后，挂起期订单在
 * 确认收货时不会产生佣金记录，若这里不补，配置补齐后这笔推广承诺就永久丢了。
 * 冻结期从「确认收货」起算，不用当前时间，避免配置晚上线导致二次冻结。
 *
 * @returns {{recalc:number, settled:number, held:number, commissioned:number}}
 */
function runDue(d, now) {
  const out = { recalc: 0, settled: 0, held: 0, commissioned: 0 };
  const t = now || Date.now();
  const ts = nowText(t);

  (d.settlementSnapshots || []).forEach(function (snap) {
    // ① 补算：配置生效后把挂起快照补齐三科目
    if (snap.status === STATUS.PENDING_CONFIG) {
      if (settlementSnapshot.recalc(d, snap)) out.recalc += 1;
      else return;
    }
    if (snap.status !== STATUS.CONFIGURED) return;

    const order = orderOf(d, snap.orderNo);
    if (!order) return;

    if (Number(order.status) === BIZ.enums.orderStatus.DONE) {
      /*
       * 异常校验必须先于佣金计提。归属错误或金额不平的快照如果在计佣之后才挂起，
       * 会出现“现金分账被拦住、佣金却已生成并可能在冻结期满后转成爱心值”的漏洞。
       * 未完成订单不参与异常检查，避免在正常运输等待期写入“缺少收货时间”的假挂起。
       */
      const hold = anomalyOf(d, snap, order);
      if (hold) {
        if (snap.holdReason !== hold) {
          snap.holdReason = hold;
          snap.updateTime = ts;
        }
        out.held += 1;
        return;
      }
    }

    // ② 补记佣金（幂等：已记账的订单 createPoolSplit 内部会跳过）
    const created = distribute.createCommissionOnDone(
      { d: d }, order, Number(order.receiveTime || order.finishTime || 0) || t
    );
    if (created) out.commissioned += created.length;

    if (!dueAt(snap, order, t)) return;

    settle(d, snap, order, ts);
    out.settled += 1;
  });

  return out;
}

/** 分账台账视图（运营端对账用） */
function merchantView(m) {
  return {
    settlementNo: m.settlementNo,
    shopId: m.shopId,
    shopName: m.shopName,
    periodStart: m.periodStart,
    periodEnd: m.periodEnd,
    orderCount: m.orderCount,
    gmvFen: m.gmvFen,
    platformFeeFen: m.platformFeeFen,
    distFeeFen: m.distFeeFen,
    charityFeeFen: Number(m.charityFeeFen || 0),
    agentFeeFen: m.agentFeeFen,
    actualFen: m.actualFen,
    actualText: (Number(m.actualFen || 0) / 100).toFixed(2),
    payChannel: m.payChannel || 'pending',
    payChannelText: ({
      pending: '待打通',
      mock: '演示支付',
      wechat_partner: '微信平台收付通',
      wechat_direct: '微信直连商户',
    })[m.payChannel || 'pending'] || String(m.payChannel || ''),
    sourceType: m.sourceType || (String(m.settlementNo || '').indexOf('MSR') === 0
      ? 'refund_reverse' : 'income'),
    status: m.status,
    statusText: ['待确认', '已确认', '已打款', '已结清', '已回冲'][Number(m.status)] || '',
    orderNo: m.orderNo || '',
    reverseOf: m.reverseOf || '',
    confirmOperatorId: Number(m.confirmOperatorId || 0),
    confirmTime: m.confirmTime || '',
    payOperatorId: Number(m.payOperatorId || 0),
    paidTime: m.paidTime || '',
    voucherUrl: m.voucherUrl || '',
    settleTime: m.settleTime || '',
    remark: m.remark,
    stateHistory: m.stateHistory || [],
    createTime: m.createTime,
  };
}

/** 商家结算台账列表（运营端） */
function listMerchantSettlements(d, q) {
  let list = merchantsOf(d).slice();
  if (q && q.shopId) {
    list = list.filter(function (m) { return Number(m.shopId) === Number(q.shopId); });
  }
  const kw = q && q.keyword ? String(q.keyword).trim() : '';
  if (kw) {
    list = list.filter(function (m) {
      return String(m.settlementNo).indexOf(kw) > -1 || String(m.remark || '').indexOf(kw) > -1;
    });
  }
  list.sort(function (a, b) { return String(b.createTime).localeCompare(String(a.createTime)); });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(merchantView);
  // 已回冲的原单（status=4）不再计入应收；回冲负数行仍计入，净额才是当前应收
  page.totalActualFen = list.filter(function (m) { return Number(m.status) !== 4; })
    .reduce(function (s, m) { return s + Number(m.actualFen || 0); }, 0);
  return page;
}

module.exports = {
  CASH_RECEIVERS: CASH_RECEIVERS,
  appendLedger: appendLedger,
  receiversOf: receiversOf,
  anomalyOf: anomalyOf,
  dueAt: dueAt,
  settle: settle,
  reverse: reverse,
  ensureRefundOut: ensureRefundOut,
  runDue: runDue,
  listMerchantSettlements: listMerchantSettlements,
  merchantView: merchantView,
};
