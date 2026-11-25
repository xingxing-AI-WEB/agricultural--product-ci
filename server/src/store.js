/**
 * 存储门面：按 DB_DRIVER 选择驱动
 *
 *   DB_DRIVER=mysql（默认）→ MySQL 8 直连查库，见 drivers/mysqlStore.js
 *   DB_DRIVER=json         → 单文件 JSON，见 drivers/jsonStore.js（离线演示 / 自动化测试）
 *
 * 统一语义（两个驱动一致）：
 *   readScope()  取一份「请求级数据快照」，业务代码用 store.load() 访问它
 *   commit()     把本次请求的改动写回（MySQL 只写脏实体；JSON 整份落盘）
 *   runInScope() 便捷封装：取快照 → 执行 → 提交（供定时任务 / 脚本使用）
 *   init/reset/describe/close
 *
 * 关键点：**没有进程级长期内存镜像**，任意多实例共享同一数据库即可保持一致。
 */

const config = require('./config');
const driver = config.driver === 'json'
  ? require('./drivers/jsonStore')
  : require('./drivers/mysqlStore');

function init() {
  return typeof driver.init === 'function' ? driver.init() : Promise.resolve(true);
}

/** 兼容旧调用点：写回由作用域提交负责，这里保留空实现 */
function save() {
  return Promise.resolve();
}

function saveNow() {
  return Promise.resolve();
}

function flush() {
  return Promise.resolve();
}

module.exports = {
  load: driver.load,
  readScope: driver.readScope,
  runInScope: driver.runInScope,
  /**
   * 请求串行锁（仅 JSON 驱动提供）：JSON 整份文件提交无法承受并发交错，
   * HTTP 层用它把请求串起来；MySQL 返回空实现。
   */
  acquireRequestLock: driver.acquireRequestLock || function () {
    return Promise.resolve(function () {});
  },
  /** 驱动级原子 SQL（仅 MySQL 有效）：用于并发抢占这类「读-判-写」必须原子的场景 */
  query: driver.query,
  /** MySQL 连接池：资金锁等需要独立连接的长事务场景使用；JSON 下方为 undefined */
  getPool: driver.getPool,
  init,
  reset: driver.reset,
  describe: driver.describe,
  close: driver.close,
  cacheStats: driver.cacheStats,
  save,
  saveNow,
  flush,
  /** 审计类大表的驱动级查询（MySQL 走 SQL，JSON 走内存） */
  listOperationLogs: driver.listOperationLogs,
  listMaterialLogs: driver.listMaterialLogs,
  /** 支付/退款回调事件（tier=none，已不在快照里，只能走这里读） */
  listNotifyEvents: driver.listNotifyEvents,
  /** 订单状态流水（tier=window，窗口外的历史只能走这里读） */
  listOrderStatusLogs: driver.listOrderStatusLogs,
  /**
   * 平台可提现余额聚合（MySQL 走 SQL，JSON 走内存）。
   * 只用于展示/报表；资金审计必须用 fundAudit.balanceMetrics(d)（与快照同源）。
   */
  ledgerMetrics: driver.ledgerMetrics,
  countMerchantViewsToday: driver.countMerchantViewsToday,
  listUserTrackEvents: driver.listUserTrackEvents,
  counts: driver.counts,
  claimStock: driver.claimStock,
  releaseStock: driver.releaseStock,
  recordLoginFailure: driver.recordLoginFailure,
  clearLoginFailure: driver.clearLoginFailure,
  setAdminPassword: driver.setAdminPassword,
  driverName: config.driver,
  config,
};
