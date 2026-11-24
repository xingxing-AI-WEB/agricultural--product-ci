/**
 * 支付 / 退款资金流（第二批）
 *
 * 原则：
 *   1. 支付成功只认支付通知或主动查单，不接受小程序客户端结果；
 *   2. 支付通知事件按 eventId 幂等，支付尝试按 outTradeNo 幂等；
 *   3. 审核通过不等于退款成功，渠道确认后才能把订单置为已退款；
 *   4. 超时取消后又收到支付成功，自动登记原路退款，不恢复已释放库存的订单。
 */

const config = require('./config');
const orderState = require('./orderState');
const orderDeduction = require('./orderDeduction');
const util = require('./util');
const scopeRef = require('./scope');
const { bizError } = require('./http');

const PAYMENT_STATUS = {
  PENDING: 'pending',
  PAID: 'paid',
  REFUNDING: 'refunding',
  REFUNDED: 'refunded',
  CLOSED: 'closed',
  FAILED: 'failed',
};

/**
 * 兼容已有退款数据：
 *   0 待审核 / 1 审核通过 / 2 已驳回 / 3 已退款（旧数据保留）
 *   4 渠道退款中 / 5 退款失败
 */
const REFUND_STATUS = {
  PENDING: 0,
  APPROVED: 1,
  REJECTED: 2,
  REFUNDED: 3,
  CHANNEL_PENDING: 4,
  FAILED: 5,
};

const REFUND_STATUS_TEXT = {
  0: '待审核',
  1: '审核通过',
  2: '已驳回',
  3: '已退款',
  4: '退款中',
  5: '退款失败',
};

const REFUND_STATE = {
  0: 'pending_audit',
  1: 'approved',
  2: 'rejected',
  3: 'refunded',
  4: 'channel_pending',
  5: 'failed',
};

function rowsOf(d, key) {
  if (!d[key]) d[key] = [];
  return d[key];
}

function nextId(d, key, field, prefix) {
  const rows = rowsOf(d, key);
  const max = rows.reduce(function (m, r) { return Math.max(m, Number(r[field]) || 0); }, 0);
  return max + 1;
}

function now() {
  return Date.now();
}

function textNow() {
  return util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
}

function paymentMode() {
  return config.payment && config.payment.mode ? config.payment.mode : 'mock';
}

function findPayment(d, outTradeNo) {
  return rowsOf(d, 'paymentTransactions').filter(function (r) {
    return String(r.outTradeNo) === String(outTradeNo);
  })[0] || null;
}

function findOrderPayment(d, orderNo) {
  return rowsOf(d, 'paymentTransactions')
    .filter(function (r) { return String(r.orderNo) === String(orderNo); })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })[0] || null;
}

function findPaidPayment(d, order) {
  const outTradeNo = String(order && order.outTradeNo ? order.outTradeNo : '');
  if (outTradeNo) {
    const exact = findPayment(d, outTradeNo);
    if (exact && exact.status === PAYMENT_STATUS.PAID) return exact;
  }
  return rowsOf(d, 'paymentTransactions')
    .filter(function (r) {
      return String(r.orderNo) === String(order && order.orderNo) &&
        r.status === PAYMENT_STATUS.PAID;
    })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })[0] || null;
}

function findRefund(d, refundNo) {
  return rowsOf(d, 'refundTransactions').filter(function (r) {
    return String(r.refundNo) === String(refundNo);
  })[0] || null;
}

function findRefundByOutRefundNo(d, outRefundNo) {
  return rowsOf(d, 'refundTransactions').filter(function (r) {
    return String(r.outRefundNo) === String(outRefundNo);
  })[0] || null;
}

/**
 * 登记一条支付/退款回调事件。
 *
 * 2026-11-24（spec-arch-optimization v1.3 §6.1）：不再写内存数组，
 * 改为在请求提交事务内登记 INSERT IGNORE（idempotency.claimEvent）。
 *
 * 刻意保持**同步签名**：它只是「登记钩子」，真正的 SQL 在提交时执行。
 * 因此 payment.js 的调用点、failRefund 的签名、以及
 * routes/admin/payment.js 与 routes/mp.trade.js 里对 failRefund 的同步调用都不用改。
 *
 * @param {object} ctx 请求上下文（需要 ctx.d；钩子句柄优先取 ctx.scope，其次取作用域 ALS）
 */
function recordEvent(ctx, input) {
  const eventId = String(input.eventId || '').trim();
  if (!eventId) throw bizError(40002, '支付通知缺少 eventId');
  const event = {
    eventId: eventId,
    provider: input.provider || 'mock',
    eventType: input.eventType || 'payment.success',
    orderNo: String(input.orderNo || ''),
    transactionId: String(input.transactionId || ''),
    amountFen: Number(input.amountFen || 0),
    payload: input.payload || null,
    status: 'processed',
    message: input.message || '',
    createTime: now(),
    processTime: now(),
  };
  const handle = (ctx && ctx.scope) || scopeRef.currentHandle();
  if (handle && typeof handle.inTransaction === 'function') {
    /*
     * 判定与业务写同事务：重复 → 钩子抛 duplicate → commitOnce 整事务回滚，
     * app.js 把 err.duplicate 映射成 200 + {duplicate:true}。
     */
    handle.inTransaction(function (tx) {
      return require('./idempotency').claimEvent(tx, event);
    });
    return { duplicate: false, event: event };
  }
  /*
   * 无钩子句柄（仅 JSON 驱动的极少数直连调用）：退回内存判重。
   * MySQL 下 tier=none 会让 d.paymentNotifyEvents 读取直接抛 50011，
   * 不会静默放过重复 —— 这是刻意的：宁可报错，不要重复入账。
   */
  const rows = rowsOf(ctx.d, 'paymentNotifyEvents');
  const exist = rows.filter(function (e) { return e.eventId === eventId; })[0];
  if (exist) return { duplicate: true, event: exist };
  rows.push(event);
  return { duplicate: false, event: event };
}

