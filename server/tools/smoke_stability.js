/**
 * 后端并发稳定性回归。
 *
 * 目标不是“所有请求最终能返回”，而是捕获用户实际遇到的：
 * 并发后事件循环阻塞、健康检查变慢、RSS 快速膨胀。
 *
 * 用法：
 *   $env:BASE_URL='http://127.0.0.1:8080'
 *   node tools/smoke_stability.js
 */

const assert = require('assert');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8080';
const TOTAL = Number(process.env.STABILITY_REQUESTS || 1000);
const PARALLEL = Number(process.env.STABILITY_CONCURRENCY || 100);
const MAX_P95_MS = Number(process.env.STABILITY_MAX_P95_MS || 400);
const MAX_HEALTH_MS = Number(process.env.STABILITY_MAX_HEALTH_MS || 1500);
const MAX_HEAP_GROWTH_MB = Number(process.env.STABILITY_MAX_HEAP_GROWTH_MB || 200);
const REQUEST_TIMEOUT_MS = Number(process.env.STABILITY_REQUEST_TIMEOUT_MS || 5000);

function percentile(values, p) {
  const sorted = values.slice().sort(function (a, b) { return a - b; });
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

async function timedFetch(url) {
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    const text = await response.text();
    return { ms: performance.now() - started, status: response.status, text: text };
  } finally {
    clearTimeout(timer);
  }
}

async function health() {
  const r = await timedFetch(BASE + '/api/health?fresh=1');
  const json = JSON.parse(r.text);
  return {
    ms: r.ms,
    status: r.status,
    code: json.code,
    data: json.data || {},
  };
}

(async function run() {
  const before = await health();
  assert.strictEqual(before.status, 200);
  assert.strictEqual(before.code, 0);

  let next = 0;
  let failed = 0;
  const latencies = [];
  const errors = {};
  const healthDuring = [];

  const monitor = setInterval(async function () {
    try {
      healthDuring.push(await health());
    } catch (error) {
      healthDuring.push({ ms: REQUEST_TIMEOUT_MS, status: 0, error: error.message });
    }
  }, 200);

  async function worker() {
    while (true) {
      const index = next++;
      if (index >= TOTAL) return;
      try {
        const r = await timedFetch(BASE + '/api/mp/goods/list?pageNum=1&pageSize=20');
        latencies.push(r.ms);
        let payload = null;
        try { payload = JSON.parse(r.text); } catch (e) {}
        if (r.status !== 200 || !payload || payload.code !== 0) {
          failed += 1;
          const key = 'http_' + r.status + '_' + (payload && payload.code || 'bad_json');
          errors[key] = (errors[key] || 0) + 1;
        }
      } catch (error) {
        failed += 1;
        const key = error.name || 'fetch_error';
        errors[key] = (errors[key] || 0) + 1;
        latencies.push(REQUEST_TIMEOUT_MS);
      }
    }
  }

  const started = performance.now();
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  const wallMs = performance.now() - started;
  clearInterval(monitor);
  // 高并发时 V8 会保留短暂峰值页；等 GC 回收后再判断是否真的内存泄漏。
  await new Promise(function (resolve) { setTimeout(resolve, 3500); });

  const after = await health();
  const p50 = percentile(latencies, 0.5);
  const p95 = percentile(latencies, 0.95);
  const p99 = percentile(latencies, 0.99);
  const max = Math.max.apply(null, latencies);
  const rssGrowth = Number(after.data.memoryMB || 0) - Number(before.data.memoryMB || 0);
  const heapGrowth = Number(after.data.heapUsedMB || 0) - Number(before.data.heapUsedMB || 0);
  const healthMax = Math.max.apply(null, healthDuring.map(function (row) { return row.ms; }).concat([0]));

  console.log(JSON.stringify({
    base: BASE,
    total: TOTAL,
    parallel: PARALLEL,
    failed: failed,
    errors: errors,
    p50Ms: Math.round(p50),
    p95Ms: Math.round(p95),
    p99Ms: Math.round(p99),
    maxMs: Math.round(max),
    wallMs: Math.round(wallMs),
    healthMaxMs: Math.round(healthMax),
    rssBeforeMB: before.data.memoryMB,
    rssAfterMB: after.data.memoryMB,
    rssGrowthMB: rssGrowth,
    heapGrowthMB: heapGrowth,
  }, null, 2));

  assert.strictEqual(failed, 0, '并发请求不允许失败或超时');
  assert.ok(p95 <= MAX_P95_MS,
    'P95 ' + Math.round(p95) + 'ms 超过阈值 ' + MAX_P95_MS + 'ms');
  assert.ok(healthMax <= MAX_HEALTH_MS,
    '压测期间健康检查 ' + Math.round(healthMax) + 'ms，超过阈值 ' + MAX_HEALTH_MS + 'ms');
  assert.ok(heapGrowth <= MAX_HEAP_GROWTH_MB,
    'Heap 增长 ' + heapGrowth + 'MB，超过阈值 ' + MAX_HEAP_GROWTH_MB + 'MB');

  console.log('稳定性回归通过');
})().catch(function (error) {
  console.error('[FAIL] ' + error.message);
  process.exit(1);
});
