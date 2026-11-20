/**
 * 资金三层对账（支付与订单 / 退款与结算 / 总账复核）
 *
 * 三层口径：
 *   第一层 支付与订单：支付流水与订单状态是否一致，是否存在「渠道已扣款、本地仍待付款」；
 *   第二层 退款与结算：退款是否完整冲回供货方结算、推广员佣金、爱心值；
 *                      分账快照的「实付金额 − 各项分账」是否等于 0；已退款订单是否又被结算/打款；
 *   第三层 总账复核：平台台账借贷链是否闭合；可提现余额是否按公式实时计算；
 *                      资金流出是否大于流入。
 *
 * 本模块只做「发现 + 告警 + 落审计」，不改业务数据。
 * 支付查单补偿在 paymentWatch.js；定时扫描由 sweep.js 调 sweep()。
 */

const util = require('./util');
const payment = require('./payment');
const adminRules = require('./adminRules');

/** 告警严重级别：critical 必须当天处理，high 当日复核 */
const SEVERITY = { CRITICAL: 'critical', HIGH: 'high' };

/** 各层可读名称 */
const LAYER_TEXT = {
  payment: '第一层 · 支付与订单',
  refund: '第二层 · 退款与结算',
  ledger: '第三层 · 总账复核',
};

const CODE_TEXT = {
  // 第一层
  paid_transaction_order_unpaid: '支付流水已成功，订单仍为待付款',
  pending_payment_on_advanced_order: '订单已推进，支付流水仍为待支付',
  closed_order_paid_unrefunded: '订单已取消但收款未退款',
  duplicate_transaction_id: '微信交易号被重复使用',
  multiple_paid_attempts: '同一订单多笔成功支付',
  paid_without_transaction: '订单标记已支付但无成功流水',
  payment_amount_mismatch: '支付金额与订单实付不一致',
  // 第二层
  refunded_without_refund: '订单已退款但缺少退款记录',
  cancelled_refund_not_submitted: '取消订单的退款未提交渠道',
  refund_without_order: '退款流水找不到订单',
  refund_amount_mismatch: '退款金额与订单退款金额不一致',
  refund_done_order_open: '渠道退款完成但订单未置已退款',
  settlement_without_order: '商家结算单找不到订单',
  settlement_order_not_done: '订单非已完成却已确认/打款结算',
  paid_order_without_snapshot: '已支付订单缺少分账快照',
  snapshot_pending_config: '已支付订单分账配置缺失（挂起）',
  split_sum_mismatch: '实付金额与各项分账合计不等',
  order_amount_identity_mismatch: '订单金额构成恒等式不平',
  snapshot_amount_mismatch: '分账快照明细行合计与实付不符',
  settled_order_refunded: '订单已退款/售后中但商家结算已打款',
  pending_settlement_with_refund: '订单退款进行中仍有未回冲结算单',
  merchant_settlement_amount_mismatch: '商家结算金额与分账快照不一致',
  refund_commission_not_reversed: '退款后推广员佣金未置失效',
  refund_love_not_reversed: '退款后爱心值未回收',
  refund_settlement_not_reversed: '退款后分账快照未回冲',
  refund_out_ledger_missing: '退款完成但台账无退款出账',
  love_overdraft: '爱心值账户余额为负（已透支）',
  // 第三层
  ledger_chain_broken: '平台台账借贷链不平',
  outflow_exceeds_inflow: '资金流出大于资金流入',
  platform_balance_negative: '可提现余额为负',
  ledger_missing_order_in: '已支付订单缺少收单入账',
  ledger_duplicate_order_in: '同一订单重复收单入账',
  ledger_orphan_order: '台账分录找不到订单',
  ledger_refund_without_refund: '台账退款出账找不到退款单',
};

const PAID_ORDER_STATUS = [1, 2, 3, 5, 6];
const REVOKABLE_LOVE_TYPES = ['commission', 'referral', 'self_deduct', 'buy_bonus', 'first_order'];
const ACTIVE_REFUND_STATUS = [0, 1, 3, 4]; // 待审核 / 审核通过 / 已退款 / 渠道退款中

