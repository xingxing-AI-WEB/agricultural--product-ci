/**
 * P2-01 gate 并发压测。
 * requestGate：单并发 + 100ms 排队超时，验证峰值、排队与拒绝。
 * staticGate：单并发，验证超限拒绝。
 * writeLock：JSON 驱动本地串行，验证 waiting 与释放。
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const assert = require('assert');

const dir = path.join(os.tmpdir(), 'xz-p2-01-' + Date.now());
process.env.XZ_MAX_ACTIVE_REQUESTS = '1';
process.env.XZ_REQUEST_QUEUE_TIMEOUT_MS = '100';
process.env.XZ_MAX_STATIC_REQUESTS = '1';
process.env.DB_DRIVER = 'json';
process.env.XZ_DATA_DIR = dir;
process.env.XZ_JWT_SECRET = 'p2-01-gate-stress-secret';
process.env.NODE_ENV = 'test';

const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
const requestGate = require('../src/requestGate');
const staticGate = require('../src/staticGate');
const writeLock = require('../src/writeLock');

(async function () {
  const first = requestGate.run(function () { return sleep(300).then(function () { return 'first'; }); });
  await sleep(20);
  const queued = [
    requestGate.run(function () { return 'queued-1'; }),
    requestGate.run(function () { return 'queued-2'; }),
  ];
  const results = await Promise.allSettled([first].concat(queued));
  const rejected = results.slice(1).filter(function (r) { return r.status === 'rejected' && r.reason && r.reason.code === 50301; });
  assert.strictEqual(rejected.length, 2, '2 个排队请求应按 50301 超时拒绝');
  const rs = requestGate.stats();
  assert.strictEqual(rs.peak, 1, 'requestGate 峰值应为 1');
  assert.ok(rs.rejected >= 2, 'requestGate rejected 应累计');
  assert.strictEqual(rs.active, 0, 'requestGate active 应归零');
  assert.strictEqual(rs.queued, 0, 'requestGate queued 应归零');

  const release = staticGate.tryAcquire();
  assert.ok(release, 'staticGate 首个请求应获得槽位');
  const blocked = staticGate.tryAcquire();
  assert.strictEqual(blocked, null, 'staticGate 超限应拒绝');
  release();
  const ss = staticGate.stats();
  assert.strictEqual(ss.peak, 1, 'staticGate 峰值应为 1');
  assert.ok(ss.rejected >= 1, 'staticGate rejected 应累计');
  assert.strictEqual(ss.active, 0, 'staticGate active 应归零');

  const rel1 = await writeLock.acquire('p2-01-stress');
  const p2 = writeLock.acquire('p2-01-stress');
  await sleep(20);
  const ls = writeLock.stats();
  assert.strictEqual(ls.active, 1, 'writeLock active 应为 1');
  assert.ok(ls.waiting >= 1, 'writeLock 第二个请求应进入 waiting');
  await rel1();
  const rel2 = await p2;
  await rel2();

  console.log('PASS P2-01: requestGate 排队超时拒绝 / staticGate 超限拒绝 / writeLock 串行 waiting 均通过');
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  process.exit(0);
})().catch(function (e) {
  console.error('FAIL ' + e.message);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e2) {}
  process.exit(1);
});
