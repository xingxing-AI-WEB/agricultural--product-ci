/**
 * 请求作用域（AsyncLocalStorage）
 *
 * 去掉进程内长期内存镜像后，`store.load()` 不再返回「进程唯一的一份数据」，
 * 而是返回**当前请求/任务作用域内的数据快照**。业务代码（rules / routes / sweep）
 * 仍然照旧调用 `store.load().goods`，无需感知异步与数据库。
 */

const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();

/** 在指定快照上下文中执行 fn（同步或异步） */
function run(data, fn) {
  return als.run(data, fn);
}

/** 当前作用域的数据快照；不在作用域内返回 null */
function current() {
  return als.getStore() || null;
}

module.exports = { run, current };
