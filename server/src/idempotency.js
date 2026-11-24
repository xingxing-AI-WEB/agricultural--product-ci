/**
 * 支付/退款回调的幂等守卫（spec-arch-optimization v1.3 §6.1）
 *
 * 铁律：**绝不自己取连接**。
 * claimEvent 收到的 tx 由 store 的事务内钩子传入（{ kind:'mysql', conn }），
 * 因此这条 INSERT IGNORE 与订单状态、资金台账在**同一个事务**里。
 *
 * 为什么不能用独立连接（直觉做法，会出事）：
 *   入口先 INSERT IGNORE 成功 → 业务校验失败（如金额不符 40921）或进程崩溃
 *   → 事件行已提交（status=processed）、订单却没入账；
 *   微信重试同 eventId → 被判 duplicate 直接 200 → 钱到了、单永远不付。
 *
 * 为什么不能复用 writeEntity：
 *   它走 INSERT ... ON DUPLICATE KEY UPDATE（mysqlStore.js writeEntity），
 *   重复会被静默覆盖而不是报重复 —— 判重直接失效。
 */

/** 判定为重复时抛这个错误：commitOnce 收到后整事务回滚，app.js 映射为 200 + {duplicate:true} */
function duplicateError(eventId) {
  const err = new Error('重复的支付通知：' + String(eventId || ''));
  err.duplicate = true;
  err.biz = true;
  err.code = 20000;
  return err;
}

const INSERT_EVENT_SQL =
  'INSERT IGNORE INTO `payment_notify_events` ' +
  '(`event_id`,`provider`,`event_type`,`order_no`,`transaction_id`,`amount_fen`,' +
  '`payload`,`status`,`message`,`create_time`,`process_time`) ' +
  'VALUES (?,?,?,?,?,?,?,?,?,?,?)';

/**
 * 登记一条回调事件。已存在则抛 duplicateError（调用方不要吞掉，必须让它冒泡到事务边界）。
 *
 * @param {{kind:string, conn?:object, data?:object}} tx 事务句柄（mysql 有 conn，json 有 data）
 * @param {object} ev 事件（eventId / provider / eventType / orderNo / transactionId / amountFen / payload / status / message / createTime / processTime）
 */
async function claimEvent(tx, ev) {
  if (tx && tx.kind === 'mysql') {
    const [res] = await tx.conn.query(INSERT_EVENT_SQL, [
      ev.eventId,
      ev.provider || 'mock',
      ev.eventType || 'payment.success',
      String(ev.orderNo || ''),
      String(ev.transactionId || ''),
      Number(ev.amountFen || 0),
      ev.payload ? JSON.stringify(ev.payload) : null,
      ev.status || 'processed',
      String(ev.message || '').slice(0, 255),
      Number(ev.createTime || Date.now()),
      Number(ev.processTime || Date.now()),
    ]);
    // affectedRows === 0 是权威判重依据：主键冲突被 IGNORE 掉
    if (!res || res.affectedRows === 0) throw duplicateError(ev.eventId);
    return { duplicate: false };
  }

  // JSON 驱动（本地联调/自动化测试）：快照含全量集合，等价判重
  const rows = (tx && tx.data && (tx.data.paymentNotifyEvents = tx.data.paymentNotifyEvents || [])) || [];
  if (rows.some(function (e) { return String(e.eventId) === String(ev.eventId); })) {
    throw duplicateError(ev.eventId);
  }
  rows.push({
    eventId: String(ev.eventId),
    provider: ev.provider || 'mock',
    eventType: ev.eventType || 'payment.success',
    orderNo: String(ev.orderNo || ''),
    transactionId: String(ev.transactionId || ''),
    amountFen: Number(ev.amountFen || 0),
    payload: ev.payload || null,
    status: ev.status || 'processed',
    message: String(ev.message || ''),
    createTime: Number(ev.createTime || Date.now()),
    processTime: Number(ev.processTime || Date.now()),
  });
  return { duplicate: false };
}

module.exports = { claimEvent, duplicateError };
