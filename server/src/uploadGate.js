/** Serialises raw video uploads before they are buffered into Node memory. */

const MAX_ACTIVE = Math.max(1, Number(process.env.XZ_MAX_CONCURRENT_VIDEO_UPLOADS || 1));
const TIMEOUT_MS = Math.max(1000, Number(process.env.XZ_VIDEO_UPLOAD_QUEUE_TIMEOUT_MS || 60000));

let active = 0;
let peak = 0;
const queue = [];

function acquire() {
  if (active < MAX_ACTIVE) {
    active += 1;
    peak = Math.max(peak, active);
    return Promise.resolve(release);
  }
  return new Promise(function (resolve, reject) {
    const waiter = { resolve: resolve, reject: reject, timer: null };
    waiter.timer = setTimeout(function () {
      const index = queue.indexOf(waiter);
      if (index > -1) queue.splice(index, 1);
      const error = new Error('视频上传队列繁忙，请稍后重试');
      error.code = 50302;
      error.biz = true;
      reject(error);
    }, TIMEOUT_MS);
    queue.push(waiter);
  });
}

function release() {
  const next = queue.shift();
  if (next) {
    clearTimeout(next.timer);
    next.resolve(release);
    return;
  }
  active = Math.max(0, active - 1);
}

async function run(fn) {
  const done = await acquire();
  try {
    return await fn();
  } finally {
    done();
  }
}

function stats() {
  return { active: active, queued: queue.length, peak: peak, maxActive: MAX_ACTIVE, timeoutMs: TIMEOUT_MS };
}

module.exports = { run, stats, MAX_ACTIVE, TIMEOUT_MS };
