/**
 * 验证 CORS 白名单是否作用于真实响应（不只是 OPTIONS 预检）。
 * 用法：node tools/verify_cors_headers.js
 * 期望：带 Origin 的 GET /api/health 与 /api/mp/category/list 均回显白名单 origin。
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const PORT = 8799;
const ORIGIN = 'https://admin.example.com';
const DATA_DIR = path.join(os.tmpdir(), 'xz-cors-' + Date.now());

process.env.PORT = String(PORT);
process.env.NODE_ENV = 'test';
process.env.DB_DRIVER = 'json';
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'cors-verify-secret-0123456789abcdef';
process.env.XZ_CORS_ORIGINS = ORIGIN;
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.XZ_ALLOW_OPENID_CLAIM = 'true';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';

require(path.join(__dirname, '..', 'src', 'app.js'));

function get(pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: PORT, path: pathname, method: 'GET', agent: false,
        headers: { Origin: ORIGIN } },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function waitHealthy() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const r = await get('/api/health');
      if (r.status === 200) return;
    } catch (e) { /* retry */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('服务启动超时');
}

async function check(pathname, origin) {
  const r = await new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: PORT, path: pathname, method: 'GET', agent: false,
        headers: { Origin: origin } },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
      }
    );
    req.on('error', reject);
    req.end();
  });
  const got = r.headers['access-control-allow-origin'];
  console.log(pathname + ' [' + origin + '] -> HTTP ' + r.status + ' ACAO=' + (got || '(none)'));
  return got;
}

(async () => {
  await waitHealthy();
  const health = await check('/api/health', ORIGIN);
  const api = await check('/api/mp/category/list', ORIGIN);
  const evil = await check('/api/mp/category/list', 'https://evil.example.com');
  assert.strictEqual(health, ORIGIN, '/api/health 应回显白名单 Origin');
  assert.strictEqual(api, ORIGIN, '/api/mp/category/list 应回显白名单 Origin');
  assert.strictEqual(evil, undefined, '非白名单 Origin 不应回显');
  console.log('[PASS] CORS 白名单已作用于真实响应，非白名单未回显');
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
  process.exit(0);
})().catch((e) => {
  console.error('[FAIL] ' + e.message);
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e2) {}
  process.exit(1);
});
