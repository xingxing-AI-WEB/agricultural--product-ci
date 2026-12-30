/** API 请求并发闸门：限制同时持有请求级快照的数量，防止突发流量把 RSS 推高。 */

const logger = require('./logger');

const MAX_ACTIVE = Math.max(1, Number(process.env.XZ_MAX_ACTIVE_REQUESTS || 24));
const QUEUE_TIMEOUT_MS = Math.max(100, Number(process.env.XZ_REQUEST_QUEUE_TIMEOUT_MS || 5000));

let active = 0;
let peak = 0;
let rejected = 0;
let exceptions = 0;
const queue = [];

function acquire() {
  if (active < MAX_ACTIVE) {
    active += 1;
    peak = Math.max(peak, active);
    return Promise.resolve();
  }
  return new Promise(function (resolve, reject) {
    const waiter = { resolve: resolve, reject: reject, timer: null };
    waiter.timer = setTimeout(function () {
      const index = queue.indexOf(waiter);
      if (index > -1) queue.splice(index, 1);
      const error = new Error('服务繁忙，请稍后重试');
      error.code = 50301;
      error.biz = true;
      rejected += 1;
      logger.warn('requestGate 排队超时', {
        active: active, queued: queue.length, maxActive: MAX_ACTIVE, queueTimeoutMs: QUEUE_TIMEOUT_MS,
      });
      reject(error);
    }, QUEUE_TIMEOUT_MS);
    queue.push(waiter);
  });
}

function release() {
  const next = queue.shift();
  if (next) {
    clearTimeout(next.timer);
    next.resolve();
    return;
  }
  active = Math.max(0, active - 1);
}

async function run(fn) {
  await acquire();
  try {
    return await fn();
  } catch (e) {
    if (!(e && e.biz)) exceptions += 1;
    throw e;
  } finally {
    release();
  }
}

function stats() {
  return {
    active: active,
    queued: queue.length,
    peak: peak,
    maxActive: MAX_ACTIVE,
    queueTimeoutMs: QUEUE_TIMEOUT_MS,
    rejected: rejected,
    exceptions: exceptions,
  };
}

module.exports = { run, stats, MAX_ACTIVE, QUEUE_TIMEOUT_MS };
