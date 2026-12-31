/**
 * Video work pools（2026-11-26 拆分）
 *
 * 历史问题：原来只有一个全局槽（MAX_ACTIVE 默认 1），被三类任务共享——
 *   ① raw 上传的整个请求生命周期（读 body → 落盘 → OSS → ffprobe → commit）
 *   ② 商品视频转码队列
 *   ③ 故事视频转码队列
 * 结果是「一个慢上传 / 一次慢转码」让所有视频任务排队，等待上限 10 分钟，
 * 超时报 50302，宏观表现就是『传一个就卡死、批量必挂』。
 *
 * 现在拆成两个独立池：
 *   - uploadPool：只覆盖上传请求（受内存约束，默认 2）
 *   - transcodePool：只覆盖 ffmpeg 转码任务（受 CPU 约束，默认 min(cpu-1, 4)）
 * 两类任务互不阻塞：转码再慢也不会挡住运营继续上传，反之亦然。
 *
 * 注意：上传池的并发直接对应「同时驻留内存的原始视频份数」，
 * 在 P1 把 readRawBody 改成边收边落盘之前，不要把这个值调得太大。
 */

const os = require('os');
const limits = require('./uploadLimits');
const logger = require('./logger');

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** 一个命名并发池：acquire/release + 排队超时。 */
function createPool(name, maxActive, timeoutMs, busyText) {
  let active = 0;
  let peak = 0;
  let rejected = 0;
  let exceptions = 0;
  const queue = [];

  function release() {
    const next = queue.shift();
    if (next) {
      clearTimeout(next.timer);
      next.resolve(release);
      return;
    }
    active = Math.max(0, active - 1);
  }

  function acquire() {
    if (active < maxActive) {
      active += 1;
      peak = Math.max(peak, active);
      return Promise.resolve(release);
    }
    return new Promise(function (resolve, reject) {
      const waiter = { resolve: resolve, reject: reject, timer: null };
      waiter.timer = setTimeout(function () {
        const index = queue.indexOf(waiter);
        if (index > -1) queue.splice(index, 1);
        const error = new Error(busyText || '视频任务队列繁忙，请稍后重试');
        error.code = 50302;
        error.biz = true;
        rejected += 1;
        logger.warn('uploadGate 排队超时', {
          pool: name, active: active, queued: queue.length, maxActive: maxActive, timeoutMs: timeoutMs,
        });
        reject(error);
      }, timeoutMs);
      queue.push(waiter);
    });
  }

  async function run(fn) {
    const done = await acquire();
    try {
      return await fn();
    } catch (e) {
      if (!(e && e.biz)) exceptions += 1;
      throw e;
    } finally {
      done();
    }
  }

  function stats() {
    return {
      name: name,
      active: active,
      queued: queue.length,
      peak: peak,
      maxActive: maxActive,
      timeoutMs: timeoutMs,
      rejected: rejected,
      exceptions: exceptions,
    };
  }

  return { run: run, stats: stats, maxActive: maxActive, timeoutMs: timeoutMs };
}

/* ---------------- 上传池 ---------------- */

const UPLOAD_MAX_ACTIVE = Math.max(
  1,
  positiveInt(process.env.XZ_MAX_CONCURRENT_VIDEO_UPLOADS, 2)
);

const uploadPool = createPool(
  'upload',
  UPLOAD_MAX_ACTIVE,
  limits.QUEUE_TIMEOUT_MS,
  '视频上传队列繁忙，请稍后重试'
);

/* ---------------- 转码池 ---------------- */

/** ffmpeg 是 CPU 密集任务：留一个核给 HTTP/DB，其余给转码，上限 4。 */
const DEFAULT_TRANSCODE_MAX = Math.max(1, Math.min(4, (os.cpus() || []).length - 1));

const TRANSCODE_MAX_ACTIVE = Math.max(
  1,
  positiveInt(process.env.XZ_MAX_CONCURRENT_TRANSCODES, DEFAULT_TRANSCODE_MAX)
);

const transcodePool = createPool(
  'transcode',
  TRANSCODE_MAX_ACTIVE,
  limits.TRANSCODE_QUEUE_TIMEOUT_MS,
  '视频转码队列繁忙，请稍后重试'
);

/**
 * 兼容旧调用点：`uploadGate.run(fn)` 历史上既包上传又包转码。
 * 现在默认表示「上传」，转码请显式用 runTranscode —— 故意不静默复用同一个池，
 * 否则拆分就白做了。
 */
const run = uploadPool.run;
const runTranscode = transcodePool.run;

function stats() {
  return {
    upload: uploadPool.stats(),
    transcode: transcodePool.stats(),
    // 兼容旧字段（健康检查曾直接读 active/queued/maxActive）
    active: uploadPool.stats().active,
    queued: uploadPool.stats().queued,
    peak: uploadPool.stats().peak,
    maxActive: uploadPool.maxActive,
    timeoutMs: uploadPool.timeoutMs,
    rejected: uploadPool.stats().rejected,
    exceptions: uploadPool.stats().exceptions,
  };
}

module.exports = {
  run: run,
  runTranscode: runTranscode,
  stats: stats,
  uploadPool: uploadPool,
  transcodePool: transcodePool,
  MAX_ACTIVE: UPLOAD_MAX_ACTIVE,
  TIMEOUT_MS: uploadPool.timeoutMs,
  TRANSCODE_MAX_ACTIVE: TRANSCODE_MAX_ACTIVE,
};
