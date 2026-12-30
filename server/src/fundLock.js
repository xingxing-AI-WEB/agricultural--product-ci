/**
 * 资金写操作全局串行锁
 *
 * 这套存储是「请求级快照 + 整份写回」：台账 id、佣金 id、爱心值流水 id 和
 * balance_fen 都在内存里按快照计算。两个资金请求并发时，即使数据库有事务，
 * 也可能各自算出同一个 id / 同一份余额，后写覆盖前写。
 *
 * 解决方式：所有会改资金表的请求（支付/退款/兑换/捐赠/结算/冲正）在
 * **readScope 之前**拿同一把锁，sweep 的自动分账也拿同一把锁。
 *
 * 两层锁：
 *   1. 进程内队列：同一 Node 进程只允许一个资金写操作进入，避免多个请求
 *      各自占着连接池连接等 GET_LOCK 把连接池打满；
 *   2. MySQL GET_LOCK：跨进程/多实例串行。
 * JSON 演示只有第 1 层。
 */

const store = require('./store');
const { bizError } = require('./http');

const LOCK_NAME = 'xz_fund';
const DEFAULT_TIMEOUT_SEC = 15;

let localTail = Promise.resolve();
let active = 0;
let waiting = 0;
let peakActive = 0;
let peakWaiting = 0;
let timeouts = 0;
let exceptions = 0;
function stats() {
  return { active: active, waiting: waiting, peakActive: peakActive, peakWaiting: peakWaiting, timeouts: timeouts, exceptions: exceptions };
}

/**
 * @returns {Promise<function>} release
 */
async function acquire(name, timeoutSec) {
  const lockName = String(name || LOCK_NAME);
  const timeout = Math.max(1, Number(timeoutSec) || DEFAULT_TIMEOUT_SEC);

  // 第一层：进程内串行，避免连接池被等待 GET_LOCK 的请求占满
  let releaseLocal;
  const next = new Promise(function (resolve) { releaseLocal = resolve; });
  const prev = localTail;
  localTail = prev.then(function () { return next; });
  waiting += 1;
  peakWaiting = Math.max(peakWaiting, waiting);
  await prev;
  waiting -= 1;
  active += 1;
  peakActive = Math.max(peakActive, active);

  if (store.driverName !== 'mysql' || typeof store.getPool !== 'function') {
    return async function () { active = Math.max(0, active - 1); releaseLocal(); };
  }

  let conn;
  try {
    conn = await store.getPool().getConnection();
    const [rows] = await conn.query('SELECT GET_LOCK(?, ?) AS got', [lockName, timeout]);
    if (!rows || !rows.length || Number(rows[0].got) !== 1) {
      conn.release();
      conn = null;
      timeouts += 1;
      throw bizError(50302, '资金操作繁忙，请稍后重试');
    }
  } catch (e) {
    if (!(e && e.code === 50302)) exceptions += 1;
    if (conn) { try { conn.release(); } catch (e2) {} }
    active = Math.max(0, active - 1);
    releaseLocal();
    throw e;
  }

  return async function () {
    try { await conn.query('SELECT RELEASE_LOCK(?)', [lockName]); } catch (e) {}
    try { conn.release(); } catch (e) {}
    active = Math.max(0, active - 1);
    releaseLocal();
  };
}

module.exports = { LOCK_NAME, acquire, stats };