function paymentView(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    orderNo: row.orderNo,
    provider: row.provider,
    providerMode: row.providerMode,
    subMchid: row.subMchid || '',
    outTradeNo: row.outTradeNo,
    transactionId: row.transactionId || '',
    prepayId: row.prepayId || '',
    amountFen: Number(row.amountFen || 0),
    status: row.status,
    successTime: row.successTime || null,
  };
}

function refundView(row) {
  if (!row) return null;
  const status = Number(row.status == null ? REFUND_STATUS.PENDING : row.status);
  return Object.assign({}, row, {
    status: status,
    statusText: REFUND_STATUS_TEXT[status] || '处理中',
  });
}

function createPaymentAttempt(d, order, providerMode) {
  if (!order) throw bizError(40403, '订单不存在');
  if (Number(order.status) !== orderState.STATUS.WAIT_PAY) {
    throw bizError(40006, '订单状态已变更，请刷新后重试');
  }
  const previous = findOrderPayment(d, order.orderNo);
  if (previous && previous.status === PAYMENT_STATUS.PENDING) {
    order.paymentMode = paymentView(previous).provider;
    order.paymentStatus = PAYMENT_STATUS.PENDING;
    order.outTradeNo = previous.outTradeNo;
    order.prepayId = previous.prepayId || '';
    return previous;
  }
  const attempts = rowsOf(d, 'paymentTransactions').filter(function (r) {
    return String(r.orderNo) === String(order.orderNo);
  }).length;
  const outTradeNo = ('PAY' + String(order.orderNo) + '-' + String(attempts + 1).padStart(2, '0')).slice(0, 32);
  const row = {
    id: nextId(d, 'paymentTransactions', 'id'),
    orderNo: order.orderNo,
    provider: providerMode === 'mock' ? 'mock' : 'wechat',
    providerMode: providerMode,
    subMchid: '',
    outTradeNo: outTradeNo,
    transactionId: '',
    prepayId: '',
    amountFen: Number(order.payAmount || 0),
    payerOpenid: '',
    status: PAYMENT_STATUS.PENDING,
    callbackEventId: '',
    successTime: null,
    raw: null,
    createTime: now(),
    updateTime: now(),
  };
  rowsOf(d, 'paymentTransactions').push(row);
  order.paymentMode = row.provider;
  order.paymentStatus = PAYMENT_STATUS.PENDING;
  order.outTradeNo = row.outTradeNo;
  order.prepayId = '';
  return row;
}

function appendPaidSideEffects(ctx, order) {
  const settlementEngine = require('./settlementEngine');
  settlementEngine.appendLedger(ctx.d, {
    bizType: 'order_in',
    orderNo: order.orderNo,
    shopId: Number(order.shopId || 0),
    userId: Number(order.userId || 0),
    direction: 1,
    amountFen: Number(order.payAmount || 0),
    remark: '支付入账：实付 ¥' + (Number(order.payAmount || 0) / 100).toFixed(2) +
      '（含运费 ¥' + (Number(order.freightAmount || 0) / 100).toFixed(2) + '）',
  });
  const buyer = (ctx.d.users || []).filter(function (u) {
    return Number(u.userId) === Number(order.userId);
  })[0] || { userId: Number(order.userId || 0), inviteCode: '' };
  require('./distribute').ensureDistributor({
    d: ctx.d,
    user: buyer,
    save: ctx.save,
  });
}

function createAutoRefund(ctx, order, tx, input) {
  const existing = order.refund && findRefund(ctx.d, order.refund.refundNo);
  if (existing) return existing;
  const opts = input || {};
  /*
   * 取消退款使用订单号派生稳定单号。
   * 两个并发取消即使都越过本地状态判断，也会向微信提交同一个 out_refund_no；
   * 渠道侧因此天然幂等，不会因为随机退款单号而退两次。
   */
  const refundNo = String(opts.refundNo || ('RFC' + order.orderNo)).slice(0, 32);
  const outRefundNo = String(opts.outRefundNo || ('RC' + order.orderNo)).slice(0, 32);
  const row = {
    id: nextId(ctx.d, 'refundTransactions', 'id'),
    refundNo: refundNo,
    outRefundNo: outRefundNo,
    orderNo: order.orderNo,
    outTradeNo: tx.outTradeNo,
    transactionId: tx.transactionId || '',
    amountFen: Number(tx.amountFen || order.payAmount || 0),
    status: 'approved',
    reason: opts.reason || '订单取消自动退款',
    channelRefundId: '',
    notifyEventId: '',
    stateHistory: [{
      status: 'approved',
      time: textNow(),
      note: opts.note || '订单已取消，自动登记原路退款',
    }],
    successTime: null,
    createTime: now(),
    updateTime: now(),
  };
  rowsOf(ctx.d, 'refundTransactions').push(row);
  order.refund = {
    refundNo: refundNo,
    reason: row.reason,
    desc: opts.desc || '订单取消后系统自动原路退款',
    images: [],
    amount: row.amountFen,
    status: REFUND_STATUS.APPROVED,
    applyTime: textNow(),
    applyAt: now(),
    auditorId: 0,
    auditAt: textNow(),
    rejectReason: '',
    channelRefundNo: '',
    refundedAt: null,
    auto: true,
    scenario: opts.scenario || 'cancelled',
  };
  order.paymentStatus = PAYMENT_STATUS.REFUNDING;
  return row;
}

/**
 * 提交已审核通过的退款到渠道。
 * mock 环境立即闭环；微信环境只进入渠道退款中，等通知/查单确认。
 */
