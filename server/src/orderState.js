/**
 * 订单状态机（跨端数据一致性的核心约束）
 *
 * 背景：改造前各处直接 `o.status = 6` 赋值，无合法性校验、无状态流水、
 *       无并发保护，导致「运营已退款但小程序仍显示待发货」这类跨端不一致
 *       以及并发下状态互覆写。所有状态变更必须走本模块。
 *
 * 状态机：0 待付款 / 1 待发货 / 2 待收货 / 3 已完成 / 4 已取消 / 5 售后中 / 6 已退款
 *
 * 三条硬约束：
 *   1. 只允许在 TRANSITIONS 白名单内迁移，终态（4 已取消 / 6 已退款）不可再变更
 *   2. 每次变更写 order_status_log，且 version 自增（乐观锁）
 *   3. 进入售后（5）时定格 status_before_refund，驳回/退款失败只能回退到该快照
 */

const { bizError } = require('./http');

const STATUS = {
  WAIT_PAY: 0,
  WAIT_SHIP: 1,
  WAIT_RECEIVE: 2,
  DONE: 3,
  CLOSED: 4,
  AFTER_SALE: 5,
  REFUNDED: 6,
};

const STATUS_TEXT = {
  0: '待付款', 1: '待发货', 2: '待收货', 3: '已完成', 4: '已取消', 5: '售后中', 6: '已退款',
};

/** 终态：不可再变更 */
const TERMINAL = [STATUS.CLOSED, STATUS.REFUNDED];

/** 合法迁移白名单 */
const TRANSITIONS = [
  [0, 1], [0, 4],
  [1, 2], [1, 4], [1, 5],
  [2, 3], [2, 5],
  [3, 5],
  [5, 6],
  // 驳回 / 渠道退款失败：回退到进入售后前的状态（由 statusBeforeRefund 校验）
  [5, 1], [5, 2], [5, 3],
];

const TRANSITION_TEXT = {
  '0>1': '支付成功', '0>4': '超时未付或主动取消',
  '1>2': '商家发货', '1>4': '未发货取消', '1>5': '发货前申请仅退款',
  '2>3': '确认收货', '2>5': '待收货申请仅退款',
  '3>5': '已完成申请仅退款',
  '5>6': '运营审核通过并退款成功',
  '5>1': '售后回退', '5>2': '售后回退', '5>3': '售后回退',
};

function text(status) {
  return STATUS_TEXT[status] || String(status);
}

function key(from, to) {
  return from + '>' + to;
}

function isTerminal(status) {
  return TERMINAL.indexOf(Number(status)) > -1;
}

function canTransition(from, to) {
  const f = Number(from);
  const t = Number(to);
  for (let i = 0; i < TRANSITIONS.length; i++) {
    if (TRANSITIONS[i][0] === f && TRANSITIONS[i][1] === t) return true;
  }
  return false;
}

/** 状态流水集合（可能未初始化：MySQL 空库首次启动 / JSON 备用驱动） */
function logsOf(d) {
  if (!d.orderStatusLogs) d.orderStatusLogs = [];
  return d.orderStatusLogs;
}

function nextLogId(d) {
  d.seq = d.seq || {};
  /*
   * 真源是 d.seq.orderStatusLog（sequences 表持久化），不是内存历史 max。
   * 2026-11-24：快照分级后 order_status_log 会按 id 窗口只载入最近 N 行，
   * 内存 max 会回退到窗口起点，从而生成已被占用的主键（ER_DUP_ENTRY 或覆盖旧流水）。
   * 内存 max 仍保留作兜底：万一 sequences 被迁移脚本重置，也不会撞已有行。
   */
  const seq = Number(d.seq.orderStatusLog || 0);
  let max = 0;
  logsOf(d).forEach(function (r) { max = Math.max(max, Number(r.id) || 0); });
  d.seq.orderStatusLog = Math.max(seq, max) + 1;
  return d.seq.orderStatusLog;
}

