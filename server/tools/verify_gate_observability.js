/**
 * P2-24/P2-25 指标回归：静态并行池、写锁/资金锁、requestGate/uploadGate 可从 health/detail 查询。
 * 用法：node tools/verify_gate_observability.js
 */
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8801;
const TOKEN = 'gate-test-token';
const DATA = path.join(os.tmpdir(), 'xz-gate-' + Date.now());
Object.assign(process.env, {
  PORT: String(PORT), NODE_ENV: 'test', DB_DRIVER: 'json', XZ_DATA_DIR: DATA,
  XZ_HEALTH_TOKEN: TOKEN, XZ_JWT_SECRET: 'gate-test-secret-0123456789abcdef',
  XZ_ALLOW_DEMO_LOGIN: 'true', XZ_FORCE_MP_DEMO_LOGIN: '1', XZ_PAY_MODE: 'mock',
  XZ_DEMO_AUTO_SHIP: 'false', XZ_DEMO_AUTO_CERT: 'false',
});
require(path.join(process.cwd(), 'src', 'app.js'));

function request(method, pathname, body, headers) {
  return new Promise(function (resolve, reject) {
    const data = body === undefined ? null : JSON.stringify(body);
    const h = Object.assign({ 'Content-Type': 'application/json' }, headers || {});
    if (data) h['Content-Length'] = Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method: method, headers: h, agent: false }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (e) {}
        resolve({ status: res.statusCode, body: json, raw: raw });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
function waitHealth() {
  return new Promise(function (resolve, reject) {
    let n = 0;
    (function poll() {
      request('GET', '/api/health').then(function (r) {
        if (r.status === 200) return resolve();
        if (++n > 50) return reject(new Error('服务启动超时'));
        setTimeout(poll, 200);
      }).catch(function () {
        if (++n > 50) return reject(new Error('服务启动超时'));
        setTimeout(poll, 200);
      });
    })();
  });
}

(async function main() {
  await waitHealth();
  const staticRes = await request('GET', '/assets/images/cat-dry.jpg');
  assert.strictEqual(staticRes.status, 200, '静态资源应可访问');
  const login = await request('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
  assert.strictEqual(login.body.code, 0, '登录写入应成功');
  const detail = await request('GET', '/api/health/detail', undefined, { 'x-health-token': TOKEN });
  assert.strictEqual(detail.status, 200, 'health detail 应可访问');
  const d = detail.body.data;
  assert.ok(d.requestGate && d.uploadGate && d.staticGate, 'gate 指标必须存在');
  assert.ok(d.writeLock && d.fundLock, '锁指标必须存在');
  assert.ok(d.staticGate.peak >= 1, '静态请求应被 staticGate 统计');
  assert.ok(d.writeLock.peakActive >= 1, '登录写入应被 writeLock 统计');
  assert.ok(Number(d.staticGate.rejected) >= 0, 'staticGate 拒绝计数可查询');
  assert.ok(typeof d.requestGate.rejected === 'number' && typeof d.requestGate.exceptions === 'number',
    'requestGate 应提供 rejected/exceptions 计数');
  assert.ok(d.uploadGate.upload && typeof d.uploadGate.upload.rejected === 'number' &&
    typeof d.uploadGate.upload.exceptions === 'number', 'uploadGate.upload 应提供 rejected/exceptions 计数');
  assert.ok(d.uploadGate.transcode && typeof d.uploadGate.transcode.rejected === 'number',
    'uploadGate.transcode 应提供 rejected 计数');
  assert.ok(typeof d.writeLock.exceptions === 'number' && typeof d.fundLock.exceptions === 'number',
    '写锁/资金锁应提供 exceptions 计数');
  console.log('PASS gate 可观测性：requestGate/uploadGate/staticGate/writeLock/fundLock 均可查询（含排队/拒绝/异常维度）');
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
  process.exit(0);
})().catch(function (e) {
  console.error('FAIL ' + e.message);
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e2) {}
  process.exit(1);
});