async function submitApprovedRefund(ctx, order, row, input) {
  const opts = input || {};
  if (paymentMode() === 'mock') {
    beginChannelRefund(ctx, order, '');
    return completeRefund(ctx, order, {
      triggerEnd: opts.triggerEnd || 'SYSTEM',
      operatorId: Number(opts.operatorId || 0),
      channelRefundNo: 'MOCKREF' + row.id,
      // 失败重试时必须换新 eventId，否则与首次提交的幂等键相同会被早退。
      eventId: opts.retryEventId || ('MOCK-REFUND-' + row.refundNo),
      provider: 'mock',
    });
  }
  const wechatPay = require('./wechatPay');
  if (!wechatPay.credentialsReady(config.payment.wechat)) {
    throw bizError(50301, '微信支付商户参数未配置完整，无法发起退款');
  }
  const shop = (ctx.d.shops || []).filter(function (s) {
    return Number(s.shopId) === Number(order.shopId);
  })[0] || {};
  const result = await wechatPay.createRefund(order, row, { shop: shop });
  beginChannelRefund(ctx, order, result.refund_id || '');
  row.raw = result;
  return {
    refund: refundView(order.refund),
    idempotent: false,
    channelPending: true,
  };
}

async function createAutoRefundAfterCancel(ctx, order, tx, input) {
  const row = createAutoRefund(ctx, order, tx, input);
  const output = await submitApprovedRefund(ctx, order, row, {
    triggerEnd: (input && input.triggerEnd) || 'SYSTEM',
    operatorId: Number((input && input.operatorId) || 0),
  });
  return row;
}

/**
 * 已支付、未发货订单的用户取消：
 *   1. 订单状态 1 → 4（库存可在调用方统一释放）；
 *   2. 同一事务生成全额原路退款；
 *   3. mock 立即完成，真实微信进入渠道退款中。
 */
async function cancelPaidOrder(ctx, order, input) {
  if (Number(order.status) === orderState.STATUS.CLOSED &&
      order.refund && order.refund.auto) {
    return {
      orderNo: order.orderNo,
      status: order.status,
      refundStatus: order.refund.status,
      idempotent: true,
    };
  }
  if (Number(order.status) !== orderState.STATUS.WAIT_SHIP) {
    throw bizError(40904, '仅已支付且未发货的订单可取消退款');
  }
  if (order.refund) throw bizError(40904, '订单已有售后或退款记录，请刷新');
  const tx = findPaidPayment(ctx.d, order);
  if (!tx) throw bizError(40904, '未找到已支付流水，请人工核对');
  if (order.paymentStatus !== PAYMENT_STATUS.PAID) {
    // 老库迁移后订单可能已有支付流水但新字段仍是默认值，以流水为准校正。
    order.paymentStatus = PAYMENT_STATUS.PAID;
    order.paymentMode = tx.provider;
    order.outTradeNo = tx.outTradeNo;
    order.transactionId = tx.transactionId;
  }
  orderState.transition(ctx, order, orderState.STATUS.CLOSED, {
    triggerEnd: 'MP',
    operatorId: Number((input && input.operatorId) || order.userId || 0),
    bizSeq: tx.transactionId,
    remark: (input && input.remark) || '用户取消未发货订单',
  });
  order.cancelTime = now();
  order.cancelReason = String((input && input.reason) || '用户取消未发货订单').slice(0, 128);
  await createAutoRefundAfterCancel(ctx, order, tx, {
    reason: order.cancelReason,
    desc: '订单尚未发货，用户取消后系统自动原路退款',
    scenario: 'cancelled',
    triggerEnd: 'MP',
    operatorId: Number((input && input.operatorId) || order.userId || 0),
  });
  return {
    orderNo: order.orderNo,
    status: order.status,
    paymentStatus: order.paymentStatus,
    refundNo: order.refund.refundNo,
    refundStatus: order.refund.status,
    idempotent: false,
  };
}

/**
 * 处理支付成功。正常订单 0→1；超时已取消订单保持 4，并自动生成退款单。
 */
