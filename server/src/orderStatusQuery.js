/**
 * 订单状态流水查询：快照 ∪ 查库（2026-11-24，M3 窗口化配套）
 *
 * 为什么需要「并集」而不是二选一
 * ------------------------------
 * `order_status_log` 已降为 tier=window，快照只留最近 XZ_SNAPSHOT_WINDOW_ROWS 行。
 *
 *   只查快照 → 窗口外的老订单流水全空（用户可见的回归，spec §6.4 明确要避免）
 *   只查库   → 看不到本请求尚未提交的写入
 *              （商家审核退款 → ctx.save() → 立刻返回订单详情，
 *                这条流水还在内存里，DB 事务都没开）
 *
 * 所以两边都取、合并去重。
 *
 * 为什么不用 id 去重（关键，容易踩）
 * ----------------------------------
 * 内存里流水的 `id` 是 `orderState.nextLogId` 的**预分配值**；写回时
 * `orderStatusLogs.to()` 刻意不带 id，由 DB AUTO_INCREMENT 生成真实主键。
 * 并发下两个请求可能预分配到同一个 id，与 DB 实际主键错位：
 *   - 用 id 去重 → 两条不同记录被合并成一条，或同一条显示两次
 * 改用业务自然键 `statusLogKey()`：同一订单的同一次状态迁移，那六个字段必然相同。
 *
 * 排序用 createdAt 而非 id：两者跨快照/DB 的语义差异最小，且业务时间才是
 * 用户看到的顺序。
 */

/**
 * 单订单流水单次取库上限。
 * 200 对任何真实订单都够（一次完整正向+逆向流程不过十几条）；
 * 命中上限会打 WARN，见 statusLogsOf。
 */
const DB_LOG_LIMIT = 200;

/**
 * 流水的业务自然键（跨快照与 DB 一致，不依赖 id）。
 * 同一次状态迁移的这些字段必然相同；业务上不该出现两条完全相同的流水
 * （真出现就是重复写入的 bug，合并掉反而正确）。
 */
function statusLogKey(log) {
  return [
    String(log.orderNo || ''),
    Number(log.fromStatus),
    Number(log.toStatus),
    String(log.triggerEnd || ''),
    String(log.createdAt || ''),
    String(log.remark || ''),
  ].join('\u0001');
}

/** 转成对外视图字段（口径与改造前完全一致） */
function toView(log) {
  return {
    fromStatus: Number(log.fromStatus),
    toStatus: Number(log.toStatus),
    time: log.createdAt,
    remark: log.remark || '',
  };
}

/**
 * @param {object} ctx   请求上下文（只用到 ctx.d）
 * @param {string} orderNo 订单号
 * @returns {Promise<Array<{fromStatus:number,toStatus:number,time:string,remark:string}>>}
 */
async function statusLogsOf(ctx, orderNo) {
  const store = require('./store');   // 延迟 require：避免 store ↔ 本模块的循环依赖
  const logger = require('./logger');
  const no = String(orderNo || '');
  if (!no) return [];

  const merged = Object.create(null);
  const snapshotRows = ((ctx && ctx.d && ctx.d.orderStatusLogs) || []).filter(function (log) {
    return String(log.orderNo) === no;
  });
  snapshotRows.forEach(function (log) { merged[statusLogKey(log)] = log; });

  try {
    /*
     * P2-5（2026-11-25）：命中上限必须留痕。
     * 改造前读快照是**全量**返回，现在单订单最多 200 条，超出部分静默丢弃 ——
     * 正常订单远达不到，但逆向流程多、反复售后的订单可能累积很多条，
     * 静默截断会表现为「订单详情少了几条流水」，排查时根本想不到是 LIMIT。
     * 多取 1 条用于判断是否还有更多，只在命中上限时打一条 WARN（不刷日志）。
     */
    const dbRows = await store.listOrderStatusLogs({ orderNo: no, limit: DB_LOG_LIMIT + 1 });
    const truncated = dbRows.length > DB_LOG_LIMIT;
    dbRows.slice(0, DB_LOG_LIMIT).forEach(function (log) {
      const key = statusLogKey(log);
      // 快照优先：它含本请求未提交的写入，内容比库里新
      if (!merged[key]) merged[key] = log;
    });
    if (truncated) {
      logger.warn('订单状态流水超过单次查询上限，已截断', {
        orderNo: no,
        limit: DB_LOG_LIMIT,
        snapshotCount: snapshotRows.length,
      });
    }
  } catch (e) {
    /*
     * 查库失败不能让订单详情整页 500：快照里已有的部分照常返回。
     * 但必须留痕 —— 否则「老订单流水为空」会被误判成数据丢失，而不是查询降级。
     */
    logger.warn('订单状态流水查库失败，降级为快照结果', {
      orderNo: no,
      snapshotCount: snapshotRows.length,
      error: (e && e.message) || String(e),
    });
  }

  return Object.keys(merged)
    .map(function (k) { return merged[k]; })
    .sort(function (a, b) {
      const ta = String(a.createdAt || '');
      const tb = String(b.createdAt || '');
      if (ta !== tb) return ta < tb ? -1 : 1;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    })
    .map(toView);
}

module.exports = { statusLogsOf, statusLogKey };
