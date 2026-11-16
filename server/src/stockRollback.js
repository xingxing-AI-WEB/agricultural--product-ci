/**
 * 库存回滚流水（跨端一致性：取消 / 退款必须能自证库存还回来了）
 *
 * 背景：改造前取消与退款只调 store.releaseStock() 加库存，不留痕。
 *       一旦重复回调（支付/退款回调重试）或并发取消，同一笔单会回滚两次，
 *       库存虚高 → 超卖，而数据库里没有任何证据能说明是哪一单多还的。
 * 这里在**同一事务**里落一行流水，并给 (order_no, goods_id, sku_id, reason)
 * 建唯一键：重复回滚第二次直接被唯一键挡掉（幂等由数据库保证，不靠应用层判断）。
 */

const util = require('./util');

function logsOf(d) {
  if (!d.stockRollbackLogs) d.stockRollbackLogs = [];
  return d.stockRollbackLogs;
}

function nextId(d) {
  let max = 0;
  logsOf(d).forEach(function (r) { max = Math.max(max, Number(r.id) || 0); });
  d.seq = d.seq || {};
  d.seq.stockRollbackLog = Math.max(Number(d.seq.stockRollbackLog || 0), max) + 1;
  return d.seq.stockRollbackLog;
}

/** 该单该原因是否已回滚过（幂等：重复回调不再加库存） */
function done(d, orderNo, goodsId, skuId, reason) {
  return logsOf(d).some(function (r) {
    return String(r.orderNo) === String(orderNo) &&
      String(r.goodsId) === String(goodsId) &&
      String(r.skuId) === String(skuId) &&
      r.reason === reason;
  });
}

/**
 * 记一行回滚流水（只记流水，真正加库存由 store.releaseStock 原子执行）
 * @returns {boolean} true 记上了（调用方据此决定是否真正加库存）；false 已存在，跳过
 */
function append(d, row) {
  const orderNo = row.orderNo;
  const goodsId = Number(row.goodsId || 0);
  const skuId = Number(row.skuId || 0);
  const reason = row.reason || 'cancel';
  if (done(d, orderNo, goodsId, skuId, reason)) return false;
  logsOf(d).push({
    id: nextId(d),
    orderNo: orderNo,
    goodsId: goodsId,
    skuId: skuId,
    qty: Number(row.qty || 0),
    reason: reason,
    createdAt: row.createdAt || util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  });
  return true;
}

/**
 * 按订单明细批量记录，返回**本次真正需要加库存**的明细行（已去重）
 *
 * @param d        数据快照
 * @param orderNo  订单号
 * @param items    订单明细 [{ goodsId, skuId, qty }]
 * @param reason   cancel（主动取消）/ timeout（超时取消）/ refund（退款已退）
 * @param opts     { persist:false } 只算待回滚明细，不往快照里写流水
 *                 —— MySQL 的 sweep 必须这样用：流水由 releaseStock 在同一事务里
 *                 INSERT IGNORE 写入；若先随快照提交，releaseStock 会把它当成
 *                 「已回滚过」而跳过加库存（2026-11-16 超时释放库存回归）。
 * @returns {Array} 需要执行 releaseStock 的明细
 */
function plan(d, orderNo, items, reason, opts) {
  const persist = !opts || opts.persist !== false;
  const todo = [];
  (items || []).forEach(function (it) {
    const qty = Number(it.qty || 0);
    if (qty <= 0) return;
    if (persist) {
      if (append(d, {
        orderNo: orderNo, goodsId: it.goodsId, skuId: it.skuId, qty: qty, reason: reason,
      })) {
        todo.push({ goodsId: it.goodsId, skuId: it.skuId, qty: qty });
      }
      return;
    }
    if (done(d, orderNo, it.goodsId, it.skuId, reason)) return;
    todo.push({ goodsId: it.goodsId, skuId: it.skuId, qty: qty });
  });
  return todo;
}

module.exports = { logsOf: logsOf, append: append, plan: plan, done: done };
