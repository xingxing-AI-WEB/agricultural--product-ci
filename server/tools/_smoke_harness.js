#!/usr/bin/env node
/**
 * 冒烟脚本的 MySQL 兜底（JSON 驱动下全部是空操作，行为不变）
 *
 * 为什么需要它
 * ------------
 * 31 个 `smoke_*.js` 原本硬编码 `DB_DRIVER='json'`，每个脚本一个 `%TEMP%` 独立目录，
 * 天然互不干扰。切到 MySQL 后共享同一个测试库，于是冒出两类在 JSON 下永远不会出现的问题：
 *
 *   1. **库污染**：前一个脚本留下的结算配置/店铺开关，让后一个脚本的「初始无配置」
 *      这类断言必红。实测 `smoke_settlement_realtime` 在共享库上 FAIL，重灌种子后
 *      单跑 9/9 全绿——失败原因是脏数据，不是代码。
 *   2. **进程挂死**：断言全部通过、结果打印完毕，但 mysql2 连接池没关，
 *      进程不退出，被 `timeout` 杀掉后看起来像「超时失败」。
 *      实测 `smoke_merchant_scope` 打印「✅ 全部通过（57 项）」却以 exit=124 结束。
 *
 * 用法
 * ----
 * ```js
 * // 脚本顶部：必须在 require('../src/config') / '../src/app' 之前
 * const harness = require('./_smoke_harness');
 * const USE_MYSQL = harness.applyDriver();
 * if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
 *
 * // service 起来之后、跑断言之前：MySQL 下重灌种子，保证从干净状态开始
 * await waitHealthy(15000);
 * await harness.prepare();
 *
 * // finally：关连接池，否则进程不退出
 * await harness.close();
 * ```
 *
 * 约定
 * ----
 * - 库名必须含 `_smoke`：`smoke_database_guard.js` 在 require 阶段就会拒绝非 `_smoke` 库的 reset。
 * - `prepare({ reset: false })` 留给需要沿用上一段数据的脚本；默认一律 reset。
 * - 文件名刻意用下划线开头：`gate_coverage.js` 用 `tools/smoke_*.js` 扫漏跑，
 *   叫 `smoke_harness.js` 会被误判成「没进门禁的冒烟脚本」。
 */

const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');

/**
 * 按 SMOKE_DRIVER 设置存储驱动。返回是否 MySQL。
 * 必须在 require('../src/config') 之前调用——config 在 require 时就把 driver 定死了。
 */
function applyDriver() {
  if (USE_MYSQL) {
    process.env.DB_DRIVER = 'mysql';
    if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
    // 清掉可能从父进程/.env 继承来的数据目录，避免「MySQL 模式还留着 JSON 目录」的半吊子状态
    delete process.env.XZ_DATA_DIR;
  } else {
    process.env.DB_DRIVER = 'json';
  }
  /*
   * openid 认领（P1-4，2026-11-25）出厂改为**默认关闭**，只认显式 true。
   * 而冒烟脚本大量依赖「首个 demo 登录拿到种子 userId=1」（订单/地址/农户都挂在它上面），
   * 所以在这里统一打开 —— 与生产语义不冲突：app.js 自检对 production 仍是 fatal，
   * 认领目标也必须是 seed 里显式标记 claimable 的那一个用户。
   */
  if (process.env.XZ_ALLOW_OPENID_CLAIM === undefined) process.env.XZ_ALLOW_OPENID_CLAIM = 'true';
  return USE_MYSQL;
}

/**
 * MySQL 下重灌种子，保证脚本从一个确定的状态开始。
 * JSON 模式下直接返回，不做任何事。
 */
async function prepare(opts) {
  if (!USE_MYSQL) return false;
  if (opts && opts.reset === false) return false;
  const store = require('../src/store');
  await store.init();
  await store.reset();
  return true;
}

/**
 * 关闭连接池。不调用会让进程挂住（断言全绿但 exit=124）。
 */
async function close() {
  if (!USE_MYSQL) return;
  try {
    await require('../src/store').close();
  } catch (e) {
    // 从未 init 过、或已被 app 关闭：都不该让脚本因为收尾失败而变红
  }
}

module.exports = { USE_MYSQL: USE_MYSQL, applyDriver: applyDriver, prepare: prepare, close: close };