async function completePayment(ctx, input) {
  const d = ctx.d;
  const outTradeNo = String(input.outTradeNo || '').trim();
  const orderNo = String(input.orderNo || '').trim();
  const tx = findPayment(d, outTradeNo);
  if (!tx) throw bizError(40401, '支付流水不存在');
  const order = require('./rules').findOrder(orderNo || tx.orderNo);
  if (!order) throw bizError(40403, '订单不存在');
  if (Number(input.amountFen || tx.amountFen) !== Number(tx.amountFen)) {
    /*
     * 证据链（2026-11-24）：biz 错误不会被 app.js 记日志（`if (e.biz) return fail(...)`），
     * 而这条分支又不写 payment_notify_events（写了会污染幂等键，导致纠正后重推永远被判重），
     * 于是「钱到了但金额对不上」在库里和日志里都是零痕迹，只能等客户投诉。
     * 这里补一条结构化 WARN：只落日志，不进事务、不动判重键。
     */
    require('./logger').warn('支付回调金额不符，已拒绝入账', {
      orderNo: order.orderNo,
      outTradeNo: outTradeNo,
      eventId: String(input.eventId || ''),
      channelAmountFen: Number(input.amountFen === undefined ? tx.amountFen : input.amountFen),
      expectAmountFen: Number(tx.amountFen),
      transactionId: String(input.transactionId || ''),
    });
    throw bizError(40921, '支付金额与订单不一致');
  }
  if (tx.status === PAYMENT_STATUS.PAID) {
    /*
     * 重复回调：流水已 paid，直接幂等返回。
     * 这里刻意**不查库**判断「这条 eventId 是否已处理过」：
     *   - 入账不变量已由事务内 INSERT IGNORE 保证（同 eventId 第二次会整事务回滚），
     *     本分支只是把「已付过」如实告诉调用方；
     *   - paymentWatch 每次轮询到已支付流水都会走这里，多一次查询是纯开销；
     *   - 查库失败会让原本成功的幂等返回变成错误，把兜底路径变成新的失败点。
     */
    return { orderNo: order.orderNo, payment: paymentView(tx), orderStatus: order.status, idempotent: true };
  }

  tx.transactionId = String(input.transactionId || ('MOCKTX' + order.orderNo));
  tx.status = PAYMENT_STATUS.PAID;
  tx.callbackEventId = String(input.eventId || '');
  tx.successTime = Number(input.successTime || now());
  tx.updateTime = now();
  order.transactionId = tx.transactionId;
  order.outTradeNo = tx.outTradeNo;
  order.prepayId = tx.prepayId || '';
  order.paymentMode = tx.provider;
  order.paymentStatus = PAYMENT_STATUS.PAID;
  order.payTime = tx.successTime;

  let late = false;
  if (Number(order.status) === orderState.STATUS.CLOSED) {
    late = true;
    appendPaidSideEffects(ctx, order);
    await createAutoRefundAfterCancel(ctx, order, tx, {
      reason: '超时取消后支付补偿',
      desc: '订单超时取消后收到支付成功，系统自动原路退款',
      scenario: 'cancelled',
      triggerEnd: 'PAY_NOTIFY',
      operatorId: Number(order.userId || 0),
    });
    require('./sweep').pushMessage(
      d, order.userId, 'order', '订单已取消，退款处理中',
      '订单 ' + order.orderNo + ' 在取消后收到支付，系统已登记原路退款。',
      { noticeKey: 'late-pay:' + order.orderNo }
    );
  } else {
    if (Number(order.status) !== orderState.STATUS.WAIT_PAY) {
      throw bizError(40901, '订单状态已变更，支付结果需人工核对');
    }
    orderState.transition(ctx, order, orderState.STATUS.WAIT_SHIP, {
      triggerEnd: 'PAY_NOTIFY',
      operatorId: Number(order.userId || 0),
      bizSeq: tx.transactionId,
      remark: '支付成功',
    });
    appendPaidSideEffects(ctx, order);
    // 买家：支付成功确认；商家：新订单待发货（商家工作台未读数读 d.messages）
    require('./notify').push(
      d, order.userId, 'order', '支付成功',
      '订单 ' + order.orderNo + ' 已支付 ¥' + (Number(order.payAmount || 0) / 100).toFixed(2) +
        '，等待商家发货。',
      { noticeKey: 'pay-success:' + order.orderNo }
    );
    require('./merchantNotify').pushToOrder(
      d, order, 'order', '新订单待发货',
      '订单 ' + order.orderNo + ' 买家已支付 ¥' + (Number(order.payAmount || 0) / 100).toFixed(2) +
        '，请尽快发货。',
      'pay-merchant:' + order.orderNo
    );
  }
  recordEvent(ctx, {
    eventId: input.eventId,
    provider: tx.provider,
    eventType: 'payment.success',
    orderNo: order.orderNo,
    transactionId: tx.transactionId,
    amountFen: tx.amountFen,
    payload: input.payload || null,
    message: late ? 'late_payment_compensated' : 'paid',
  });
  return {
    orderNo: order.orderNo,
    payment: paymentView(tx),
    orderStatus: order.status,
    latePayment: late,
    idempotent: false,
  };
}

/** mock 环境直接模拟支付通知；正式环境只允许服务端验签后调用 completePayment。 */
async function mockPay(ctx, order) {
  /*
   * 生产环境一律否决，不看任何体验开关。
   * 原来 XZ_EXPERIENCE_PAY=true 会让两道拦截同时失效 —— 任何登录用户对自己的
   * 待付款订单调一次支付接口，就能零成本变成「已支付」，连带发货、结算、佣金、爱心值。
   * 体验版要模拟支付，请用 XZ_PAY_MODE=mock 的独立环境，不要在正式环境开后门。
   */
  if (process.env.NODE_ENV === 'production') {
    throw bizError(50301, '真实支付请先调用支付准备接口，禁止直接标记已支付');
  }
  const experiencePay = process.env.XZ_EXPERIENCE_PAY === 'true';
  if (paymentMode() !== 'mock' && !experiencePay) {
    throw bizError(50301, '真实支付请先调用支付准备接口，禁止直接标记已支付');
  }
  const tx = createPaymentAttempt(ctx.d, order, 'mock');
  return completePayment(ctx, {
    orderNo: order.orderNo,
    outTradeNo: tx.outTradeNo,
    transactionId: 'MOCKTX' + order.orderNo,
    amountFen: tx.amountFen,
    eventId: 'MOCK-PAY-' + tx.outTradeNo,
  });
}

function markPaymentClosed(d, order) {
  const tx = findOrderPayment(d, order.orderNo);
  if (tx && tx.status === PAYMENT_STATUS.PENDING) {
    tx.status = PAYMENT_STATUS.CLOSED;
    tx.updateTime = now();
  }
  order.paymentStatus = PAYMENT_STATUS.CLOSED;
  return tx;
}

function ensureRefundTransaction(d, order, reason) {
  let row = order.refund ? findRefund(d, order.refund.refundNo) : null;
  if (row) return row;
  const payment = findOrderPayment(d, order.orderNo);
  row = {
    id: nextId(d, 'refundTransactions', 'id'),
    refundNo: order.refund.refundNo,
    outRefundNo: ('R' + order.refund.refundNo).slice(0, 32),
    orderNo: order.orderNo,
    outTradeNo: order.outTradeNo || (payment && payment.outTradeNo) || '',
    transactionId: order.transactionId || (payment && payment.transactionId) || '',
    amountFen: Number(order.refund.amount || 0),
    status: 'pending_audit',
    reason: String(reason || order.refund.reason || ''),
    channelRefundId: '',
    notifyEventId: '',
    stateHistory: [{ status: 'pending_audit', time: textNow(), note: '用户提交售后' }],
    successTime: null,
    createTime: now(),
    updateTime: now(),
  };
  rowsOf(d, 'refundTransactions').push(row);
  return row;
}

function pushRefundState(row, status, note) {
  row.status = REFUND_STATE[status] || row.status;
  row.updateTime = now();
  if (!row.stateHistory) row.stateHistory = [];
  row.stateHistory.push({ status: row.status, time: textNow(), note: note || '' });
}

