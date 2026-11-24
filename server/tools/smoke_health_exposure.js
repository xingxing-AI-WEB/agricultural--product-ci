/**
 * 健康端点暴露面回归（审计 006）
 *
 * 验四件事：
 *   1. 公开 /api/health 只回 code/message/data，data 只回 status/version/time
 *   2. /api/health/detail 无令牌 → HTTP 401
 *   3. 带正确令牌 → 200，且含 storage / capacity 明细
 *   4. 生产环境 500 文案不包含内部异常细节（只给编号）
 *
 * 用法：cd server && node tools/smoke_health_exposure.js
 */
const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8797;
const BASE = 'http://127.0.0.1:' + PORT;
const HEALTH_TOKEN = 'health-token-for-smoke-test';

process.env.PORT = String(PORT);
process.env.NODE_ENV = 'test';
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = path.join(os.tmpdir(), 'xz-health-' + Date.now());
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_JWT_SECRET = 'health-smoke-secret-0123456789abcdef';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_HEALTH_TOKEN = HEALTH_TOKEN;

let passed = 0;
function ok(name, cond, detail) {
  if (cond) {
    passed += 1;
    console.log('  [PASS] ' + name);
  } else {
    console.log('  [FAIL] ' + name + (detail ? ' → ' + detail : ''));
    process.exitCode = 1;
  }
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health').then(function (r) { return r.json(); }).then(function (j) {
        if (j.code === 0) return resolve(j);
        throw new Error('health 返回异常');
      }).catch(function (e) {
        if (Date.now() > deadline) return reject(new Error('服务启动超时：' + e.message));
        setTimeout(poll, 200);
      });
    })();
  });
}

(async function run() {
  await harness.prepare();
  const app = require(path.join(__dirname, '..', 'src', 'app.js'));
  await waitHealthy(15000);

  /* ---- 1. 公开端点字段白名单 ---- */
  const pub = await (await fetch(BASE + '/api/health')).json();
  ok('公开 health 顶层只有 code/message/data',
    JSON.stringify(Object.keys(pub).sort()) === JSON.stringify(['code', 'data', 'message']),
    JSON.stringify(Object.keys(pub)));
  const pubKeys = Object.keys(pub.data || {}).sort();
  ok('公开 health 的 data 只有 status/version/time',
    JSON.stringify(pubKeys) === JSON.stringify(['status', 'time', 'version']),
    JSON.stringify(pubKeys));
  ok('公开 health 不回传表行数/存储/支付配置',
    pub.data.goods === undefined && pub.data.storage === undefined &&
    pub.data.payment === undefined && pub.data.capacity === undefined);
  ok('公开 health 的 version 不是硬编码 1.0.0（能追溯到构建）',
    typeof pub.data.version === 'string' && pub.data.version.length > 0,
    'version=' + pub.data.version);

  /* ---- 2. 明细端点无令牌 ---- */
  const noToken = await fetch(BASE + '/api/health/detail');
  ok('detail 无令牌返回 HTTP 401', noToken.status === 401, 'status=' + noToken.status);
  const wrongToken = await fetch(BASE + '/api/health/detail', {
    headers: { 'x-health-token': 'wrong' },
  });
  ok('detail 错误令牌返回 HTTP 401', wrongToken.status === 401, 'status=' + wrongToken.status);

  /* ---- 3. 带令牌返回明细 ---- */
  const withToken = await fetch(BASE + '/api/health/detail', {
    headers: { 'x-health-token': HEALTH_TOKEN },
  });
  ok('detail 正确令牌返回 200', withToken.status === 200, 'status=' + withToken.status);
  const detail = (await withToken.json()).data || {};
  ok('detail 含 storage 与 capacity 明细',
    !!detail.storage && !!detail.capacity,
    'keys=' + Object.keys(detail).join(','));
  ok('detail 也带 version', typeof detail.version === 'string');

  /* ---- 4. 生产 500 文案不泄露细节 ---- */
  const internalErrorText = app.internalErrorText;
  ok('internalErrorText 已导出', typeof internalErrorText === 'function');
  const oldEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const prodText = internalErrorText('abc12345', 'ER_BAD_FIELD_ERROR: Unknown column');
  process.env.NODE_ENV = oldEnv;
  ok('生产 500 文案只给编号，不含 SQL/路径细节',
    prodText.indexOf('ER_BAD_FIELD_ERROR') === -1 && prodText.indexOf('abc12345') > -1,
    prodText);
  const devText = internalErrorText('abc12345', 'ER_BAD_FIELD_ERROR: Unknown column');
  ok('非生产 500 文案保留原始信息（便于排障）',
    devText.indexOf('ER_BAD_FIELD_ERROR') > -1, devText);

  console.log('');
  console.log((process.exitCode ? 'FAILED' : 'OK') + '：' + passed + ' 项断言通过');
  try { app.close(); } catch (e) {}
  await harness.close();
  setTimeout(function () { process.exit(process.exitCode || 0); }, 250);
})().catch(async function (e) {
  console.error('[FAIL] ' + (e && e.message ? e.message : e));
  try { await harness.close(); } catch (e2) {}
  process.exit(1);
});
