/**
 * 请求作用域（AsyncLocalStorage）
 *
 * 去掉进程内长期内存镜像后，`store.load()` 不再返回「进程唯一的一份数据」，
 * 而是返回**当前请求/任务作用域内的数据快照**。
 * 业务代码（rules / routes / sweep）仍然照旧调用 `store.load().goods`，
 * 无需感知异步与数据库。
 *
 * 第二条通道（handle）：携带 readScope() 返回的作用域句柄，
 * 让 payment.js 这类只拿到 `d` 的深层模块也能登记「事务内钩子」。
 * 为什么不用 ctx.scope：paymentWatch / 运维脚本通过 store.runInScope 进入作用域，
 * 它们构造的 ctx 里没有 scope 字段（src/paymentWatch.js:74 ctxFor）。
 *
 * 钩子契约（两个驱动都满足）：
 *   handle.inTransaction(fn)  同步登记；fn(tx) 在提交事务内执行，抛错即整体回滚。
 *   tx.kind === 'mysql' → tx.conn 是本次事务的连接（只能拿它查询，禁止另开连接）
 *   tx.kind === 'json'  → tx.data 是本次提交的快照（本地联调/自动化测试）
 *   fn 必须幂等：提交失败重试会重跑；且不得在 fn 内再登记钩子。
 */

const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
const handleStore = new AsyncLocalStorage();

/** 在指定快照上下文中执行 fn（同步或异步） */
function run(data, fn) {
  /*
   * 显式把句柄置空：否则嵌套 run 会继承外层 handle，
   * 出现「数据来自内层快照、钩子登记到外层事务」的双通道失步。
   */
  return als.run(data, function () {
    return handleStore.run(null, fn);
  });
}

/**
 * 在指定快照 + 作用域句柄上下文中执行 fn。
 * 两个驱动提供的 handle 都带 inTransaction；只有完全脱离作用域的直连调用才会拿不到。
 */
function runWith(data, handle, fn) {
  return als.run(data, function () {
    return handleStore.run(handle, fn);
  });
}

/** 当前作用域的数据快照；不在作用域内返回 null */
function current() {
  return als.getStore() || null;
}

/** 当前作用域句柄；不在作用域内或驱动未提供时返回 null */
function currentHandle() {
  return handleStore.getStore() || null;
}

module.exports = { run, runWith, current, currentHandle };