function requestRefund(d, order, input) {
  const refundNo = String(input.refundNo || '').trim();
  if (!refundNo) throw bizError(40002, '退款单号必填');
  order.refund = order.refund || {};
  const row = ensureRefundTransaction(d, order, input.reason);
  row.reason = String(input.reason || row.reason || '');
  return row;
}

function approveRefund(ctx, admin, order, options) {
  const opts = options || {};
  if (Number(order.status) !== orderState.STATUS.AFTER_SALE) {
    throw bizError(40904, '订单不在售后状态，请刷新');
  }
  const existingRow = order.refund ? findRefund(ctx.d, order.refund.refundNo) : null;
  // 兼容旧数据：旧版 refund.status=1 表示待审核，且当时没有 refund_transactions 行。
  const pending = order.refund && (
    Number(order.refund.status) === REFUND_STATUS.PENDING ||
    (!existingRow && Number(order.refund.status) === 1)
  );
  if (!pending) {
    throw bizError(40904, '该售后申请已处理，请刷新');
  }
  const row = existingRow || ensureRefundTransaction(ctx.d, order, order.refund.reason);
  const auditorId = Number(admin.adminId || admin.id || 0);
  order.refund.status = REFUND_STATUS.APPROVED;
  order.refund.auditorId = auditorId;
  order.refund.auditAt = textNow();
  order.refund.rejectReason = '';
  order.afterSaleResult = '审核通过';
  pushRefundState(row, REFUND_STATUS.APPROVED, opts.auditNote || '运营审核通过');
  require('./sweep').pushMessage(
    ctx.d, order.userId, 'order', '售后审核已通过',
    '订单 ' + order.orderNo + ' 的售后申请已通过，退款正在处理中。',
    { noticeKey: 'refund-approved:' + (order.refund && order.refund.refundNo || order.orderNo) }
  );
  return row;
}

function beginChannelRefund(ctx, order, channelRefundNo) {
  const row = findRefund(ctx.d, order.refund.refundNo);
  if (!row) throw bizError(40401, '退款流水不存在');
  if ([REFUND_STATUS.REFUNDED, REFUND_STATUS.REJECTED].indexOf(Number(order.refund.status)) > -1) {
    throw bizError(40904, '退款单已终态，不能重复发起');
  }
  order.refund.status = REFUND_STATUS.CHANNEL_PENDING;
  row.channelRefundId = String(channelRefundNo || '');
  pushRefundState(row, REFUND_STATUS.CHANNEL_PENDING, '提交渠道退款');
  return row;
}

