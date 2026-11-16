process.env.XZ_MFA_DEMO_CODE = '123456';
/** 账号锁定、解锁、密码重置与 MFA 提示安全回归。 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8813;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-account-security-' + Date.now());
const DRIVER = process.env.XZ_SMOKE_DRIVER || 'json';

process.env.PORT = String(PORT);
process.env.DB_DRIVER = DRIVER;
if (DRIVER === 'json') {
  process.env.XZ_DATA_DIR = DATA_DIR;
} else if (!/_smoke/i.test(process.env.DB_NAME || '')) {
  throw new Error('MySQL 模式只允许 *_smoke 测试库');
}
process.env.XZ_JWT_SECRET = 'account-security-smoke';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';

fs.mkdirSync(DATA_DIR, { recursive: true });
const store = require('../src/store');

async function api(method, url, body, token) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  return { code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token) {
  const out = await api(method, url, body, token);
  assert.strictEqual(out.code, 0, url + ': ' + out.message);
  return out.data;
}

async function waitHealthy() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return;
    } catch (e) {}
    await new Promise(function (resolve) { setTimeout(resolve, 150); });
  }
  throw new Error('服务启动超时');
}

async function superToken() {
  const first = await call('POST', '/api/admin/auth/login', {
    account: 'superadmin', password: '123456',
  });
  assert.strictEqual(first.demoCodeEnabled, true, '测试环境应明确返回演示码开关');
  return (await call('POST', '/api/admin/auth/mfa', {
    mfaToken: first.mfaToken, code: '123456',
  })).token;
}

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

(async function run() {
  let server = null;
  try {
    console.log('账号安全与锁定专项');
    console.log('========================================================');
    await store.init();
    if (DRIVER === 'mysql') await store.reset();
    server = require('../src/app');
    await waitHealthy();
    const token = await superToken();
    ok('超级管理员登录');

    const superList = await call('GET', '/api/admin/system/admin/list', undefined, token);
    const self = superList.list.filter(function (row) { return row.account === 'superadmin'; })[0];
    const demoteLastSuper = await api('POST', '/api/admin/system/role/assign', {
      adminId: self.id,
      roleCodes: ['OPERATOR'],
    }, token);
    assert.strictEqual(demoteLastSuper.code, 40302);
    ok('最后一个启用超级管理员不能被降权');

    const mfaStep = await call('POST', '/api/admin/auth/login', {
      account: 'superadmin', password: '123456',
    });
    const wrongMfa = await api('POST', '/api/admin/auth/mfa', {
      mfaToken: mfaStep.mfaToken, code: '000000',
    });
    assert.notStrictEqual(wrongMfa.code, 0);
    assert.strictEqual(wrongMfa.message.indexOf('123456'), -1);
    ok('MFA 错误提示不再泄露固定演示码');

    for (let i = 0; i < 5; i++) {
      const wrong = await api('POST', '/api/admin/auth/login', {
        account: 'operator', password: 'wrong-password',
      });
      assert.strictEqual(wrong.code, 40001);
    }
    const locked = await api('POST', '/api/admin/auth/login', {
      account: 'operator', password: '123456',
    });
    assert.strictEqual(locked.code, 40105);
    const listLocked = await call('GET', '/api/admin/system/admin/list', undefined, token);
    const operator = listLocked.list.filter(function (row) { return row.account === 'operator'; })[0];
    assert.strictEqual(operator.locked, true);
    ok('连续失败 5 次后账号锁定，列表返回锁定状态');

    await call('POST', '/api/admin/system/admin/unlock', { adminId: operator.id }, token);
    const unlocked = await call('POST', '/api/admin/auth/login', {
      account: 'operator', password: '123456',
    });
    assert.strictEqual(unlocked.roleCodes[0], 'OPERATOR');
    ok('超级管理员可解除登录锁定，原密码恢复可用');

    await call('POST', '/api/admin/system/admin/reset-password', {
      adminId: operator.id, password: 'Operator123',
    }, token);
    const oldPassword = await api('POST', '/api/admin/auth/login', {
      account: 'operator', password: '123456',
    });
    assert.strictEqual(oldPassword.code, 40001);
    const newPassword = await call('POST', '/api/admin/auth/login', {
      account: 'operator', password: 'Operator123',
    });
    assert.strictEqual(newPassword.roleCodes[0], 'OPERATOR');
    ok('超级管理员可重置密码并要求重新登录');

    /*
     * MFA 连续错误锁定 + 失败审计：
     * mfaStep 的成功密码登录会把 failCount 清零，所以这里连续错 5 次，第 5 次应锁定。
     */
    const mfaLockStep = await call('POST', '/api/admin/auth/login', {
      account: 'superadmin', password: '123456',
    });
    let lastMfa = null;
    for (let i = 0; i < 5; i++) {
      lastMfa = await api('POST', '/api/admin/auth/mfa', {
        mfaToken: mfaLockStep.mfaToken, code: '000000',
      });
    }
    assert.strictEqual(lastMfa.code, 40105, '连续 5 次 MFA 错误后应锁定');
    assert.ok(String(lastMfa.message).indexOf('锁定') > -1, '锁定提示应包含剩余时间');
    ok('MFA 连续错误 5 次锁定：' + lastMfa.message);

    let failLogs = 0;
    if (DRIVER === 'mysql') {
      const rows = await store.query(
        "SELECT COUNT(*) AS n FROM `operation_logs` WHERE `action` = 'MFA 校验失败'"
      );
      failLogs = Number(rows[0] && rows[0].n || 0);
    } else {
      await store.runInScope(function (d) {
        failLogs = (d.auditLogs || []).filter(function (log) {
          return log.action === 'MFA 校验失败';
        }).length;
      });
    }
    assert.ok(failLogs >= 5, 'MFA 失败应写审计日志，实际 ' + failLogs + ' 条');
    ok('MFA 失败审计已落库（' + failLogs + ' 条）');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  } finally {
    if (server) server.close();
    try { await store.close(); } catch (e) {}
  }
})().then(function () {
  process.exit(0);
}).catch(function (error) {
  console.error('[FAIL] ' + error.stack);
  process.exit(1);
});
