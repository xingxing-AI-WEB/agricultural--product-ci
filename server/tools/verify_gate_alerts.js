/**
 * P2-24/25 闸门告警可见性测试：用 mock health/detail 验证排队/拒绝/异常三类告警可区分且拒绝不重复刷屏。
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const PORT = 8804;
const payload = {
  code: 0,
  data: {
    requestGate: { queued: 2, rejected: 3, exceptions: 1 },
    uploadGate: {
      upload: { queued: 1, rejected: 2, exceptions: 0 },
      transcode: { queued: 0, rejected: 0, exceptions: 0 },
    },
    staticGate: { rejected: 1 },
    writeLock: { waiting: 1, timeouts: 0, exceptions: 0 },
    fundLock: { waiting: 0, timeouts: 1, exceptions: 0 },
    memoryMB: 10, uptimeSec: 5, capacity: { level: 'ok' },
  },
};
process.env.XZ_MONITOR_URL = 'http://127.0.0.1:' + PORT + '/api/health/detail';
process.env.XZ_MONITOR_LOG = path.join(os.tmpdir(), 'xz-gate-monitor-' + Date.now() + '.jsonl');
const monitor = require('./ops_monitor');

const server = http.createServer(function (req, res) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
});

(async function main() {
  await new Promise(function (r) { server.listen(PORT, '127.0.0.1', r); });
  try {
    const r1 = await monitor.checkOnce();
    const titles1 = r1.issues.map(function (x) { return x.title; });
    assert.ok(titles1.indexOf('请求/上传闸门排队') > -1, '应识别排队');
    assert.ok(titles1.indexOf('请求/上传闸门发生拒绝') > -1, '应识别拒绝');
    assert.ok(titles1.indexOf('请求/上传闸门发生异常') > -1, '应识别异常');
    assert.strictEqual(r1.record.gates.rejected, 7, '拒绝累计应合并各池计数');
    assert.strictEqual(r1.record.gates.exceptions, 1, '异常累计应可查询');

    const r2 = await monitor.checkOnce();
    const titles2 = r2.issues.map(function (x) { return x.title; });
    assert.ok(titles2.indexOf('请求/上传闸门发生拒绝') === -1, '拒绝累计不增长时不应重复告警');
    assert.ok(titles2.indexOf('请求/上传闸门发生异常') === -1, '异常累计不增长时不应重复告警');
    console.log('PASS gate 告警：排队/拒绝/异常可区分，累计不重复刷屏，record.gates 可查询');
  } finally {
    server.close();
    try { if (fs.existsSync(process.env.XZ_MONITOR_LOG)) fs.unlinkSync(process.env.XZ_MONITOR_LOG); } catch (e) {}
  }
})().catch(function (e) {
  console.error('FAIL ' + e.message);
  server.close();
  process.exit(1);
});