async function completeRefund(ctx, order, input) {
  if (Number(order.status) === orderState.STATUS.REFUNDED &&
      order.refund && Number(order.refund.status) === REFUND_STATUS.REFUNDED) {
    return { refund: refundView(order.refund), idempotent: true };
  }
  const autoCancelled = Number(order.status) === orderState.STATUS.CLOSED &&
    order.refund && order.refund.auto;
  if (Number(order.status) === orderState.STATUS.CLOSED && autoCancelled &&
      Number(order.refund.status) === REFUND_STATUS.REFUNDED) {
    return { refund: refundView(order.refund), idempotent: true };
  }
  if (Number(order.status) !== orderState.STATUS.AFTER_SALE && !autoCancelled) {
    throw bizError(40904, '订单不在售后状态，不能完成退款');
  }
  const row = findRefund(ctx.d, order.refund.refundNo) || ensureRefundTransaction(ctx.d, order, order.refund.reason);
  const settledRows = require('./farmerIncome').settledRowsForOrder(ctx.d, order.orderNo);
  const auditorId = Number(input.operatorId || order.refund.auditorId || 0);
  const auditAt = order.refund.auditAt || textNow();
  if (!autoCancelled) {
    orderState.transition(ctx, order, orderState.STATUS.REFUNDED, {
      triggerEnd: input.triggerEnd || 'REFUND_NOTIFY',
      operatorId: auditorId,
      bizSeq: order.refund.refundNo,
      remark: '退款成功',
    });
  }
  order.afterSaleResult = '审核通过';
  const invalidCount = require('./distribute').invalidateByOrder(ctx, order.orderNo);
  if (invalidCount) {
    require('./adminRules').pushAdminMessage(
      ctx.d, 'fund', '分销佣金已置失效',
      '订单 ' + order.orderNo + ' 退款，其 ' + invalidCount + ' 条分销佣金已置失效', '/commission',
      'refund-commission:' + order.orderNo
    );
  }
  const revoke = require('./loveValue').revokeByOrder(ctx.d, order.orderNo);
  if (revoke.count) {
    require('./adminRules').pushAdminMessage(
      ctx.d, 'fund', '爱心值已回收',
      '订单 ' + order.orderNo + ' 退款：收回 ' + revoke.count + ' 笔共 ' + revoke.amount + ' 爱心值',
      '/fund/love',
      'refund-love:' + order.orderNo
    );
  }
  /*
   * 用户已把爱心值花掉 → 余额被扣成负数。账要真，不做截断；
   * 但这是资损风险，必须第一时间让超管看到：停止其继续消费，运营登记追偿。
   */
  if (revoke.overdraft && revoke.overdraft.length) {
    require('./adminRules').pushAdminMessage(
      ctx.d, 'fund', '【超管必读】退款回收导致爱心值透支',
      '订单 ' + order.orderNo + ' 退款回收后，用户 #' + revoke.overdraft.join('、#') +
        ' 爱心值余额为负，已禁止继续消费/兑换；请到「爱心值流水」登记追偿或人工调整。',
      '/fund/love',
      'refund-love-overdraft:' + order.orderNo,
      { targetRole: 'SUPER_ADMIN' }
    );
  }
  const rev = require('./settlementEngine').reverse(ctx.d, order);
  if (rev.reversed) {
    require('./adminRules').pushAdminMessage(
      ctx.d, 'fund', '结算台账已回冲',
      '订单 ' + order.orderNo + ' 退款：' + rev.reason, '/fund/settlement-audit',
      'refund-settle:' + order.orderNo
    );
  }
  require('./settlementEngine').ensureRefundOut(ctx.d, order);
  const settledByFarmer = {};
  settledRows.forEach(function (row) {
    const fid = Number(row.farmerId || 0);
    if (!fid) return;
    settledByFarmer[fid] = (settledByFarmer[fid] || 0) + Number(row.incomeFen || 0);
  });
  Object.keys(settledByFarmer).forEach(function (key) {
    const farmerId = Number(key);
    const exists = (ctx.d.debts || []).some(function (x) {
      return String(x.orderNo) === String(order.orderNo) && Number(x.farmerId) === farmerId;
    });
    if (exists || !(settledByFarmer[key] > 0)) return;
    ctx.d.seq.debt = Number(ctx.d.seq.debt || 0) + 1;
    const item = (order.items || []).filter(function (it) {
      return Number(it.farmerId) === farmerId;
    })[0] || {};
    ctx.d.debts.unshift({
      id: ctx.d.seq.debt,
      farmerId: farmerId,
      farmerName: item.farmerName || '',
      orderNo: order.orderNo,
      refundNo: order.refund.refundNo,
      amountFen: settledByFarmer[key],
      status: 0,
      deductSettlementNo: '',
      createTime: textNow(),
    });
  });
  /*
   * 未发货取消由取消接口以 cancel 原因释放库存；退款完成阶段不再用
   * refund 原因释放，否则同一件商品会因两条不同幂等键被加回两次。
   */
  const rollbackTodo = !autoCancelled && !order.shipTime
    ? require('./stockRollback').plan(ctx.d, order.orderNo, order.items, 'refund')
    : [];
  if (rollbackTodo.length) {
    await require('./store').releaseStock(rollbackTodo, { orderNo: order.orderNo, reason: 'refund' });
  }
  order.refund.status = REFUND_STATUS.REFUNDED;
  order.refund.finishTime = textNow();
  order.refund.refundedAt = textNow();
  order.refund.auditorId = auditorId;
  order.refund.auditAt = auditAt;
  order.refund.channelRefundNo = String(input.channelRefundNo || row.channelRefundId || '');
  order.paymentStatus = PAYMENT_STATUS.REFUNDED;
  row.channelRefundId = order.refund.channelRefundNo;
  row.successTime = now();
  row.notifyEventId = String(input.eventId || '');
  pushRefundState(row, REFUND_STATUS.REFUNDED, '渠道退款成功');
  recordEvent(ctx, {
    eventId: input.eventId,
    provider: input.provider || 'mock',
    eventType: 'refund.success',
    orderNo: order.orderNo,
    transactionId: order.transactionId,
    amountFen: order.refund.amount,
    payload: input.payload || null,
    message: 'refunded',
  });
  // 抵扣爱心值随订单退款一并退回；credit() 按 (userId,type,refNo) 幂等。
  orderDeduction.refund(ctx.d, order);
  require('./sweep').pushMessage(
    ctx.d, order.userId, 'order', '退款已完成',
    '订单 ' + order.orderNo + ' 已原路退款 ¥' + (Number(order.refund.amount || 0) / 100).toFixed(2) + '。',
    { noticeKey: 'refund-done:' + (order.refund && order.refund.refundNo || order.orderNo) }
  );
  return { refund: refundView(order.refund), idempotent: false };
}

function rejectRefund(ctx, admin, order, reason, options) {
  const opts = options || {};
  if (Number(order.status) !== orderState.STATUS.AFTER_SALE) {
    throw bizError(40904, '订单不在售后状态，请刷新');
  }
  const back = Number(order.statusBeforeRefund);
  orderState.transition(ctx, order, back < 0 ? orderState.STATUS.DONE : back, {
    triggerEnd: opts.triggerEnd || 'OPS',
    operatorId: Number(admin.adminId || admin.id || 0),
    bizSeq: order.refund ? order.refund.refundNo : '',
    remark: opts.remark || '运营驳回售后申请',
  });
  order.afterSaleResult = '驳回';
  if (order.refund) {
    order.refund.status = REFUND_STATUS.REJECTED;
    order.refund.auditorId = Number(admin.adminId || admin.id || 0);
    order.refund.auditAt = textNow();
    order.refund.rejectReason = String(reason || '');
    const row = findRefund(ctx.d, order.refund.refundNo);
    if (row) pushRefundState(row, REFUND_STATUS.REJECTED, order.refund.rejectReason);
  }
  require('./sweep').pushMessage(
    ctx.d, order.userId, 'order', '售后已驳回',
    '订单 ' + order.orderNo + ' 的售后申请未通过' +
      (order.refund && order.refund.rejectReason ? '：' + order.refund.rejectReason : '。'),
    { noticeKey: 'refund-rejected:' + (order.refund && order.refund.refundNo || order.orderNo) }
  );
  return order;
}

/**
 * 该退款单已经「失败」过几次。
 * 口径必须与 retryFailedRefund 的 attempts 一致：stateHistory 里 status=failed 的条数。
 */
function failedTimesOf(row) {
  return ((row && row.stateHistory) || []).filter(function (s) {
    return s && s.status === REFUND_STATE[REFUND_STATUS.FAILED];
  }).length;
}

const EVENT_ID_MAX = 64; // 与 schema.sql 的 VARCHAR(64) 保持一致

