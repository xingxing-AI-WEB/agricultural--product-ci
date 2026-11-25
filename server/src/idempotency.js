/**
 * 支付/退款回调的幂等守卫（spec-arch-optimization v1.3 §6.1）
 *
 * 铁律：**绝不自己取连接**。
 * claimEvent 收到的 tx 由 store 的事务内钩子传入（{ kind:'mysql', conn }），
 * 因此这条 INSERT 与订单状态、资金台账在**同一个事务**里。
 *
 * 为什么不能用独立连接（直觉做法，会出事）：
 *   入口先 INSERT 成功 → 业务校验失败（如金额不符 40921）或进程崩溃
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
  'INSERT INTO `payment_notify_events` ' +
  '(`event_id`,`provider`,`event_type`,`order_no`,`transaction_id`,`amount_fen`,' +
  '`payload`,`status`,`message`,`create_time`,`process_time`) ' +
  'VALUES (?,?,?,?,?,?,?,?,?,?,?)';

/**
 * 只有主键冲突（errno 1062）才算「重复」。
 *
 * 为什么不再用 INSERT IGNORE + affectedRows：
 *   IGNORE 会把「event_id 超长被截断」「NOT NULL 违约」「枚举值非法」等
 *   一律降级成 warning，affectedRows 变 0 —— 于是被误判成 duplicate，
 *   整事务回滚、接口回 200 {duplicate:true}，真正的数据错误被彻底吞掉。
 *   显式 INSERT 让这些错误照常抛出（500 + 日志），判重只认 1062。
 */
function isDuplicateKeyError(e) {
  if (!e) return false;
  if (e.errno === 1062) return true;
  return e.code === 'ER_DUP_ENTRY' || e.code === 'SQLITE_CONSTRAINT_PRIMARYKEY';
}

/**
 * 登记一条回调事件。已存在则抛 duplicateError（调用方不要吞掉，必须让它冒泡到事务边界）。
 *
 * @param {{kind:string, conn?:object, data?:object}} tx 事务句柄（mysql 有 conn，json 有 data）
 * @param {object} ev 事件（eventId / provider / eventType / orderNo / transactionId / amountFen / payload / status / message / createTime / processTime）
 */
async function claimEvent(tx, ev) {
  if (tx && tx.kind === 'mysql') {
    let res;
    try {
      [res] = await tx.conn.query(INSERT_EVENT_SQL, [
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
    } catch (e) {
      if (isDuplicateKeyError(e)) throw duplicateError(ev.eventId);
      throw e; // 超长/约束/连接错误必须原样上抛，不能伪装成重复
    }
    if (!res) throw new Error('登记回调事件失败：无返回结果');
    return { duplicate: false };
  }

  /*
   * JSON 驱动（本地联调/自动化测试）：快照含全量集合，等价判重。
   *
   * 原来写成 `(tx && tx.data && (...)) || []`：tx.data 缺失时 rows 是个**临时数组**，
   * push 完即丢 —— 事件静默不登记、判重永久失效，且一声不响（P2-3，2026-11-25）。
   * 这类「一旦前提不成立就静默失效」的写法不能留：宁可在这里抛错，
   * 也不要让「重复回调被当成新事件」在无人察觉的情况下发生。
   */
  if (!tx || !tx.data) {
    throw new Error('claimEvent(json) 缺少事务数据快照：判重依赖快照内的 paymentNotifyEvents');
  }
  const data = tx.data;
  if (!Array.isArray(data.paymentNotifyEvents)) data.paymentNotifyEvents = [];
  const rows = data.paymentNotifyEvents;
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
