/** 静态资源独立并发池（不占用 requestGate / 上传池）。 */
const logger = require('./logger');

const MAX = Math.max(1, Number(process.env.XZ_MAX_STATIC_REQUESTS || 16));
let active = 0;
let peak = 0;
let rejected = 0;

function tryAcquire() {
  if (active >= MAX) {
    rejected += 1;
    logger.warn('staticGate 拒绝', { active: active, max: MAX, rejected: rejected });
    return null;
  }
  active += 1;
  peak = Math.max(peak, active);
  let released = false;
  return function release() {
    if (released) return;
    released = true;
    active = Math.max(0, active - 1);
  };
}

function stats() {
  return { active: active, peak: peak, maxActive: MAX, rejected: rejected };
}

module.exports = { tryAcquire: tryAcquire, stats: stats, MAX };