function rowsOf(d, key) {
  if (!d[key]) d[key] = [];
  return d[key];
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function fenText(fen) {
  return (num(fen) / 100).toFixed(2);
}

/**
 * 爱心值抵扣额：MySQL orders 表没有独立列，金额明细存在 discount_detail JSON 里。
 * 只读 order.loveDeductFen 会在 MySQL 下误判为 0，导致金额恒等式假告警。
 */
function loveDeductFenOf(order) {
  if (order && order.loveDeductFen !== undefined && order.loveDeductFen !== null) {
    return num(order.loveDeductFen);
  }
  const detail = order && order.discountDetail;
  return num(detail && detail.loveDeductFen);
}

function orderMap(d) {
  const map = {};
  (d.orders || []).forEach(function (o) { map[String(o.orderNo)] = o; });
  return map;
}

/**
 * 一次扫描内复用的按订单索引。
 *
 * 对账在首页、资金列表和每分钟 sweep 都会跑，不能对每个订单再全表扫一遍
 * 结算/退款/佣金/爱心值流水；这里统一建一次索引，后续都走 O(1) 取列表。
 */
function buildIndex(d) {
  const index = {
    refundsByOrder: {},
    settlementsByOrder: {},
    commissionsByOrder: {},
    loveTxByRefNo: {},
    snapshotsByOrder: {},
    reversedLoveRefs: {},
    refundOutOrders: {},
  };
  function group(key, row) {
    const no = String((row && row.orderNo) || '');
    if (!no) return;
    (index[key][no] = index[key][no] || []).push(row);
  }
  (d.refundTransactions || []).forEach(function (row) { group('refundsByOrder', row); });
  (d.merchantSettlements || []).forEach(function (row) { group('settlementsByOrder', row); });
  (d.commissionRecords || []).forEach(function (row) { group('commissionsByOrder', row); });
  (d.loveTransactions || []).forEach(function (row) {
    // 爱心值流水用 refNo 关联订单（入账 refNo = 订单号，回收 refNo = 订单号:来源类型），
    // 没有 orderNo 字段，不能走通用的 orderNo 分组。
    const refNo = String((row && row.refNo) || '');
    if (refNo) (index.loveTxByRefNo[refNo] = index.loveTxByRefNo[refNo] || []).push(row);
    if (row.type === 'refund_reverse' && row.refNo) {
      index.reversedLoveRefs[String(row.refNo)] = true;
    }
  });
  (d.settlementSnapshots || []).forEach(function (row) {
    if (row && row.orderNo) index.snapshotsByOrder[String(row.orderNo)] = row;
  });
  (d.platformLedger || []).forEach(function (row) {
    if (row.bizType === 'refund_out' && row.orderNo) {
      index.refundOutOrders[String(row.orderNo)] = true;
    }
  });
  return index;
}

function rowsFor(index, key, orderNo) {
  return (index && index[key] && index[key][String(orderNo)]) || [];
}

function isPaidOrder(order) {
  if (!order) return false;
  const ps = String(order.paymentStatus || '');
  return PAID_ORDER_STATUS.indexOf(Number(order.status)) > -1 ||
    ['paid', 'refunding', 'refunded'].indexOf(ps) > -1;
}

function isRefundedOrder(order) {
  if (!order) return false;
  if (Number(order.status) === 6) return true;
  return !!order.refund && Number(order.refund.status) === 3 &&
    Number(order.status) === 4; // 超时取消后支付的自动退款
}

/**
 * 是否已有进行中/已完成的退款。第三个参数是当前订单的退款流水子集：
 * scan 内部会传入按订单分组的列表避免逐单全表扫描；外部单独调用时仍可省略。
 */
function hasActiveRefund(d, order, refundRows) {
  if (!order) return false;
  if (Number(order.status) === 5 || Number(order.status) === 6) return true;
  if (order.refund && ACTIVE_REFUND_STATUS.indexOf(Number(order.refund.status)) > -1) return true;
  return (refundRows || d.refundTransactions || []).some(function (r) {
    if (String(r.orderNo) !== String(order.orderNo)) return false;
    const s = typeof r.status === 'number' ? r.status : String(r.status || '');
    return s === 0 || s === 1 || s === 3 || s === 4 ||
      s === 'pending_audit' || s === 'approved' || s === 'refunded' || s === 'channel_pending';
  });
}

function hasCompletedRefund(d, order, refundRows) {
  if (!order) return false;
  if (Number(order.status) === 6) return true;
  if (order.refund && Number(order.refund.status) === 3) return true;
  return (refundRows || d.refundTransactions || []).some(function (r) {
    return String(r.orderNo) === String(order.orderNo) && String(r.status) === 'refunded';
  });
}

function pushIssue(list, layer, code, severity, orderNo, message, extra) {
  const item = {
    code: code,
    layer: layer,
    layerText: LAYER_TEXT[layer],
    severity: severity,
    orderNo: String(orderNo || ''),
    message: message,
  };
  if (extra) Object.assign(item, extra);
  list.push(item);
}

function toIsoTime(ts) {
  return util.formatTime(ts, 'YYYY-MM-DD HH:mm:ss');
}

/* ------------------------------------------------------------------ *
 * 第一层：支付与订单
 * ------------------------------------------------------------------ */

function paymentIssues(d, orderByNo, base, index) {
  const issues = [];

  // 复用已有的逐单核对（重复交易号 / 多笔成功 / 金额不一致等）
  const paymentCodes = [
    'duplicate_transaction_id', 'multiple_paid_attempts',
    'paid_without_transaction', 'payment_amount_mismatch',
  ];
  (base.issues || []).forEach(function (it) {
    if (paymentCodes.indexOf(it.code) > -1) {
      pushIssue(issues, 'payment', it.code, it.severity, it.orderNo, it.message);
    }
  });

  const txByOrder = {};
  rowsOf(d, 'paymentTransactions').forEach(function (tx) {
    const no = String(tx.orderNo || '');
    (txByOrder[no] = txByOrder[no] || []).push(tx);
  });

  Object.keys(txByOrder).forEach(function (no) {
    const order = orderByNo[no];
    if (!order) return; // 无主支付流水由 reconcileLocal 报 payment/refund 缺失
    const paid = txByOrder[no].filter(function (tx) { return tx.status === payment.PAYMENT_STATUS.PAID; });
    const pending = txByOrder[no].filter(function (tx) { return tx.status === payment.PAYMENT_STATUS.PENDING; });

    // 核心漏单场景：微信已扣款、本地订单仍停在待付款
    if (paid.length && Number(order.status) === 0) {
      pushIssue(issues, 'payment', 'paid_transaction_order_unpaid', SEVERITY.CRITICAL, no,
        '订单存在成功支付流水（' + (paid[0].transactionId || paid[0].outTradeNo) +
        '），但订单状态仍为「待付款」；需立即查单并补推进订单 + 补分账');
    }
    // 订单已推进，但支付流水仍 pending：多为回调只处理了一半，或人工改状态
    if (pending.length && Number(order.status) !== 0 && Number(order.status) !== 4) {
      pushIssue(issues, 'payment', 'pending_payment_on_advanced_order', SEVERITY.HIGH, no,
        '订单已推进到「' + (order.status === 1 ? '待发货' : order.status === 2 ? '待收货' :
          order.status === 3 ? '已完成' : '售后/退款') + '」，但支付流水仍为 pending，需核对是否已真实收款');
    }
    // 取消后收款且未进入退款：既不能发货，也不能把用户的钱留在平台
    const orderRefunds = rowsFor(index, 'refundsByOrder', no);
    if (Number(order.status) === 4 && paid.length &&
        !hasActiveRefund(d, order, orderRefunds) && !hasCompletedRefund(d, order, orderRefunds)) {
      pushIssue(issues, 'payment', 'closed_order_paid_unrefunded', SEVERITY.CRITICAL, no,
        '订单已取消，但存在成功支付流水且没有进行中的退款；应立即原路退款');
    }
  });

  return issues;
}

/* ------------------------------------------------------------------ *
 * 第二层：退款与结算
 * ------------------------------------------------------------------ */

function refundIssues(d, orderByNo, base, index) {
  const issues = [];

  const refundCodes = [
    'refunded_without_refund', 'cancelled_refund_not_submitted', 'refund_without_order',
    'refund_amount_mismatch', 'refund_done_order_open', 'settlement_without_order',
    'settlement_order_not_done',
  ];
  (base.issues || []).forEach(function (it) {
    if (refundCodes.indexOf(it.code) > -1) {
      pushIssue(issues, 'refund', it.code, it.severity, it.orderNo, it.message);
    }
  });

  const snapByOrder = index.snapshotsByOrder;

  (d.orders || []).forEach(function (order) {
    if (!isPaidOrder(order)) return;
    const no = String(order.orderNo);
    const snap = snapByOrder[no];
    const orderRefunds = rowsFor(index, 'refundsByOrder', no);
    const paidGoodsFen = num(order.payAmount) - num(order.freightAmount);

    if (!snap) {
      pushIssue(issues, 'refund', 'paid_order_without_snapshot', SEVERITY.HIGH, no,
        '订单已支付（实付 ¥' + fenText(order.payAmount) + '），但没有分账快照；退款时无法按快照逆向冲回');
    } else if (snap.status === 0 || snap.supplierFen === null || snap.supplierFen === undefined) {
      pushIssue(issues, 'refund', 'snapshot_pending_config', SEVERITY.HIGH, no,
        '订单已支付，但分账快照仍为「未配置挂起」；配置补齐前不能结算，需尽快补算');
    } else {
      const supplierFen = num(snap.supplierFen);
      const platformFen = num(snap.platformFen);
      const promoterFen = num(snap.promoterFen);
      const splitSum = supplierFen + platformFen + promoterFen;

      // 用户要求的「差额核查」：实付金额（不含运费）− 各项分账总和，必须为 0
      const diff = paidGoodsFen - splitSum;
      const snapDiff = num(snap.amountFen) - splitSum;
      if (diff !== 0 || snapDiff !== 0) {
        pushIssue(issues, 'refund', 'split_sum_mismatch', SEVERITY.CRITICAL, no,
          '分账差额核查不平：实付货款 ¥' + fenText(paidGoodsFen) +
          ' −（供货方 ' + fenText(supplierFen) + ' + 平台 ' + fenText(platformFen) +
          ' + 推广员 ' + fenText(promoterFen) + '）= ¥' + fenText(diff) +
          '；快照金额口径差额 ¥' + fenText(snapDiff), {
          balanceDiffFen: diff,
          splitSumFen: splitSum,
          payGoodsFen: paidGoodsFen,
        });
      }
      if (num(snap.amountMismatchFen) !== 0) {
        pushIssue(issues, 'refund', 'snapshot_amount_mismatch', SEVERITY.HIGH, no,
          '快照明细行合计与实付货款差额 ' + fenText(snap.amountMismatchFen) + ' 元，需人工核查');
      }

      // 订单金额构成恒等式：订单总额 + 运费 = 三方分账 + 运费 + 优惠 + 历史自购抵扣 + 爱心值抵扣
      if (Number.isFinite(Number(order.totalAmount))) {
        const left = num(order.totalAmount) + num(order.freightAmount);
        const right = splitSum + num(order.freightAmount) + num(order.discountFen) +
          num(order.deductFen) + loveDeductFenOf(order);
        if (left !== right) {
          pushIssue(issues, 'refund', 'order_amount_identity_mismatch', SEVERITY.CRITICAL, no,
            '订单金额恒等式不平：订单总额+运费 ¥' + fenText(left) +
            ' ≠ 三方分账+运费+优惠+抵扣 ¥' + fenText(right) +
            '（差额 ¥' + fenText(left - right) + '）');
        }
      }
    }

    // 已退款/售后中，结算单不得再确认、打款、结清
    rowsFor(index, 'settlementsByOrder', no).forEach(function (row) {
      if ((row.sourceType || 'income') !== 'income') return;
      const st = num(row.status);
      // 4 = 已回冲：原单未打款即作废，不能当成「已打款/已结清」追偿。
      const settledPaid = st === 2 || st === 3;
      if (settledPaid && (Number(order.status) === 5 || Number(order.status) === 6 ||
          (order.refund && [3, 4].indexOf(Number(order.refund.status)) > -1))) {
        pushIssue(issues, 'refund', 'settled_order_refunded', SEVERITY.CRITICAL, no,
          '商家结算单 ' + row.settlementNo + ' 已' + (st === 2 ? '打款' : '结清') +
          '（¥' + fenText(row.actualFen) + '），但订单已进入售后/已退款；需追回已打款并登记欠款');
      } else if (st <= 1 && hasActiveRefund(d, order, orderRefunds)) {
        pushIssue(issues, 'refund', 'pending_settlement_with_refund', SEVERITY.HIGH, no,
          '商家结算单 ' + row.settlementNo + ' 仍为' + (st === 0 ? '待确认' : '待打款') +
          '，但订单存在进行中/已完成退款；打款接口会拦截，请及时回冲');
      }

      // 结算金额必须与快照同口径
      if (snap && snap.status !== 0 && Number.isFinite(Number(snap.supplierFen))) {
        const expectActual = num(snap.supplierFen) + num(snap.freightFen) - num(row.deductDebtFen);
        if (st !== 4 && num(row.actualFen) !== expectActual) {
          pushIssue(issues, 'refund', 'merchant_settlement_amount_mismatch', SEVERITY.CRITICAL, no,
            '结算单 ' + row.settlementNo + ' 应付 ¥' + fenText(row.actualFen) +
            '，按快照应为 ¥' + fenText(expectActual) + '（差额 ¥' +
            fenText(num(row.actualFen) - expectActual) + '）');
        }
      }
    });

    if (hasCompletedRefund(d, order, orderRefunds)) {
      // 佣金必须已置失效；否则退款后推广员仍能拿到爱心值
      rowsFor(index, 'commissionsByOrder', no).forEach(function (c) {
        if (num(c.amountFen) <= 0) return;
        if (num(c.status) !== 3) {
          pushIssue(issues, 'refund', 'refund_commission_not_reversed', SEVERITY.CRITICAL, no,
            '订单已退款，佣金记录 #' + c.id + '（¥' + fenText(c.amountFen) + '）仍为状态 ' +
            c.status + '，未置失效');
        }
      });

      // 已折算成爱心值的佣金/奖励必须逐笔回收
      rowsFor(index, 'loveTxByRefNo', no).forEach(function (tx) {
        if (Number(tx.direction) !== 1) return;
        if (REVOKABLE_LOVE_TYPES.indexOf(tx.type) === -1) return;
        if (index.reversedLoveRefs[no + ':' + tx.type]) return;
        pushIssue(issues, 'refund', 'refund_love_not_reversed', SEVERITY.CRITICAL, no,
          '订单已退款，但爱心值流水「' + (tx.typeText || tx.type) + ' +' + tx.amount +
          '」没有对应回收记录');
      });

      // 分账快照必须已回冲
      if (snap && num(snap.status) === 2) {
        pushIssue(issues, 'refund', 'refund_settlement_not_reversed', SEVERITY.CRITICAL, no,
          '订单已退款，但分账快照仍是「已分账」，没有回冲');
      }
      // 平台台账必须有退款出账
      if (!index.refundOutOrders[no]) {
        pushIssue(issues, 'refund', 'refund_out_ledger_missing', SEVERITY.CRITICAL, no,
          '订单已退款，但平台台账没有 refund_out 出账分录');
      }
    }
  });

  // 爱心值被扣成负数：退款回收后用户已花掉，必须由超管人工处理
  (d.loveAccounts || []).forEach(function (acc) {
    if (num(acc.balance) < 0 || acc.overdraft) {
      pushIssue(issues, 'refund', 'love_overdraft', SEVERITY.CRITICAL, '',
        '用户 #' + acc.userId + ' 爱心值余额为 ' + num(acc.balance) +
        '（已透支）；退款回收导致负余额，禁止继续消费/兑换，需运营登记追偿', {
          userId: num(acc.userId),
          balance: num(acc.balance),
        });
    }
  });

  return issues;
}

/* ------------------------------------------------------------------ *
 * 第三层：总账复核
 * ------------------------------------------------------------------ */

/**
 * 平台可提现余额（财务口径，实时计算，不读缓存）：
 *   累计收款（order_in）
 *   − 累计退款（refund_out）
 *   − 累计结算打款（merchant_settlements 中已打款的单）
 *   − 爱心值换零钱 / 历史提现 / 分销打款等其他现金出账
 *   + 账目更正净额（adjust 入账）
 *
 * **平台服务费不扣减**：它属于平台留存收入，钱没有离开平台账户。
 * 台账里的 platform_fee 分录是「商家结算池」的备查分录（方向记 −1 用于闭合链条），
 * 不是真实现金流出；从可提现余额里再减一次等于把平台自己的收入也算成支出。
 */
function balanceMetrics(d) {
  const ledger = d.platformLedger || [];
  let totalInFen = 0;
  let totalOutFen = 0;
  let orderInFen = 0;
  let refundOutFen = 0;
  let platformFeeOutFen = 0;
  let platformFeeReverseFen = 0;
  let otherCashOutFen = 0;
  let otherCashInFen = 0;
  let lastBalanceFen = 0;
  let lastId = -1;
  let chainSumFen = 0;

  ledger.forEach(function (r) {
    const direction = Number(r.direction) === -1 ? -1 : 1;
    const amount = num(r.amountFen);
    chainSumFen += direction * amount;
    if (direction === 1) totalInFen += amount;
    else totalOutFen += amount;
    if (amount > 0 && direction === -1 && Number(r.bizType) !== 0) {
      if (r.bizType === 'love_exchange_out' || r.bizType === 'withdraw' || r.bizType === 'dist_commission') {
        otherCashOutFen += amount;
      }
    }
    if (r.bizType === 'order_in' && direction === 1) orderInFen += amount;
    if (r.bizType === 'refund_out' && direction === -1) refundOutFen += amount;
    if (r.bizType === 'platform_fee') {
      if (direction === -1) platformFeeOutFen += amount;
      else platformFeeReverseFen += amount;
    }
    if (r.bizType === 'adjust') {
      if (direction === -1) otherCashOutFen += amount;
      else otherCashInFen += amount;
    }
    // 余额链末条：不能依赖数组顺序，按最大 id 取
    if (Number(r.id) >= lastId) {
      lastId = Number(r.id);
      lastBalanceFen = num(r.balanceFen);
    }
  });

  let merchantPaidFen = 0;
  (d.merchantSettlements || []).forEach(function (row) {
    if ((row.sourceType || 'income') !== 'income') return;
    if ([2, 3].indexOf(num(row.status)) === -1) return;
    merchantPaidFen += num(row.actualFen);
  });

  const platformFeeNetFen = platformFeeOutFen - platformFeeReverseFen;
  /*
   * 平台服务费是平台留存收入，不是现金流出：
   * 收款时钱已经进了平台账户，只不过「归属平台」而不是「待结算给商家」。
   * 因此可提现余额 = 收款 − 退款 − 已打款 − 其他现金出账 + 更正入账，
   * 不能再减 platformFeeNetFen（2026-11-13 客户反馈：平台服务费本来就属于平台）。
   */
  const formulaBalanceFen = orderInFen - refundOutFen - merchantPaidFen - otherCashOutFen + otherCashInFen;
  const cashBalanceFen = formulaBalanceFen;

  return {
    ledgerBalanceFen: lastBalanceFen,
    chainSumFen: chainSumFen,
    chainBalanced: chainSumFen === lastBalanceFen,
    totalInFen: totalInFen,
    totalOutFen: totalOutFen,
    netInFen: totalInFen - totalOutFen,
    outflowExceedsInflow: totalOutFen > totalInFen,
    orderInFen: orderInFen,
    refundOutFen: refundOutFen,
    merchantPaidFen: merchantPaidFen,
    platformFeeNetFen: platformFeeNetFen,
    otherCashOutFen: otherCashOutFen,
    otherCashInFen: otherCashInFen,
    formulaBalanceFen: formulaBalanceFen,
    cashBalanceFen: cashBalanceFen,
    formulaText:
      '累计收款 ¥' + fenText(orderInFen) +
      ' − 累计退款 ¥' + fenText(refundOutFen) +
      ' − 累计结算打款 ¥' + fenText(merchantPaidFen) +
      ' − 爱心值换零钱/提现等其他出账 ¥' + fenText(otherCashOutFen) +
      ' + 账目更正 ¥' + fenText(otherCashInFen) +
      ' = ¥' + fenText(formulaBalanceFen) +
      '（平台服务费 ¥' + fenText(platformFeeNetFen) + ' 为平台留存收入，不扣减）',
    live: true,
  };
}

function ledgerIssues(d, orderByNo, index) {
  const issues = [];
  const metrics = balanceMetrics(d);

  if (!metrics.chainBalanced) {
    pushIssue(issues, 'ledger', 'ledger_chain_broken', SEVERITY.CRITICAL, '',
      '平台台账借贷不平：Σ(方向×金额) ¥' + fenText(metrics.chainSumFen) +
      ' ≠ 末条余额 ¥' + fenText(metrics.ledgerBalanceFen) +
      '（差额 ¥' + fenText(metrics.chainSumFen - metrics.ledgerBalanceFen) + '）');
  }
  if (metrics.outflowExceedsInflow) {
    pushIssue(issues, 'ledger', 'outflow_exceeds_inflow', SEVERITY.CRITICAL, '',
      '资金流出 ¥' + fenText(metrics.totalOutFen) + ' > 资金流入 ¥' +
      fenText(metrics.totalInFen) + '，净流出 ¥' + fenText(-metrics.netInFen) +
      '；必须立即核对退款与结算打款');
  }
  if (metrics.formulaBalanceFen < 0) {
    pushIssue(issues, 'ledger', 'platform_balance_negative', SEVERITY.CRITICAL, '',
      '平台可提现余额为负：' + metrics.formulaText);
  }

  const orderInCount = {};
  (d.platformLedger || []).forEach(function (r) {
    if (r.bizType === 'order_in' && Number(r.direction) === 1) {
      const no = String(r.orderNo || '');
      if (!no) return;
      orderInCount[no] = (orderInCount[no] || 0) + 1;
    }
    if (r.orderNo && ['order_in', 'refund_out', 'shop_settle', 'platform_fee', 'charity_pool', 'freight_settle'].indexOf(r.bizType) > -1 &&
        !orderByNo[String(r.orderNo)]) {
      pushIssue(issues, 'ledger', 'ledger_orphan_order', SEVERITY.HIGH, r.orderNo,
        '台账分录 #' + r.id + '（' + r.bizType + '）找不到订单 ' + r.orderNo);
    }
    if (r.bizType === 'refund_out' && r.orderNo) {
      if (!rowsFor(index, 'refundsByOrder', r.orderNo).length) {
        pushIssue(issues, 'ledger', 'ledger_refund_without_refund', SEVERITY.HIGH, r.orderNo,
          '台账退款出账 #' + r.id + ' 找不到退款流水');
      }
    }
  });

  (d.orders || []).forEach(function (order) {
    if (!isPaidOrder(order)) return;
    const no = String(order.orderNo);
    const count = orderInCount[no] || 0;
    if (count === 0) {
      pushIssue(issues, 'ledger', 'ledger_missing_order_in', SEVERITY.CRITICAL, no,
        '订单已支付（¥' + fenText(order.payAmount) + '），但平台台账没有 order_in 收单入账');
    } else if (count > 1) {
      pushIssue(issues, 'ledger', 'ledger_duplicate_order_in', SEVERITY.CRITICAL, no,
        '同一订单存在 ' + count + ' 笔 order_in 收单入账，余额被重复放大');
    }
  });

  /*
   * 换零钱孤儿单检查（2026-11-13 资金对账审查 P0-3）：
   * 兑换单已打款（status=1）但平台台账没有 love_exchange_out 现金出账，
   * 意味着钱付了账没记，台账余额虚高且无凭证可查 —— 与 refund_out 缺失同级别的资金漏洞。
   */
  const exchangeLedgerByNo = {};
  (d.platformLedger || []).forEach(function (r) {
    if (r.bizType === 'love_exchange_out' && r.orderNo) {
      exchangeLedgerByNo[String(r.orderNo)] = true;
    }
  });
  (d.loveExchanges || []).forEach(function (rec) {
    if (Number(rec.status) !== 1) return;
    const no = String(rec.exchangeNo || '');
    if (!no || exchangeLedgerByNo[no]) return;
    pushIssue(issues, 'ledger', 'love_exchange_paid_ledger_missing', SEVERITY.CRITICAL, no,
      '兑换单 ' + no + ' 已打款 ¥' + fenText(rec.amountFen) + '，但平台台账没有 love_exchange_out 出账，' +
      '请人工补记并核对打款凭证');
  });

  return { issues: issues, metrics: metrics };
}

/* ------------------------------------------------------------------ *
 * 汇总扫描
 * ------------------------------------------------------------------ */

const MAX_ISSUES = 500;

function scan(d) {
  const orderByNo = orderMap(d);
  const index = buildIndex(d);
  const base = payment.reconcileLocal(d);
  const paymentLayer = paymentIssues(d, orderByNo, base, index);
  const refundLayer = refundIssues(d, orderByNo, base, index);
  const ledgerLayer = ledgerIssues(d, orderByNo, index);

  // 去重：同一 code + 订单号 + 关键信息只保留一条
  const seen = {};
  const issues = [];
  paymentLayer.concat(refundLayer, ledgerLayer.issues).forEach(function (it) {
    const key = it.code + '|' + (it.orderNo || '') + '|' + it.message;
    if (seen[key]) return;
    seen[key] = true;
    if (issues.length < MAX_ISSUES) issues.push(it);
  });

  const criticalCount = issues.filter(function (x) { return x.severity === SEVERITY.CRITICAL; }).length;
  const highCount = issues.filter(function (x) { return x.severity === SEVERITY.HIGH; }).length;

  const byLayer = {};
  ['payment', 'refund', 'ledger'].forEach(function (layer) {
    const list = issues.filter(function (x) { return x.layer === layer; });
    byLayer[layer] = {
      key: layer,
      name: LAYER_TEXT[layer],
      count: list.length,
      criticalCount: list.filter(function (x) { return x.severity === SEVERITY.CRITICAL; }).length,
      highCount: list.filter(function (x) { return x.severity === SEVERITY.HIGH; }).length,
      issues: list.slice(0, 50),
    };
  });

  // 第一层补偿任务的待查单数量（供首页展示，不等于异常）
  const now = Date.now();
  let watchCandidateCount = 0;
  (d.paymentTransactions || []).forEach(function (tx) {
    if (tx.provider !== 'wechat') return;
    if ([payment.PAYMENT_STATUS.PENDING, payment.PAYMENT_STATUS.CLOSED].indexOf(tx.status) === -1) return;
    const order = orderByNo[String(tx.orderNo)];
    if (!order) return;
    const age = now - num(tx.createTime);
    if (age < 10 * 60 * 1000) return;
    if (Number(order.status) === 0 ||
        (Number(order.status) === 4 && now - num(order.cancelTime || tx.createTime) < 24 * 3600 * 1000)) {
      watchCandidateCount += 1;
    }
  });

  return {
    checkedAt: now,
    checkedAtText: toIsoTime(now),
    ok: issues.length === 0,
    severity: criticalCount ? SEVERITY.CRITICAL : (highCount ? SEVERITY.HIGH : 'ok'),
    issueCount: issues.length,
    criticalCount: criticalCount,
    highCount: highCount,
    issues: issues,
    layers: byLayer,
    balance: ledgerLayer.metrics,
    watch: { candidateCount: watchCandidateCount },
  };
}

function issueSignature(result) {
  return (result.issues || []).map(function (x) {
    return x.code + ':' + (x.orderNo || '') + ':' + x.severity;
  }).sort().join('|');
}

/**
 * 对账异常告警：按「天 + 规则代码」幂等推运营站内信。
 * 标题带「超管必读」，消息中心对 SUPER_ADMIN 定向可见（见 adminRules.pushAdminMessage）。
 */
function notify(d, result, now) {
  if (!result || !result.issues.length) return 0;
  const day = util.formatTime(now || Date.now(), 'YYYY-MM-DD');
  const groups = {};
  result.issues.forEach(function (it) {
    if (!groups[it.code]) groups[it.code] = [];
    groups[it.code].push(it);
  });
  let pushed = 0;
  Object.keys(groups).slice(0, 12).forEach(function (code) {
    const list = groups[code];
    const critical = list.some(function (x) { return x.severity === SEVERITY.CRITICAL; });
    const first = list.slice(0, 3).map(function (x) {
      return (x.orderNo ? x.orderNo + '：' : '') + x.message;
    }).join('；');
    const msg = adminRules.pushAdminMessage(
      d, 'fund',
      '【超管必读】资金对账' + (critical ? '严重' : '高风险') + '：' + (CODE_TEXT[code] || code),
      '共 ' + list.length + ' 笔。' + first +
      (list.length > 3 ? ' 等。' : '') + ' 请立即到「资金台账 / 结算核对」处理。',
      '/finance',
      'fund-alert:' + day + ':' + code,
      { targetRole: 'SUPER_ADMIN' }
    );
    if (msg) pushed += 1;
  });
  return pushed;
}

const DAILY_ACTION = '每日对账';
const DAILY_MODULE = '资金对账';

/**
 * 某天是否已跑过每日对账。
 *
 * MySQL 驱动不会把历史审计日志加载进请求快照（operation_logs 太大会拖垮每次请求），
 * 所以除当前快照外，还要直接查一次审计表；否则服务重启/多实例会重复跑批、重复站内信。
 */
async function dailyAppliesDay(d, day) {
  const inSnapshot = (d.auditLogs || []).some(function (log) {
    return log.module === DAILY_MODULE && log.action === DAILY_ACTION &&
      String(log.targetId) === String(day);
  });
  if (inSnapshot) return true;
  try {
    const page = await require('./store').listOperationLogs({
      module: DAILY_MODULE,
      keyword: DAILY_ACTION,
      pageNum: 1,
      pageSize: 50,
    });
    return (page.list || []).some(function (log) {
      return log.module === DAILY_MODULE && log.action === DAILY_ACTION &&
        String(log.targetId) === String(day);
    });
  } catch (e) {
    // 审计表查询失败时宁可当天不跑，也不能重复写审计/重复推消息
    return true;
  }
}

/**
 * 每日凌晨 2 点批量对账：
 *   - 扫描全部异常，逐笔写入 operation_logs（JSON 侧为 auditLogs），alert=1 供运营筛选；
 *   - 推超管站内信；
 *   - 按天幂等，重启/多实例不会重复跑。
 */
async function runDaily(d, now, force) {
  const ts = now || Date.now();
  const day = util.formatTime(ts, 'YYYY-MM-DD');
  if (!force && await dailyAppliesDay(d, day)) {
    return { ran: false, skipped: true, day: day };
  }
  const result = scan(d);
  const admin = { adminId: 0, name: '系统对账' };
  const summary = adminRules.writeOperationLog(
    d, admin, DAILY_MODULE, DAILY_ACTION, day,
    '每日 02:00 资金三层对账：异常 ' + result.issueCount + ' 笔（严重 ' +
      result.criticalCount + ' / 高 ' + result.highCount + '）',
    { day: day },
    {
      issueCount: result.issueCount,
      criticalCount: result.criticalCount,
      highCount: result.highCount,
      layers: {
        payment: result.layers.payment.count,
        refund: result.layers.refund.count,
        ledger: result.layers.ledger.count,
      },
      balance: result.balance,
      watch: result.watch,
    }
  );
  summary.alert = result.criticalCount > 0;

  const maxLogs = 100;
  result.issues.slice(0, maxLogs).forEach(function (it) {
    const log = adminRules.writeOperationLog(
      d, admin, DAILY_MODULE, '对账异常', it.orderNo || it.code,
      '[' + (it.severity === SEVERITY.CRITICAL ? '严重' : '高风险') + '] ' + it.message,
      { code: it.code },
      {
        code: it.code,
        layer: it.layer,
        severity: it.severity,
        orderNo: it.orderNo,
        balanceDiffFen: it.balanceDiffFen,
        userId: it.userId,
        balance: it.balance,
      }
    );
    log.alert = it.severity === SEVERITY.CRITICAL;
  });

  const pushed = notify(d, result, ts);
  return {
    ran: true,
    day: day,
    issueCount: result.issueCount,
    criticalCount: result.criticalCount,
    highCount: result.highCount,
    logged: Math.min(result.issueCount, maxLogs) + 1,
    notified: pushed,
    result: result,
  };
}

/* ------------------------------------------------------------------ *
 * 定时扫描（由 sweep.js 每 3 秒节拍调用，内部节流到 1 分钟）
 * ------------------------------------------------------------------ */

const SWEEP_AUDIT_INTERVAL_MS = 60 * 1000;
let lastSweepAt = 0;
let lastSignature = '';
let lastDailyDay = '';

async function sweep(d, now) {
  const ts = now || Date.now();
  let changed = false;
  // 凌晨 2 点后当天首次执行每日对账
  const hour = Number(util.formatTime(ts, 'HH'));
  if (hour >= 2) {
    const day = util.formatTime(ts, 'YYYY-MM-DD');
    if (lastDailyDay !== day) {
      // 已落库则只记进程内标记；未落库才真正跑，避免多实例/重启重复写审计
      if (await dailyAppliesDay(d, day)) {
        lastDailyDay = day;
      } else {
        const r = await runDaily(d, ts, false);
        lastDailyDay = day;
        lastSweepAt = ts; // 每日对账已经全量扫过，本轮不再重复扫
        if (r && r.ran) changed = true;
      }
    }
  }
  // 实时告警扫描：每分钟一次，异常集合变化时立即推超管
  if (ts - lastSweepAt >= SWEEP_AUDIT_INTERVAL_MS) {
    lastSweepAt = ts;
    const result = scan(d);
    const sig = issueSignature(result);
    if (result.issueCount && sig !== lastSignature) {
      lastSignature = sig;
      if (notify(d, result, ts)) changed = true;
    }
    if (!result.issueCount) lastSignature = '';
  }
  return changed;
}

/**
 * 对账单导出数据：系统订单号 / 微信交易号 / 支付金额 / 支付状态
 * 以支付流水为主表（一笔尝试一行），关联订单取订单当前支付状态。
 */
function statementRows(d, filter) {
  const q = filter || {};
  const orderByNo = orderMap(d);
  const startDate = String(q.startDate || '').trim();
  const endDate = String(q.endDate || '').trim();
  const status = String(q.status || '').trim();
  const keyword = String(q.keyword || '').trim();

  const STATUS_TEXT = {
    unpaid: '待付款', pending: '待付款', paid: '已支付', refunding: '退款中',
    refunded: '已退款', closed: '已关闭', failed: '支付失败',
  };

  let list = (d.paymentTransactions || []).slice();
  list = list.filter(function (tx) {
    const t = String(tx.createTime ? util.formatTime(tx.createTime, 'YYYY-MM-DD') : '');
    if (startDate && t < startDate) return false;
    if (endDate && t > endDate) return false;
    if (keyword && String(tx.orderNo).indexOf(keyword) === -1 &&
        String(tx.transactionId || '').indexOf(keyword) === -1) return false;
    if (status && status !== 'all') {
      const order = orderByNo[String(tx.orderNo)];
      const payStatus = String((order && order.paymentStatus) || tx.status || '');
      if (payStatus !== status) return false;
    }
    return true;
  });
  list.sort(function (a, b) { return num(b.createTime) - num(a.createTime); });

  const rows = list.map(function (tx) {
    const order = orderByNo[String(tx.orderNo)] || {};
    const payStatus = String(order.paymentStatus || tx.status || '');
    return {
      orderNo: String(tx.orderNo || ''),
      transactionId: String(tx.transactionId || ''),
      outTradeNo: String(tx.outTradeNo || ''),
      amountFen: num(tx.amountFen),
      payStatus: payStatus,
      payStatusText: STATUS_TEXT[payStatus] || payStatus || '未知',
      provider: tx.provider === 'wechat' ? '微信支付' : (tx.provider || ''),
      createTime: tx.createTime ? util.formatTime(tx.createTime, 'YYYY-MM-DD HH:mm:ss') : '',
      successTime: tx.successTime ? util.formatTime(tx.successTime, 'YYYY-MM-DD HH:mm:ss') : '',
    };
  });

  return {
    list: rows,
    count: rows.length,
    totalAmountFen: rows.reduce(function (s, r) { return s + r.amountFen; }, 0),
  };
}

module.exports = {
  SEVERITY,
  LAYER_TEXT,
  CODE_TEXT,
  scan,
  notify,
  runDaily,
  sweep,
  balanceMetrics,
  statementRows,
  hasActiveRefund,
  hasCompletedRefund,
};