/**
 * 「退款失败」事件的幂等键加尝试序号（2026-11-24 终审 P1-1）。
 *
 * 为什么必须带序号：同一退款单会被反复「重试 → 再失败」，
 * 而运营查单给的 eventId 只由 (outRefundNo, 渠道状态) 决定，与第几次尝试无关。
 * 不带序号时第二次失败必然撞主键：
 *   claimEvent 抛 duplicate → commitOnce 整事务回滚 → app.js 返回 200 + {duplicate:true}，
 *   本地退款单却停在 approved / refunding ——
 *   既不是 failed（没资格重试）、也不是 refunded（钱也没退），退款单就此死锁，
 *   而且接口还回 200，运营看不出问题。
 *
 * 加上序号后语义清晰为「渠道事实 + 该退款单第几次失败」：
 *   - 同一尝试被重复查询/重复通知 → 先被 failRefund 的终态短路拦掉（不会走到这里）；
 *   - 重试后的新失败 → 序号自增，各自有独立主键。
 */
function attemptEventId(base, attemptNo) {
  const id = String(base || '').trim();
  if (!id) return id;
  const suffix = '-R' + attemptNo;
  if (id.length + suffix.length <= EVENT_ID_MAX) return id + suffix;
  // 超长时截断主体、保留序号：宁可牺牲前缀辨识度，也不能让主键变成非唯一
  return id.slice(0, EVENT_ID_MAX - suffix.length) + suffix;
}

function failRefund(ctx, order, input) {
  if (!order || !order.refund) return null;
  const row = findRefund(ctx.d, order.refund.refundNo);
  if (!row) return null;
  const reason = String((input && input.reason) || '渠道退款失败').slice(0, 128);
  // 必须在 pushRefundState 之前算：那一步会把本次失败也记进 stateHistory
  const eventId = attemptEventId(input && input.eventId, failedTimesOf(row) + 1);
  /*
   * 终态短路（2026-11-24）：已经是 FAILED 且原因相同 → 这次是重复查询/重复回调。
   *
   * 必须在这里返回，不能靠事件幂等兜底：否则 claimEvent 判重会抛 duplicate，
   * 整事务回滚后 app.js 把响应换成 {duplicate:true}，
   * 于是 admin「退款查单」接口的 refundStatus / localStatus 等字段全丢、还不报错。
   * 原因不同（ABNORMAL → CLOSED）时继续往下走：eventId 里带渠道状态，不会撞主键。
   */
  if (Number(order.refund.status) === REFUND_STATUS.FAILED &&
      String(order.refund.failReason || '') === reason) {
    return refundView(order.refund);
  }
  order.refund.status = REFUND_STATUS.FAILED;
  order.paymentStatus = PAYMENT_STATUS.PAID;
  order.refund.failReason = reason;
  pushRefundState(row, REFUND_STATUS.FAILED, order.refund.failReason);
  row.notifyEventId = eventId; // 指向本条失败对应的幂等事件行（带尝试序号）
  recordEvent(ctx, {
    eventId: eventId,
    provider: (input && input.provider) || 'wechat',
    eventType: 'refund.failed',
    orderNo: order.orderNo,
    transactionId: order.transactionId,
    amountFen: order.refund.amount,
    payload: (input && input.payload) || null,
    message: order.refund.failReason,
  });
  require('./sweep').pushMessage(
    ctx.d, order.userId, 'order', '退款失败',
    '订单 ' + order.orderNo + ' 的渠道退款失败：' + order.refund.failReason + '，请联系客服处理。',
    { noticeKey: 'refund-failed:' + (order.refund && order.refund.refundNo || order.orderNo) }
  );
  require('./adminRules').pushAdminMessage(
    ctx.d, 'order', '退款失败',
    '订单 ' + order.orderNo + ' 渠道退款失败：' + order.refund.failReason + '，请人工处理',
    '/order?status=refund',
    'refund-fail:' + order.orderNo + ':' + order.refund.refundNo
  );
  return refundView(order.refund);
}

async function approveAndProcessRefund(ctx, admin, order, options) {
  const opts = options || {};
  const row = approveRefund(ctx, admin, order, opts);
  order.paymentStatus = PAYMENT_STATUS.REFUNDING;
  return submitApprovedRefund(ctx, order, row, {
    triggerEnd: opts.triggerEnd || 'OPS',
    operatorId: Number(admin.adminId || admin.id || 0),
  });
}

/**
 * 退款失败重试（2026-11-13 资金对账审查 P0-1）：
 * 渠道退款失败（REFUND_STATUS.FAILED）此前没有任何重试入口，退款单悬死。
 * 重试把退款单重置为「审核通过」并重新提交渠道：
 *   - outRefundNo 保持不变，微信渠道侧按退款单号幂等，不会重复退钱；
 *   - mock 环境立即闭环，eventId 使用重试序号避免撞上首次提交的幂等键；
 *   - stateHistory 追加「运营重试退款」，保留完整操作轨迹。
 */
async function retryFailedRefund(ctx, admin, order, options) {
  const opts = options || {};
  if (!order.refund) throw bizError(40904, '该订单没有退款单');
  const row = findRefund(ctx.d, order.refund.refundNo);
  if (!row) throw bizError(40401, '退款流水不存在');
  if (Number(order.refund.status) !== REFUND_STATUS.FAILED) {
    throw bizError(40904, '仅退款失败的订单可重试退款，请刷新');
  }
  const autoCancelled = Number(order.status) === orderState.STATUS.CLOSED && order.refund.auto;
  if (!autoCancelled && Number(order.status) !== orderState.STATUS.AFTER_SALE) {
    throw bizError(40904, '订单状态已变更，请刷新');
  }
  const attempts = failedTimesOf(row);
  order.refund.status = REFUND_STATUS.APPROVED;
  order.refund.failReason = '';
  order.refund.auditorId = Number(admin.adminId || admin.id || 0);
  order.refund.auditAt = textNow();
  order.paymentStatus = PAYMENT_STATUS.REFUNDING;
  pushRefundState(row, REFUND_STATUS.APPROVED, '运营重试退款（第 ' + (attempts + 1) + ' 次提交）');
  require('./sweep').pushMessage(
    ctx.d, order.userId, 'order', '退款重试已发起',
    '订单 ' + order.orderNo + ' 的退款已重新提交，到账后我们会再次通知你。',
    { noticeKey: 'refund-retry:' + order.refund.refundNo + ':' + (attempts + 1) }
  );
  return submitApprovedRefund(ctx, order, row, {
    triggerEnd: opts.triggerEnd || 'OPS',
    operatorId: Number(admin.adminId || admin.id || 0),
    retryEventId: 'MOCK-REFUND-' + row.refundNo + '-R' + (attempts + 1),
  });
}

