/**
 * P2-22 IP 维度登录失败限速回归。
 * 同一 IP 连续失败达到阈值 → 40105；另一个 IP 不应被同一计数误伤。
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const PORT = 18083;
const BASE = 'http://127.0.0.1:' + PORT;
const dir = path.join(os.tmpdir(), 'xz-p2-22-' + Date.now());

process.env.PORT = String(PORT);
process.env.DB_DRIVER = 'json';
process.env.XZ_DATA_DIR = dir;
process.env.XZ_JWT_SECRET = 'p2-22-ip-limit-secret-0123456789abcdef';
process.env.NODE_ENV = 'test';
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_TRUST_PROXY = '1';
process.env.XZ_LOGIN_IP_MAX_FAILS = '2';
process.env.XZ_LOGIN_IP_WINDOW_MINUTES = '1';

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

async function loginFail(ip) {
  const r = await fetch(BASE + '/api/admin/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: JSON.stringify({ account: 'superadmin', password: 'wrong-password' }),
  });
  return r.json();
}

(async function () {
  await waitHealth();
  const ipA = '203.0.113.10';
  const ipB = '203.0.113.11';

  const a1 = await loginFail(ipA);
  const a2 = await loginFail(ipA);
  const a3 = await loginFail(ipA);
  if (a1.code === 40105 || a2.code === 40105) throw new Error('IP A 不应在阈值前被限速');
  if (a3.code !== 40105) throw new Error('IP A 第 3 次失败应返回 40105，实际 ' + a3.code);

  const b1 = await loginFail(ipB);
  if (b1.code === 40105) throw new Error('IP B 不应被 IP A 的失败计数误伤');

  console.log('PASS P2-22: 同一 IP 连续失败达到阈值返回 40105；不同 IP 独立计数');
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  server.close(function () { process.exit(0); });
  setTimeout(function () { process.exit(0); }, 1000);
})().catch(function (e) {
  console.error('FAIL ' + e.message);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e2) {}
  server.close(function () { process.exit(1); });
  setTimeout(function () { process.exit(1); }, 1000);
});
