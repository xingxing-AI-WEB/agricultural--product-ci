/**
 * P2-05 商家商品 options 归属校验。
 * 本地 JSON 临时数据；普通买家不得读取商家 options。
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const PORT = 18082;
const BASE = 'http://127.0.0.1:' + PORT;
const dir = path.join(os.tmpdir(), 'xz-p2-05-' + Date.now());

process.env.PORT = String(PORT);
process.env.DB_DRIVER = 'json';
process.env.XZ_DATA_DIR = dir;
process.env.XZ_JWT_SECRET = 'p2-05-options-secret-0123456789abcdef';
process.env.NODE_ENV = 'test';
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.XZ_ALLOW_OPENID_CLAIM = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));

async function waitHealth() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return;
    } catch (e) {}
    await new Promise(function (r) { setTimeout(r, 200); });
  }
  throw new Error('server start timeout');
}

async function api(method, url, body, token) {
  const r = await fetch(BASE + url, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' },
      token ? { Authorization: 'Bearer ' + token } : {}),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return r.json();
}

(async function () {
  await waitHealth();
  const login = await api('POST', '/api/mp/auth/login', { code: 'multi:buyer-options' });
  if (login.code !== 0) throw new Error('buyer login failed: ' + login.message);
  const denied = await api('GET', '/api/mp/merchant/goods/options', undefined, login.data.token);
  if (denied.code === 0) throw new Error('buyer must not read merchant options');
  console.log('PASS P2-05: buyer denied merchant options code=' + denied.code + ' message=' + denied.message);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  server.close(function () { process.exit(0); });
  setTimeout(function () { process.exit(0); }, 1000);
})().catch(function (e) {
  console.error('FAIL ' + e.message);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e2) {}
  server.close(function () { process.exit(1); });
  setTimeout(function () { process.exit(1); }, 1000);
});
