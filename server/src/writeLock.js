/**
 * 全局写锁（MySQL/JSON 通用）。
 *
 * 这套存储是「请求级快照 + 整份/整行写回」：并发写同一集合时，后提交的旧快照
 * 会覆盖先提交的新数据。所有 mutating 请求在 readScope 之前拿同一把写锁，
 * 让写请求和后台任务串行化；读请求不拿锁。
 *
 * 顺序约束：先 writeLock，再 fundLock；禁止反向获取。两者使用独立进程内队列，
 * 避免嵌套队列互相等待。
 */
const store = require('./store');
const { bizError } = require('./http');

const LOCK_NAME = 'xz_write';
const DEFAULT_TIMEOUT_SEC = 30;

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
      throw bizError(50302, '系统繁忙，请稍后重试');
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