/** 写一条状态流水 */
function appendLog(d, row) {
  const rec = {
    id: nextLogId(d),
    orderNo: row.orderNo,
    fromStatus: Number(row.fromStatus),
    toStatus: Number(row.toStatus),
    triggerEnd: row.triggerEnd || '',      // MP 小程序 / MERCHANT 商家端 / OPS 运营端 / SYSTEM
    operatorId: Number(row.operatorId || 0),
    bizSeq: row.bizSeq || '',              // 关联支付/退款单号
    remark: row.remark || '',
    createdAt: row.createdAt || require('./util').formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  };
  logsOf(d).push(rec);
  return rec;
}

/**
 * 执行状态迁移。所有路由必须经由本函数改订单状态。
 *
 * @param ctx      请求上下文（提供 ctx.d 数据快照）
 * @param order    订单实体
 * @param toStatus 目标状态
 * @param opts     { triggerEnd, operatorId, bizSeq, remark }
 * @returns 订单实体
 */
function transition(ctx, order, toStatus, opts) {
  const o = opts || {};
  const from = Number(order.status);
  const to = Number(toStatus);

  if (from === to) return order;                       // 幂等：重复提交不写流水

  if (isTerminal(from)) {
    throw bizError(40902, '订单已处于终态（' + text(from) + '），不可再变更为' + text(to));
  }
  if (!canTransition(from, to)) {
    throw bizError(40902, '非法状态流转：' + text(from) + ' → ' + text(to));
  }
  // 驳回 / 退款失败：只能回退到进入售后那一刻定格的快照
  if (from === STATUS.AFTER_SALE && to !== STATUS.REFUNDED) {
    const snapshot = Number(order.statusBeforeRefund);
    if (snapshot !== to) {
      throw bizError(40902, '售后回退只能回到退款前状态（' + text(snapshot) + '），不能到' + text(to));
    }
  }

  // 进入售后：定格退款前状态，供驳回/退款失败回退使用
  if (to === STATUS.AFTER_SALE) order.statusBeforeRefund = from;

  order.status = to;
  order.version = Number(order.version || 0) + 1;

  appendLog(ctx.d, {
    orderNo: order.orderNo,
    fromStatus: from,
    toStatus: to,
    triggerEnd: o.triggerEnd || 'SYSTEM',
    operatorId: o.operatorId || 0,
    bizSeq: o.bizSeq || '',
    remark: o.remark || TRANSITION_TEXT[key(from, to)] || '',
  });

  /*
   * 农户收益账单：确认收货（DONE）即落“待结算”行，金额取结算快照的
   * supplierFen；分账完成时由 settlementEngine 置“已结算”。
   * 懒加载避免 orderState ↔ farmerIncome ↔ settlementSnapshot 的启动环。
   */
  if (to === STATUS.DONE) {
    require('./farmerIncome').ensureForOrder(ctx.d, order);
    /*
     * 公益时长：确认收货（DONE）即按商品实付自动发放（¥10 = 1 小时）。
     * 以订单号幂等，售后回退到 DONE 再确认也不会重复发放。
     */
    require('./loveValue').earnDurationForOrder(ctx.d, order);
  }
  if (to === STATUS.REFUNDED) {
    require('./farmerIncome').reverseForOrder(
      ctx.d,
      order.orderNo,
      order.refund && order.refund.refundNo
    );
    // 公益时长：退款冲回该单已发放的时长（未发放过则跳过，不会出现负余额）
    require('./loveValue').reverseDurationForOrder(ctx.d, order);
  }

  return order;
}

/** 新建订单时落「已创建」流水（from = -1） */
function logCreated(ctx, order, operatorId) {
  appendLog(ctx.d, {
    orderNo: order.orderNo,
    fromStatus: -1,
    toStatus: Number(order.status),
    triggerEnd: 'MP',
    operatorId: Number(operatorId || 0),
    remark: '订单创建',
  });
  return order;
}

module.exports = {
  STATUS: STATUS,
  STATUS_TEXT: STATUS_TEXT,
  TERMINAL: TERMINAL,
  TRANSITIONS: TRANSITIONS,
  text: text,
  isTerminal: isTerminal,
  canTransition: canTransition,
  appendLog: appendLog,
  transition: transition,
  logCreated: logCreated,
};