function closePendingPayment(d, order) {
  return markPaymentClosed(d, order);
}

/**
 * 本地账务对账。外部微信账单下载在拿到商户凭证后由运维任务接入；
 * 这里先保证「订单 ↔ 支付流水 ↔ 退款流水 ↔ 商家结算」四者能逐单发现断裂。
 */
function reconcileLocal(d) {
  const issues = [];
  const add = function (code, severity, orderNo, message) {
    issues.push({
      code: code,
      severity: severity,
      orderNo: String(orderNo || ''),
      message: message,
    });
  };
  const orders = {};
  (d.orders || []).forEach(function (o) { orders[String(o.orderNo)] = o; });
  const paymentsByOrder = {};
  const transactionIds = {};
  rowsOf(d, 'paymentTransactions').forEach(function (tx) {
    const no = String(tx.orderNo || '');
    (paymentsByOrder[no] = paymentsByOrder[no] || []).push(tx);
    const transactionId = String(tx.transactionId || '');
    if (tx.status === PAYMENT_STATUS.PAID && transactionId) {
      if (transactionIds[transactionId]) {
        add('duplicate_transaction_id', 'critical', no,
          '支付交易号 ' + transactionId + ' 被多个订单或多次支付尝试复用');
      }
      transactionIds[transactionId] = true;
    }
  });

  Object.keys(orders).forEach(function (no) {
    const order = orders[no];
    const payments = paymentsByOrder[no] || [];
    const paid = payments.filter(function (p) { return p.status === PAYMENT_STATUS.PAID; });
    if (paid.length > 1) {
      add('multiple_paid_attempts', 'critical', no, '同一订单存在多笔成功支付流水');
    }
    const status = String(order.paymentStatus || '');
    if ((status === PAYMENT_STATUS.PAID || status === PAYMENT_STATUS.REFUNDING ||
        status === PAYMENT_STATUS.REFUNDED) && !paid.length) {
      add('paid_without_transaction', 'critical', no, '订单标记已支付，但找不到成功支付流水');
    }
    paid.forEach(function (tx) {
      if (Number(tx.amountFen || 0) !== Number(order.payAmount || 0)) {
        add('payment_amount_mismatch', 'critical', no,
          '支付流水 ' + tx.outTradeNo + ' 金额 ' + tx.amountFen +
          ' 分与订单实付 ' + order.payAmount + ' 分不一致');
      }
    });
    if (Number(order.status) === orderState.STATUS.REFUNDED && !order.refund) {
      add('refunded_without_refund', 'critical', no, '订单已退款但缺少退款申请记录');
    }
    if (Number(order.status) === orderState.STATUS.CLOSED && order.refund &&
        Number(order.refund.status) === REFUND_STATUS.APPROVED) {
      add('cancelled_refund_not_submitted', 'high', no, '订单已取消，退款仍停留在审核通过');
    }
  });

  const refunds = rowsOf(d, 'refundTransactions');
  refunds.forEach(function (refund) {
    const order = orders[String(refund.orderNo)];
    if (!order) {
      add('refund_without_order', 'critical', refund.orderNo, '退款流水找不到关联订单');
      return;
    }
    if (Number(refund.amountFen || 0) !== Number(order.refund && order.refund.amount || 0)) {
      add('refund_amount_mismatch', 'critical', refund.orderNo,
        '退款流水金额与订单退款金额不一致');
    }
    if (refund.status === 'refunded' &&
        Number(order.status) !== orderState.STATUS.REFUNDED &&
        !(Number(order.status) === orderState.STATUS.CLOSED && order.refund && order.refund.auto)) {
      add('refund_done_order_open', 'critical', refund.orderNo,
        '渠道退款已完成，但订单状态仍未进入已退款/已取消');
    }
  });

  (d.merchantSettlements || []).forEach(function (row) {
    if ((row.sourceType || 'income') !== 'income') return;
    const order = orders[String(row.orderNo)];
    if (!order) {
      add('settlement_without_order', 'high', row.orderNo,
        '商家结算单 ' + row.settlementNo + ' 找不到关联订单');
      return;
    }
    if (Number(row.status || 0) >= 1 && Number(order.status) !== orderState.STATUS.DONE) {
      add('settlement_order_not_done', 'critical', row.orderNo,
        '商家结算单已确认/打款，但订单不在已完成状态');
    }
  });

  const critical = issues.filter(function (x) { return x.severity === 'critical'; }).length;
  const high = issues.filter(function (x) { return x.severity === 'high'; }).length;
  return {
    checkedAt: now(),
    balanced: issues.length === 0,
    paymentCount: rowsOf(d, 'paymentTransactions').length,
    refundCount: refunds.length,
    merchantSettlementCount: (d.merchantSettlements || []).length,
    issueCount: issues.length,
    criticalCount: critical,
    highCount: high,
    issues: issues,
  };
}

module.exports = {
  PAYMENT_STATUS,
  REFUND_STATUS,
  REFUND_STATUS_TEXT,
  paymentMode,
  createPaymentAttempt,
  completePayment,
  mockPay,
  cancelPaidOrder,
  markPaymentClosed,
  closePendingPayment,
  requestRefund,
  ensureRefundTransaction,
  approveRefund,
  beginChannelRefund,
  completeRefund,
  rejectRefund,
  failRefund,
  retryFailedRefund,
  approveAndProcessRefund,
  findPayment,
  findOrderPayment,
  findPaidPayment,
  findRefund,
  findRefundByOutRefundNo,
  paymentView,
  refundView,
  reconcileLocal,
};
